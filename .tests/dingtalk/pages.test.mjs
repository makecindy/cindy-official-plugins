import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { read } from './harness.mjs';
import { fakeDocument, quietTimers, until } from './page.mjs';

function openSettings({ accounts }) {
  const log = [];
  const document = fakeDocument();
  const listeners = new Set();
  const answers = {
    'org-discover': { orgs: [], official: null, reachable: true },
    'access-status': { reason: '' },
    'account-changed': { ok: true },
  };
  const json = (data) => ({ ok: true, json: async () => data });
  const context = vm.createContext({
    ...quietTimers,
    document,
    fetch: async (url, init = {}) => {
      log.push({ fetch: (init.method || 'GET') + ' ' + url, body: init.body });
      if (url === '/app-context') return json({ context: { locale: 'en' } });
      if (url === '/kv') return json({ authMode: 'personal', clientId: 'dingpersonalapp' });
      if (url === '/oauth') return json([{ key: 'dingtalk_account', clientConfigured: true, accounts }]);
      return json({ ok: true });
    },
    BroadcastChannel: class {
      addEventListener(_type, listener) { listeners.add(listener); }
      removeEventListener(_type, listener) { listeners.delete(listener); }
      postMessage(message) {
        if (log.some((entry) => entry.ask === message.type && entry.reqId === message.reqId)) return;
        log.push({ ask: message.type, reqId: message.reqId });
        queueMicrotask(() => {
          log.push({ answered: message.type });
          for (const listener of [...listeners]) listener({ data: { type: message.type + '-result', reqId: message.reqId, result: answers[message.type] ?? null } });
        });
      }
    },
  });
  vm.runInContext(read('locales/ui.js'), context, { filename: 'dingtalk/locales/ui.js' });
  vm.runInContext(read('settings.js'), context, { filename: 'dingtalk/settings.js' });
  const button = (key) => document.getElementById('accounts').findAll((node) => node.tagName === 'BUTTON' && node.textContent === context.dtText('en', key))[0];
  return { log, document, button };
}

test('making another account the default stops follow-ups before the default changes', async () => {
  const page = openSettings({
    accounts: [
      { id: 'acc-a', label: 'Account A', status: 'connected', isDefault: true },
      { id: 'acc-b', label: 'Account B', status: 'connected', isDefault: false },
    ],
  });
  await until(() => page.button('makeDefault'), 'the account list');
  await page.button('makeDefault').click();
  await until(() => page.log.some((entry) => entry.fetch === 'POST /oauth/dingtalk_account/default'), 'the default switch');
  const stopped = page.log.findIndex((entry) => entry.answered === 'account-changed');
  const switched = page.log.findIndex((entry) => entry.fetch === 'POST /oauth/dingtalk_account/default');
  assert.ok(stopped >= 0, 'follow-ups were not stopped');
  assert.ok(stopped < switched, 'follow-ups must stop while the previous default account still applies');
  assert.deepEqual(JSON.parse(page.log[switched].body), { accountId: 'acc-b' });
  await until(() => page.log.filter((entry) => entry.fetch === 'GET /oauth').length >= 2, 'the account list to reload');
});
