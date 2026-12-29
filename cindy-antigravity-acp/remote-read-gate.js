'use strict';

/**
 * Scoped, fail-closed `PreToolUse` gate for Antigravity's native `read_file` tool in
 * remote-workspace mode (`--cindy-remote-workspace`). The same loopback gate checks the
 * target server of agy's Lazy MCP dispatchers against the servers injected into the session.
 *
 * Why this exists:
 *  - When an MCP tool (such as `cindy_exec`'s `Read` on a PNG/MP4, or a screenshot from
 *    `cindy-simulator` / `cindy_browser`) returns media larger than ~10 KB (or text past the
 *    per-step output cap), `agy` offloads it to disk under the session's own directory:
 *      `<appDataDir>/brain/<conversationId>/.system_generated/steps/<stepIdx>/media_<n>.<ext>`
 *      `<appDataDir>/brain/<conversationId>/.system_generated/steps/<stepIdx>/output.txt`
 *    and omits the inline image/video attachment from the MCP tool response, leaving only
 *    `[Resource offloaded to file:///...]`.
 *  - Re-reading that path through `cindy_exec` cannot work (the file lives on the remote model
 *    host, and even a local MCP read would be offloaded again by `agy`). Native `read_file`
 *    attaches images and videos directly into the model's multimodal context without the 10 KB
 *    MCP inline cap.
 *  - Allowing `read_file` unconditionally would break remote-workspace isolation by letting the
 *    model read arbitrary files on this computer. Instead, this module keeps all host files
 *    blocked and allows `read_file` ONLY for verified regular files inside THIS session's (or its
 *    subagents') `.system_generated/steps/<digits>/` offload directory.
 *
 * Fail-closed design:
 *  - Runs a loopback-only HTTP decision oracle inside `agy-acp.js`, authenticated by a per-launch
 *    random Bearer token written with mode 0600 inside `<launchDir>/.agents/`.
 *  - Neither `hooks.json` nor command-line arguments contain the port or token.
 *  - The hook command falls back to `cat cindy-deny.json` (`type cindy-deny.json` on Windows)
 *    whenever the helper fails, times out, or cannot reach the gate.
 *  - If no supported helper (`curl` or `node`) is available on this computer, the caller leaves
 *    `read_file` inside the static deny matcher so isolation never degrades.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { LAZY_MCP_TOOLS, lazyMcpServerName } = require('./agy-mcp.js');

const READ_FILE_TOOL = 'read_file';
const READ_GATE_CURL_FILE = 'cindy-read-gate.curl';
const READ_GATE_CONFIG_FILE = 'cindy-read-gate.json';
const READ_GATE_SCRIPT_FILE = 'cindy-read-gate.cjs';
const GATE_PATH = '/read-file-gate';
const ALLOW_TOKEN = 'cindy-read-allowed';
const ALLOW_RESPONSE = `${ALLOW_TOKEN}\r\n`;
const ALLOW_HOOK_JSON = JSON.stringify({ decision: 'allow' });
const MAX_BODY_BYTES = 256 * 1024;
const MAX_PATH_LENGTH = 4096;
const MAX_REDACT_DEPTH = 8;
const BINARY_CONTENT_TYPES = new Set(['image', 'audio', 'video', 'resource_link']);
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const STEP_INDEX_RE = /^\d{1,10}$/;
/** Files agy writes when offloading MCP media blobs or oversized step outputs. */
const OFFLOAD_FILE_RE = /^(?:output\.txt|media_\d{1,10}(?:_[0-9a-fA-F]{8})?\.[A-Za-z0-9]{1,10})$/;
/** Reject shell metacharacters before quoting an executable path into a hook command. */
const UNSAFE_POSIX_PATH_RE = /[\r\n\0]/;
const UNSAFE_WIN32_PATH_RE = /["%!^&|<>\r\n\0]/;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function tokenMatches(header, token) {
  const match = /^Bearer (.+)$/.exec(typeof header === 'string' ? header : '');
  return Boolean(match) && sameSecret(match[1], token);
}

/**
 * Normalizes a `read_file` path argument (filesystem path or local `file://` URI) into an
 * absolute path, or returns `null` if malformed, relative, remote, or unsafe.
 */
function normalizeReadFilePath(rawPath, platform = process.platform) {
  if (typeof rawPath !== 'string' || rawPath.length === 0 || rawPath.length > MAX_PATH_LENGTH) return null;
  if (rawPath.includes('\0') || /[\r\n]/.test(rawPath)) return null;
  const p = platform === 'win32' ? path.win32 : path.posix;
  let candidate = rawPath.trim();
  if (!candidate) return null;
  if (/^file:/i.test(candidate)) {
    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'file:') return null;
    if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return null;
    try {
      candidate = fileURLToPath(parsed, { windows: platform === 'win32' });
    } catch {
      return null;
    }
  }
  // Reject Windows UNC/device paths (`\\server\share`, `\\?\...`, `//server/...`).
  if (platform === 'win32' && (/^[/\\]{2}/.test(candidate) || !/^[A-Za-z]:[/\\]/.test(candidate))) return null;
  if (!p.isAbsolute(candidate)) return null;
  return candidate;
}

/**
 * Extracts a single unambiguous file path from a `read_file` argument object (from PreToolUse
 * stdin or ACP tool_call `rawInput`). Returns `null` if absent or conflicting keys disagree.
 */
function extractReadFilePath(args) {
  if (!isObject(args)) return null;
  const values = [];
  for (const key of ['Path', 'path', 'file_path']) {
    if (args[key] !== undefined && args[key] !== null) {
      if (typeof args[key] !== 'string') return null;
      values.push(args[key]);
    }
  }
  if (values.length === 0) return null;
  if (values.some((value) => value !== values[0])) return null;
  return values[0];
}

function hasReadFilePathArgs(args) {
  if (!isObject(args)) return false;
  return ['Path', 'path', 'file_path'].some((key) => args[key] !== undefined && args[key] !== null);
}

/** Whether an ACP `tool_call` / `tool_call_update` carries any path fields (even if conflicting or malformed). */
function hasAcpReadFilePathFields(toolCall) {
  if (!isObject(toolCall)) return false;
  if (hasReadFilePathArgs(toolCall.rawInput)) return true;
  if (hasReadFilePathArgs(toolCall.args)) return true;
  if (Array.isArray(toolCall.locations) && toolCall.locations.length > 0) return true;
  return false;
}

/** Extracts a path from an ACP `tool_call` / `tool_call_update` payload for `read_file`. */
function extractAcpReadFilePath(toolCall) {
  if (!isObject(toolCall)) return null;
  const fromInput = extractReadFilePath(toolCall.rawInput);
  if (fromInput) return fromInput;
  if (isObject(toolCall.args)) {
    const fromArgs = extractReadFilePath(toolCall.args);
    if (fromArgs) return fromArgs;
  }
  if (Array.isArray(toolCall.locations) && toolCall.locations.length === 1 && isObject(toolCall.locations[0])
    && typeof toolCall.locations[0].path === 'string') {
    return toolCall.locations[0].path;
  }
  return null;
}

/**
 * Checks whether `filePath` is an existing regular file strictly inside THIS remote session's
 * (or its subagent's) `agy` step offload directory:
 *   `<realAppDataDir>/brain/<allowedConvId>/.system_generated/steps/<digits>/<media_*|output.txt>`
 *
 * Security invariants:
 *  - Requires an open `activeSessionId` matching `SESSION_ID_RE`.
 *  - When hook metadata (`conversationId` / `rootConversationId`) is provided, the event MUST
 *    belong to `activeSessionId` (`rootConversationId === activeSessionId`, or
 *    `conversationId === activeSessionId` when `rootConversationId` is absent).
 *  - The target leaf file and every directory segment inside `<realAppDataDir>/brain/...` must
 *    NOT be symlinks (the launch directory's `.gemini/antigravity-cli` symlink above
 *    `realAppDataDir` is resolved canonically via `realpathSync`).
 *  - Rejects `logs/transcript*.jsonl`, other conversations, `..` traversal, non-files, and
 *    non-existent paths.
 */
function isAllowedOffloadedReadPath({
  filePath,
  appDataDir,
  activeSessionId,
  conversationId,
  rootConversationId,
  allowedSubagentIds = null,
  requireHookConversation = false,
  platform = process.platform,
}) {
  if (typeof activeSessionId !== 'string' || !SESSION_ID_RE.test(activeSessionId)) return false;
  if (typeof appDataDir !== 'string' || !appDataDir) return false;

  const allowedConvIds = new Set([activeSessionId]);
  const hasConv = typeof conversationId === 'string' && conversationId.length > 0;
  const hasRoot = typeof rootConversationId === 'string' && rootConversationId.length > 0;
  if (requireHookConversation || hasConv || hasRoot) {
    if (!hasConv || !SESSION_ID_RE.test(conversationId)) return false;
    if (hasRoot) {
      if (rootConversationId !== activeSessionId) return false;
    } else if (conversationId !== activeSessionId) {
      return false;
    }
    allowedConvIds.add(conversationId);
  }
  if (!requireHookConversation && allowedSubagentIds) {
    for (const subId of allowedSubagentIds) {
      if (typeof subId === 'string' && SESSION_ID_RE.test(subId)) {
        allowedConvIds.add(subId);
      }
    }
  }

  const candidate = normalizeReadFilePath(filePath, platform);
  if (!candidate) return false;

  let realAppDataDir;
  let leafStat;
  let realCandidate;
  try {
    realAppDataDir = fs.realpathSync(appDataDir);
    leafStat = fs.lstatSync(candidate);
    if (leafStat.isSymbolicLink() || !leafStat.isFile()) return false;
    realCandidate = fs.realpathSync(candidate);
  } catch {
    return false;
  }

  const realBrainRoot = path.join(realAppDataDir, 'brain');
  const rel = path.relative(realBrainRoot, realCandidate);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;

  const segments = rel.split(path.sep);
  if (segments.length !== 5) return false;
  const [convSegment, sysGenSegment, stepsSegment, stepIdxSegment, fileNameSegment] = segments;

  const fold = (value) => (platform === 'win32' ? value.toLowerCase() : value);
  const allowedFolded = new Set([...allowedConvIds].map(fold));
  if (!allowedFolded.has(fold(convSegment))) return false;
  if (fold(sysGenSegment) !== '.system_generated') return false;
  if (fold(stepsSegment) !== 'steps') return false;
  if (!STEP_INDEX_RE.test(stepIdxSegment)) return false;
  if (!OFFLOAD_FILE_RE.test(fileNameSegment)) return false;

  // Ensure none of the directories inside `realAppDataDir` along the verified path are symlinks.
  let walk = realAppDataDir;
  for (const segment of ['brain', convSegment, sysGenSegment, stepsSegment, stepIdxSegment]) {
    walk = path.join(walk, segment);
    try {
      const stat = fs.lstatSync(walk);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    } catch {
      return false;
    }
  }

  return true;
}

/**
 * Evaluates a `PreToolUse` hook stdin payload for `read_file`. Returns `{ decision: 'allow' }`
 * only when every session, tool, and path invariant passes; otherwise returns a `deny` object.
 */
function evaluateReadFileHookPayload(payload, { appDataDir, activeSessionId, denyReason, platform = process.platform }) {
  const deny = { decision: 'deny', reason: denyReason };
  if (!isObject(payload)) return deny;
  if (payload.hookEventName !== 'PreToolUse') return deny;
  const toolCall = isObject(payload.toolCall) ? payload.toolCall : null;
  if (!toolCall || toolCall.name !== READ_FILE_TOOL) return deny;
  const filePath = extractReadFilePath(toolCall.args);
  if (!filePath) return deny;
  const allowed = isAllowedOffloadedReadPath({
    filePath,
    appDataDir,
    activeSessionId,
    conversationId: payload.conversationId,
    rootConversationId: payload.rootConversationId,
    requireHookConversation: true,
    platform,
  });
  return allowed ? { decision: 'allow' } : deny;
}

function isExecutableFile(filePath, platform = process.platform) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform !== 'win32') fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findOnPath(name, envPath, platform = process.platform, checkExecutable = isExecutableFile) {
  if (typeof envPath !== 'string' || !envPath) return null;
  const sep = platform === 'win32' ? ';' : ':';
  const p = platform === 'win32' ? path.win32 : path.posix;
  for (const entry of envPath.split(sep)) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    const candidate = p.join(dir, name);
    if (checkExecutable(candidate, platform)) return candidate;
  }
  return null;
}

/**
 * Picks a fast, zero-Electron-RunAsNode helper command for invoking the loopback `read_file`
 * gate from a `PreToolUse` hook:
 *  1. `curl` (`curl.exe` on Windows 10/11, `/usr/bin/curl` on macOS, `curl` on Linux) — fastest
 *     (~10 ms), built into macOS and Windows 10/11, works inside Electron packaged builds.
 *  2. `node` (`process.execPath` when running under plain Node such as Linux `apps/host`
 *     containers without `curl`, or `node` on PATH).
 *  3. `null` — no supported helper found; caller stays strictly fail-closed with static deny.
 */
function detectReadGateRunner({
  platform = process.platform,
  env = process.env,
  execPath = process.execPath,
  isElectron = Boolean(process.versions && process.versions.electron),
  checkExecutable = isExecutableFile,
} = {}) {
  const pathVar = (env && (env.PATH || env.Path)) || '';
  const searchPath = (name) => findOnPath(name, pathVar, platform, checkExecutable);

  if (platform === 'win32') {
    if (searchPath('curl.exe')) return { kind: 'curl', command: 'curl.exe' };
    const sysRoot = (env && (env.SystemRoot || env.SYSTEMROOT)) || 'C:\\Windows';
    const sysCurl = path.win32.join(sysRoot, 'System32', 'curl.exe');
    if (!UNSAFE_WIN32_PATH_RE.test(sysCurl) && checkExecutable(sysCurl, platform)) {
      return { kind: 'curl', command: `"${sysCurl}"` };
    }
    const nodeBin = (!isElectron && typeof execPath === 'string' && execPath && checkExecutable(execPath, platform))
      ? execPath
      : searchPath('node.exe');
    if (nodeBin && !UNSAFE_WIN32_PATH_RE.test(nodeBin)) return { kind: 'node', bin: nodeBin };
    return null;
  }

  if (searchPath('curl')) return { kind: 'curl', command: 'curl' };
  if (checkExecutable('/usr/bin/curl', platform)) return { kind: 'curl', command: '/usr/bin/curl' };
  const nodeBin = (!isElectron && typeof execPath === 'string' && execPath && checkExecutable(execPath, platform))
    ? execPath
    : searchPath('node');
  if (nodeBin && !UNSAFE_POSIX_PATH_RE.test(nodeBin)) return { kind: 'node', bin: nodeBin };
  return null;
}

function quotePosixSingle(value) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Tiny standalone Node client used only when `curl` is absent (e.g. minimal Linux containers). */
const NODE_GATE_CLIENT_SOURCE = `'use strict';
const fs = require('node:fs');
const http = require('node:http');
const MAX_STDIN = ${MAX_BODY_BYTES};
const cfg = JSON.parse(fs.readFileSync('${READ_GATE_CONFIG_FILE}', 'utf8'));
const chunks = [];
let size = 0;
process.stdin.on('data', (c) => {
  size += c.length;
  if (size > MAX_STDIN) process.exit(1);
  chunks.push(c);
});
process.stdin.on('end', () => {
  const body = Buffer.concat(chunks);
  const req = http.request(cfg.url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + cfg.token,
      'Content-Type': 'application/json',
      'Content-Length': body.length,
    },
    timeout: 5000,
  }, (res) => {
    const out = [];
    res.on('data', (c) => out.push(c));
    res.on('end', () => {
      if (res.statusCode !== 200) process.exit(1);
      if (process.argv[2] === '--answer') {
        process.stdout.write(Buffer.concat(out));
        return;
      }
      if (Buffer.concat(out).toString() !== ${JSON.stringify(ALLOW_RESPONSE)}) process.exit(1);
      if (process.argv[2] === '--allow') process.stdout.write(${JSON.stringify(ALLOW_HOOK_JSON + '\n')});
    });
  });
  req.on('timeout', () => { req.destroy(); process.exit(1); });
  req.on('error', () => process.exit(1));
  req.end(body);
});
`;

/**
 * Writes the per-launch helper config (mode 0600, no secrets in `hooks.json` or `argv`) into
 * `<launchDir>/.agents/` and returns the `PreToolUse` commands. A verified Lazy MCP call
 * produces no output so agy's normal permission flow still runs. `gated` prints the gate's own
 * answer (empty: the tool runs as usual; otherwise the hook decision the gate wrote) and falls
 * back to the fixed `deny`; `advisory` prints the gate's answer too but prints nothing when the
 * gate cannot answer, for checks whose only job is to help a call that would fail anyway.
 */
function writeReadGateHookAssets(agentsDir, { url, token, runner, denyFile, platform = process.platform }) {
  const fallback = platform === 'win32' ? `type ${denyFile}` : `cat ${denyFile}`;
  if (runner.kind === 'curl') {
    const curlConfig = [
      `url = "${url}"`,
      `header = "Authorization: Bearer ${token}"`,
      'header = "Content-Type: application/json"',
      'request = "POST"',
      'noproxy = "*"',
      'silent',
      'fail',
      'max-time = 5',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(agentsDir, READ_GATE_CURL_FILE), curlConfig, { encoding: 'utf8', mode: 0o600 });
    const curl = `${runner.command} -q -K ${READ_GATE_CURL_FILE} --data-binary @-`;
    if (platform === 'win32') {
      const check = `${curl} | "%SystemRoot%\\System32\\findstr.exe" /x /l /c:${ALLOW_TOKEN} >nul`;
      return {
        readFile: `${check} && echo ${ALLOW_HOOK_JSON} || ${fallback}`,
        lazyMcp: `${check} && type nul || ${fallback}`,
        gated: `${curl} || ${fallback}`,
        advisory: `${curl} || type nul`,
      };
    }
    const check = `decision=$(${curl}) && [ "$decision" = "$(printf '${ALLOW_TOKEN}\\r')" ]`;
    return {
      readFile: `${check} && printf '%s\\n' '${ALLOW_HOOK_JSON}' || ${fallback}`,
      lazyMcp: `${check} || ${fallback}`,
      gated: `answer=$(${curl}) && printf '%s' "$answer" || ${fallback}`,
      advisory: `answer=$(${curl}) && printf '%s' "$answer" || true`,
    };
  }
  if (runner.kind === 'node') {
    fs.writeFileSync(
      path.join(agentsDir, READ_GATE_CONFIG_FILE),
      `${JSON.stringify({ url, token })}\n`,
      { encoding: 'utf8', mode: 0o600 },
    );
    fs.writeFileSync(
      path.join(agentsDir, READ_GATE_SCRIPT_FILE),
      NODE_GATE_CLIENT_SOURCE,
      { encoding: 'utf8', mode: 0o600 },
    );
    const bin = platform === 'win32' ? `"${runner.bin}"` : quotePosixSingle(runner.bin);
    return {
      readFile: `${bin} ${READ_GATE_SCRIPT_FILE} --allow || ${fallback}`,
      lazyMcp: `${bin} ${READ_GATE_SCRIPT_FILE} || ${fallback}`,
      gated: `${bin} ${READ_GATE_SCRIPT_FILE} --answer || ${fallback}`,
      advisory: `${bin} ${READ_GATE_SCRIPT_FILE} --answer || ${platform === 'win32' ? 'type nul' : 'true'}`,
    };
  }
  throw new Error(`Unsupported read gate runner kind: ${runner?.kind}`);
}

/**
 * Starts the per-launch loopback HTTP validator inside `agy-acp.js`.
 * Callers bind `getActiveSessionId()` and `getAppDataDir()` dynamically so the gate starts
 * during `initialize` and unlocks for the opened session once `session/new` or `session/resume`
 * completes. `decide(payload)` answers the hooks that print the gate's answer (`gated` and
 * `advisory`): `{ body }` is sent as it is, `null` leaves the payload to the checks here.
 * Always closes cleanly without keeping sockets alive on exit.
 */
function createReadFileGate({ getAppDataDir, getActiveSessionId, getServerNames = () => [], denyReason, runner, decide = null, onVerifiedSubagent = null, platform = process.platform }) {
  const token = crypto.randomBytes(32).toString('base64url');
  const denyBody = `${JSON.stringify({ decision: 'deny', reason: denyReason })}\n`;
  const sockets = new Set();
  let closed = false;

  const respond = (res, status, body) => {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, {
      'content-type': status === 200 ? 'text/plain' : 'application/json',
      'content-length': Buffer.byteLength(body),
      connection: 'close',
    });
    res.end(body);
  };

  const server = http.createServer((req, res) => {
    if (closed || req.method !== 'POST' || req.url !== GATE_PATH || !tokenMatches(req.headers.authorization, token)) {
      req.resume();
      respond(res, 403, denyBody);
      return;
    }
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on('data', (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        rejected = true;
        respond(res, 413, denyBody);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (rejected) return;
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        respond(res, 400, denyBody);
        return;
      }
      const activeSessionId = getActiveSessionId();
      if (
        typeof onVerifiedSubagent === 'function'
        && isObject(parsed)
        && parsed.hookEventName === 'PreToolUse'
        && typeof activeSessionId === 'string'
        && SESSION_ID_RE.test(activeSessionId)
        && typeof parsed.rootConversationId === 'string'
        && parsed.rootConversationId === activeSessionId
        && typeof parsed.conversationId === 'string'
        && SESSION_ID_RE.test(parsed.conversationId)
        && parsed.conversationId !== activeSessionId
      ) {
        try {
          onVerifiedSubagent(parsed.conversationId, activeSessionId);
        } catch {
          // ignore observer failure; gate decision still runs fail-closed
        }
      }
      let decided = null;
      try {
        decided = typeof decide === 'function' ? decide(parsed) : null;
      } catch {
        respond(res, 500, denyBody);
        return;
      }
      if (decided && typeof decided.body === 'string') {
        respond(res, 200, decided.body);
        return;
      }
      if (parsed?.hookEventName === 'PreToolUse' && LAZY_MCP_TOOLS.includes(parsed.toolCall?.name)) {
        const server = lazyMcpServerName(parsed.toolCall.args);
        if (server && getServerNames().includes(server)) respond(res, 200, ALLOW_RESPONSE);
        else respond(res, 403, denyBody);
        return;
      }
      const verdict = evaluateReadFileHookPayload(parsed, {
        appDataDir: getAppDataDir(),
        activeSessionId,
        denyReason,
        platform,
      });
      if (verdict.decision === 'allow') respond(res, 200, ALLOW_RESPONSE);
      else respond(res, 403, denyBody);
    });
    req.on('error', () => {
      if (!rejected) respond(res, 400, denyBody);
    });
  });

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  const ready = new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Could not read loopback gate port'));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}${GATE_PATH}`,
        token,
        runner,
      });
    });
  });
  // Prevent unhandled rejection if startup fails before `openSession` awaits `ready`.
  ready.catch(() => {});

  const close = () => {
    if (closed) return;
    closed = true;
    for (const socket of sockets) {
      try { socket.destroy(); } catch { /* ignore */ }
    }
    sockets.clear();
    try { server.close(); } catch { /* ignore */ }
  };

  return { ready, close };
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function whatwgPathSegment(segment) {
  // Match Node's pathToFileURL / WHATWG file URL path-segment encoding across platforms.
  const preEscaped = segment.replace(/[%#?\\[\]^|]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return new URL(`file:///_/${preEscaped}`).pathname.slice(3);
}

/**
 * Builds a fast redactor that replaces host-side `agy` step offload paths under `roots`
 * (both `file://` URIs and filesystem paths) with `<offloaded: <filename>>` in ACP tool
 * updates forwarded to Cindy, without altering `agy`'s own model context or unrelated project paths.
 */
function createOffloadPathRedactor({ roots = [], platform = process.platform } = {}) {
  const isWin = platform === 'win32';
  const flags = isWin ? 'gi' : 'g';
  const fileNamePattern = '((?:output\\.txt|media_\\d{1,10}(?:_[0-9a-fA-F]{8})?\\.[A-Za-z0-9]{1,10}))(?![A-Za-z0-9_/-]|\\.[A-Za-z0-9])';
  const uriSuffix = `/brain/[A-Za-z0-9_-]{1,128}/\\.system_generated/steps/\\d{1,10}/${fileNamePattern}`;
  const pathSep = isWin ? '(?:\\\\\\\\|[\\\\/])' : '/';
  const pathSuffix = `${pathSep}brain${pathSep}[A-Za-z0-9_-]{1,128}${pathSep}\\.system_generated${pathSep}steps${pathSep}\\d{1,10}${pathSep}${fileNamePattern}`;

  const seen = new Set();
  const uriPrefixes = [];
  const pathPrefixes = [];
  const uriSegmentPattern = (segment) => {
    const variants = [...new Set([
      segment,
      whatwgPathSegment(segment),
      encodeURIComponent(segment),
    ])].map(escapeRegExp);
    return variants.length === 1 ? variants[0] : `(?:${variants.join('|')})`;
  };

  for (const rawRoot of roots) {
    if (typeof rawRoot !== 'string' || !rawRoot) continue;
    const trimmed = rawRoot.replace(isWin ? /[\\/]+$/ : /\/+$/, '');
    if (!trimmed) continue;
    const key = isWin ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) continue;
    seen.add(key);

    if (isWin) {
      const driveMatch = /^([A-Za-z]):[\\/](.*)$/.exec(trimmed);
      if (!driveMatch) continue;
      const drive = escapeRegExp(driveMatch[1]);
      const segments = driveMatch[2].split(/[\\/]+/).filter(Boolean);
      const uriSegments = segments.map(uriSegmentPattern);
      uriPrefixes.push(`file://(?:localhost)?/${drive}(?::|%3[aA])${uriSegments.length ? `/${uriSegments.join('/')}` : ''}`);
      const pathSegments = segments.map(escapeRegExp);
      pathPrefixes.push(`${drive}:${pathSegments.length ? `${pathSep}${pathSegments.join(pathSep)}` : ''}`);
    } else {
      if (!trimmed.startsWith('/')) continue;
      const segments = trimmed.split('/').filter(Boolean);
      if (segments.length === 0) continue;
      const uriSegments = segments.map(uriSegmentPattern);
      uriPrefixes.push(`file://(?:localhost)?/${uriSegments.join('/')}`);
      pathPrefixes.push(`/${segments.map(escapeRegExp).join('/')}`);
    }
  }

  const uriRegex = uriPrefixes.length ? new RegExp(`(?:${uriPrefixes.join('|')})${uriSuffix}`, flags) : null;
  const pathBoundary = isWin ? '(?<![A-Za-z0-9_\\\\/.:-])' : '(?<![A-Za-z0-9_/.:-])';
  const pathRegex = pathPrefixes.length ? new RegExp(`${pathBoundary}(?:${pathPrefixes.join('|')})${pathSuffix}`, flags) : null;

  const redactText = (text) => {
    if (typeof text !== 'string' || (!uriRegex && !pathRegex)) return text;
    const hasNeedle = isWin ? text.toLowerCase().includes('.system_generated') : text.includes('.system_generated');
    if (!hasNeedle) return text;
    let out = text;
    if (uriRegex && (isWin ? out.toLowerCase().includes('file://') : out.includes('file://'))) {
      out = out.replace(uriRegex, '<offloaded: $1>');
    }
    if (pathRegex && (isWin ? out.toLowerCase().includes('.system_generated') : out.includes('.system_generated'))) {
      out = out.replace(pathRegex, '<offloaded: $1>');
    }
    return out;
  };

  const redactValue = (value, depth = 0) => {
    if (typeof value === 'string') return redactText(value);
    if (depth >= MAX_REDACT_DEPTH || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      let changed = false;
      const next = new Array(value.length);
      for (let i = 0; i < value.length; i += 1) {
        const item = redactValue(value[i], depth + 1);
        if (item !== value[i]) changed = true;
        next[i] = item;
      }
      return changed ? next : value;
    }
    const skipData = typeof value.mimeType === 'string' || BINARY_CONTENT_TYPES.has(value.type);
    let changed = false;
    const next = {};
    for (const [k, v] of Object.entries(value)) {
      const updated = (skipData && k === 'data') ? v : redactValue(v, depth + 1);
      if (updated !== v) changed = true;
      next[k] = updated;
    }
    return changed ? next : value;
  };

  const redactToolUpdate = (update) => {
    if (!isObject(update) || (!uriRegex && !pathRegex)) return update;
    let next = update;
    if (update.rawOutput !== undefined) {
      const rawOutput = redactValue(update.rawOutput, 0);
      if (rawOutput !== update.rawOutput) next = { ...next, rawOutput };
    }
    if (update.content !== undefined) {
      const content = redactValue(update.content, 0);
      if (content !== update.content) next = { ...next, content };
    }
    return next;
  };

  return { redactText, redactToolUpdate };
}

module.exports = {
  GATE_PATH,
  OFFLOAD_FILE_RE,
  READ_FILE_TOOL,
  READ_GATE_CONFIG_FILE,
  READ_GATE_CURL_FILE,
  READ_GATE_SCRIPT_FILE,
  SESSION_ID_RE,
  STEP_INDEX_RE,
  createOffloadPathRedactor,
  createReadFileGate,
  detectReadGateRunner,
  evaluateReadFileHookPayload,
  extractAcpReadFilePath,
  extractReadFilePath,
  findOnPath,
  hasAcpReadFilePathFields,
  isAllowedOffloadedReadPath,
  normalizeReadFilePath,
  writeReadGateHookAssets,
};
