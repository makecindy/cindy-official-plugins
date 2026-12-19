'use strict';

/**
 * ACP engine entry for Cindy (`harnesses[].entry`).
 *
 * Cindy starts this file in raw-stdio mode (including via `createRequire(entry)(entry)` in
 * utilityProcess childMode), one process per task. It unconditionally launches `<opencode> acp`
 * on load and relays ACP JSON-RPC frames line by line via `opencode-acp-relay.cjs`.
 */

const os = require('node:os');
const { killTree, resolveOpencodeChoice, spawnOpencode } = require('./resolve-opencode.cjs');
const {
  createLineTransformWriter,
  createRelayState,
  transformFromAgent,
  transformToAgent,
} = require('./opencode-acp-relay.cjs');

const STDIN_END_GRACE_MS = 5_000;
const SIGNAL_GRACE_MS = 1_500;
const FLUSH_TIMEOUT_MS = 2_000;
const NOT_FOUND_EXIT_CODE = 127;
const LOCAL_ARGS = Object.freeze(['acp']);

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

function run(opencodePath, args) {
  let child;
  try {
    child = spawnOpencode(opencodePath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (error) {
    exitAfterStderr(`[cindy-opencode-acp] Could not start OpenCode at ${opencodePath} (${describe(error)}).`, NOT_FOUND_EXIT_CODE);
    return;
  }

  const state = createRelayState();
  let childExited = false;
  let finished = false;
  let stopCode = null;
  let forceTimer = null;

  const toAgent = createLineTransformWriter(child.stdin, transformToAgent, state);
  const fromAgent = createLineTransformWriter(process.stdout, transformFromAgent, state, () => stop('SIGTERM'));

  const finish = (code) => {
    if (finished) return;
    finished = true;
    clearTimeout(forceTimer);
    fromAgent.flush();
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
    stopCode = 128 + (os.constants.signals[signal] || os.constants.signals.SIGTERM);
    terminate();
    setTimeout(() => finish(stopCode), SIGNAL_GRACE_MS + 300).unref();
  };

  child.on('error', (error) => {
    if (child.pid === undefined) {
      childExited = true;
      finished = true;
      exitAfterStderr(`[cindy-opencode-acp] Could not start OpenCode at ${opencodePath} (${describe(error)}).`, NOT_FOUND_EXIT_CODE);
      return;
    }
    process.stderr.write(`[cindy-opencode-acp] OpenCode process error: ${describe(error)}\n`);
  });

  child.on('exit', (code, signal) => {
    childExited = true;
    const status = stopCode !== null ? stopCode : exitCodeFor(code, signal);
    const closeTimer = setTimeout(() => finish(status), FLUSH_TIMEOUT_MS);
    child.once('close', () => {
      clearTimeout(closeTimer);
      finish(status);
    });
  });

  process.stdin.on('data', (chunk) => {
    if (finished || childExited) return;
    toAgent.push(chunk, process.stdin);
  });

  process.stdin.on('end', () => {
    toAgent.flush();
    try { child.stdin.end(); } catch { /* ignore */ }
    if (childExited || forceTimer) return;
    forceTimer = setTimeout(terminate, STDIN_END_GRACE_MS);
    forceTimer.unref();
  });

  child.stdin.on('error', () => {
    // EPIPE after opencode exited; exit handler takes care of shutting down.
  });

  child.stdout.on('data', (chunk) => {
    if (finished) return;
    fromAgent.push(chunk, child.stdout);
  });

  child.stdout.on('end', () => {
    fromAgent.flush();
  });

  child.stderr.pipe(process.stderr, { end: false });

  process.stdout.on('error', () => {
    stop('SIGTERM');
  });

  listenForStop(stop);
  process.on('uncaughtException', (error) => {
    try {
      process.stderr.write(`[cindy-opencode-acp] internal error: ${describe(error)}\n`);
    } catch {
      // ignore
    }
    stop('SIGTERM');
  });

  process.on('exit', () => {
    if (!childExited) killTree(child, 'SIGKILL');
  });
}

function main() {
  const choice = resolveOpencodeChoice();
  const opencodePath = choice.path;
  if (opencodePath) {
    run(opencodePath, LOCAL_ARGS);
  } else if (choice.source === 'env') {
    exitAfterStderr(
      `[cindy-opencode-acp] CINDY_OPENCODE_PATH (${choice.chosen}) is unavailable (${choice.error || 'not-found'}). Fix or unset CINDY_OPENCODE_PATH, then start the task again.`,
      NOT_FOUND_EXIT_CODE,
    );
  } else {
    exitAfterStderr(
      '[cindy-opencode-acp] OpenCode CLI (opencode) was not found on this computer. Install it first (e.g. curl -fsSL https://opencode.ai/install | bash or npm i -g opencode-ai), or set CINDY_OPENCODE_PATH.',
      NOT_FOUND_EXIT_CODE,
    );
  }
}

main();
