'use strict';

/**
 * ACP engine entry for Cindy (`harnesses[].entry`).
 *
 * Cindy starts this file in raw-stdio mode, one process per task. It starts the
 * locally installed `agy acp` (session settings: no paid credits, no telemetry) and relays ACP,
 * adapting Antigravity's HTTP MCP support and adding steering on compatible versions.
 *   stdin  -> agy stdin    (ACP JSON-RPC from Cindy)
 *   agy stdout -> stdout   (ACP JSON-RPC to Cindy)
 *   agy stderr -> stderr   (diagnostics, ends up in the plugin log)
 * When Cindy closes stdin, agy's stdin is closed and agy exits on its own; when agy
 * exits, this process exits with the same code. When this process is asked to stop,
 * agy (and on Windows its whole process tree) is stopped first so nothing is orphaned.
 *
 * Started with `--cindy-remote-workspace` (the task's files and commands are on another
 * computer), the session runs under an agent without Antigravity's own file and command
 * tools, and the ACP messages are relayed by remote-workspace.js instead of byte for byte.
 * Nothing in the user's Antigravity settings is changed.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createGeneratedImageRelay } = require('./agy-generated-images.js');
const { createVerification } = require('./agy-verification.js');
const { attachSteering } = require('./agy-steering.js');
const { createRequestUsageRelay } = require('./agy-request-usage.js');
const { createPermissionGate } = require('./permission-gate.js');
const { recordGateOwners, recoverGates } = require('./gate-recovery.js');
const {
  HOST_ROUTED_APP_DATA_DIR_NAME,
  HOST_ROUTING_EXIT_CODE,
  createHostRoutingRelay,
  parseHostModelRouteEnv,
} = require('./agy-host-routing.js');
const {
  ACCOUNT_DIR_EXIT_CODE,
  accountDirProblem,
  ensureAccountSubdirs,
  parseAccountDirArg,
} = require('./agy-account-dir.js');
const { gatewayLogReader } = require('./agy-probe-log.js');
const { accountErrorRelay, isolationViolationLine } = require('./agy-account-errors.js');
const { GATEWAY_DATA_DIR, acpArgsFor, createIsolatedCwd, detectAgy, readCustomAgyConfig, resolveAgy, spawnAgy, killTree } = require('./resolve-agy.js');
const remoteWorkspace = require('./remote-workspace.js');

/** agy normally exits right after stdin closes; force it if it lingers. */
const STDIN_END_GRACE_MS = 5_000;
/** Cindy escalates to a hard kill 2 s after asking us to stop; stay inside that. */
const SIGNAL_GRACE_MS = 1_500;
const FLUSH_TIMEOUT_MS = 2_000;
const NOT_FOUND_EXIT_CODE = 127;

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
  setTimeout(finish, 1_000);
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

function createHostRoutedTaskLog() {
  const temp = os.tmpdir();
  if (process.platform === 'win32' && /["%!^&|<>]/.test(temp)) return null;
  let dir;
  try {
    dir = fs.mkdtempSync(path.join(temp, 'cindy-agy-host-'));
  } catch {
    return null;
  }
  const taskLog = path.join(dir, 'session.log');
  let disposed = false;
  return {
    dir,
    taskLog,
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
      } catch {
        // best effort cleanup
      }
    },
  };
}

function hostRoutedAppDataDir(route) {
  const home = process.platform === 'win32'
    ? (process.env.USERPROFILE || os.homedir())
    : (process.env.HOME || os.homedir());
  return path.join(home, '.gemini', route.gateway ? GATEWAY_DATA_DIR : HOST_ROUTED_APP_DATA_DIR_NAME);
}

function normalizeFsPath(target) {
  let resolved;
  try {
    resolved = fs.realpathSync(target);
  } catch {
    resolved = path.resolve(target);
  }
  if (resolved === path.sep || /^[A-Za-z]:[\\/]$/.test(resolved)) return resolved;
  return resolved.replace(/[\\/]+$/, '') || resolved;
}

function pathsEqual(left, right) {
  const a = normalizeFsPath(left);
  const b = normalizeFsPath(right);
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function isPathInside(child, parent) {
  const realChild = normalizeFsPath(child);
  const realParent = normalizeFsPath(parent);
  const from = process.platform === 'win32' ? realParent.toLowerCase() : realParent;
  const to = process.platform === 'win32' ? realChild.toLowerCase() : realChild;
  const relative = path.relative(from, to);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function readableDirectory(target) {
  try {
    if (!target || !fs.statSync(target).isDirectory()) return false;
    fs.accessSync(target, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Local Cindy 2026-12-19+ passes the validated task workingDir as process.cwd().
 * Keep a private empty cwd only for the old shared-temp launch, plugin-dir locks,
 * and unreadable working directories.
 */
function shouldIsolateLocalCwd() {
  let cwd;
  try {
    cwd = process.cwd();
  } catch {
    return true;
  }
  if (!readableDirectory(cwd)) return true;
  try {
    if (pathsEqual(cwd, os.tmpdir())) return true;
  } catch {
    return true;
  }
  return isPathInside(cwd, __dirname);
}

async function run(agyPath, options) {
  const hostModelRoute = options && options.hostModelRoute ? options.hostModelRoute : null;
  const verification = hostModelRoute
    ? null
    : createVerification(agyPath, options && options.accountDir ? { accountDir: options.accountDir } : undefined);
  const hostLog = hostModelRoute ? createHostRoutedTaskLog() : null;
  const taskLog = verification ? verification.taskLog : (hostLog ? hostLog.taskLog : null);
  const isolatedCwd = options && typeof options.cwd === 'string' && options.cwd
    ? null
    : (shouldIsolateLocalCwd()
      ? createIsolatedCwd('cindy-agy-cwd-', { parentDir: verification?.dir || hostLog?.dir })
      : null);
  const gateDir = createIsolatedCwd('cindy-agy-gate-');
  const permissionGate = createPermissionGate(gateDir?.dir);
  if (!permissionGate) gateDir?.dispose();
  if (permissionGate) await recoverGates(os.tmpdir());
  const disposeDiagnostics = () => {
    if (permissionGate?.close()) gateDir.dispose();
    isolatedCwd?.dispose();
    verification?.dispose();
    hostLog?.dispose();
  };
  let child;
  try {
    child = spawnAgy(agyPath, acpArgsFor(options), {
      ...options,
      ...(isolatedCwd ? { cwd: isolatedCwd.dir } : {}),
      ...(taskLog ? { logFile: taskLog } : {}),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (error) {
    disposeDiagnostics();
    exitAfterStderr(`[agy-acp] Could not start Antigravity at ${agyPath} (${describe(error)}).`, NOT_FOUND_EXIT_CODE);
    return;
  }

  if (permissionGate && child.pid) recordGateOwners(gateDir.dir, child.pid);
  let childExited = false;
  let finished = false;
  let stopCode = null;
  let forceTimer = null;

  const finish = (code) => {
    if (finished) return;
    finished = true;
    clearTimeout(forceTimer);
    detachSteering();
    const done = () => process.exit(code);
    const flushStdout = () => {
      if (process.stdout.writableLength > 0) process.stdout.write('', done);
      else done();
    };
    setTimeout(done, FLUSH_TIMEOUT_MS);
    // When agy exits by itself, Cindy gets everything it wrote first: part of it can still be
    // inside the relay. After a stop nobody is waiting for it any more.
    if (stopCode !== null || stdoutRelay.readableEnded) flushStdout();
    else stdoutRelay.once('end', flushStdout);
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

  const stop = (signal) => {
    if (stopCode !== null) return;
    stopCode = 128 + (os.constants.signals[signal] || os.constants.signals.SIGTERM);
    terminate();
    setTimeout(() => finish(stopCode), SIGNAL_GRACE_MS + 300).unref();
  };

  child.on('error', (error) => {
    if (child.pid === undefined) {
      // Never started (missing file, permission denied): there will be no exit event.
      childExited = true;
      finished = true;
      exitAfterStderr(`[agy-acp] Could not start Antigravity at ${agyPath} (${describe(error)}).`, NOT_FOUND_EXIT_CODE);
      return;
    }
    process.stderr.write(`[agy-acp] Antigravity process error: ${describe(error)}\n`);
  });

  child.on('exit', (code, signal) => {
    childExited = true;
    const status = stopCode !== null ? stopCode : exitCodeFor(code, signal);
    // Let the remaining stdout bytes reach Cindy, but don't wait forever for pipes
    // that a grandchild may still hold open.
    const closeTimer = setTimeout(() => finish(status), FLUSH_TIMEOUT_MS);
    child.once('close', () => {
      clearTimeout(closeTimer);
      finish(status);
    });
  });

  const readGateway = gatewayLogReader(taskLog);
  const hostRoutingRelay = hostModelRoute
    ? createHostRoutingRelay(hostModelRoute, () => {
      const status = readGateway();
      return status.authenticated && !status.blocked;
    })
    : null;
  const effectiveAppDataDir = hostModelRoute
    ? hostRoutedAppDataDir(hostModelRoute)
    : remoteWorkspace.sourceAppDataDir(options && options.accountDir ? { accountDir: options.accountDir } : undefined);
  const { detach: detachSteering, relay: stdoutRelay } = attachSteering(
    process.stdin,
    process.stdout,
    child,
    () => stop('SIGTERM'),
    accountErrorRelay(Date.now, {
      readGateway,
      ...(taskLog ? { taskLog } : {}),
      ...(hostModelRoute ? { hostRouted: true } : {}),
      ...(!hostModelRoute && options && options.accountDir ? {
        accountDir: options.accountDir,
        onIsolationViolation: (violation) => {
          try {
            process.stderr.write(isolationViolationLine(violation));
          } catch { /* ignore */ }
          setImmediate(() => stop('SIGTERM'));
        },
      } : {}),
    }),
    verification,
    createRequestUsageRelay(
      hostModelRoute
        ? { appDataDir: effectiveAppDataDir }
        : (options && options.accountDir ? { accountDir: options.accountDir } : undefined),
    ),
    (push) => createGeneratedImageRelay({
      conversationDir: (sessionId) => path.join(effectiveAppDataDir, 'brain', sessionId),
      push,
      log: (text) => {
        try {
          process.stderr.write(`[agy-acp] ${text}\n`);
        } catch { /* ignore */ }
      },
    }),
    hostRoutingRelay,
    permissionGate,
  );
  child.stdin.on('error', () => {
    // EPIPE after agy exited; the exit handler takes care of shutting down.
  });
  child.stderr.pipe(process.stderr, { end: false });

  process.stdin.on('end', () => {
    // pipe() has already ended agy's stdin; agy treats that as disconnect.
    if (childExited || forceTimer) return;
    forceTimer = setTimeout(terminate, STDIN_END_GRACE_MS);
    forceTimer.unref();
  });
  process.stdout.on('error', () => {
    // Cindy stopped reading: nobody can receive ACP output any more.
    stop('SIGTERM');
  });

  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  if (process.platform === 'win32') signals.push('SIGBREAK');
  for (const signal of signals) process.on(signal, () => stop(signal));
  process.on('disconnect', () => stop('SIGTERM'));
  process.on('uncaughtException', (error) => {
    try {
      process.stderr.write(`[agy-acp] internal error: ${describe(error)}\n`);
    } catch {
      // ignore
    }
    stop('SIGTERM');
  });
  // Last line of defence for any exit path: never leave agy running.
  process.on('exit', () => {
    if (!childExited) killTree(child, 'SIGKILL');
    disposeDiagnostics();
  });
}

const NOT_FOUND_MESSAGE =
  '[agy-acp] The Antigravity CLI (agy) was not found on this computer. Install it from https://antigravity.google, then start the task again.';

function missingAgyMessage() {
  const cfg = readCustomAgyConfig();
  if (cfg.kind === 'configured') {
    return `[agy-acp] The configured Antigravity CLI path (${cfg.path}) was not found or is not executable. Update or clear the custom path in Antigravity plugin settings.`;
  }
  if (cfg.kind === 'invalid') {
    return '[agy-acp] The Antigravity custom path configuration could not be read. Update or clear the custom path in Antigravity plugin settings.';
  }
  return NOT_FOUND_MESSAGE;
}

/**
 * The project is on another computer: only an agy that is known to honour the restricted agent
 * may run the task. Any doubt ends here, before agy sees a single message.
 */
async function runRemoteWorkspace(options) {
  const found = await detectAgy();
  if (!found.path) {
    exitAfterStderr(missingAgyMessage(), NOT_FOUND_EXIT_CODE);
    return;
  }
  if (!found.available) {
    exitAfterStderr(`[agy-acp] The Antigravity CLI at ${found.path} could not be run (${found.detail || 'unknown reason'}).`, NOT_FOUND_EXIT_CODE);
    return;
  }
  if (!remoteWorkspace.versionSupported(found.version)) {
    exitAfterStderr(
      `[agy-acp] Antigravity ${found.version || '(unknown version)'} cannot run a task whose files are on another computer; it needs ${remoteWorkspace.MIN_VERSION.join('.')} or later. It was not started.`,
      remoteWorkspace.REMOTE_WORKSPACE_EXIT_CODE,
    );
    return;
  }
  let acpArgs;
  try {
    acpArgs = acpArgsFor(options);
  } catch (error) {
    exitAfterStderr(`[agy-acp] Cannot use the requested Antigravity account directory (${describe(error)}).`, ACCOUNT_DIR_EXIT_CODE);
    return;
  }
  remoteWorkspace.startRemoteWorkspace(found.path, {
    acpArgs,
    ...(options && options.accountDir ? { accountDir: options.accountDir } : {}),
    agyVersion: found.version,
    guest: remoteWorkspace.isGuestWorkspaceLaunch(process.argv),
    spawnAgy,
    killTree,
    exitAfterStderr,
    describe,
    exitCodeFor,
    notFoundExitCode: NOT_FOUND_EXIT_CODE,
    timings: { stdinEndGrace: STDIN_END_GRACE_MS, signalGrace: SIGNAL_GRACE_MS, flush: FLUSH_TIMEOUT_MS },
  });
}

function resolveAccountLaunchOptions() {
  const parsed = parseAccountDirArg(process.argv);
  if (!parsed.present) return {};
  if (parsed.error) {
    exitAfterStderr(`[agy-acp] Invalid account directory argument: ${parsed.error}.`, ACCOUNT_DIR_EXIT_CODE);
    return null;
  }
  const problem = accountDirProblem(parsed.accountDir);
  if (problem) {
    exitAfterStderr(`[agy-acp] Account directory is unavailable (${problem}); refusing to fall back to the default login.`, ACCOUNT_DIR_EXIT_CODE);
    return null;
  }
  try {
    ensureAccountSubdirs(parsed.accountDir);
  } catch (error) {
    exitAfterStderr(`[agy-acp] Could not prepare account directory (${describe(error)}); refusing to fall back to the default login.`, ACCOUNT_DIR_EXIT_CODE);
    return null;
  }
  return { accountDir: parsed.accountDir };
}

const { managedGatewayPresent, gatewayMode } = require('./gateway-mode.js');

function start() {
  const hostModelRoute = parseHostModelRouteEnv(process.env);
  const mode = hostModelRoute.active ? gatewayMode() : 'api';
  if (mode !== 'api') {
    if (mode !== 'gateway') {
      exitAfterStderr('Cannot read the Antigravity authentication mode. Check the plugin settings.', HOST_ROUTING_EXIT_CODE);
      return;
    }
    if (!hostModelRoute.ok || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,254}$/.test(hostModelRoute.modelId || '') ||
        hostModelRoute.modelId === 'default' || hostModelRoute.modelId.includes('..')) {
      exitAfterStderr('Antigravity Gateway requires an explicit Cindy connection and model.', HOST_ROUTING_EXIT_CODE);
      return;
    }
    if (managedGatewayPresent()) {
      exitAfterStderr('Antigravity system settings take priority. Use the managed Antigravity account or contact your administrator.', HOST_ROUTING_EXIT_CODE);
      return;
    }
    hostModelRoute.gateway = true;
  }
  if (hostModelRoute.active) {
    if (!hostModelRoute.ok) {
      exitAfterStderr(`[agy-acp] ${hostModelRoute.error}`, HOST_ROUTING_EXIT_CODE);
    } else if (parseAccountDirArg(process.argv).present) {
      exitAfterStderr('[agy-acp] Host model routing cannot be combined with an Antigravity account directory.', HOST_ROUTING_EXIT_CODE);
    } else if (remoteWorkspace.isRemoteWorkspaceLaunch(process.argv)) {
      exitAfterStderr('[agy-acp] Host model routing is only supported for local Antigravity tasks.', HOST_ROUTING_EXIT_CODE);
    } else {
      const agyPath = resolveAgy();
      if (agyPath) run(agyPath, { hostModelRoute });
      else exitAfterStderr(missingAgyMessage(), NOT_FOUND_EXIT_CODE);
    }
  } else {
    const accountOptions = resolveAccountLaunchOptions();
    if (accountOptions !== null) {
      if (remoteWorkspace.isRemoteWorkspaceLaunch(process.argv)) {
        runRemoteWorkspace(accountOptions);
      } else {
        const agyPath = resolveAgy();
        if (agyPath) run(agyPath, accountOptions);
        else exitAfterStderr(missingAgyMessage(), NOT_FOUND_EXIT_CODE);
      }
    }
  }
}

start();
