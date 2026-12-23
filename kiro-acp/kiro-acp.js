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
const { GUEST_AGENT_NAME, REMOTE_AGENT_NAME, createBridgeState } = require('./bridge.js');
const {
  ACCOUNT_DIR_EXIT_CODE,
  accountDirProblem,
  buildAccountEnv,
  cindyStoreDirOf,
  ensureAccountSubdirs,
  isIsolationUnverified,
  kiroAuthDataDirForEnv,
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

function sqliteQuoteIdentifier(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function copySqliteTableRows(sourceDb, targetDb, tableName) {
  const existsIn = (db) => Boolean(
    db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName),
  );
  if (!existsIn(sourceDb) || !existsIn(targetDb)) return;
  const columns = sourceDb.prepare(`PRAGMA table_info(${sqliteQuoteIdentifier(tableName)})`).all()
    .map((column) => column.name)
    .filter((name) => typeof name === 'string' && name.length > 0);
  if (columns.length === 0) return;
  const columnList = columns.map(sqliteQuoteIdentifier).join(', ');
  const rows = sourceDb.prepare(`SELECT ${columnList} FROM ${sqliteQuoteIdentifier(tableName)}`).all();
  if (rows.length === 0) return;
  const placeholders = columns.map(() => '?').join(', ');
  const insert = targetDb.prepare(
    `INSERT INTO ${sqliteQuoteIdentifier(tableName)} (${columnList}) VALUES (${placeholders})`,
  );
  for (const row of rows) {
    insert.run(...columns.map((column) => row[column]));
  }
}

/**
 * Creates a per-guest data.sqlite3 containing only the credential rows
 * (`auth_kv`) and schema/migration metadata. Conversations, conversation
 * history, state, and other personal rows are never copied or linked, so
 * guest tasks cannot read or write the sharer's conversation store.
 */
function seedGuestAuthStore(sourceAuthDir, targetAuthDir) {
  const sourceDbPath = path.join(sourceAuthDir, 'data.sqlite3');
  let sourceStat;
  try {
    sourceStat = fs.statSync(sourceDbPath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return false;
    throw error;
  }
  if (!sourceStat.isFile()) return false;

  fs.mkdirSync(targetAuthDir, { recursive: true, mode: 0o700 });
  const targetDbPath = path.join(targetAuthDir, 'data.sqlite3');
  const { DatabaseSync } = require('node:sqlite');
  let sourceDb = null;
  let targetDb = null;
  let inTransaction = false;
  try {
    sourceDb = new DatabaseSync(sourceDbPath, { readOnly: true });
    targetDb = new DatabaseSync(targetDbPath);
    const schemaRows = sourceDb.prepare(
      `SELECT sql FROM sqlite_master
       WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
         AND type IN ('table', 'index', 'view', 'trigger')
       ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END`,
    ).all();
    targetDb.exec('BEGIN IMMEDIATE');
    inTransaction = true;
    for (const row of schemaRows) {
      targetDb.exec(row.sql);
    }
    copySqliteTableRows(sourceDb, targetDb, 'migrations');
    copySqliteTableRows(sourceDb, targetDb, 'auth_kv');
    targetDb.exec('COMMIT');
    inTransaction = false;
    try {
      fs.chmodSync(targetDbPath, 0o600);
    } catch {
      // Best effort on filesystems without POSIX modes.
    }
    return true;
  } catch (error) {
    if (targetDb && inTransaction) {
      try {
        targetDb.exec('ROLLBACK');
      } catch {
        // Ignore rollback errors; the sandbox cleanup removes the partial file.
      }
    }
    throw error;
  } finally {
    try {
      if (targetDb) targetDb.close();
    } catch {
      // Ignore close errors during cleanup.
    }
    try {
      if (sourceDb) sourceDb.close();
    } catch {
      // Ignore close errors; the source database stays untouched.
    }
  }
}

function linkSharedGuestRuntime(sourceAuthDir, targetAuthDir, sandbox) {
  const sourceRuntime = path.join(sourceAuthDir, 'runtime');
  try {
    if (!fs.statSync(sourceRuntime).isDirectory()) return;
  } catch {
    return;
  }
  const targetRuntime = path.join(targetAuthDir, 'runtime');
  if (fs.existsSync(targetRuntime)) return;
  try {
    fs.symlinkSync(sourceRuntime, targetRuntime, process.platform === 'win32' ? 'junction' : 'dir');
    if (Array.isArray(sandbox.linkedPaths)) sandbox.linkedPaths.push(targetRuntime);
  } catch {
    // The runtime cache is optional; the CLI can rebuild its own runtime in the sandbox.
  }
}

function buildGuestEnv(sandbox, baseEnv) {
  const sourceEnv = baseEnv || process.env;
  const sourceAuthDir = kiroAuthDataDirForEnv(sourceEnv);
  const env = { ...sourceEnv };
  const deleteEnvKey = (name) => {
    const upper = name.toUpperCase();
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === upper) delete env[key];
    }
  };
  deleteEnvKey('KIRO_API_KEY');
  deleteEnvKey('KIRO_TEST_DB_PATH');
  deleteEnvKey('KIRO_DATA_DIR');
  if (process.platform === 'win32') {
    deleteEnvKey('HOMEDRIVE');
    deleteEnvKey('HOMEPATH');
  }
  env.HOME = sandbox.guestHome;
  env.XDG_CONFIG_HOME = sandbox.guestConfig;
  env.XDG_DATA_HOME = sandbox.guestData;
  env.XDG_STATE_HOME = sandbox.guestState;
  env.XDG_CACHE_HOME = sandbox.guestCache;
  if (process.platform === 'win32') {
    env.USERPROFILE = sandbox.guestHome;
    env.APPDATA = sandbox.guestConfig;
    env.LOCALAPPDATA = sandbox.guestData;
  }
  env.KIRO_HOME = sandbox.kiroHome;
  env.KIRO_DATA_DIR = sandbox.guestData;
  env.KIRO_DAEMON_DIR = sandbox.daemonDir;

  // Seed only auth rows into an isolated per-guest database. Never link or
  // copy conversations, history, or app state from the sharer/account store.
  const targetAuthDir = kiroAuthDataDirForEnv(env);
  if (sourceAuthDir && targetAuthDir && sourceAuthDir !== targetAuthDir) {
    let sourceExists = false;
    try {
      sourceExists = fs.statSync(sourceAuthDir).isDirectory();
    } catch {
      // Signed-out or absent default/account store: nothing to seed.
    }
    if (sourceExists) {
      fs.mkdirSync(targetAuthDir, { recursive: true, mode: 0o700 });
      seedGuestAuthStore(sourceAuthDir, targetAuthDir);
      linkSharedGuestRuntime(sourceAuthDir, targetAuthDir, sandbox);
    }
  }
  return env;
}

function createWorkspaceSandbox(guest) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), guest ? 'cindy-kiro-guest-' : 'cindy-kiro-remote-'));
  const workDir = guest ? path.join(root, 'work') : root;
  const agentsDir = path.join(workDir, '.kiro', 'agents');
  const kiroHome = guest ? path.join(root, 'kiro-home') : null;
  const kiroHomeAgentsDir = guest ? path.join(kiroHome, 'agents') : null;
  const daemonDir = guest ? path.join(root, 'daemon') : null;
  const guestHome = guest ? path.join(root, 'guest-home') : null;
  const guestConfig = guest ? path.join(root, 'guest-config') : null;
  const guestData = guest ? path.join(root, 'guest-data') : null;
  const guestCache = guest ? path.join(root, 'guest-cache') : null;
  const guestState = guest ? path.join(root, 'guest-state') : null;
  const linkedPaths = [];
  const agentName = guest ? GUEST_AGENT_NAME : REMOTE_AGENT_NAME;
  fs.mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  if (guest) {
    fs.mkdirSync(kiroHomeAgentsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
    for (const dir of [guestHome, guestConfig, guestData, guestCache, guestState]) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
  }

  const writeAgentConfig = (mcpServerNames) => {
    const tools = Array.isArray(mcpServerNames)
      ? mcpServerNames
        .filter((name) => typeof name === 'string' && name.trim().length > 0)
        .map((name) => `@${name.trim()}`)
      : [];
    const agentConfig = guest
      ? {
        name: agentName,
        description: 'Isolated Cindy guest workspace agent (host-approved MCP tools only; built-in local, web fetch, personal config, and history disabled)',
        prompt: 'You are operating inside an isolated Cindy guest workspace. All project files, commands, and web fetches MUST go solely through the host-approved Cindy MCP tools attached to this session.',
        mcpServers: {},
        includeMcpJson: false,
        tools,
        allowedTools: tools,
        resources: [],
        hooks: {},
      }
      : {
        name: agentName,
        description: 'Isolated Cindy remote workspace agent (remote MCP tools only, local built-in tools disabled)',
        prompt: 'You are operating on a Cindy remote workspace. All project files and shell commands exist on the remote computer and MUST be accessed solely through the Cindy MCP tools attached to this session.',
        tools,
      };
    const serialized = JSON.stringify(agentConfig, null, 2) + '\n';
    fs.writeFileSync(path.join(agentsDir, `${agentName}.json`), serialized, { mode: 0o600 });
    if (guest) {
      fs.writeFileSync(path.join(kiroHomeAgentsDir, `${agentName}.json`), serialized, { mode: 0o600 });
    }
  };

  // Seed empty tools before first session/new so initial agent discovery loads cleanly.
  writeAgentConfig([]);

  const cleanup = () => {
    for (const linkPath of linkedPaths) {
      try {
        if (fs.lstatSync(linkPath).isSymbolicLink()) fs.unlinkSync(linkPath);
      } catch {
        // Link already removed or never created.
      }
    }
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
    guestHome,
    guestConfig,
    guestData,
    guestCache,
    guestState,
    linkedPaths,
    writeAgentConfig,
    cleanup,
  };
}

function run(kiroPath, account) {
  const engineMode = readEngineMode();
  if (isRemoteWorkspace && engineMode === 'v2') {
    exitAfterStderr(
      '[kiro-acp] Engine mode "v2" is not supported for isolated remote or guest workspaces; select Auto or v3 in plugin settings.',
      REMOTE_WORKSPACE_EXIT_CODE,
    );
    return;
  }
  const cacheOpts = account ? { cacheRoot: account.cacheRoot } : undefined;
  let remoteSandbox = null;
  if (isRemoteWorkspace) {
    try {
      remoteSandbox = createWorkspaceSandbox(isGuestWorkspace);
    } catch (error) {
      exitAfterStderr(
        `[kiro-acp] Could not prepare isolated ${isGuestWorkspace ? 'guest' : 'remote'} workspace directory (${describe(error)}).`,
        REMOTE_WORKSPACE_EXIT_CODE,
      );
      return;
    }
  }

  const spawnArgs = isRemoteWorkspace
    ? REMOTE_ACP_ARGS
    : (engineMode === 'v3' ? ENGINE_MODE_V3_ARGS : (engineMode === 'v2' ? ENGINE_MODE_V2_ARGS : ACP_ARGS));
  const baseEnv = account ? account.env : process.env;
  let childEnv = baseEnv;
  if (isGuestWorkspace) {
    try {
      childEnv = buildGuestEnv(remoteSandbox, baseEnv);
    } catch (error) {
      if (remoteSandbox) remoteSandbox.cleanup();
      exitAfterStderr(
        `[kiro-acp] Could not prepare isolated guest environment (${describe(error)}).`,
        REMOTE_WORKSPACE_EXIT_CODE,
      );
      return;
    }
  }
  let child;
  log(`starting ${kiroPath} ${spawnArgs.join(' ')}${isGuestWorkspace ? ' (guest isolated)' : ''}${account ? ' (isolated account)' : ''}`);
  try {
    child = spawnKiro(kiroPath, spawnArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: childEnv,
      ...(remoteSandbox ? { cwd: remoteSandbox.dir } : {}),
    });
  } catch (error) {
    if (remoteSandbox) remoteSandbox.cleanup();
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

  let stdinBuf = '';
  let stdoutBuf = '';

  function writeToCindy(outgoing) {
    try {
      process.stdout.write(JSON.stringify(outgoing) + '\n');
    } catch {
      stop('SIGTERM');
    }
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
    if (remoteSandbox) remoteSandbox.cleanup();
    const done = () => process.exit(code);
    if (process.stdout.writableLength > 0) {
      process.stdout.once('drain', done);
      setTimeout(done, FLUSH_TIMEOUT_MS).unref();
    } else {
      done();
    }
  };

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
    terminate();
    setTimeout(() => finish(stopCode), SIGNAL_GRACE_MS + 300).unref();
  };

  const bridge = createBridgeState(writeToCindy, {
    asyncConfigWaitMs: configMergeWaitMs(),
    contextWindows: initialContextWindows,
    guestWorkspace: isGuestWorkspace,
    proxyEnv: isGuestWorkspace ? {} : undefined,
    remoteWorkspace: remoteSandbox
      ? { dir: remoteSandbox.dir, writeAgentConfig: remoteSandbox.writeAgentConfig }
      : null,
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
    if (isGuestWorkspace || catalogRefreshStarted) return;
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
      process.stdout.write(line + '\n');
      return;
    }
    const { toClient, toAgent } = bridge.handleAgentMessage(msg);
    for (const out of toClient) {
      writeToCindy(out);
    }
    for (const req of toAgent) {
      writeToAgent(req);
    }
  }

  function handleClientLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch {
      try { child.stdin.write(line + '\n'); } catch { /* ignore */ }
      return;
    }
    const { forward, respond, toAgent } = bridge.handleClientMessage(msg);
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
  }

  child.on('error', (error) => {
    if (child.pid === undefined) {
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
    log(`kiro-cli exited (code=${code === null ? 'null' : code}, signal=${signal || 'none'})`);
    const status = stopCode !== null ? stopCode : exitCodeFor(code, signal);
    const finalizeExit = () => {
      const pending = bridge.flushAll();
      for (const out of pending) {
        writeToCindy(out);
      }
      finish(status);
    };
    // Wait for child stdout/stderr streams to close and flush to Cindy, with a hard cap.
    const closeTimer = setTimeout(finalizeExit, FLUSH_TIMEOUT_MS);
    closeTimer.unref();
    child.once('close', () => {
      clearTimeout(closeTimer);
      finalizeExit();
    });
  });

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    stdinBuf += chunk;
    let index;
    while ((index = stdinBuf.indexOf('\n')) !== -1) {
      const line = stdinBuf.slice(0, index).replace(/\r$/, '');
      stdinBuf = stdinBuf.slice(index + 1);
      if (line) handleClientLine(line);
    }
  });
  child.stdin.on('error', () => {
    // EPIPE after kiro-cli exited; exit handler takes care of shutdown.
  });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    if (!firstChildByte) {
      firstChildByte = true;
      stopSilenceWatch();
      maybeRefreshCatalogAsync();
    }
    stdoutBuf += chunk;
    let index;
    while ((index = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, index).replace(/\r$/, '');
      stdoutBuf = stdoutBuf.slice(index + 1);
      if (line) handleAgentLine(line);
    }
  });
  child.stderr.pipe(process.stderr, { end: false });

  process.stdin.on('end', () => {
    if (stdinBuf) {
      handleClientLine(stdinBuf.replace(/\r$/, ''));
      stdinBuf = '';
    }
    child.stdin.end();
    log('stdin ended');
    if (childExited || forceTimer) return;
    forceTimer = setTimeout(terminate, STDIN_END_GRACE_MS);
    forceTimer.unref();
  });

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
    if (!childExited) killTree(child, 'SIGKILL');
    if (remoteSandbox) remoteSandbox.cleanup();
  });
}

if (isHostToolsOnly) {
  exitAfterStderr(
    '[kiro-acp] Host-tools-only workspaces are not enabled for Kiro Harness yet. Kiro CLI was not started.',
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
