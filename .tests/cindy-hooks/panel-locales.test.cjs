'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

test('the panel follows host language changes without losing unsaved paths or hiding delivery and file errors', async () => {
  const root = path.join(__dirname, '../../cindy-hooks');
  const html = fs.readFileSync(path.join(root, 'panel.html'), 'utf8');
  const nodes = new Map();
  const staticText = [];
  for (const tag of html.matchAll(/<\w+\b([^>]+)>/g)) {
    const id = tag[1].match(/\bid="([^"]+)"/)?.[1];
    const key = tag[1].match(/\bdata-i18n="([^"]+)"/)?.[1];
    const node = { dataset: { i18n: key }, addEventListener(type, cb) { this[type] = cb; }, setCustomValidity() {} };
    if (id) nodes.set(id, node);
    if (key) staticText.push(node);
  }
  let locale = { uiLocale: 'ja', locale: 'zh-CN' };
  let dispatch, posted;
  const env = vm.createContext({
    document: { documentElement: {}, querySelectorAll: () => staticText, getElementById: id => nodes.get(id) },
    BroadcastChannel: class { addEventListener(_, fn) { dispatch = data => fn({ data }); } postMessage(msg) { posted = msg; } },
    window: { addEventListener() {} }, setInterval() {}, clearInterval() {}, setTimeout() {}, clearTimeout() {},
    fetch: async url => {
      assert.ok(['/app-context', '/wake'].includes(url));
      if (url === '/app-context' && !locale) throw new Error('offline');
      return { ok: true, json: async () => ({ context: locale }) };
    }
  });
  for (const src of html.matchAll(/<script defer src="\.\/([^"]+)"/g)) {
    vm.runInContext(fs.readFileSync(path.join(root, src[1]), 'utf8'), env);
  }
  await settle();
  for (const [platform, defaultPath, customPath] of [
    ['win32', 'C:\\Users\\Example\\.cindy-hooks\\hooks.json', 'D:\\Hooks\\hooks.json'],
    ['darwin', '/Users/example/.cindy-hooks/hooks.json', '/Users/example/My Hooks/hooks.json'],
    ['linux', '/home/example/.cindy-hooks/hooks.json', '/home/example/My Hooks/hooks.json'],
  ]) {
    dispatch({ type: 'view', configPath: customPath, fileStatus: {
      ok: true, platform, source: 'custom', configPath: customPath, defaultPath,
    } });
    assert.equal(nodes.get('path').placeholder, defaultPath);
    assert.ok(nodes.get('path-hint').textContent.includes(defaultPath));
    assert.equal(nodes.get('path').value, customPath);
    assert.equal(nodes.get('resolved-path').textContent, customPath);
  }
  dispatch({ type: 'view', configPath: '', fileStatus: { ok: false, readable: true, code: 'INVALID_JSON' },
    observed: 3, droppedObservations: 0, hostMissed: 2, lastEventName: 'did-turn-start',
    deliveryMessage: { key: 'snapshotFailed', values: { reason: 'HOOK_TIMEOUT' } } });
  nodes.get('path').value = '/my custom/hooks.json';
  nodes.get('settings').input();
  const checks = [
    ['ja', /フォルダー/, /JSON の形式/, /配信/, /受信 3 件/],
    ['ko', /폴더/, /JSON 형식/, /전달/, /수신 3건/],
    ['zh-CN', /文件夹/, /JSON 格式/, /投递/, /收到 3 条/],
    ['en', /Choose folder/, /Invalid JSON/, /Delivery failed/, /Received: 3/]
  ];
  for (const [expected, folder, invalid, failure, counts] of checks) {
    locale = expected === 'en' ? { uiLocale: 'fr', locale: 'zh-CN' } : { locale: expected };
    dispatch({ type: 'language-changed' });
    await settle();
    assert.equal(env.document.documentElement.lang, expected);
    assert.match(nodes.get('browse').textContent, folder);
    assert.match(nodes.get('file-health').textContent, invalid);
    assert.match(nodes.get('delivery').textContent, failure);
    assert.match(nodes.get('delivery').textContent, /HOOK_TIMEOUT/);
    assert.match(nodes.get('events').textContent, counts);
    assert.match(nodes.get('events').textContent, /did-turn-start/);
    assert.equal(nodes.get('path').value, '/my custom/hooks.json');
    const resource = JSON.parse(fs.readFileSync(path.join(root, 'locales', expected + '.json'), 'utf8'));
    assert.equal(staticText.find(node => node.dataset.i18n === 'title').textContent, resource.mainView.title);
  }
  locale = null;
  dispatch({ type: 'language-changed' });
  await settle();
  assert.equal(env.document.documentElement.lang, 'en');
  function clickReload(expected) {
    nodes.get('reload').click();
    assert.equal(posted.type, 'reload');
    assert.equal(posted.confirmRestoredState, expected);
    dispatch({type: 'setting-result', ok: true, requestId: posted.requestId});
  }
  clickReload(false);
  dispatch({ type: 'view', observed: 4, lastEventName: 'did-turn-end',
    counterStatus: { source: 'observation-only', error: 'COUNTER_RECEIVER_CORRUPT' },
    deliveryMessage: { key: 'awaitingDelivery' } });
  assert.match(nodes.get('delivery').textContent, /COUNTER_RECEIVER_CORRUPT/);
  assert.match(nodes.get('events').textContent, /Received: 4/);
  assert.match(nodes.get('events').textContent, /did-turn-end/);
  assert.match(nodes.get('reload').textContent, /confirm restored state/i);
  clickReload(true);
  nodes.get('reload').textContent = 'Reload';
  clickReload(false);
});
