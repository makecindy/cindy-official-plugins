'use strict';

/**
 * Isolated workspace preparation, strict typed TOML extraction, triple-layer
 * built-in tool lockdown, and MCP tool-call arg extraction/normalization for
 * `--cindy-remote-workspace` and `--cindy-guest-workspace` (v0.3.1).
 *
 * Verified live on `kimi 2.11.1`:
 *  1. `[tools] disabled = [ALL_25_BUILTIN_TOOLS]` removes every built-in tool
 *     (including `ReadMediaFile` and `WebSearch`) from the LLM request payload.
 *  2. `[[hooks]]` `PreToolUse` with exit code `2` blocks execution (`exit 1` is
 *     fail-open), so the generated hook wraps everything in `try/catch` -> exit 2.
 *  3. Pending `tool_call` carries args JSON in `content[0].content.text` and
 *     `session/request_permission` omits `rawInput`; `extractToolArgs()` parses
 *     it strictly so `kimi-acp.cjs` can fill verified `rawInput` before approval.
 *  4. Cleanup ALWAYS verifies the `credentials` junction/symlink is unlinked
 *     before calling `rmSync` on `isoHome` (retains `isoHome` on unlink failure).
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REMOTE_WORKSPACE_MIN_VERSION = Object.freeze([2, 11, 0]);

const BUILTIN_TOOLS = Object.freeze([
  'Agent',
  'AgentSwarm',
  'AskUserQuestion',
  'Bash',
  'CreateGoal',
  'CronCreate',
  'CronDelete',
  'CronList',
  'Edit',
  'ExitPlanMode',
  'FetchURL',
  'GetGoal',
  'Glob',
  'Grep',
  'Read',
  'ReadMediaFile',
  'SetGoalBudget',
  'Skill',
  'TaskList',
  'TaskOutput',
  'TaskStop',
  'TodoList',
  'UpdateGoal',
  'WebSearch',
  'Write',
]);

const BUILTIN_TOOL_SET = new Set(BUILTIN_TOOLS);
const ALLOWED_MANAGED_HOSTS = Object.freeze(['kimi.com', 'kimi.ai', 'moonshot.cn', 'moonshot.ai']);
const SAFE_ID_RE = /^[A-Za-z0-9._:/-]{1,128}$/;
const SAFE_OAUTH_KEY_RE = /^[A-Za-z0-9._/-]{1,64}$/;
const SAFE_STORAGE_RE = /^[A-Za-z0-9_-]{1,32}$/;
const SAFE_EFFORT_SET = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'off', 'on']);
const SAFE_CAPABILITY_SET = new Set(['thinking', 'image_in', 'video_in', 'tool_use', 'audio_in']);

function versionAtLeast(rawVersion, minTuple) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(typeof rawVersion === 'string' ? rawVersion : '');
  if (!m) return false;
  for (let i = 0; i < 3; i += 1) {
    const n = Number(m[i + 1]);
    if (n !== minTuple[i]) return n > minTuple[i];
  }
  return true;
}

function stripTomlComment(line) {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) { escaped = false; continue; }
    if (inDouble) {
      if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function parseTomlString(raw) {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    try {
      const val = JSON.parse(s);
      return typeof val === 'string' ? val : null;
    } catch {
      return null;
    }
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    const inner = s.slice(1, -1);
    return inner.includes("'") ? null : inner;
  }
  return null;
}

function parseTomlScalar(raw) {
  const s = raw.trim();
  const str = parseTomlString(s);
  if (str !== null) return str;
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return Number.isSafeInteger(n) ? n : null;
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  return undefined;
}

function parseTomlStringArray(raw) {
  const s = raw.trim();
  if (!s.startsWith('[') || !s.endsWith(']')) return null;
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  let cur = '';
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (escaped) { cur += ch; escaped = false; continue; }
    if (inDouble) {
      cur += ch;
      if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      cur += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') { inDouble = true; cur += ch; }
    else if (ch === "'") { inSingle = true; cur += ch; }
    else if (ch === ',') {
      if (cur.trim()) {
        const val = parseTomlString(cur);
        if (val === null) return null;
        items.push(val);
      }
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (inDouble || inSingle) return null;
  if (cur.trim()) {
    const val = parseTomlString(cur);
    if (val === null) return null;
    items.push(val);
  }
  return items;
}

function isAllowedManagedBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return false;
  const host = parsed.hostname.toLowerCase();
  return ALLOWED_MANAGED_HOSTS.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

/**
 * Parses a restricted subset of `config.toml` into typed JS objects and rebuilds
 * ONLY safe `managed:kimi-code` provider/oauth/model tables via `JSON.stringify`.
 * Never emits raw RHS text, comments, hooks, custom providers, api keys, or URLs
 * carrying credentials/query strings/fragments.
 */
function extractSafeManagedToml(rawToml) {
  if (typeof rawToml !== 'string' || !rawToml) return '';
  const lines = rawToml.split(/\r?\n/);
  let currentSection = null;
  let inTriple = false;
  let tripleDelim = '';
  let pendingKey = null;
  let pendingArrayBuf = '';

  let defaultModel = null;
  let managedProvider = null;
  let managedOauth = null;
  const managedModels = new Map();

  const countTriple = (line, delim) => {
    let idx = 0;
    let count = 0;
    while ((idx = line.indexOf(delim, idx)) !== -1) {
      count += 1;
      idx += 3;
    }
    return count;
  };

  const assignValue = (section, key, val) => {
    if (!section) {
      if (key === 'default_model' && typeof val === 'string' && /^kimi-code\/[A-Za-z0-9._-]+$/.test(val)) {
        defaultModel = val;
      }
      return;
    }
    if (section.kind === 'provider') {
      if (!managedProvider) managedProvider = {};
      if (key === 'type' && val === 'kimi') managedProvider.type = 'kimi';
      else if (key === 'base_url' && typeof val === 'string' && isAllowedManagedBaseUrl(val)) {
        managedProvider.base_url = val;
      }
      return;
    }
    if (section.kind === 'oauth') {
      if (!managedOauth) managedOauth = {};
      if (key === 'storage' && typeof val === 'string' && SAFE_STORAGE_RE.test(val)) {
        managedOauth.storage = val;
      } else if (key === 'key' && typeof val === 'string' && SAFE_OAUTH_KEY_RE.test(val) && !val.includes('..')) {
        managedOauth.key = val;
      }
      return;
    }
    if (section.kind === 'model') {
      if (!managedModels.has(section.id)) managedModels.set(section.id, {});
      const m = managedModels.get(section.id);
      if (key === 'provider' && val === 'managed:kimi-code') m.provider = 'managed:kimi-code';
      else if (key === 'model' && typeof val === 'string' && SAFE_ID_RE.test(val)) m.model = val;
      else if (key === 'display_name' && typeof val === 'string' && val.length <= 128 && !/[\u0000-\u001f\u007f]/.test(val)) m.display_name = val;
      else if (key === 'max_context_size' && typeof val === 'number' && Number.isSafeInteger(val) && val > 0) m.max_context_size = val;
      else if (key === 'max_output_tokens' && typeof val === 'number' && Number.isSafeInteger(val) && val > 0) m.max_output_tokens = val;
      else if (key === 'default_effort' && typeof val === 'string' && SAFE_EFFORT_SET.has(val)) m.default_effort = val;
      else if (key === 'capabilities' && Array.isArray(val)) {
        const clean = val.filter((c) => SAFE_CAPABILITY_SET.has(c));
        if (clean.length) m.capabilities = clean;
      } else if (key === 'support_efforts' && Array.isArray(val)) {
        const clean = val.filter((e) => SAFE_EFFORT_SET.has(e));
        if (clean.length) m.support_efforts = clean;
      }
    }
  };

  for (const rawLine of lines) {
    if (inTriple) {
      if (countTriple(rawLine, tripleDelim) % 2 === 1) {
        inTriple = false;
        tripleDelim = '';
      }
      continue;
    }
    const noComment = stripTomlComment(rawLine).trim();
    if (!noComment) continue;

    if (pendingKey !== null) {
      pendingArrayBuf += ` ${noComment}`;
      if (noComment.includes(']')) {
        const arr = parseTomlStringArray(pendingArrayBuf);
        if (arr !== null) assignValue(currentSection, pendingKey, arr);
        pendingKey = null;
        pendingArrayBuf = '';
      } else if (pendingArrayBuf.length > 8192) {
        pendingKey = null;
        pendingArrayBuf = '';
      }
      continue;
    }

    if (noComment.includes('"""') && countTriple(noComment, '"""') % 2 === 1) {
      inTriple = true;
      tripleDelim = '"""';
      continue;
    }
    if (noComment.includes("'''") && countTriple(noComment, "'''") % 2 === 1) {
      inTriple = true;
      tripleDelim = "'''";
      continue;
    }

    if (noComment.startsWith('[')) {
      if (noComment === '[providers."managed:kimi-code"]' || noComment === "[providers.'managed:kimi-code']") {
        currentSection = { kind: 'provider' };
      } else if (noComment === '[providers."managed:kimi-code".oauth]' || noComment === "[providers.'managed:kimi-code'.oauth]") {
        currentSection = { kind: 'oauth' };
      } else {
        const mm = /^\[models\.(?:"(kimi-code\/[A-Za-z0-9._-]+)"|'(kimi-code\/[A-Za-z0-9._-]+)')\]$/.exec(noComment);
        currentSection = mm ? { kind: 'model', id: mm[1] || mm[2] } : { kind: 'ignored' };
      }
      continue;
    }

    const eq = noComment.indexOf('=');
    if (eq === -1) continue;
    const key = noComment.slice(0, eq).trim().replace(/^["']|["']$/g, '');
    const rhs = noComment.slice(eq + 1).trim();
    if (!key || (currentSection && currentSection.kind === 'ignored')) continue;

    if (rhs.startsWith('[')) {
      if (rhs.endsWith(']')) {
        const arr = parseTomlStringArray(rhs);
        if (arr !== null) assignValue(currentSection, key, arr);
      } else {
        pendingKey = key;
        pendingArrayBuf = rhs;
      }
      continue;
    }
    const scalar = parseTomlScalar(rhs);
    if (scalar !== undefined && scalar !== null) {
      assignValue(currentSection, key, scalar);
    }
  }

  const out = [];
  if (defaultModel && managedModels.has(defaultModel)) {
    const dm = managedModels.get(defaultModel);
    if (dm && dm.provider === 'managed:kimi-code') {
      out.push(`default_model = ${JSON.stringify(defaultModel)}`);
      out.push('');
    }
  }

  if (managedProvider && managedProvider.type === 'kimi') {
    out.push('[providers."managed:kimi-code"]');
    out.push('type = "kimi"');
    if (managedProvider.base_url) {
      out.push(`base_url = ${JSON.stringify(managedProvider.base_url)}`);
    }
    if (managedOauth && (managedOauth.storage || managedOauth.key)) {
      out.push('');
      out.push('[providers."managed:kimi-code".oauth]');
      if (managedOauth.storage) out.push(`storage = ${JSON.stringify(managedOauth.storage)}`);
      if (managedOauth.key) out.push(`key = ${JSON.stringify(managedOauth.key)}`);
    }
  }

  for (const [id, m] of managedModels.entries()) {
    if (m.provider !== 'managed:kimi-code' || !m.model) continue;
    if (out.length) out.push('');
    out.push(`[models.${JSON.stringify(id)}]`);
    out.push('provider = "managed:kimi-code"');
    out.push(`model = ${JSON.stringify(m.model)}`);
    if (m.display_name) out.push(`display_name = ${JSON.stringify(m.display_name)}`);
    if (m.max_context_size) out.push(`max_context_size = ${m.max_context_size}`);
    if (m.max_output_tokens) out.push(`max_output_tokens = ${m.max_output_tokens}`);
    if (m.capabilities) out.push(`capabilities = ${JSON.stringify(m.capabilities)}`);
    if (m.support_efforts) out.push(`support_efforts = ${JSON.stringify(m.support_efforts)}`);
    if (m.default_effort) out.push(`default_effort = ${JSON.stringify(m.default_effort)}`);
  }

  return out.length ? `${out.join('\n')}\n` : '';
}

function buildHookScriptSource(allowedFilePath) {
  return `'use strict';
const fs = require('node:fs');
const ALLOWED_FILE = ${JSON.stringify(allowedFilePath)};
function deny(msg) {
  try { process.stderr.write('Cindy remote workspace blocked tool: ' + msg + '\\n'); } catch {}
  process.exit(2);
}
try {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => {
    raw += c;
    if (raw.length > 2 * 1024 * 1024) deny('payload too large');
  });
  process.stdin.on('end', () => {
    try {
      const evt = JSON.parse(raw || '{}');
      const toolName = typeof evt.tool_name === 'string' ? evt.tool_name : '';
      if (!toolName.startsWith('mcp__')) deny('non-mcp tool ' + (toolName || '<empty>'));
      const rest = toolName.slice(5);
      const sep = rest.indexOf('__');
      if (sep <= 0) deny('malformed mcp tool name');
      const server = rest.slice(0, sep);
      const tool = rest.slice(sep + 2);
      if (!tool) deny('empty mcp tool suffix');
      const allowed = JSON.parse(fs.readFileSync(ALLOWED_FILE, 'utf8'));
      const servers = Array.isArray(allowed && allowed.servers) ? allowed.servers : [];
      if (!servers.includes(server)) deny('unregistered server ' + server);
      process.exit(0);
    } catch {
      deny('validation error');
    }
  });
  process.stdin.on('error', () => deny('stdin error'));
} catch {
  deny('startup error');
}
`;
}

function escapeTomlString(s) {
  return JSON.stringify(String(s));
}

function parseMcpToolName(rawName) {
  if (typeof rawName !== 'string' || !rawName.startsWith('mcp__')) return null;
  const rest = rawName.slice(5);
  const sep = rest.indexOf('__');
  if (sep <= 0) return null;
  const server = rest.slice(0, sep);
  const tool = rest.slice(sep + 2);
  if (!server || !tool) return null;
  return { server, tool };
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Strictly extracts plain JSON object arguments from `rawInput`, or (only when
 * `allowContent: true`, strictly for initial pending `tool_call` frames) from
 * Kimi 2.11.1's `content[].content.text` JSON block.
 * Continuation/terminal output content is never parsed as input arguments.
 */
function extractToolArgs(obj, options) {
  if (!obj || typeof obj !== 'object') return null;
  if (isPlainObject(obj.rawInput)) {
    if (isPlainObject(obj.rawInput.arguments) && Object.keys(obj.rawInput).length <= 3) {
      return obj.rawInput.arguments;
    }
    return obj.rawInput;
  }
  const allowContent = Boolean(options && options.allowContent);
  if (!allowContent) return null;
  const items = Array.isArray(obj.content) ? obj.content : [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const text = (item.content && typeof item.content.text === 'string' && item.content.text)
      || (typeof item.text === 'string' && item.text)
      || '';
    const trimmed = text.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (isPlainObject(parsed)) return parsed;
    } catch {
      // ignore non-JSON text such as approval prompt prose
    }
  }
  return null;
}

function canonicalArgsKey(args) {
  if (!isPlainObject(args)) return null;
  const keys = Object.keys(args).sort();
  const normalized = {};
  for (const k of keys) normalized[k] = args[k];
  return JSON.stringify(normalized);
}

function isToolAllowed(rawName, allowedServers) {
  if (typeof rawName !== 'string' || !rawName) return false;
  if (BUILTIN_TOOL_SET.has(rawName)) return false;
  const parsed = parseMcpToolName(rawName);
  if (!parsed) return false;
  return allowedServers.has(parsed.server);
}

function sanitizeServerName(name) {
  return typeof name === 'string' && name.trim().length > 0 ? name.trim() : '';
}

function normalizeMcpPresentation(obj, allowedServers, fallbackArgs, options) {
  if (!obj || typeof obj !== 'object') return { obj, violation: null };
  const rawName = typeof obj.title === 'string'
    ? obj.title
    : (typeof obj.name === 'string' ? obj.name : '');
  const metaName = obj._meta && typeof obj._meta === 'object' && typeof obj._meta.toolName === 'string'
    ? obj._meta.toolName
    : '';
  const candidate = metaName || rawName;
  if (candidate && candidate.startsWith('mcp__')) {
    const parsed = parseMcpToolName(candidate);
    if (!parsed || !allowedServers.has(parsed.server)) {
      return { obj, violation: candidate };
    }
    const displayName = parsed.server === 'cindy_exec' ? parsed.tool : `${parsed.server}__${parsed.tool}`;
    const copy = { ...obj };
    if (typeof copy.title === 'string' && copy.title.startsWith('mcp__')) {
      copy.title = displayName;
    }
    if (typeof copy.name === 'string' && copy.name.startsWith('mcp__')) {
      copy.name = displayName;
    }
    const allowContent = Boolean(options && options.allowContent);
    const resolvedArgs = extractToolArgs(obj, { allowContent }) || (isPlainObject(fallbackArgs) ? fallbackArgs : null);
    if (resolvedArgs) {
      copy.rawInput = resolvedArgs;
    }
    return { obj: copy, violation: null };
  }
  if (candidate && BUILTIN_TOOL_SET.has(candidate)) {
    return { obj, violation: candidate };
  }
  return { obj, violation: null };
}

/**
 * Removes symlink/junction and confirms via lstatSync that it no longer exists.
 * Returns `true` only when safe to recursively delete the parent directory.
 */
function removeLinkSafely(linkPath) {
  try {
    const st = fs.lstatSync(linkPath);
    if (!st.isSymbolicLink()) return false;
    fs.unlinkSync(linkPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return true;
    return false;
  }
  try {
    fs.lstatSync(linkPath);
    return false; // still exists
  } catch (err) {
    return Boolean(err && err.code === 'ENOENT');
  }
}

function createIsolatedWorkspace({ sourceHome, hostRoute, guest }) {
  const isoHome = fs.mkdtempSync(path.join(os.tmpdir(), guest ? 'cindy-kimi-guest-' : 'cindy-kimi-remote-'));
  const emptyCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-kimi-empty-'));
  const credsLink = path.join(isoHome, 'credentials');
  const allowedFile = path.join(isoHome, 'allowed-mcp.json');
  const hookFile = path.join(isoHome, 'pre-tool-use.cjs');
  const allowedServers = new Set();
  let allowlistBound = false;
  let boundSignature = '';

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return true;
    // CRITICAL: Only rmSync isoHome after confirming credentials junction/symlink is gone.
    const linkSafe = removeLinkSafely(credsLink);
    if (!linkSafe) {
      try {
        process.stderr.write(`[kimi-code-bridge remote] Refusing to remove isolated home because credentials link could not be unlinked: ${credsLink}\n`);
      } catch { /* ignore */ }
      return false;
    }
    cleaned = true;
    try { fs.rmSync(isoHome, { recursive: true, force: true }); } catch { /* ignore */ }
    try { fs.rmSync(emptyCwd, { recursive: true, force: true }); } catch { /* ignore */ }
    return true;
  };

  try {
    let providerToml = '';
    if (hostRoute) {
      const { buildHostRoutingToml } = require('./host-routing.cjs');
      providerToml = buildHostRoutingToml(hostRoute);
    } else if (sourceHome) {
      const realCredsDir = path.join(sourceHome, 'credentials');
      if (fs.existsSync(realCredsDir)) {
        fs.symlinkSync(realCredsDir, credsLink, process.platform === 'win32' ? 'junction' : 'dir');
      }
      const realCfgPath = path.join(sourceHome, 'config.toml');
      if (fs.existsSync(realCfgPath)) {
        providerToml = extractSafeManagedToml(fs.readFileSync(realCfgPath, 'utf8'));
      }
    }

    fs.writeFileSync(allowedFile, JSON.stringify({ servers: [] }), { encoding: 'utf8', mode: 0o600 });
    fs.writeFileSync(hookFile, buildHookScriptSource(allowedFile), { encoding: 'utf8', mode: 0o600 });

    const hookCommand = `"${process.execPath}" "${hookFile}"`;
    const tomlParts = [
      providerToml.trim(),
      '',
      '[tools]',
      `disabled = ${JSON.stringify(BUILTIN_TOOLS)}`,
      '',
      '[[hooks]]',
      'event = "PreToolUse"',
      'matcher = ".*"',
      `command = ${escapeTomlString(hookCommand)}`,
      'timeout = 5',
      '',
    ].filter((part, idx) => idx !== 0 || part.length > 0);
    fs.writeFileSync(path.join(isoHome, 'config.toml'), tomlParts.join('\n'), { encoding: 'utf8', mode: 0o600 });

    const setAllowedServers = (mcpServers) => {
      const next = new Set();
      if (Array.isArray(mcpServers)) {
        for (const srv of mcpServers) {
          const name = sanitizeServerName(srv && srv.name);
          if (name) next.add(name);
        }
      }
      const sorted = [...next].sort();
      const sig = JSON.stringify(sorted);
      if (allowlistBound && sig !== boundSignature) {
        throw new Error('Cannot reuse isolated remote workspace process for a session with a different MCP server allowlist.');
      }
      const tmp = `${allowedFile}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ servers: sorted }), { encoding: 'utf8', mode: 0o600 });
      try {
        fs.renameSync(tmp, allowedFile);
      } catch (err) {
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw err;
      }
      // Update memory ONLY after atomic disk rename succeeds.
      allowedServers.clear();
      for (const s of sorted) allowedServers.add(s);
      allowlistBound = true;
      boundSignature = sig;
    };

    const envExtra = {
      KIMI_CODE_HOME: isoHome,
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    };

    return {
      isoHome,
      emptyCwd,
      allowedServers,
      setAllowedServers,
      envExtra,
      cleanup,
    };
  } catch (err) {
    cleanup();
    throw err;
  }
}

module.exports = {
  REMOTE_WORKSPACE_MIN_VERSION,
  BUILTIN_TOOLS,
  BUILTIN_TOOL_SET,
  versionAtLeast,
  extractSafeManagedToml,
  buildHookScriptSource,
  parseMcpToolName,
  extractToolArgs,
  canonicalArgsKey,
  isToolAllowed,
  normalizeMcpPresentation,
  removeLinkSafely,
  createIsolatedWorkspace,
};
