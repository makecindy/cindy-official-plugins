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
  const log = { readText: () => line(entry) };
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
  const missing = recovery.watchLogin(agy, { readText: () => undefined }, notify, execute);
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

test('main.js shows localized upgrade guidance for valid legacy-login-hint notifications only', async () => {
  const confirms = [];
  const nodeCalls = [];
  let receive;
  let currentLocale = 'zh-CN';
  const cindy = {
    onHostMessage: listener => { receive = listener; },
    request: async () => ({ ok: true, context: { uiLocale: currentLocale } }),
    confirm: async spec => { confirms.push(spec); return { ok: true, confirmed: true }; },
    node: { request: async req => { nodeCalls.push(req); return { ok: true }; } },
  };
  vm.runInNewContext(fs.readFileSync(new URL('../../cindy-antigravity-acp/main.js', import.meta.url), 'utf8'), {
    cindy, setTimeout, clearTimeout, fetch: async () => ({ ok: true, json: async () => ({}) }),
  });
  await flush();
  nodeCalls.length = 0;

  for (const bad of ['', 'not-a-version', '1.5.32; rm -rf /', null]) {
    receive({ type: 'event', name: 'node-notification', method: 'legacy-login-hint', params: { version: bad, error: 'cancelled' } });
  }
  await flush();
  assert.equal(confirms.length, 0);

  receive({ type: 'event', name: 'node-notification', method: 'legacy-login-hint', params: { version: '1.5.32', error: 'cancelled' } });
  await flush();
  assert.equal(confirms.length, 1);
  assert.match(confirms[0].body, /1\.5\.32/);
  assert.match(confirms[0].body, /1\.6\.0/);
  assert.equal(nodeCalls.length, 0, 'guidance dialog does not trigger worker calls');

  receive({ type: 'host-context-changed', context: { uiLocale: 'en' } });
  receive({ type: 'event', name: 'node-notification', method: 'legacy-login-hint', params: { version: '1.5.31', error: 'timeout' } });
  await flush();
  assert.equal(confirms.length, 2);
  assert.match(confirms[1].body, /1\.5\.31/);
  assert.match(confirms[1].body, /1\.6\.0 or newer/);
});

test('settings page warns about legacy <1.6.0 Google sign-in and clears warning for 1.6.0+', async t => {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        id, textContent: '', hidden: false, disabled: false, value: '', checked: false,
        dataset: {}, attributes: {}, style: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        addEventListener() {},
      });
    }
    return elements.get(id);
  };
  let channelHandler;
  let lastReqId;
  class FakeChannel {
    constructor() { this.onmessage = null; }
    postMessage(msg) {
      if (msg.type === 'detect-request') {
        channelHandler = this.onmessage;
        lastReqId = msg.reqId;
      }
    }
    addEventListener() {}
  }
  const timers = new Set();
  const intervals = new Set();
  t.after(() => {
    timers.forEach(id => clearTimeout(id));
    intervals.forEach(id => clearInterval(id));
  });
  const context = vm.createContext({
    BroadcastChannel: FakeChannel,
    setTimeout: (...args) => { const id = setTimeout(...args); timers.add(id); return id; },
    clearTimeout: id => { timers.delete(id); clearTimeout(id); },
    setInterval: (...args) => { const id = setInterval(...args); intervals.add(id); return id; },
    clearInterval: id => { intervals.delete(id); clearInterval(id); },
    document: {
      documentElement: { lang: 'en' },
      getElementById: get,
      addEventListener() {},
      visibilityState: 'visible',
    },
    fetch: async url => {
      if (url === '/context') return { ok: true, json: async () => ({ context: { uiLocale: 'zh-CN' } }) };
      if (url === '/wake') return { ok: true, json: async () => ({ state: 'running' }) };
      return { ok: false, status: 404, json: async () => ({}) };
    },
    createCliMaintenance: () => () => {},
  });
  context.window = context;
  vm.runInContext(fs.readFileSync(new URL('../../cindy-antigravity-acp/settings.js', import.meta.url), 'utf8'), context, { filename: 'settings.js' });
  await flush();
  await flush();
  assert.equal(typeof channelHandler, 'function');
  assert.equal(typeof lastReqId, 'string');

  channelHandler({ data: { type: 'detect-result', reqId: lastReqId, snapshot: { ok: true, result: { available: true, version: '1.5.32', path: '/bin/agy' }, signInRequired: true } } });
  assert.equal(get('accounts-legacy-note').hidden, false);
  assert.match(get('accounts-legacy-note').textContent, /1\.5\.32/);
  assert.match(get('accounts-legacy-note').textContent, /1\.6\.0/);

  channelHandler({ data: { type: 'detect-result', reqId: lastReqId, snapshot: { ok: true, result: { available: true, version: '1.6.0', path: '/bin/agy' }, signInRequired: false } } });
  assert.equal(get('accounts-legacy-note').hidden, true);
  assert.equal(get('accounts-legacy-note').textContent, '');
});
