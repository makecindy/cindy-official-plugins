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

const os = require('node:os');
const { INSTALL_COMMAND, killTree, resolveKiroLaunchChoice, spawnKiro } = require('./resolve-kiro.js');

const STDIN_END_GRACE_MS = 5_000;
const SIGNAL_GRACE_MS = 1_500;
const FLUSH_TIMEOUT_MS = 2_000;
const NOT_FOUND_EXIT_CODE = 127;
const REMOTE_WORKSPACE_EXIT_CODE = 78;
const DEFAULT_SILENCE_WARN_MS = 15_000;
const SILENCE_WARN_ATTEMPTS = 3;
const DEFAULT_CONFIG_MERGE_WAIT_MS = 5_000;
const ACP_ARGS = Object.freeze(['acp']);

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

function run(kiroPath) {
  let child;
  log(`starting ${kiroPath} acp`);
  try {
    child = spawnKiro(kiroPath, ACP_ARGS, { stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (error) {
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

  let stdinBuf = '';
  let stdoutBuf = '';
  const opening = new Map();
  const earlyOptions = new Map();
  const waiting = new Map();
  const legacySessions = new Set();

  function writeAgentLine(line) {
    process.stdout.write(line + '\n');
  }

  function hasModel(options) {
    return Array.isArray(options) && options.some(o => o?.type === 'select'
      && (o.id === 'model' || o.category === 'model') && o.name
      && typeof o.currentValue === 'string' && o.options?.length);
  }

  function handleAgentLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return writeAgentLine(line); }
    if (msg && !msg.method && opening.has(msg.id)) {
      const sid = msg.result?.sessionId || opening.get(msg.id);
      opening.delete(msg.id);
      const early = earlyOptions.get(sid);
      earlyOptions.delete(sid);
      if (!opening.size) earlyOptions.clear();
      if (!sid || !msg.result || hasModel(msg.result.configOptions)) return writeAgentLine(line);
      if (early) {
        msg.result.configOptions = early;
      } else {
        const legacy = msg.result.models;
        if (legacy?.currentModelId && Array.isArray(legacy.availableModels) && legacy.availableModels.length) {
          legacySessions.add(sid);
          msg.result.configOptions = [...(msg.result.configOptions || []), {
            id: 'model', name: 'Model', category: 'model', type: 'select',
            currentValue: legacy.currentModelId,
            options: legacy.availableModels.map(m => ({ value: m.modelId, name: m.name || m.modelId })),
          }];
        } else {
          const timer = setTimeout(() => {
            waiting.delete(sid);
            writeAgentLine(JSON.stringify({ jsonrpc: '2.0', id: msg.id,
              error: { code: -32001, message: 'Kiro returned no model catalog for this session' } }));
          }, configMergeWaitMs());
          waiting.set(sid, { msg, timer });
          return;
        }
      }
      return writeAgentLine(JSON.stringify(msg));
    }
    if (msg?.method === 'session/update') {
      const { sessionId, update } = msg.params || {};
      if (update?.sessionUpdate === 'config_option_update' && hasModel(update.configOptions)) {
        legacySessions.delete(sessionId);
        const held = waiting.get(sessionId);
        if (held) {
          clearTimeout(held.timer);
          waiting.delete(sessionId);
          held.msg.result.configOptions = update.configOptions;
          writeAgentLine(JSON.stringify(held.msg));
        } else if (opening.size) {
          earlyOptions.set(sessionId, update.configOptions);
        }
      }
    }
    writeAgentLine(line);
  }

  function handleClientLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { /* Forward non-JSON unchanged. */ }
    if (msg?.id != null) {
      if (['session/new', 'session/load', 'session/resume'].includes(msg.method)) {
        opening.set(msg.id, msg.params?.sessionId);
      } else if (msg.method === 'session/set_config_option' && msg.params?.configId === 'model'
        && legacySessions.has(msg.params.sessionId)) {
        // Cindy updates its selected value on Kiro's empty success result.
        // Preserve the request ID so errors also reach the original caller.
        msg.method = 'session/set_model';
        msg.params = { sessionId: msg.params.sessionId, modelId: msg.params.value };
        line = JSON.stringify(msg);
      }
    }
    child.stdin.write(line + '\n');
  }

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

  const stop = (signal) => {
    if (stopCode !== null) return;
    log(`received ${signal}, stopping kiro-cli`);
    stopCode = 128 + (os.constants.signals[signal] || os.constants.signals.SIGTERM);
    terminate();
    setTimeout(() => finish(stopCode), SIGNAL_GRACE_MS + 300).unref();
  };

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
    // Wait for child stdout/stderr streams to close and flush to Cindy, with a hard cap.
    const closeTimer = setTimeout(() => finish(status), FLUSH_TIMEOUT_MS);
    closeTimer.unref();
    child.once('close', () => {
      clearTimeout(closeTimer);
      finish(status);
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
  });
}

if (isRemoteWorkspaceLaunch(process.argv)) {
  exitAfterStderr(
    '[kiro-acp] Remote and shared workspaces are not enabled for Kiro Harness yet. Kiro CLI was not started.',
    REMOTE_WORKSPACE_EXIT_CODE,
  );
} else {
  const choice = resolveKiroLaunchChoice();
  if (choice.path) {
    run(choice.path);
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
