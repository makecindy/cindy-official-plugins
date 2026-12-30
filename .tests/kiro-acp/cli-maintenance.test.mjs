import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fixturePath, homeEnv, testEnv, writeMockKiro } from './platform-fixture.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..', '..');
const workerPath = path.join(root, 'kiro-acp', 'worker.js');
const {
  cleanLogLine,
  createCliMaintenance,
  parseUpdateCheckOutput,
} = require(path.join(root, 'kiro-acp', 'cli-maintenance.js'));

const parseVersion = (text) => {
  const match = /(\d+\.\d+\.\d+)/.exec(String(text || ''));
  return match ? match[1] : undefined;
};

function makeFakeChild() {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.pid = 4242;
  child.exitCode = null;
  child.signalCode = null;
  return child;
}

// Fake children carry no real handles and maintenance deadlines are unref'd.
// Hold the test event loop open so timer-driven operations still run on Windows.
function holdEventLoop(t) {
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
}

function startWorker(env) {
  const child = spawn(process.execPath, [workerPath], {
    env: testEnv(env),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const pending = new Map();
  const notifications = [];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id === undefined) {
        notifications.push(msg);
        continue;
      }
      const resolver = pending.get(msg.id);
      if (resolver) {
        pending.delete(msg.id);
        resolver(msg);
      }
    }
  });
  const call = (id, method, params = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`worker timed out on ${method}`)), 10000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return {
    child,
    call,
    notifications,
    close: () => new Promise((resolve) => {
      child.once('close', resolve);
      child.stdin.end();
    }),
  };
}

test('cleanLogLine strips ANSI, replaces homedir, and redacts secrets', () => {
  const home = os.homedir();
  const dirty = `\u001b[32mDownloading from https://user:secretpass@example.com/pkg to ${home}/bin/kiro-cli Authorization: Bearer supersecret123456 token=abc123 ghp_1234567890abcdef\u001b[0m`;
  const clean = cleanLogLine(dirty);
  assert.doesNotMatch(clean, /\u001b/);
  assert.doesNotMatch(clean, /secretpass/);
  assert.doesNotMatch(clean, /supersecret123456/);
  assert.doesNotMatch(clean, /abc123/);
  assert.doesNotMatch(clean, /ghp_1234567890abcdef/);
  assert.match(clean, /~[/\\]bin[/\\]kiro-cli/);
  assert.match(clean, /\*\*\*:\*\*\*@example\.com/);
});

test('parseUpdateCheckOutput recognizes newer, current, and unknown states', () => {
  const newer = parseUpdateCheckOutput('Checking for updates...\nUpdate available: 3.11.0 → 3.11.1\n', '', '3.11.0');
  assert.equal(newer.state, 'newer');
  assert.equal(newer.currentVersion, '3.11.0');
  assert.equal(newer.latestVersion, '3.11.1');
  assert.match(newer.detail, /Update available/);

  const current = parseUpdateCheckOutput('Already on the latest version (3.11.1)\n', '', '3.11.1');
  assert.equal(current.state, 'current');
  assert.equal(current.currentVersion, '3.11.1');
  assert.match(current.detail, /Already on the latest version/);

  const unknown = parseUpdateCheckOutput('Something unexpected\n', '', '3.11.1');
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.currentVersion, '3.11.1');
});

test('cli maintenance reports unsupported update check with official guidance', async () => {
  let spawnCalled = false;
  const manager = createCliMaintenance({
    resolveKiroChoice: async () => ({ path: '/fake/kiro-cli', source: 'auto' }),
    runTrackedCommand: async (_path, args) => {
      if (args[0] === '--version') return { ok: true, stdout: 'kiro-cli 1.0.0', stderr: '' };
      return { ok: false, code: 2, stdout: '', stderr: "error: unrecognized subcommand 'update'" };
    },
    spawnKiro: () => { spawnCalled = true; return makeFakeChild(); },
    parseVersion,
    killTree: () => {},
    notify: () => {},
  });
  const result = await manager.handle({ action: 'check' });
  assert.equal(result.ok, true);
  assert.equal(result.state, 'unsupported');
  assert.equal(result.installUrl, 'https://kiro.dev/cli/');
  assert.ok(result.installCommand);
  assert.equal(spawnCalled, false, 'check must not spawn the updater');
});

test('cli maintenance enforces one operation at a time and cancels active updates', async () => {
  const child = makeFakeChild();
  const killSignals = [];
  let versionCalls = 0;
  const manager = createCliMaintenance({
    resolveKiroChoice: async () => ({ path: '/fake/kiro-cli', source: 'auto' }),
    runTrackedCommand: async (_path, args) => {
      if (args[0] === '--version') {
        versionCalls++;
        return { ok: true, stdout: 'kiro-cli 1.0.0', stderr: '' };
      }
      return { ok: false };
    },
    spawnKiro: () => child,
    parseVersion,
    killTree: (_child, signal) => {
      killSignals.push(signal);
      child.signalCode = signal;
      child.emit('close', null, signal);
    },
    notify: () => {},
    trackChild: () => {},
    untrackChild: () => {},
    timings: { heartbeatIntervalMs: 100, batchFlushMs: 5, cancelGraceMs: 30 },
  });

  const updatePromise = manager.handle({ action: 'update' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(manager.isActive(), true);
  const busy = await manager.handle({ action: 'check' });
  assert.equal(busy.ok, false);
  assert.equal(busy.error, 'busy');

  const cancel = manager.cancel();
  assert.equal(cancel.cancelled, true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const stillBusy = await manager.handle({ action: 'check' });
  assert.equal(stillBusy.ok, false);
  assert.equal(stillBusy.error, 'busy', 'next maintenance waits for cancellation cleanup');
  const result = await updatePromise;
  assert.equal(result.ok, false);
  assert.equal(result.state, 'cancelled');
  assert.equal(result.error, 'cancelled');
  assert.equal(killSignals[0], 'SIGTERM');
  assert.ok(killSignals.includes('SIGKILL'), 'grace escalation still runs before releasing the worker');
  assert.equal(manager.isActive(), false);
  assert.equal(versionCalls, 1, 'cancelled update must not run post-update verification');
  assert.equal(manager.cancel().cancelled, false);
});

test('cli maintenance escalates cancellation to the process group after the parent exits', async () => {
  const child = makeFakeChild();
  const signals = [];
  const manager = createCliMaintenance({
    resolveKiroChoice: async () => ({ path: '/fake/kiro-cli', source: 'auto' }),
    runTrackedCommand: async (_path, args) => {
      if (args[0] === '--version') return { ok: true, stdout: 'kiro-cli 1.0.0', stderr: '' };
      return { ok: false };
    },
    spawnKiro: () => child,
    parseVersion,
    killTree: (_child, signal) => {
      signals.push(signal);
      if (signal === 'SIGKILL') {
        child.signalCode = 'SIGKILL';
        child.emit('close', null, 'SIGKILL');
      } else {
        child.signalCode = 'SIGTERM';
        // Parent exits while a descendant keeps the stdio pipes open.
        child.emit('exit', null, 'SIGTERM');
      }
    },
    notify: () => {},
    timings: { cancelGraceMs: 20, batchFlushMs: 5, heartbeatIntervalMs: 50 },
  });
  const pending = manager.handle({ action: 'update' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(manager.cancel().cancelled, true);
  const result = await pending;
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  assert.equal(result.state, 'cancelled');
  assert.equal(result.error, 'cancelled');
});

test('cli maintenance refuses an update when the resolved path differs from the checked path', async () => {
  let updateSpawned = false;
  let commandCalls = 0;
  const manager = createCliMaintenance({
    resolveKiroChoice: async () => ({ path: '/opt/kiro-b', source: 'chosen' }),
    runTrackedCommand: async () => {
      commandCalls++;
      return { ok: true, stdout: 'kiro-cli 1.0.0', stderr: '' };
    },
    spawnKiro: () => {
      updateSpawned = true;
      return makeFakeChild();
    },
    parseVersion,
    killTree: () => {},
    notify: () => {},
  });
  const result = await manager.handle({ action: 'update', expectedCliPath: '/opt/kiro-a' });
  assert.equal(result.ok, false);
  assert.equal(result.state, 'unknown');
  assert.equal(result.error, 'path-changed');
  assert.equal(updateSpawned, false);
  assert.equal(commandCalls, 0);
});

test('cli maintenance bounds update checks with one total deadline', async (t) => {
  holdEventLoop(t);
  const signals = [];
  const manager = createCliMaintenance({
    resolveKiroChoice: (options) => new Promise((resolve) => {
      const child = makeFakeChild();
      if (typeof options.onSpawn === 'function') options.onSpawn(child);
      child.once('close', () => resolve({ path: null, source: 'auto', reason: 'not-runnable' }));
    }),
    runTrackedCommand: async () => {
      throw new Error('check commands must not run after the total deadline');
    },
    spawnKiro: () => makeFakeChild(),
    parseVersion,
    killTree: (child, signal) => {
      signals.push(signal);
      child.signalCode = signal;
      child.emit('close', null, signal);
    },
    notify: () => {},
    timings: { checkTotalTimeoutMs: 25, versionTimeoutMs: 100, checkTimeoutMs: 100, batchFlushMs: 5 },
  });
  const result = await manager.handle({ action: 'check' });
  assert.equal(result.ok, false);
  assert.equal(result.state, 'unknown');
  assert.equal(result.error, 'timeout');
  assert.deepEqual(signals, ['SIGKILL']);
});

test('cli maintenance binds post-update verification to the updated path', async () => {
  const updateChild = makeFakeChild();
  const verifiedPaths = [];
  let resolveCalls = 0;
  const manager = createCliMaintenance({
    resolveKiroChoice: async () => {
      resolveCalls++;
      return resolveCalls === 1
        ? { path: '/fake/A/kiro-cli', source: 'auto' }
        : { path: '/fake/B/kiro-cli', source: 'auto' };
    },
    runTrackedCommand: async (cliPath, args) => {
      if (args[0] === '--version') {
        verifiedPaths.push(cliPath);
        return { ok: true, stdout: 'kiro-cli 1.0.0', stderr: '' };
      }
      return { ok: false };
    },
    spawnKiro: () => updateChild,
    parseVersion,
    killTree: () => {},
    notify: () => {},
    timings: { batchFlushMs: 5, heartbeatIntervalMs: 50 },
  });
  const pending = manager.handle({ action: 'update', expectedCliPath: '/fake/A/kiro-cli' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  updateChild.emit('close', 0, null);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.state, 'unknown');
  assert.equal(result.error, 'path-changed');
  assert.deepEqual(verifiedPaths, ['/fake/A/kiro-cli']);
});

test('cli maintenance times out updates, kills the child, and rejects unverifiable updates', async (t) => {
  holdEventLoop(t);
  const child = makeFakeChild();
  let killedSignal = null;
  const notifications = [];
  const timeoutManager = createCliMaintenance({
    resolveKiroChoice: async () => ({ path: '/fake/kiro-cli', source: 'auto' }),
    runTrackedCommand: async (_path, args) => {
      if (args[0] === '--version') return { ok: true, stdout: 'kiro-cli 1.0.0', stderr: '' };
      return { ok: false };
    },
    spawnKiro: () => child,
    parseVersion,
    killTree: (_child, signal) => { killedSignal = signal; },
    notify: (method) => notifications.push(method),
    timings: { updateTimeoutMs: 25, heartbeatIntervalMs: 10, batchFlushMs: 5 },
  });
  const timedOut = await timeoutManager.handle({ action: 'update' });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.error, 'timeout');
  assert.equal(killedSignal, 'SIGKILL');
  assert.ok(notifications.includes('cli-progress'));
  assert.ok(notifications.includes('progress'));

  const verifyChild = makeFakeChild();
  let versionCalls = 0;
  const verifyManager = createCliMaintenance({
    resolveKiroChoice: async () => ({ path: '/fake/kiro-cli', source: 'auto' }),
    runTrackedCommand: async (_path, args) => {
      if (args[0] === '--version') {
        versionCalls++;
        return versionCalls === 1
          ? { ok: true, stdout: 'kiro-cli 1.0.0', stderr: '' }
          : { ok: false, code: 1, stdout: '', stderr: 'not runnable' };
      }
      return { ok: false };
    },
    spawnKiro: () => verifyChild,
    parseVersion,
    killTree: () => {},
    notify: () => {},
    timings: { batchFlushMs: 5 },
  });
  const verifyPromise = verifyManager.handle({ action: 'update' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  verifyChild.emit('close', 0, null);
  const unverified = await verifyPromise;
  assert.equal(unverified.ok, false);
  assert.equal(unverified.error, 'verify-failed');
  assert.equal(unverified.version, null);
});

test('worker cliMaintenance checks, updates, redacts logs, and handles cancel', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-cli-maint-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const versionFile = path.join(dir, 'version.txt');
  const slowMarker = path.join(dir, 'slow-update');
  fs.writeFileSync(versionFile, '3.10.0');

  const kiroBin = writeMockKiro(binDir, `
    const fs = require('node:fs');
    const versionFile = ${JSON.stringify(versionFile)};
    const slowMarker = ${JSON.stringify(slowMarker)};
    const args = process.argv.slice(2);
    if (args[0] === '--version') {
      console.log('kiro-cli ' + fs.readFileSync(versionFile, 'utf8').trim());
      return;
    }
    if (args[0] === 'update' && args[1] === '--check') {
      const current = fs.readFileSync(versionFile, 'utf8').trim();
      if (current === '3.10.0') {
        console.log('Checking for updates...');
        console.log('Update available: 3.10.0 → 3.11.0');
      } else {
        console.log('Already on the latest version (' + current + ')');
      }
      return;
    }
    if (args[0] === 'update') {
      if (fs.existsSync(slowMarker)) {
        console.log('Slow update starting');
        setInterval(() => {}, 1000);
        return;
      }
      console.log('Downloading from https://user:secretpass@example.test/pkg');
      console.log('Authorization: Bearer supersecret123456');
      console.log('token=abc123');
      process.stdout.write('\\u001b[32mUpdated\\u001b[0m\\n');
      fs.writeFileSync(versionFile, '3.11.0');
    }
  `);

  const worker = startWorker({
    ...homeEnv(home),
    PATH: fixturePath(binDir),
  });
  t.after(() => {
    try { worker.child.kill('SIGKILL'); } catch { /* already exited */ }
  });

  const check = await worker.call(1, 'cliMaintenance', { action: 'check' });
  assert.equal(check.result.ok, true);
  assert.equal(check.result.state, 'newer');
  assert.equal(check.result.currentVersion, '3.10.0');
  assert.equal(check.result.latestVersion, '3.11.0');
  assert.equal(check.result.cliPath, kiroBin);

  const mismatch = await worker.call(20, 'cliMaintenance', {
    action: 'update',
    expectedCliPath: path.join(binDir, 'other-kiro-cli'),
  });
  assert.equal(mismatch.result.ok, false);
  assert.equal(mismatch.result.error, 'path-changed');
  assert.equal(fs.readFileSync(versionFile, 'utf8').trim(), '3.10.0');

  const update = await worker.call(2, 'cliMaintenance', {
    action: 'update',
    expectedCliPath: check.result.cliPath,
  });
  assert.equal(update.result.ok, true);
  assert.equal(update.result.state, 'installed');
  assert.equal(update.result.previousVersion, '3.10.0');
  assert.equal(update.result.version, '3.11.0');
  assert.equal(update.result.cliPath, kiroBin);
  assert.equal(fs.readFileSync(versionFile, 'utf8').trim(), '3.11.0');

  const progressEvents = worker.notifications
    .filter((msg) => msg.method === 'cli-progress')
    .flatMap((msg) => msg.params.events || []);
  assert.ok(progressEvents.some((event) => event.kind === 'step' && event.stage === 'prepare'));
  assert.ok(progressEvents.some((event) => event.kind === 'step' && event.stage === 'updating'));
  assert.ok(progressEvents.some((event) => event.kind === 'step' && event.stage === 'confirm'));
  assert.ok(progressEvents.some((event) => event.kind === 'step' && event.stage === 'done'));
  const serialized = JSON.stringify(progressEvents);
  assert.doesNotMatch(serialized, /secretpass|supersecret123456|abc123/);
  assert.doesNotMatch(serialized, /\u001b/);
  assert.match(serialized, /\*\*\*:\*\*\*@example\.test/);
  assert.match(serialized, /Bearer \[REDACTED\]/);

  const current = await worker.call(3, 'cliMaintenance', { action: 'check' });
  assert.equal(current.result.ok, true);
  assert.equal(current.result.state, 'current');
  assert.match(current.result.detail, /Already on the latest version/);

  const unsupported = await worker.call(4, 'cliMaintenance', { action: 'remove' });
  assert.equal(unsupported.result.ok, false);
  assert.equal(unsupported.result.error, 'unsupported-action');

  // Slow update branch can be cancelled while active.
  fs.writeFileSync(slowMarker, '1');
  const pendingUpdate = worker.call(5, 'cliMaintenance', { action: 'update' });
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const hasUpdating = worker.notifications.some((msg) => msg.method === 'cli-progress'
      && Array.isArray(msg.params.events)
      && msg.params.events.some((event) => event.kind === 'step' && event.stage === 'updating'));
    if (hasUpdating) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const cancel = await worker.call(6, 'cliMaintenanceCancel', {});
  assert.deepEqual(cancel.result, { ok: true, cancelled: true });
  const cancelled = await pendingUpdate;
  assert.equal(cancelled.result.ok, false);
  assert.equal(cancelled.result.state, 'cancelled');
  assert.equal(cancelled.result.error, 'cancelled');
  assert.equal(fs.readFileSync(versionFile, 'utf8').trim(), '3.11.0');
  const idleCancel = await worker.call(7, 'cliMaintenanceCancel', {});
  assert.deepEqual(idleCancel.result, { ok: true, cancelled: false });

  const exitCode = await worker.close();
  assert.equal(exitCode, 0);
});

test('worker refuses to verify an update against a different resolved installation', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-cli-path-bind-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binA = path.join(dir, 'bin-a');
  const binB = path.join(dir, 'bin-b');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binA, { recursive: true });
  fs.mkdirSync(binB, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const updatedMarker = path.join(dir, 'updated');
  const kiA = writeMockKiro(binA, `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    if (args[0] === '--version') {
      if (fs.existsSync(${JSON.stringify(updatedMarker)})) process.exit(1);
      console.log('kiro-cli 1.0.0');
      return;
    }
    if (args[0] === 'update' && args[1] === '--check') {
      console.log('Update available: 1.0.0 → 1.0.1');
      return;
    }
    if (args[0] === 'update') {
      console.log('Updated installation A');
      fs.writeFileSync(${JSON.stringify(updatedMarker)}, '1');
    }
  `);
  writeMockKiro(binB, `
    const args = process.argv.slice(2);
    if (args[0] === '--version') console.log('kiro-cli 9.9.9');
  `);

  const worker = startWorker({
    ...homeEnv(home),
    PATH: fixturePath(binA, binB),
  });
  t.after(() => {
    try { worker.child.kill('SIGKILL'); } catch { /* already exited */ }
  });

  const check = await worker.call(1, 'cliMaintenance', { action: 'check' });
  assert.equal(check.result.state, 'newer');
  assert.equal(check.result.cliPath, kiA);
  const update = await worker.call(2, 'cliMaintenance', {
    action: 'update',
    expectedCliPath: check.result.cliPath,
  });
  assert.equal(update.result.ok, false);
  assert.equal(update.result.state, 'unknown');
  assert.equal(update.result.error, 'path-changed');
  assert.equal(update.result.version, null);
  assert.equal(update.result.cliPath, undefined);
  assert.doesNotMatch(JSON.stringify(update.result), /9\.9\.9/);
  const exitCode = await worker.close();
  assert.equal(exitCode, 0);
});
