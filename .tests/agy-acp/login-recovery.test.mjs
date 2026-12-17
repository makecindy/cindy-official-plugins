import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import recovery from '../../cindy-antigravity-acp/login-recovery.js';

const entry = 'http://127.0.0.1:53124/onboarding?login=true&acpOnboarding=1';
const line = url => 'I1217 12:34:56.123456      84 manager.go:1220] Opening browser for Google sign-in: ' + url + '\n';
const flush = () => new Promise(resolve => setImmediate(resolve));

test('accept just the complete agy 1.5.32 onboarding record', () => {
  const { onboardingPort } = recovery;
  assert.equal(onboardingPort('other message\n' + line(entry)), 53124);
  for (const url of [
    'https://accounts.google.com/', entry.replace('127.0.0.1', 'localhost'),
    entry.replace('127.0.0.1', 'user@127.0.0.1'), entry.replace('127.0.0.1', '127.0.0.1.example.test'),
    entry.replace('53124', '1023'), entry.replace('53124', '65536'), entry.replace('onboarding', 'callback'),
    entry.replace('login=true', 'login=false'), entry + '&useWebSocket=false', entry + '#fragment',
    entry + '&redirect=https://example.test/', entry + '; echo unexpected',
  ]) assert.equal(onboardingPort(line(url)), null);
  assert.equal(onboardingPort(entry), null);
  assert.equal(onboardingPort(line(entry).trim()), null);
  assert.equal(onboardingPort(line(entry) + line(entry)), null);
});

test('one click rechecks the listener and only opens the reconstructed URL for a live login', {
  skip: !recovery.supported,
}, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  const offers = [];
  const agy = { init: { agentInfo: { version: '1.5.32' } }, child: { pid: 123, exitCode: null, signalCode: null } };
  const log = { read: parse => parse(line(entry)) };
  const notify = id => offers.push(id);
  let owner = 'p123\nf1\nn127.0.0.1:53124\n';
  const execute = async (file, args) => {
    calls.push({ file, args });
    return { stdout: owner };
  };
  for (const version of ['1.5.31', '1.5.33', '1.5.32-beta', undefined]) {
    assert.equal(recovery.watchLogin({ init: { agentInfo: { version } } }, log, notify, execute), null);
  }
  assert.equal(recovery.watchLogin(agy, null, notify, execute), null);
  const missing = recovery.watchLogin(agy, { read: () => undefined }, notify, execute);
  t.mock.timers.tick(10000);
  missing.stop();
  assert.equal(offers.length, 0);
  async function offer() {
    const count = offers.length;
    const action = recovery.watchLogin(agy, log, notify, execute);
    t.mock.timers.tick(3000);
    await flush();
    assert.equal(offers.length, count + 1);
    return action;
  }
  const first = await offer();
  const id = offers[0];
  assert.equal(await first.reopen('stale'), false);
  assert.deepEqual(await Promise.all([first.reopen(id), first.reopen(id)]), [true, false]);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0], calls[1]);
  assert.deepEqual(calls[1].args, ['-nP', '-a', '-p', '123', '-iTCP@127.0.0.1:53124', '-sTCP:LISTEN', '-Fn']);
  assert.deepEqual(calls[2].args, [entry + '&useWebSocket=false']);
  first.stop();
  calls.length = 0;
  for (const reason of ['expired', 'wrong pid', 'wrong port', 'exited', 'cancelled during check']) {
    const action = await offer();
    const current = offers.at(-1);
    assert.equal(await action.reopen(id), false);
    const original = owner;
    if (reason === 'expired') t.mock.timers.tick(90_001);
    if (reason === 'wrong pid') owner = owner.replace('p123', 'p321');
    if (reason === 'wrong port') owner = owner.replace('53124', '53125');
    if (reason === 'exited') agy.child.exitCode = 0;
    const result = action.reopen(current);
    if (reason === 'cancelled during check') action.stop();
    assert.equal(await result, false);
    action.stop();
    owner = original;
    agy.child.exitCode = null;
  }
  assert.ok(calls.every(c => c.file.endsWith('/lsof')));
});

test('only a positive Cindy confirmation requests recovery, without passing the URL', async () => {
  const calls = [];
  let receive;
  const cindy = {
    onHostMessage: listener => { receive = listener; },
    request: async () => ({ ok: true, context: { uiLocale: 'zh-CN' } }),
    node: { request: async req => { calls.push(req); return { ok: false }; } },
  };
  vm.runInNewContext(fs.readFileSync(new URL('../../cindy-antigravity-acp/main.js', import.meta.url), 'utf8'), {
    cindy, setTimeout, clearTimeout, fetch: async () => ({ ok: true, json: async () => ({}) }),
  });
  await flush();
  calls.length = 0;
  const show = () => receive({ type: 'event', name: 'node-notification', method: 'login-recovery', params: { id: 'current' } });
  show();
  for (const answer of [{ ok: false }, { ok: true, confirmed: false }]) {
    cindy.confirm = async () => answer;
    show();
    await flush();
  }
  assert.deepEqual(calls, []);
  cindy.confirm = async spec => ({ ok: true, confirmed: spec.confirmText === '重新打开' });
  show();
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'recoverLogin');
  assert.deepEqual({ ...calls[0].params }, { id: 'current' });
});
