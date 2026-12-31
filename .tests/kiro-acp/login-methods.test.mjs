import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fixturePath, homeEnv, testEnv, writeMockKiro } from './platform-fixture.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const workerPath = path.join(root, 'kiro-acp', 'worker.js');
const mainSource = fs.readFileSync(path.join(root, 'kiro-acp', 'main.js'), 'utf8');

const LOCALE_LABELS = {
  'zh-CN': ['Google 登录', 'GitHub 登录'],
  en: ['Google sign-in', 'GitHub sign-in'],
  ja: ['Google サインイン', 'GitHub サインイン'],
  ko: ['Google 로그인', 'GitHub 로그인'],
};

function tick(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, message, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await tick(10);
  }
  throw new Error(message);
}

function startWorker(t, env) {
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
      if (msg.id === undefined || msg.id === null) {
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
  const call = (id, method, params) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`worker timed out on ${method}`)), 10_000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const close = () => new Promise((resolve) => {
    child.once('close', (code) => resolve(code));
    child.stdin.end();
  });
  t.after(close);
  return { call, close, notifications };
}

function mockCli() {
  const fs = require('node:fs');
  const path = require('node:path');
  const readline = require('node:readline');
  const args = process.argv.slice(2);
  const cmd = args[0];
  const home = process.env.HOME || process.env.USERPROFILE || '';
  const label = path.basename(home);
  if (process.env.CALL_LOG) {
    fs.appendFileSync(process.env.CALL_LOG, label + ':' + args.join(' ') + '\n');
  }
  const storeRoot = process.env.KIRO_DATA_DIR || path.join(home, 'kiro-data');
  const authFile = path.join(storeRoot, 'auth.mock');
  if (cmd === '--version') {
    console.log('kiro-cli 3.14.0');
    return;
  }
  if (cmd === 'whoami') {
    if (fs.existsSync(authFile)) {
      const kind = fs.readFileSync(authFile, 'utf8').trim();
      const email = label + '@example.test';
      if (kind === 'google') console.log(JSON.stringify({ email, provider: 'Google', accountType: 'SocialGoogle' }));
      else if (kind === 'github') console.log(JSON.stringify({ email, provider: 'GitHub', accountType: 'SocialGithub' }));
      else if (kind === 'unknown-provider') console.log(JSON.stringify({ email, provider: 'BuilderId' }));
      else console.log(JSON.stringify({ email }));
      return;
    }
    console.error('Not logged in');
    process.exitCode = 1;
    return;
  }
  if (cmd === 'login') {
    const behavior = process.env.MOCK_LOGIN || 'ok';
    if (behavior === 'hang') {
      fs.writeFileSync(process.env.MOCK_STARTED || path.join(storeRoot, 'started'), '1');
      setInterval(() => {}, 1000);
      return;
    }
    if (behavior === 'fail') {
      console.log('https://example.test/device?user_code=ABCD-EFGH');
      console.error('Open https://example.test/device?user_code=ABCD-EFGH and enter code ABCD-EFGH token=supersecret Bearer abcdefghijklmnop');
      setTimeout(() => process.exit(1), 90);
      return;
    }
    fs.mkdirSync(storeRoot, { recursive: true });
    const kind = args.includes('github') ? 'github' : args.includes('google') ? 'google' : 'legacy';
    fs.writeFileSync(authFile, kind);
    return;
  }
  if (cmd === 'logout') {
    fs.rmSync(authFile, { force: true });
    return;
  }
  if (cmd === 'acp') {
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (!msg || msg.id === undefined) return;
      let result = {};
      if (msg.method === 'initialize') result = { agentCapabilities: { sessionCapabilities: { close: {}, delete: {} } } };
      else if (msg.method === 'session/new') result = { sessionId: 'login-check' };
      console.log(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    });
    return;
  }
  process.exitCode = 2;
}

function makeFixture(t, env = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-login-methods-'));
  const bin = path.join(rootDir, 'bin');
  const hostHome = path.join(rootDir, 'host-home');
  const log = path.join(rootDir, 'calls.log');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(hostHome, { recursive: true });
  writeMockKiro(bin, '(' + mockCli.toString() + ')();');
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  const accounts = new Map();
  function account(name) {
    if (accounts.has(name)) return accounts.get(name);
    const dir = path.join(rootDir, name);
    fs.mkdirSync(dir, { recursive: true });
    accounts.set(name, dir);
    return dir;
  }
  function writeAuth(name, kind) {
    const dir = account(name);
    const store = path.join(dir, 'kiro-data');
    fs.mkdirSync(store, { recursive: true });
    fs.writeFileSync(path.join(store, 'auth.mock'), kind);
    return dir;
  }
  function launch(extraEnv = {}) {
    return startWorker(t, {
      ...homeEnv(hostHome),
      PATH: fixturePath(bin),
      CALL_LOG: log,
      ...env,
      ...extraEnv,
    });
  }
  return { root: rootDir, bin, hostHome, log, account, writeAuth, launch };
}

function loginCalls(log) {
  if (!fs.existsSync(log)) return [];
  return fs.readFileSync(log, 'utf8').split('\n').filter((line) => line.includes(':login'));
}

function loadMain({ uiLocale }) {
  const publishes = [];
  let hostMessage = null;
  const FakeChannel = class {
    constructor() {
      this.onmessage = null;
      this.posted = [];
    }
    postMessage(message) { this.posted.push(message); }
  };
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: (url, options) => {
      if (url === '/kv') return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve(null) });
      if (url === '/harnesses') {
        publishes.push(JSON.parse(options.body));
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve(null) });
    },
    cindy: {
      request: () => Promise.resolve({ ok: true, context: { uiLocale } }),
      node: {
        request: (request) => {
          if (request.method === 'detect') {
            return Promise.resolve({
              ok: true,
              result: {
                available: true,
                installed: true,
                path: '/Users/test/.local/bin/kiro-cli',
                version: '3.14.0',
                source: 'auto',
                auth: { state: 'signed-in', method: 'cli', identity: 'dev@example.test' },
                engineMode: 'auto',
                modelOwner: 'owner',
                modelEpoch: 'epoch',
              },
            });
          }
          if (request.method === 'listModels') {
            return Promise.resolve({ ok: true, result: { supported: true, models: [{ id: 'm1', name: 'm1' }] } });
          }
          return Promise.resolve({ ok: false });
        },
      },
      onHostMessage: (fn) => { hostMessage = fn; },
    },
    BroadcastChannel: FakeChannel,
  };
  vm.runInNewContext(mainSource, sandbox, { filename: 'main.js' });
  return {
    publishes,
    hostMessage: () => hostMessage,
    latestMethods: () => publishes.at(-1)?.harnesses?.[0]?.accounts?.methods,
  };
}

test('main.js publishes fixed Google and GitHub browser sign-in methods in all four locales', async (t) => {
  for (const locale of Object.keys(LOCALE_LABELS)) {
    await t.test(locale, async () => {
      const driver = loadMain({ uiLocale: locale });
      const methods = await waitFor(() => {
        const current = driver.latestMethods();
        return current && current.length === 2 ? current : null;
      }, 'harness entry with account methods not published');
      assert.deepEqual(methods.map((method) => method.id), ['kiro-google', 'kiro-github']);
      assert.deepEqual(methods.map((method) => method.kind), ['browser', 'browser']);
      assert.deepEqual(methods.map((method) => method.label), LOCALE_LABELS[locale]);
      assert.equal(JSON.stringify(methods).includes('device'), false);
      assert.equal(JSON.stringify(methods).includes('builder'), false);
      assert.equal(JSON.stringify(methods).includes('iam'), false);
    });
  }

  const driver = loadMain({ uiLocale: 'en' });
  await waitFor(() => driver.latestMethods()?.length === 2, 'initial en methods not published');
  const count = driver.publishes.length;
  driver.hostMessage()({ type: 'host-context-changed', context: { uiLocale: 'zh-CN' } });
  const updated = await waitFor(() => {
    if (driver.publishes.length <= count) return null;
    const methods = driver.latestMethods();
    return methods?.[0]?.label === LOCALE_LABELS['zh-CN'][0] ? methods : null;
  }, 'updated locale methods not published');
  assert.deepEqual(updated.map((method) => method.label), LOCALE_LABELS['zh-CN']);
});

test('worker accountLogin maps each method to fixed CLI arguments inside its isolated account directory', async (t) => {
  const fixture = makeFixture(t);
  const worker = fixture.launch({ KIRO_ACP_LOGIN_PROGRESS_INTERVAL_MS: '30' });
  const googleDir = fixture.account('acct-google');
  const githubDir = fixture.account('acct-github');
  const legacyDir = fixture.account('acct-legacy');

  assert.deepEqual(
    (await worker.call(1, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-google', accountDir: googleDir })).result,
    { ok: true },
  );
  assert.deepEqual(
    (await worker.call(2, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-github', accountDir: githubDir })).result,
    { ok: true },
  );
  assert.deepEqual(
    (await worker.call(3, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-cli', accountDir: legacyDir })).result,
    { ok: true },
  );

  assert.deepEqual(loginCalls(fixture.log), [
    'acct-google:login --social google',
    'acct-github:login --social github',
    'acct-legacy:login',
  ]);
  const googleStatus = await worker.call(4, 'accountStatus', { accountDir: googleDir });
  assert.equal(googleStatus.result.identity.email, 'acct-google@example.test');
  assert.equal(fs.readFileSync(path.join(googleDir, 'kiro-data', 'auth.mock'), 'utf8'), 'google');
  const githubStatus = await worker.call(5, 'accountStatus', { accountDir: githubDir });
  assert.equal(githubStatus.result.identity.email, 'acct-github@example.test');
  assert.equal(fs.readFileSync(path.join(githubDir, 'kiro-data', 'auth.mock'), 'utf8'), 'github');
  assert.equal(fs.readFileSync(path.join(legacyDir, 'kiro-data', 'auth.mock'), 'utf8'), 'legacy');
  assert.doesNotMatch(fs.readFileSync(fixture.log, 'utf8'), /login[^\n]*(--use-device-flow|logout)/);
  assert.doesNotMatch(fs.readFileSync(fixture.log, 'utf8'), /:logout/);
});

test('already signed-in accounts keep their provider without implicit logout or false success', async (t) => {
  const fixture = makeFixture(t);
  const googleDir = fixture.writeAuth('acct-google', 'google');
  const githubDir = fixture.writeAuth('acct-github', 'github');
  const unknownDir = fixture.writeAuth('acct-unknown', 'unknown-provider');
  const worker = fixture.launch();

  // Re-authenticating the same provider still completes without running login/logout.
  assert.deepEqual(
    (await worker.call(1, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-google', accountDir: googleDir })).result,
    { ok: true },
  );
  assert.deepEqual(
    (await worker.call(2, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-github', accountDir: githubDir })).result,
    { ok: true },
  );

  // A different provider or an unconfirmable existing session must fail, not report success.
  const wrongProvider = await worker.call(3, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-github', accountDir: googleDir });
  assert.equal(wrongProvider.result.ok, false);
  assert.equal(wrongProvider.result.error, 'failed');
  assert.match(wrongProvider.result.message, /different method/i);
  const unknownProvider = await worker.call(4, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-google', accountDir: unknownDir });
  assert.equal(unknownProvider.result.ok, false);
  assert.equal(unknownProvider.result.error, 'failed');
  assert.match(unknownProvider.result.message, /already signed in/i);

  assert.deepEqual(loginCalls(fixture.log), []);
  assert.doesNotMatch(fs.readFileSync(fixture.log, 'utf8'), /:logout/);
  assert.equal(fs.readFileSync(path.join(googleDir, 'kiro-data', 'auth.mock'), 'utf8'), 'google');
  assert.equal(fs.readFileSync(path.join(githubDir, 'kiro-data', 'auth.mock'), 'utf8'), 'github');
  assert.equal(fs.existsSync(path.join(unknownDir, 'cindy-isolation-unverified')), false);
});

test('worker rejects unsupported methods and secrets, and never forwards login URLs, codes, or credentials', async (t) => {
  const fixture = makeFixture(t, { MOCK_LOGIN: 'fail', KIRO_ACP_LOGIN_PROGRESS_INTERVAL_MS: '30' });
  const worker = fixture.launch();
  const googleDir = fixture.account('acct-google');
  const legacyDir = fixture.account('acct-legacy');

  for (const methodId of ['kiro-builder-id', 'kiro-iam-idc', 'toString', '', undefined]) {
    const result = await worker.call(1, 'accountLogin', {
      harnessId: 'kiro',
      methodId,
      accountDir: googleDir,
    });
    assert.deepEqual(result.result, { ok: false, error: 'unsupported' }, String(methodId));
  }
  for (const methodId of ['kiro-google', 'kiro-github', 'kiro-cli']) {
    const result = await worker.call(2, 'accountLogin', {
      harnessId: 'kiro',
      methodId,
      secret: 'user-supplied-secret',
      accountDir: googleDir,
    });
    assert.deepEqual(result.result, { ok: false, error: 'invalid-secret' }, methodId);
  }
  assert.equal(fs.existsSync(fixture.log), false, 'rejected methods must not launch kiro-cli');

  const failed = await worker.call(3, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-google', accountDir: googleDir });
  assert.equal(failed.result.ok, false);
  assert.equal(failed.result.error, 'failed');
  assert.doesNotMatch(failed.result.message, /https?:\/\/|ABCD-EFGH|supersecret|abcdefghijklmnop/i);
  assert.equal(fs.existsSync(path.join(googleDir, 'cindy-isolation-unverified')), true);

  const legacyFailed = await worker.call(4, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-cli', accountDir: legacyDir });
  assert.equal(legacyFailed.result.ok, false);
  assert.equal(legacyFailed.result.error, 'failed');
  assert.doesNotMatch(legacyFailed.result.message, /https?:\/\/|ABCD-EFGH|supersecret|abcdefghijklmnop/i);

  assert.ok(worker.notifications.length >= 4);
  for (const note of worker.notifications) {
    assert.deepEqual(note, { jsonrpc: '2.0', method: 'progress', params: { stage: 'waiting-for-browser' } });
  }
  const serialized = JSON.stringify({ result: failed.result, notifications: worker.notifications });
  assert.doesNotMatch(serialized, /https?:\/\/|ABCD-EFGH|supersecret|abcdefghijklmnop/i);
  const rawLog = fs.readFileSync(fixture.log, 'utf8');
  assert.doesNotMatch(rawLog, /https?:\/\/|ABCD-EFGH|supersecret|abcdefghijklmnop/i);
});

test('Google and GitHub browser login honour cancellation and timeout cleanup', async (t) => {
  const cancelFixture = makeFixture(t);
  const cancelDir = cancelFixture.account('acct-cancel');
  const started = path.join(cancelFixture.root, 'cancel-started');
  const cancelWorker = cancelFixture.launch({
    MOCK_LOGIN: 'hang',
    MOCK_STARTED: started,
    KIRO_ACP_LOGIN_PROGRESS_INTERVAL_MS: '30',
    KIRO_ACP_LOGIN_TIMEOUT_MS: '5000',
  });
  const cancelPromise = cancelWorker.call(1, 'accountLogin', {
    harnessId: 'kiro',
    methodId: 'kiro-google',
    accountDir: cancelDir,
  });
  await waitFor(() => fs.existsSync(started), 'mock Google login did not start');
  assert.deepEqual(
    (await cancelWorker.call(2, 'accountLoginCancel', { harnessId: 'kiro', accountDir: cancelDir })).result,
    { ok: true },
  );
  assert.deepEqual((await cancelPromise).result, { ok: false, error: 'cancelled' });
  assert.equal(fs.existsSync(path.join(cancelDir, 'cindy-isolation-unverified')), true);
  const countAfterCancel = cancelWorker.notifications.length;
  await tick(150);
  assert.equal(cancelWorker.notifications.length, countAfterCancel, 'progress stops after cancellation');

  const timeoutFixture = makeFixture(t);
  const timeoutDir = timeoutFixture.account('acct-timeout');
  const timeoutStarted = path.join(timeoutFixture.root, 'timeout-started');
  const timeoutWorker = timeoutFixture.launch({
    MOCK_LOGIN: 'hang',
    MOCK_STARTED: timeoutStarted,
    KIRO_ACP_LOGIN_PROGRESS_INTERVAL_MS: '100',
    KIRO_ACP_LOGIN_TIMEOUT_MS: '1500',
  });
  const timedOut = await timeoutWorker.call(1, 'accountLogin', {
    harnessId: 'kiro',
    methodId: 'kiro-github',
    accountDir: timeoutDir,
  });
  assert.deepEqual(timedOut.result, { ok: false, error: 'timeout', message: 'Sign-in timed out.' });
  assert.equal(fs.existsSync(timeoutStarted), true);
  assert.equal(fs.existsSync(path.join(timeoutDir, 'cindy-isolation-unverified')), true);
  const countAfterTimeout = timeoutWorker.notifications.length;
  await tick(150);
  assert.equal(timeoutWorker.notifications.length, countAfterTimeout, 'progress stops after timeout');
});
