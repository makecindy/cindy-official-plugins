'use strict';
// macOS cannot run a JavaScript finally block after SIGKILL. One sleeping pipe
// reader per owned Chrome survives that signal. It never scans for Chrome by name.
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { AsyncLocalStorage } = require('node:async_hooks');
const childChannel = require('node:diagnostics_channel').channel('child_process');
const launching = new AsyncLocalStorage();
const guards = new WeakMap();

const guardScript = `
# A launch can hang in fork() before Playwright returns a BrowserServer.
# Until "ready", the pipe has its own startup deadline. Afterwards it sleeps.
if IFS= read -r -t "$5" status; then
  [ "$status" = "closed" ] && exit 0
  if [ "$status" = "ready" ]; then
    IFS= read -r status && [ "$status" = "closed" ] && exit 0
  fi
fi
pid=$1
profile=$2
inode=$3
artifacts=$4
same_process() {
  argv=$(/bin/ps -ww -p "$pid" -o command= 2>/dev/null) || return 1
  case "$argv " in *"--user-data-dir=$profile "*) return 0 ;; *) return 1 ;; esac
}
if same_process; then
  # Playwright on macOS puts Chrome in a separate group. If startup is stuck
  # the main process can be waiting for a child that never reached exec().
  group=$(/bin/ps -p "$pid" -o pgid= 2>/dev/null)
  if [ "$group" -eq "$pid" ] 2>/dev/null && same_process; then
    kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || :
  elif same_process; then
    kill -KILL "$pid" 2>/dev/null || :
  fi
  for n in 1 2 3 4 5 6 7 8 9 10; do
    kill -0 "$pid" 2>/dev/null || break
    /bin/sleep 0.2
  done
fi
# Only the exact throwaway directory originally created by Playwright, never
# an existing user profile, and only when the browser no longer exists.
if ! kill -0 "$pid" 2>/dev/null && [ ! -L "$profile" ] &&
   [ "$(/usr/bin/stat -f '%d:%i' "$profile" 2>/dev/null)" = "$inode" ]; then
  /bin/rm -rf -- "$profile"
fi
if ! kill -0 "$pid" 2>/dev/null; then
  /bin/rmdir "$artifacts" 2>/dev/null || :
fi
`;

function guardChrome(child, artifactsDir, timeout) {
  const arg = child.spawnargs.find((x) => x.startsWith('--user-data-dir='));
  const directory = arg?.slice('--user-data-dir='.length);
  if (
    !directory ||
    !Number.isInteger(child.pid) ||
    child.pid <= 1 ||
    !/^playwright_chromiumdev_profile-[A-Za-z0-9]{6}$/.test(path.basename(directory)) ||
    fs.realpathSync(path.dirname(directory)) !== fs.realpathSync(os.tmpdir())
  )
    throw Error('Chrome did not start with a private Playwright profile');
  const info = fs.lstatSync(directory, { bigint: true });
  if (!info.isDirectory() || info.uid !== BigInt(process.getuid())) throw Error('Unexpected browser profile');
  const watcher = spawn(
    '/bin/sh',
    [
      '-c',
      guardScript,
      'taptap-play-chrome-guard',
      String(child.pid),
      directory,
      String(info.dev) + ':' + String(info.ino),
      artifactsDir,
      String(Math.max(1, Math.ceil(timeout / 1000))),
    ],
    {
      stdio: ['pipe', 'ignore', 'ignore'],
      detached: true,
      env: { PATH: '/usr/bin:/bin' },
      cwd: '/',
    }
  );
  let finished = false;
  const unexpected = () => {
    if (!finished && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {}
    }
  };
  watcher.on('error', unexpected);
  watcher.once('exit', unexpected);
  watcher.stdin.on('error', unexpected);
  function done() {
    if (finished) return;
    finished = true;
    if (!watcher.stdin.writableEnded) watcher.stdin.end('closed\n');
  }
  child.once('exit', done);
  if (child.exitCode !== null || child.signalCode !== null) done();
  if (!watcher.pid) throw Error('Chrome cleanup guard failed to start');
  return {
    child,
    ready() {
      if (!finished && !watcher.stdin.writableEnded) watcher.stdin.write('ready\n');
    },
    force() {
      if (!finished && !watcher.stdin.writableEnded) watcher.stdin.end('abort\n');
    },
  };
}

// Observe only this launch, including when two different games start together.
// The Node channel publishes a ChildProcess before it emits 'spawn'. Never
// patch child_process or depend on a list of Chrome processes on this Mac.
async function guardLaunch(executablePath, artifactsDir, timeout, signal, start) {
  const token = {};
  let guard, failed, server;
  const abort = () => guard?.force();
  const observe = (event) => {
    const child = event?.process;
    if (!child || launching.getStore() !== token || guard || failed) return;
    child.once('spawn', () => {
      if (
        child.spawnfile !== executablePath ||
        !child.spawnargs.includes('--remote-debugging-pipe') ||
        guard ||
        failed
      )
        return;
      try {
        guard = guardChrome(child, artifactsDir, timeout);
        if (signal?.aborted) abort();
      } catch (error) {
        failed = error;
        try {
          child.kill('SIGKILL');
        } catch {}
      }
    });
  };
  if (signal?.aborted) throw Error('自检启动已取消');
  childChannel.subscribe(observe);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    server = await launching.run(token, start);
    if (failed) throw failed;
    const child = server.process();
    // Compatibility with Node runtimes without a child_process diagnostic event.
    if (!guard) guard = guardChrome(child, artifactsDir, timeout);
    if (guard.child !== child || signal?.aborted || child.exitCode !== null || child.signalCode !== null)
      throw Error('自检浏览器启动中断');
    guard.ready();
    guards.set(server, guard);
    return server;
  } catch (error) {
    guard?.force();
    if (server)
      try {
        await server.kill();
      } catch {}
    throw failed || error;
  } finally {
    childChannel.unsubscribe(observe);
    signal?.removeEventListener('abort', abort);
  }
}

function forceClose(server) {
  guards.get(server)?.force();
}

module.exports = { guardLaunch, forceClose };
