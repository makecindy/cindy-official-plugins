import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const workerPath = path.resolve(import.meta.dirname, '..', '..', 'kiro-acp', 'worker.js');

function startWorker(env) {
  const child = spawn(process.execPath, [workerPath], {
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let buf = '';
  const pending = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      const key = msg.id === null ? '__null__' : msg.id;
      const resolver = pending.get(key);
      if (resolver) {
        pending.delete(key);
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
  let closed = false;
  let closeCode = null;
  const closePromise = new Promise((resolve) => {
    child.once('close', (code) => {
      closed = true;
      closeCode = code;
      resolve(code);
    });
  });
  return {
    child,
    call,
    close: () => {
      if (closed) return Promise.resolve(closeCode);
      child.stdin.end();
      return closePromise;
    },
  };
}

test('worker.js handles detect, setKiroPath, clearKiroPath, and unknown methods over json-rpc-stdio', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-worker-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  const kiroBin = path.join(binDir, 'kiro-cli');
  fs.writeFileSync(
    kiroBin,
    [
      '#!/bin/sh',
      'if [ "$1" = "--version" ]; then echo "kiro-cli 3.8.2"; exit 0; fi',
      'if [ "$1" = "whoami" ]; then echo \'{"email":"dev@example.test"}\'; exit 0; fi',
      'if [ "$1" = "chat" ]; then',
      '  printf "Estimated Usage | resets on 2027-01-01 | KIRO PRO\\nCredits (100 of 1000 covered in plan), 10.0%%\\n"',
      '  exit 0',
      'fi',
      'exit 0',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );

  const worker = startWorker({ HOME: home, PATH: `${binDir}:/usr/bin:/bin` });
  t.after(() => worker.close());

  const det = await worker.call(1, 'detect', { locale: 'zh-CN' });
  assert.equal(det.result.available, true);
  assert.equal(det.result.version, '3.8.2');
  assert.equal(det.result.path, kiroBin);
  assert.equal(det.result.auth.identity, 'dev@example.test');

  const usageRes = await worker.call(2, 'usage', {});
  assert.ok(usageRes.result);
  assert.equal(usageRes.result.windows[0].label, 'KIRO PRO (900/1000 credits)');
  assert.equal(usageRes.result.windows[0].remainingPercent, 90);

  const usageDet = await worker.call(3, 'usageDetail', {});
  assert.equal(usageDet.result.ok, true);
  assert.equal(usageDet.result.cached, true);
  assert.equal(usageDet.result.detail.plan, 'KIRO PRO');

  const acct = await worker.call(4, 'accountStatus', {});
  assert.equal(acct.result.state, 'signed-in');
  assert.deepEqual(acct.result.identity, { email: 'dev@example.test' });
  assert.equal(acct.result.plan, 'KIRO PRO');
  assert.ok(acct.result.fingerprint);

  const set = await worker.call(5, 'setKiroPath', { path: kiroBin });
  assert.deepEqual(set.result, { ok: true, path: kiroBin, version: '3.8.2' });

  const clear = await worker.call(6, 'clearKiroPath', {});
  assert.deepEqual(clear.result, { ok: true });

  const unknown = await worker.call(7, 'does/not/exist', {});
  assert.equal(unknown.error.code, -32601);

  const exitCode = await worker.close();
  assert.equal(exitCode, 0);
});

test('worker.js isolates usage cache across accounts and reports signed-out status accurately', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-worker-acct-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  const whoamiFile = path.join(dir, 'whoami.txt');
  const usageFile = path.join(dir, 'usage.txt');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(home, { recursive: true });

  fs.writeFileSync(whoamiFile, '{"email":"acctA@example.test"}');
  fs.writeFileSync(usageFile, 'Estimated Usage | resets on 2027-01-01 | KIRO PRO\nCredits (100 of 1000 covered in plan), 10.0%\n');

  const kiroBin = path.join(binDir, 'kiro-cli');
  fs.writeFileSync(
    kiroBin,
    [
      '#!/bin/sh',
      'if [ "$1" = "--version" ]; then echo "kiro-cli 3.8.2"; exit 0; fi',
      'if [ "$1" = "whoami" ]; then',
      '  val=$(cat "' + whoamiFile + '")',
      '  if [ "$val" = "SIGNED_OUT" ]; then echo "Not logged in" >&2; exit 1; fi',
      '  echo "$val"; exit 0',
      'fi',
      'if [ "$1" = "chat" ]; then cat "' + usageFile + '"; exit 0; fi',
      'exit 0',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );

  const worker = startWorker({ HOME: home, PATH: `${binDir}:/usr/bin:/bin` });
  t.after(() => worker.close());

  const first = await worker.call(1, 'usageDetail', {});
  assert.equal(first.result.ok, true);
  assert.equal(first.result.detail.plan, 'KIRO PRO');

  // Switch to Account B with a different plan and credit count.
  fs.writeFileSync(whoamiFile, '{"email":"acctB@example.test"}');
  fs.writeFileSync(usageFile, 'Estimated Usage | resets on 2027-02-01 | KIRO FREE\nCredits (10 of 100 covered in plan), 10.0%\n');

  const acctB = await worker.call(2, 'accountStatus', {});
  assert.equal(acctB.result.state, 'signed-in');
  assert.deepEqual(acctB.result.identity, { email: 'acctB@example.test' });
  assert.equal(acctB.result.plan, undefined, 'must not leak Account A plan to Account B');

  const second = await worker.call(3, 'usageDetail', {});
  assert.equal(second.result.ok, true);
  assert.equal(second.result.cached, false, 'account change must bypass cache');
  assert.equal(second.result.detail.plan, 'KIRO FREE');

  // Sign out and confirm accountStatus reports signed-out while usage returns null.
  fs.writeFileSync(whoamiFile, 'SIGNED_OUT');
  const signedOutAcct = await worker.call(4, 'accountStatus', {});
  assert.deepEqual(signedOutAcct.result, { state: 'signed-out' });

  const signedOutUsage = await worker.call(5, 'usage', {});
  assert.equal(signedOutUsage.result, null);

  await worker.close();
});
