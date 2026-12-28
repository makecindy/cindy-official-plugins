'use strict';

/**
 * ACP engine entry for Cindy (`harnesses[].entry`).
 *
 * Cindy starts this file in raw-stdio mode, one process per task. It starts the
 * locally installed `dsh --profile acp` and relays bytes unchanged:
 *   stdin  -> dsh stdin    (ACP JSON-RPC from Cindy)
 *   dsh stdout -> stdout   (ACP JSON-RPC to Cindy; this file never writes stdout itself)
 *   dsh stderr -> stderr   (diagnostics, ends up in the plugin log)
 * When Cindy closes stdin, dsh's stdin is closed and dsh exits on its own; when dsh
 * exits, this process exits with the same code. When this process is asked to stop,
 * dsh (and on Windows its whole process tree) is stopped first so nothing is orphaned.
 *
 * Started with `--cindy-remote-workspace` (the task's files and commands are on another
 * computer), dsh runs with its own file and command tools switched off for this one
 * process; see remote-workspace.js. Nothing in the user's dsh profile is changed.
 *
 * Started with `CINDY_HOST_MODEL_PROXY_*` environment variables (Cindy host-model
 * routing), dsh runs with a private per-launch overlay pointing at Cindy's loopback
 * proxy and isolating it from ~/.dsh/.credentials.yaml; see dsh-host-routing.js.
 */

const os = require('node:os');
const { resolveDshChoice, spawnDsh, killTree } = require('./resolve-dsh.js');
const remoteWorkspace = require('./remote-workspace.js');
const hostRouting = require('./dsh-host-routing.js');

/** dsh normally exits right after stdin closes; force it if it lingers. */
const STDIN_END_GRACE_MS = 5_000;
/** Cindy escalates to a hard kill 2 s after asking us to stop; stay inside that. */
const SIGNAL_GRACE_MS = 1_500;
const FLUSH_TIMEOUT_MS = 2_000;
const NOT_FOUND_EXIT_CODE = 127;
/** Remote-workspace mode could not be established; dsh was not started. */
const REMOTE_WORKSPACE_EXIT_CODE = 78;
const LOCAL_ARGS = Object.freeze(['--profile', 'acp']);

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

function listenForStop(stop) {
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  if (process.platform === 'win32') signals.push('SIGBREAK');
  const disconnect = () => stop('SIGTERM');
  for (const signal of signals) process.on(signal, stop);
  process.on('disconnect', disconnect);
  return () => {
    for (const signal of signals) process.off(signal, stop);
    process.off('disconnect', disconnect);
  };
}

function relayLines(source, target, onLine, options) {
  const endTarget = Boolean(options && options.endTarget);
  let pending = [];
  let paused = false;

  const emitLine = (lineBuffer) => {
    const out = onLine(lineBuffer);
    if (out === null) return;
    if (!target.write(out) && !paused) {
      paused = true;
      source.pause();
      target.once('drain', () => {
        paused = false;
        source.resume();
      });
    }
  };

  source.on('data', (chunk) => {
    if (options && options.isClosed && options.isClosed()) return;
    let start = 0;
    let index;
    while ((index = chunk.indexOf(0x0a, start)) !== -1) {
      const piece = chunk.subarray(start, index + 1);
      const line = pending.length ? Buffer.concat([...pending, piece]) : piece;
      pending = [];
      start = index + 1;
      emitLine(line);
    }
    if (start < chunk.length) pending.push(chunk.subarray(start));
  });

  source.on('end', () => {
    if (pending.length && !(options && options.isClosed && options.isClosed())) {
      emitLine(Buffer.concat(pending));
      pending = [];
    }
    if (endTarget) {
      try { target.end(); } catch { /* ignore */ }
    }
  });
}

function run(dshPath, args, cwd, options) {
  const guest = Boolean(options && options.guest);
  const hostRoute = options && options.hostRoute ? options.hostRoute : null;
  let child;
  try {
    child = spawnDsh(dshPath, args, { stdio: ['pipe', 'pipe', 'pipe'], ...(cwd ? { cwd } : {}) });
  } catch (error) {
    exitAfterStderr(`[dsh-acp] Could not start DeepSeek Harness at ${dshPath} (${describe(error)}).`, NOT_FOUND_EXIT_CODE);
    return;
  }

  let childExited = false;
  let finished = false;
  let stopCode = null;
  let forceTimer = null;

  const finish = (code) => {
    if (finished) return;
    finished = true;
    clearTimeout(forceTimer);
    if (!guest && !hostRoute) process.stdin.unpipe(child.stdin);
    const done = () => process.exit(code);
    if (process.stdout.writableLength > 0) {
      process.stdout.once('drain', done);
      setTimeout(done, FLUSH_TIMEOUT_MS);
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
      exitAfterStderr(`[dsh-acp] Could not start DeepSeek Harness at ${dshPath} (${describe(error)}).`, NOT_FOUND_EXIT_CODE);
      return;
    }
    process.stderr.write(`[dsh-acp] DeepSeek Harness process error: ${describe(error)}\n`);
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

  // Byte-for-byte relay for local and same-account launches; in guest-workspace mode,
  // block `session/list` so an invited user can never enumerate the sharer's local sessions;
  // in host-model routing mode, project ACP model option ids between Cindy and dsh.
  if (hostRoute) {
    const bridge = hostRouting.createAcpHostRouteBridge(hostRoute);
    relayLines(
      process.stdin,
      child.stdin,
      (line) => {
        let parsed = null;
        try { parsed = JSON.parse(line.toString('utf8')); } catch { parsed = null; }
        if (!parsed) return line;
        const outcome = bridge.handleClientMessage(parsed);
        if (outcome.action === 'reply') {
          process.stdout.write(`${JSON.stringify(outcome.message)}\n`);
          return null;
        }
        if (outcome.action === 'drop') return null;
        return outcome.message === parsed ? line : `${JSON.stringify(outcome.message)}\n`;
      },
      { endTarget: true, isClosed: () => finished || childExited },
    );
    relayLines(
      child.stdout,
      process.stdout,
      (line) => {
        let parsed = null;
        try { parsed = JSON.parse(line.toString('utf8')); } catch { parsed = null; }
        if (!parsed) return line;
        const projected = bridge.handleAgentMessage(parsed);
        return projected === parsed ? line : `${JSON.stringify(projected)}\n`;
      },
      { endTarget: false, isClosed: () => finished },
    );
  } else if (guest) {
    relayLines(
      process.stdin,
      child.stdin,
      (line) => {
        let parsed = null;
        try { parsed = JSON.parse(line.toString('utf8')); } catch { parsed = null; }
        if (parsed && typeof parsed === 'object' && parsed.method === 'session/list') {
          if (parsed.id !== undefined) {
            process.stdout.write(JSON.stringify({
              jsonrpc: '2.0',
              id: parsed.id,
              error: { code: -32601, message: 'session/list is not available for shared sessions' },
            }) + '\n');
          }
          return null;
        }
        return line;
      },
      { endTarget: true, isClosed: () => finished || childExited },
    );
    child.stdout.pipe(process.stdout, { end: false });
  } else {
    process.stdin.pipe(child.stdin);
    child.stdout.pipe(process.stdout, { end: false });
  }
  child.stdin.on('error', () => {
    // EPIPE after dsh exited; the exit handler takes care of shutting down.
  });
  child.stderr.pipe(process.stderr, { end: false });

  process.stdin.on('end', () => {
    // pipe() has already ended dsh's stdin; dsh treats that as disconnect.
    if (childExited || forceTimer) return;
    forceTimer = setTimeout(terminate, STDIN_END_GRACE_MS);
    forceTimer.unref();
  });
  process.stdout.on('error', () => {
    // Cindy stopped reading: nobody can receive ACP output any more.
    stop('SIGTERM');
  });

  listenForStop(stop);
  process.on('uncaughtException', (error) => {
    try {
      process.stderr.write(`[dsh-acp] internal error: ${describe(error)}\n`);
    } catch {
      // ignore
    }
    stop('SIGTERM');
  });
  // Last line of defence for any exit path: never leave dsh running.
  process.on('exit', () => {
    if (!childExited) killTree(child, 'SIGKILL');
  });
}

/**
 * The project is on another computer: start dsh only once its own file and command tools are
 * confirmed off for this launch. Any doubt ends here, before dsh sees a single message.
 */
function runRemoteWorkspace(dshPath, guest) {
  let dir;
  try {
    dir = remoteWorkspace.prepareLaunchDir(undefined, { guest });
  } catch (error) {
    exitAfterStderr(`[dsh-acp] Could not prepare the remote-workspace launch (${describe(error)}). DeepSeek Harness was not started.`, REMOTE_WORKSPACE_EXIT_CODE);
    return;
  }
  const stopListening = listenForStop(signal => process.exit(exitCodeFor(null, signal)));
  const verification = remoteWorkspace.verifyRemoteWorkspace(spawnDsh, dshPath, dir, undefined, { guest });
  process.once('exit', () => remoteWorkspace.removeLaunchDir(dir));
  verification.then((check) => {
    stopListening();
    if (!check.ok) {
      exitAfterStderr(`[dsh-acp] DeepSeek Harness cannot run a task whose files are on another computer: ${check.detail}. It was not started.`, REMOTE_WORKSPACE_EXIT_CODE);
      return;
    }
    run(dshPath, remoteWorkspace.launchArgsFor({ guest }), dir, { guest });
  });
}

function runHostModelRoute(dshPath, route) {
  let dir;
  try {
    dir = hostRouting.prepareLaunchDir(route);
  } catch (error) {
    exitAfterStderr(
      `[dsh-acp] Could not prepare the host-model routing launch (${describe(error)}). DeepSeek Harness was not started.`,
      hostRouting.HOST_ROUTING_EXIT_CODE,
    );
    return;
  }
  run(dshPath, hostRouting.launchArgs(), dir, { hostRoute: route });
  process.once('exit', () => hostRouting.removeLaunchDir(dir));
}

const isRemote = remoteWorkspace.isRemoteWorkspaceLaunch(process.argv);
const hostRouteState = hostRouting.readHostModelRoute(process.env);

if (hostRouteState.active && isRemote) {
  exitAfterStderr(
    '[dsh-acp] Cindy host-model routing cannot be combined with remote or guest workspace mode. DeepSeek Harness was not started.',
    hostRouting.HOST_ROUTING_EXIT_CODE,
  );
} else if (hostRouteState.active && !hostRouteState.ok) {
  exitAfterStderr(
    `[dsh-acp] Incomplete or invalid Cindy host-model routing configuration: ${hostRouteState.detail}. DeepSeek Harness was not started.`,
    hostRouting.HOST_ROUTING_EXIT_CODE,
  );
} else {
  const choice = resolveDshChoice();
  const dshPath = choice.path;
  if (dshPath) {
    if (isRemote) {
      runRemoteWorkspace(dshPath, remoteWorkspace.isGuestWorkspaceLaunch(process.argv));
    } else if (hostRouteState.active) {
      runHostModelRoute(dshPath, hostRouteState.route);
    } else {
      run(dshPath, LOCAL_ARGS);
    }
  } else if (choice.source === 'chosen') {
    exitAfterStderr(
      `[dsh-acp] The DeepSeek Harness (dsh) chosen in the plugin settings is no longer available at ${choice.chosen}. Choose it again in the DeepSeek Harness settings, or switch back to finding it automatically, then start the task again.`,
      NOT_FOUND_EXIT_CODE,
    );
  } else {
    exitAfterStderr(
      '[dsh-acp] DeepSeek Harness (dsh) was not found on this computer. Install it with "npm i -g @deepseek-ai/dsh" (requires Node.js ^24.22.3 or >=26.13.1), then start the task again.',
      NOT_FOUND_EXIT_CODE,
    );
  }
}
