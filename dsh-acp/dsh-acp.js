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
 * Started by Cindy's host-model routing (CINDY_HOST_MODEL_* environment variables), dsh
 * runs with a per-launch overlay that adds a route to Cindy's loopback model proxy; see
 * dsh-host-routing.js. The user's dsh profile is not changed here either.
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
/** Host-model routing was incomplete or its launch could not be prepared; dsh was not started. */
const HOST_ROUTING_EXIT_CODE = 78;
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

function parseModelValue(value) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) && parsed.length === 2 && parsed.every((item) => typeof item === 'string')
      ? parsed : null;
  } catch {
    return null;
  }
}

function hostModelValue(value, route) {
  if (!route || typeof value !== 'string') return value;
  const parsed = parseModelValue(value);
  if (parsed && parsed[0] === hostRouting.ROUTE_PROVIDER_ID) return value;
  return JSON.stringify([hostRouting.ROUTE_PROVIDER_ID, value]);
}

function projectHostModelConfigOptions(configOptions, route) {
  if (!route || !Array.isArray(configOptions)) return configOptions;
  const modelId = typeof route.modelId === 'string' && route.modelId ? route.modelId : null;
  return configOptions.map((entry) => {
    if (!entry || typeof entry !== 'object' || entry.type !== 'select'
      || (entry.category !== 'model' && entry.id !== 'model')) return entry;
    const project = (option) => {
      if (!option || typeof option !== 'object') return option;
      if (Array.isArray(option.options)) return { ...option, options: option.options.map(project) };
      return typeof option.value === 'string'
        ? { ...option, ...(modelId ? { value: modelId } : {}) }
        : option;
    };
    return {
      ...entry,
      ...(modelId ? { currentValue: modelId } : {}),
      options: Array.isArray(entry.options) ? entry.options.map(project) : entry.options,
    };
  });
}

function transformHostRouteMessage(message, route, incoming) {
  if (!message || typeof message !== 'object' || !route) return message;
  if (incoming && message.method === 'session/set_config_option' && message.params
    && typeof message.params === 'object' && (message.params.configId === 'model' || message.params.configId === 'model_id')) {
    return {
      ...message,
      params: { ...message.params, value: hostModelValue(message.params.value, route) },
    };
  }
  if (!incoming && message.result && typeof message.result === 'object' && Array.isArray(message.result.configOptions)) {
    return { ...message, result: { ...message.result, configOptions: projectHostModelConfigOptions(message.result.configOptions, route) } };
  }
  return message;
}

function relayHostRouteLines(input, output, route, incoming) {
  let pending = '';
  input.setEncoding('utf8');
  input.on('data', (chunk) => {
    pending += chunk;
    let index;
    while ((index = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, index + 1);
      pending = pending.slice(index + 1);
      let message;
      try { message = JSON.parse(line); } catch { message = null; }
      if (!message) {
        output.write(line);
        continue;
      }
      output.write(`${JSON.stringify(transformHostRouteMessage(message, route, incoming))}\n`);
    }
  });
  input.on('end', () => {
    if (pending) {
      let message;
      try { message = JSON.parse(pending); } catch { message = null; }
      output.write(message ? `${JSON.stringify(transformHostRouteMessage(message, route, incoming))}\n` : pending);
    }
  });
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

function run(dshPath, args, cwd, options) {
  const guest = Boolean(options && options.guest);
  const hostRoute = options && options.hostRoute;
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
    if (!guest) process.stdin.unpipe(child.stdin);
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
  // block `session/list` so an invited user can never enumerate the sharer's local sessions.
  if (hostRoute) {
    relayHostRouteLines(process.stdin, child.stdin, hostRoute, true);
    process.stdin.once('end', () => { try { child.stdin.end(); } catch { /* ignore */ } });
  } else if (guest) {
    let pending = [];
    process.stdin.on('data', (chunk) => {
      if (finished || childExited) return;
      let start = 0;
      let index;
      while ((index = chunk.indexOf(0x0a, start)) !== -1) {
        const piece = chunk.subarray(start, index + 1);
        const line = pending.length ? Buffer.concat([...pending, piece]) : piece;
        pending = [];
        start = index + 1;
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
          continue;
        }
        if (!child.stdin.write(line)) {
          process.stdin.pause();
          child.stdin.once('drain', () => process.stdin.resume());
        }
      }
      if (start < chunk.length) pending.push(chunk.subarray(start));
    });
    process.stdin.on('end', () => {
      try { child.stdin.end(); } catch { /* ignore */ }
    });
  } else {
    process.stdin.pipe(child.stdin);
  }
  child.stdin.on('error', () => {
    // EPIPE after dsh exited; the exit handler takes care of shutting down.
  });
  if (hostRoute) relayHostRouteLines(child.stdout, process.stdout, hostRoute, false);
  else child.stdout.pipe(process.stdout, { end: false });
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

const choice = resolveDshChoice();
const dshPath = choice.path;
if (dshPath) {
  const remote = remoteWorkspace.isRemoteWorkspaceLaunch(process.argv);
  const hostRoute = hostRouting.resolveHostModelRoute(process.env);
  if (hostRoute.active && !hostRoute.ok) {
    exitAfterStderr(`[dsh-acp] ${hostRoute.error} DeepSeek Harness was not started.`, HOST_ROUTING_EXIT_CODE);
  } else if (hostRoute.active && remote) {
    exitAfterStderr(
      '[dsh-acp] Host model routing is only supported for local tasks, so DeepSeek Harness was not started for this remote-workspace task.',
      HOST_ROUTING_EXIT_CODE,
    );
  } else if (remote) {
    runRemoteWorkspace(dshPath, remoteWorkspace.isGuestWorkspaceLaunch(process.argv));
  } else if (hostRoute.active) {
    let dir = null;
    try {
      dir = hostRouting.prepareLaunchDir(hostRoute.route);
    } catch (error) {
      exitAfterStderr(
        `[dsh-acp] Could not prepare the host-model launch (${describe(error)}). DeepSeek Harness was not started.`,
        HOST_ROUTING_EXIT_CODE,
      );
    }
    if (dir) {
      process.once('exit', () => hostRouting.removeLaunchDir(dir));
      run(dshPath, hostRouting.launchArgsFor(), dir, { hostRoute: hostRoute.route });
    }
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
    '[dsh-acp] DeepSeek Harness (dsh) was not found on this computer. Install it with "npm i -g @deepseek-ai/dsh" (requires Node.js 24.9 or later), then start the task again.',
    NOT_FOUND_EXIT_CODE,
  );
}
