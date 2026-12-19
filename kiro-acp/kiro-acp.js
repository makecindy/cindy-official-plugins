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
  killTree,
  parseListModelsJson,
  readModelCatalogCache,
  resolveKiroLaunchChoice,
  runKiroCommand,
  spawnKiro,
  touchActiveTimestamp,
  writeModelCatalogCache,
} = require('./resolve-kiro.js');
const { GUEST_AGENT_NAME, REMOTE_AGENT_NAME, createBridgeState } = require('./bridge.js');

const STDIN_END_GRACE_MS = 5_000;
const SIGNAL_GRACE_MS = 1_500;
const FLUSH_TIMEOUT_MS = 2_000;
const NOT_FOUND_EXIT_CODE = 127;
const ACCOUNT_DIR_EXIT_CODE = 77;
const REMOTE_WORKSPACE_EXIT_CODE = 78;
const DEFAULT_SILENCE_WARN_MS = 15_000;
const SILENCE_WARN_ATTEMPTS = 3;
const DEFAULT_CONFIG_MERGE_WAIT_MS = 5_000;
const ACP_ARGS = Object.freeze(['acp']);
const REMOTE_ACP_ARGS = Object.freeze(['acp', '--agent-engine', 'v3', '--workspace-trust=trusted']);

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

function resolveGuestAccountDir(args) {
  let found;
  for (let i = 2; i < args.length; i += 1) {
    if (args[i] !== '--cindy-account-dir') continue;
    if (found !== undefined) return { present: true, error: '--cindy-account-dir was passed more than once' };
    const next = args[i + 1];
    if (typeof next !== 'string' || !next.trim()) {
      return { present: true, error: '--cindy-account-dir requires an absolute directory path' };
    }
    found = next;
    i += 1;
  }
  if (found === undefined) return { present: false };
  if (!path.isAbsolute(found)) return { present: true, error: 'account directory must be an absolute path' };
  let stat;
  try {
    stat = fs.statSync(found);
    if (!stat.isDirectory()) return { present: true, error: 'account directory path is not a directory' };
    fs.accessSync(found, fs.constants.R_OK | fs.constants.W_OK);
  } catch (error) {
    return { present: true, error: `account directory is not accessible (${describe(error)})` };
  }
  try {
    fs.lstatSync(path.join(found, 'cindy-isolation-unverified'));
    return { present: true, error: 'isolated account sign-in has not been verified inside its directory' };
  } catch (error) {
    if (!error || error.code !== 'ENOENT') {
      return { present: true, error: 'isolated account verification marker could not be checked' };
    }
  }
  return { present: true, accountDir: found };
}

function buildGuestEnv(sandbox, baseEnv, accountDir) {
  const env = { ...(baseEnv || process.env) };
  delete env.KIRO_API_KEY;
  delete env.KIRO_TEST_DB_PATH;
  if (accountDir) {
    env.HOME = accountDir;
    env.XDG_DATA_HOME = path.join(accountDir, 'xdg-data');
    if (process.platform === 'win32') {
      delete env.HOMEDRIVE;
      delete env.HOMEPATH;
      env.USERPROFILE = accountDir;
      env.APPDATA = path.join(accountDir, 'AppData', 'Roaming');
      env.LOCALAPPDATA = path.join(accountDir, 'AppData', 'Local');
    }
  }
  env.KIRO_HOME = sandbox.kiroHome;
  env.KIRO_DAEMON_DIR = sandbox.daemonDir;
  env.XDG_CONFIG_HOME = sandbox.kiroHome;
  env.XDG_STATE_HOME = sandbox.daemonDir;
  env.XDG_CACHE_HOME = sandbox.daemonDir;
  return env;
}

function createWorkspaceSandbox(guest) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), guest ? 'cindy-kiro-guest-' : 'cindy-kiro-remote-'));
  const workDir = guest ? path.join(root, 'work') : root;
  const agentsDir = path.join(workDir, '.kiro', 'agents');
  const kiroHome = guest ? path.join(root, 'kiro-home') : null;
  const kiroHomeAgentsDir = guest ? path.join(kiroHome, 'agents') : null;
  const daemonDir = guest ? path.join(root, 'daemon') : null;
  const agentName = guest ? GUEST_AGENT_NAME : REMOTE_AGENT_NAME;
  fs.mkdirSync(agentsDir, { recursive: true, mode: 0o700 });
  if (guest) {
    fs.mkdirSync(kiroHomeAgentsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(daemonDir, { recursive: true, mode: 0o700 });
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
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors on exit.
    }
  };

  return { dir: workDir, root, kiroHome, daemonDir, writeAgentConfig, cleanup };
}

function run(kiroPath, guestAccountDir) {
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

  const spawnArgs = isRemoteWorkspace ? REMOTE_ACP_ARGS : ACP_ARGS;
  const childEnv = isGuestWorkspace
    ? buildGuestEnv(remoteSandbox, process.env, guestAccountDir)
    : process.env;
  let child;
  log(`starting ${kiroPath} ${spawnArgs.join(' ')}${isGuestWorkspace ? ' (guest isolated)' : ''}`);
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

  const cachedCatalog = isGuestWorkspace ? null : readModelCatalogCache();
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
    remoteWorkspace: remoteSandbox
      ? { dir: remoteSandbox.dir, writeAgentConfig: remoteSandbox.writeAgentConfig }
      : null,
    onRemoteViolation: () => {
      stop('SIGTERM', REMOTE_WORKSPACE_EXIT_CODE);
    },
    sendToAgent: writeToAgent,
    logStderr: (line) => {
      try { process.stderr.write(`${line}\n`); } catch { /* ignore */ }
    },
  });

  if (!isGuestWorkspace) {
    touchActiveTimestamp();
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
    }).then((res) => {
      if (!res.ok) return;
      const parsed = parseListModelsJson(res.stdout);
      if (Object.keys(parsed.contextWindows).length > 0) {
        bridge.setContextWindows(parsed.contextWindows);
        writeModelCatalogCache({
          updatedAt: Date.now(),
          defaultModel: parsed.defaultModel,
          contextWindows: parsed.contextWindows,
        });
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
  let guestAccountDir = null;
  if (isGuestWorkspace) {
    const parsed = resolveGuestAccountDir(argv);
    if (parsed.present) {
      if (parsed.error) {
        exitAfterStderr(
          `[kiro-acp] Invalid account directory for guest workspace: ${parsed.error}. Refusing to fall back to the default Kiro login.`,
          ACCOUNT_DIR_EXIT_CODE,
        );
        return;
      }
      guestAccountDir = parsed.accountDir;
    }
  }
  const choice = resolveKiroLaunchChoice();
  if (choice.path) {
    run(choice.path, guestAccountDir);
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
