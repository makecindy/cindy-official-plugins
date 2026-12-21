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

async function openHelpPage(respond) {
  const apps = [];
  globalThis.document = fakeDocument();
  globalThis.__dingtalkHelpApp = {
    App: class {
      constructor() { apps.push(this); this.calls = []; }
      async connect() {}
      getHostContext() { return { locale: 'en' }; }
      async callServerTool({ name, arguments: args }) { this.calls.push({ name, args }); return { _meta: { form: respond(name, args) } }; }
      async close() {}
    },
  };
  const source = read('ui/help.html').match(/<script type="module">([\s\S]+?)<\/script>/)[1];
  const script = source.replace("import { App } from '@modelcontextprotocol/ext-apps';", 'const { App } = globalThis.__dingtalkHelpApp;');
  assert.notEqual(script, source);
  await import('data:text/javascript;base64,' + Buffer.from(script + '\n//' + Math.random()).toString('base64'));
  return { app: apps[0], el: (id) => globalThis.document.getElementById(id) };
}

test('searching for a recipient keeps the note the user is still typing', async (t) => {
  t.after(() => { delete globalThis.document; delete globalThis.__dingtalkHelpApp; });
  const draft = (fields = {}) => ({
    requestId: 'req-1', state: 'draft', title: 'Export fails', summary: 'Summary', note: 'Saved note', invitationReady: true,
    preview: null, reviewToken: null, shareNotice: '', recipientQuery: '', search: null, recipient: null, ...fields,
  });
  const page = await openHelpPage((name, args) => name === 'help_search_people'
    ? draft({ search: { kind: args.kind || 'person', items: [{ token: 'tok-ann', name: 'Ann' }] } })
    : draft({ note: args.note }));
  page.app.ontoolresult({ _meta: { form: draft() } });
  assert.equal(page.el('note').value, 'Saved note');

  page.el('note').value = 'Please check the finance folder';
  await page.el('note').dispatch('input');
  page.el('query').value = 'Ann';
  await page.el('search').click();
  assert.equal(page.app.calls.at(-1).name, 'help_search_people');
  assert.equal(page.el('note').value, 'Please check the finance folder');

  await page.el('preview').click();
  assert.equal(page.app.calls.at(-1).args.note, 'Please check the finance folder');
  page.app.ontoolresult({ _meta: { form: draft({ requestId: 'req-2', note: 'Another request' }) } });
  assert.equal(page.el('note').value, 'Another request');
});
