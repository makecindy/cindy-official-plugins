import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const workerPath = path.resolve(import.meta.dirname, '..', '..', 'kiro-acp', 'worker.js');

function startWorker(env, timeoutMs = 10_000) {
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
    const timer = setTimeout(() => reject(new Error(`worker timed out on ${method}`)), timeoutMs);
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

  const worker = startWorker({
    HOME: home,
    PATH: `${binDir}:/usr/bin:/bin`,
    HTTPS_PROXY: 'http://user:secret@proxy.example:8443/path?token=abc',
  });
  t.after(() => worker.close());

  const det = await worker.call(1, 'detect', { locale: 'zh-CN' });
  assert.equal(det.result.available, true);
  assert.equal(det.result.version, '3.8.2');
  assert.equal(det.result.path, kiroBin);
  assert.equal(det.result.auth.identity, 'dev@example.test');
  assert.equal(det.result.engineMode, 'auto');

  const invalidMode = await worker.call(9, 'setEngineMode', { mode: 'v1' });
  assert.deepEqual(invalidMode.result, { ok: false, error: 'invalid-mode' });
  const setMode = await worker.call(10, 'setEngineMode', { mode: 'v2' });
  assert.deepEqual(setMode.result, { ok: true, mode: 'v2' });
  const detMode = await worker.call(11, 'detect', { locale: 'en' });
  assert.equal(detMode.result.engineMode, 'v2');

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

  const diag = await worker.call(8, 'diagnostics', { locale: 'en' });
  assert.equal(diag.result.ok, true);
  assert.equal(typeof diag.result.generatedAt, 'number');
  const cliCheck = diag.result.checks.find((check) => check.id === 'cli');
  const authCheck = diag.result.checks.find((check) => check.id === 'auth');
  assert.equal(cliCheck.ok, true);
  assert.match(cliCheck.summary, /kiro-cli 3\.8\.2 \(auto\)/);
  assert.equal(authCheck.ok, true);
  assert.equal(authCheck.summary, 'state=signed-in');
  assert.match(diag.result.summaryText, /\[Kiro Harness Diagnostics/);
  const manifest = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', '..', 'kiro-acp', 'ghost.json'), 'utf8'));
  const serializedDiag = JSON.stringify(diag.result);
  assert.match(serializedDiag, new RegExp('plugin=' + manifest.version.replace(/\./g, '\\.')), 'diagnostics reports the plugin manifest version');
  assert.doesNotMatch(serializedDiag, /plugin=unknown/);
  assert.doesNotMatch(serializedDiag, /dev@example\.test/, 'diagnostics must not leak account email');
  assert.doesNotMatch(serializedDiag, new RegExp(kiroBin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'diagnostics must not leak paths');
  assert.doesNotMatch(serializedDiag, /user:secret|token=abc|\/path/, 'diagnostics must strip proxy credentials and paths');
  assert.match(serializedDiag, /HTTPS_PROXY=http:\/\/proxy\.example:8443/);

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

async function waitForFile(file) {
  const deadline = Date.now() + 5000;
  while (!fs.existsSync(file)) {
    if (Date.now() >= deadline) throw new Error('mock usage probe did not start');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test('worker discards a delayed quota result after switching accounts', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-worker-race-'));
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(bin);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(dir, 'account'), 'A');
  fs.writeFileSync(path.join(bin, 'kiro-cli'), [
    '#!/bin/sh',
    'if [ "$1" = "--version" ]; then echo "kiro-cli 3.8.2"; exit 0; fi',
    'account=$(cat "$MOCK_DIR/account")',
    'if [ "$1" = "whoami" ]; then',
    '  if [ "$account" = "OUT" ]; then echo "Not logged in"; exit 1; fi',
    '  printf \'{"email":"%s@example.test"}\\n\' "$account"; exit 0',
    'fi',
    'if [ "$1" = "chat" ]; then',
    '  if [ "$account" = "A" ]; then',
    '    touch "$MOCK_DIR/started-A"',
    '    while [ ! -f "$MOCK_DIR/release-A" ]; do sleep 0.02; done',
    '    printf "Estimated Usage | resets on 2027-01-01 | KIRO PRO\\nCredits (100 of 1000 covered in plan), 10.0%%\\n"',
    '  else',
    '    printf "Estimated Usage | resets on 2027-02-01 | KIRO FREE\\nCredits (10 of 100 covered in plan), 10.0%%\\n"',
    '  fi',
    '  exit 0',
    'fi',
    '',
  ].join('\n'), { mode: 0o755 });
  const worker = startWorker({ HOME: home, PATH: `${bin}:/usr/bin:/bin`, MOCK_DIR: dir });
  t.after(async () => {
    await worker.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const a = worker.call(1, 'usageDetail', { force: true });
  await waitForFile(path.join(dir, 'started-A'));
  fs.writeFileSync(path.join(dir, 'account'), 'B');
  // B must be able to complete while A is still blocked.
  const b = await worker.call(2, 'usageDetail', { force: true });
  assert.equal(b.result.detail.plan, 'KIRO FREE');
  fs.writeFileSync(path.join(dir, 'release-A'), '');
  const old = await a;
  assert.equal(old.result.ok, false);
  assert.equal(old.result.error, 'account-changed');
  assert.equal(old.result.usage, null);
  assert.equal(old.result.detail, null);
  const cached = await worker.call(3, 'usageDetail', {});
  assert.equal(cached.result.cached, true);
  assert.equal(cached.result.detail.plan, 'KIRO FREE');
  const status = await worker.call(4, 'accountStatus', {});
  assert.equal(status.result.plan, 'KIRO FREE');

  // Signing out while a fresh usage query is running must discard its result
  // even when no second usage request is issued.
  fs.rmSync(path.join(dir, 'started-A'));
  fs.rmSync(path.join(dir, 'release-A'));
  fs.writeFileSync(path.join(dir, 'account'), 'A');
  const signingOut = worker.call(5, 'usageDetail', { force: true });
  await waitForFile(path.join(dir, 'started-A'));
  fs.writeFileSync(path.join(dir, 'account'), 'OUT');
  fs.writeFileSync(path.join(dir, 'release-A'), '');
  const signedOutResult = await signingOut;
  assert.equal(signedOutResult.result.ok, false);
  assert.equal(signedOutResult.result.error, 'account-changed');
  assert.equal(signedOutResult.result.detail, null);
  assert.deepEqual((await worker.call(6, 'accountStatus', {})).result, { state: 'signed-out' });

  // Concurrent callers on the same verified account still receive its quota.
  fs.rmSync(path.join(dir, 'started-A'));
  fs.rmSync(path.join(dir, 'release-A'));
  fs.writeFileSync(path.join(dir, 'account'), 'A');
  const firstSame = worker.call(7, 'usageDetail', { force: true });
  await waitForFile(path.join(dir, 'started-A'));
  const secondSame = worker.call(8, 'usageDetail', { force: true });
  fs.writeFileSync(path.join(dir, 'release-A'), '');
  assert.equal((await firstSame).result.detail.plan, 'KIRO PRO');
  assert.equal((await secondSame).result.detail.plan, 'KIRO PRO');
});

test('worker never reuses quota for an unidentified login or a failed usage command', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-worker-unknown-'));
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(bin);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(dir, 'used'), '10');
  fs.writeFileSync(path.join(dir, 'whoami'), '{"provider":"BuilderId"}');
  fs.writeFileSync(path.join(bin, 'kiro-cli'), [
    '#!/bin/sh',
    'if [ "$1" = "--version" ]; then echo "kiro-cli 3.8.2"; exit 0; fi',
    'if [ "$1" = "whoami" ]; then cat "$MOCK_DIR/whoami"; exit 0; fi',
    'if [ "$1" = "chat" ]; then',
    '  used=$(cat "$MOCK_DIR/used")',
    '  printf "Estimated Usage | resets on 2027-01-01 | KIRO FREE\\nCredits (%s of 100 covered in plan), %s.0%%\\n" "$used" "$used"',
    '  if [ -f "$MOCK_DIR/fail" ]; then exit 1; fi',
    '  exit 0',
    'fi',
    '',
  ].join('\n'), { mode: 0o755 });
  const worker = startWorker({ HOME: home, PATH: `${bin}:/usr/bin:/bin`, MOCK_DIR: dir });
  t.after(async () => {
    await worker.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const first = await worker.call(1, 'usageDetail', {});
  assert.equal(first.result.ok, true);
  assert.equal(first.result.cached, false);
  assert.equal(first.result.usage.windows[0].remainingPercent, 90);
  fs.writeFileSync(path.join(dir, 'used'), '70');
  const second = await worker.call(2, 'usageDetail', {});
  assert.equal(second.result.cached, false);
  assert.equal(second.result.usage.windows[0].remainingPercent, 30);
  const status = await worker.call(3, 'accountStatus', {});
  assert.equal(status.result.fingerprint, undefined);
  assert.equal(status.result.plan, undefined);

  fs.writeFileSync(path.join(dir, 'whoami'), '{"email":"dev@example.test"}');
  const verified = await worker.call(4, 'usageDetail', {});
  assert.equal(verified.result.ok, true);
  fs.writeFileSync(path.join(dir, 'used'), '90');
  fs.writeFileSync(path.join(dir, 'fail'), '');
  const failed = await worker.call(5, 'usageDetail', { force: true });
  assert.equal(failed.result.ok, false, 'parseable stdout cannot turn a nonzero exit into success');
  assert.equal(failed.result.error, 'exec-failed');
  assert.equal(failed.result.stale, true);
  assert.equal(failed.result.usage.windows[0].remainingPercent, 30);
  const cached = await worker.call(6, 'usageDetail', {});
  assert.equal(cached.result.usage.windows[0].remainingPercent, 30);
});

test('worker allows slow kiro-cli /usage probes to finish', () => {
  const workerSource = fs.readFileSync(workerPath, 'utf8');
  assert.match(workerSource, /USAGE_PROBE_TIMEOUT_MS = 45_000/);
});

function catalogFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-'));
  const dir = label => path.join(root, label);
  const file = (label, name) => path.join(dir(label), name);
  const put = (label, name, value) => fs.writeFileSync(file(label, name), value);
  for (const label of ['A', 'B', 'D']) {
    fs.mkdirSync(dir(label));
    put(label, 'identity', label);
  }
  fs.writeFileSync(dir('kiro-cli'), `#!${process.execPath}
    const fs = require('node:fs');
    const home = process.env.HOME;
    const read = key => fs.existsSync(home+'/'+key) && fs.readFileSync(home+'/'+key, 'utf8');
    const label = read('identity');
    const cmd = process.argv[2];
    const level = read('level');
    const log = s => fs.appendFileSync(home+'/events', s+'\\n');
    const send = result => console.log(JSON.stringify(result));
    log(cmd);
    const gate = read('hold');
    if (gate && (gate === cmd || gate === cmd+'-'+read('events').split('\\n').filter(c=>c===cmd).length)) {
      fs.writeFileSync(home+'/waiting','1');
      while (read('hold') === gate) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10);
    }
    if (cmd === '--version') console.log('kiro-cli 3.8.2');
    if (cmd === 'whoami') send(label === 'out' ? {loggedIn:false} : {user:label});
    if (cmd === 'chat') {
      if (read('replace')) send({models:[{model_id:'new'}]});
      else if (read('broken')) console.log('invalid');
      else send({models:[{model_id:'same',context_window_tokens:label==='A'?100000:200000},{model_id:label}]});
    }
    if (cmd === 'acp') {
      if (read('fail')) process.exit(1);
      require('node:readline').createInterface({input:process.stdin}).on('line', line=>{
        const {id,method,params}=JSON.parse(line);
        log(method);
        const effort = level || (label==='A'?'low':'high');
        const result = method==='initialize' ? {protocolVersion:1,agentCapabilities:{sessionCapabilities:{resume:{}}}} :
          {sessionId:'session-'+label,configOptions:[
            {id:'model',category:'model',type:'select',currentValue:'same',options:[{value:'same',name:'Same'},{value:label,name:label}]},
            {id:'mode',category:'mode',type:'select',currentValue:'default',options:[{value:'default'},{value:'plan'}]},
            {id:'thought_level',category:'thought_level',type:'select',currentValue:effort,options:[{value:effort,name:effort}]}
          ]};
        send({jsonrpc:'2.0',id,result});
      });
    }
  `, {mode:0o755});
  const worker = startWorker({HOME:dir('D'),PATH:root+':/usr/bin:/bin'}, 16000);
  let id = 0;
  const call = async (method, params) => (await worker.call(++id,method,params)).result;
  const list = (label, params) => call('listModels',{accountDir:label && dir(label),...params});
  const status = label => call('accountStatus',{accountDir:dir(label)});
  const count = (label, event) => fs.existsSync(file(label,'events'))
    ? fs.readFileSync(file(label,'events'),'utf8').split('\n').filter(line=>line===event).length : 0;
  t.after(async () => {
    await worker.close();
    fs.rmSync(root,{recursive:true,force:true});
  });
  return {dir,file,put,call,list,status,count};
}

test('catalog isolation shares only equivalent probes', async t => {
  const {list,status,count} = catalogFixture(t);
  await Promise.all(['A','B'].map(status));
  const [a,copy,b,d] = await Promise.all([list('A'),list('A'),list('B'),list()]);
  assert.deepEqual(a,copy);
  assert.deepEqual([a,b,d].map(r=>r.models[1].id),['A','B','D']);
  for (const label of ['A','B','D']) assert.deepEqual(['chat','acp'].map(e=>count(label,e)),[1,1]);
  assert.deepEqual([a,b].map(r=>r.models[0].defaultEffort),['low','high']);
  assert.deepEqual(['A','B','D'].map(label=>count(label,'whoami')),[4,3,2]);
  assert.deepEqual([a,b].map(r=>r.models[0].description),['100K ctx','200K ctx']);
});

async function until(predicate) {
  const deadline = Date.now()+5000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('fixture condition timed out');
    await new Promise(resolve => setTimeout(resolve,10));
  }
}

test('catalogOnly retains only verified metadata, never spawns ACP or writes the task cache', async t => {
  const {dir,list,status,count,put} = catalogFixture(t);
  const cache = path.join(dir('A'),'cindy-kiro','model-catalog.json');
  fs.mkdirSync(path.dirname(cache));
  fs.writeFileSync(cache,'{}');
  await status('A');
  const catalog = () => list('A',{catalogOnly:true});
  const cold = await catalog();
  assert.equal(count('A','acp'),0);
  assert.equal(cold.models[0].efforts,undefined);
  assert.equal(cold.modes,undefined);
  const [full] = await Promise.all([list('A'),catalog()]);
  assert.equal(count('A','chat'),3);
  assert.equal(count('A','acp'),1);
  const hot = await catalog();
  assert.deepEqual(hot.models[0].efforts,['low']);
  assert.equal(hot.models[0].defaultEffort,'low');
  assert.deepEqual(hot.modes,['default','plan']);
  assert.equal(hot.defaultMode,'default');
  assert.equal(hot.sessionId,undefined);
  put('A','replace','1');
  assert.deepEqual((await catalog()).models.map(m=>[m.id,m.efforts]),[['new',undefined]]);
  put('A','replace','');
  put('A','broken','1');
  assert.equal((await catalog()).reason,'catalog-failed');
  put('A','broken','');
  assert.equal((await catalog()).supported,true);
  assert.equal(count('A','acp'),1);
  assert.equal(fs.readFileSync(cache,'utf8'),'{}');
  assert.equal(fs.existsSync(path.join(dir('D'),'.local/share/cindy-kiro/model-catalog.json')),false);
  await Promise.all(['s1','s2'].map(sessionId=>list('A',{sessionId})));
  assert.equal(count('A','acp'),3);
  assert.equal(count('A','session/resume'),0);
  await list('A',{sessionId:full.sessionId});
  assert.equal(count('A','session/resume'),1);
  put('A','fail','1');
  assert.equal((await list('A')).reason,'probe-failed');
  put('A','fail','');
  assert.equal((await list('A')).supported,true);
});

test('catalog rejects unbound, invalid, redirected and replaced stores without fallback', async t => {
  const {list,dir,status,count,put,file} = catalogFixture(t);
  for (const accountDir of [null,'',false,1,'relative',dir('missing'),dir('D')]) {
    assert.equal((await list('A',{accountDir})).reason,'invalid-account-dir');
  }
  assert.equal((await list('A')).reason,'account-unverified');
  fs.mkdirSync(dir('empty'));
  await status('empty');
  assert.equal((await list('empty')).reason,'account-unverified');
  await status('A');
  fs.symlinkSync(dir('B'),file('A','cindy-kiro'),'dir');
  assert.equal((await list('A')).reason,'invalid-account-dir');
  await status('B');
  fs.renameSync(dir('B'),dir('previous'));
  fs.mkdirSync(dir('B'));
  put('B','identity','B');
  assert.equal((await list('B')).reason,'account-unverified');
  await status('B');
  put('B','cindy-isolation-unverified','1');
  assert.equal((await list('B')).reason,'account-unverified');
  for (const label of ['A','B','D']) assert.equal(count(label,'chat')+count(label,'acp'),0);
  put('D','identity','');
  assert.equal((await list()).reason,'auth-unverified');
  put('D','identity','out');
  assert.equal((await list()).reason,'not-signed-in');
});

for (const gate of ['whoami-2','chat','acp','whoami-3']) {
  test('catalog rejects stale '+gate+' after an observed round trip', async t => {
    const {list,status,put,file,call,dir} = catalogFixture(t);
    await status('A');
    put('A','hold',gate);
    const old = list('A');
    await until(()=>fs.existsSync(file('A','waiting')));
    if (gate==='chat') {
      const other = dir('other');
      fs.mkdirSync(other);
      const binary = path.join(other,'kiro-cli');
      fs.copyFileSync(dir('kiro-cli'),binary);
      assert.equal((await call('setKiroPath',{path:binary})).ok,true);
      assert.equal((await call('clearKiroPath',{})).ok,true);
      await status('A');
    } else {
      put('A','identity',gate==='acp'?'out':'B');
      await status('A');
      put('A','identity','A');
      await status('A');
    }
    put('A','hold','');
    assert.deepEqual(await old,{supported:false,reason:'account-changed'});
    const fresh = await list('A',{catalogOnly:true});
    assert.equal(fresh.supported,true);
    assert.equal(fresh.models[0].efforts,undefined);
  });
}

test('resident main publishes only the current default catalog through the real worker', async t => {
  const {call,put} = catalogFixture(t);
  const writes = [];
  let refresh;
  vm.runInNewContext(fs.readFileSync(path.join(path.dirname(workerPath),'main.js'),'utf8'), {
    setTimeout, clearTimeout, console,
    fetch: async (url,options) => {
      if (options?.method==='PUT') writes.push([url,JSON.parse(options.body)]);
      return {ok:Boolean(options),status:200};
    },
    cindy:{
      request:async()=>({ok:true,context:{locale:'en'}}),
      onHostMessage:fn=>{refresh=fn;},
      node:{request:async ({method,params})=>({ok:true,result:await call(method,params)})},
    },
  });
  const published = () => writes.filter(([url])=>url==='/harnesses').map(([,body])=>body.harnesses[0]);
  await until(()=>published().at(-1)?.models?.[1]?.id==='D');
  put('D','identity','E');
  refresh({type:'harnesses-refresh-requested'});
  await until(()=>published().at(-1)?.models?.[1]?.id==='E');
  assert.deepEqual(published().map(entry=>entry.models?.[1]?.id),[undefined,'D',undefined,'E']);
  assert.equal(writes.filter(([url])=>url==='/kv').at(-1)[1].models[1].id,'E');
  assert.equal(JSON.stringify(published()).includes('modelOwner'),false);
});

test('catalog login cancellation invalidates an outstanding probe', async t => {
  const {status,list,put,file,call,dir,count} = catalogFixture(t);
  await status('A');
  put('A','hold','acp');
  const old = list('A');
  await until(()=>fs.existsSync(file('A','waiting')));
  const params = {accountDir:dir('A'),harnessId:'kiro',methodId:'kiro-cli'};
  const login = call('accountLogin',params);
  await until(()=>count('A','acp')===2);
  await call('accountLoginCancel',params);
  assert.equal((await login).error,'cancelled');
  put('A','hold','');
  assert.equal((await old).reason,'account-changed');
  assert.equal((await list('A')).reason,'account-unverified');
});

test('catalog whoami timeout is not a logout and does not launch model commands', async t => {
  const {status,list,put,count} = catalogFixture(t);
  await status('A');
  put('A','hold','whoami');
  assert.deepEqual(await list('A'),{supported:false,reason:'auth-unverified'});
  assert.equal(count('A','chat')+count('A','acp'),0);
});

test('late session results cannot replace newer verified efforts for a returned ID', async t => {
  const {list,status,put,file} = catalogFixture(t);
  await status('A');
  put('A','hold','acp-1');
  const old = list('A',{sessionId:'first'});
  await until(()=>fs.existsSync(file('A','waiting')));
  put('A','level','high');
  const latest = await list('A',{sessionId:'second'});
  put('A','hold','');
  assert.equal((await old).models[0].defaultEffort,'low');
  assert.equal(latest.models[0].defaultEffort,'high');
  const catalog = await list('A',{catalogOnly:true,sessionId:latest.sessionId});
  assert.equal(catalog.models[0].defaultEffort,'high');
});

test('an account observation through a parent alias retires the old binding', async t => {
  const {list,status,dir,call} = catalogFixture(t);
  await status('A');
  fs.symlinkSync(path.dirname(dir('A')),dir('alias'),'dir');
  const accountDir = path.join(dir('alias'),'A');
  assert.equal((await list('A',{accountDir})).reason,'account-unverified');
  await call('accountStatus',{accountDir});
  assert.equal((await list('A')).reason,'account-unverified');
  assert.equal((await list('A',{accountDir,catalogOnly:true})).supported,true);
});

test('worker discards delayed detect results after account and path switches', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-detect-'));
  const bin = path.join(dir, 'kiro-cli');
  const other = path.join(dir, 'other', 'kiro-cli');
  fs.mkdirSync(path.dirname(other));
  fs.writeFileSync(bin, [
    '#!/bin/sh',
    'if [ "$1" = "--version" ]; then echo 1.2.3; exit 0; fi',
    'account=$(cat "$HOME/account")',
    'echo "$account" >> "$HOME/calls"',
    'if [ "$account" != B ]; then',
    '  touch "$HOME/start-$account"',
    '  while [ ! -f "$HOME/end-$account" ]; do sleep 0.02; done',
    'fi',
    'echo "$account@example.test"',
  ].join('\n'), { mode: 0o755 });
  fs.writeFileSync(other, '#!/bin/sh\necho 2.3.4\n', { mode: 0o755 });
  const worker = startWorker({ HOME: dir, PATH: dir + ':/usr/bin:/bin' });
  const write = (name, value = '') => fs.writeFileSync(path.join(dir, name), value);
  t.after(async () => {
    write('end-A');
    write('end-C');
    write('end-D');
    await worker.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  write('account', 'A');
  const first = worker.call(1, 'detect', {});
  await waitForFile(path.join(dir, 'start-A'));
  write('account', 'B');
  const fresh = await worker.call(2, 'detect', { force: true });
  assert.equal(fresh.result.auth.identity, 'B@example.test');
  write('end-A');
  assert.equal((await first).result.auth.identity, 'B@example.test');

  write('account', 'C');
  const pending = worker.call(3, 'detect', {});
  await waitForFile(path.join(dir, 'start-C'));
  assert.ok((await worker.call(4, 'setKiroPath', { path: other })).result.ok);
  write('end-C');
  assert.equal((await pending).result.path, other);
  assert.ok((await worker.call(5, 'clearKiroPath', {})).result.ok);
  assert.equal((await worker.call(6, 'detect', {})).result.path, bin);

  write('account', 'D');
  const statuses = [7, 8].map(id => worker.call(id, 'accountStatus', {}));
  await waitForFile(path.join(dir, 'start-D'));
  write('end-D');
  for (const response of await Promise.all(statuses)) {
    assert.equal(response.result.identity.email, 'D@example.test');
  }
  assert.equal(fs.readFileSync(path.join(dir, 'calls'), 'utf8').split('\n').filter(x => x === 'D').length, 1);
});
