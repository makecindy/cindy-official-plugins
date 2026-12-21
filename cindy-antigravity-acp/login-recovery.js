'use strict';

// agy 1.5.32 opens its own browser before ACP authenticate returns. Its HTTP
// onboarding page can get stuck retrying the WebSocket upgrade (#646).
const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { promisify } = require('node:util');

const run = promisify(execFile);
const supported = process.platform === 'darwin' || process.platform === 'linux';
const lsof = process.platform === 'darwin' ? '/usr/sbin/lsof' : '/usr/bin/lsof';
const opener = process.platform === 'darwin' ? '/usr/bin/open' : '/usr/bin/xdg-open';

// Match only the exact URL emitted by this build. Never forward a URL, extra
// parameters or credentials from a log to the host or an external command.
function onboardingPort(log) {
  const matches = log.matchAll(/^I\d{4} \d{2}:\d{2}:\d{2}\.\d+ +\d+ manager\.go:\d+\] Opening browser for Google sign-in: http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/onboarding\?login=true&acpOnboarding=1\r?\n/gm);
  const port = Number(matches.next().value?.[1]);
  return port >= 1024 && port <= 65535 && matches.next().done ? port : null;
}

// One short-lived offer per authenticate. No URL crosses the worker boundary.
// The host confirmation and lsof must never hold up ACP or its progress timer.
function watchLogin(agy, log, notify, execute = run) {
  if (!supported || !log || !notify || agy.init.agentInfo?.version !== '1.5.32') return null;
  const child = agy.child;
  const id = randomUUID();
  let pending = true;
  let offered = false;
  let port;
  let timer;
  function live() {
    return pending && child.exitCode === null && child.signalCode === null && !child.killed;
  }
  function stop() {
    pending = false;
    clearTimeout(timer);
  }
  async function ownsListener() {
    try {
      const { stdout } = await execute(lsof, ['-nP', '-a', '-p', String(child.pid),
        '-iTCP@127.0.0.1:' + port, '-sTCP:LISTEN', '-Fn'], { timeout: 2000 });
      const lines = stdout.split('\n');
      return lines.includes('p' + child.pid) && lines.includes('n127.0.0.1:' + port);
    } catch {
      return false;
    }
  }
  async function check(remaining) {
    if (!live()) return;
    const text = log.readText();
    port = typeof text === 'string' ? onboardingPort(text) : null;
    if (!port) {
      if (remaining) timer = setTimeout(() => check(remaining - 1), 2000);
      return;
    }
    if (!(await ownsListener()) || !live()) return;
    offered = true;
    timer = setTimeout(stop, 90_000);
    notify(id);
  }
  timer = setTimeout(() => check(3), 3000);
  return {
    stop,
    async reopen(requestId) {
      if (requestId !== id || !offered || !live()) return false;
      offered = false;
      try {
        // A cancelled login may have released its port while the dialog was open.
        if (!(await ownsListener()) || !live()) return false;
        const url = 'http://127.0.0.1:' + port + '/onboarding?login=true&acpOnboarding=1&useWebSocket=false';
        await execute(opener, [url], { timeout: 5000 });
        return true;
      } catch {
        // Missing lsof/opener or a closed listener: leave the original login alone.
        return false;
      }
    },
  };
}

module.exports = { supported, watchLogin, onboardingPort };
