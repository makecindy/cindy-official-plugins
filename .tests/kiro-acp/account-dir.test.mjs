import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fixturePath, homeEnv, testEnv, writeMockKiro } from './platform-fixture.mjs';

const require = createRequire(import.meta.url);
const accountDir = require('../../kiro-acp/kiro-account-dir.js');
const entryPath = path.resolve(import.meta.dirname, '..', '..', 'kiro-acp', 'kiro-acp.js');
const workerPath = path.resolve(import.meta.dirname, '..', '..', 'kiro-acp', 'worker.js');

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
  return { child, call, close, notifications };
}

function runEntry(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [entryPath, ...args], {
      env: testEnv(env),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.stdin.end();
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
}

test('parseAccountDirArg handles absent, valid, missing, and duplicate flags', () => {
  assert.deepEqual(accountDir.parseAccountDirArg(['node', 'entry.js']), { present: false });
  assert.deepEqual(
    accountDir.parseAccountDirArg(['node', 'entry.js', '--cindy-account-dir', '/tmp/acct']),
    { present: true, accountDir: '/tmp/acct' },
  );
  assert.equal(accountDir.parseAccountDirArg(['node', 'entry.js', '--cindy-account-dir']).error !== undefined, true);
  assert.equal(
    accountDir.parseAccountDirArg(['node', 'entry.js', '--cindy-account-dir', '/a', '--cindy-account-dir', '/b']).error !== undefined,
    true,
  );
});

test('accountDirProblem validates absolute readable/writable directories', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-acct-valid-'));
  const file = path.join(dir, 'not-a-dir');
  fs.writeFileSync(file, 'x');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.equal(accountDir.accountDirProblem(''), 'account directory path is empty');
  assert.equal(accountDir.accountDirProblem('relative/path'), 'account directory must be an absolute path');
  assert.equal(accountDir.accountDirProblem('/tmp/bad\npath'), 'account directory path is invalid');
  assert.match(accountDir.accountDirProblem(path.join(dir, 'missing')), /not accessible/);
  assert.equal(accountDir.accountDirProblem(file), 'account directory path is not a directory');
  assert.equal(accountDir.accountDirProblem(dir), null);
});

test('buildAccountEnv redirects Kiro/XDG/Windows dirs and strips host credential overrides', () => {
  const posixEnv = accountDir.buildAccountEnv(
    '/accounts/a',
    { PATH: '/usr/bin', KIRO_API_KEY: 'secret-host-key', KIRO_TEST_DB_PATH: '/host/db.sqlite3' },
    { platform: 'darwin' },
  );
  assert.equal(posixEnv.HOME, '/accounts/a');
  assert.equal(posixEnv.KIRO_HOME, '/accounts/a/.kiro');
  assert.equal(posixEnv.KIRO_DATA_DIR, '/accounts/a/kiro-data');
  assert.equal(posixEnv.KIRO_DAEMON_DIR, '/accounts/a/daemon');
  assert.equal(posixEnv.XDG_DATA_HOME, '/accounts/a/xdg-data');
  assert.equal(posixEnv.XDG_CONFIG_HOME, '/accounts/a/xdg-config');
  assert.equal(posixEnv.XDG_STATE_HOME, '/accounts/a/xdg-state');
  assert.equal(posixEnv.XDG_CACHE_HOME, '/accounts/a/xdg-cache');
  assert.equal(posixEnv.KIRO_API_KEY, undefined);
  assert.equal(posixEnv.KIRO_TEST_DB_PATH, undefined);
  assert.equal(posixEnv.PATH, '/usr/bin');

  const winEnv = accountDir.buildAccountEnv(
    'C:\\Cindy\\acct',
    { PATH: 'C:\\Windows', HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\me', kiro_api_key: 'secret' },
    { platform: 'win32' },
  );
  assert.equal(winEnv.USERPROFILE, 'C:\\Cindy\\acct');
  assert.equal(winEnv.APPDATA, 'C:\\Cindy\\acct\\AppData\\Roaming');
  assert.equal(winEnv.LOCALAPPDATA, 'C:\\Cindy\\acct\\AppData\\Local');
  assert.equal(winEnv.HOMEDRIVE, undefined);
  assert.equal(winEnv.HOMEPATH, undefined);
  assert.equal(winEnv.kiro_api_key, undefined);
  assert.equal(winEnv.KIRO_API_KEY, undefined);
});

test('kiro-acp.js fails closed with exit 77 for invalid or unverified accountDir and isolates valid accountDir', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-entry-acct-'));
  const bin = path.join(dir, 'bin');
  const hostHome = path.join(dir, 'host-home');
  const acct = path.join(dir, 'acct-a');
  const unverified = path.join(dir, 'acct-unverified');
  const invoked = path.join(dir, 'invoked');
  const envLog = path.join(dir, 'env.json');
  for (const d of [bin, hostHome, acct, unverified]) fs.mkdirSync(d, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  writeMockKiro(bin, `
    const fs = require('node:fs');
    fs.writeFileSync(${JSON.stringify(invoked)}, '1');
    fs.writeFileSync(${JSON.stringify(envLog)}, JSON.stringify({
      HOME: process.env.HOME,
      KIRO_HOME: process.env.KIRO_HOME,
      KIRO_DATA_DIR: process.env.KIRO_DATA_DIR,
      KIRO_DAEMON_DIR: process.env.KIRO_DAEMON_DIR,
      KIRO_API_KEY: process.env.KIRO_API_KEY || null,
    }));
  `);

  const env = { ...homeEnv(hostHome), PATH: fixturePath(bin), KIRO_API_KEY: 'host-secret' };

  const missing = await runEntry(['--cindy-account-dir', path.join(dir, 'does-not-exist')], env);
  assert.equal(missing.code, 77);
  assert.match(missing.stderr, /Refusing to fall back/);
  assert.equal(fs.existsSync(invoked), false);

  const dup = await runEntry(['--cindy-account-dir', acct, '--cindy-account-dir', unverified], env);
  assert.equal(dup.code, 77);
  assert.equal(fs.existsSync(invoked), false);

  accountDir.markIsolationUnverified(unverified);
  const unv = await runEntry(['--cindy-account-dir', unverified], env);
  assert.equal(unv.code, 77);
  assert.match(unv.stderr, /not been verified/i);
  assert.equal(fs.existsSync(invoked), false);

  const ok = await runEntry(['--cindy-account-dir', acct], env);
  assert.equal(ok.code, 0);
  const seen = JSON.parse(fs.readFileSync(envLog, 'utf8'));
  assert.equal(seen.HOME, acct);
  assert.equal(seen.KIRO_HOME, path.join(acct, '.kiro'));
  assert.equal(seen.KIRO_DATA_DIR, path.join(acct, 'kiro-data'));
  assert.equal(seen.KIRO_DAEMON_DIR, path.join(acct, 'daemon'));
  assert.equal(seen.KIRO_API_KEY, null);
});

test('worker isolates accounts A/B, verifies login writes into accountDir, and refuses fallback', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-worker-multi-'));
  const bin = path.join(dir, 'bin');
  const hostHome = path.join(dir, 'host-home');
  const acctA = path.join(dir, 'acct-a');
  const acctB = path.join(dir, 'acct-b');
  const acctLeak = path.join(dir, 'acct-leak');
  for (const d of [bin, hostHome, acctA, acctB, acctLeak]) fs.mkdirSync(d, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  writeMockKiro(bin, `
    const fs = require('node:fs');
    const path = require('node:path');
    const home = process.env.HOME || process.env.USERPROFILE || '';
    const store = path.join(home, 'Library', 'Application Support', 'kiro-cli');
    const cmd = process.argv.slice(2)[0] || '';
    if (cmd === '--version') {
      console.log('kiro-cli 3.11.1');
      return;
    }
    if (cmd === 'login') {
      if (home === ${JSON.stringify(acctLeak)}) return;
      fs.mkdirSync(store, { recursive: true });
      if (home === ${JSON.stringify(acctA)}) fs.writeFileSync(path.join(store, 'auth.mock'), 'acctA@example.test');
      if (home === ${JSON.stringify(acctB)}) fs.writeFileSync(path.join(store, 'auth.mock'), 'acctB@example.test');
      return;
    }
    if (cmd === 'whoami') {
      const auth = path.join(store, 'auth.mock');
      if (fs.existsSync(auth)) {
        console.log(JSON.stringify({ email: fs.readFileSync(auth, 'utf8').trim() }));
        return;
      }
      if (home === ${JSON.stringify(hostHome)}) {
        console.log(JSON.stringify({ email: 'default@example.test' }));
        return;
      }
      console.error('Not logged in');
      process.exitCode = 1;
      return;
    }
    if (cmd === 'chat') {
      if (home === ${JSON.stringify(acctA)}) {
        console.log('Estimated Usage | resets on 2027-01-01 | KIRO PRO');
        console.log('Credits (100 of 1000 covered in plan), 10.0%');
      } else if (home === ${JSON.stringify(acctB)}) {
        console.log('Estimated Usage | resets on 2027-02-01 | KIRO FREE');
        console.log('Credits (25 of 100 covered in plan), 25.0%');
      } else {
        console.log('Estimated Usage | resets on 2027-03-01 | KIRO HOST');
        console.log('Credits (50 of 500 covered in plan), 10.0%');
      }
    }
  `);

  const worker = startWorker({ ...homeEnv(hostHome), PATH: fixturePath(bin) });
  t.after(() => worker.close());

  // Invalid accountDir never falls back to default.
  assert.equal((await worker.call(1, 'accountStatus', { accountDir: path.join(dir, 'missing') })).result, null);
  assert.equal((await worker.call(2, 'usage', { accountDir: path.join(dir, 'missing') })).result, null);
  assert.equal((await worker.call(3, 'usageDetail', { accountDir: path.join(dir, 'missing') })).result.error, 'invalid-account-dir');

  // Unsigned-in isolated dir reports signed-out even though hostHome is signed in.
  assert.deepEqual((await worker.call(4, 'accountStatus', { accountDir: acctA })).result, { state: 'signed-out' });

  // Login that exits 0 without writing into accountDir fails and keeps unverified marker.
  const leakLogin = await worker.call(5, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-cli', accountDir: acctLeak });
  assert.equal(leakLogin.result.ok, false);
  assert.match(leakLogin.result.message, /isolated account directory/i);
  assert.equal(accountDir.isIsolationUnverified(acctLeak), true);
  assert.deepEqual((await worker.call(6, 'accountStatus', { accountDir: acctLeak })).result, { state: 'signed-out' });

  // Valid isolated logins for A and B succeed and keep separate identities, plans, and caches.
  assert.deepEqual((await worker.call(7, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-cli', accountDir: acctA })).result, { ok: true });
  assert.deepEqual((await worker.call(8, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-cli', accountDir: acctB })).result, { ok: true });

  const usageA = await worker.call(9, 'usageDetail', { accountDir: acctA });
  const usageB = await worker.call(10, 'usageDetail', { accountDir: acctB });
  const usageHost = await worker.call(11, 'usageDetail', {});
  assert.equal(usageA.result.detail.plan, 'KIRO PRO');
  assert.equal(usageB.result.detail.plan, 'KIRO FREE');
  assert.equal(usageHost.result.detail.plan, 'KIRO HOST');

  const statusA = await worker.call(12, 'accountStatus', { accountDir: acctA });
  const statusB = await worker.call(13, 'accountStatus', { accountDir: acctB });
  assert.equal(statusA.result.identity.email, 'acctA@example.test');
  assert.equal(statusA.result.plan, 'KIRO PRO');
  assert.equal(statusB.result.identity.email, 'acctB@example.test');
  assert.equal(statusB.result.plan, 'KIRO FREE');
  assert.notEqual(statusA.result.fingerprint, statusB.result.fingerprint);
});

test('worker accountLoginCancel stops a hanging login cleanly', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-worker-cancel-'));
  const bin = path.join(dir, 'bin');
  const hostHome = path.join(dir, 'host-home');
  const acct = path.join(dir, 'acct');
  const started = path.join(dir, 'started');
  for (const d of [bin, hostHome, acct]) fs.mkdirSync(d, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  writeMockKiro(bin, `
    const fs = require('node:fs');
    const cmd = process.argv.slice(2)[0] || '';
    if (cmd === '--version') console.log('kiro-cli 3.11.1');
    else if (cmd === 'login') {
      fs.writeFileSync(${JSON.stringify(started)}, '1');
      setInterval(() => {}, 1000);
    }
  `);

  const worker = startWorker({
    ...homeEnv(hostHome),
    PATH: fixturePath(bin),
    KIRO_ACP_LOGIN_PROGRESS_INTERVAL_MS: '50',
  });
  t.after(() => worker.close());

  const loginPromise = worker.call(1, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-cli', accountDir: acct });
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(started)) {
    if (Date.now() >= deadline) throw new Error('mock login did not start');
    await new Promise((r) => setTimeout(r, 15));
  }
  while (worker.notifications.length < 2 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.ok(worker.notifications.length >= 2, 'login should emit periodic progress while waiting');
  for (const note of worker.notifications) {
    assert.deepEqual(note, { jsonrpc: '2.0', method: 'progress', params: { stage: 'waiting-for-browser' } });
  }
  const cancelRes = await worker.call(2, 'accountLoginCancel', { harnessId: 'kiro', accountDir: acct });
  assert.deepEqual(cancelRes.result, { ok: true });
  const loginRes = await loginPromise;
  assert.deepEqual(loginRes.result, { ok: false, error: 'cancelled' });
  assert.equal(accountDir.isIsolationUnverified(acct), true);
  const countAfterCancel = worker.notifications.length;
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(worker.notifications.length, countAfterCancel, 'progress timer stops after cancel');
});

test('worker accountLogin emits periodic progress and stops the timer after exit or failure', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-worker-progress-'));
  const bin = path.join(dir, 'bin');
  const hostHome = path.join(dir, 'host-home');
  const acctOk = path.join(dir, 'acct-ok');
  const acctFail = path.join(dir, 'acct-fail');
  for (const d of [bin, hostHome, acctOk, acctFail]) fs.mkdirSync(d, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  writeMockKiro(bin, `
    const fs = require('node:fs');
    const path = require('node:path');
    const home = process.env.HOME || process.env.USERPROFILE || '';
    const store = path.join(home, 'Library', 'Application Support', 'kiro-cli');
    const cmd = process.argv.slice(2)[0] || '';
    if (cmd === '--version') {
      console.log('kiro-cli 3.11.1');
      return;
    }
    if (cmd === 'login') {
      if (home === ${JSON.stringify(acctOk)}) {
        setTimeout(() => {
          fs.mkdirSync(store, { recursive: true });
          fs.writeFileSync(path.join(store, 'auth.mock'), 'ok@example.test');
          process.exit(0);
        }, 250);
      } else {
        setTimeout(() => {
          console.error('sign-in failed');
          process.exit(1);
        }, 250);
      }
      return;
    }
    if (cmd === 'whoami') {
      const auth = path.join(store, 'auth.mock');
      if (fs.existsSync(auth)) {
        console.log(JSON.stringify({ email: fs.readFileSync(auth, 'utf8').trim() }));
        return;
      }
      console.error('Not logged in');
      process.exitCode = 1;
    }
  `);

  const worker = startWorker({
    ...homeEnv(hostHome),
    PATH: fixturePath(bin),
    KIRO_ACP_LOGIN_PROGRESS_INTERVAL_MS: '50',
  });
  t.after(() => worker.close());

  const ok = await worker.call(1, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-cli', accountDir: acctOk });
  assert.deepEqual(ok.result, { ok: true });
  const progressNotes = () => worker.notifications.filter((note) => note.method === 'progress');
  assert.ok(progressNotes().length >= 2, 'login should emit periodic progress while waiting');
  for (const note of progressNotes()) {
    assert.deepEqual(note, { jsonrpc: '2.0', method: 'progress', params: { stage: 'waiting-for-browser' } });
  }
  assert.deepEqual(worker.notifications.at(-1), { jsonrpc: '2.0', method: 'account-ready', params: {} });
  const okProgress = worker.notifications.length;
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(worker.notifications.length, okProgress, 'progress timer stops after login exits');

  const failed = await worker.call(2, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-cli', accountDir: acctFail });
  assert.equal(failed.result.ok, false);
  assert.equal(failed.result.error, 'failed');
  const failedProgress = worker.notifications.length;
  assert.ok(failedProgress > okProgress, 'failing login should still emit progress while waiting');
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(worker.notifications.length, failedProgress, 'progress timer stops after login failure');
});

test('worker accountLoginCancel also cancels during the final whoami verification', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-worker-cancel-verify-'));
  const bin = path.join(dir, 'bin');
  const hostHome = path.join(dir, 'host-home');
  const acct = path.join(dir, 'acct');
  const verifying = path.join(dir, 'verifying');
  for (const d of [bin, hostHome, acct]) fs.mkdirSync(d, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  writeMockKiro(bin, `
    const fs = require('node:fs');
    const path = require('node:path');
    const home = process.env.HOME || process.env.USERPROFILE || '';
    const store = path.join(home, 'Library', 'Application Support', 'kiro-cli');
    const cmd = process.argv.slice(2)[0] || '';
    if (cmd === '--version') {
      console.log('kiro-cli 3.11.1');
      return;
    }
    if (cmd === 'login') {
      fs.mkdirSync(store, { recursive: true });
      fs.writeFileSync(path.join(store, 'auth.mock'), 'acct@example.test');
      return;
    }
    if (cmd === 'whoami') {
      fs.writeFileSync(${JSON.stringify(verifying)}, '1');
      setInterval(() => {}, 1000);
    }
  `);

  const worker = startWorker({ ...homeEnv(hostHome), PATH: fixturePath(bin) });
  t.after(() => worker.close());

  const loginPromise = worker.call(1, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-cli', accountDir: acct });
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(verifying)) {
    if (Date.now() >= deadline) throw new Error('mock whoami verification did not start');
    await new Promise((r) => setTimeout(r, 15));
  }
  const cancelRes = await worker.call(2, 'accountLoginCancel', { harnessId: 'kiro', accountDir: acct });
  assert.deepEqual(cancelRes.result, { ok: true });
  const loginRes = await loginPromise;
  assert.deepEqual(loginRes.result, { ok: false, error: 'cancelled' });
  assert.equal(accountDir.isIsolationUnverified(acct), true);
});

test('#746 re-login verifies the same account without logging out or unlocking unverified stores', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-relogin-'));
  const log = path.join(root, 'calls.log');
  function mockCli() {
    const path = require('node:path');
    const home = process.env.HOME || process.env.USERPROFILE || '';
    const name = path.basename(home);
    const record = method => require('node:fs').appendFileSync(process.env.CALL_LOG, name + ':' + method + '\n');
    const cmd = process.argv[2];
    record(cmd);
    if (cmd === '--version') return console.log('kiro-cli 3.14.0');
    if (cmd === 'whoami') {
      if (name === 'unknown') process.exit(1);
      if (name === 'out' && !require('node:fs').existsSync(path.join(home, 'fresh.mock'))) {
        return console.log('{"loggedIn":false}');
      }
      return console.log(JSON.stringify({ email: name + '@example.test' }));
    }
    if (cmd === 'login') {
      if (name === 'out') return require('node:fs').writeFileSync(path.join(home, 'fresh.mock'), 'new');
      console.error('error: Already logged in, please logout with kiro-cli logout first');
      process.exit(1);
    }
    if (cmd !== 'acp') process.exit(2);
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line);
      record(method);
      let result = {};
      if (method === 'initialize') result = { agentCapabilities: { sessionCapabilities: { close: {}, delete: {} } } };
      if (method === 'session/new') {
        if (name === 'pending') return;
        if (name === 'expired' || name === 'limited') {
          const message = name === 'expired' ? 'Authentication required' : 'ThrottlingException';
          return console.log(JSON.stringify({ id, error: { code: -32000, message } }));
        }
        if (name !== 'invalid') result = { sessionId: 'check' };
      }
      console.log(JSON.stringify({ id, result }));
    });
  }
  writeMockKiro(root, '(' + mockCli.toString() + ')();');
  const home = path.join(root, 'default');
  fs.mkdirSync(home);
  const worker = startWorker({ ...homeEnv(home), PATH: fixturePath(root), CALL_LOG: log });
  t.after(async () => {
    await worker.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  let id = 0;
  const login = dir => worker.call(++id, 'accountLogin', { harnessId: 'kiro', methodId: 'kiro-cli', accountDir: dir });
  const calls = () => fs.readFileSync(log, 'utf8');
  assert.deepEqual((await login()).result, { ok: true });
  for (const name of ['verified', 'expired', 'limited', 'invalid', 'unknown', 'out', 'pending', 'blocked']) {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'auth.mock'), 'existing');
    if (name === 'blocked') accountDir.markIsolationUnverified(dir);
    const attempt = login(dir);
    if (name === 'pending') {
      const deadline = Date.now() + 4000;
      while (!calls().includes('pending:session/new')) {
        if (Date.now() > deadline) throw new Error('session probe did not start');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      assert.equal((await login(dir)).result.error, 'busy');
      await worker.call(++id, 'accountLoginCancel', { harnessId: 'kiro', accountDir: dir });
    }
    const { result } = await attempt;
    assert.equal(result.ok, name === 'verified' || name === 'out', name);
    if (name === 'pending') assert.equal(result.error, 'cancelled');
    assert.equal(accountDir.isIsolationUnverified(dir), name === 'blocked', name);
    assert.equal(fs.readFileSync(path.join(dir, 'auth.mock'), 'utf8'), 'existing');
  }
  for (const name of ['default', 'verified']) {
    const commands = calls().split('\n').filter(line => line.startsWith(name + ':')).map(line => line.split(':')[1]);
    assert.deepEqual(commands.filter(cmd => cmd !== '--version'),
      ['whoami', 'acp', 'initialize', 'session/new', 'session/close', 'session/delete']);
  }
  assert.doesNotMatch(calls(), /:logout|:session\/prompt|blocked:acp/);
  assert.deepEqual(calls().match(/^\w+:login$/gm), ['out:login', 'blocked:login']);
});
