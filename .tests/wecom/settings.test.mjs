import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import { localJson, manifest, openRuntime, plugin, read, requestId, sharing } from './harness.mjs';

import { handle as runWorker } from '../../wecom/node/mcp-transport.cjs';

const moduleUrl = 'https://qyapi.weixin.qq.com/mcp/bot/doc';
const secretPath = '/secrets/wecom_mcp_token';

function element(tag = '', attrs = {}) {
  const listeners = new Map();
  const attributes = new Map();
  const node = {
    tag, getContext: () => ({ fillRect() { node.drawn = true; } }), value: '', textContent: '', hidden: false, disabled: false, children: [],
    className: '',
    dataset: attrs, addEventListener: (type, fn) => listeners.set(type, fn),
    setAttribute: (name, value) => attributes.set(name, String(value)),
    getAttribute: (name) => attributes.get(name) ?? null,
    replaceChildren: (...children) => {
      node.children = children;
      if (tag === 'select' && children.length) node.value = children[0].value;
    },
    append: (...children) => node.children.push(...children),
    click: () => listeners.get('click')?.(),
    emit: (type) => listeners.get(type)?.(),
    get childElementCount() { return node.children.length; },
  };
  return node;
}

async function openSettings({ locale = 'en', uiLocale, kv = {}, offline = false } = {}) {
  const state = { kv, offline, tokens: {}, tested: [] };
  const nodes = {};
  const texts = [];
  for (const [, tag, source] of read('settings.html').matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/g)) {
    const id = source.match(/\bid="([^"]+)"/)?.[1];
    const i18n = source.match(/\bdata-i18n="([^"]+)"/)?.[1];
    if (!id && !i18n) continue;
    const node = element(tag, { i18n });
    if (id) nodes[id] = node;
    if (i18n) texts.push(node);
  }
  const requests = [];
  const broadcasts = [];
  const documentElement = {};
  const sandbox = vm.createContext({
    crypto: webcrypto, TextEncoder, URL,
    setTimeout(fn, ms) {
      if (ms !== 3000) return setTimeout(fn, ms);
      state.poll = fn;
      return null;
    }, clearTimeout, setInterval, clearInterval,
    document: {
      documentElement, getElementById: (id) => nodes[id],
      querySelectorAll: () => texts, createElement: (tag) => element(tag),
    },
    // An accidental browser locale lookup fails even when its value happens to match the host.
    navigator: { get language() { throw new Error('Browser language is forbidden'); } },
    async fetch(path, options = {}) {
      const method = options.method ?? 'GET';
      const data = options.body && JSON.parse(options.body);
      requests.push({ path, method, data });
      if (path === '/app-context') return localJson({ context: { locale, uiLocale } });
      if (path === '/secrets') return localJson(Object.keys(state.tokens).map((key) => ({ key, saved: true })));
      if (path === '/wake') return localJson({}, state.offline ? 503 : 200);
      if (path === '/kv') {
        if (method === 'PUT' && state.failKv) return localJson({}, 500);
        if (method === 'PUT') state.kv = data;
        return localJson(state.kv);
      }
      if (/^\/secrets\/wecom_mcp_[1-4]$/.test(path)) {
        const key = path.slice('/secrets/'.length);
        if (method === 'PUT') state.tokens[key] = data.value;
        else if (method === 'DELETE') delete state.tokens[key];
        else throw new Error('Secret read attempted');
        return localJson({}, 204);
      }
      if (path === secretPath && method === 'PUT') {
        state.tokens.mcp = data.value;
        return localJson({}, 204);
      }
      if (path === secretPath && method === 'DELETE') {
        delete state.tokens.mcp;
        return localJson({}, 204);
      }
      throw new Error('Unexpected settings request: ' + path);
    },
    BroadcastChannel: class {
      #listeners = new Set();
      constructor(name) { assert.equal(name, 'wecom'); }
      addEventListener(_, handler) { this.#listeners.add(handler); }
      removeEventListener(_, handler) { this.#listeners.delete(handler); }
      postMessage(data) {
        broadcasts.push(structuredClone(data));
        const { type, reqId, ...fields } = data;
        if (type.startsWith('office-')) {
          const app = openRuntime({
            kv: state.kv, secrets: Object.keys(state.tokens).map((key) => ({ key, saved: true })),
            node: async (req) => ({ ok: true, result: await runWorker({ ...req, cindy: { secrets: state.tokens } }, state.send) }),
          });
          void app.settings(type, fields).then((result) => {
            for (const listener of [...this.#listeners]) listener({ data: { type: type + '-result', reqId, result } });
          });
          return;
        }
        if (type === 'mcp-test') state.tested.push(data.module);
        const result = { modules: (state.kv.mcp?.endpoints ?? []).map((endpoint) => ({
          module: endpoint.module, expiresAt: endpoint.expiresAt,
          status: data.module === state.denied && endpoint.module === data.module
            ? 'authorization_failed' : state.tested.includes(endpoint.module) ? 'connected' : 'configured',
        })) };
        queueMicrotask(() => {
          for (const listener of [...this.#listeners]) listener({ data: { type: type + '-result', reqId, result } });
        });
      }
    },
  });
  for (const path of ['locales/ui.js', 'modules/common.js', 'modules/mcp-wire.js', 'modules/mcp-config.js', 'settings.js']) {
    vm.runInContext(read(path), sandbox, { filename: path });
  }
  await new Promise((done) => setImmediate(done));
  return { state, nodes, requests, broadcasts, documentElement, sandbox };
}

function setupScan({ state }, probeHandler) {
  state.send = async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/generate')) return Response.json({ data: {
      scode: 'private-ticket', auth_url: 'https://work.weixin.qq.com/qr/fixture',
    } });
    if (path.endsWith('/query_result')) return Response.json({ data: {
      status: state.phase || 'success', bot_info: { botid: 'example-bot', secret: 'example-secret' },
    } });
    if (path === '/cgi-bin/aibot/cli/get_cli_config') return Response.json({ token: 'example-bearer' });
    if (path.startsWith('/cli/')) {
      if (probeHandler) return probeHandler(path);
      return Response.json({ errcode: 0, results_json: JSON.stringify({ result: JSON.stringify({}) }) });
    }
    throw new Error('Unexpected upstream path: ' + path);
  };
}

async function reuseBot(app, id = 'fixture-existing-bot', secret = 'fixture-existing-secret') {
  if (!app.nodes['setup-toggle-row'].hidden && app.nodes['setup-body'].hidden) {
    app.nodes['setup-toggle'].click();
  }
  app.nodes['tab-bot'].click();
  app.nodes['bot-id'].value = id;
  app.nodes['bot-secret'].value = secret;
  await app.nodes['bot-save'].click();
}

async function importLinks(app, text) {
  if (!app.nodes['setup-toggle-row'].hidden && app.nodes['setup-body'].hidden) {
    app.nodes['setup-toggle'].click();
  }
  app.nodes['tab-link'].click();
  app.nodes['mcp-config'].value = text;
  await app.nodes['mcp-save'].click();
}

test('existing bot tab comes first and QR creation requires selecting the dedicated QR tab', async () => {
  const { nodes, broadcasts } = await openSettings({ locale: 'zh-CN' });
  assert.equal(nodes['panel-bot'].hidden, false);
  assert.equal(nodes['panel-qr'].hidden, true);
  assert.equal(nodes['tab-qr'].hidden, false);
  assert.match(nodes['office-create-info'].textContent, /新建.*机器人/);
  assert.match(nodes['office-create-info'].textContent, /文档.*日程/);
  assert.match(nodes['office-label'].textContent, /二维码/);
  await nodes['office-connect'].click();
  assert.equal(broadcasts.some((item) => item.type === 'office-begin'), false);
  nodes['tab-link'].click();
  assert.equal(nodes['panel-link'].hidden, false);
  nodes['mcp-config'].value = moduleUrl + '?uaKey=fixture-existing-link';
  await nodes['mcp-save'].click();
  assert.equal(nodes['tab-qr'].hidden, true);
  assert.equal(nodes['setup-body'].hidden, true);
  await nodes['office-connect'].click();
  assert.equal(broadcasts.some((item) => item.type === 'office-begin'), false);
});

test('switching tabs clears unsaved sensitive inputs and stale feedback', async () => {
  const app = await openSettings({ locale: 'en' });
  const { nodes } = app;
  nodes['bot-id'].value = 'typed-id';
  nodes['bot-secret'].value = 'typed-secret';
  nodes['tab-link'].click();
  assert.equal(nodes['bot-id'].value, '');
  assert.equal(nodes['bot-secret'].value, '');
  nodes['mcp-config'].value = 'https://qyapi.weixin.qq.com/mcp/bot/doc?uaKey=typed';
  nodes['mcp-token'].value = 'typed-bearer';
  nodes['tab-qr'].click();
  assert.equal(nodes['mcp-config'].value, '');
  assert.equal(nodes['mcp-token'].value, '');
  setupScan(app);
  await reuseBot(app);
  assert.equal(nodes['setup-toggle-row'].hidden, false);
  assert.equal(nodes['setup-body'].hidden, true);
  await nodes['office-disconnect'].click();
  assert.match(nodes['office-feedback'].textContent, /Disconnected/);
  nodes['tab-qr'].click();
  assert.equal(nodes['office-feedback'].textContent, '');
});

test('reuse verifies via the host vault, probes all 8 capabilities, never starts QR and preserves module links', async () => {
  const app = await openSettings({ locale: 'zh-CN' });
  const { nodes, state, broadcasts, requests } = app;
  nodes['tab-link'].click();
  nodes['mcp-config'].value = moduleUrl + '?uaKey=fixture-existing-link';
  await nodes['mcp-save'].click();
  const oldConfig = structuredClone(state.kv.mcp);
  const paths = [];
  state.send = async (url, options) => {
    const pathname = new URL(url).pathname;
    paths.push(pathname);
    if (pathname === '/cgi-bin/aibot/cli/get_cli_config') {
      const body = JSON.parse(options.body);
      assert.equal(body.bind_source, 1);
      assert.equal(body.bot_id, 'fixture-existing-bot');
      assert.doesNotMatch(options.body, /fixture-existing-secret/);
      return Response.json({ token: 'test-access-token' });
    }
    if (pathname === '/cli/identity/whoami') {
      return Response.json({
        errcode: 0,
        results_json: JSON.stringify({
          result: JSON.stringify({
            extra_identity_context: '机器人身份：\n名字：Cindy Helper\nID：aibHIDDEN\n授权真人用户身份：\n名字：林晓\nID：wooHIDDEN',
          }),
        }),
      });
    }
    if (pathname === '/cli/doc/search') {
      return Response.json({
        errcode: 0,
        results_json: JSON.stringify({ error: { code: 851008 }, help_message: '需向管理员申请「搜索与获取文档内容」' }),
      });
    }
    if (pathname === '/cli/calendar/schedules/list') {
      return Response.json({ errcode: 0, results_json: JSON.stringify({ result: JSON.stringify({ errcode: 90727 }) }) });
    }
    return Response.json({ errcode: 0, results_json: JSON.stringify({ result: JSON.stringify({}) }) });
  };
  await reuseBot(app);
  assert.equal(nodes['bot-id'].value, '');
  assert.equal(nodes['bot-secret'].value, '');
  assert.match(nodes['office-badge-text'].textContent, /已连接/);
  assert.equal(nodes['office-identity'].hidden, false);
  assert.equal(nodes['office-identity'].textContent, '机器人：Cindy Helper · 授权人：林晓');
  assert.equal(nodes['tab-qr'].hidden, true);
  assert.equal(nodes['capability-zone'].hidden, false);
  assert.equal(nodes['capability-chips'].children.length, 8);
  // Click the message chip (index 1) to verify platform boundary copy
  nodes['capability-chips'].children[1].click();
  assert.equal(nodes['capability-detail'].hidden, false);
  assert.match(nodes['capability-detail-body'].textContent, /私聊或群聊历史/);
  // Click the doc chip (index 4: contact, message, todo, calendar, doc) to inspect admin approval detail inline
  nodes['capability-chips'].children[4].click();
  assert.equal(nodes['capability-detail'].hidden, false);
  assert.match(nodes['capability-detail-title'].textContent, /需向管理员申请/);
  assert.match(nodes['capability-detail-body'].textContent, /搜索与获取文档内容/);
  // Re-probe via button
  await nodes['office-probe'].click();
  assert.ok(paths.filter((p) => p === '/cgi-bin/aibot/cli/get_cli_config').length >= 3);
  const publicData = JSON.stringify([requests.filter((r) => !r.path.startsWith('/secrets/')), broadcasts, state.kv]);
  assert.doesNotMatch(publicData, /fixture-existing-|test-access-token|office-begin|office-poll/);
  assert.equal(Object.keys(state.tokens).length, 2);
  assert.notEqual(state.kv.personal.slot, oldConfig.endpoints[0].slot);
  assert.equal(state.kv.officeProbe?.capabilities?.length, 8);
  await nodes['office-disconnect'].click();
  assert.equal(state.kv.officeProbe, undefined);
  assert.equal(nodes['office-identity'].hidden, true);
  assert.equal(nodes['capability-zone'].hidden, true);
  assert.deepEqual(state.kv.mcp, oldConfig);
  assert.equal(Object.keys(state.tokens).length, 1);
});

test('invalid bot input, rejected credentials and storage failures cannot replace a working QR connection', async () => {
  const app = await openSettings({ locale: 'zh-CN' });
  setupScan(app);
  const { nodes, state } = app;
  nodes['tab-qr'].click();
  await nodes['office-connect'].click();
  await state.poll();
  const previous = structuredClone([state.tokens, state.kv]);
  assert.equal(nodes['tab-qr'].hidden, true);
  let count = 0;
  state.send = async () => {
    count++;
    return Response.json({ errcode: 853000, errmsg: 'fixture-existing-secret' });
  };
  await reuseBot(app, 'wrong id', 'bad');
  assert.equal(count, 0);
  await reuseBot(app);
  assert.equal(count, 1);
  assert.match(nodes['bot-feedback'].textContent, /Bot ID/);
  assert.doesNotMatch(nodes['bot-feedback'].textContent, /fixture-existing-secret|扫码/);
  assert.deepEqual([state.tokens, state.kv], previous);
  state.send = async (url) => {
    if (new URL(url).pathname === '/cgi-bin/aibot/cli/get_cli_config') return Response.json({ token: 'verified' });
    return Response.json({ errcode: 0, results_json: JSON.stringify({ result: JSON.stringify({}) }) });
  };
  state.failKv = true;
  await reuseBot(app);
  assert.deepEqual([state.tokens, state.kv], previous);
  state.failKv = false;
  assert.equal(app.broadcasts.filter((m) => m.type === 'ws-stop').length, 0);
  await reuseBot(app);
  assert.equal(app.broadcasts.filter((m) => m.type === 'ws-stop').length, 1);
  assert.notEqual(state.kv.personal.binding, previous[1].personal.binding);
  assert.equal(Object.keys(state.tokens).length, 1);
  assert.equal(state.tokens['wecom_mcp_' + previous[1].personal.slot], undefined);
});

test('the QR button saves via the vault, probes 8 modules, and disconnects independently', async () => {
  const app = await openSettings({ uiLocale: 'zh-CN' });
  setupScan(app);
  const { nodes, state, broadcasts, requests } = app;
  nodes['tab-qr'].click();
  assert.equal(broadcasts.some(({ type }) => type.startsWith('office-')), false);
  await nodes['office-connect'].click();
  assert.equal(nodes['office-code'].drawn, true);
  state.phase = 'scanned';
  await state.poll();
  assert.match(nodes['office-feedback'].textContent, /确认/);
  assert.deepEqual(state.tokens, {});
  state.phase = 'success';
  await state.poll();
  const key = 'wecom_mcp_' + state.kv.personal.slot;
  assert.ok(state.tokens[key]);
  assert.match(nodes['office-badge-text'].textContent, /已连接/);
  assert.equal(nodes['office-qr'].hidden, true);
  assert.equal(nodes['capability-chips'].children.length, 8);
  const publicData = JSON.stringify([requests.filter(({ path }) => !path.startsWith('/secrets/')), broadcasts, state.kv]);
  assert.doesNotMatch(publicData, /private-ticket|example-bot|example-secret|example-bearer|privateKey/);
  assert.doesNotMatch(state.tokens[key], /example-bot|example-secret|example-bearer/);
  await nodes['office-probe'].click();
  assert.match(nodes['office-badge-text'].textContent, /已连接/);
  nodes['setup-toggle'].click();
  nodes['tab-link'].click();
  nodes['mcp-config'].value = moduleUrl + '?uaKey=legacy-link';
  await nodes['mcp-save'].click();
  assert.notEqual(state.kv.personal.slot, state.kv.mcp.endpoints[0].slot);
  await nodes['mcp-clear'].click();
  assert.deepEqual(Object.keys(state.tokens), [key]);
  nodes['setup-toggle'].click();
  nodes['tab-link'].click();
  nodes['mcp-config'].value = moduleUrl + '?uaKey=legacy-link';
  await nodes['mcp-save'].click();
  await nodes['office-disconnect'].click();
  assert.equal(state.kv.personal, undefined);
  assert.equal(state.tokens[key], undefined);
  assert.equal(state.kv.mcp.endpoints.length, 1);
  assert.equal(Object.keys(state.tokens).length, 1);
});

test('cancelled, expired or interrupted creation leaves no credentials and cannot create twice', async () => {
  const app = await openSettings();
  setupScan(app);
  const { nodes, state, broadcasts } = app;
  nodes['tab-qr'].click();
  const original = structuredClone([state.tokens, state.kv]);
  await nodes['office-connect'].click();
  const late = state.poll;
  await nodes['office-cancel'].click();
  await late();
  assert.deepEqual([state.tokens, state.kv], original);
  await nodes['office-connect'].click();
  state.phase = 'expired';
  await state.poll();
  assert.match(nodes['office-feedback'].textContent, /expir/i);
  assert.deepEqual([state.tokens, state.kv], original);
  await nodes['office-connect'].click();
  state.phase = 'success';
  state.failKv = true;
  await state.poll();
  assert.deepEqual([state.tokens, state.kv], original);
  state.failKv = false;
  await nodes['office-connect'].click();
  await state.poll();
  const connected = structuredClone([state.tokens, state.kv]);
  const attempts = broadcasts.filter((event) => event.type === 'office-begin').length;
  await nodes['office-connect'].click();
  assert.equal(broadcasts.filter((event) => event.type === 'office-begin').length, attempts);
  assert.deepEqual([state.tokens, state.kv], connected);
});

test('settings use the host locale only and localize settings and the help card', async () => {
  const titles = {
    en: 'WeCom', 'zh-CN': '企业微信', ja: 'WeCom', ko: 'WeCom',
  };
  for (const [uiLocale, expected] of Object.entries(titles)) {
    const app = await openSettings({ uiLocale, locale: 'en' });
    assert.equal(app.documentElement.lang, uiLocale);
    assert.equal(app.nodes['office-heading'].textContent, expected);
    for (const markup of ['settings.html', 'ui/help.html']) {
      for (const [, key] of read(markup).matchAll(/\bdata-i18n="([^"]+)"/g)) {
        assert.equal(vm.runInContext(`typeof wecomUI[${JSON.stringify(uiLocale)}][${JSON.stringify(key)}]`, app.sandbox), 'string', key);
      }
    }
  }
  const fallback = await openSettings({ uiLocale: 'es', locale: 'zh-CN' });
  assert.equal(fallback.documentElement.lang, 'en');
});

test('settings vaults the bearer once, exposes module expiry and test only, and clears vault and metadata together', async () => {
  const app = await openSettings();
  const credential = 'fixture-bearer-credential';
  app.nodes['tab-link'].click();
  app.nodes['mcp-config'].value = JSON.stringify({ mcpServers: {
    Docs: { type: 'streamable-http', url: moduleUrl, headers: { Authorization: 'Bearer ' + credential }, expiresAt: 1900000000 },
    Todo: { type: 'streamableHTTP', url: 'https://qyapi.weixin.qq.com/mcp/bot/todo' },
  } });
  await app.nodes['mcp-save'].click();
  assert.equal(app.nodes['mcp-config'].value, '');
  assert.deepEqual(app.state.kv.mcp.endpoints, [
    { module: 'doc', url: moduleUrl, auth: 'bearer', expiresAt: 1900000000000 },
    { module: 'todo', url: 'https://qyapi.weixin.qq.com/mcp/bot/todo', auth: 'none', expiresAt: null },
  ]);
  assert.equal(app.state.tokens.mcp, credential);
  const persisted = app.requests.filter((entry) => entry.path !== secretPath && entry.method !== 'GET');
  assert.ok(!JSON.stringify([persisted, app.broadcasts]).includes(credential));
  const firstModule = app.nodes['mcp-modules'].children[0];
  assert.match(firstModule.children[0].children[1].textContent, /Expires/);
  assert.deepEqual(app.state.tested, ['doc', 'todo']);
  await firstModule.children[1].click();
  assert.deepEqual(app.state.tested, ['doc', 'todo', 'doc']);
  await app.nodes['mcp-clear'].click();
  assert.equal(app.state.tokens.mcp, undefined);
  assert.deepEqual(app.state.kv.mcp.endpoints, []);
});

test('importing a WeCom link writes its key only to the host vault', async () => {
  const app = await openSettings({ locale: 'zh-CN' });
  assert.equal(app.nodes['setup-body'].hidden, false);
  const raw = moduleUrl + '?uaKey=fixture-url-credential';
  const expression = `parseMcpImport(${JSON.stringify(raw)}, 'todo', null, '')`;
  const [model] = vm.runInContext(expression, app.sandbox).endpoints;
  assert.equal(model.module, 'doc');
  assert.equal(model.url, moduleUrl);
  assert.equal(model.auth, 'query');
  assert.equal(model.credential.name, 'uaKey');
  assert.equal(model.credential.value, 'fixture-url-credential');
  app.nodes['tab-link'].click();
  app.nodes['mcp-config'].value = raw;
  await app.nodes['mcp-save'].click();
  assert.equal(app.state.kv.mcp.endpoints[0].url, moduleUrl);
  assert.equal(app.state.kv.mcp.endpoints[0].auth, 'query');
  assert.deepEqual(app.state.tested, ['doc']);
  assert.equal(app.nodes['mcp-config'].value, '');
  const secretWrites = app.requests.filter((entry) => entry.path.startsWith('/secrets/') && entry.method === 'PUT');
  assert.equal(secretWrites.length, 1);
  assert.match(secretWrites[0].data.value, /fixture-url-credential/);
  assert.doesNotMatch(JSON.stringify([app.requests.filter((r) => !secretWrites.includes(r)), app.broadcasts,
    app.state.kv, app.nodes['mcp-feedback'].textContent]), /fixture-url-credential|uaKey/);
  await app.nodes['mcp-clear'].click();
  assert.deepEqual(app.state.tokens, {});
  assert.deepEqual(app.state.kv.mcp.endpoints, []);
});

test('a later successful connection does not conceal a different module needing renewal', async () => {
  const app = await openSettings({ locale: 'zh-CN' });
  app.state.denied = 'doc';
  await importLinks(app, [moduleUrl + '?uaKey=denied-doc',
    moduleUrl.replace('/doc', '/calendar') + '?uaKey=working-calendar'].join('\n'));
  const [doc, calendar] = app.nodes['mcp-modules'].children;
  assert.match(doc.children[0].children[1].textContent, /重新授权/);
  assert.match(calendar.children[0].children[1].textContent, /已连接/);
});

test('link rotation, an interrupted save, and missing vault data cannot substitute another authorization', async () => {
  const app = await openSettings();
  await importLinks(app, moduleUrl + '?uaKey=initial-key');
  const original = structuredClone(app.state);
  app.state.failKv = true;
  await importLinks(app, moduleUrl + '?uaKey=interrupted');
  assert.deepEqual(app.state.tokens, original.tokens);
  assert.deepEqual(app.state.kv, original.kv);
  app.state.failKv = false;
  await importLinks(app, moduleUrl + '?uaKey=replaced');
  const current = app.state.kv.mcp.endpoints[0];
  const old = original.kv.mcp.endpoints[0];
  assert.notEqual(current.binding, old.binding);
  assert.doesNotMatch(JSON.stringify(app.state.tokens), /initial-key|interrupted/);
  const rt = openRuntime({ kv: app.state.kv, secrets: [] });
  assert.equal((await rt.operation('mcp_tools', { module: 'doc' })).errorCode, 'MCP_AUTH_REQUIRED');
  assert.equal((await rt.settings('mcp-status')).modules[0].status, 'link_required');
  const { handle } = await import(new URL('node/mcp-transport.cjs', plugin));
  const key = 'wecom_mcp_' + current.slot;
  const sealed = JSON.parse(app.state.tokens[key]);
  let calls = 0;
  for (const bad of [
    { binding: old.binding }, { url: 'https://example.test/mcp/bot/doc' },
    { expiresAt: Date.now() - 100 }, { module: 'sheet' }, { url: moduleUrl + '?other=secret' },
  ]) {
    const item = { ...current, ...bad };
    const token = { ...sealed, entries: [{ ...sealed.entries[0], ...bad }] };
    const result = await handle({
      method: 'mcp/post' + current.slot, params: { endpoint: item, rpc: { jsonrpc: '2.0', method: 'tools/call', id: 1 } },
      cindy: { secrets: { [key]: JSON.stringify(token) } },
    }, async () => { calls++; });
    assert.equal(result.rejected, true);
  }
  assert.equal(calls, 0);
});

test('module links can be added, renewed and consolidated without dropping other permissions', async () => {
  const app = await openSettings();
  const links = ['doc', 'calendar', 'sheet', 'meeting', 'mail', 'todo', 'drive']
    .map((name) => moduleUrl.replace('/doc', '/' + name) + '?uaKey=example-credential-' + name);
  for (const link of links.slice(0, 4)) await importLinks(app, link);
  const before = structuredClone(app.state);
  await importLinks(app, links[4]);
  assert.match(app.nodes['mcp-feedback'].textContent, /together/i);
  assert.deepEqual(app.state, before);
  await importLinks(app, links.join('\n'));
  assert.equal(app.state.kv.mcp.endpoints.length, 7);
  assert.equal(Object.keys(app.state.tokens).length, 1);
  await importLinks(app, JSON.stringify({ mcpServers: { Docs: { url: moduleUrl + '?uaKey=renewed-credential' } } }));
  assert.equal(app.state.kv.mcp.endpoints.length, 7);
  assert.doesNotMatch(JSON.stringify([app.state.kv, app.broadcasts]), /credential|uaKey/);
  await app.nodes['mcp-clear'].click();
  assert.deepEqual(app.state.tokens, {});
});

test('a personal link runs the real worker with JSON and SSE, blocks key echoes and never retries a write', async () => {
  const app = await openSettings();
  await importLinks(app, moduleUrl + '?uaKey=fixture-key%2B%2F%3D');
  await importLinks(app, 'https://qyapi.weixin.qq.com/mcp/robot-mail?apikey=fixture-mail');
  const { handle } = await import(new URL('node/mcp-transport.cjs', plugin));
  const ipc = [], sent = [];
  let mode = 'normal';
  const runtime = openRuntime({
    kv: app.state.kv, context: { locale: 'en' },
    secrets: Object.keys(app.state.tokens).map((key) => ({ key, saved: true })),
    async node(request) {
      ipc.push(request);
      if (mode === 'read-blocked' && request.method === 'mcp/read') {
        return { ok: false, errorCode: 'PERMISSION_DENIED' };
      }
      const binding = manifest.node.secretBindings.find(({ methods }) => methods.includes(request.method));
      const secrets = binding ? { [binding.key]: app.state.tokens[binding.key] } : {};
      const result = await handle({ ...request, cindy: { secrets } }, async (target, options) => {
        const url = new URL(target);
        const { id, method } = JSON.parse(options.body);
        sent.push({ url, method, options });
        if (mode === 'denied') return new Response('denied', { status: 403 });
        if (method === 'initialize') return Response.json({ jsonrpc: '2.0', id,
          result: { protocolVersion: '2025-03-26' } }, { headers: { 'Mcp-Session-Id': 'a-session' } });
        if (method === 'notifications/initialized') return new Response(null, { status: 202 });
        if (method === 'tools/list') {
          const data = JSON.stringify({ jsonrpc: '2.0', id, result: { tools: [{ name: 'read_doc' }] } });
          return new Response(': ping\r\n\r\ndata: ' + data + '\r\n\r\n', { headers: { 'content-type': 'text/event-stream' } });
        }
        if (mode === 'offline') throw new Error(String(target));
        const text = mode === 'echo' ? String(target) : ['long', 'read-blocked'].includes(mode) ? '文'.repeat(420000) : 'ok';
        return Response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
      });
      ipc.push(result);
      assert.ok(Buffer.byteLength(JSON.stringify(result)) < 1024 * 1024);
      return { ok: true, result: structuredClone(result) };
    },
  });
  const input = { module: 'doc', tool: 'read_doc' };
  assert.equal((await runtime.operation('mcp_tools', { module: 'doc' })).data.tools[0].name, 'read_doc');
  assert.equal((await runtime.operation('mcp_call', input)).data.content[0].text, 'ok');
  assert.deepEqual(sent.map((item) => item.method), ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  for (const { url, options } of sent) {
    assert.equal(url.searchParams.get('uaKey'), 'fixture-key+/=');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(new Headers(options.headers).has('Authorization'), false);
  }
  assert.equal(new Headers(sent.at(-1).options.headers).get('Mcp-Session-Id'), 'a-session');
  assert.equal((await runtime.settings('mcp-test', { module: 'mail' })).modules[1].status, 'connected');
  assert.equal(sent.at(-1).url.searchParams.get('apikey'), 'fixture-mail');
  assert.equal(runtime.requests.length, 0);
  mode = 'long';
  await runtime.operation('mcp_call', input);
  assert.match(runtime.files.at(-1).content, /文{420000}/);
  for (mode of ['echo', 'offline', 'read-blocked']) {
    const count = sent.length;
    const result = await runtime.operation('mcp_call', input);
    assert.equal(result.retry_prohibited, true);
    assert.equal(sent.length, count + 1);
  }
  mode = 'denied';
  assert.equal((await runtime.operation('mcp_call', input)).errorCode, 'MCP_AUTH_REQUIRED');
  assert.doesNotMatch(JSON.stringify([ipc, runtime.files, runtime.messages, app.broadcasts]), /fixture-key|fixture-mail|uaKey=|apikey=/);
});

test('settings rejects third-party hosts, fragments, nested protocols, query smuggling and multiple Bearer values', async () => {
  const app = await openSettings();
  const invalid = [
    'https://qyapi.weixin.qq.com.example.test/mcp/bot/doc',
    'https://qyapi.weixin.qq.com@evil.example.test/mcp/bot/doc',
    'https://qyapi.weixin.qq.com/mcp/bot/doc#token',
    'https://qyapi.weixin.qq.com/mcp/bot/doc?uaKey=a&uaKey=b',
    'https://qyapi.weixin.qq.com/mcp/bot/doc?uaKey=a&apikey=b',
    'https://qyapi.weixin.qq.com/mcp/bot/doc?uaKey=one\nhttps://qyapi.weixin.qq.com/mcp/bot/doc?uaKey=two',
    'https://qyapi.weixin.qq.com/mcp/bot/doc?uaKey=one\nhttps://example.test/mcp/bot/todo?uaKey=two',
    'https://qyapi.weixin.qq.com/mcp/bot/doc?redirect=a',
    'https://qyapi.weixin.qq.com/api/doc',
    JSON.stringify({ mcpServers: {
      doc: { url: moduleUrl, headers: { Authorization: 'Bearer config-a' } },
      todo: { url: 'https://qyapi.weixin.qq.com/mcp/bot/todo', headers: { Authorization: 'Bearer config-b' } },
    } }),
  ];
  for (const raw of invalid) {
    assert.throws(() => vm.runInContext(`parseMcpImport(${JSON.stringify(raw)}, 'doc', null, '')`, app.sandbox));
  }
});

test('help card invalidates preview on note edit and previews copyable invitation cleanly', async () => {
  const nodes = {};
  const form = {
    requestId, state: 'draft', mode: 'manual', title: 'Help request', summary: 'Need a hand',
    note: '', invitationLink: sharing.invitationLink,
    preview: { mode: 'manual', body: 'Need a hand\n\n' + sharing.invitationLink },
  };
  let app;
  const calls = [];
  const module = read('ui/help.html').match(/<script type="module">([\s\S]+?)<\/script>/)[1]
    .replace("import { App } from '@modelcontextprotocol/ext-apps';", '');
  await vm.runInNewContext('(async () => {' + module + '})()', {
    document: {
      documentElement: { style: {} }, querySelectorAll: () => [],
      getElementById: (id) => nodes[id] ??= element(''),
    },
    AbortController,
    App: class {
      constructor() { app = this; }
      async connect() {}
      getHostContext() { return { locale: 'en' }; }
      async callServerTool(req) {
        calls.push(req);
        if (req.name === 'help_review') {
          return { _meta: { form: { ...form, note: req.arguments.note, preview: { mode: 'manual', body: 'Updated: ' + req.arguments.note } } } };
        }
        return { _meta: { form: { ...form, invitationLink: null, preview: null } } };
      }
    },
  });
  app.ontoolresult({ _meta: { form } });
  assert.equal(nodes['preview-box'].hidden, false);
  assert.equal(nodes.copy.hidden, false);
  nodes.note.value = 'Please check by Friday';
  nodes.note.emit('input');
  assert.equal(nodes['preview-box'].hidden, true);
  assert.equal(nodes.copy.hidden, true);
  await nodes.preview.click();
  assert.equal(calls.at(-1).name, 'help_review');
  assert.equal(nodes['preview-box'].hidden, false);
  assert.equal(nodes.copy.hidden, false);
  assert.equal(nodes['preview-text'].value, 'Updated: Please check by Friday');
  await nodes.refresh.click();
  assert.equal(calls.at(-1).name, 'help_read_form');
  assert.equal(nodes.copy.hidden, true);
});
