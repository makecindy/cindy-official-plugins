import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fixturePath, homeEnv, testEnv, writeMockKiro } from './platform-fixture.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const workerPath = path.join(root, 'kiro-acp', 'worker.js');

function startWorker(t, env) {
  const child = spawn(process.execPath, [workerPath], {
    env: testEnv(env),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const pending = new Map();
  const events = [];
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
      events.push(msg);
      if (msg.id === undefined && typeof msg.method === 'string') notifications.push(msg);
      const resolver = pending.get(msg.id);
      if (resolver) {
        pending.delete(msg.id);
        resolver(msg);
      }
    }
  });
  const sendRaw = (message) => child.stdin.write(JSON.stringify(message) + '\n');
  const call = (id, method, params, extra = {}) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`worker timed out on ${method}`)), 15_000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params, ...extra }) + '\n');
  });
  let closed = false;
  let closeCode = null;
  const closePromise = new Promise((resolve) => {
    child.once('close', (code) => {
      closed = true;
      closeCode = code;
      resolve(code);
    });
  });
  const close = () => {
    if (closed) return Promise.resolve(closeCode);
    child.stdin.end();
    return closePromise;
  };
  t.after(close);
  return { call, sendRaw, events, notifications, close };
}

function mockCli() {
  const fs = require('node:fs');
  const path = require('node:path');
  const args = process.argv.slice(2);
  const cmd = args[0];
  const home = process.env.HOME || process.env.USERPROFILE || '';
  const label = path.basename(home);
  if (process.env.CALL_LOG) {
    fs.appendFileSync(process.env.CALL_LOG, JSON.stringify({ label, args }) + '\n');
  }
  const mockDir = process.env.MOCK_DIR;
  const read = (name, fallback = null) => {
    if (!mockDir) return fallback;
    for (const key of [`${name}-${label}`, name]) {
      const file = path.join(mockDir, key);
      if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
    }
    return fallback;
  };
  if (cmd === '--version') {
    console.log('kiro-cli 3.14.0');
    return;
  }
  if (cmd === 'whoami') {
    const override = read('whoami');
    if (override === 'SIGNED_OUT') {
      console.error('Not logged in');
      process.exitCode = 1;
      return;
    }
    if (override) {
      console.log(override);
      return;
    }
    console.log(JSON.stringify({ email: label + '@example.test' }));
    return;
  }
  if (cmd === 'chat') {
    const mode = read('mode', 'ok');
    if (mode === 'hang') {
      fs.writeFileSync(path.join(mockDir, `started-${label}`), '1');
      setInterval(() => {}, 1000);
      return;
    }
    if (mode === 'fail') {
      console.error('simulated usage failure');
      process.exitCode = 1;
      return;
    }
    if (mode === 'unparseable') {
      console.log('not usage output');
      return;
    }
    const printUsage = () => {
      const used = Number(read('used', '10'));
      const plan = read('plan', 'KIRO PRO');
      const total = 1000;
      const percent = Math.round((used / total) * 1000) / 10;
      console.log(`Estimated Usage | resets on 2027-01-01 | ${plan}`);
      console.log(`Credits (${used} of ${total} covered in plan), ${percent}%`);
    };
    if (mode === 'slow') {
      fs.writeFileSync(path.join(mockDir, `started-${label}`), '1');
      setTimeout(printUsage, Number(read('delay', '200')));
      return;
    }
    printUsage();
    return;
  }
  process.exitCode = 2;
}

function makeFixture(t, env = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-usage-resilience-'));
  const bin = path.join(rootDir, 'bin');
  const home = path.join(rootDir, 'home');
  const mockDir = path.join(rootDir, 'mock');
  const log = path.join(rootDir, 'calls.log');
  for (const dir of [bin, home, mockDir]) fs.mkdirSync(dir, { recursive: true });
  const binPath = writeMockKiro(bin, '(' + mockCli.toString() + ')();');
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const control = (name, value) => {
    const file = path.join(mockDir, name);
    if (value === undefined) {
      fs.rmSync(file, { force: true });
      return;
    }
    fs.writeFileSync(file, String(value));
  };
  const calls = () => {
    if (!fs.existsSync(log)) return [];
    return fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };
  const chatCalls = () => calls().filter((entry) => entry.args[0] === 'chat');
  const cacheRoot = path.join(home, '.local', 'share', 'cindy-kiro');
  const cacheFile = path.join(cacheRoot, 'usage-cache.json');
  const retryFile = path.join(cacheRoot, 'usage-retry.json');
  const launch = (extraEnv = {}) => startWorker(t, {
    ...homeEnv(home),
    PATH: fixturePath(bin),
    MOCK_DIR: mockDir,
    CALL_LOG: log,
    ...env,
    ...extraEnv,
  });
  return {
    root: rootDir,
    bin: binPath,
    home,
    mockDir,
    log,
    cacheRoot,
    cacheFile,
    retryFile,
    control,
    calls,
    chatCalls,
    launch,
  };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function ageUsageCache(fixture, ageMs) {
  const cached = readJson(fixture.cacheFile);
  const timestamp = Date.now() - ageMs;
  cached.updatedAt = timestamp;
  cached.usage.updatedAt = timestamp;
  writeJson(fixture.cacheFile, cached);
  return timestamp;
}

function previewNotifications(worker) {
  return worker.notifications.filter((message) => message.method === 'cindy/harness-usage-preview');
}

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('timed out waiting for test condition');
}

test('usage failure falls back within 24h, persists backoff across worker restarts, and force clears it', async (t) => {
  const fixture = makeFixture(t);
  fixture.control('whoami', JSON.stringify({ email: 'dev@example.test' }));
  fixture.control('used', '100');
  const worker1 = fixture.launch();

  const first = await worker1.call(1, 'usageDetail', {});
  assert.equal(first.result.ok, true);
  assert.equal(first.result.cached, false);
  assert.equal(first.result.detail.plan, 'KIRO PRO');
  assert.equal(first.result.usage.windows[0].remainingPercent, 90);
  assert.equal(fs.existsSync(fixture.cacheFile), true);
  assert.equal(fs.existsSync(fixture.retryFile), false);

  fixture.control('mode', 'fail');
  const failed = await worker1.call(2, 'usageDetail', { force: true });
  assert.equal(failed.result.ok, false);
  assert.equal(failed.result.error, 'exec-failed');
  assert.equal(failed.result.stale, true);
  assert.equal(failed.result.detail.plan, 'KIRO PRO');
  assert.equal(failed.result.usage.windows[0].remainingPercent, 90);
  assert.equal(fs.existsSync(fixture.retryFile), true);
  const retry = readJson(fixture.retryFile);
  assert.equal(retry.accountFingerprint, readJson(fixture.cacheFile).accountFingerprint);
  assert.equal(retry.kiroPath, fixture.bin);
  assert.equal(retry.failures, 1);
  assert.equal(retry.nextAllowedAt - retry.lastFailureAt, 30_000);

  const callsBefore = fixture.chatCalls().length;
  const backoffStale = await worker1.call(3, 'usageDetail', {});
  assert.equal(backoffStale.result.ok, true);
  assert.equal(backoffStale.result.cached, true);
  assert.equal(backoffStale.result.stale, true);
  assert.equal(backoffStale.result.detail.plan, 'KIRO PRO');
  assert.equal(backoffStale.result.usage.windows[0].remainingPercent, 90);
  assert.equal(fixture.chatCalls().length, callsBefore, 'backoff must not launch a usage probe');
  const usageRpc = await worker1.call(4, 'usage', {});
  assert.equal(usageRpc.result.windows[0].remainingPercent, 90);
  assert.equal(fixture.chatCalls().length, callsBefore);
  await worker1.close();

  fixture.control('mode', 'ok');
  fixture.control('used', '400');
  const worker2 = fixture.launch();
  const restarted = await worker2.call(1, 'usageDetail', {});
  assert.equal(restarted.result.ok, true);
  assert.equal(restarted.result.cached, true);
  assert.equal(restarted.result.stale, true);
  assert.equal(restarted.result.usage.windows[0].remainingPercent, 90);
  assert.equal(fixture.chatCalls().length, callsBefore, 'persisted backoff must survive worker restart');

  const forced = await worker2.call(2, 'usageDetail', { force: true });
  assert.equal(forced.result.ok, true);
  assert.equal(forced.result.cached, false);
  assert.equal(forced.result.detail.plan, 'KIRO PRO');
  assert.equal(forced.result.usage.windows[0].remainingPercent, 60);
  assert.equal(fixture.chatCalls().length, callsBefore + 1);
  assert.equal(fs.existsSync(fixture.retryFile), false, 'successful force probe clears persisted backoff');

  const freshCache = await worker2.call(3, 'usageDetail', {});
  assert.equal(freshCache.result.ok, true);
  assert.equal(freshCache.result.cached, true);
  assert.equal(freshCache.result.stale, undefined);
  assert.equal(freshCache.result.usage.windows[0].remainingPercent, 60);
  assert.equal(fixture.chatCalls().length, callsBefore + 1);
});

test('usage failure backoff grows exponentially and caps at 10 minutes', async (t) => {
  const fixture = makeFixture(t);
  fixture.control('used', '100');
  const worker = fixture.launch();
  const seed = await worker.call(1, 'usageDetail', {});
  assert.equal(seed.result.ok, true);
  fixture.control('mode', 'fail');

  const delays = [];
  let id = 2;
  for (let index = 0; index < 8; index += 1) {
    const result = await worker.call(id++, 'usageDetail', { force: true });
    assert.equal(result.result.ok, false);
    assert.equal(result.result.error, 'exec-failed');
    assert.equal(result.result.stale, true);
    const retry = readJson(fixture.retryFile);
    assert.equal(retry.failures, index + 1);
    delays.push(retry.nextAllowedAt - retry.lastFailureAt);
  }
  assert.deepEqual(delays, [
    30_000,
    60_000,
    120_000,
    240_000,
    480_000,
    600_000,
    600_000,
    600_000,
  ]);
});

test('stale fallback is rejected beyond the 24h maximum stale window', async (t) => {
  const fixture = makeFixture(t);
  fixture.control('used', '100');
  const worker = fixture.launch();
  const seed = await worker.call(1, 'usageDetail', {});
  assert.equal(seed.result.ok, true);
  const cached = readJson(fixture.cacheFile);
  const now = Date.now();

  const expiredAt = now - 24 * 60 * 60 * 1000 - 5_000;
  cached.updatedAt = expiredAt;
  cached.usage.updatedAt = expiredAt;
  writeJson(fixture.cacheFile, cached);
  fixture.control('mode', 'fail');

  const expired = await worker.call(2, 'usageDetail', {});
  assert.equal(expired.result.ok, false);
  assert.equal(expired.result.error, 'exec-failed');
  assert.equal(expired.result.stale, false);
  assert.equal(expired.result.usage, null);
  assert.equal(expired.result.detail, null);
  assert.equal(fs.existsSync(fixture.retryFile), true);

  fs.rmSync(fixture.retryFile, { force: true });
  const withinAt = now - 23 * 60 * 60 * 1000;
  cached.updatedAt = withinAt;
  cached.usage.updatedAt = withinAt;
  writeJson(fixture.cacheFile, cached);
  const within = await worker.call(3, 'usageDetail', {});
  assert.equal(within.result.ok, false);
  assert.equal(within.result.error, 'exec-failed');
  assert.equal(within.result.stale, true);
  assert.equal(within.result.usage.updatedAt, withinAt);
  assert.equal(within.result.usage.windows[0].remainingPercent, 90);
});

test('usage probe timeout records backoff and returns stale data when available', async (t) => {
  const fixture = makeFixture(t);
  fixture.control('used', '100');
  const seedWorker = fixture.launch();
  const seed = await seedWorker.call(1, 'usageDetail', {});
  assert.equal(seed.result.ok, true);
  await seedWorker.close();
  const worker = fixture.launch({ KIRO_ACP_USAGE_PROBE_TIMEOUT_MS: '150' });

  fixture.control('mode', 'hang');
  const timedOut = await worker.call(2, 'usageDetail', { force: true });
  assert.equal(timedOut.result.ok, false);
  assert.equal(timedOut.result.error, 'usage-timeout');
  assert.equal(timedOut.result.stale, true);
  assert.equal(timedOut.result.usage.windows[0].remainingPercent, 90);
  assert.equal(readJson(fixture.retryFile).failures, 1);

  const callsBefore = fixture.chatCalls().length;
  const backoff = await worker.call(3, 'usageDetail', {});
  assert.equal(backoff.result.ok, true);
  assert.equal(backoff.result.stale, true);
  assert.equal(fixture.chatCalls().length, callsBefore);

  // Without an eligible cached snapshot, timeout keeps the structured timeout error.
  fixture.control('mode', 'hang');
  fs.rmSync(fixture.cacheFile, { force: true });
  fs.rmSync(fixture.retryFile, { force: true });
  const noCache = await worker.call(4, 'usageDetail', { force: true });
  assert.equal(noCache.result.ok, false);
  assert.equal(noCache.result.error, 'usage-timeout');
  assert.equal(noCache.result.usage, null);
  assert.equal(readJson(fixture.retryFile).failures, 1);
});

test('cache and backoff stay scoped to the verified account and CLI path', async (t) => {
  const fixture = makeFixture(t);
  fixture.control('whoami', JSON.stringify({ email: 'a@example.test' }));
  fixture.control('used', '100');
  const worker = fixture.launch();

  assert.equal((await worker.call(1, 'usageDetail', {})).result.ok, true);
  fixture.control('mode', 'fail');
  const failed = await worker.call(2, 'usageDetail', { force: true });
  assert.equal(failed.result.ok, false);
  const retryA = readJson(fixture.retryFile);
  assert.equal(retryA.failures, 1);

  fixture.control('whoami', JSON.stringify({ email: 'b@example.test' }));
  fixture.control('mode', 'ok');
  fixture.control('used', '200');
  const accountB = await worker.call(3, 'usageDetail', {});
  assert.equal(accountB.result.ok, true);
  assert.equal(accountB.result.cached, false);
  assert.equal(accountB.result.usage.windows[0].remainingPercent, 80);
  assert.equal(readJson(fixture.retryFile).accountFingerprint, retryA.accountFingerprint,
    'another account must not overwrite or reuse the original account backoff');

  fixture.control('whoami', JSON.stringify({ email: 'a@example.test' }));
  fixture.control('mode', 'fail');
  const callsBefore = fixture.chatCalls().length;
  const accountAAgain = await worker.call(4, 'usageDetail', {});
  assert.equal(accountAAgain.result.ok, false);
  assert.equal(accountAAgain.result.error, 'backoff');
  assert.equal(accountAAgain.result.usage, null);
  assert.equal(fixture.chatCalls().length, callsBefore, 'A backoff must not regress to live probing');
  assert.notEqual(readJson(fixture.cacheFile).accountFingerprint, retryA.accountFingerprint);

  // A mismatched CLI path cannot use this retry state.
  const cachedB = readJson(fixture.cacheFile);
  const fingerprintB = cachedB.accountFingerprint;
  fs.rmSync(fixture.cacheFile, { force: true });
  writeJson(fixture.retryFile, {
    ...retryA,
    accountFingerprint: fingerprintB,
    kiroPath: '/other/path/kiro-cli',
  });
  fixture.control('whoami', JSON.stringify({ email: 'b@example.test' }));
  fixture.control('mode', 'ok');
  fixture.control('used', '300');
  const pathSwitch = await worker.call(5, 'usageDetail', {});
  assert.equal(pathSwitch.result.ok, true);
  assert.equal(pathSwitch.result.cached, false);
  assert.equal(pathSwitch.result.usage.windows[0].remainingPercent, 70);
});

test('isolated account directories keep cache and retry state separate', async (t) => {
  const fixture = makeFixture(t);
  const acctA = path.join(fixture.root, 'acct-a');
  const acctB = path.join(fixture.root, 'acct-b');
  for (const dir of [acctA, acctB]) {
    fs.mkdirSync(path.join(dir, 'kiro-data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'kiro-data', 'auth.mock'), 'signed-in');
  }
  fixture.control('mode-acct-a', 'fail');
  fixture.control('mode-acct-b', 'ok');
  fixture.control('used-acct-b', '500');
  const worker = fixture.launch();

  const failedA = await worker.call(1, 'usageDetail', { accountDir: acctA });
  assert.equal(failedA.result.ok, false);
  assert.equal(failedA.result.error, 'exec-failed');
  const retryA = path.join(acctA, 'cindy-kiro', 'usage-retry.json');
  assert.equal(fs.existsSync(retryA), true);
  assert.equal(fs.existsSync(path.join(acctB, 'cindy-kiro', 'usage-retry.json')), false);
  assert.equal(fs.existsSync(fixture.retryFile), false);

  const okB = await worker.call(2, 'usageDetail', { accountDir: acctB });
  assert.equal(okB.result.ok, true);
  assert.equal(okB.result.cached, false);
  assert.equal(okB.result.usage.windows[0].remainingPercent, 50);
  assert.equal(fs.existsSync(path.join(acctB, 'cindy-kiro', 'usage-retry.json')), false);
  assert.equal(fs.existsSync(retryA), true);

  const blockedA = await worker.call(3, 'usageDetail', { accountDir: acctA });
  assert.equal(blockedA.result.ok, false);
  assert.equal(blockedA.result.error, 'backoff');

  fixture.control('mode-acct-a', 'ok');
  fixture.control('used-acct-a', '250');
  const forcedA = await worker.call(4, 'usageDetail', { accountDir: acctA, force: true });
  assert.equal(forcedA.result.ok, true);
  assert.equal(forcedA.result.usage.windows[0].remainingPercent, 75);
  assert.equal(fs.existsSync(retryA), false);
});

test('bad, oversized, future, and cache clock-jump states recover within bounds', async (t) => {
  const fixture = makeFixture(t);
  fixture.control('used', '100');
  const worker = fixture.launch();
  assert.equal((await worker.call(1, 'usageDetail', {})).result.ok, true);
  const cached = readJson(fixture.cacheFile);

  // Malformed backoff state is ignored and replaced on the next failure.
  fs.mkdirSync(fixture.cacheRoot, { recursive: true });
  fs.writeFileSync(fixture.retryFile, '{not-json');
  fs.rmSync(fixture.cacheFile, { force: true });
  fixture.control('mode', 'fail');
  const recovered = await worker.call(2, 'usageDetail', {});
  assert.equal(recovered.result.ok, false);
  assert.equal(recovered.result.error, 'exec-failed');
  const retry = readJson(fixture.retryFile);
  assert.equal(retry.failures, 1);
  assert.equal(retry.accountFingerprint, cached.accountFingerprint);

  // Oversized backoff state is ignored and cleared after a success.
  fs.writeFileSync(fixture.retryFile, 'x'.repeat(300 * 1024));
  fixture.control('mode', 'ok');
  fixture.control('used', '200');
  const oversized = await worker.call(3, 'usageDetail', {});
  assert.equal(oversized.result.ok, true);
  assert.equal(oversized.result.cached, false);
  assert.equal(oversized.result.usage.windows[0].remainingPercent, 80);
  assert.equal(fs.existsSync(fixture.retryFile), false);

  // A future failure timestamp (backward clock jump) is bounded and ignored.
  const currentCache = readJson(fixture.cacheFile);
  fs.rmSync(fixture.cacheFile, { force: true });
  writeJson(fixture.retryFile, {
    accountFingerprint: currentCache.accountFingerprint,
    kiroPath: fixture.bin,
    failures: 3,
    lastFailureAt: Date.now() + 60 * 60 * 1000,
    nextAllowedAt: Date.now() + 60 * 60 * 1000 + 30_000,
  });
  fixture.control('used', '300');
  const clockJump = await worker.call(4, 'usageDetail', {});
  assert.equal(clockJump.result.ok, true);
  assert.equal(clockJump.result.cached, false);
  assert.equal(clockJump.result.usage.windows[0].remainingPercent, 70);

  // A future cache timestamp is not trusted as fresh.
  const jumpCache = readJson(fixture.cacheFile);
  jumpCache.updatedAt = Date.now() + 60 * 60 * 1000;
  jumpCache.usage.updatedAt = jumpCache.updatedAt;
  writeJson(fixture.cacheFile, jumpCache);
  fixture.control('used', '400');
  const cacheJump = await worker.call(5, 'usageDetail', {});
  assert.equal(cacheJump.result.ok, true);
  assert.equal(cacheJump.result.cached, false);
  assert.equal(cacheJump.result.usage.windows[0].remainingPercent, 60);
});

test('diagnostics summarizes cache, active backoff, and protocol state without extra probes or private data', async (t) => {
  const fixture = makeFixture(t);
  fixture.control('whoami', JSON.stringify({ email: 'dev@example.test' }));
  fixture.control('used', '100');
  const worker = fixture.launch();
  assert.equal((await worker.call(1, 'usageDetail', {})).result.ok, true);
  fixture.control('mode', 'fail');
  assert.equal((await worker.call(2, 'usageDetail', { force: true })).result.ok, false);

  const callsBefore = fixture.calls().length;
  const diag = await worker.call(3, 'diagnostics', { locale: 'en' });
  assert.equal(diag.result.ok, true);
  const usageCheck = diag.result.checks.find((check) => check.id === 'usage');
  assert.ok(usageCheck);
  assert.equal(usageCheck.ok, false);
  assert.match(usageCheck.summary, /cacheAge=\d+s/);
  assert.match(usageCheck.summary, /cacheMatch=match/);
  assert.match(usageCheck.summary, /active=false/);
  assert.match(usageCheck.summary, /windows=1/);
  assert.match(usageCheck.summary, /backoff=active\(failures=1,retryIn=\d+s\)/);
  const protocolCheck = diag.result.checks.find((check) => check.id === 'protocol');
  assert.ok(protocolCheck);
  assert.equal(protocolCheck.ok, true);
  assert.match(protocolCheck.summary, /contextSnapshot=v1\(remote\)/);
  assert.match(protocolCheck.summary, /systemPrompt=remote/);
  assert.match(protocolCheck.summary, /hostToolsOnly=supported/);
  assert.match(protocolCheck.summary, /engineMode=auto/);

  const serialized = JSON.stringify(diag.result);
  assert.doesNotMatch(serialized, /dev@example\.test/);
  assert.doesNotMatch(serialized, new RegExp(fixture.root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const newCalls = fixture.calls().slice(callsBefore);
  assert.deepEqual(newCalls.filter((entry) => entry.args[0] === 'acp' || entry.args[0] === 'chat'), []);

  fs.writeFileSync(fixture.retryFile, '{broken');
  const corruptDiag = await worker.call(4, 'diagnostics', { locale: 'en' });
  const corruptUsage = corruptDiag.result.checks.find((check) => check.id === 'usage');
  assert.match(corruptUsage.summary, /backoff=unknown/);
  assert.doesNotMatch(JSON.stringify(corruptDiag.result), /dev@example\.test|kiro-usage-resilience-/);

  fixture.control('mode', 'ok');
  const recovered = await worker.call(5, 'usageDetail', { force: true });
  assert.equal(recovered.result.ok, true);
  assert.equal(fs.existsSync(fixture.retryFile), false);
  const cleanDiag = await worker.call(6, 'diagnostics', { locale: 'en' });
  const cleanUsage = cleanDiag.result.checks.find((check) => check.id === 'usage');
  assert.equal(cleanUsage.ok, true);
  assert.match(cleanUsage.summary, /backoff=none/);
});


test('usage preview emits a cached snapshot before a slow probe and preserves the request id', async (t) => {
  const fixture = makeFixture(t);
  fixture.control('used', '100');
  const worker = fixture.launch();
  assert.equal((await worker.call(1, 'usageDetail', {})).result.ok, true);
  const oldAt = ageUsageCache(fixture, 2 * 60 * 60 * 1000);
  fixture.control('mode', 'slow');
  fixture.control('delay', '250');
  fixture.control('used', '400');

  const reply = await worker.call('preview-request', 'usage', {}, { cindy: { usagePreview: true } });
  assert.equal(reply.result.windows[0].remainingPercent, 60);
  const previews = previewNotifications(worker);
  assert.equal(previews.length, 1);
  assert.equal(previews[0].params.requestId, 'preview-request');
  assert.equal(previews[0].params.usage.updatedAt, oldAt);
  assert.equal(previews[0].params.usage.windows[0].remainingPercent, 90);
  const notificationIndex = worker.events.findIndex((message) => message.method === 'cindy/harness-usage-preview');
  const replyIndex = worker.events.findIndex((message) => message.id === 'preview-request');
  assert.ok(notificationIndex >= 0 && replyIndex > notificationIndex, 'preview must precede the final reply');
  assert.equal(fixture.chatCalls().length, 2);
});

test('usage preview is skipped for fresh cache, force, missing feedback/id, expired cache, and account mismatch', async (t) => {
  const fixture = makeFixture(t);
  fixture.control('whoami', JSON.stringify({ email: 'a@example.test' }));
  fixture.control('used', '100');
  const worker = fixture.launch();
  assert.equal((await worker.call(1, 'usageDetail', {})).result.ok, true);

  // Fresh cache is returned directly with no slow probe and no preview.
  const fresh = await worker.call(2, 'usage', {}, { cindy: { usagePreview: true } });
  assert.equal(fresh.result.windows[0].remainingPercent, 90);
  assert.equal(previewNotifications(worker).length, 0);

  // Force always bypasses preview, even with stale cache.
  ageUsageCache(fixture, 2 * 60 * 60 * 1000);
  fixture.control('mode', 'slow');
  fixture.control('delay', '100');
  fixture.control('used', '400');
  const forced = await worker.call(3, 'usage', { force: true }, { cindy: { usagePreview: true } });
  assert.equal(forced.result.windows[0].remainingPercent, 60);
  assert.equal(previewNotifications(worker).length, 0);

  // Without usagePreview feedback there is no preview.
  ageUsageCache(fixture, 2 * 60 * 60 * 1000);
  fixture.control('used', '500');
  const noFeedback = await worker.call(4, 'usage', {});
  assert.equal(noFeedback.result.windows[0].remainingPercent, 50);
  assert.equal(previewNotifications(worker).length, 0);

  // Without a request id there is no preview; wait for its persisted result.
  ageUsageCache(fixture, 2 * 60 * 60 * 1000);
  fixture.control('used', '600');
  const callsBefore = fixture.chatCalls().length;
  worker.sendRaw({
    jsonrpc: '2.0',
    method: 'usage',
    params: {},
    cindy: { usagePreview: true },
  });
  await waitFor(() => fixture.chatCalls().length > callsBefore);
  await waitFor(() => {
    try {
      return readJson(fixture.cacheFile).usage.windows[0].remainingPercent === 40;
    } catch {
      return false;
    }
  });
  assert.equal(previewNotifications(worker).length, 0);

  // A snapshot older than the 24h stale window is not previewed.
  ageUsageCache(fixture, 25 * 60 * 60 * 1000);
  fixture.control('used', '700');
  const expired = await worker.call(5, 'usage', {}, { cindy: { usagePreview: true } });
  assert.equal(expired.result.windows[0].remainingPercent, 30);
  assert.equal(previewNotifications(worker).length, 0);

  // Another verified account cannot preview the previous account's cache.
  fixture.control('whoami', JSON.stringify({ email: 'b@example.test' }));
  fixture.control('used', '800');
  const switched = await worker.call(6, 'usage', {}, { cindy: { usagePreview: true } });
  assert.equal(switched.result.windows[0].remainingPercent, 20);
  assert.equal(previewNotifications(worker).length, 0);
});

test('usage preview coalesces with an existing read and emits one preview per request', async (t) => {
  const fixture = makeFixture(t);
  fixture.control('used', '100');
  const worker = fixture.launch();
  assert.equal((await worker.call(1, 'usageDetail', {})).result.ok, true);
  const oldAt = ageUsageCache(fixture, 2 * 60 * 60 * 1000);
  fixture.control('mode', 'slow');
  fixture.control('delay', '1200');
  fixture.control('used', '400');
  const callsBefore = fixture.chatCalls().length;

  const first = worker.call(20, 'usage', {}, { cindy: { usagePreview: true } });
  await waitFor(() => fixture.chatCalls().length > callsBefore);
  const second = worker.call(21, 'usage', {}, { cindy: { usagePreview: true } });
  const [firstReply, secondReply] = await Promise.all([first, second]);
  assert.equal(firstReply.result.windows[0].remainingPercent, 60);
  assert.equal(secondReply.result.windows[0].remainingPercent, 60);
  assert.equal(fixture.chatCalls().length, callsBefore + 1, 'coalesced preview reads must share one probe');
  const previews = previewNotifications(worker);
  assert.deepEqual(previews.map((message) => message.params.requestId), [20, 21]);
  assert.ok(previews.every((message) => message.params.usage.updatedAt === oldAt));
});

test('usage preview timeout returns -32001, respects timeout backoff, and retryTimedOutUsage bypasses it', async (t) => {
  const fixture = makeFixture(t);
  fixture.control('used', '100');
  const seedWorker = fixture.launch();
  assert.equal((await seedWorker.call(1, 'usageDetail', {})).result.ok, true);
  await seedWorker.close();
  const worker = fixture.launch({ KIRO_ACP_USAGE_PROBE_TIMEOUT_MS: '150' });
  const oldAt = ageUsageCache(fixture, 2 * 60 * 60 * 1000);
  fixture.control('mode', 'hang');

  const timedOut = await worker.call(2, 'usage', {}, { cindy: { usagePreview: true } });
  assert.equal(timedOut.error.code, -32001);
  assert.deepEqual(timedOut.error.data, { reason: 'usage-timeout' });
  const previews = previewNotifications(worker);
  assert.equal(previews.length, 1);
  assert.equal(previews[0].params.requestId, 2);
  assert.equal(previews[0].params.usage.updatedAt, oldAt);
  assert.equal(readJson(fixture.retryFile).failures, 1);

  const callsBefore = fixture.chatCalls().length;
  const cooledDown = await worker.call(3, 'usage', {}, { cindy: { usagePreview: true } });
  assert.equal(cooledDown.error.code, -32001);
  assert.deepEqual(cooledDown.error.data, { reason: 'usage-timeout' });
  assert.equal(fixture.chatCalls().length, callsBefore, 'timeout backoff must skip another probe');
  assert.equal(previewNotifications(worker).length, 1, 'timeout backoff must not emit another preview');

  fixture.control('mode', 'ok');
  fixture.control('used', '500');
  const retried = await worker.call(4, 'usage', {}, {
    cindy: { usagePreview: true, retryTimedOutUsage: true },
  });
  assert.equal(retried.result.windows[0].remainingPercent, 50);
  assert.equal(fixture.chatCalls().length, callsBefore + 1);
  assert.equal(readJson(fixture.cacheFile).usage.windows[0].remainingPercent, 50);
  assert.equal(fs.existsSync(fixture.retryFile), false);
  assert.equal(previewNotifications(worker).length, 1, 'forced retry must not emit a preview');
});


test('usage preview uses only the matching isolated account cache', async (t) => {
  const fixture = makeFixture(t);
  const acctA = path.join(fixture.root, 'acct-a');
  const acctB = path.join(fixture.root, 'acct-b');
  for (const dir of [acctA, acctB]) {
    fs.mkdirSync(path.join(dir, 'kiro-data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'kiro-data', 'auth.mock'), 'signed-in');
  }
  fixture.control('used-acct-a', '100');
  fixture.control('mode', 'slow');
  fixture.control('delay', '100');
  fixture.control('used-acct-b', '500');
  const worker = fixture.launch();
  assert.equal((await worker.call(1, 'usageDetail', { accountDir: acctA })).result.ok, true);
  const cacheFile = path.join(acctA, 'cindy-kiro', 'usage-cache.json');
  const cached = readJson(cacheFile);
  const oldAt = Date.now() - 2 * 60 * 60 * 1000;
  cached.updatedAt = oldAt;
  cached.usage.updatedAt = oldAt;
  writeJson(cacheFile, cached);

  const preview = await worker.call(2, 'usage', { accountDir: acctA }, { cindy: { usagePreview: true } });
  assert.equal(preview.result.windows[0].remainingPercent, 90);
  const previews = previewNotifications(worker);
  assert.equal(previews.length, 1);
  assert.equal(previews[0].params.usage.updatedAt, oldAt);

  const other = await worker.call(3, 'usage', { accountDir: acctB }, { cindy: { usagePreview: true } });
  assert.equal(other.result.windows[0].remainingPercent, 50);
  assert.equal(previewNotifications(worker).length, 1, 'another isolated account has no preview cache');
});
