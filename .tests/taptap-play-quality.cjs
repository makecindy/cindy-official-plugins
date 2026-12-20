'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { guardLaunch } = require('../taptap-play/node/chrome-guard.cjs');
const { setTimeout: wait } = require('node:timers/promises');
const { QualityBrowsers, readLease } = require('../taptap-play/node/quality-browser.cjs');
const ok = { code: 0, stdout: JSON.stringify({ browser: { used: true } }) };
const run = (p, key, fn = async () => ok, timeout = 3000) => p.run(key, '/browser', timeout, fn);
function fake(options) {
  const opened = [],
    closed = [];
  const p = new QualityBrowsers({
    start: async () => {
      const b = new EventEmitter(),
        pid = opened.length + 1;
      b.process = () => ({ pid });
      b.wsEndpoint = () => 'ws://127.0.0.1:1234/0123456789abcdef' + pid;
      b.close = async () => {
        closed.push(pid);
        b.emit('close');
      };
      b.kill = async () => closed.push('force-' + pid);
      opened.push(b);
      return b;
    },
    ...options,
  });
  return { p, opened, closed };
}

test('two checks of the same game reuse Chrome until worker shutdown', async () => {
  const { p, opened, closed } = fake();
  await run(p, 'A');
  await run(p, 'A');
  assert.equal(opened.length, 1);
  await p.close();
  assert.deepEqual(closed, [1]);
  assert.equal(p.slots.size, 0);
});

test('a third game evicts the least recently used idle browser', async (t) => {
  const { p, opened, closed } = fake();
  t.after(() => p.close());
  for (const game of ['A', 'B', 'A', 'C', 'A']) await run(p, game);
  assert.deepEqual(closed, [2]);
  assert.equal(opened.length, 3);
});

test('same game is serialized, distinct games run independently, maximum two', async () => {
  const { p, opened } = fake();
  let active = 0,
    peak = 0;
  const inUse = new Set();
  const step = (key) =>
    run(p, key, async () => {
      assert(!inUse.has(key));
      inUse.add(key);
      peak = Math.max(peak, ++active);
      await wait(24);
      active--;
      inUse.delete(key);
      return ok;
    });
  await Promise.all(['A', 'B', 'A', 'C', 'D', 'B'].map(step));
  assert.equal(peak, 2);
  assert.equal(p.pending.length, 0);
  assert(p.slots.size <= 2);
  await p.close();
  assert(opened.length >= 4);
});

test('timeout, invalid response and failed browser invalidate the instance', async () => {
  const { p, opened, closed } = fake();
  for (const result of [
    { timedOut: true, code: 'timeout' },
    { code: 0, stdout: '{' },
    { code: 0, stdout: '{"browser":{"used":false}}' },
    { code: 1, stdout: '' },
  ]) {
    await run(p, 'A', async () => result);
    assert.equal(p.slots.size, 0);
  }
  await assert.rejects(
    run(p, 'A', async () => {
      throw Error('spawn failed');
    }),
    /spawn failed/
  );
  assert.equal(opened.length, 5);
  assert.equal(closed.length, 5);
  await p.close();
});

test('idle and maximum uses retire only after the active job finishes', async () => {
  const { p, closed } = fake({ idleMs: 35, maxRuns: 2 });
  await run(p, 'A');
  await run(p, 'A', async () => {
    await wait(60);
    assert.equal(closed.length, 0);
    return ok;
  });
  assert.deepEqual(closed, [1]);
  await run(p, 'A');
  await wait(90);
  assert.deepEqual(closed, [1, 2]);
  await p.close();
});

test('expired queue does not interrupt running jobs', async () => {
  const { p } = fake({ limit: 1 });
  const hold = run(p, 'a', async () => {
    await wait(85);
    return ok;
  });
  await assert.rejects(run(p, 'b', undefined, 15), /超时/);
  await hold;
  await p.close();
});

test('shutdown cancels active checks and queued checks, no further launches', async () => {
  const { p, closed } = fake({ limit: 1 });
  const running = run(
    p,
    'a',
    async ({ signal }) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ code: 1 })))
  );
  await wait(12);
  const next = assert.rejects(run(p, 'b'), /退出/);
  await Promise.all([p.close(), running, next]);
  assert.deepEqual(closed, [1]);
  await assert.rejects(run(p, 'a'), /stopping/);
});

test('crashed and failed-to-start browsers can be reacquired', async () => {
  const { p, opened } = fake();
  const start = p.start;
  p.start = async () => {
    throw Error('not ready');
  };
  await assert.rejects(run(p, 'A'), /not ready/);
  p.start = start;
  await run(p, 'A');
  opened[0].emit('close');
  await run(p, 'A');
  assert.equal(opened.length, 2);
  await p.close();
});

test('private handshake accepts only a local browser and rejects truncation', async () => {
  const msg = { endpoint: 'ws://127.0.0.1:1234/0123456789abcdef', executablePath: '/mock' };
  const data = JSON.stringify(msg) + '\n';
  assert.deepEqual(await readLease(Readable.from([data.slice(0, 5), data.slice(5)])), msg);
  for (const text of ['', data.replace('127.0.0.1', 'example.test'), 'x'.repeat(4100) + '\n', '{}\n']) {
    await assert.rejects(readLease(Readable.from([text])), /handshake/);
  }
});

test('a failed graceful close falls back to killing only that browser', async () => {
  const { p, opened, closed } = fake();
  await run(p, 'A');
  await run(p, 'B');
  opened[0].close = async () => {
    throw Error('close failed');
  };
  await run(p, 'A', async () => ({ code: 1, timedOut: true }));
  assert.deepEqual(closed, ['force-1']);
  await run(p, 'B');
  assert.equal(opened.length, 2);
  await p.close();
  assert.deepEqual(closed, ['force-1', 2]);
});

test(
  'macOS reaps an unresponsive launcher before Playwright returns a browser',
  {
    skip: process.platform !== 'darwin',
    timeout: 15000,
  },
  async () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'playwright_chromiumdev_profile-'));
    const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'taptap-play-artifacts-'));
    let child;
    try {
      const launch = () =>
        new Promise((resolve, reject) => {
          // A dedicated fixture process never reaches "ready". Its own exit timer
          // also bounds the lifetime if the guard regresses.
          child = spawn(
            process.execPath,
            [
              '-e',
              'setTimeout(() => process.exit(1), 8000)',
              '--',
              '--user-data-dir=' + profile,
              '--remote-debugging-pipe',
            ],
            { detached: true, stdio: 'ignore' }
          );
          child.once('error', reject);
          child.once('exit', () => reject(Error('launcher exited')));
        });
      await assert.rejects(guardLaunch(process.execPath, artifacts, 1000, undefined, launch), /launcher exited/);
      assert.equal(child.signalCode, 'SIGKILL');
      for (let i = 0; i < 50 && (fs.existsSync(profile) || fs.existsSync(artifacts)); i++) await wait(100);
      assert(!fs.existsSync(profile));
      assert(!fs.existsSync(artifacts));
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      fs.rmSync(profile, { recursive: true, force: true });
      fs.rmSync(artifacts, { recursive: true, force: true });
    }
  }
);
