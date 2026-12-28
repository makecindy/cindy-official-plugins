'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { childEnv, createIsolatedCwd } = require('./resolve-agy.js');

// https://antigravity.google/docs/cli/statusline/ — agy sends JSON to the command's
// stdin. Frames may include account and project data. Keep them off disk and out
// of the terminal, logs and RPC results. Only a read-only quota snapshot leaves here.
const SETTINGS = JSON.stringify({
  useG1Credits: false,
  statusLine: { type: 'command', command: '{ /bin/cat; printf "\\036"; } > "$CINDY_AGY_QUOTA_PIPE"' },
});

function geminiGroup(frame, now = Date.now()) {
  if (!frame?.quota || frame.agent_state === 'authenticating' || frame.agent_state === 'error') return null;
  const buckets = [];
  for (const window of ['5h', 'weekly']) {
    const bucket = frame.quota['gemini-' + window];
    const fraction = bucket?.remaining_fraction;
    if (bucket?.disabled || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue;
    const item = { window, remaining_fraction: fraction };
    if (bucket.reset_time) {
      if (typeof bucket.reset_time !== 'string') continue;
      const reset = Date.parse(bucket.reset_time);
      if (!Number.isFinite(reset) || reset <= now) continue;
      item.reset_time = new Date(reset).toISOString();
    } else if (Number.isFinite(bucket.reset_in_seconds) && bucket.reset_in_seconds > 0 && bucket.reset_in_seconds <= 604800) {
      item.reset_time = new Date(now + 1000 * bucket.reset_in_seconds).toISOString();
    }
    buckets.push(item);
  }
  return buckets.length ? { name: 'Gemini Models', buckets } : null;
}

const activeCleanups = new Set();
let exitCleanupRegistered = false;

function registerExitCleanup(fn) {
  if (!exitCleanupRegistered) {
    exitCleanupRegistered = true;
    process.once('exit', () => {
      for (const cleanup of [...activeCleanups]) {
        try { cleanup(); } catch { /* best effort */ }
      }
      activeCleanups.clear();
    });
  }
  activeCleanups.add(fn);
  return () => activeCleanups.delete(fn);
}

// Only the interactive CLI emits statusLine. Use a private terminal with no
// input, no prompt and no shared server. The system script utility takes argv
// on macOS and a fixed shell command on Linux. Never interpolate the CLI path.
async function readStatusLine(executable, options, deadline) {
  const signal = options && options.signal;
  if (signal && signal.aborted) return null;
  const platform = options.platform || process.platform;
  if (platform !== 'darwin' && platform !== 'linux') return null;
  if (Date.now() >= deadline) return null;
  const cwd = createIsolatedCwd('cindy-agy-quota-');
  if (!cwd) return null;
  const pipe = path.join(cwd.dir, 'status');
  let fd, child, timer, poll;
  const cleanup = () => {
    clearTimeout(timer);
    clearInterval(poll);
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    if (fd !== undefined) {
      fs.closeSync(fd);
      fd = undefined;
    }
    cwd.dispose();
  };
  const unregisterExit = registerExitCleanup(cleanup);
  const onAbort = () => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (spawnSync('/usr/bin/mkfifo', ['-m', '600', pipe], { stdio: 'ignore', timeout: 1000 }).status !== 0) return null;
    fd = fs.openSync(pipe, fs.constants.O_RDWR | fs.constants.O_NONBLOCK);
    if (Date.now() >= deadline) return null;
    const env = {
      ...childEnv(executable, options),
      TERM: 'xterm-256color',
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      CINDY_AGY_QUOTA_PIPE: pipe,
    };
    let args;
    if (platform === 'linux') {
      env.SHELL = '/bin/sh';
      env.CINDY_AGY_BIN = executable;
      env.CINDY_AGY_SETTINGS = SETTINGS;
      args = ['-q', '-c', 'exec "$CINDY_AGY_BIN" --no-server --settings "$CINDY_AGY_SETTINGS"', '/dev/null'];
    } else {
      args = ['-q', '/dev/null', executable, '--no-server', '--settings', SETTINGS];
    }
    child = spawn('/usr/bin/script', args, { cwd: cwd.dir, env, stdio: 'ignore' });
    return await new Promise(resolve => {
      child.once('error', () => resolve(null));
      timer = setTimeout(() => resolve(null), Math.min(10000, Math.max(0, deadline - Date.now())));
      const buffer = Buffer.alloc(128 * 1024);
      let used = 0;
      function readFrames() {
        try {
          used += fs.readSync(fd, buffer, used, buffer.length - used, null);
        } catch (error) {
          if (error.code !== 'EAGAIN') resolve(null);
          return;
        }
        let end;
        while ((end = buffer.subarray(0, used).indexOf(0x1e)) !== -1) {
          let frame;
          try { frame = JSON.parse(buffer.toString('utf8', 0, end)); } catch { return resolve(null); }
          const group = geminiGroup(frame);
          if (group) return resolve(group);
          buffer.copy(buffer, 0, end + 1, used);
          used -= end + 1;
        }
        if (used === buffer.length) resolve(null);
      }
      poll = setInterval(readFrames, 50);
      child.once('close', () => {
        // A short-lived CLI may exit between the last write and the next poll.
        if (fd !== undefined) readFrames();
        resolve(null);
      });
    });
  } catch {
    return null;
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
    unregisterExit();
    cleanup();
  }
}

module.exports = { geminiGroup, readStatusLine };
