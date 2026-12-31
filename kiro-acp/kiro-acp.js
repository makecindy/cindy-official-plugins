'use strict';

/**
 * ACP engine entry for Cindy (`harnesses[].entry`).
 *
 * Cindy starts this file in raw-stdio mode, one process per task. It locates the
 * local Kiro CLI, starts its ACP agent and adapts model selection across
 * the native and legacy ACP protocols. Diagnostics are written to stderr.
 *
 * When kiro-cli exits, we wait for remaining stdout bytes to drain before exiting so
 * final ACP responses or errors are never truncated.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  INSTALL_COMMAND,
  clearUsageCache,
  killTree,
  parseListModelsJson,
  readEngineMode,
  readModelCatalogCache,
  resolveKiroLaunchChoice,
  runKiroCommand,
  spawnKiro,
  touchActiveTimestamp,
  writeModelCatalogCache,
} = require('./resolve-kiro.js');
const { GUEST_AGENT_NAME, REMOTE_AGENT_NAME, createBridgeState, escapeRuleExpansion } = require('./bridge.js');
const { createMcpProxy } = require('./mcp-proxy.js');
const {
  ACCOUNT_DIR_EXIT_CODE,
  accountDirProblem,
  buildAccountEnv,
  cindyStoreDirOf,
  ensureAccountSubdirs,
  isIsolationUnverified,
  parseAccountDirArg,
} = require('./kiro-account-dir.js');

const STDIN_END_GRACE_MS = 5_000;
const SIGNAL_GRACE_MS = 1_500;
const FLUSH_TIMEOUT_MS = 2_000;
const NOT_FOUND_EXIT_CODE = 127;
const REMOTE_WORKSPACE_EXIT_CODE = 78;
const DEFAULT_SILENCE_WARN_MS = 15_000;
const SILENCE_WARN_ATTEMPTS = 3;
const DEFAULT_CONFIG_MERGE_WAIT_MS = 5_000;
const ACP_ARGS = Object.freeze(['acp']);
const REMOTE_ACP_ARGS = Object.freeze(['acp', '--agent-engine', 'v3', '--workspace-trust=trusted']);
const ENGINE_MODE_V2_ARGS = Object.freeze(['acp', '--agent-engine', 'v2']);
const ENGINE_MODE_V3_ARGS = Object.freeze(['acp', '--agent-engine', 'v3']);

const argv = Array.isArray(process.argv) ? process.argv : [];
const isGuestWorkspace = argv.includes('--cindy-guest-workspace');
const isHostToolsOnly = argv.includes('--cindy-host-tools-only');
const isRemoteWorkspace = argv.includes('--cindy-remote-workspace') || isGuestWorkspace;

function silenceWarnMs() {
  const raw = Number.parseInt(process.env.KIRO_ACP_SILENCE_WARN_MS || '', 10);
  return Number.isFinite(raw) && raw >= 100 ? raw : DEFAULT_SILENCE_WARN_MS;
}

function configMergeWaitMs() {
  const raw = Number.parseInt(process.env.KIRO_ACP_CONFIG_WAIT_MS || '', 10);
  return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_CONFIG_MERGE_WAIT_MS;
}

/** Diagnostics go to stderr only: stdout carries ACP JSON-RPC and must stay clean. */
function log(line) {
  try {
    process.stderr.write(`[kiro-acp] ${line}\n`);
  } catch {
    // stderr unavailable during shutdown
  }
}

function isRemoteWorkspaceLaunch(argv) {
  const args = Array.isArray(argv) ? argv : [];
  return args.includes('--cindy-remote-workspace') || args.includes('--cindy-guest-workspace');
}

function exitAfterStderr(line, code) {
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    process.exit(code);
  };
  try {
    process.stderr.write(line + '\n', finish);
  } catch {
    finish();
  }
  const timer = setTimeout(finish, 1_000);
  if (typeof timer.unref === 'function') timer.unref();
}

function describe(error) {
  if (!error) return 'unknown error';
  return error.code ? `${error.code}: ${error.message}` : String(error.message || error);
}

function exitCodeFor(code, signal) {
  if (typeof code === 'number') return code;
  if (signal && os.constants.signals[signal]) return 128 + os.constants.signals[signal];
  return 1;
}

function listenForStop(stop) {
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  if (process.platform === 'win32') signals.push('SIGBREAK');
  for (const signal of signals) process.on(signal, stop);
  return () => {
    for (const signal of signals) process.off(signal, stop);
  };
}

function buildGuestEnv(sandbox, baseEnv) {
  const env = { ...(baseEnv || process.env) };
  delete env.KIRO_API_KEY;
  delete env.KIRO_TEST_DB_PATH;
  env.KIRO_HOME = sandbox.kiroHome;
  env.KIRO_DAEMON_DIR = sandbox.daemonDir;
  env.XDG_CONFIG_HOME = sandbox.kiroHome;
  env.XDG_STATE_HOME = sandbox.daemonDir;
  env.XDG_CACHE_HOME = sandbox.daemonDir;
  return env;
}

/**
 * Keep the same-account login data store (never copied or read) while isolating
 * settings, agents, sessions, daemon state, and caches in the host-tools sandbox.
 */
function buildHostToolsEnv(sandbox, baseEnv) {
  const env = { ...(baseEnv || process.env) };
  for (const key of Object.keys(env)) {
    const upper = key.toUpperCase();
    if (upper === 'KIRO_API_KEY' || upper === 'KIRO_TEST_DB_PATH') delete env[key];
  }
  env.KIRO_HOME = sandbox.kiroHome;
  env.KIRO_DAEMON_DIR = sandbox.daemonDir;
  env.XDG_CONFIG_HOME = sandbox.kiroHome;
  env.XDG_STATE_HOME = sandbox.daemonDir;
  env.XDG_CACHE_HOME = sandbox.daemonDir;
  return env;
}

// eslint-disable-next-line no-control-regex
const STORAGE_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;
const MAX_STORAGE_DIR_LENGTH = 1024;

function validateStorageDirectory(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, error: 'storageDirectory is required' };
  if (raw.length > MAX_STORAGE_DIR_LENGTH || STORAGE_CONTROL_RE.test(raw)) {
    return { ok: false, error: 'storageDirectory path is invalid' };
  }
  if (!path.isAbsolute(raw)) return { ok: false, error: 'storageDirectory must be an absolute path' };
  try {
    try {
      fs.lstatSync(raw);
    } catch (error) {
      if (error && error.code === 'ENOENT') {
        fs.mkdirSync(raw, { recursive: true, mode: 0o700 });
      } else {
        throw error;
      }
    }
    const resolved = fs.realpathSync(raw);
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) return { ok: false, error: 'storageDirectory is not a directory' };
    fs.accessSync(resolved, fs.constants.R_OK | fs.constants.W_OK);
    return { ok: true, dir: resolved };
  } catch (error) {
    const reason = error && error.code
      ? `${error.code}: ${error.message || ''}`.trim()
      : String(error && error.message ? error.message : error);
    return { ok: false, error: reason };
  }
}

function ensureStorageSubdir(dir) {
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error;
    fs.mkdirSync(dir, { mode: 0o700 });
    stat = fs.lstatSync(dir);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`storageDirectory contains a symlink or non-directory at "${path.basename(dir)}"`);
  }
}

const SAFE_STORED_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_STORED_SESSION_BYTES = 4 * 1024 * 1024;
const MAX_STORED_INDEX_BYTES = 16 * 1024 * 1024;

function isCanonicalInside(rootReal, targetReal) {
  if (typeof rootReal !== 'string' || typeof targetReal !== 'string') return false;
  const relative = path.relative(rootReal, targetReal);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function realDirectoryWithoutLink(candidate, parentReal) {
  try {
    const stat = fs.lstatSync(candidate);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
    const real = fs.realpathSync(candidate);
    if (!isCanonicalInside(parentReal, real)) return null;
    return real;
  } catch {
    return null;
  }
}

/**
 * Prove that a Kiro ACP session belongs to the bound host-tools storage directory.
 * Accepts only Kiro's canonical sessions/<bucket>/<sessionId>/session.json plus a
 * matching session-index/<bucket>.jsonl whose latest record for the session is add.
 */
function hasStoredSessionInStorageDir(storageDir, sessionId) {
  if (typeof storageDir !== 'string' || !storageDir || typeof sessionId !== 'string') return false;
  if (!SAFE_STORED_ID_RE.test(sessionId)) return false;
  try {
    const storageReal = fs.realpathSync(storageDir);
    const sessionsRoot = path.join(storageReal, 'sessions');
    const indexRoot = path.join(storageReal, 'session-index');
    const sessionsReal = realDirectoryWithoutLink(sessionsRoot, storageReal);
    const indexReal = realDirectoryWithoutLink(indexRoot, storageReal);
    if (!sessionsReal || !indexReal) return false;

    const matches = [];
    for (const entry of fs.readdirSync(sessionsReal, { withFileTypes: true })) {
      const bucket = entry.name;
      if (!SAFE_STORED_ID_RE.test(bucket)) continue;
      const bucketReal = realDirectoryWithoutLink(path.join(sessionsReal, bucket), sessionsReal);
      if (!bucketReal) continue;
      const sessionReal = realDirectoryWithoutLink(path.join(bucketReal, sessionId), bucketReal);
      if (!sessionReal) continue;
      const sessionFile = path.join(sessionReal, 'session.json');
      let fileStat;
      try {
        fileStat = fs.lstatSync(sessionFile);
      } catch {
        continue;
      }
      if (fileStat.isSymbolicLink() || !fileStat.isFile() || fileStat.size > MAX_STORED_SESSION_BYTES) continue;
      let fileReal;
      try {
        fileReal = fs.realpathSync(sessionFile);
      } catch {
        continue;
      }
      if (!isCanonicalInside(sessionReal, fileReal)) continue;
      let parsed;
      try {
        parsed = JSON.parse(fs.readFileSync(fileReal, 'utf8'));
      } catch {
        continue;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.id !== sessionId) continue;
      matches.push(bucket);
    }
    if (matches.length !== 1) return false;
    const bucket = matches[0];

    const indexFile = path.join(indexReal, `${bucket}.jsonl`);
    let indexStat;
    try {
      indexStat = fs.lstatSync(indexFile);
    } catch {
      return false;
    }
    if (indexStat.isSymbolicLink() || !indexStat.isFile() || indexStat.size > MAX_STORED_INDEX_BYTES) return false;
    const indexFileReal = fs.realpathSync(indexFile);
    if (!isCanonicalInside(indexReal, indexFileReal)) return false;
    const wanted = `${bucket}/${sessionId}`;
    let latest = null;
    for (const line of fs.readFileSync(indexFileReal, 'utf8').split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let record;
      try {
        record = JSON.parse(trimmed);
      } catch {
        return false;
      }
      if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
      if (record.op !== 'add' && record.op !== 'remove') return false;
      if (typeof record.sessionPath !== 'string') return false;
      const parts = record.sessionPath.split('/');
      if (parts.length !== 2 || parts[0] !== bucket || !SAFE_STORED_ID_RE.test(parts[1])) return false;
      if (record.sessionPath === wanted) latest = record.op;
    }
    return latest === 'add';
  } catch {
    return false;
  }
}

function writeFileAtomically(targetPath, content) {
  const dir = path.dirname(targetPath);
  const fileName = path.basename(targetPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dirStat = fs.lstatSync(dir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`agent configuration directory is a symlink or non-directory at "${path.basename(dir)}"`);
  }
  const tempPath = path.join(
    dir,
    `.${fileName}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  let fd;
  try {
    fd = fs.openSync(tempPath, 'wx', 0o600);
    fs.writeFileSync(fd, content, 'utf8');
    if (typeof fs.fsyncSync === 'function') fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    // rename replaces the directory entry itself and never follows a symlink at targetPath.
    fs.renameSync(tempPath, targetPath);
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tempPath); } catch {}
    throw error;
  }
}

function detachSandboxLinks(linkPaths) {
  for (const linkPath of linkPaths) {
    try {
      const stat = fs.lstatSync(linkPath);
      if (stat.isSymbolicLink()) {
        fs.unlinkSync(linkPath);
      } else if (stat.isDirectory()) {
        fs.rmdirSync(linkPath);
      }
    } catch {
      // Already detached or never created.
    }
  }
}

function createWorkspaceSandbox(guest, hostToolsOnly = false) {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    guest ? 'cindy-kiro-guest-' : (hostToolsOnly ? 'cindy-kiro-host-tools-' : 'cindy-kiro-remote-'),
  ));
  const workDir = guest ? path.join(root, 'work') : root;
  const agentsDir = path.join(workDir, '.kiro', 'agents');
  const isolatedHome = guest || hostToolsOnly;
  const kiroHome = isolatedHome ? path.join(root, 'kiro-home') : null;
  const daemonDir = isolatedHome ? path.join(root, 'daemon') : null;
  const kiroHomeAgentsDir = kiroHome ? path.join(kiroHome, 'agents') : null;
  const agentName = guest ? GUEST_AGENT_NAME : REMOTE_AGENT_NAME;
  fs.mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  if (isolatedHome) {
    fs.mkdirSync(kiroHome, { recursive: true, mode: 0o700 });
    fs.mkdirSync(kiroHomeAgentsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
  }
  let activeAgentsDirs = [agentsDir];
  if (isolatedHome) activeAgentsDirs.push(kiroHomeAgentsDir);
  const linkedPaths = [];
  let boundStorageDir = null;

  const writeAgentConfig = (mcpServerNames, systemPromptText) => {
    const tools = Array.isArray(mcpServerNames)
      ? mcpServerNames
        .filter((name) => typeof name === 'string' && name.trim().length > 0)
        .map((name) => `@${name.trim()}`)
      : [];
    const basePrompt = hostToolsOnly
      ? 'You are operating in a Cindy host-tools-only app session. All actions MUST be performed solely through the single attached Cindy HTTP MCP server. Built-in file, shell, web, and personal tools are disabled.'
      : (guest
          ? 'You are operating inside an isolated Cindy guest workspace. All project files, commands, and web fetches MUST go solely through the host-approved Cindy MCP tools attached to this session.'
          : 'You are operating on a Cindy remote workspace. All project files and shell commands exist on the remote computer and MUST be accessed solely through the Cindy MCP tools attached to this session.');
    const appendix = !isolatedHome && typeof systemPromptText === 'string' && systemPromptText.trim()
      ? `\n\n${escapeRuleExpansion(systemPromptText.trim())}`
      : '';
    const description = hostToolsOnly
      ? 'Isolated Cindy host-tools-only app agent (single HTTP MCP server only; built-in and user tools disabled)'
      : (guest
          ? 'Isolated Cindy guest workspace agent (host-approved MCP tools only; built-in local, web fetch, personal config, and history disabled)'
          : 'Isolated Cindy remote workspace agent (remote MCP tools only, local built-in tools disabled)');
    const agentConfig = isolatedHome
      ? {
        name: agentName,
        description,
        prompt: basePrompt,
        mcpServers: {},
        includeMcpJson: false,
        tools,
        allowedTools: tools,
        resources: [],
        hooks: {},
      }
      : {
        name: agentName,
        description,
        prompt: `${basePrompt}${appendix}`,
        tools,
      };
    const serialized = JSON.stringify(agentConfig, null, 2) + '\n';
    for (const dir of activeAgentsDirs) {
      writeFileAtomically(path.join(dir, `${agentName}.json`), serialized);
    }
  };

  const bindStorageDirectory = (rawStorageDir) => {
    if (!hostToolsOnly) {
      return { ok: false, error: 'Storage directory binding is only supported in host-tools-only mode.' };
    }
    try {
      const validation = validateStorageDirectory(rawStorageDir);
      if (!validation.ok) return validation;
      const resolvedStorageDir = validation.dir;
      if (boundStorageDir && boundStorageDir !== resolvedStorageDir) {
        return { ok: false, error: 'process is already bound to a different storageDirectory' };
      }
      const sessionsDir = path.join(resolvedStorageDir, 'sessions');
      const sessionIndexDir = path.join(resolvedStorageDir, 'session-index');
      const workspaceDir = path.join(resolvedStorageDir, 'workspace');
      const workspaceKiroDir = path.join(workspaceDir, '.kiro');
      const storageAgentsDir = path.join(workspaceKiroDir, 'agents');
      ensureStorageSubdir(sessionsDir);
      ensureStorageSubdir(sessionIndexDir);
      ensureStorageSubdir(workspaceDir);
      ensureStorageSubdir(workspaceKiroDir);
      ensureStorageSubdir(storageAgentsDir);
      const bindLink = (linkName, targetDir) => {
        const linkPath = path.join(kiroHome, linkName);
        try {
          const stat = fs.lstatSync(linkPath);
          if (stat.isSymbolicLink()) {
            const existingTarget = fs.readlinkSync(linkPath);
            if (path.resolve(path.dirname(linkPath), existingTarget) === targetDir) {
              if (!linkedPaths.includes(linkPath)) linkedPaths.push(linkPath);
              return;
            }
            fs.unlinkSync(linkPath);
          } else if (stat.isDirectory()) {
            fs.rmSync(linkPath, { recursive: true, force: true });
          } else {
            fs.unlinkSync(linkPath);
          }
        } catch (error) {
          if (!error || error.code !== 'ENOENT') throw error;
        }
        fs.symlinkSync(targetDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
        if (!linkedPaths.includes(linkPath)) linkedPaths.push(linkPath);
      };
      bindLink('sessions', sessionsDir);
      bindLink('session-index', sessionIndexDir);
      boundStorageDir = resolvedStorageDir;
      activeAgentsDirs = [storageAgentsDir, kiroHomeAgentsDir, agentsDir];
      return { ok: true, resolvedStorageDir, workspaceDir };
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error) };
    }
  };

  const hasStoredSession = (sessionId) => {
    if (!hostToolsOnly || !boundStorageDir) return false;
    return hasStoredSessionInStorageDir(boundStorageDir, sessionId);
  };

  // Seed empty tools before first session/new so initial agent discovery loads cleanly.
  writeAgentConfig([]);

  const cleanup = () => {
    detachSandboxLinks(linkedPaths);
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors on exit.
    }
  };

  return {
    dir: workDir,
    root,
    kiroHome,
    daemonDir,
    writeAgentConfig,
    bindStorageDirectory: hostToolsOnly ? bindStorageDirectory : undefined,
    hasStoredSession: hostToolsOnly ? hasStoredSession : undefined,
    cleanup,
  };
}

function run(kiroPath, account) {
  const engineMode = readEngineMode();
  if (isRemoteWorkspace && engineMode === 'v2') {
    exitAfterStderr(
      '[kiro-acp] Engine mode "v2" is not supported for isolated remote workspaces; select Auto or v3 in plugin settings.',
      REMOTE_WORKSPACE_EXIT_CODE,
    );
    return;
  }
  const cacheOpts = account ? { cacheRoot: account.cacheRoot } : undefined;
  let remoteSandbox = null;
  if (isRemoteWorkspace) {
    try {
      remoteSandbox = createWorkspaceSandbox(isGuestWorkspace, isHostToolsOnly);
    } catch (error) {
      exitAfterStderr(
        `[kiro-acp] Could not prepare isolated ${isGuestWorkspace ? 'guest' : (isHostToolsOnly ? 'host-tools-only' : 'remote')} workspace directory (${describe(error)}).`,
        REMOTE_WORKSPACE_EXIT_CODE,
      );
      return;
    }
  }

  // The launch directory must never replace the project cwd in ACP messages.
  let launchDir = remoteSandbox?.dir;
  if (!isRemoteWorkspace) {
    try {
      launchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-kiro-local-'));
    } catch (error) {
      log(`could not create local launch directory, inheriting cwd (${describe(error)})`);
    }
  }
  function cleanupLaunchDir() {
    if (!launchDir) return;
    if (remoteSandbox) remoteSandbox.cleanup();
    else {
      try {
        fs.rmSync(launchDir, { recursive: true, force: true });
      } catch (error) {
        log(`could not clean local launch directory (${describe(error)})`);
      }
    }
    launchDir = null;
  }

  const spawnArgs = isRemoteWorkspace
    ? REMOTE_ACP_ARGS
    : (engineMode === 'v3' ? ENGINE_MODE_V3_ARGS : (engineMode === 'v2' ? ENGINE_MODE_V2_ARGS : ACP_ARGS));
  const baseEnv = account ? account.env : process.env;
  const childEnv = isGuestWorkspace
    ? buildGuestEnv(remoteSandbox, baseEnv)
    : (isHostToolsOnly ? buildHostToolsEnv(remoteSandbox, baseEnv) : baseEnv);
  let child;
  const isolationLabel = isGuestWorkspace ? ' (guest isolated)' : (isHostToolsOnly ? ' (host-tools-only isolated)' : '');
  log(`starting ${kiroPath} ${spawnArgs.join(' ')}${isolationLabel}${account ? ' (isolated account)' : ''}`);
  try {
    child = spawnKiro(kiroPath, spawnArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnv,
      ...(launchDir ? { cwd: launchDir } : {}),
    });
  } catch (error) {
    cleanupLaunchDir();
    exitAfterStderr(`[kiro-acp] Could not start Kiro CLI at ${kiroPath} (${describe(error)}).`, NOT_FOUND_EXIT_CODE);
    return;
  }

  let childExited = false;
  let firstChildByte = false;
  let silenceTimer = null;
  let silenceWarnings = 0;
  let finished = false;
  let stopCode = null;
  let forceTimer = null;
  let catalogRefreshStarted = false;

  let blocked = false;
  let outputTimer;
  let childClosed = false;
  let exitStatus;
  let flushed = false;
  // Only extra replies from the current bridge call or its timers can queue.
  const pending = [];

  function armOutputTimeout(ms) {
    clearTimeout(outputTimer);
    outputTimer = setTimeout(() => {
      log('timed out waiting for output to flush');
      if (childExited) finish(stopCode ?? (exitStatus || 1));
      else stop('SIGTERM');
    }, ms);
  }

  function writeLine(line) {
    if (finished) return;
    if (blocked) {
      pending.push(line);
      return;
    }
    if (!process.stdout.write(line + '\n')) {
      blocked = true;
      process.stdout.once('drain', onDrain);
      armOutputTimeout(childExited ? FLUSH_TIMEOUT_MS : 30_000);
    }
  }

  const isProxiedRemoteWorkspace = isRemoteWorkspace && !isGuestWorkspace && !isHostToolsOnly;
  const mcpProxy = isProxiedRemoteWorkspace && process.env.KIRO_ACP_MCP_ALIAS !== '0'
    ? createMcpProxy({
      log: (line) => {
        try { process.stderr.write(`${line}\n`); } catch { /* ignore */ }
      },
    })
    : null;

  function restoreAliasTitleFields(outgoing) {
    if (!mcpProxy || !outgoing || typeof outgoing !== 'object') return outgoing;
    const fixTitle = (obj) => {
      if (!obj || typeof obj !== 'object' || typeof obj.title !== 'string') return obj;
      const restored = mcpProxy.restoreTitle(obj.title);
      return restored !== obj.title ? { ...obj, title: restored } : obj;
    };
    if (outgoing.method === 'session/update' && outgoing.params && outgoing.params.update) {
      const nextUpdate = fixTitle(outgoing.params.update);
      if (nextUpdate !== outgoing.params.update) {
        return { ...outgoing, params: { ...outgoing.params, update: nextUpdate } };
      }
    }
    if (outgoing.method === 'session/request_permission' && outgoing.params && outgoing.params.toolCall) {
      const nextToolCall = fixTitle(outgoing.params.toolCall);
      if (nextToolCall !== outgoing.params.toolCall) {
        return { ...outgoing, params: { ...outgoing.params, toolCall: nextToolCall } };
      }
    }
    return outgoing;
  }

  function writeToCindy(outgoing) {
    writeLine(JSON.stringify(restoreAliasTitleFields(outgoing)));
  }

  function onDrain() {
    blocked = false;
    clearTimeout(outputTimer);
    if (childExited) armOutputTimeout(FLUSH_TIMEOUT_MS);
    while (!blocked && pending.length) writeLine(pending.shift());
    // Give waiting client control messages a chance before more agent output
    // can fill stdout again. Both readers still stop on backpressure.
    if (!childExited) readClient();
    readAgent();
    maybeFinish();
  }

  function writeToAgent(outgoing) {
    try {
      child.stdin.write(JSON.stringify(outgoing) + '\n');
    } catch {
      // EPIPE after kiro-cli exited; exit handler takes care of shutdown.
    }
  }

  const cachedCatalog = isGuestWorkspace ? null : readModelCatalogCache(cacheOpts);
  const initialContextWindows = cachedCatalog && cachedCatalog.contextWindows && typeof cachedCatalog.contextWindows === 'object'
    ? cachedCatalog.contextWindows
    : null;
  const fallbackModels = initialContextWindows ? Object.keys(initialContextWindows) : null;
  const defaultModelId = cachedCatalog && typeof cachedCatalog.defaultModel === 'string' ? cachedCatalog.defaultModel : null;

  const stopSilenceWatch = () => {
    clearTimeout(silenceTimer);
    silenceTimer = null;
  };

  const scheduleSilenceWatch = () => {
    if (firstChildByte || childExited || silenceWarnings >= SILENCE_WARN_ATTEMPTS) return;
    silenceTimer = setTimeout(() => {
      silenceTimer = null;
      if (firstChildByte || childExited) return;
      silenceWarnings += 1;
      log(`kiro-cli has not sent any ACP output after ${silenceWarnings * (silenceWarnMs() / 1000)}s (pid ${child.pid}); it may be waiting on sign-in, policy, or another Kiro process`);
      scheduleSilenceWatch();
    }, silenceWarnMs());
    if (typeof silenceTimer.unref === 'function') silenceTimer.unref();
  };

  const finish = (code) => {
    if (finished) return;
    finished = true;
    stopSilenceWatch();
    clearTimeout(forceTimer);
    clearTimeout(outputTimer);
    process.stdout.off('drain', onDrain);
    const done = () => {
      cleanupLaunchDir();
      process.exit(code);
    };
    if (mcpProxy) {
      mcpProxy.close().catch(() => {}).then(done);
    } else {
      done();
    }
  };

  function maybeFinish() {
    if (!childClosed || blocked || finished) return;
    if (!flushed) {
      flushed = true;
      for (const out of bridge.flushAll()) writeToCindy(out);
      if (blocked) return;
    }
    // A successful write below the high-water mark need not emit drain.
    process.stdout.write('', () => finish(stopCode ?? exitStatus));
  }

  const terminate = () => {
    if (childExited) return;
    if (process.platform === 'win32') {
      killTree(child);
      return;
    }
    killTree(child, 'SIGTERM');
    setTimeout(() => {
      if (!childExited) killTree(child, 'SIGKILL');
    }, SIGNAL_GRACE_MS).unref();
  };

  const stop = (signal, explicitCode) => {
    if (stopCode !== null) return;
    log(`received ${signal || 'SIGTERM'}, stopping kiro-cli`);
    stopCode = typeof explicitCode === 'number'
      ? explicitCode
      : 128 + (os.constants.signals[signal] || os.constants.signals.SIGTERM);
    if (mcpProxy) mcpProxy.close().catch(() => {});
    terminate();
    setTimeout(() => finish(stopCode), SIGNAL_GRACE_MS + 300).unref();
  };

  const bridge = createBridgeState(writeToCindy, {
    asyncConfigWaitMs: configMergeWaitMs(),
    contextWindows: initialContextWindows,
    fallbackModels,
    defaultModelId,
    guestWorkspace: isGuestWorkspace,
    hostToolsOnly: isHostToolsOnly,
    proxyEnv: isGuestWorkspace ? {} : undefined,
    remoteWorkspace: remoteSandbox
      ? {
        dir: remoteSandbox.dir,
        writeAgentConfig: remoteSandbox.writeAgentConfig,
        ...(isHostToolsOnly ? {
          bindStorageDirectory: remoteSandbox.bindStorageDirectory,
          hasStoredSession: remoteSandbox.hasStoredSession,
        } : {}),
      }
      : null,
    restoreTitle: mcpProxy ? (title) => mcpProxy.restoreTitle(title) : null,
    onBuiltinToolsDiscovered: mcpProxy ? (names) => mcpProxy.updateBuiltinTools(names) : null,
    onSessionClose: mcpProxy ? (sessionId) => mcpProxy.releaseSession(sessionId) : null,
    onAuthRequired: () => {
      // Guest sessions never read or mutate persistent host/account usage caches.
      if (!isGuestWorkspace) {
        clearUsageCache(cacheOpts);
      }
    },
    onRemoteViolation: () => {
      stop('SIGTERM', REMOTE_WORKSPACE_EXIT_CODE);
    },
    sendToAgent: writeToAgent,
    logStderr: (line) => {
      try { process.stderr.write(`${line}\n`); } catch { /* ignore */ }
    },
  });

  if (!isGuestWorkspace) {
    touchActiveTimestamp(Date.now(), cacheOpts);
  }

  const maybeRefreshCatalogAsync = () => {
    if (isGuestWorkspace || isHostToolsOnly || catalogRefreshStarted) return;
    catalogRefreshStarted = true;
    const catalogAgeMs = cachedCatalog && typeof cachedCatalog.updatedAt === 'number'
      ? Date.now() - cachedCatalog.updatedAt
      : Infinity;
    if (catalogAgeMs <= 30 * 60 * 1000) return;
    runKiroCommand(kiroPath, ['chat', '--list-models', '-f', 'json'], 8000, {
      cwd: os.tmpdir(),
      env: childEnv,
    }).then((res) => {
      if (!res.ok) return;
      const parsed = parseListModelsJson(res.stdout);
      if (Object.keys(parsed.contextWindows).length > 0) {
        bridge.setContextWindows(parsed.contextWindows);
        writeModelCatalogCache({
          updatedAt: Date.now(),
          defaultModel: parsed.defaultModel,
          contextWindows: parsed.contextWindows,
        }, cacheOpts);
      }
    }).catch(() => {});
  };

  function handleAgentLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch {
      writeLine(line);
      return;
    }
    if (mcpProxy && msg && msg.id !== undefined && msg.id !== null && (msg.result || msg.error)) {
      mcpProxy.bindPendingResponse(msg.id, msg);
    }
    const { toClient, toAgent } = bridge.handleAgentMessage(msg);
    for (const out of toClient) {
      writeToCindy(out);
    }
    for (const req of toAgent) {
      writeToAgent(req);
    }
  }

  function dispatchClientMessage(msg) {
    const result = bridge.handleClientMessage(msg);
    const { forward, respond, toAgent } = result;
    if (respond) {
      for (const out of respond) {
        writeToCindy(out);
      }
    }
    if (forward) {
      writeToAgent(forward);
    }
    if (toAgent) {
      for (const req of toAgent) {
        writeToAgent(req);
      }
    }
    return result;
  }

  async function handleClientMessage(msg) {
    let registered = false;
    let pendingRequestId = null;
    let sessionKey;
    if (
      mcpProxy && msg && typeof msg === 'object'
      && (msg.method === 'session/new' || msg.method === 'session/load' || msg.method === 'session/resume')
      && msg.params && typeof msg.params === 'object'
      && Array.isArray(msg.params.mcpServers)
      && msg.params.mcpServers.length > 0
    ) {
      const hasId = msg.id !== undefined && msg.id !== null;
      if (hasId) pendingRequestId = msg.id;
      if (msg.method !== 'session/new' && typeof msg.params.sessionId === 'string' && msg.params.sessionId.trim()) {
        sessionKey = msg.params.sessionId.trim();
      }
      if (pendingRequestId !== null || sessionKey) {
        const originalServers = msg.params.mcpServers;
        try {
          const rewritten = await mcpProxy.register(originalServers, {
            warmup: true,
            ...(sessionKey ? { sessionKey } : {}),
            ...(pendingRequestId !== null ? { pendingRequestId } : {}),
          });
          if (rewritten !== originalServers && Array.isArray(rewritten)) {
            msg = { ...msg, params: { ...msg.params, mcpServers: rewritten } };
            registered = true;
          }
        } catch {
          log('mcp relay unavailable; keeping direct MCP servers');
        }
      }
    }
    const result = dispatchClientMessage(msg);
    if (registered && (!result || !result.forward)) {
      if (pendingRequestId !== null) mcpProxy.releasePending(pendingRequestId);
      else if (sessionKey) mcpProxy.releaseSession(sessionKey);
    }
  }

  async function handleClientLine(line) {
    if (!line || !line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch {
      try { child.stdin.write(line + '\n'); } catch { /* ignore */ }
      return;
    }
    await handleClientMessage(msg);
  }

  // Cancellations may skip slow MCP discovery ahead of them, but must never
  // overtake an earlier queued prompt of the same session.
  const queuedPromptCounts = new Map();
  const sessionIdOf = (msg) => (
    msg && msg.params && typeof msg.params.sessionId === 'string'
      ? msg.params.sessionId.trim()
      : ''
  );
  let stdinChain = Promise.resolve();
  function enqueueClientLine(line) {
    if (!line) return;
    let parsed = null;
    if (line.includes('"session/cancel"') || line.includes('"session/prompt"')) {
      try { parsed = JSON.parse(line); } catch { parsed = null; }
    }
    if (parsed && parsed.method === 'session/cancel') {
      const sid = sessionIdOf(parsed);
      if (!sid || !(queuedPromptCounts.get(sid) > 0)) {
        dispatchClientMessage(parsed);
        return;
      }
    }
    if (parsed && parsed.method === 'session/prompt') {
      const sid = sessionIdOf(parsed);
      if (sid) {
        queuedPromptCounts.set(sid, (queuedPromptCounts.get(sid) || 0) + 1);
        const task = stdinChain.then(() => handleClientMessage(parsed)).catch(() => {
          log('client input handling failed');
        });
        stdinChain = task.finally(() => {
          const remaining = (queuedPromptCounts.get(sid) || 1) - 1;
          if (remaining > 0) queuedPromptCounts.set(sid, remaining);
          else queuedPromptCounts.delete(sid);
        });
        return;
      }
    }
    stdinChain = stdinChain.then(() => handleClientLine(line)).catch(() => {
      log('client input handling failed');
    });
  }

  child.on('error', (error) => {
    if (child.pid === undefined) {
      cleanupLaunchDir();
      childExited = true;
      finished = true;
      exitAfterStderr(`[kiro-acp] Could not start Kiro CLI at ${kiroPath} (${describe(error)}).`, NOT_FOUND_EXIT_CODE);
      return;
    }
    process.stderr.write(`[kiro-acp] Kiro CLI process error: ${describe(error)}\n`);
  });

  child.on('spawn', () => {
    log(`kiro-cli started (pid ${child.pid})`);
    scheduleSilenceWatch();
  });

  child.on('exit', (code, signal) => {
    childExited = true;
    stopSilenceWatch();
    if (mcpProxy) mcpProxy.close().catch(() => {});
    log(`kiro-cli exited (code=${code === null ? 'null' : code}, signal=${signal || 'none'})`);
    exitStatus = exitCodeFor(code, signal);
    armOutputTimeout(FLUSH_TIMEOUT_MS);
  });
  child.once('close', () => {
    childClosed = true;
    maybeFinish();
  });

  // Pull only while writable. Keep the remainder of a multi-line chunk
  // untouched until drain, even if the child exits in the meantime.
  function lineReader(stream, handleLine, onEnd, onFirstByte) {
    let buffer = '';
    let ended = false;
    let complete = false;
    function read() {
      while (!blocked && !complete) {
        const index = buffer.indexOf('\n');
        if (index !== -1) {
          const line = buffer.slice(0, index).replace(/\r$/, '');
          buffer = buffer.slice(index + 1);
          if (line) handleLine(line);
        } else if (ended) {
          complete = true;
          if (buffer) handleLine(buffer.replace(/\r$/, ''));
          buffer = '';
          if (onEnd) onEnd();
        } else {
          const chunk = stream.read();
          if (chunk === null) return;
          if (onFirstByte) {
            onFirstByte();
            onFirstByte = null;
          }
          buffer += chunk;
        }
      }
    }
    stream.setEncoding('utf8');
    stream.on('readable', read);
    stream.once('end', () => {
      ended = true;
      read();
    });
    return read;
  }

  const readClient = lineReader(process.stdin, enqueueClientLine, () => {
    stdinChain.finally(() => {
      try { child.stdin.end(); } catch { /* ignore */ }
    });
  });
  const readAgent = lineReader(child.stdout, handleAgentLine, null, () => {
    firstChildByte = true;
    stopSilenceWatch();
    maybeRefreshCatalogAsync();
  });
  child.stdin.on('error', () => {
    // EPIPE after kiro-cli exited; exit handler takes care of shutdown.
  });
  child.stderr.pipe(process.stderr, { end: false });

  process.stdin.on('end', () => {
    log('stdin ended');
    stdinChain.finally(() => {
      try { child.stdin.end(); } catch { /* ignore */ }
      if (childExited || forceTimer) return;
      forceTimer = setTimeout(terminate, STDIN_END_GRACE_MS);
      forceTimer.unref();
    });
  });

  process.stdout.on('close', () => stop('SIGTERM'));
  process.stdout.on('error', () => {
    stop('SIGTERM');
  });

  listenForStop(stop);
  // Cindy runs this entry in an Electron utility process that also carries an IPC
  // channel. That channel can be closed by the host while the stdio relay is still
  // meant to serve a task; closing it must not kill kiro-cli. Shutdown is driven by
  // stdin EOF and signals only.
  process.on('disconnect', () => {
    log('IPC channel disconnected; keeping the stdio relay alive');
  });
  process.on('uncaughtException', (error) => {
    try {
      process.stderr.write(`[kiro-acp] internal error: ${describe(error)}\n`);
    } catch {
      // ignore
    }
    stop('SIGTERM');
  });

  process.on('exit', () => {
    if (mcpProxy) mcpProxy.close().catch(() => {});
    if (!childExited) killTree(child, 'SIGKILL');
    cleanupLaunchDir();
  });
}

if (isGuestWorkspace) {
  exitAfterStderr(
    '[kiro-acp] Cross-account guest workspaces are temporarily disabled until Kiro credentials can be delivered without copying them. Kiro CLI was not started.',
    REMOTE_WORKSPACE_EXIT_CODE,
  );
} else if (isHostToolsOnly && !argv.includes('--cindy-remote-workspace')) {
  exitAfterStderr(
    '[kiro-acp] Host-tools-only workspaces require --cindy-remote-workspace. Kiro CLI was not started.',
    REMOTE_WORKSPACE_EXIT_CODE,
  );
} else {
  let account = null;
  const parsedAccount = parseAccountDirArg(argv);
  if (parsedAccount.present) {
    if (parsedAccount.error) {
      exitAfterStderr(
        `[kiro-acp] Invalid account directory argument: ${parsedAccount.error}. Refusing to fall back to the default Kiro login.`,
        ACCOUNT_DIR_EXIT_CODE,
      );
      return;
    }
    const problem = accountDirProblem(parsedAccount.accountDir);
    if (problem) {
      exitAfterStderr(
        `[kiro-acp] Isolated account directory is unavailable: ${problem}. Refusing to fall back to the default Kiro login.`,
        ACCOUNT_DIR_EXIT_CODE,
      );
      return;
    }
    if (isIsolationUnverified(parsedAccount.accountDir)) {
      exitAfterStderr(
        '[kiro-acp] Isolated account sign-in has not been verified inside its directory. Sign in again in Cindy Model Providers; refusing to fall back to the default Kiro login.',
        ACCOUNT_DIR_EXIT_CODE,
      );
      return;
    }
    try {
      ensureAccountSubdirs(parsedAccount.accountDir);
    } catch (error) {
      exitAfterStderr(
        `[kiro-acp] Could not prepare isolated account directory (${describe(error)}). Refusing to fall back to the default Kiro login.`,
        ACCOUNT_DIR_EXIT_CODE,
      );
      return;
    }
    account = {
      dir: parsedAccount.accountDir,
      env: buildAccountEnv(parsedAccount.accountDir, process.env),
      cacheRoot: cindyStoreDirOf(parsedAccount.accountDir),
    };
  }
  const choice = resolveKiroLaunchChoice();
  if (choice.path) {
    run(choice.path, account);
  } else if (choice.source === 'chosen') {
    exitAfterStderr(
      `[kiro-acp] The kiro-cli chosen in plugin settings is no longer available at ${choice.chosen}. Update it in Kiro Harness settings or switch back to automatic search, then start the task again.`,
      NOT_FOUND_EXIT_CODE,
    );
  } else {
    exitAfterStderr(
      `[kiro-acp] Kiro CLI (kiro-cli) was not found on this computer. Install it with "${INSTALL_COMMAND}" and sign in with "kiro-cli login", then start the task again.`,
      NOT_FOUND_EXIT_CODE,
    );
  }
}
