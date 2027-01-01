import { parseWorkflow } from '../cindy-github/node/actions-workflow.cjs';
import followWorker from '../cindy-github/node/follow.cjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createContext, Script } from 'node:vm';

// CI runs only .tests/<plugin>.test.mjs for a changed plugin; the /pr Skill's script tests ride along here.
import './cindy-github-pr/cleanup-plan.test.mjs';
import './cindy-github-pr/ci-retry.test.mjs';
import './cindy-github-pr/receipts.test.mjs';
import './cindy-github-pr/gate.test.mjs';
import './cindy-github-pr/preflight.test.mjs';
import './cindy-github-pr/follow-up-guidance.test.mjs';

import './cindy-github-pr/pacing.test.mjs';
import './cindy-github-pr/trace.test.mjs';
import './cindy-github-pr/snapshot.test.mjs';
import './cindy-github-pr/auto-merge.test.mjs';
import './cindy-github-pr/contribution-brief.test.mjs';

const githubSource = readFileSync(
  new URL('../cindy-github/main.js', import.meta.url),
  'utf8',
);
const settingsSource = readFileSync(
  new URL('../cindy-github/settings.js', import.meta.url),
  'utf8',
);
const manifest = JSON.parse(
  readFileSync(new URL('../cindy-github/ghost.json', import.meta.url), 'utf8'),
);

test('legacy repair is disclosed in the four-language pr_card tool contract', () => {
  const base = manifest.tools.find(tool => tool.name === 'pr_card').description;
  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    const catalog = JSON.parse(readFileSync(new URL(`../cindy-github/locales/${locale}.json`, import.meta.url), 'utf8'));
    const description = catalog.tools.pr_card.description;
    assert.ok(description.length <= 1024, `${locale}: exceeds host tool-description limit`);
    for (const term of ['unverified', 'legacy_hook_repair', 'schedule_id', 'command'])
      assert.ok(description.includes(term), `${locale}: missing ${term}`);
    if (locale === 'zh-CN') assert.equal(description, base);
  }
});

function jsonResponse(data, status = 200) {
  return { ok: true, status, body: JSON.stringify(data), headers: {} };
}

async function testConnection() {
  let channel;
  let resolveResult;
  const result = new Promise((resolve) => { resolveResult = resolve; });

  class FakeBroadcastChannel {
    constructor() { channel = this; }

    postMessage(message) {
      if (message?.type === 'test-connection-result') resolveResult(message);
    }
  }

  const fetch = async (url) => {
    if (url === '/kv') return { ok: true, json: async () => ({}) };
    throw new Error(`unexpected fetch: ${url}`);
  };

  const cindy = {
    onHostMessage() {},
    send() {},
    fetch: async (request) => {
      assert.equal(request.url, 'https://api.github.com/user');
      return jsonResponse({ login: 'octocat' });
    },
  };

  new Script(githubSource, { filename: 'cindy-github/main.js' }).runInContext(
    createContext({
      cindy,
      BroadcastChannel: FakeBroadcastChannel,
      fetch,
      setTimeout,
      clearTimeout,
      URL,
      encodeURIComponent,
    }),
  );

  await channel.onmessage({ data: { type: 'test-connection', reqId: 'req-1' } });
  const message = await result;
  assert.equal(message.ok, true);
}

test('manifest pins host GitHub login injection to the GitHub API', () => {
  assert.equal(manifest.schemaVersion, 3);
  // First Cindy release carrying makecindy/cindy#8244: 0.1.125-beta and earlier do not contain it, and a
  // stable release reuses its same-number beta's commit (so 0.1.125 stable would not either).
  assert.equal(manifest.minCindyVersion, '0.1.126');
  assert.equal('slots' in manifest, false);
  assert.equal(manifest.notify, true);
  assert.equal(manifest.fs, true);
  // The card can manage its saved follow-up directly.
  assert.deepEqual(manifest.card, { externalLinks: true });
  assert.deepEqual(manifest.agent, { hostTools: ['scheduler'] });
  assert.equal(manifest.node.entry, 'node/follow.cjs');
  const auth = manifest.network?.secrets?.find((secret) => secret.key === 'github_pat');
  assert.equal(manifest.version, '1.7.4');
  assert.deepEqual(auth, {
    key: 'github_pat',
    label: 'GitHub 登录',
    source: 'gh-cli',
    hint: '宿主优先使用本机 GitHub 登录；不可用时可粘贴备用 Token',
    url: 'https://github.com/settings/tokens',
    inject: {
      header: 'Authorization',
      format: 'Bearer {value}',
      hosts: ['api.github.com'],
    },
  });
});

test('root PR tool contracts retain the strict localized recovery boundary', () => {
  const localized = JSON.parse(readFileSync(new URL('../cindy-github/locales/zh-CN.json', import.meta.url), 'utf8'));
  for (const name of ['pr_card', 'pr_follow_settings']) {
    const description = manifest.tools.find(tool => tool.name === name).description;
    const text = localized.tools[name].description;
    const policy = text.slice(text.indexOf('回执须同步'));
    assert.ok(policy.startsWith('回执须同步文件及完整父目录链'));
    assert.ok(description.endsWith(policy), name + ': default discovery must not restore a withdrawn recovery policy');
    assert.match(description, /任何有效 hook（含标准 LFS\/DCO）都在消耗次数、改写前停止/);
    assert.doesNotMatch(description, /Windows write-through/);
  }
});

test('connection tests never cache an identity that the plugin cannot attribute atomically', async () => {
  await testConnection();
  assert.doesNotMatch(githubSource, /connectedLogin|connectedSource/);
});

test('settings show only host availability and fallback-token storage state', () => {
  assert.match(settingsSource, /function renderHostAccount\(available\)/);
  assert.doesNotMatch(settingsSource, /renderHostAccount\(hostAvailable,\s*\w+/);
  assert.doesNotMatch(settingsSource, /connectedLogin|connectedSource/);
  assert.doesNotMatch(settingsSource, /else void test\(\)/);
  assert.match(settingsSource, /检查当前 GitHub 连接/);
  assert.doesNotMatch(settingsSource, /gh auth token/);
});

for (const [managed, available, saved] of [[true, true, true], [true, false, true], [false, true, false]]) {
  test(`settings adapt to host account UI: managed=${managed}, gh=${available}, fallback=${saved}`, async () => {
    const elements = new Map();
    const element = () => ({ value: '', textContent: '', hidden: false, open: false,
      classList: { toggle() {}, remove() {} }, appendChild() {}, addEventListener() {} });
    const document = { getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); }, createElement: element,
      documentElement: { lang: 'zh-CN' }, querySelectorAll: () => [] };
    new Script(settingsSource).runInContext(createContext({
      document, BroadcastChannel: class {}, setTimeout: () => 0, clearTimeout() {}, AbortController,
      fetch: async (url) => (url === '/app-context'
        ? { ok: true, json: async () => ({ ok: true, context: { locale: 'zh-CN' } }) }
        : { json: async () => [{ key: 'github_pat', saved,
          hostSource: 'gh-cli', hostAvailable: available, ...(managed ? { hostManagedSetup: true } : {}) }] }),
    }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(elements.get('legacy-account').hidden, managed);
    assert.equal(elements.get('test').hidden, managed);
    assert.equal(elements.get('other-methods')?.open ?? false, !available && saved);
  });
}

/* ── Localization (docs/localization.md) ─────────────────────────────── */

const settingsHtml = readFileSync(new URL('../cindy-github/settings.html', import.meta.url), 'utf8');
const hostLocales = ['zh-CN', 'en', 'ja', 'ko'];
const placeholdersOf = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const catalogTokensOf = (text) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
const hanRe = /[一-鿿]/;

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function flushAsync() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

// The runtime harness reports zh-CN unless a test picks another locale, so the
// Chinese assertions keep checking the original copy.
function createRuntime(options = {}) {
  let handler = null;
  let channel = null;
  const sent = [];
  const appContextRequests = [];
  const fetches = [];
  const cindy = {
    async request(message) {
      assert.deepEqual(JSON.parse(JSON.stringify(message)), { kind: 'app-context' });
      appContextRequests.push(message);
      if (options.appContext) return options.appContext();
      return { ok: true, context: { region: 'cn', locale: options.locale ?? 'zh-CN' } };
    },
    onHostMessage(fn) { handler = fn; },
    send(message) { sent.push(message); return Promise.resolve(options.send ? options.send(message) : { ok: true }); },
    async fetch(request) {
      fetches.push(request);
      if (options.github) return options.github(request);
      return { ok: true, status: 200, body: '{}', headers: {} };
    },
  };
  if (options.withoutRequest) delete cindy.request;
  class FakeBroadcastChannel {
    constructor(name) { assert.equal(name, 'cindy-github'); channel = this; this.posted = []; }
    postMessage(message) { this.posted.push(message); }
  }
  const context = createContext({
    cindy,
    BroadcastChannel: FakeBroadcastChannel,
    fetch: options.localFetch ?? (async (url) => {
      assert.equal(url, '/kv');
      return { ok: true, json: async () => ({}) };
    }),
    setTimeout: options.setTimeout ?? setTimeout,
    clearTimeout,
    URL,
    encodeURIComponent,
  });
  new Script(githubSource, { filename: 'cindy-github/main.js' }).runInContext(context);
  assert.equal(typeof handler, 'function');
  let seq = 0;
  return {
    context,
    sent,
    fetches,
    appContextRequests,
    get channel() { return channel; },
    hostMessage: (message) => handler(message),
    async tool(tool, args = {}) {
      const callId = `call-${++seq}`;
      await handler({ type: 'tool-call', tool, callId, args });
      return sent.filter((m) => m.type === 'tool-result' && m.callId === callId).at(-1);
    },
  };
}

function createSettings(options = {}) {
  const plugin = options.plugin ?? 'cindy-github';
  const pageHtml = plugin === 'cindy-github' ? settingsHtml : readFileSync(new URL('../cindy-gitlab/settings.html', import.meta.url), 'utf8');
  const pageScript = plugin === 'cindy-github' ? settingsSource : readFileSync(new URL('../cindy-gitlab/settings.js', import.meta.url), 'utf8');
  const elements = new Map();
  const element = (tag = '') => {
    let text = '';
    const attrs = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      value: '', hidden: false, open: false, disabled: false, placeholder: '', type: 'password', title: '', className: '',
      children: [],
      classList: { toggle() {}, remove() {} },
      appendChild(child) { this.children.push(child); return child; },
      addEventListener(type, fn) { (this.listeners ??= {})[type] = fn; },
      setAttribute(name, val) { attrs.set(name, String(val)); },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      getBoundingClientRect() { return { x: 120, y: 240, width: 180, height: 30 }; },
      get textContent() { return text; },
      set textContent(v) { text = String(v ?? ''); if (text === '') this.children = []; },
      set innerHTML(v) { this.children = []; },
    };
    return el;
  };
  const copyNodes = {};
  for (const attribute of ['data-i18n', 'data-i18n-title', 'data-i18n-placeholder']) {
    const re = new RegExp(`\\s${attribute}="(\\w+)"`, 'g');
    copyNodes[attribute] = [...pageHtml.matchAll(re)].map((m) => {
      const attrs = new Map([[attribute, m[1]]]);
      return { textContent: '', getAttribute: (n) => (attrs.has(n) ? attrs.get(n) : null), setAttribute: (n, v) => attrs.set(n, v) };
    });
  }
  const fetchCalls = [];
  const document = {
    documentElement: { lang: 'zh-CN' },
    getElementById(id) { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
    createElement: element,
    querySelectorAll(selector) {
      const match = /^\[(data-i18n(?:-title|-placeholder)?)\]$/.exec(selector);
      assert.ok(match, `unexpected selector ${selector}`);
      return copyNodes[match[1]];
    },
  };
  const context = createContext({
    document,
    ...(options.window !== undefined ? { window: options.window } : {}),
    AbortController,
    crypto: globalThis.crypto,
    BroadcastChannel: options.channel ?? options.BroadcastChannel ?? class { postMessage() {} addEventListener() {} removeEventListener() {} },
    setTimeout: options.setTimeout ?? (() => 0),
    clearTimeout: options.clearTimeout ?? (() => {}),
    clearInterval: options.clearInterval ?? (() => {}),
    setInterval: options.setInterval ?? (() => 0),
    fetch: async (url, init = {}) => {
      fetchCalls.push({ url, init });
      if (url === '/app-context') {
        if (options.appContext) return options.appContext();
        return { ok: true, json: async () => ({ ok: true, context: { region: 'cn', locale: options.locale ?? 'zh-CN' } }) };
      }
      if (url === '/wake' && options.wake) return options.wake();
      if (url === '/secrets') {
        if (options.secretsFail) throw new Error('offline');
        return { ok: true, json: async () => [{ key: 'github_pat', saved: options.saved ?? false, tail: options.tail,
          hostSource: 'gh-cli', hostAvailable: options.hostAvailable ?? false }] };
      }
      if (url === '/kv') return { ok: true, json: async () => options.kv ?? {} };
      if (url === '/agent-models') return { ok: true, json: async () => ({ models: options.models ?? [] }) };
      if (url === '/connections') return { ok: true, json: async () => [] };
      if (options.secretWrite) return options.secretWrite(url, init);
      return { status: 204 };
    },
  });
  new Script(pageScript, { filename: plugin + '/settings.js' }).runInContext(context);
  return { context, document, elements, copyNodes, fetchCalls, messages: context.MESSAGES };
}

test('GitHub and GitLab settings use unified window.cindyUI.pickModel with clearOption and BroadcastChannel fallback', async () => {
  const findAll = (root, pred, out = []) => {
    if (!root || typeof root !== 'object') return out;
    if (pred(root)) out.push(root);
    for (const child of root.children ?? []) findAll(child, pred, out);
    return out;
  };
  const makeChannelClass = (posted, listeners) => class {
    postMessage(msg) {
      posted.push(msg);
      if (msg.type === 'pr-settings-ping') {
        for (const fn of [...listeners]) fn({ data: { type: 'pr-settings-ready', reqId: msg.reqId } });
      }
    }
    addEventListener(type, fn) { if (type === 'message') listeners.add(fn); }
    removeEventListener(type, fn) { if (type === 'message') listeners.delete(fn); }
  };

  const groupedRoute = {
    agentKind: 'cc',
    providerId: 'anthropic',
    model: 'claude-opus-5-5',
    effort: 'high',
    fastMode: false,
    agentDeviceId: 'mac-mini',
    modelGroup: 'pr-follow',
  };
  const concreteRoute = {
    agentKind: 'codex',
    providerId: 'openai',
    model: 'gpt-6.2-sol',
    effort: 'xhigh',
    fastMode: 'ultrafast',
  };

  for (const plugin of ['cindy-github', 'cindy-gitlab']) {
    // 1) Local Desktop host with window.cindyUI.pickModel + supportsClearOption: true
    {
      const posted = [];
      const listeners = new Set();
      const pickCalls = [];
      let nextPickResult = { ok: true, route: groupedRoute };
      const { elements, fetchCalls } = createSettings({
        plugin,
        channel: makeChannelClass(posted, listeners),
        window: {
          cindyUI: {
            supportsClearOption: true,
            pickModel: async (opts) => {
              pickCalls.push(opts);
              return nextPickResult;
            },
          },
        },
        kv: {
          prCard: {
            autoFollow: true,
            followModel: { route: concreteRoute, label: 'GPT-6.2-Sol · OpenAI' },
            repoOverrides: {
              'octo/repo': { followModel: { route: groupedRoute, label: 'PR跟进' } },
            },
          },
        },
      });
      await flushAsync();
      await flushAsync();

      // Settings page no longer fetches flat /agent-models on load.
      assert.equal(fetchCalls.some((c) => c.url === '/agent-models'), false, `${plugin}: should not fetch /agent-models`);

      // Trigger renders primary name, effort/fast badges, provider subtitle, and visible global clear button.
      const globalBtn = elements.get('global-follow-model');
      assert.equal(globalBtn.children.map((c) => c.textContent).join(' ').trim(), 'GPT-6.2-Sol 超高 超快');
      assert.equal(elements.get('global-follow-model-hint').textContent, 'OpenAI');
      assert.equal(elements.get('global-follow-model-clear').hidden, false);

      // Clicking global trigger passes anchor, allowRemote, initial, and clearOption to window.cindyUI.pickModel.
      await globalBtn.listeners.click();
      await flushAsync();
      assert.equal(pickCalls.length, 1);
      const firstPick = JSON.parse(JSON.stringify(pickCalls[0]));
      assert.deepEqual(firstPick.anchor, { x: 120, y: 240, width: 180, height: 30 });
      assert.equal(firstPick.allowRemote, true);
      assert.deepEqual(firstPick.initial, concreteRoute);
      assert.deepEqual(firstPick.clearOption, { label: '跟随当前任务', selected: false });
      const updateMsg = JSON.parse(JSON.stringify(posted.find((m) => m.type === 'pr-settings-update')));
      assert.deepEqual(updateMsg.value, groupedRoute);
      assert.equal(updateMsg.scope, 'global');
      assert.equal(updateMsg.key, 'followModel');
      for (const fn of [...listeners]) {
        fn({
          data: {
            type: 'pr-settings-updated',
            reqId: updateMsg.reqId,
            ok: true,
            settings: {
              autoFollow: true,
              followModel: { route: groupedRoute, label: 'PR跟进' },
              repoOverrides: { 'octo/repo': { followModel: { route: groupedRoute, label: 'PR跟进' } } },
            },
          },
        });
      }
      await flushAsync();
      assert.equal(globalBtn.children.map((c) => c.textContent).join(' ').trim(), 'PR跟进 高');

      // Popover clearOption reply ({ ok: true, route: null, cleared: true }) clears followModel to null.
      posted.length = 0;
      nextPickResult = { ok: true, route: null, cleared: true };
      const repoTriggers = findAll(elements.get('repo-overrides-list'), (el) => el.className === 'model-trigger');
      assert.equal(repoTriggers.length, 1);
      // supportsClearOption=true omits the inline fallback clear button in repo rows.
      assert.equal(findAll(elements.get('repo-overrides-list'), (el) => el.className === 'model-clear-btn').length, 0);
      await repoTriggers[0].listeners.click();
      await flushAsync();
      const secondPick = JSON.parse(JSON.stringify(pickCalls[1]));
      assert.deepEqual(secondPick.initial, groupedRoute);
      assert.deepEqual(secondPick.clearOption, { label: '跟随当前任务', selected: false });
      const repoClearMsg = posted.find((m) => m.type === 'pr-settings-update');
      assert.equal(repoClearMsg.scope, 'repo');
      assert.equal(repoClearMsg.repo, 'octo/repo');
      assert.equal(repoClearMsg.key, 'followModel');
      assert.equal(repoClearMsg.value, null);
    }

    // 2) Legacy Desktop host (window.cindyUI.pickModel without supportsClearOption): omits clearOption and shows fallback clear button.
    {
      const posted = [];
      const listeners = new Set();
      const pickCalls = [];
      const { elements } = createSettings({
        plugin,
        channel: makeChannelClass(posted, listeners),
        window: {
          cindyUI: {
            pickModel: async (opts) => {
              pickCalls.push(opts);
              return { ok: false, errorCode: 'CANCELLED' };
            },
          },
        },
        kv: {
          prCard: {
            autoFollow: true,
            repoOverrides: { 'octo/repo': { followModel: { route: groupedRoute, label: 'PR跟进' } } },
          },
        },
      });
      await flushAsync();
      await flushAsync();
      const repoTriggers = findAll(elements.get('repo-overrides-list'), (el) => el.className === 'model-trigger');
      const repoClears = findAll(elements.get('repo-overrides-list'), (el) => el.className === 'model-clear-btn');
      assert.equal(repoClears.length, 1, `${plugin}: legacy host shows repo clear fallback`);
      await repoTriggers[0].listeners.click();
      await flushAsync();
      assert.equal('clearOption' in pickCalls[0], false, `${plugin}: never send clearOption to legacy host`);
      repoClears[0].listeners.click();
      await flushAsync();
      const clearMsg = posted.find((m) => m.type === 'pr-settings-update');
      assert.equal(clearMsg.scope, 'repo');
      assert.equal(clearMsg.repo, 'octo/repo');
      assert.equal(clearMsg.value, null);
    }

    // 3) Mobile / Remote Desktop (no window.cindyUI): falls back to BroadcastChannel pr-settings-pick-model.
    {
      const posted = [];
      const listeners = new Set();
      const { elements } = createSettings({
        plugin,
        channel: makeChannelClass(posted, listeners),
        kv: { prCard: { autoFollow: true, followModel: { route: groupedRoute, label: 'PR跟进' } } },
      });
      await flushAsync();
      await flushAsync();
      await elements.get('global-follow-model').listeners.click();
      await flushAsync();
      const pickMsg = JSON.parse(JSON.stringify(posted.find((m) => m.type === 'pr-settings-pick-model')));
      assert.ok(pickMsg, `${plugin}: sends pr-settings-pick-model fallback`);
      assert.equal(pickMsg.scope, 'global');
      assert.deepEqual(pickMsg.initial, groupedRoute);
    }
  }
});

function assertParity(tables, label, { allowJaSameAsZh = new Set(), allowSameAsZh = new Set() } = {}) {
  assert.deepEqual(Object.keys(tables).sort(), [...hostLocales].sort(), `${label} locales`);
  const keys = Object.keys(tables.en).sort();
  for (const locale of hostLocales) {
    assert.deepEqual(Object.keys(tables[locale]).sort(), keys, `${label} ${locale} keys`);
    for (const key of keys) {
      const text = tables[locale][key];
      assert.equal(typeof text, 'string', `${label} ${locale}.${key}`);
      assert.ok(text.trim(), `${label} ${locale}.${key} is empty`);
      assert.deepEqual(placeholdersOf(text), placeholdersOf(tables.en[key]), `${label} ${locale}.${key} placeholders`);
      if (locale === 'en' || locale === 'ko') assert.doesNotMatch(text, hanRe, `${label} ${locale}.${key} still has Chinese`);
      if (locale !== 'zh-CN' && !allowSameAsZh.has(key) && !(locale === 'ja' && allowJaSameAsZh.has(key))) {
        assert.notEqual(text, tables['zh-CN'][key], `${label} ${locale}.${key} copied from zh-CN`);
      }
    }
  }
}

test('runtime, catalog and settings tables have identical keys and placeholders in all four locales', () => {
  const runtime = createRuntime().context;
  // Effort names and "通知" follow Cindy's own Japanese UI, which shares the kanji with Chinese.
  assertParity(runtime.MESSAGES, 'main.js MESSAGES', {
    allowJaSameAsZh: new Set(['prEffortLow', 'prEffortMedium', 'prEffortHigh', 'prEffortXhigh', 'prEffortMax', 'prReadyActionNotify']),
  });
  assertParity(runtime.PARAM_NOTES, 'main.js PARAM_NOTES');
  assertParity(createSettings().messages, 'settings.js', {
    allowJaSameAsZh: new Set(['save', 'effortLow', 'effortMedium', 'effortHigh', 'effortXhigh', 'effortMax', 'readyActionNotify']),
  });

  // Catalog descriptions: zh-CN stays next to each op() / in CATEGORIES; en/ja/ko are keyed by
  // the stable operation and category names and must cover exactly the same set.
  const opNames = Object.keys(runtime.OPS).sort();
  const catNames = Object.keys(runtime.CATEGORIES).sort();
  assert.equal(opNames.length, 118);
  assert.equal(catNames.length, 15);
  for (const locale of ['en', 'ja', 'ko']) {
    assert.deepEqual(Object.keys(runtime.OP_DESC[locale]).sort(), opNames, `OP_DESC ${locale}`);
    assert.deepEqual(Object.keys(runtime.CATEGORY_DESC[locale]).sort(), catNames, `CATEGORY_DESC ${locale}`);
    for (const name of opNames) {
      const text = runtime.OP_DESC[locale][name];
      assert.ok(text.trim(), `${locale} ${name}`);
      assert.deepEqual(catalogTokensOf(text), catalogTokensOf(runtime.OPS[name].desc), `${locale} ${name} tokens`);
      if (locale !== 'ja') assert.doesNotMatch(text, hanRe, `${locale} ${name}`);
    }
  }
  // Every {{note}} used in operation params or descriptions has a translation.
  for (const name of opNames) {
    for (const token of [...catalogTokensOf(runtime.OPS[name].params), ...catalogTokensOf(runtime.OPS[name].desc)]) {
      assert.ok(Object.hasOwn(runtime.PARAM_NOTES.en, token), `${name} uses unknown note ${token}`);
    }
  }
});

test('every message key referenced by code or settings.html exists in the tables', () => {
  const runtime = createRuntime().context.MESSAGES;
  const mainKeys = [...githubSource.matchAll(/\b(?:t\(|tForLocale\([^,\n]+,\s*)'(\w+)'/g)].map((m) => m[1]);
  assert.ok(mainKeys.length >= 30);
  for (const key of mainKeys) assert.ok(Object.hasOwn(runtime.en, key), `main.js ${key}`);
  const usedMain = new Set([...mainKeys, 'required']);
  for (const key of Object.keys(runtime.en)) assert.ok(usedMain.has(key), `unused main.js key ${key}`);

  const settings = createSettings().messages;
  const settingsKeys = [
    ...settingsSource.matchAll(/\bt\('(\w+)'/g),
    ...settingsHtml.matchAll(/data-i18n(?:-title|-placeholder)?="(\w+)"/g),
  ].map((m) => m[1]);
  for (const key of settingsKeys) assert.ok(Object.hasOwn(settings.en, key), `settings ${key}`);
  const usedSettings = new Set(settingsKeys);
  for (const key of Object.keys(settings.en)) assert.ok(usedSettings.has(key), `unused settings key ${key}`);
});

test('no hardcoded Chinese copy remains outside comments, the tables and the zh-CN catalog source', () => {
  const stripComments = (text) => text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  // zh-CN and ja blocks of every table (ja shares kanji with Chinese).
  const cjkTables = /\n {2}(?:'zh-CN'|ja): \{[\s\S]*?\n {2}\},(?=\n)/g;
  const mainOutside = stripComments(githubSource)
    .replace(cjkTables, '')
    .replace(/\nvar CATEGORIES = \{[\s\S]*?\n\};/, '')
    .replace(/\bop\('\w+', '\w+', '(?:[^'\\]|\\.)*'/g, '');
  for (const [label, text] of [
    ['main.js', mainOutside],
    ['settings.js', stripComments(settingsSource).replace(cjkTables, '')],
    ['settings.html', stripComments(settingsHtml)],
  ]) {
    const offenders = text.split('\n').filter((line) => hanRe.test(line));
    assert.deepEqual(offenders, [], label);
  }
});

test('neither the runtime nor the settings page reads the browser language', () => {
  for (const text of [githubSource, settingsSource, settingsHtml]) {
    assert.doesNotMatch(text, /navigator\s*\.\s*language/);
  }
});

test('zh-CN tables keep the original Simplified Chinese text', () => {
  const runtime = createRuntime().context.MESSAGES['zh-CN'];
  assert.equal(runtime.status401, 'GitHub 授权未配置或已失效，请到「插件」→「GitHub」详情页重新连接账号，或更换备用 Token');
  assert.equal(runtime.status403, '此操作没有权限(HTTP 403)，请检查仓库访问权及授权范围；账号的其他功能可能仍可使用：{detail}');
  assert.equal(runtime.noBaseTree, '取不到 head commit 的 base tree,拒绝继续(避免建出丢失其余文件的孤儿树)');
  assert.equal(runtime.saveDirRequired, '下载需要落盘目录——请主 agent 调 ghost_call 时把目标目录绝对路径放在顶层 save_dir 参数');
  const settings = createSettings().messages['zh-CN'];
  assert.equal(settings.accountHint, '优先使用本机 GitHub 登录，也可以展开下方的其他连接方式。');
  assert.equal(settings.savedTestHint, '备用 Token 已保存；点击“测试连接”可检查当前 GitHub 连接');
  assert.equal(settings.testTimeout, '测试超时——电子脑未响应,请稍后重试');
  assert.equal(settings.tokenFormat, 'ghp_… 或 github_pat_…');
});

function githubStatus(status, body = '') {
  return () => ({ ok: true, status, body, headers: {} });
}

test('zh-CN runtime output is byte-identical to the previous hardcoded strings', async () => {
  const repo = { owner: 'o', repo: 'r' };
  const cases = [
    [401, '', 'GitHub 授权未配置或已失效，请到「插件」→「GitHub」详情页重新连接账号，或更换备用 Token'],
    [403, 'API rate limit exceeded', 'GitHub 接口限流(HTTP 403 rate limit),请稍后重试'],
    [403, 'forbidden', '此操作没有权限(HTTP 403)，请检查仓库访问权及授权范围；账号的其他功能可能仍可使用：forbidden'],
    [404, '', '对象不存在或无访问权(HTTP 404)'],
    [422, 'bad', 'GitHub 拒绝了请求参数(HTTP 422):bad'],
    [429, '', 'GitHub 接口限流(HTTP 429),请稍后重试'],
    [502, 'gateway', 'GitHub API 返回 HTTP 502:gateway'],
  ];
  for (const [status, body, message] of cases) {
    const runtime = createRuntime({ github: githubStatus(status, body) });
    const result = await runtime.tool('call_tool', { name: 'get_issue', args: { ...repo, issue_number: 1 } });
    assert.equal(result.message, message + '\n该操作参数:owner*:string, repo*:string(成对必填), issue_number*:int');
  }
  const runtime = createRuntime();
  assert.equal((await runtime.tool('call_tool', { name: 'get_issue', args: repo })).message,
    '需要 issue_number\n该操作参数:owner*:string, repo*:string(成对必填), issue_number*:int');
  assert.match((await runtime.tool('call_tool', { name: 'get_issue', args: {} })).message,
    /^repo 级操作必须显式传 owner 与 repo\(在 git 仓库里工作时,主 agent 可用 `git remote get-url origin` 推导后传入\)\n/);
  assert.equal((await runtime.tool('call_tool', {})).message, '需要 name(list_tools 可查)');
  assert.match((await runtime.tool('call_tool', { name: 'nope' })).message, /^未知操作:nope——用 list_tools 查目录\(类目:issues \/ pulls/);
  assert.match((await runtime.tool('list_tools', { category: 'nope' })).message, /^未知类目:nope\(可用:issues \/ pulls/);
  assert.equal((await runtime.tool('zzz')).message, '未知工具:zzz');

  const overview = (await runtime.tool('list_tools')).result;
  assert.equal(overview.hint, '传 category 看该类目下的操作明细;执行用 call_tool({name, args})。repo 级操作必须显式传 owner/repo。');
  assert.deepEqual(JSON.parse(JSON.stringify(overview.categories.reactions)), { count: 6, description: 'issue / 评论 / 行评 reaction' });
  const reactions = (await runtime.tool('list_tools', { category: 'reactions' })).result;
  assert.equal(reactions.hint, '执行用 call_tool({name, args});参数记法:* 必填,pp = per_page/page。');
  assert.deepEqual(JSON.parse(JSON.stringify(reactions.tools[0])), {
    name: 'list_issue_reactions',
    description: '列 issue 的 reaction(content 枚举:+1|-1|laugh|confused|heart|hooray|rocket|eyes)',
    params: 'owner*:string, repo*:string(成对必填), issue_number*:int, content?, per_page?:1-100, page?:int',
  });
  const repoTools = (await runtime.tool('list_tools', { category: 'repo' })).result.tools;
  assert.equal(repoTools.find((t) => t.name === 'create_or_update_file_contents').params,
    'owner*:string, repo*:string(成对必填), path*, message*, content*:base64, sha?(改文件必填), branch?, committer?:{name*,email*}, author?:{name*,email*}');
});

test('runtime copy and catalog fall back to English for unsupported or unavailable host locales', async () => {
  const variants = {
    unsupported: { locale: 'fr' },
    legacyTag: { locale: 'zh-TW' },
    notOk: { appContext: () => ({ ok: false }) },
    missingLocale: { appContext: () => ({ ok: true, context: {} }) },
    throws: { appContext: () => { throw new Error('host unavailable'); } },
    noRequestApi: { withoutRequest: true },
    hangs: { appContext: () => new Promise(() => {}), setTimeout: (fn) => { setImmediate(fn); return 1; } },
  };
  for (const [label, options] of Object.entries(variants)) {
    const runtime = createRuntime({ ...options, github: githubStatus(404) });
    const en = runtime.context.MESSAGES.en;
    const result = await runtime.tool('call_tool', { name: 'get_issue', args: { owner: 'o', repo: 'r', issue_number: 1 } });
    assert.equal(result.message, `${en.status404}\nParameters for this operation: owner*:string, repo*:string(required together), issue_number*:int`, label);
    const list = (await runtime.tool('list_tools', { category: 'issues' })).result;
    assert.equal(list.tools[0].description, runtime.context.OP_DESC.en.list_issues, label);
    assert.doesNotMatch(JSON.stringify(list), hanRe, label);
  }
});

test('English catalog covers every category and operation without Chinese', async () => {
  const runtime = createRuntime({ locale: 'en' });
  const overview = (await runtime.tool('list_tools')).result;
  assert.doesNotMatch(JSON.stringify(overview), hanRe);
  let total = 0;
  for (const category of Object.keys(overview.categories)) {
    const result = (await runtime.tool('list_tools', { category })).result;
    total += result.tools.length;
    const text = JSON.stringify(result);
    assert.doesNotMatch(text, hanRe, category);
    assert.doesNotMatch(text, /\{\{/, category);
  }
  assert.equal(total, 118);
});

for (const locale of ['ja', 'ko']) {
  test(`${locale} runtime copy and catalog are used and protocol values stay intact`, async () => {
    const runtime = createRuntime({ locale, github: githubStatus(422, 'Validation Failed') });
    const { MESSAGES, OP_DESC, CATEGORY_DESC, PARAM_NOTES } = runtime.context;
    const m = MESSAGES[locale];
    const failure = await runtime.tool('call_tool', { name: 'get_issue', args: { owner: 'o', repo: 'r', issue_number: 1 } });
    const params = `owner*:string, repo*:string(${PARAM_NOTES[locale].pairRequired}), issue_number*:int`;
    assert.equal(failure.message, m.withOperationParams
      .replace('{error}', m.status422.replace('{detail}', 'Validation Failed'))
      .replace('{params}', params));
    assert.match(failure.message, /422/);

    const missing = await runtime.tool('call_tool', { name: 'create_pull_request', args: { owner: 'o', repo: 'r' } });
    assert.ok(missing.message.startsWith(m.required.replace('{fields}', 'title / head / base')));

    const overview = (await runtime.tool('list_tools')).result;
    assert.equal(overview.hint, m.overviewHint);
    assert.equal(overview.categories.pulls.description, CATEGORY_DESC[locale].pulls);
    const pulls = (await runtime.tool('list_tools', { category: 'pulls' })).result;
    assert.equal(pulls.category, 'pulls');
    const merge = pulls.tools.find((t) => t.name === 'merge_pull_request');
    assert.equal(merge.description, OP_DESC[locale].merge_pull_request);
    assert.match(merge.params, /merge_method\?:merge\|squash\|rebase/);
    assert.ok(merge.params.includes(PARAM_NOTES[locale].headCheck));
    if (locale === 'ko') assert.doesNotMatch(JSON.stringify(pulls), hanRe);
    assert.equal((await runtime.tool('zzz')).message, m.unknownTool.replace('{tool}', 'zzz'));
  });
}

test('host-context-changed switches runtime copy without another app-context request', async () => {
  const runtime = createRuntime({ locale: 'zh-CN', github: githubStatus(404) });
  const args = { name: 'get_issue', args: { owner: 'o', repo: 'r', issue_number: 1 } };
  const { MESSAGES } = runtime.context;
  assert.match((await runtime.tool('call_tool', args)).message, /^对象不存在或无访问权/);
  assert.equal(runtime.appContextRequests.length, 1);
  for (const locale of ['ko', 'ja']) {
    await runtime.hostMessage({ type: 'host-context-changed', context: { region: 'global', locale } });
    assert.ok((await runtime.tool('call_tool', args)).message.startsWith(MESSAGES[locale].status404));
  }
  await runtime.hostMessage({ type: 'host-context-changed', context: { locale: 'xx' } });
  assert.ok((await runtime.tool('call_tool', args)).message.startsWith(MESSAGES.en.status404));
  await runtime.hostMessage({ type: 'host-context-changed', context: { locale: 'zh-CN' } });
  assert.equal((await runtime.tool('list_tools')).result.categories.gists.description, 'gist');
  await runtime.hostMessage({ type: 'host-context-changed' });
  assert.ok((await runtime.tool('call_tool', args)).message.startsWith(MESSAGES.en.status404));
  assert.equal(runtime.appContextRequests.length, 1);
});

test('a locale change that arrives during the app-context request wins over the stale reply', async () => {
  const pending = deferred();
  const runtime = createRuntime({ appContext: () => pending.promise });
  const listing = runtime.tool('zzz');
  await flushAsync();
  await runtime.hostMessage({ type: 'host-context-changed', context: { locale: 'ja' } });
  pending.resolve({ ok: true, context: { locale: 'zh-CN' } });
  const ja = runtime.context.MESSAGES.ja.unknownTool.replace('{tool}', 'zzz');
  assert.equal((await listing).message, ja);
  assert.equal((await runtime.tool('zzz')).message, ja);
});

test('concurrent tool calls share one app-context request and all use the host locale', async () => {
  const pending = deferred();
  const runtime = createRuntime({ appContext: () => pending.promise, github: githubStatus(401) });
  const calls = [1, 2, 3].map(() => runtime.tool('call_tool', { name: 'get_issue', args: { owner: 'o', repo: 'r', issue_number: 1 } }));
  await flushAsync();
  assert.equal(runtime.appContextRequests.length, 1);
  assert.equal(runtime.fetches.length, 0, 'no GitHub request before the locale is known');
  pending.resolve({ ok: true, context: { locale: 'ko' } });
  for (const result of await Promise.all(calls)) {
    assert.ok(result.message.startsWith(runtime.context.MESSAGES.ko.status401));
  }
});

test('a failed app-context lookup is retried on the next call instead of pinning English', async () => {
  let attempts = 0;
  const runtime = createRuntime({
    appContext: () => {
      attempts += 1;
      if (attempts === 1) throw new Error('host busy');
      return { ok: true, context: { locale: 'zh-CN' } };
    },
  });
  assert.equal((await runtime.tool('zzz')).message, 'Unknown tool: zzz');
  assert.equal((await runtime.tool('zzz')).message, '未知工具:zzz');
  assert.equal((await runtime.tool('zzz')).message, '未知工具:zzz');
  assert.equal(attempts, 2);
});

test('settings connection test reports in the host locale', async () => {
  for (const [locale, expectFail, expectOk] of [
    ['zh-CN', 'GitHub 连接测试失败:对象不存在或无访问权(HTTP 404)', '连接成功:@octocat'],
    ['ja', null, null],
  ]) {
    for (const status of [404, 200]) {
      const runtime = createRuntime({ locale, github: status === 200
        ? () => ({ ok: true, status: 200, body: JSON.stringify({ login: 'octocat' }), headers: {} })
        : githubStatus(404) });
      await runtime.channel.onmessage({ data: { type: 'test-connection', reqId: `r-${status}` } });
      await flushAsync();
      const m = runtime.context.MESSAGES[locale];
      const notify = runtime.sent.find((x) => x.type === 'notify');
      const result = runtime.channel.posted.find((x) => x.type === 'test-connection-result');
      if (status === 404) {
        assert.equal(result.ok, false);
        assert.equal(result.message, m.status404);
        assert.equal(notify.text, expectFail ?? m.testFailedNotify.replace('{detail}', m.status404));
        assert.equal(notify.tone, 'error');
      } else {
        assert.equal(result.login, 'octocat');
        assert.equal(notify.text, expectOk ?? m.testSucceededNotify.replace('{login}', 'octocat'));
      }
    }
  }
});

for (const locale of hostLocales) {
  test(`settings page renders ${locale} copy from /app-context`, async () => {
    const page = createSettings({ locale, saved: true, tail: 'abcd' });
    await flushAsync();
    const m = page.messages[locale];
    assert.equal(page.fetchCalls[0].url, '/app-context', 'locale is resolved before any copy is rendered');
    assert.equal(page.document.documentElement.lang, locale);
    assert.equal(page.copyNodes['data-i18n'].length, 44);
    for (const node of page.copyNodes['data-i18n']) {
      const key = node.getAttribute('data-i18n');
      if (key !== 'save') assert.equal(node.textContent, m[key], key);
    }
    assert.equal(page.copyNodes['data-i18n-title'].length, 3);
    for (const node of page.copyNodes['data-i18n-title']) {
      const key = node.getAttribute('data-i18n-title');
      assert.equal(node.getAttribute('title'), m[key], key);
    }
    assert.equal(page.copyNodes['data-i18n-placeholder'][0].getAttribute('placeholder'), m.tokenFormat);
    // A saved fallback token switches the input row to "replace".
    assert.equal(page.elements.get('save').textContent, m.replace);
    assert.equal(page.elements.get('token').placeholder, m.placeholderReplace);
    const fallbackRow = page.elements.get('fallback-account').children[0];
    assert.equal(fallbackRow.children[0].textContent, m.fallbackSaved);
    assert.equal(fallbackRow.children[1].textContent, m.tail.replace('{tail}', 'abcd'));
    const hostRow = page.elements.get('host-account').children[0];
    assert.equal(hostRow.children[0].textContent, m.hostNotConnected);
    assert.equal(hostRow.children[1].textContent, m.fallbackUsable);
    page.elements.get('save').listeners.click();
    assert.equal(page.elements.get('status').textContent, m.pasteFirst);
  });
}

test('settings page falls back to English for unknown, failed or malformed app-context', async () => {
  const variants = [
    () => ({ ok: true, json: async () => ({ ok: true, context: { locale: 'de' } }) }),
    () => ({ ok: false, json: async () => ({}) }),
    () => { throw new Error('offline'); },
    () => ({ ok: true, json: async () => null }),
  ];
  for (const appContext of variants) {
    const page = createSettings({ appContext, secretsFail: true });
    await flushAsync();
    assert.equal(page.document.documentElement.lang, 'en');
    assert.equal(page.elements.get('status').textContent, 'Could not load the status. Try again later.');
  }
});

test('settings.html ships no hardcoded copy before the host locale is known', () => {
  const body = settingsHtml.slice(settingsHtml.indexOf('<body>'));
  assert.doesNotMatch(body.replace(/<!--[\s\S]*?-->/g, ''), hanRe);
  assert.doesNotMatch(body, /\splaceholder="|\stitle="/);
});

/* ── PR card (pr_card) ───────────────────────────────────────────────── */

// Production entry: the plugin's tool-call and card-action handlers. The host renders the
// card HTML on desktop and projects only its text plus aria-label buttons on the phone,
// so the visible text and the actions handed to the task's agent are the contract.
const zhCopy = createRuntime().context.MESSAGES['zh-CN'];
const followWorkflow = {
  skill: 'pr', entry: 'skills/pr/SKILL.md', checker: 'skills/pr/scripts/pr-heartbeat-gate.mjs',
  read: zhCopy.prFollowWorkflowRead, on_manual_failure: zhCopy.prFollowWorkflowFallback,
};
const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));

function visibleText(html) {
  return html
    .replace(/<style>[\s\S]*?<\/style>/g, '')
    .replace(/<\/(?:div|p)>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function prGraphql({ owner = 'octo', repo = 'repo', number = 42, title = 'Built-in PR skill', ci = 'SUCCESS', threads = [], mergeState = 'CLEAN', merged = false, draft = false, state = merged ? 'MERGED' : 'OPEN', author = 'pr-author' } = {}) {
  return (request) => {
    assert.equal(request.url, 'https://api.github.com/graphql');
    assert.deepEqual(JSON.parse(request.body).variables, { owner, name: repo, number });
    return jsonResponse({ data: { repository: { pullRequest: {
      number, title, url: `https://github.com/${owner}/${repo}/pull/${number}`, state,
      author: { login: author }, isDraft: draft, merged, mergeStateStatus: mergeState, reviewDecision: null, baseRefName: 'main',
      commits: { nodes: [{ commit: { statusCheckRollup: ci ? { state: ci } : null } }] },
      reviewThreads: { nodes: threads.map((isResolved) => ({ isResolved })) },
    } } } });
  };
}

function createPrRuntime(options = {}) {
  let handler = null;
  const sent = [];
  const files = options.files ?? new Map();
  const agentRuns = [];
  let kv = options.kv ?? {};
  const cindy = {
    ...options.hostApi,
    ...(options.pickModel ? { pickModel: options.pickModel } : {}),
    async request() { return options.requestContext ? options.requestContext() : { ok: true, context: { locale: options.locale ?? 'zh-CN' } }; },
    onHostMessage(fn) { handler = fn; },
    async send(message) {
      sent.push(message);
      if (message.type === 'card-update' && options.refuseCards === 'receipt') return { ok: false };
      if (message.type === 'card-update' && options.refuseCards) throw new Error('card refused');
      if (message.type !== 'fs-request') return { ok: true };
      assert.equal(message.root, 'data');
      if (message.op === 'write' && (typeof options.failWrites === 'function' ? options.failWrites() : options.failWrites)) return { ok: false, errorCode: 'IO_ERROR', message: 'disk full' };
      if (message.op === 'write') { files.set(message.path, message.content); return { ok: true, op: 'write', path: message.path }; }
      if (message.op === 'read') {
        if (typeof options.failReads === 'function' ? options.failReads(message.path) : options.failReads) {
          return { ok: false, errorCode: 'IO_ERROR', message: 'read error' };
        }
        return files.has(message.path)
          ? { ok: true, op: 'read', path: message.path, content: files.get(message.path) }
          : { ok: false, errorCode: 'NOT_FOUND', message: 'missing' };
      }
      if (message.op === 'list') {
        const entries = [...files.keys()].filter((p) => p.startsWith(`${message.path}/`)).map((p, idx) => (
          options.realStatMeta
            ? { path: p, bytes: Buffer.byteLength(files.get(p) || ''), mtime: (options.fileMtimes?.get(p) ?? (1_700_000_000_000 + idx)) }
            : { path: p, bytes: 1, mtime: idx }
        ));
        return { ok: true, op: 'list', entries, ...(options.listTruncated ? { truncated: true } : {}) };
      }
      if (message.op === 'delete') return { ok: true, op: 'delete', path: message.path, existed: files.delete(message.path) };
      throw new Error(`unexpected fs op ${message.op}`);
    },
    async fetch(request) {
      if (options.github) return options.github(request);
      throw new Error(`unexpected GitHub request ${request.url}`);
    },
    agent: {
      async run(request) {
        agentRuns.push(JSON.parse(JSON.stringify(request)));
        return options.agentRun ? options.agentRun(request) : { ok: true, sessionId: 's1', mode: 'continue', disposition: 'resumed' };
      },
    },
  };
  const context = createContext({
    cindy,
    BroadcastChannel: options.BroadcastChannel ?? class { postMessage() {} },
    fetch: async (url, init = {}) => {
      if (options.preferences && url === '/kv') return options.preferences(url, init);
      if (String(url).startsWith('/agent-models') && (options.agentModels || options.agentModelGroups)) {
        const device = new URL(url, 'http://plugin').searchParams.get('agent_device_id');
        const models = typeof options.agentModels === 'function' ? options.agentModels(device) : (options.agentModels ?? []);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            models,
            ...(device
              ? { agentDeviceId: device }
              : {
                  locations: options.agentLocations ?? [],
                  ...(options.agentModelGroups ? { modelGroups: options.agentModelGroups } : {}),
                }),
          }),
        };
      }
      assert.equal(url, '/kv');
      if (options.kvFails && init.method !== 'PUT') return { ok: false, status: 500, json: async () => ({}) };
      if (init.method === 'PUT') { kv = JSON.parse(init.body); return { ok: true, status: 204 }; }
      return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(kv)) };
    },
    Date: options.now ? class extends Date { static now() { return options.now(); } } : Date,
    setTimeout(fn, delay) {
      if (options.onTimer) return options.onTimer(fn, delay);
      return delay >= 300_000 ? 0 : setTimeout(fn, delay);
    },
    clearTimeout(id) { if (!options.onTimer) clearTimeout(id); },
    URL,
    encodeURIComponent,
  });
  new Script(githubSource, { filename: 'cindy-github/main.js' }).runInContext(context);
  let seq = options.files ? 100 : 0;
  const cards = (callId) => sent.filter((m) => m.type === 'card-update' && m.callId === callId);
  return {
    context,
    files,
    agentRuns,
    sent,
    get kv() { return kv; },
    notices: () => sent.filter((m) => m.type === 'notify'),
    cards,
    lastCard: (callId) => cards(callId).at(-1),
    setGithub(github) { options.github = github; },
    contextChanged: (context) => handler({ type: 'host-context-changed', context }),
    async tool(args, tool = 'pr_card') {
      const callId = `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
      await handler({ type: 'tool-call', tool, callId, args: tool === 'pr_card' ? { session_context: { session_id: 's1' }, ...args } : args });
      const reply = sent.filter((m) => m.type === 'tool-result' && m.callId === callId).at(-1);
      return { callId, reply: JSON.parse(JSON.stringify(reply)) };
    },
    click: (callId, actionId, extra = {}) => handler({
      type: 'event', name: 'card-action', callId, actionId, spawnCallId: `${callId}::sp1`, ts: 1,
      sessionId: 's1', userActionToken: 'token-1', ...extra,
    }),
  };
}

function mergeablePrRuntime(options = {}) {
  const pr = {
    id: 'PR_node', number: 42, title: 'Mergeable PR', url: 'https://example.test/octo/repo/pull/42',
    state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    headRefOid: 'a'.repeat(40), baseRefName: 'main', mergeQueue: null, mergeQueueEntry: null,
    baseRef: { name: 'main', branchProtectionRule: null, rules: { nodes: [], pageInfo: { hasNextPage: false } } },
  };
  const repository = { id: 'REPO_node', viewerPermission: 'WRITE', viewerDefaultMergeMethod: 'SQUASH',
    mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, pullRequest: pr };
  const viewer = { id: 'VIEWER_node', login: 'dash' };
  const rulesets = new Map();
  const writes = [];
  const enqueueWrites = [];
  let outcome = 'merged';
  let enqueueOutcome = 'enqueued';
  const runtime = createPrRuntime({
    ...options,
    github(request) {
      if (request.method === 'PUT') {
        assert.equal(request.url, 'https://api.github.com/repos/octo/repo/pulls/42/merge');
        writes.push(JSON.parse(request.body));
        if (outcome === 'unknown') return { ok: false, message: 'connection lost' };
        if (outcome === 'conflict') return jsonResponse({ message: 'Head changed' }, 409);
        pr.state = 'MERGED';
        pr.merged = true;
        return jsonResponse({ merged: true });
      }
      const rulesetMatch = /^https:\/\/api\.github\.com\/repos\/octo\/repo\/rulesets\/(\d+)$/.exec(request.url);
      if (rulesetMatch) {
        const entry = rulesets.get(Number(rulesetMatch[1]));
        if (!entry) return jsonResponse({ message: 'Not Found' }, 404);
        return typeof entry === 'function' ? entry(request) : jsonResponse(entry);
      }
      assert.equal(request.url, 'https://api.github.com/graphql');
      const { query, variables } = JSON.parse(request.body);
      if (query.includes('enqueuePullRequest')) {
        enqueueWrites.push(variables);
        if (enqueueOutcome === 'unknown') return { ok: false, message: 'connection lost' };
        if (enqueueOutcome === 'rejected') {
          return jsonResponse({
            data: { enqueuePullRequest: null },
            errors: [{ type: 'UNPROCESSABLE', message: 'Pull request cannot be enqueued' }],
          });
        }
        pr.mergeQueueEntry = { id: 'MQE_node', state: 'AWAITING_CHECKS' };
        return jsonResponse({
          data: { enqueuePullRequest: { mergeQueueEntry: { id: 'MQE_node', state: 'AWAITING_CHECKS', position: 1 } } },
        });
      }
      assert.deepEqual(variables, { owner: 'octo', name: 'repo', number: 42 });
      return jsonResponse({ data: query.includes('viewerDefaultMergeMethod') ? { viewer, repository } : { repository: { pullRequest: pr } } });
    },
  });
  return {
    ...runtime,
    get kv() { return runtime.kv; },
    pr,
    repository,
    viewer,
    rulesets,
    writes,
    enqueueWrites,
    setOutcome(value) { outcome = value; },
    setEnqueueOutcome(value) { enqueueOutcome = value; },
  };
}

test('the PR merge button requires a clean direct merge and write permission on the base branch', async () => {
  let now = 1_760_000_000_000;
  const runtime = mergeablePrRuntime({ now: () => now });
  runtime.repository.viewerPermission = 'READ';
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '42' })).reply.result.card_id;
  const button = /data-ghost-action="pr:merge"/;
  const dormant = /data-ghost-pr-merge-ready="octo\/repo#42"/;
  assert.doesNotMatch(runtime.lastCard(cardId).html, button);
  assert.doesNotMatch(runtime.lastCard(cardId).html, dormant);
  // Advance past negative policy TTL when simulating permission grant on GitHub.
  now += 6 * 60_000;
  runtime.repository.viewerPermission = 'WRITE';
  await runtime.tool({ card_id: cardId });
  assert.match(runtime.lastCard(cardId).html, button);
  assert.match(runtime.lastCard(cardId).html, dormant);
  // Not yet CLEAN (e.g. CI still running) keeps the active button off immediately without waiting for policy TTL,
  // while leaving a dormant merge-ready slot for newer hosts and keeping older hosts and mobile hidden.
  runtime.pr.mergeStateStatus = 'BLOCKED';
  await runtime.tool({ card_id: cardId });
  assert.doesNotMatch(runtime.lastCard(cardId).html, button);
  assert.match(runtime.lastCard(cardId).html, /data-ghost-pr-merge-ready="octo\/repo#42" data-ghost-pr-merge-action="pr:merge"/);
  assert.match(runtime.lastCard(cardId).html, /data-ghost-pr-merge-ready="octo\/repo#42"[^>]*style="display:none;/);
  runtime.pr.mergeStateStatus = 'CLEAN';
  // Hard blockers and non-bypassable rules emit neither an active nor a dormant button.
  for (const changes of [
    { isDraft: true }, { state: 'CLOSED' },
    { mergeQueueEntry: { id: 'MQE_1', state: 'AWAITING_CHECKS' } },
    { mergeQueue: {} },
    { baseRef: { ...runtime.pr.baseRef, rules: { nodes: [{ type: 'MERGE_QUEUE' }], pageInfo: { hasNextPage: false } } } },
    { baseRef: { ...runtime.pr.baseRef, rules: { nodes: [{ type: 'MERGE_QUEUE_LOCKED_REF' }], pageInfo: { hasNextPage: false } } } },
    { baseRef: { ...runtime.pr.baseRef, branchProtectionRule: { restrictsPushes: true, lockBranch: false } } },
    { baseRef: { ...runtime.pr.baseRef, rules: { nodes: [{ type: 'UPDATE' }], pageInfo: { hasNextPage: false } } } },
    { baseRef: { ...runtime.pr.baseRef, rules: { nodes: [{ type: 'LOCK_BRANCH' }], pageInfo: { hasNextPage: false } } } },
  ]) {
    now += 6 * 60_000;
    const original = Object.fromEntries(Object.keys(changes).map((key) => [key, runtime.pr[key]]));
    Object.assign(runtime.pr, changes);
    await runtime.tool({ card_id: cardId });
    assert.doesNotMatch(runtime.lastCard(cardId).html, button);
    assert.doesNotMatch(runtime.lastCard(cardId).html, dormant);
    Object.assign(runtime.pr, original);
  }
  assert.equal(runtime.writes.length, 0);
});

test('an UPDATE ruleset allows the PR merge button only when the current account can bypass it', async () => {
  let now = 1_760_000_000_000;
  const runtime = mergeablePrRuntime({ now: () => now });
  runtime.pr.baseRef = {
    name: 'main',
    branchProtectionRule: null,
    rules: { nodes: [{ type: 'UPDATE', repositoryRuleset: { databaseId: 26112310 } }], pageInfo: { hasNextPage: false } },
  };
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '42' })).reply.result.card_id;
  // Ruleset lookup 404 fails closed.
  assert.doesNotMatch(runtime.lastCard(cardId).html, /data-ghost-pr-merge-ready=/);
  for (const bypass of ['never', null, 'unknown']) {
    now += 6 * 60_000;
    runtime.rulesets.set(26112310, { id: 26112310, current_user_can_bypass: bypass });
    await runtime.tool({ card_id: cardId });
    assert.doesNotMatch(runtime.lastCard(cardId).html, /data-ghost-action="pr:merge"/);
    assert.doesNotMatch(runtime.lastCard(cardId).html, /data-ghost-pr-merge-ready=/);
  }
  for (const bypass of ['exempt', 'always', 'pull_requests_only']) {
    now += 6 * 60_000;
    runtime.rulesets.set(26112310, { id: 26112310, current_user_can_bypass: bypass });
    await runtime.tool({ card_id: cardId });
    assert.match(runtime.lastCard(cardId).html, /data-ghost-action="pr:merge"/);
  }
  assert.equal(runtime.writes.length, 0);
});

test('clicking a host-revealed dormant PR merge button verifies live status before confirming', async () => {
  const runtime = mergeablePrRuntime();
  runtime.pr.mergeStateStatus = 'UNSTABLE';
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '42' })).reply.result.card_id;
  assert.doesNotMatch(runtime.lastCard(cardId).html, /data-ghost-action="pr:merge"/);
  assert.match(runtime.lastCard(cardId).html, /data-ghost-pr-merge-action="pr:merge"/);
  // Stale host reveal while GitHub is still not CLEAN refuses to confirm.
  await runtime.click(cardId, 'pr:merge');
  assert.ok(visibleText(runtime.lastCard(cardId).html).includes(zhCopy.prMergeChanged));
  assert.doesNotMatch(runtime.lastCard(cardId).html, /data-ghost-action="pr:merge-confirm:/);
  // Once CI finishes on GitHub (CLEAN), clicking the revealed button refreshes and opens confirmation.
  runtime.pr.mergeStateStatus = 'CLEAN';
  runtime.pr.headRefOid = 'c'.repeat(40);
  await runtime.click(cardId, 'pr:merge');
  const confirmation = runtime.lastCard(cardId).html;
  assert.match(confirmation, /data-ghost-action="pr:merge-confirm:1" aria-label="确认合并"/);
  assert.ok(visibleText(confirmation).includes('将提交 cccccccccccc 合并到 main？ · 压缩合并'));
  await runtime.click(cardId, 'pr:merge-confirm:1');
  assert.deepEqual(runtime.writes, [{ sha: 'c'.repeat(40), merge_method: 'squash' }]);
});

test('clicking after a new commit refreshes a previously cached merge target before confirmation', async () => {
  const runtime = mergeablePrRuntime();
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '42' })).reply.result.card_id;
  runtime.pr.headRefOid = 'b'.repeat(40);
  await runtime.click(cardId, 'pr:merge');
  const confirmation = runtime.lastCard(cardId).html;
  assert.match(confirmation, /data-ghost-action="pr:merge-confirm:1" aria-label="确认合并"/);
  assert.ok(visibleText(confirmation).includes('将提交 bbbbbbbbbbbb 合并到 main？ · 压缩合并'));
  assert.doesNotMatch(confirmation, /aaaaaaaaaaaa/);
  await runtime.click(cardId, 'pr:merge-confirm:1');
  assert.deepEqual(runtime.writes, [{ sha: 'b'.repeat(40), merge_method: 'squash' }]);
});

test('the PR merge confirmation is unique, checks the expected head and uses an allowed method', async () => {
  const runtime = mergeablePrRuntime();
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '42' })).reply.result.card_id;
  await runtime.click(cardId, 'pr:merge');
  const confirmation = runtime.lastCard(cardId).html;
  assert.match(confirmation, /data-ghost-action="pr:merge-confirm:1" aria-label="确认合并"/);
  assert.ok(visibleText(confirmation).includes('将提交 aaaaaaaaaaaa 合并到 main？ · 压缩合并'));
  assert.equal(runtime.writes.length, 0);
  await runtime.click(cardId, 'pr:merge-cancel:1');
  await runtime.click(cardId, 'pr:merge');
  await runtime.click(cardId, 'pr:merge-confirm:1');
  await runtime.click(cardId, 'pr:merge-confirm:2', { userActionToken: undefined });
  assert.equal(runtime.writes.length, 0);
  await Promise.all([runtime.click(cardId, 'pr:merge-confirm:2'), runtime.click(cardId, 'pr:merge-confirm:2')]);
  assert.deepEqual(runtime.writes, [{ sha: runtime.pr.headRefOid, merge_method: 'squash' }]);
  assert.match(runtime.lastCard(cardId).html, /data-ghost-task-archive-state="merged"/);
  assert.doesNotMatch(runtime.lastCard(cardId).html, /data-ghost-action="pr:merge/);
  assert.equal(runtime.agentRuns.length, 0);
});

test('the PR merge confirmation is invalidated by a changed commit, base, account or permission', async () => {
  for (const change of [
    (runtime) => { runtime.pr.headRefOid = 'b'.repeat(40); },
    (runtime) => { runtime.pr.baseRef.name = runtime.pr.baseRefName = 'release'; },
    (runtime) => { runtime.viewer.id = 'DIFFERENT_viewer'; },
    (runtime) => { runtime.repository.viewerPermission = 'READ'; },
  ]) {
    const runtime = mergeablePrRuntime();
    const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '42' })).reply.result.card_id;
    await runtime.click(cardId, 'pr:merge');
    change(runtime);
    await runtime.click(cardId, 'pr:merge-confirm:1');
    assert.equal(runtime.writes.length, 0);
    assert.ok(visibleText(runtime.lastCard(cardId).html).includes(zhCopy.prMergeChanged));
  }
});

test('the PR merge card distinguishes definitive refusal from a lost receipt', async () => {
  for (const outcome of ['conflict', 'unknown']) {
    const runtime = mergeablePrRuntime();
    const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '42' })).reply.result.card_id;
    runtime.setOutcome(outcome);
    await runtime.click(cardId, 'pr:merge');
    await runtime.click(cardId, 'pr:merge-confirm:1');
    const expected = outcome === 'conflict' ? zhCopy.prMergeRejected : zhCopy.prMergeUnknown;
    assert.ok(visibleText(runtime.lastCard(cardId).html).includes(expected));
    assert.doesNotMatch(runtime.lastCard(cardId).html, /data-ghost-action="pr:merge"/);
    if (outcome === 'unknown') {
      await runtime.click(cardId, 'pr:merge-recheck');
      assert.ok(visibleText(runtime.lastCard(cardId).html).includes(expected));
      runtime.pr.state = 'MERGED';
      runtime.pr.merged = true;
      await runtime.click(cardId, 'pr:merge-recheck');
      assert.match(runtime.lastCard(cardId).html, /data-ghost-task-archive-state="merged"/);
    }
    assert.equal(runtime.writes.length, 1);
  }
});

test('the PR merge card supports GitHub Merge Queue enqueue, status display, rejection and uncertain recheck', async () => {
  // 1. Clean Merge Queue PR: confirms with "加入合并队列", calls enqueuePullRequest, shows "已在合并队列中".
  const runtime = mergeablePrRuntime();
  runtime.repository.mergeCommitAllowed = false;
  runtime.repository.squashMergeAllowed = false;
  runtime.repository.rebaseMergeAllowed = false;
  runtime.pr.mergeQueue = { id: 'MQ_1' };
  runtime.pr.baseRef = {
    name: 'main',
    branchProtectionRule: null,
    rules: { nodes: [{ type: 'MERGE_QUEUE' }], pageInfo: { hasNextPage: false } },
  };
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '42' })).reply.result.card_id;
  assert.match(runtime.lastCard(cardId).html, /data-ghost-action="pr:merge"/);

  // Non-CLEAN Merge Queue PR keeps dormant slot until CLEAN.
  runtime.pr.mergeStateStatus = 'BLOCKED';
  await runtime.tool({ card_id: cardId });
  assert.doesNotMatch(runtime.lastCard(cardId).html, /data-ghost-action="pr:merge"/);
  assert.match(runtime.lastCard(cardId).html, /data-ghost-pr-merge-action="pr:merge"/);

  // Back to CLEAN -> click merge -> confirmation shows "加入合并队列" -> confirm enqueues via GraphQL.
  runtime.pr.mergeStateStatus = 'CLEAN';
  await runtime.tool({ card_id: cardId });
  await runtime.click(cardId, 'pr:merge');
  const confirmHtml = runtime.lastCard(cardId).html;
  assert.match(confirmHtml, /data-ghost-action="pr:merge-confirm:1" aria-label="确认合并"/);
  assert.ok(visibleText(confirmHtml).includes(`将提交 aaaaaaaaaaaa 合并到 main？ · ${zhCopy.prMergeMethod_merge_queue}`));
  await runtime.click(cardId, 'pr:merge-confirm:1');
  assert.equal(runtime.writes.length, 0);
  assert.deepEqual(runtime.enqueueWrites, [{ pullRequestId: 'PR_node', expectedHeadOid: 'a'.repeat(40) }]);
  const queuedHtml = runtime.lastCard(cardId).html;
  assert.doesNotMatch(queuedHtml, /data-ghost-action="pr:merge"/);
  assert.ok(visibleText(queuedHtml).includes(zhCopy.prMergeQueued));

  // 2. Definitive GraphQL rejection vs ambiguous network drop + recheck recovery.
  for (const outcome of ['rejected', 'unknown']) {
    const rt = mergeablePrRuntime();
    rt.pr.mergeQueue = { id: 'MQ_1' };
    rt.pr.baseRef = {
      name: 'main',
      branchProtectionRule: null,
      rules: { nodes: [{ type: 'MERGE_QUEUE' }], pageInfo: { hasNextPage: false } },
    };
    rt.setEnqueueOutcome(outcome);
    const id = (await rt.tool({ repo: 'octo/repo', pr: '42' })).reply.result.card_id;
    await rt.click(id, 'pr:merge');
    await rt.click(id, 'pr:merge-confirm:1');
    const expected = outcome === 'rejected' ? zhCopy.prMergeRejected : zhCopy.prMergeUnknown;
    assert.ok(visibleText(rt.lastCard(id).html).includes(expected));
    assert.doesNotMatch(rt.lastCard(id).html, /data-ghost-action="pr:merge"/);
    if (outcome === 'unknown') {
      await rt.click(id, 'pr:merge-recheck');
      assert.ok(visibleText(rt.lastCard(id).html).includes(zhCopy.prMergeUnknown));
      rt.pr.mergeQueueEntry = { id: 'MQE_recovered', state: 'AWAITING_CHECKS' };
      await rt.click(id, 'pr:merge-recheck');
      const recoveredHtml = rt.lastCard(id).html;
      assert.ok(visibleText(recoveredHtml).includes(zhCopy.prMergeQueued));
      assert.ok(!visibleText(recoveredHtml).includes(zhCopy.prMergeUnknown));
    }
    assert.equal(rt.enqueueWrites.length, 1);
  }
});

test('pr_card asks first, hands the click to the task agent, then updates the same card with the PR', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const ask = await runtime.tool({
    repo: 'octo/repo', head: 'feat/pr-card', base: 'main', commits: 3,
    files: [{ path: 'cindy-github/main.js', additions: 900, deletions: 2 }, { path: 'cindy-github/ghost.json', additions: 70 }],
  });
  const cardId = ask.reply.result.card_id;
  assert.equal(cardId, ask.callId);
  assert.deepEqual(ask.reply.result, {
    card_id: cardId, stage: 'ask', settings: { auto_rename: false, auto_follow: false, ci_retry_repush: false }, next: zhCopy.prNextAsk,
    follow_workflow: followWorkflow,
  });
  const askCard = runtime.lastCard(cardId);
  assert.equal(askCard.state, 'done');
  assert.equal(askCard.sourceCallId, undefined);
  // Button labels live in aria-label, so the phone's text projection is just the question.
  assert.deepEqual(visibleText(askCard.html), [zhCopy.prAskTitle, 'octo/repo', 'feat/pr-card → main · 3 个提交 · 2 个文件']);
  // The primary marker lets the phone draw this one as the main button.
  // The processing text lets a newer host keep the button busy until the plugin answers.
  assert.match(askCard.html, /<button data-ghost-action="pr:publish" aria-label="发 PR" data-ghost-primary data-ghost-pending-label="提交中…" style="[^"]*"><\/button>/);

  await runtime.click(cardId, 'pr:publish');
  assert.deepEqual(runtime.agentRuns, [{
    mode: 'continue',
    userActionToken: 'token-1',
    promptTemplate: '[UI_ACTION_TRIGGER]{{user_message}}\n{{event_json}}',
    userMessage: zhCopy.prClickPublish,
    event: {
      card_id: cardId, action: 'publish', repo: 'octo/repo', head: 'feat/pr-card', base: 'main',
      settings: { auto_rename: false, auto_follow: false, ci_retry_repush: false },
      follow_workflow: followWorkflow,
    },
  }]);
  assert.deepEqual(visibleText(runtime.lastCard(cardId).html), [
    zhCopy.prPublishingTitle, zhCopy.prPublishingMeta, 'feat/pr-card → main · 3 个提交 · 2 个文件',
  ]);
  // While the agent publishes, the card stays live so the host plays its spinner.
  assert.equal(runtime.lastCard(cardId).state, 'working');

  const opened = await runtime.tool({ card_id: cardId, pr: 'https://github.com/octo/repo/pull/42' });
  assert.equal(opened.reply.result.stage, 'open');
  assert.deepEqual(opened.reply.result.pr, {
    number: 42, title: 'Built-in PR skill', url: 'https://github.com/octo/repo/pull/42', state: 'open', draft: false,
  });
  assert.equal(opened.reply.result.todo, undefined);
  // The later call updates the original card in place instead of adding a second one.
  assert.equal(runtime.cards(opened.callId).length, 0);
  const update = runtime.lastCard(cardId);
  assert.equal(update.sourceCallId, opened.callId);
  assert.equal(update.state, 'done');
  assert.deepEqual(visibleText(update.html), [
    '#42 Built-in PR skill', `octo/repo · ${zhCopy.prStateOpen}`, 'feat/pr-card → main · 3 个提交 · 2 个文件',
  ]);
  assert.match(update.html, /<a href="https:\/\/github\.com\/octo\/repo\/pull\/42">/);
  // Every stage asks the host for the changed-files card's slot and width, so it never jumps or resizes.
  for (const html of [askCard.html, update.html]) assert.match(html, /<div data-ghost-placement="turn-end" data-ghost-width="full" style=/);
});

test('to_latest moves the card to the current call and leaves one line where it was', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const first = await runtime.tool({ repo: 'octo/repo', pr: 'https://github.com/octo/repo/pull/42', following: true });
  const cardId = first.reply.result.card_id;

  const moved = await runtime.tool({ card_id: cardId, pr: 42, to_latest: true });
  // card_id stays the same, so the schedule prompt keeps working.
  assert.equal(moved.reply.result.card_id, cardId);
  const stub = runtime.lastCard(cardId);
  assert.equal(stub.sourceCallId, moved.callId);
  // Cindy hides the old place; versions that do not know supersededBy show the one-line stub instead.
  assert.equal(stub.supersededBy, moved.callId);
  assert.deepEqual(visibleText(stub.html), [`#42 Built-in PR skill · ${zhCopy.prMovedBelow}`]);
  assert.doesNotMatch(stub.html, /data-ghost-action/);
  const latest = runtime.lastCard(moved.callId);
  assert.equal(latest.sourceCallId, undefined);
  assert.equal(visibleText(latest.html)[0], '#42 Built-in PR skill');

  // A click on the new place finds the card through the alias and redraws it there.
  await runtime.click(moved.callId, 'pr:stop');
  assert.equal(runtime.agentRuns.at(-1).event.card_id, cardId);
  assert.equal(runtime.agentRuns.at(-1).event.action, 'pause');
  assert.equal(runtime.cards(cardId).length, 2);
  assert.equal(runtime.lastCard(moved.callId).state, 'working');

  // A later refresh without to_latest updates the new place in place.
  const refresh = await runtime.tool({ card_id: cardId, paused_schedule_id: 'existing-schedule' });
  assert.equal(refresh.reply.result.follow_state, 'paused');
  assert.equal(runtime.cards(refresh.callId).length, 0);
  assert.equal(runtime.lastCard(moved.callId).sourceCallId, refresh.callId);
  assert.match(runtime.lastCard(moved.callId).html, /data-ghost-action="pr:resume"/);

  // The stub is left alone, and the new place's id also finds the card.
  assert.equal(runtime.cards(cardId).length, 2);
  assert.equal((await runtime.tool({ card_id: moved.callId })).reply.result.card_id, cardId);
});

test('to_latest also moves a card that is still asking, with the new change summary', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const cardId = (await runtime.tool({ repo: 'octo/repo', head: 'feat/pr-card', base: 'main', commits: 2, files_total: 4 })).reply.result.card_id;

  // More commits landed after the first ask: the same card moves under the new reply.
  const moved = await runtime.tool({ card_id: cardId, commits: 3, files_total: 6, to_latest: true });
  assert.equal(moved.reply.result.card_id, cardId);
  assert.equal(moved.reply.result.stage, 'ask');
  const stub = runtime.lastCard(cardId);
  assert.deepEqual(visibleText(stub.html), [`octo/repo · ${zhCopy.prMovedBelow}`]);
  assert.doesNotMatch(stub.html, /data-ghost-action/);
  const latest = runtime.lastCard(moved.callId);
  assert.deepEqual(visibleText(latest.html), [zhCopy.prAskTitle, 'octo/repo', 'feat/pr-card → main · 3 个提交 · 6 个文件']);
  assert.match(latest.html, /data-ghost-action="pr:publish"/);

  // Open PR on the new place reaches the agent with the original card_id.
  await runtime.click(moved.callId, 'pr:publish');
  assert.equal(runtime.agentRuns.at(-1).event.card_id, cardId);
  assert.equal(runtime.agentRuns.at(-1).event.action, 'publish');
  assert.equal(runtime.lastCard(moved.callId).state, 'working');
});

test('card settings persist in /kv and become one-time todos once the PR exists', async () => {
  const runtime = createPrRuntime({ github: prGraphql({ number: 7, title: 'Fix login', ci: 'PENDING', threads: [false, true], mergeState: 'BLOCKED' }), kv: { unrelated: 1 } });
  const cardId = (await runtime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' })).reply.result.card_id;
  await runtime.click(cardId, 'prui:settings');
  await runtime.click(cardId, 'prset:scope:global');
  await runtime.click(cardId, 'prset:follow');
  assert.deepEqual(runtime.kv, { unrelated: 1, prCard: { autoRename: false, autoFollow: true } });
  // The toggle state lets the phone draw a native switch.
  assert.match(runtime.lastCard(cardId).html, /data-ghost-action="prset:follow" data-ghost-toggle="on" aria-label="关闭「发完自动跟进」"/);
  assert.equal(runtime.agentRuns.length, 0);

  // A bare number resolves against the repository recorded on the card.
  const opened = await runtime.tool({ card_id: cardId, pr: '7' });
  const url = 'https://github.com/octo/repo/pull/7';
  assert.deepEqual(opened.reply.result.settings, { auto_rename: false, auto_follow: true, ci_retry_repush: false });
  assert.deepEqual(opened.reply.result.todo, [fill(zhCopy.prTodoFollow, { url })]);
  assert.equal(opened.reply.result.next, zhCopy.prNextApply);
  assert.equal((await runtime.tool({ card_id: cardId })).reply.result.todo, undefined);

  await runtime.click(cardId, 'pr:follow');
  assert.equal(runtime.agentRuns.length, 0); // the auto-follow todo already reserved this start
  assert.ok(visibleText(runtime.lastCard(cardId).html).includes(zhCopy.prFollowStarting));

  await runtime.tool({ card_id: cardId, following: true });
  const lines = visibleText(runtime.lastCard(cardId).html);
  // Following is shown once, by the live indicator in the footer.
  assert.equal(lines[1], 'octo/repo');
  assert.equal(lines.filter((line) => line === zhCopy.prStateFollowing).length, 1);
  for (const text of [zhCopy.prCiRunning, fill(zhCopy.prThreadsOpen, { count: 1 }), zhCopy.prMergeWaiting]) assert.ok(lines.includes(text), text);
  // Parts that only hold while the PR is open carry the slot key, so the host can hide them once it sees a merge.
  const openOnly = runtime.lastCard(cardId).html.match(/<(\w+)[^>]*data-ghost-pr-open-only="octo\/repo#7"/g) ?? [];
  // Settings stay accessible after an external merge; only active PR actions are open-only.
  assert.deepEqual(openOnly.map((tag) => tag.match(/^<(\w+)/)[1]), ['div']);

  runtime.setGithub(prGraphql({ number: 7, title: 'Fix login', merged: true }));
  const merged = await runtime.tool({ card_id: cardId });
  assert.equal(merged.reply.result.stage, 'merged');
  assert.doesNotMatch(runtime.lastCard(cardId).html, /data-ghost-pr-open-only/);
  assert.deepEqual(visibleText(runtime.lastCard(cardId).html).slice(0, 3), [
    '#7 Fix login', `octo/repo · ${zhCopy.prStateMerged}`, 'fix/login → main',
  ]);
});

test('PR card only shows ready when checks pass and review threads are closed', async () => {
  // CLEAN mergeState must not display green "Ready to merge" while optional checks (e.g. Bugbot) are pending or review threads are open.
  for (const [label, opts] of [
    ['pending optional check', { number: 8, mergeState: 'CLEAN', ci: 'PENDING', threads: [] }],
    ['open review thread', { number: 9, mergeState: 'CLEAN', ci: 'SUCCESS', threads: [false, false] }],
  ]) {
    const rt = createPrRuntime({ github: prGraphql({ title: label, ...opts }) });
    const res = await rt.tool({ repo: 'octo/repo', pr: String(opts.number), following: true });
    const cardLines = visibleText(rt.lastCard(res.reply.result.card_id).html);
    assert.equal(cardLines.includes(zhCopy.prMergeReady), false, `${label} must not show Ready to merge`);
    assert.equal(cardLines.includes(zhCopy.prMergeWaiting), true, `${label} should show Waiting to merge`);
  }
  const greenRt = createPrRuntime({ github: prGraphql({ number: 10, title: 'All green', mergeState: 'CLEAN', ci: 'SUCCESS', threads: [] }) });
  const greenRes = await greenRt.tool({ repo: 'octo/repo', pr: '10', following: true });
  assert.equal(visibleText(greenRt.lastCard(greenRes.reply.result.card_id).html).includes(zhCopy.prMergeReady), true);
});

// Rule (2026-12-05): the PR card shares the Actions card layout: a status icon before the title (no tile),
// the state area under the header, and a footer with the follow-up state on the left and at most one main
// button on the right. Following and its stop stay in one open-only group, which the title-bar PR popover
// projects; a card with nothing left to do has no footer.
test('PR card uses the Actions layout with one main button and following in one group', async () => {
  const primaries = (html) => (html.match(/data-ghost-primary/g) || []).length;
  const ask = createPrRuntime({ github: prGraphql() });
  const askId = (await ask.tool({ repo: 'octo/repo', head: 'fix/a', base: 'main', commits: 1, files: [{ path: 'a.js', additions: 1 }] })).reply.result.card_id;
  const askHtml = ask.lastCard(askId).html;
  assert.equal(primaries(askHtml), 1);
  assert.match(askHtml, /<div style="--pr-ic:1;display:grid;[^"]*width:20px;height:20px/);
  assert.doesNotMatch(askHtml, /width:36px;height:36px/);

  const open = createPrRuntime({ github: prGraphql({ number: 7, title: 'Fix login' }) });
  const openId = (await open.tool({ repo: 'octo/repo', pr: '7' })).reply.result.card_id;
  const openHtml = open.lastCard(openId).html;
  // Nothing else to do: following is the main step.
  assert.match(openHtml, /data-ghost-action="pr:follow" aria-label="[^"]+" data-ghost-primary/);
  assert.equal(primaries(openHtml), 1);
  assert.match(openHtml, /<\/a><\/span><span[^>]*><span data-ghost-icon="external-link"/);

  const following = createPrRuntime({ github: prGraphql({ number: 7, title: 'Fix login', ci: 'PENDING' }) });
  const followId = (await following.tool({ repo: 'octo/repo', pr: '7', following: true })).reply.result.card_id;
  const followHtml = following.lastCard(followId).html;
  const groups = followHtml.match(/<div data-ghost-pr-open-only="octo\/repo#7"[^>]*>/g) || [];
  assert.equal(groups.length, 1);
  const group = extractOpenOnlyActionsDiv(followHtml);
  assert.match(group, /data-ghost-live-label=[^]*data-ghost-action="pr:stop"/);
  // Stop is a visible secondary button, as "turn notifications off" is on the Actions card.
  assert.doesNotMatch(followHtml, /pr:stop"\]\{opacity:0/);
  assert.equal(primaries(followHtml), 0);

  const merged = createPrRuntime({ github: prGraphql({ number: 7, title: 'Fix login', merged: true }) });
  const mergedId = (await merged.tool({ repo: 'octo/repo', pr: '7' })).reply.result.card_id;
  const mergedHtml = merged.lastCard(mergedId).html;
  assert.doesNotMatch(mergedHtml, /min-height:120px|border-top:1px solid var\(--border-default\)/);
  assert.equal(merged.lastCard(mergedId).height, 68);
  // The read-only reference card keeps the same icon without the host's tint after an outside merge.
  const plain = createRuntime();
  await plain.context.ensureLocale();
  assert.match(plain.context.renderPrReference({ repo: 'octo/repo', stage: 'merged', pr: { number: 7, title: 'Fix login', url: 'https://github.com/octo/repo/pull/7' } }, null, {}),
    /\[style\*="--pr-ic"\]\{background:transparent!important\}[^]*--pr-ic:1;display:grid/);
});

// Rule (2026-11-14): like the title-bar PR popover, the PR card offers "Copy link". Cindy does the copying,
// so the button only declares the PR URL, stays hidden for hosts that do not know it, and never dispatches.
test('PR cards carry a hidden host copy-link button for the PR URL', async () => {
  const runtime = createPrRuntime({ github: prGraphql({ number: 7, title: 'Fix login' }) });
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '7' })).reply.result.card_id;
  const html = runtime.lastCard(cardId).html;
  // The copy button follows the title; only the decorative external-link mark sits between them.
  const afterTitle = html.slice(html.indexOf('Fix login</a></span>'), html.indexOf('<button data-ghost-copy-link='));
  assert.ok(afterTitle.length > 0);
  assert.doesNotMatch(afterTitle, /<button|<a\s|data-ghost-action/);
  const button = html.match(/<button data-ghost-copy-link=[^>]*>/)?.[0] ?? '';
  assert.match(button, /^<button data-ghost-copy-link="https:\/\/github\.com\/octo\/repo\/pull\/7" aria-label="复制链接" style="display:none;/);
  assert.doesNotMatch(button, /data-ghost-action|data-ghost-link|data-ghost-task-archive/);
});

// Rule (2026-11-06): the archive-task button is Cindy's, not the plugin's. Every card for a PR carries it
// hidden (so a merge outside the card can reveal it), outside the open-only group, with the plugin's
// snapshot once it read the PR ended; the "Archive after merge" setting adds the auto marker.
test('PR cards carry a hidden host archive button and the auto-archive setting', async () => {
  const runtime = createPrRuntime({ github: prGraphql({ number: 7, title: 'Fix login' }) });
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '7' })).reply.result.card_id;
  const button = () => runtime.lastCard(cardId).html.match(/<button data-ghost-task-archive=[^>]*>/)?.[0] ?? '';
  assert.match(button(), /^<button data-ghost-task-archive="octo\/repo#7" aria-label="归档任务" style="display:none;/);
  assert.doesNotMatch(button(), /data-ghost-action|data-ghost-task-archive-(?:state|auto)/);
  assert.doesNotMatch(runtime.lastCard(cardId).html, /data-ghost-pr-open-only="[^"]*"[^>]*>(?:(?!<\/div>).)*data-ghost-task-archive/s);

  await runtime.click(cardId, 'prui:settings');
  await runtime.click(cardId, 'prset:scope:global');
  await runtime.click(cardId, 'prset:archive');
  assert.equal(runtime.kv.prCard.autoArchive, true);
  assert.match(runtime.lastCard(cardId).html, /data-ghost-action="prset:archive" data-ghost-toggle="on" aria-label="关闭「合并后自动归档」"/);
  assert.match(button(), / data-ghost-task-archive-auto /);

  runtime.setGithub(prGraphql({ number: 7, title: 'Fix login', merged: true }));
  await runtime.tool({ card_id: cardId });
  assert.match(button(), /data-ghost-task-archive="octo\/repo#7" data-ghost-task-archive-state="merged" data-ghost-task-archive-auto aria-label/);
});

for (const state of ['MERGED', 'CLOSED']) {
  test(`ended PR settings remain usable: ${state}`, async () => {
    const github = prGraphql({ number: 7, merged: state === 'MERGED', state });
    const runtime = createPrRuntime({ github });
    const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '7' })).reply.result.card_id;
    assert.match(runtime.lastCard(cardId).html, /data-ghost-action="prui:settings"/);
    await runtime.click(cardId, 'prui:settings');
    assert.match(runtime.lastCard(cardId).html, /data-ghost-action="prset:archive"/);
    // A merged card can lose its footer, so its declared height starts at the header (68) plus the settings panel.
    assert.equal(runtime.lastCard(cardId).height, 368);
    await runtime.click(cardId, 'prset:scope:global');
    await runtime.click(cardId, 'prset:archive');
    assert.equal(runtime.kv.prCard.autoArchive, true);
    await runtime.tool({ card_id: cardId });
    assert.match(runtime.lastCard(cardId).html, /data-ghost-action="prset:archive"/);
    assert.match(runtime.lastCard(cardId).html, /data-ghost-task-archive-auto/);
    assert.doesNotMatch(runtime.lastCard(cardId).html, /data-ghost-pr-open-only|<button[^>]*data-ghost-action="pr:(?:follow|ready|stop)"/);
    await runtime.click(cardId, 'prui:settings');
    assert.doesNotMatch(runtime.lastCard(cardId).html, /data-ghost-action="prset:archive"/);
    assert.equal(runtime.lastCard(cardId).height, 68);
    assert.equal(runtime.agentRuns.length, 0);
  });
}

// Drafts are still being worked on, so the card offers "mark ready" instead of following.
// The plugin flips it directly, rereads GitHub, then applies the auto-follow setting.
test('a draft card marks the PR ready itself, then follows when the card setting says so', async () => {
  let draft = true;
  const mutations = [];
  const github = (request) => {
    const { query, variables } = JSON.parse(request.body);
    if (query.startsWith('mutation')) { mutations.push(variables); draft = false; return jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }); }
    if (query.includes('{id}')) return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_node' } } } });
    return jsonResponse({ data: { repository: { pullRequest: {
      number: 9, title: 'Draft', url: 'https://github.com/octo/repo/pull/9', state: 'OPEN', isDraft: draft, merged: false,
      mergeStateStatus: 'CLEAN', reviewDecision: null, baseRefName: 'main', commits: { nodes: [] }, reviewThreads: { nodes: [] },
    } } } });
  };
  const runtime = createPrRuntime({ github, kv: { prCard: { autoRename: false, autoFollow: true } } });
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '9' })).reply.result.card_id;
  const draftCard = runtime.lastCard(cardId).html;
  assert.match(draftCard, /data-ghost-action="pr:ready" aria-label="转为正式 PR"/);
  assert.doesNotMatch(draftCard, /pr:follow/);

  await runtime.click(cardId, 'pr:ready');
  assert.deepEqual(mutations, [{ id: 'PR_node' }]);
  const url = 'https://github.com/octo/repo/pull/9';
  assert.equal(runtime.agentRuns.length, 1);
  assert.equal(runtime.agentRuns[0].userMessage, fill(zhCopy.prReadyFollow, { url }));
  assert.equal(runtime.agentRuns[0].event.marked_ready_on_card, true);
  const card = runtime.lastCard(cardId);
  assert.equal(card.state, 'working');
  assert.ok(visibleText(card.html).includes(zhCopy.prFollowStarting));

  // Once following, the check strip is a slot the host fills from the title bar's live data.
  await runtime.tool({ card_id: cardId, following: true });
  assert.match(runtime.lastCard(cardId).html, /<div data-ghost-pr-status="octo\/repo#9">/);
});

test('marking a draft ready keeps an unconfirmed write uncertain instead of reporting failure', async () => {
  const prBody = (draft) => ({ data: { repository: { pullRequest: {
    number: 9, title: 'Draft', url: 'https://github.com/octo/repo/pull/9', state: 'OPEN', isDraft: draft, merged: false,
    mergeStateStatus: 'CLEAN', reviewDecision: null, baseRefName: 'main', commits: { nodes: [] }, reviewThreads: { nodes: [] },
  } } } });
  const scenario = (mutation, rereadFails) => {
    let reads = 0;
    const github = (request) => {
      const { query } = JSON.parse(request.body);
      if (query.startsWith('mutation')) return mutation();
      if (query.includes('{id}')) return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_node' } } } });
      reads += 1;
      return reads > 1 && rereadFails ? { ok: false, status: 502, body: '', headers: {} } : jsonResponse(prBody(true));
    };
    return createPrRuntime({ github });
  };
  const noteAfterClick = async (runtime) => {
    const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '9' })).reply.result.card_id;
    await runtime.click(cardId, 'pr:ready');
    return visibleText(runtime.lastCard(cardId).html).join('\n');
  };

  // The request went out, its answer was lost, and the re-read failed too: GitHub may already have it.
  const lost = await noteAfterClick(scenario(() => ({ ok: false, status: 502, body: '', headers: {} }), true));
  assert.match(lost, new RegExp(zhCopy.prReadyUnknown));
  assert.doesNotMatch(lost, new RegExp(zhCopy.prReadyFailed.split('{')[0]));

  // The answer says it worked although the re-read failed: believe the answer.
  const confirmed = scenario(() => jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }), true);
  const confirmedText = await noteAfterClick(confirmed);
  assert.doesNotMatch(confirmedText, new RegExp(zhCopy.prReadyFailed.split('{')[0]));
  assert.doesNotMatch(confirmedText, new RegExp(zhCopy.prReadyUnknown));

  // Errors next to data are a partial success: the write may have happened, so with the re-read failing too
  // it stays uncertain unless the data itself says ready.
  const partial = await noteAfterClick(scenario(() => jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: true } } }, errors: [{ message: 'field error' }] }), true));
  assert.match(partial, new RegExp(zhCopy.prReadyUnknown));
  const partialReady = await noteAfterClick(scenario(() => jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } }, errors: [{ message: 'field error' }] }), true));
  assert.doesNotMatch(partialReady, new RegExp(zhCopy.prReadyFailed.split('{')[0]));
  assert.doesNotMatch(partialReady, new RegExp(zhCopy.prReadyUnknown));

  // GitHub answered with an error: the write did not happen, so failing is accurate.
  const rejected = await noteAfterClick(scenario(() => jsonResponse({ data: null, errors: [{ type: 'FORBIDDEN', message: 'not allowed' }] }), true));
  assert.match(rejected, new RegExp(zhCopy.prReadyFailed.split('{')[0]));
  // An error with no data and no pre-run type (a resolver failing after the change) is not proof it did not run.
  const afterRun = await noteAfterClick(scenario(() => jsonResponse({ data: null, errors: [{ message: 'Something went wrong' }] }), true));
  assert.match(afterRun, new RegExp(zhCopy.prReadyUnknown));
});

test('pr_card reads every page of review threads, and reports unknown instead of zero when it cannot', async () => {
  const thread = (isResolved) => ({ isResolved });
  const pr = (threads, pageInfo) => ({ number: 7, title: 'Big', url: 'https://github.com/octo/repo/pull/7', state: 'OPEN', isDraft: false,
    merged: false, mergeStateStatus: 'CLEAN', reviewDecision: null, baseRefName: 'main', commits: { nodes: [] }, reviewThreads: { pageInfo, nodes: threads } });
  const seenAfter = [];
  const github = (failSecondPage) => (request) => {
    const { variables } = JSON.parse(request.body);
    seenAfter.push(variables.after ?? null);
    if (!variables.after) return jsonResponse({ data: { repository: { pullRequest: pr(Array.from({ length: 100 }, () => thread(true)), { hasNextPage: true, endCursor: 'c1' }) } } });
    if (failSecondPage) return { ok: false, status: 502, body: '', headers: {} };
    return jsonResponse({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [thread(false), thread(false), thread(true)] } } } } });
  };
  const ok = createPrRuntime({ github: github(false) });
  const opened = await ok.tool({ repo: 'octo/repo', pr: '7', following: true });
  assert.deepEqual(seenAfter, [null, 'c1']);
  assert.ok(visibleText(ok.lastCard(opened.reply.result.card_id).html).join('\n').includes(fill(zhCopy.prThreadsOpen, { count: 2 })), 'the two unresolved threads on page two are counted');

  const broken = createPrRuntime({ github: github(true) });
  const failed = await broken.tool({ repo: 'octo/repo', pr: '7' });
  assert.equal(failed.reply.ok, false, 'no card with a made-up zero');
});

test('when the final save after marking ready fails, the card shows the real state and its next click works', async () => {
  const prBody = (draft) => ({ data: { repository: { pullRequest: {
    number: 9, title: 'Draft', url: 'https://github.com/octo/repo/pull/9', state: 'OPEN', isDraft: draft, merged: false,
    mergeStateStatus: 'CLEAN', reviewDecision: null, baseRefName: 'main', commits: { nodes: [] }, reviewThreads: { nodes: [] } } } } });
  let draft = true;
  const github = (request) => {
    const { query } = JSON.parse(request.body);
    if (query.startsWith('mutation')) { draft = false; return jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }); }
    if (query.includes('{id}')) return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_node' } } } });
    return jsonResponse(prBody(draft));
  };
  let writes = 0, healed = false;
  const runtime = createPrRuntime({ github, failWrites: () => !healed && ++writes >= 3 });
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '9' })).reply.result.card_id;
  await runtime.click(cardId, 'pr:ready');
  const card = runtime.lastCard(cardId);
  // The PR is ready for review now, so the card offers following; the note says the record was not saved.
  assert.match(card.html, /<button data-ghost-action="pr:follow"/);
  assert.ok(visibleText(card.html).includes(zhCopy.prSaveFailed));
  // The record still says 'ready': the next click reads the PR again first, then works.
  healed = true;
  await runtime.click(cardId, 'pr:follow');
  assert.equal(runtime.agentRuns.at(-1)?.event.action, 'follow');
});

test('publish and draft clicks replace the buttons before a slow agent handoff completes', async () => {
  for (const action of ['pr:publish', 'pr:draft']) {
    let started, finish;
    const starting = new Promise(resolve => { started = resolve; });
    const receipt = new Promise(resolve => { finish = resolve; });
    const runtime = createPrRuntime({ agentRun: () => { started(); return receipt; } });
    const { callId } = await runtime.tool({ repo: 'octo/repo', head: 'feat/x', base: 'main' });
    const click = runtime.click(callId, action);
    await starting;
    const pending = runtime.lastCard(callId);
    finish({ ok: true, disposition: 'queued' });
    await click;
    assert.equal(pending.state, 'working');
    assert.doesNotMatch(pending.html, /data-ghost-action="pr:(publish|draft)"/);
    assert.ok(visibleText(runtime.lastCard(callId).html).includes(zhCopy.prQueuedMeta));
    await runtime.click(callId, action);
    assert.equal(runtime.agentRuns.length, 1);
  }
});

test('a click is recorded before it is handed over: no record, nothing sent; handed over, a lost save cannot offer it again', async () => {
  // The in-progress record cannot be saved: nothing is sent and the ask card stays.
  const options = {};
  const none = createPrRuntime(options);
  const idA = (await none.tool({ repo: 'octo/repo', head: 'feat/x', base: 'main' })).reply.result.card_id;
  options.failWrites = true;
  await none.click(idA, 'pr:publish');
  assert.equal(none.agentRuns.length, 0);
  assert.ok(visibleText(none.lastCard(idA).html).includes(zhCopy.prSaveFailed));
  assert.match(none.lastCard(idA).html, /<button data-ghost-action="pr:publish"/);

  // Writes: 1 card, 2 the in-progress record, 3 the final save (lost).
  let writes = 0;
  const handed = createPrRuntime({ failWrites: () => ++writes === 3 });
  const idB = (await handed.tool({ repo: 'octo/repo', head: 'feat/x', base: 'main' })).reply.result.card_id;
  await handed.click(idB, 'pr:publish');
  assert.equal(handed.agentRuns.length, 1);
  const card = handed.lastCard(idB);
  assert.equal(card.state, 'working');
  assert.doesNotMatch(card.html, /data-ghost-action="pr:(publish|draft)"/);
  assert.ok(visibleText(card.html).includes(zhCopy.prHandedOffSaveFailed));
  assert.equal(JSON.parse(handed.files.get(`pr-cards/${idB}.json`)).stage, 'publishing');
  await handed.click(idB, 'pr:publish');
  assert.equal(handed.agentRuns.length, 1, 'the record already says publishing, so it is not sent again');
});

test('settings that cannot be read are not sent as "everything off"', async () => {
  const options = {};
  const runtime = createPrRuntime(options);
  const cardId = (await runtime.tool({ repo: 'octo/repo', head: 'feat/x', base: 'main' })).reply.result.card_id;
  options.kvFails = true;
  await runtime.click(cardId, 'pr:publish');
  assert.equal(runtime.agentRuns.length, 0);
  assert.ok(visibleText(runtime.lastCard(cardId).html).includes(zhCopy.prSettingsUnreadable));
});

test('following an existing PR is not started with a default model when the settings cannot be read', async () => {
  const options = { kv: { prCard: { followModel: { route: { agentKind: 'cc', providerId: 'anthropic', model: 'claude-sonnet-5-5', effort: 'medium', fastMode: false }, label: 'Sonnet' } } }, github: prGraphql() };
  const runtime = createPrRuntime(options);
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '42' })).reply.result.card_id;
  options.kvFails = true;
  await runtime.click(cardId, 'pr:follow');
  assert.equal(runtime.agentRuns.length, 0);
  assert.ok(visibleText(runtime.lastCard(cardId).html).includes(zhCopy.prSettingsUnreadable));
  options.kvFails = false;
  await runtime.click(cardId, 'pr:follow');
  assert.equal(runtime.agentRuns.length, 1);
});

test('unreadable settings do not use up the one-time to-do list either', async () => {
  const options = { kv: { prCard: { autoRename: true, autoFollow: false } }, github: prGraphql() };
  const runtime = createPrRuntime(options);
  const cardId = (await runtime.tool({ repo: 'octo/repo', head: 'feat/pr-card', base: 'main' })).reply.result.card_id;
  options.kvFails = true;
  const first = await runtime.tool({ card_id: cardId, pr: 'https://github.com/octo/repo/pull/42' });
  assert.equal(first.reply.ok, true);
  assert.equal(first.reply.result.todo, undefined);
  assert.ok(first.reply.result.note.includes(zhCopy.prSettingsLater));
  options.kvFails = false;
  const second = await runtime.tool({ card_id: cardId, pr: 'https://github.com/octo/repo/pull/42' });
  assert.ok(second.reply.result.todo?.length > 0, 'the to-do list is still there once the settings can be read');
});

test('a refused card does not use up the one-time settings to-do list', async () => {
  const options = { kv: { prCard: { autoRename: true, autoFollow: false } }, github: prGraphql() };
  const runtime = createPrRuntime(options);
  const ask = await runtime.tool({ repo: 'octo/repo', head: 'feat/pr-card', base: 'main' });
  const cardId = ask.reply.result.card_id;
  options.refuseCards = true;
  const refused = await runtime.tool({ card_id: cardId, pr: 'https://github.com/octo/repo/pull/42' });
  assert.equal(refused.reply.ok, false);
  options.refuseCards = false;
  const retry = await runtime.tool({ card_id: cardId, pr: 'https://github.com/octo/repo/pull/42' });
  assert.equal(retry.reply.ok, true);
  assert.ok(Array.isArray(retry.reply.result.todo) && retry.reply.result.todo.length > 0, 'the rename to-do is still there');
});

test('with auto-follow, a lost save of the follow state sends nothing, and a lost final save cannot cause a second send', async () => {
  const prBody = (draft) => ({ data: { repository: { pullRequest: {
    number: 9, title: 'Draft', url: 'https://github.com/octo/repo/pull/9', state: 'OPEN', isDraft: draft, merged: false,
    mergeStateStatus: 'CLEAN', reviewDecision: null, baseRefName: 'main', commits: { nodes: [] }, reviewThreads: { nodes: [] } } } } });
  const scenario = (failAt) => {
    let draft = true, writes = 0;
    const github = (request) => {
      const { query } = JSON.parse(request.body);
      if (query.startsWith('mutation')) { draft = false; return jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }); }
      if (query.includes('{id}')) return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_node' } } } });
      return jsonResponse(prBody(draft));
    };
    const runtime = createPrRuntime({ github, kv: { prCard: { autoRename: false, autoFollow: true } }, failWrites: () => ++writes === failAt });
    return runtime;
  };
  // Writes: 1 card, 2 'ready', 3 'follow' (before the handoff), 4 final.
  const noSend = scenario(3);
  const idA = (await noSend.tool({ repo: 'octo/repo', pr: '9' })).reply.result.card_id;
  await noSend.click(idA, 'pr:ready');
  assert.equal(noSend.agentRuns.length, 0, 'the follow state could not be recorded, so nothing was sent');
  assert.ok(visibleText(noSend.lastCard(idA).html).includes(zhCopy.prSaveFailed));

  const sentOnce = scenario(4);
  const idB = (await sentOnce.tool({ repo: 'octo/repo', pr: '9' })).reply.result.card_id;
  await sentOnce.click(idB, 'pr:ready');
  assert.equal(sentOnce.agentRuns.length, 1);
  await sentOnce.click(idB, 'pr:follow');
  assert.equal(sentOnce.agentRuns.length, 1, 'the record says following is starting, so the same request is not sent again');
});

test('a card the host refuses is reported to the agent, not claimed as shown', async () => {
  const runtime = createPrRuntime({ refuseCards: true });
  const attempt = await runtime.tool({ repo: 'octo/repo', head: 'feat/x', base: 'main' });
  assert.equal(attempt.reply.ok, false);
  assert.equal(attempt.reply.message, zhCopy.prCardNotDelivered);
});

test('a clearly refused follow handoff is written back even if one save fails, so the card is not stuck on starting', async () => {
  let draft = true, writes = 0;
  const github = (request) => {
    const { query } = JSON.parse(request.body);
    if (query.startsWith('mutation')) { draft = false; return jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }); }
    if (query.includes('{id}')) return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_node' } } } });
    return jsonResponse({ data: { repository: { pullRequest: { number: 9, title: 'Draft', url: 'https://github.com/octo/repo/pull/9', state: 'OPEN', isDraft: draft, merged: false,
      mergeStateStatus: 'CLEAN', reviewDecision: null, baseRefName: 'main', commits: { nodes: [] }, reviewThreads: { nodes: [] } } } } });
  };
  // Writes: 1 card, 2 'ready', 3 'follow', 4 the write-back after the refusal (fails once), 5 its retry.
  const runtime = createPrRuntime({ github, kv: { prCard: { autoRename: false, autoFollow: true } }, agentRun: () => ({ ok: false, errorCode: 'TOKEN_EXPIRED' }), failWrites: () => ++writes === 4 });
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '9' })).reply.result.card_id;
  await runtime.click(cardId, 'pr:ready');
  const record = JSON.parse(runtime.files.get(`pr-cards/${cardId}.json`));
  assert.equal(record.pending, null);
  assert.match(runtime.lastCard(cardId).html, /<button data-ghost-action="pr:follow"/);
});

test('after an uncertain mark-ready the button stays away until the PR has been read again', async () => {
  let reads = 0;
  const github = (request) => {
    const { query } = JSON.parse(request.body);
    if (query.startsWith('mutation')) return { ok: false, status: 502, body: '', headers: {} };
    if (query.includes('{id}')) return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_node' } } } });
    reads += 1;
    if (reads === 2) return { ok: false, status: 502, body: '', headers: {} };
    return jsonResponse({ data: { repository: { pullRequest: { number: 9, title: 'Draft', url: 'https://github.com/octo/repo/pull/9', state: 'OPEN', isDraft: true, merged: false,
      mergeStateStatus: 'CLEAN', reviewDecision: null, baseRefName: 'main', commits: { nodes: [] }, reviewThreads: { nodes: [] } } } } });
  };
  const runtime = createPrRuntime({ github });
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '9' })).reply.result.card_id;
  assert.match(runtime.lastCard(cardId).html, /<button data-ghost-action="pr:ready"/);
  await runtime.click(cardId, 'pr:ready');
  assert.ok(visibleText(runtime.lastCard(cardId).html).includes(zhCopy.prReadyUnknown));
  assert.doesNotMatch(runtime.lastCard(cardId).html, /<button data-ghost-action="pr:ready"/);
  // A click that still arrives (an old card on another screen) does nothing.
  const agentRunsBefore = runtime.agentRuns.length;
  await runtime.click(cardId, 'pr:ready');
  assert.equal(runtime.agentRuns.length, agentRunsBefore);
  // The agent reads the PR again: the real state is known, so the button returns.
  await runtime.tool({ card_id: cardId, pr: '9' });
  assert.match(runtime.lastCard(cardId).html, /<button data-ghost-action="pr:ready"/);
});

test('an exception after the mark-ready write went out is shown as uncertain, not swallowed', async () => {
  let calls = 0;
  const github = (request) => {
    const { query } = JSON.parse(request.body);
    if (query.startsWith('mutation')) return jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: true } } } });
    if (query.includes('{id}')) return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_node' } } } });
    calls += 1;
    if (calls > 1) throw new Error('connection reset');
    return jsonResponse({ data: { repository: { pullRequest: { number: 9, title: 'Draft', url: 'https://github.com/octo/repo/pull/9', state: 'OPEN', isDraft: true, merged: false,
      mergeStateStatus: 'CLEAN', reviewDecision: null, baseRefName: 'main', commits: { nodes: [] }, reviewThreads: { nodes: [] } } } } });
  };
  const runtime = createPrRuntime({ github });
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '9' })).reply.result.card_id;
  await runtime.click(cardId, 'pr:ready');
  const text = visibleText(runtime.lastCard(cardId).html).join('\n');
  assert.ok(text.includes(zhCopy.prReadyUnknown));
  assert.ok(!text.includes(zhCopy.prReadyFailed.split('{')[0]));
});

test('pr_card does not invent a state it could not read, and does not show a card it could not save', async () => {
  // Status unreadable and no earlier snapshot: no card, so no wrong buttons.
  const unreadable = createPrRuntime({ github: () => ({ ok: false, status: 502, body: '', headers: {} }) });
  const failed = await unreadable.tool({ repo: 'octo/repo', pr: '9' });
  assert.equal(failed.reply.ok, false);
  assert.equal(unreadable.cards(failed.callId).length, 0);

  // The card record cannot be saved: buttons would find nothing, so the card is not shown.
  const full = createPrRuntime({ failWrites: true });
  const saved = await full.tool({ repo: 'octo/repo', head: 'feat/x', base: 'main' });
  assert.equal(saved.reply.ok, false);
  assert.equal(saved.reply.message, zhCopy.prSaveFailed);
  assert.equal(full.cards(saved.callId).length, 0);
});

// The follow-up round can run on a cheaper model than the task. The card uses the host's own
// model picker (no hard-coded list), shows the chosen name, and hands the full route to the agent.
test('card settings pick the auto-follow model with the host picker and hand its route to the agent', async () => {
  const route = { agentKind: 'cc', providerId: 'anthropic', model: 'claude-sonnet-5-5', effort: 'medium', fastMode: false };
  const pickModel = async (request) => { picks.push(JSON.parse(JSON.stringify(request))); return { ok: true, route }; };
  const picks = [];
  const runtime = createPrRuntime({ github: prGraphql({ number: 7 }), pickModel, kv: { prCard: { autoFollow: true } },
    agentModels: [{ id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', providerId: 'anthropic', providerName: 'Anthropic' }] });
  const cardId = (await runtime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' })).reply.result.card_id;
  await runtime.click(cardId, 'prui:settings');
  await runtime.click(cardId, 'prset:scope:global');
  // Default is following the task; single-row dropdown carries the clear action metadata.
  assert.ok(visibleText(runtime.lastCard(cardId).html).includes(zhCopy.prFollowModelTaskShort));
  assert.match(runtime.lastCard(cardId).html, /data-ghost-action="prset:modelPick"[^>]*data-ghost-model-select="" data-ghost-model-clear-action="prset:modelTask"/);

  await runtime.click(cardId, 'prset:modelPick', { mobilePageId: '12345678-1234-1234-1234-123456789abc' });
  // The picker opens on the device that tapped the card.
  assert.deepEqual(picks, [{ mobilePageId: '12345678-1234-1234-1234-123456789abc' }]);
  const chosen = { route, label: 'Sonnet 5.5 · Anthropic' };
  assert.deepEqual(runtime.kv.prCard, { autoRename: false, autoFollow: true, followModel: chosen, lastFollowModel: chosen });
  // The chosen model shows as a compact single-row trigger (model name + provider subtitle).
  assert.match(runtime.lastCard(cardId).html, /data-ghost-action="prset:modelPick"[^>]*>.*Sonnet 5\.5<\/span>/);
  assert.ok(visibleText(runtime.lastCard(cardId).html).includes('Anthropic'));

  await runtime.tool({ card_id: cardId, pr: '7', published: false });
  await runtime.click(cardId, 'pr:follow');
  assert.deepEqual(runtime.agentRuns.at(-1).event.follow_workflow, followWorkflow);
  assert.deepEqual(runtime.agentRuns.at(-1).event.follow_model, {
    model_agent_kind: 'claude-code', provider_id: 'anthropic', model: 'claude-sonnet-5-5', effort: 'medium', fast_mode: false, label: 'Sonnet 5.5 · Anthropic',
  });

  // Resetting to task model keeps lastFollowModel in memory; legacy prset:model restores it without reopening the picker.
  await runtime.click(cardId, 'prset:modelTask');
  assert.deepEqual(runtime.kv.prCard, { autoRename: false, autoFollow: true, lastFollowModel: { route, label: 'Sonnet 5.5 · Anthropic' } });
  await runtime.click(cardId, 'prset:model');
  assert.equal(picks.length, 1);
  assert.deepEqual(runtime.kv.prCard.followModel, { route, label: 'Sonnet 5.5 · Anthropic' });
  assert.match(runtime.lastCard(cardId).html, /data-ghost-action="prset:modelPick" aria-label="更换模型（当前：Sonnet 5.5 · Anthropic）"/);
  await runtime.click(cardId, 'prset:modelPick');
  assert.deepEqual(picks.at(-1), { initial: route });

  // A host with the in-card dropdown opens it under the button (the current model rides on the
  // button) and returns the checked choice with the click; the dialog picker stays closed.
  assert.ok(runtime.lastCard(cardId).html.includes(` data-ghost-model-select="${JSON.stringify(route).replace(/"/g, '&quot;')}"`));
  const codex = { agentKind: 'codex', providerId: 'openai', model: 'gpt-5.6', effort: 'high', fastMode: true };
  await runtime.click(cardId, 'prset:modelPick', { modelSelection: codex });
  assert.equal(picks.length, 2);
  assert.deepEqual(runtime.kv.prCard.followModel, { route: codex, label: 'gpt-5.6' });
});

test('plugin-engine follow models require acp-plugin provider prefix and fastMode=false, and reach agent handoff', async () => {
  const validRoute = { agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'high', fastMode: false };
  const invalidRoutes = [
    { agentKind: 'acp', providerId: 'plugin-provider', model: 'gemini-4-neon', effort: 'high', fastMode: false },
    { agentKind: 'acp', providerId: 'acp-plugin:', model: 'gemini-4-neon', effort: 'high', fastMode: false },
    { agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'high', fastMode: true },
    { agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'high', fastMode: 'ultrafast' },
  ];
  for (const badRoute of invalidRoutes) {
    const preseeded = createPrRuntime({
      github: prGraphql({ number: 7 }),
      kv: { prCard: { followModel: { route: badRoute, label: 'Bad ACP' } } },
    });
    const preOpened = await preseeded.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' });
    assert.equal(preOpened.reply.result.settings.follow_model, undefined);

    const runtime = createPrRuntime({
      github: prGraphql({ number: 7 }),
      pickModel: async () => ({ ok: true, route: badRoute }),
    });
    const opened = await runtime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' });
    await runtime.click(opened.reply.result.card_id, 'prui:settings');
    await runtime.click(opened.reply.result.card_id, 'prset:scope:global');
    await runtime.click(opened.reply.result.card_id, 'prset:modelPick');
    assert.equal(runtime.kv.prCard?.followModel, undefined);
    assert.ok(visibleText(runtime.lastCard(opened.reply.result.card_id).html).some((line) => line.includes('INVALID_ROUTE')));
  }

  const runtime = createPrRuntime({
    github: prGraphql({ number: 7 }),
    pickModel: async () => ({ ok: true, route: validRoute }),
    agentModels: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', providerId: 'acp-plugin:antigravity:agy', providerName: 'Antigravity' }],
  });
  const cardId = (await runtime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' })).reply.result.card_id;
  await runtime.click(cardId, 'prui:settings');
  await runtime.click(cardId, 'prset:scope:global');
  await runtime.click(cardId, 'prset:modelPick');
  assert.deepEqual(runtime.kv.prCard.followModel, { route: validRoute, label: 'Gemini 4 Neon · Antigravity' });

  await runtime.tool({ card_id: cardId, pr: '7' });
  await runtime.click(cardId, 'pr:follow');
  assert.deepEqual(runtime.agentRuns.at(-1).event.follow_model, {
    model_agent_kind: 'acp', provider_id: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'high', fast_mode: false,
    label: 'Gemini 4 Neon · Antigravity',
  });

  const remoteRoute = { ...validRoute, agentDeviceId: 'mac-mini' };
  const remoteRuntime = createPrRuntime({
    github: prGraphql({ number: 8 }),
    kv: { prCard: { followModel: { route: remoteRoute, label: 'Gemini 4 Neon · Antigravity · Mac mini' } } },
  });
  const remoteCardId = (await remoteRuntime.tool({ repo: 'octo/repo', pr: '8' })).reply.result.card_id;
  await remoteRuntime.click(remoteCardId, 'pr:follow');
  assert.deepEqual(remoteRuntime.agentRuns.at(-1).event.follow_model, {
    model_agent_kind: 'acp', provider_id: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'high', fast_mode: false,
    label: 'Gemini 4 Neon · Antigravity · Mac mini', agent_device_id: 'mac-mini',
  });
});

test('plugin-engine models survive publication-time auto-follow scheduling without fallback notice when accepted', async () => {
  const { hostApi, rows, createAttempts } = followScheduler();
  const route = { agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'high', fastMode: false };
  const runtime = createPrRuntime({
    github: prGraphql({ number: 7 }),
    hostApi,
    kv: { prCard: {
      autoFollow: true,
      followModel: { route, label: 'Gemini 4 Neon · Antigravity' },
    } },
  });
  const { callId } = await runtime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' });
  const result = (await runtime.tool({ card_id: callId, pr: 7, published: true })).reply.result;
  assert.equal(result.follow_state, 'active');
  assert.equal(result.follow_model_fallback, undefined);
  assert.equal(runtime.agentRuns.length, 0);
  assert.equal(createAttempts.length, 1);
  assert.deepEqual(rows.get('sch-1'), {
    ...rows.get('sch-1'),
    agentKind: 'acp', modelAgentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'high', fastMode: false,
  });
});

test('bound ACP follow-up falls back to the task model with a card notice when the host rejects explicit ACP overrides', async () => {
  const route = { agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'high', fastMode: false };
  const hostRejections = [
    { ok: false, message: 'A plugin engine schedule starts a new task each run' },
    { ok: false, message: 'Plugin engines run on the automation host only' },
    { ok: false, message: 'Explicit scheduled model Harness requires a supported Harness and model' },
    { ok: false, message: 'Collaborative tasks cannot switch to or from a plugin engine' },
    {
      ok: false,
      errorCode: 'INVALID_ARGS',
      data: {
        validation_errors: [
          { path: ['modelAgentKind'], message: "Invalid enum value. Expected 'claude-code' | 'codex' | 'pi', received 'acp'" },
        ],
      },
    },
    {
      ok: false,
      errorCode: 'INVALID_ARGS',
      message: 'Invalid tool arguments',
      data: {
        validation_errors: [
          { path: ['modelAgentKind'], message: "Expected 'claude-code' | 'codex' | 'pi'" },
        ],
      },
    },
  ];
  for (const rejection of hostRejections) {
    const { hostApi, rows, createAttempts } = followScheduler({
      onCreate(args) {
        if (args.modelAgentKind === 'acp' && args.targetSessionId) return rejection;
        return null;
      },
    });
    let prState = 'OPEN';
    const runtime = createPrRuntime({
      github: () => jsonResponse({ data: { repository: { pullRequest: {
        number: 7, title: 'Fix ACP follow', url: 'https://github.com/octo/repo/pull/7',
        state: prState, isDraft: false, merged: prState === 'MERGED', mergeStateStatus: 'CLEAN',
        reviewDecision: null, baseRefName: 'main', commits: { nodes: [] }, reviewThreads: { nodes: [] },
      } } } }),
      hostApi,
      kv: { prCard: { autoFollow: true, followModel: { route, label: 'Gemini 4 Neon · Antigravity' } } },
    });
    const { callId } = await runtime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' });
    const result = (await runtime.tool({ card_id: callId, pr: 7, published: true })).reply.result;
    assert.equal(result.follow_state, 'active');
    assert.equal(result.follow_model_fallback, true);
    assert.ok(result.note?.includes(zhCopy.prFollowModelFallback));
    assert.ok(visibleText(runtime.lastCard(callId).html).includes(zhCopy.prFollowModelFallback));
    assert.equal(createAttempts.length, 2);
    assert.equal(createAttempts[0].modelAgentKind, 'acp');
    assert.equal(createAttempts[0].agentKind, 'acp');
    assert.equal(createAttempts[0].targetSessionId, 's1');
    assert.equal(createAttempts[1].agentKind, 'codex');
    assert.equal(createAttempts[1].modelAgentKind, undefined);
    assert.equal(createAttempts[1].model, undefined);
    assert.equal(createAttempts[1].providerId, undefined);
    assert.equal(createAttempts[1].modelAgentDeviceId, undefined);
    assert.equal(createAttempts[1].fastMode, undefined);
    assert.equal(createAttempts[1].effort, undefined);
    assert.equal(createAttempts[1].targetSessionId, 's1');
    assert.equal(rows.size, 1);
    assert.equal(rows.get('sch-1').modelAgentKind, undefined);

    // Refreshing while active preserves the fallback notice.
    const refreshed = (await runtime.tool({ card_id: callId })).reply.result;
    assert.equal(refreshed.follow_state, 'active');
    assert.equal(refreshed.follow_model_fallback, true);
    assert.ok(refreshed.note?.includes(zhCopy.prFollowModelFallback));

    // Pausing from the open card preserves the schedule and clears the notice.
    await runtime.click(callId, 'pr:stop');
    assert.equal(rows.size, 1);
    assert.equal(rows.get('sch-1').status, 'paused');
    assert.equal(visibleText(runtime.lastCard(callId).html).includes(zhCopy.prFollowModelFallback), false);

    // Resuming reactivates the schedule; merging PR settles and deletes the terminal schedule while clearing the notice.
    await runtime.click(callId, 'pr:resume');
    assert.equal(rows.get('sch-1').status, 'active');
    prState = 'MERGED';
    const merged = (await runtime.tool({ card_id: callId })).reply.result;
    assert.equal(merged.stage, 'merged');
    assert.equal(merged.follow_state, 'stopped');
    assert.equal(rows.size, 0);
    assert.equal(merged.follow_model_fallback, undefined);
    assert.equal(visibleText(runtime.lastCard(callId).html).includes(zhCopy.prFollowModelFallback), false);

    // Reopening and starting fresh, then editing the fallback schedule in Automation to an explicit model clears
    // scheduleDefaults + fallback notice; pausing on open PR preserves the edited model.
    prState = 'OPEN';
    await runtime.tool({ card_id: callId });
    await runtime.click(callId, 'pr:follow');
    assert.ok(visibleText(runtime.lastCard(callId).html).includes(zhCopy.prFollowModelFallback));
    const freshId = savedCard(runtime, callId).scheduleId;
    rows.get(freshId).modelAgentKind = 'codex';
    rows.get(freshId).model = 'gpt-5.6';
    const afterOverride = (await runtime.tool({ card_id: callId })).reply.result;
    assert.equal(afterOverride.follow_model_fallback, undefined);
    assert.equal(visibleText(runtime.lastCard(callId).html).includes(zhCopy.prFollowModelFallback), false);
    assert.equal(savedCard(runtime, callId).scheduleDefaults, undefined);
    await runtime.click(callId, 'pr:stop');
    assert.equal(rows.size, 1);
    assert.equal(rows.get(freshId).status, 'paused');
    assert.equal(rows.get(freshId).model, 'gpt-5.6');
  }
});

test('bound ACP follow-up fails closed on non-compatibility errors, existing schedules, and non-ACP overrides', async () => {
  const acpRoute = { agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'high', fastMode: false };
  for (const errorBody of [
    { ok: false, message: 'Plugin engine is currently unavailable' },
    { ok: false, message: 'A plugin engine schedule cannot use a persistent session' },
    { ok: false, errorCode: 'INVALID_ARGS', data: { validation_errors: [{ path: ['cronExpr'], message: 'Invalid cron' }] } },
  ]) {
    const { hostApi, rows, createAttempts } = followScheduler({ onCreate: () => errorBody });
    const runtime = createPrRuntime({
      github: prGraphql({ number: 7 }),
      hostApi,
      kv: { prCard: { autoFollow: true, followModel: { route: acpRoute, label: 'Gemini 4 Neon · Antigravity' } } },
    });
    const { callId } = await runtime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' });
    const result = (await runtime.tool({ card_id: callId, pr: 7, published: true })).reply.result;
    assert.equal(result.follow_state, 'failed');
    assert.equal(result.follow_model_fallback, undefined);
    assert.equal(createAttempts.length, 1);
    assert.equal(rows.size, 0);
  }

  // Do not create a second schedule when another task's PR follow-up already exists after rejection:
  // hand off cleanly to existing_task instead of falling back or surfacing a generic ownership error.
  const race = followScheduler({
    onCreate(args, rows) {
      rows.set('other-1', { ...args, id: 'other-1', targetSessionId: 'session-other', status: 'active', updatedAt: 1000 });
      return { ok: false, message: 'A plugin engine schedule starts a new task each run' };
    },
  });
  const raceRuntime = createPrRuntime({
    github: prGraphql({ number: 7 }),
    hostApi: race.hostApi,
    kv: { prCard: { autoFollow: true, followModel: { route: acpRoute, label: 'Gemini 4 Neon · Antigravity' } } },
  });
  const raceAsk = await raceRuntime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' });
  const raceResult = (await raceRuntime.tool({ card_id: raceAsk.callId, pr: 7, published: true })).reply.result;
  assert.equal(raceResult.disposition, 'existing_task');
  assert.equal(raceResult.owner_session_id, 'session-other');
  assert.equal(raceResult.follow_claimed, false);
  assert.equal(raceResult.follow_model_fallback, undefined);
  assert.equal(race.createAttempts.length, 1);
  assert.equal(race.rows.size, 1);

  // An unrecognized custom schedule mentioning the PR URL after rejection still fails closed without retrying.
  const customRace = followScheduler({
    onCreate(args, rows) {
      rows.set('other-custom', { ...args, id: 'other-custom', targetSessionId: 'session-other', preRunHook: 'echo custom', status: 'active', updatedAt: 1000 });
      return { ok: false, message: 'A plugin engine schedule starts a new task each run' };
    },
  });
  const customRaceRuntime = createPrRuntime({
    github: prGraphql({ number: 7 }),
    hostApi: customRace.hostApi,
    kv: { prCard: { autoFollow: true, followModel: { route: acpRoute, label: 'Gemini 4 Neon · Antigravity' } } },
  });
  const customRaceAsk = await customRaceRuntime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' });
  const customRaceResult = (await customRaceRuntime.tool({ card_id: customRaceAsk.callId, pr: 7, published: true })).reply.result;
  assert.equal(customRaceResult.follow_state, 'failed');
  assert.equal(customRaceResult.follow_model_fallback, undefined);
  assert.equal(customRace.createAttempts.length, 1);
  assert.equal(customRace.rows.size, 1);

  // Non-ACP overrides never fall back even if the error string resembles an ACP rejection.
  const codexRoute = { agentKind: 'codex', providerId: 'openai', model: 'gpt-5.6', effort: 'high', fastMode: false };
  const codexSched = followScheduler({
    onCreate: () => ({ ok: false, message: 'A plugin engine schedule starts a new task each run' }),
  });
  const codexRuntime = createPrRuntime({
    github: prGraphql({ number: 7 }),
    hostApi: codexSched.hostApi,
    kv: { prCard: { autoFollow: true, followModel: { route: codexRoute, label: 'GPT-5.6' } } },
  });
  const codexAsk = await codexRuntime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' });
  const codexResult = (await codexRuntime.tool({ card_id: codexAsk.callId, pr: 7, published: true })).reply.result;
  assert.equal(codexResult.follow_state, 'failed');
  assert.equal(codexResult.follow_model_fallback, undefined);
  assert.equal(codexSched.createAttempts.length, 1);
  assert.equal(codexSched.rows.size, 0);
});

test('marking a draft PR ready falls back to the task model when the host rejects bound ACP overrides', async () => {
  const route = { agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'high', fastMode: false };
  let draft = true;
  const { hostApi, rows, createAttempts } = followScheduler({
    onCreate(args) {
      if (args.modelAgentKind === 'acp' && args.targetSessionId) {
        return { ok: false, message: 'A plugin engine schedule starts a new task each run' };
      }
      return null;
    },
  });
  const runtime = createPrRuntime({
    github(request) {
      const { query } = JSON.parse(request.body);
      if (query.startsWith('mutation')) {
        draft = false;
        return jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
      }
      if (query.includes('{id}')) return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_node' } } } });
      return jsonResponse({ data: { repository: { pullRequest: {
        number: 9, title: 'Draft ACP', url: 'https://github.com/octo/repo/pull/9',
        state: 'OPEN', isDraft: draft, merged: false, mergeStateStatus: 'CLEAN',
        reviewDecision: null, baseRefName: 'main', commits: { nodes: [] }, reviewThreads: { nodes: [] },
      } } } });
    },
    hostApi,
    kv: { prCard: { autoFollow: true, followModel: { route, label: 'Gemini 4 Neon · Antigravity' } } },
  });
  const { callId } = await runtime.tool({ repo: 'octo/repo', head: 'fix/draft', base: 'main' });
  await runtime.tool({ card_id: callId, pr: 9, published: true });
  assert.equal(rows.size, 0);
  await runtime.click(callId, 'pr:ready');
  assert.equal(createAttempts.length, 2);
  assert.equal(createAttempts[0].modelAgentKind, 'acp');
  assert.equal(createAttempts[1].modelAgentKind, undefined);
  assert.equal(rows.size, 1);
  assert.ok(visibleText(runtime.lastCard(callId).html).includes(zhCopy.prFollowModelFallback));
});

// Remote providers: the card dropdown can pick a model on another computer or from a shared provider.
// The card names where it runs, and the agent gets the location to set on the follow-up schedule.
test('a follow model on another computer or a shared provider keeps its location', async () => {
  const picks = [];
  const runtime = createPrRuntime({
    github: prGraphql({ number: 7 }),
    pickModel: async (request) => { picks.push(JSON.parse(JSON.stringify(request))); return { ok: false, errorCode: 'CANCELLED' }; },
    agentModels: (device) => device === 'mac-mini'
      ? [{ id: 'claude-opus-5-5', name: 'Opus 5.5', providerId: 'anthropic', providerName: 'Anthropic' }]
      : device === 'share:abc' ? [{ id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', providerId: 'openai', providerName: 'OpenAI' }] : [],
    agentLocations: [{ agentDeviceId: 'mac-mini', name: 'Mac mini' }, { agentDeviceId: 'share:abc', name: 'OpenAI · 来自 Magi 的分享' }],
  });
  const cardId = (await runtime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' })).reply.result.card_id;
  await runtime.click(cardId, 'prui:settings');
  await runtime.click(cardId, 'prset:scope:global');
  await runtime.click(cardId, 'prset:follow');
  const remote = { agentKind: 'cc', providerId: 'anthropic', model: 'claude-opus-5-5', effort: 'high', fastMode: false, agentDeviceId: 'mac-mini' };
  await runtime.click(cardId, 'prset:modelPick', { modelSelection: remote });
  assert.deepEqual(runtime.kv.prCard.followModel, { route: remote, label: 'Opus 5.5 · Anthropic · Mac mini' });
  assert.ok(runtime.lastCard(cardId).html.includes(JSON.stringify(remote).replace(/"/g, '&quot;')));

  const shared = { agentKind: 'codex', providerId: 'openai', model: 'gpt-6.1-sol', effort: 'medium', fastMode: false, agentDeviceId: 'share:abc' };
  await runtime.click(cardId, 'prset:modelPick', { modelSelection: shared });
  assert.equal(runtime.kv.prCard.followModel.label, 'GPT-6.1-Sol · OpenAI · 来自 Magi 的分享');

  await runtime.tool({ card_id: cardId, pr: '7', published: false });
  await runtime.click(cardId, 'pr:follow');
  assert.equal(runtime.agentRuns.at(-1).event.follow_model.agent_device_id, 'share:abc');
  // The generic picker (phone, older hosts) only knows this computer: no remote initial value.
  await runtime.click(cardId, 'prset:modelPick');
  assert.deepEqual(picks.at(-1), {});
  // A location the host would not offer never gets stored.
  await runtime.click(cardId, 'prset:modelPick', { modelSelection: { ...remote, agentDeviceId: 'local' } });
  assert.equal(runtime.kv.prCard.followModel.route.agentDeviceId, 'share:abc');
});

test('a follow model chosen from a model group keeps modelGroup, resolves its group name, and forwards it', async () => {
  const runtime = createPrRuntime({
    github: prGraphql({ number: 7 }),
    pickModel: async () => ({ ok: false, errorCode: 'CANCELLED' }),
    agentModels: (device) => device === 'mac-mini'
      ? [{ id: 'claude-opus-5-5', name: 'Opus 5.5', providerId: 'anthropic', providerName: 'Anthropic' }]
      : [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', providerId: 'openai', providerName: 'OpenAI' }],
    agentLocations: [{ agentDeviceId: 'mac-mini', name: 'Mac mini' }],
    agentModelGroups: [{ id: 'pr-follow', name: 'PR跟进', strategy: 'order', candidateCount: 2 }],
  });
  const cardId = (await runtime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' })).reply.result.card_id;
  await runtime.click(cardId, 'prui:settings');
  await runtime.click(cardId, 'prset:scope:global');

  // Even when candidate #1 lives on a remote device, the group name comes from local /agent-models.
  const grouped = {
    agentKind: 'cc',
    providerId: 'anthropic',
    model: 'claude-opus-5-5',
    effort: 'high',
    fastMode: false,
    agentDeviceId: 'mac-mini',
    modelGroup: 'pr-follow',
  };
  await runtime.click(cardId, 'prset:modelPick', { modelSelection: grouped });
  assert.deepEqual(runtime.kv.prCard.followModel, { route: grouped, label: 'PR跟进' });
  assert.match(runtime.lastCard(cardId).html, /data-ghost-action="prset:modelPick"[^>]*>.*PR跟进<\/span>/);
  assert.ok(runtime.lastCard(cardId).html.includes(JSON.stringify(grouped).replace(/"/g, '&quot;')));

  const opened = await runtime.tool({ card_id: cardId, pr: '7' });
  assert.equal(opened.reply.result.settings.follow_model.model_group, 'pr-follow');
  await runtime.click(cardId, 'pr:follow');
  assert.deepEqual(runtime.agentRuns.at(-1).event.follow_model, {
    model_agent_kind: 'claude-code',
    provider_id: 'anthropic',
    model: 'claude-opus-5-5',
    effort: 'high',
    fast_mode: false,
    agent_device_id: 'mac-mini',
    model_group: 'pr-follow',
    label: 'PR跟进',
  });

  // Merged provider routes (not listed in top-level modelGroups) fall back to the model label while preserving modelGroup.
  const merged = { ...grouped, modelGroup: 'src:anthropic-opus' };
  await runtime.click(cardId, 'prset:modelPick', { modelSelection: merged });
  assert.deepEqual(runtime.kv.prCard.followModel, { route: merged, label: 'Opus 5.5 · Anthropic · Mac mini' });

  // Invalid modelGroup values are rejected cleanly without clobbering the stored route.
  await runtime.click(cardId, 'prset:modelPick', { modelSelection: { ...grouped, modelGroup: '   ' } });
  await runtime.click(cardId, 'prset:modelPick', { modelSelection: { ...grouped, modelGroup: 'x'.repeat(129) } });
  assert.equal(runtime.kv.prCard.followModel.route.modelGroup, 'src:anthropic-opus');

  // Switching back to a concrete model clears modelGroup.
  const concrete = { agentKind: 'codex', providerId: 'openai', model: 'gpt-6.2-sol', effort: 'xhigh', fastMode: false };
  await runtime.click(cardId, 'prset:modelPick', { modelSelection: concrete });
  assert.deepEqual(runtime.kv.prCard.followModel, { route: concrete, label: 'GPT-6.2-Sol · OpenAI' });
  assert.equal(runtime.kv.prCard.followModel.route.modelGroup, undefined);
});

test('card-managed scheduling forwards modelGroup, preserves stop authority, and degrades safely on older hosts', async () => {
  const route = {
    agentKind: 'codex',
    providerId: 'openai',
    model: 'gpt-6.2-sol',
    effort: 'high',
    fastMode: false,
    modelGroup: 'pr-follow',
  };

  // Modern host: schedule_create accepts modelGroup and stop authority stays intact on untouched schedule.
  const modern = followScheduler();
  const modernRuntime = createPrRuntime({
    github: prGraphql({ number: 7 }),
    hostApi: modern.hostApi,
    kv: { prCard: { autoFollow: true, followModel: { route, label: 'PR跟进' } } },
  });
  const modernCard = await modernRuntime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' });
  const modernPub = (await modernRuntime.tool({ card_id: modernCard.callId, pr: 7, published: true })).reply.result;
  assert.equal(modernPub.follow_state, 'active');
  assert.equal(modern.createAttempts.length, 1);
  assert.equal(modern.createAttempts[0].modelGroup, 'pr-follow');
  assert.equal(modern.rows.get('sch-1').modelGroup, 'pr-follow');
  await modernRuntime.click(modernCard.callId, 'pr:stop');
  assert.equal(modern.rows.get('sch-1').status, 'paused');
  assert.ok(savedCard(modernRuntime, modernCard.callId).scheduleDefaults);

  // Older host with strict schedule_create rejects unknown modelGroup: plugin retries once with concrete 6-field route.
  const legacy = followScheduler({
    onCreate(args) {
      if (args.modelGroup) {
        return { ok: false, errorCode: 'INVALID_ARGS', message: "Unrecognized key(s) in object: 'modelGroup'" };
      }
      return null;
    },
  });
  const legacyRuntime = createPrRuntime({
    github: prGraphql({ number: 7 }),
    hostApi: legacy.hostApi,
    kv: { prCard: { autoFollow: true, followModel: { route, label: 'PR跟进' } } },
  });
  const legacyCard = await legacyRuntime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' });
  const legacyPub = (await legacyRuntime.tool({ card_id: legacyCard.callId, pr: 7, published: true })).reply.result;
  assert.equal(legacyPub.follow_state, 'active');
  assert.equal(legacy.createAttempts.length, 2);
  assert.equal(legacy.createAttempts[0].modelGroup, 'pr-follow');
  assert.equal(legacy.createAttempts[1].modelGroup, undefined);
  assert.equal(legacy.createAttempts[1].model, 'gpt-6.2-sol');
  await legacyRuntime.click(legacyCard.callId, 'pr:stop');
  assert.equal(legacy.rows.get('sch-1').status, 'paused');
  assert.ok(savedCard(legacyRuntime, legacyCard.callId).scheduleDefaults);

  // modelGroup ids over schedule_create's 64-char limit still preserve the concrete route without failing validation.
  const overLimit = followScheduler();
  const longGroupRoute = { ...route, modelGroup: 'src:' + 'a'.repeat(65) };
  const overLimitRuntime = createPrRuntime({
    github: prGraphql({ number: 7 }),
    hostApi: overLimit.hostApi,
    kv: { prCard: { autoFollow: true, followModel: { route: longGroupRoute, label: 'GPT-6.2-Sol · OpenAI' } } },
  });
  const overLimitCard = await overLimitRuntime.tool({ repo: 'octo/repo', head: 'fix/login', base: 'main' });
  const overLimitPub = (await overLimitRuntime.tool({ card_id: overLimitCard.callId, pr: 7, published: true })).reply.result;
  assert.equal(overLimitPub.follow_state, 'active');
  assert.equal(overLimit.createAttempts.length, 1);
  assert.equal(overLimit.createAttempts[0].modelGroup, undefined);
  assert.equal(overLimit.createAttempts[0].model, 'gpt-6.2-sol');
});

test('changing or clearing global followModel syncs all unmodified live PR schedules without clobbering user edits', async () => {
  const initialRoute = { agentKind: 'codex', providerId: 'openai-sub', model: 'gpt-6.2-sol', effort: 'xhigh', fastMode: false };
  const autoRoute = { agentKind: 'codex', providerId: 'xd', model: 'auto', effort: 'high', fastMode: false };
  const scheduler = followScheduler();
  const multiGithub = (request) => {
    const vars = JSON.parse(request.body).variables;
    return jsonResponse({ data: { repository: { pullRequest: {
      number: vars.number, title: `PR #${vars.number}`, url: `https://github.com/${vars.owner}/${vars.name}/pull/${vars.number}`,
      state: 'OPEN', isDraft: false, merged: false, mergeStateStatus: 'CLEAN', reviewDecision: null, baseRefName: 'main',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
      reviewThreads: { nodes: [] },
    } } } });
  };
  const runtime = createPrRuntime({
    github: multiGithub,
    hostApi: scheduler.hostApi,
    pickModel: async () => ({ ok: false, errorCode: 'CANCELLED' }),
    kv: { prCard: { autoFollow: true, followModel: { route: initialRoute, label: 'GPT-6.2-Sol · OpenAI' } } },
    agentModels: [
      { id: 'auto', name: 'Auto', providerId: 'xd', providerName: 'Cindy AI · 心动' },
      { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', providerId: 'openai-sub', providerName: 'OpenAI' },
    ],
  });

  // Publish three PRs in separate sessions: #7 active, #8 paused, #9 later manually edited in Automation.
  const c7 = await runtime.tool({ repo: 'octo/repo', head: 'feat/7', base: 'main', session_context: { session_id: 's1' } });
  assert.equal((await runtime.tool({ card_id: c7.callId, pr: 7, published: true, session_context: { session_id: 's1' } })).reply.result.follow_state, 'active');
  const c8 = await runtime.tool({ repo: 'octo/repo', head: 'feat/8', base: 'main', session_context: { session_id: 's2' } });
  assert.equal((await runtime.tool({ card_id: c8.callId, pr: 8, published: true, session_context: { session_id: 's2' } })).reply.result.follow_state, 'active');
  const c9 = await runtime.tool({ repo: 'octo/repo', head: 'feat/9', base: 'main', session_context: { session_id: 's3' } });
  assert.equal((await runtime.tool({ card_id: c9.callId, pr: 9, published: true, session_context: { session_id: 's3' } })).reply.result.follow_state, 'active');

  scheduler.rows.get('sch-2').status = 'paused';
  scheduler.rows.get('sch-3').model = 'claude-opus-5-5';
  scheduler.rows.get('sch-3').providerId = 'anthropic';
  scheduler.rows.get('sch-3').agentKind = 'claude-code';
  scheduler.rows.get('sch-3').modelAgentKind = 'claude-code';

  // Switching global followModel on PR #7 syncs both #7 (active) and #8 (paused) while leaving #9's manual edit intact.
  await runtime.click(c7.callId, 'prui:settings', { sessionId: 's1' });
  await runtime.click(c7.callId, 'prset:scope:global', { sessionId: 's1' });
  await runtime.click(c7.callId, 'prset:modelPick', { sessionId: 's1', modelSelection: autoRoute });

  assert.equal(scheduler.rows.get('sch-1').providerId, 'xd');
  assert.equal(scheduler.rows.get('sch-1').model, 'auto');
  assert.equal(scheduler.rows.get('sch-1').effort, 'high');
  assert.equal(scheduler.rows.get('sch-2').providerId, 'xd');
  assert.equal(scheduler.rows.get('sch-2').model, 'auto');
  assert.equal(scheduler.rows.get('sch-2').effort, 'high');
  assert.equal(scheduler.rows.get('sch-2').status, 'paused');
  assert.equal(scheduler.rows.get('sch-3').model, 'claude-opus-5-5');
  assert.equal(scheduler.rows.get('sch-3').providerId, 'anthropic');

  // Cancelled picker triggers zero schedule_update calls.
  const updatesBeforeCancel = scheduler.updateAttempts.length;
  await runtime.click(c7.callId, 'prset:modelPick', { sessionId: 's1' });
  assert.equal(scheduler.updateAttempts.length, updatesBeforeCancel);

  // Clearing followModel (跟随当前任务) sends null (never '') for nullable enum/string fields and clears both live schedules.
  await runtime.click(c7.callId, 'prset:modelTask', { sessionId: 's1' });
  const clearPatches = scheduler.updateAttempts.slice(updatesBeforeCancel);
  assert.equal(clearPatches.length, 2);
  for (const patch of clearPatches) {
    assert.equal(patch.agentKind, 'codex');
    assert.equal(patch.modelAgentKind, null);
    assert.equal(patch.model, null);
    assert.equal(patch.providerId, null);
    assert.equal(patch.modelAgentDeviceId, null);
    assert.equal(patch.effort, null);
    assert.equal(patch.fastMode, false);
  }
  assert.equal(scheduler.rows.get('sch-1').model, undefined);
  assert.equal(scheduler.rows.get('sch-1').modelAgentKind, undefined);
  assert.equal(scheduler.rows.get('sch-2').model, undefined);
  assert.equal(scheduler.rows.get('sch-2').modelAgentKind, undefined);

  // Re-enabling lastFollowModel via prset:model syncs both schedules back to Auto · Cindy AI.
  await runtime.click(c7.callId, 'prset:model', { sessionId: 's1' });
  assert.equal(scheduler.rows.get('sch-1').model, 'auto');
  assert.equal(scheduler.rows.get('sch-1').providerId, 'xd');
  assert.equal(scheduler.rows.get('sch-2').model, 'auto');
  assert.equal(scheduler.rows.get('sch-2').providerId, 'xd');

  // Pausing on open PR keeps scheduleDefaults intact across repeated live model syncs.
  await runtime.click(c7.callId, 'pr:stop', { sessionId: 's1' });
  assert.equal(scheduler.rows.get('sch-1').status, 'paused');
  assert.ok(savedCard(runtime, c7.callId).scheduleDefaults);
  scheduler.rows.get('sch-2').status = 'active';
  await runtime.tool({ card_id: c8.callId, pr: 8, session_context: { session_id: 's2' } });
  await runtime.click(c8.callId, 'pr:stop', { sessionId: 's2' });
  assert.equal(scheduler.rows.get('sch-2').status, 'paused');
  assert.ok(savedCard(runtime, c8.callId).scheduleDefaults);
});

test('live followModel sync clears modelGroup, degrades on older hosts, and falls back to task model when bound ACP is rejected', async () => {
  const grouped = {
    agentKind: 'codex', providerId: 'openai', model: 'gpt-6.2-sol', effort: 'high', fastMode: false, modelGroup: 'pr-follow',
  };
  const concreteSame = {
    agentKind: 'codex', providerId: 'openai', model: 'gpt-6.2-sol', effort: 'high', fastMode: false,
  };
  const acpRoute = {
    agentKind: 'acp', providerId: 'acp-plugin:antigravity:agy', model: 'gemini-4-neon', effort: 'xhigh', fastMode: false,
  };

  let rejectModelGroupOnUpdate = false;
  let rejectAcpOnUpdate = false;
  const scheduler = followScheduler({
    onUpdate(args) {
      if (rejectModelGroupOnUpdate && Object.prototype.hasOwnProperty.call(args, 'modelGroup')) {
        return { ok: false, errorCode: 'INVALID_ARGS', message: "Unrecognized key(s) in object: 'modelGroup'" };
      }
      if (rejectAcpOnUpdate && args.modelAgentKind === 'acp') {
        return { ok: false, errorCode: 'INVALID_PARAMS', message: 'This task cannot switch to or from a plugin engine' };
      }
      return null;
    },
  });
  const runtime = createPrRuntime({
    github: prGraphql({ number: 7 }),
    hostApi: scheduler.hostApi,
    kv: { prCard: { autoFollow: true, followModel: { route: grouped, label: 'PR跟进' } } },
    agentModels: [
      { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', providerId: 'openai', providerName: 'OpenAI' },
    ],
    agentModelGroups: [{ id: 'pr-follow', name: 'PR跟进', strategy: 'order', candidateCount: 2 }],
  });

  const c7 = await runtime.tool({ repo: 'octo/repo', head: 'feat/7', base: 'main' });
  assert.equal((await runtime.tool({ card_id: c7.callId, pr: 7, published: true })).reply.result.follow_state, 'active');
  assert.equal(scheduler.rows.get('sch-1').modelGroup, 'pr-follow');

  // Switching from modelGroup to the same concrete 6-field route sends modelGroup: null to clear it.
  await runtime.click(c7.callId, 'prui:settings');
  await runtime.click(c7.callId, 'prset:modelPick', { modelSelection: concreteSame });
  assert.equal(scheduler.updateAttempts.at(-1).modelGroup, null);
  assert.equal(scheduler.rows.get('sch-1').modelGroup, undefined);

  // Older host rejecting modelGroup on schedule_update retries once without modelGroup and keeps Stop authority.
  rejectModelGroupOnUpdate = true;
  const groupedClaude = {
    agentKind: 'cc', providerId: 'anthropic', model: 'claude-sonnet-5-5', effort: '', fastMode: false, modelGroup: 'pr-follow',
  };
  const beforeGroupRetry = scheduler.updateAttempts.length;
  await runtime.click(c7.callId, 'prset:modelPick', { modelSelection: groupedClaude });
  const retryAttempts = scheduler.updateAttempts.slice(beforeGroupRetry);
  assert.equal(retryAttempts.length, 2);
  assert.equal(retryAttempts[0].modelGroup, 'pr-follow');
  assert.equal(retryAttempts[0].effort, null);
  assert.equal(retryAttempts[1].modelGroup, undefined);
  assert.equal(scheduler.rows.get('sch-1').model, 'claude-sonnet-5-5');
  assert.equal(scheduler.rows.get('sch-1').modelAgentKind, 'claude-code');
  assert.equal(scheduler.rows.get('sch-1').effort, undefined);

  // Bound task rejecting ACP falls back to clearing override to task model and sets prFollowModelFallback notice.
  rejectModelGroupOnUpdate = false;
  rejectAcpOnUpdate = true;
  await runtime.click(c7.callId, 'prset:modelPick', { modelSelection: acpRoute });
  assert.equal(scheduler.rows.get('sch-1').model, undefined);
  assert.equal(scheduler.rows.get('sch-1').modelAgentKind, undefined);
  assert.ok(visibleText(runtime.lastCard(c7.callId).html).includes(zhCopy.prFollowModelFallback));

  // Explicitly choosing task model clears the fallback notice without an unnecessary schedule_update.
  const beforeClearNotice = scheduler.updateAttempts.length;
  await runtime.click(c7.callId, 'prset:modelTask');
  assert.equal(scheduler.updateAttempts.length, beforeClearNotice);
  assert.ok(!visibleText(runtime.lastCard(c7.callId).html).includes(zhCopy.prFollowModelFallback));

  // Pausing still works cleanly and preserves model-sync baseline after all retries and fallbacks.
  await runtime.click(c7.callId, 'pr:stop');
  assert.equal(scheduler.rows.get('sch-1').status, 'paused');
  assert.ok(savedCard(runtime, c7.callId).scheduleDefaults);
});

test('live followModel sync discovers peer cards across localized prompts and falls back to schedule_get when schedule_list fails', async () => {
  const initialRoute = { agentKind: 'codex', providerId: 'openai-sub', model: 'gpt-6.2-sol', effort: 'xhigh', fastMode: false };
  const autoRoute = { agentKind: 'codex', providerId: 'xd', model: 'auto', effort: 'high', fastMode: false };

  // Localized prompts (ja / ko / en) created in another session are discovered via schedule_list.
  for (const locale of ['en', 'ja', 'ko']) {
    const scheduler = followScheduler();
    const multiGithub = (request) => {
      const vars = JSON.parse(request.body).variables;
      return jsonResponse({ data: { repository: { pullRequest: {
        number: vars.number, title: `PR #${vars.number}`, url: `https://github.com/${vars.owner}/${vars.name}/pull/${vars.number}`,
        state: 'OPEN', isDraft: false, merged: false, mergeStateStatus: 'CLEAN', reviewDecision: null, baseRefName: 'main',
        commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
        reviewThreads: { nodes: [] },
      } } } });
    };
    const runtime = createPrRuntime({
      locale,
      github: multiGithub,
      hostApi: scheduler.hostApi,
      kv: { prCard: { autoFollow: true, followModel: { route: initialRoute, label: 'GPT-6.2-Sol · OpenAI' } } },
    });
    const peer = await runtime.tool({ repo: 'octo/repo', head: 'feat/peer', base: 'main', session_context: { session_id: 's-peer' } });
    assert.equal((await runtime.tool({ card_id: peer.callId, pr: 11, published: true, session_context: { session_id: 's-peer' } })).reply.result.follow_state, 'active');
    const prePublish = await runtime.tool({ repo: 'octo/repo', head: 'feat/new', base: 'main', session_context: { session_id: 's-cur' } });
    await runtime.click(prePublish.callId, 'prui:settings', { sessionId: 's-cur' });
    await runtime.click(prePublish.callId, 'prset:scope:global', { sessionId: 's-cur' });
    await runtime.click(prePublish.callId, 'prset:modelPick', { sessionId: 's-cur', modelSelection: autoRoute });
    assert.equal(scheduler.rows.get('sch-1').model, 'auto', `locale=${locale} should sync peer schedule`);
    assert.equal(scheduler.rows.get('sch-1').providerId, 'xd');
  }

  // When schedule_list fails transiently, the current card still syncs via schedule_get.
  let failList = false;
  const fallbackScheduler = followScheduler();
  const wrappedHostApi = {
    ...fallbackScheduler.hostApi,
    host: {
      async call(server, tool, args) {
        if (tool === 'schedule_list' && failList) throw new Error('temporary list error');
        return fallbackScheduler.hostApi.host.call(server, tool, args);
      },
    },
  };
  const fallbackRuntime = createPrRuntime({
    github: prGraphql({ number: 7 }),
    hostApi: wrappedHostApi,
    kv: { prCard: { autoFollow: true, followModel: { route: initialRoute, label: 'GPT-6.2-Sol · OpenAI' } } },
  });
  const c7 = await fallbackRuntime.tool({ repo: 'octo/repo', head: 'feat/7', base: 'main' });
  assert.equal((await fallbackRuntime.tool({ card_id: c7.callId, pr: 7, published: true })).reply.result.follow_state, 'active');
  failList = true;
  await fallbackRuntime.click(c7.callId, 'prui:settings');
  await fallbackRuntime.click(c7.callId, 'prset:modelPick', { modelSelection: autoRoute });
  assert.equal(fallbackScheduler.rows.get('sch-1').model, 'auto');
  assert.equal(fallbackScheduler.rows.get('sch-1').providerId, 'xd');
});

test('a click the agent clearly did not receive keeps the ask card; an unclear one stays in progress', async () => {
  const cases = [
    [() => ({ ok: false, errorCode: 'TOKEN_EXPIRED' }), {}, zhCopy.prHandoffFailed],
    // No click token: the plugin's agent capability was not granted, so nothing is sent.
    [undefined, { userActionToken: undefined }, zhCopy.prHandoffFailed],
  ];
  for (const [agentRun, extra, note] of cases) {
    const runtime = createPrRuntime({ agentRun });
    const cardId = (await runtime.tool({ repo: 'octo/repo', head: 'feat/x' })).reply.result.card_id;
    await runtime.click(cardId, 'pr:publish', extra);
    const lines = visibleText(runtime.lastCard(cardId).html);
    assert.equal(lines[0], zhCopy.prAskTitle);
    assert.equal(lines.at(-1), note);
    assert.equal(runtime.agentRuns.length, agentRun ? 1 : 0);
  }

  // The call threw: the agent may have received it, so the buttons must not offer the same action again.
  const unclear = createPrRuntime({ agentRun: () => { throw new Error('bridge closed'); } });
  const cardId = (await unclear.tool({ repo: 'octo/repo', head: 'feat/x' })).reply.result.card_id;
  await unclear.click(cardId, 'pr:publish');
  const card = unclear.lastCard(cardId);
  assert.doesNotMatch(card.html, /<button data-ghost-action="pr:(publish|draft)"/);
  assert.equal(visibleText(card.html).at(-1), zhCopy.prHandoffUnknown);
  assert.equal(card.state, 'working');
});

test('pr_card rejects unusable input and keeps its largest card under the host size limit', async () => {
  const runtime = createPrRuntime();
  assert.equal((await runtime.tool({ head: 'feat/x' })).reply.message, zhCopy.prNeedRepo);
  assert.equal((await runtime.tool({ repo: 'octo/repo' })).reply.message, zhCopy.prNeedHead);
  assert.equal((await runtime.tool({ repo: 'octo/repo', pr: 'pull/abc' })).reply.message, zhCopy.prBadPr);
  assert.equal((await runtime.tool({ card_id: '../escape' })).reply.message, zhCopy.prBadCardId);

  const files = Array.from({ length: 80 }, (_, i) => ({ path: `packages/module-${i}/index.ts`, additions: 1000 + i, deletions: i }));
  const ask = await runtime.tool({ repo: 'octo/repo', head: `feat/${'x'.repeat(250)}`, base: 'main', commits: 99, files, files_total: 80 });
  const cardId = ask.reply.result.card_id;
  await runtime.click(cardId, 'prui:settings');
  const { html } = runtime.lastCard(cardId);
  assert.ok(Buffer.byteLength(html) < 32 * 1024, `${Buffer.byteLength(html)} bytes`);

  // Uncommitted changes: the card reports files only, never "0 commits".
  const pending = await runtime.tool({ repo: 'octo/repo', head: 'feat/x', base: 'main', commits: 0, files_total: 1 });
  assert.equal(visibleText(runtime.lastCard(pending.reply.result.card_id).html)[2], `feat/x → main · ${zhCopy.prFileOne}`);
});


test('idle cards in different tasks stay interactive without automatically following', async () => {
  const runtime = createPrRuntime({ github: prGraphql(), kv: { prCard: { autoFollow: true, autoRename: true } } });
  const [first, second] = await Promise.all([
    runtime.tool({ repo: 'octo/repo', pr: 42 }),
    runtime.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's2' } }),
  ]);
  for (const card of [first, second]) {
    assert.equal(card.reply.ok, true);
    assert.equal(card.reply.result.disposition, undefined);
    assert.equal(card.reply.result.todo, undefined);
    assert.match(runtime.lastCard(card.callId).html, /data-ghost-action="pr:follow"/);
  }
  assert.notEqual(first.reply.result.card_id, second.reply.result.card_id);
  assert.equal(runtime.agentRuns.length, 0);
  assert.equal(runtime.files.size, 2);
});

test('concurrent follow claims reserve one task and render the other card as status plus task link', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const [first, second] = await Promise.all([
    runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true }),
    runtime.tool({ repo: 'OCTO/REPO', pr: 42, claim_follow: true, session_context: { session_id: 's2' } }),
  ]);
  assert.equal(first.reply.result.follow_claimed, true);
  assert.equal(second.reply.result.follow_claimed, false);
  assert.equal(second.reply.result.disposition, 'existing_task');
  assert.equal(second.reply.result.card_id, second.callId);
  assert.equal(second.reply.result.task_url, 'cindy://session/s1');
  assert.deepEqual(second.reply.result.todo, []);
  const html = runtime.lastCard(second.callId).html;
  assert.match(html, /其他任务正在开启跟进/);
  assert.match(html, /data-ghost-session-link="cindy:\/\/session\/s1"/);
  assert.match(html, /data-ghost-pr-status="octo\/repo#42"/);
  assert.deepEqual([...html.matchAll(/data-ghost-action="([^"]+)"/g)].map(match => match[1]), ['pr:open-task']);
  assert.doesNotMatch(html, /data-ghost-task-archive/);
});

test('simultaneous clicks on previously idle cards hand off once and redraw the stale card', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const a = await runtime.tool({ repo: 'octo/repo', pr: 42 });
  const b = await runtime.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's2' } });
  await Promise.all([
    runtime.click(b.callId, 'pr:follow', { sessionId: 's2' }),
    runtime.click(a.callId, 'pr:follow'),
  ]);
  assert.equal(runtime.agentRuns.length, 1);
  assert.equal(runtime.agentRuns[0].event.card_id, b.callId);
  assert.match(runtime.lastCard(a.callId).html, /data-ghost-session-link="cindy:\/\/session\/s2"/);
  assert.deepEqual([...runtime.lastCard(a.callId).html.matchAll(/data-ghost-action="([^"]+)"/g)].map(match => match[1]), ['pr:open-task']);
});

test('pausing retains the reservation; after confirmed removal the user can follow in a different task', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const a = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true });
  await runtime.click(a.callId, 'pr:stop');
  const stopping = await runtime.tool({ card_id: a.callId, claim_follow: true });
  assert.equal(stopping.reply.result.follow_claimed, false);
  const b = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
  assert.equal(b.reply.result.follow_claimed, false);
  assert.match(runtime.lastCard(b.callId).html, /其他任务正在停止跟进/);
  const paused = await runtime.tool({ card_id: a.callId, paused_schedule_id: 'schedule-1' });
  assert.equal(paused.reply.result.follow_state, 'paused');
  const stopped = await runtime.tool({ card_id: a.callId, following: false, claim_follow: true });
  assert.equal(stopped.reply.result.follow_claimed, false);
  const available = await runtime.tool({ card_id: b.callId, session_context: { session_id: 's2' } });
  assert.equal(available.reply.result.disposition, undefined);
  assert.match(runtime.lastCard(b.callId).html, /data-ghost-action="pr:follow"/);
  await runtime.click(b.callId, 'pr:follow', { sessionId: 's2' });
  assert.equal(runtime.agentRuns.length, 2);
  await runtime.tool({ card_id: b.callId, following: true, session_context: { session_id: 's2' } });
  const old = await runtime.tool({ card_id: a.callId });
  assert.equal(old.reply.result.task_url, 'cindy://session/s2');
  assert.match(runtime.lastCard(a.callId).html, /其他任务正在跟进/);
});

test('same task reuses its card and foreign updates cannot change the active follower', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const first = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true });
  const again = await runtime.tool({ repo: 'octo/repo', pr: 42 });
  assert.equal(again.reply.result.card_id, first.callId);
  const before = runtime.files.get(`pr-cards/${first.callId}.json`);
  const foreign = await runtime.tool({ card_id: first.callId, to_latest: true, following: false,
    session_context: { session_id: 's2' } });
  assert.equal(foreign.reply.result.disposition, 'existing_task');
  await runtime.click(first.callId, 'pr:stop', { sessionId: 's2' });
  assert.equal(runtime.agentRuns.length, 0);
  assert.equal(runtime.files.get(`pr-cards/${first.callId}.json`), before);
});

test('follow reservations survive restart and missing context cannot create cards', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true });
  const restarted = createPrRuntime({ files: runtime.files, github: prGraphql() });
  const foreign = await restarted.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's2' } });
  assert.equal(foreign.reply.result.disposition, 'existing_task');
  const missing = await restarted.tool({ repo: 'octo/repo', pr: 43, session_context: null });
  assert.equal(missing.reply.ok, false);
  assert.equal(restarted.files.size, 2);
});

test('legacy active follow-ups block new claims until refreshed explicitly in their original task', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const original = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true });
  const path = `pr-cards/${original.callId}.json`;
  const legacy = JSON.parse(runtime.files.get(path));
  delete legacy.sessionId;
  runtime.files.set(path, JSON.stringify(legacy));
  const duplicate = await runtime.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's2' } });
  assert.equal(duplicate.reply.ok, false);
  const refresh = await runtime.tool({ card_id: original.callId });
  assert.equal(refresh.reply.ok, true);
  assert.equal(JSON.parse(runtime.files.get(path)).sessionId, 's1');
});

test('unpublished cards do not own a branch and corrupt history prevents follow claims', async () => {
  const runtime = createPrRuntime();
  await runtime.tool({ repo: 'octo/repo', head: 'feature' });
  const other = await runtime.tool({ repo: 'octo/repo', head: 'feature', session_context: { session_id: 's2' } });
  assert.equal(other.reply.ok, true);
  assert.equal(other.reply.result.disposition, undefined);
  runtime.files.set('pr-cards/broken.json', '{');
  const failed = await runtime.tool({ repo: 'octo/repo', head: 'another', claim_follow: true });
  assert.equal(failed.reply.ok, false);
  assert.equal(runtime.files.size, 3);
});

test('active follow reservations are not pruned when card history exceeds retention', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const first = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true });
  for (let i = 0; i < 205; i++) {
    runtime.files.set(`pr-cards/old-${i}.json`, JSON.stringify({ id: `old-${i}`, repo: 'other/repo', stage: 'closed' }));
  }
  await runtime.tool({ repo: 'other/repo', head: 'new' });
  assert.ok(runtime.files.has(`pr-cards/${first.callId}.json`));
  const other = await runtime.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's2' } });
  assert.equal(other.reply.result.disposition, 'existing_task');
});

test('draft and open PR cards survive heavy merged/closed card and dead-alias churn and remain clickable', async () => {
  let isDraft = true;
  const runtime = createPrRuntime({
    github: (request) => {
      const { query, variables } = JSON.parse(request.body);
      if (query.includes('markPullRequestReadyForReview')) {
        isDraft = false;
        return jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
      }
      if (query.includes('{id}}}')) {
        return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_kwDO_draft' } } } });
      }
      if (variables?.name === 'other') {
        return prGraphql({ repo: 'other', number: 99, draft: false })(request);
      }
      return prGraphql({ number: 12453, draft: isDraft })(request);
    },
  });
  const draft = await runtime.tool({ repo: 'octo/repo', pr: 12453, published: true });
  const openIdle = await runtime.tool({ repo: 'octo/other', pr: 99, session_context: { session_id: 's2' } });
  const ask = await runtime.tool({ repo: 'octo/other', head: 'feat/pending', session_context: { session_id: 's3' } });
  assert.equal(draft.reply.ok, true);
  assert.equal(openIdle.reply.ok, true);
  assert.equal(ask.reply.ok, true);

  // Populate dead aliases and 210 newer merged/closed cards (including moved merged cards with live aliases).
  for (let i = 0; i < 30; i++) {
    runtime.files.set(`pr-cards/dangling-${i}.json`, JSON.stringify({ id: `dangling-${i}`, alias: `gone-${i}` }));
  }
  for (let i = 0; i < 210; i++) {
    const id = `ended-${i}`;
    const anchor = `ended-anchor-${i}`;
    runtime.files.set(`pr-cards/${id}.json`, JSON.stringify({ id, repo: 'other/repo', stage: i % 2 ? 'merged' : 'closed', anchor }));
    runtime.files.set(`pr-cards/${anchor}.json`, JSON.stringify({ id: anchor, alias: id }));
  }

  await runtime.tool({ repo: 'other/repo', head: 'trigger-prune', session_context: { session_id: 's4' } });

  // All dangling aliases are cleaned up; old draft/open/ask cards survive; finished cards and their live aliases were evicted atomically.
  for (let i = 0; i < 30; i++) assert.equal(runtime.files.has(`pr-cards/dangling-${i}.json`), false);
  assert.ok(runtime.files.has(`pr-cards/${draft.callId}.json`));
  assert.ok(runtime.files.has(`pr-cards/${openIdle.callId}.json`));
  assert.ok(runtime.files.has(`pr-cards/${ask.callId}.json`));
  assert.ok(runtime.files.size <= 200);
  // Every evicted finished card also deleted its live alias (zero dangling aliases left behind).
  for (let i = 0; i < 210; i++) {
    assert.equal(runtime.files.has(`pr-cards/ended-${i}.json`), runtime.files.has(`pr-cards/ended-anchor-${i}.json`));
  }

  // Clicking "Mark ready for review" on the surviving draft PR card works normally.
  await runtime.click(draft.callId, 'pr:ready');
  assert.equal(isDraft, false);
  assert.equal(JSON.parse(runtime.files.get(`pr-cards/${draft.callId}.json`)).pr.draft, false);
  assert.equal(runtime.notices().length, 0);
});

test('repeated to_latest moves remove superseded aliases and roll back the new alias on save failure', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const first = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true });
  const cardId = first.callId;
  const move1 = await runtime.tool({ card_id: cardId, pr: 42, to_latest: true });
  assert.ok(runtime.files.has(`pr-cards/${cardId}.json`));
  assert.ok(runtime.files.has(`pr-cards/${move1.callId}.json`));

  // Moving a second time deletes move1's now-superseded alias while keeping cardId and move2.
  const move2 = await runtime.tool({ card_id: cardId, pr: 42, to_latest: true });
  assert.ok(runtime.files.has(`pr-cards/${cardId}.json`));
  assert.equal(runtime.files.has(`pr-cards/${move1.callId}.json`), false);
  assert.ok(runtime.files.has(`pr-cards/${move2.callId}.json`));
  assert.equal(runtime.files.size, 2);

  // If savePrCard fails after writing the new alias, roll back the new alias and preserve move2.
  let writes = 0;
  const rollbackRuntime = createPrRuntime({
    github: prGraphql(),
    files: new Map(runtime.files),
    failWrites: () => ++writes === 2,
  });
  const failedMove = await rollbackRuntime.tool({ card_id: cardId, pr: 42, to_latest: true });
  assert.equal(failedMove.reply.ok, false);
  assert.ok(rollbackRuntime.files.has(`pr-cards/${cardId}.json`));
  assert.ok(rollbackRuntime.files.has(`pr-cards/${move2.callId}.json`));
  assert.equal(rollbackRuntime.files.has(`pr-cards/${failedMove.callId}.json`), false);
});

test('pruning preserves live anchor aliases of active and open cards and cleans superseded aliases', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const active = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true });
  const activeMove = await runtime.tool({ card_id: active.callId, pr: 42, to_latest: true });
  // Plant an older superseded alias from a pre-fix version pointing at active.
  runtime.files.set('pr-cards/old-superseded.json', JSON.stringify({ id: 'old-superseded', alias: active.callId }));
  for (let i = 0; i < 205; i++) {
    runtime.files.set(`pr-cards/closed-${i}.json`, JSON.stringify({ id: `closed-${i}`, repo: 'other/repo', stage: 'closed' }));
  }

  await runtime.tool({ repo: 'other/repo', head: 'fresh', session_context: { session_id: 's2' } });
  assert.equal(runtime.files.has('pr-cards/old-superseded.json'), false);
  assert.ok(runtime.files.has(`pr-cards/${active.callId}.json`));
  assert.ok(runtime.files.has(`pr-cards/${activeMove.callId}.json`), 'live anchor alias must never be pruned while owner survives');

  await runtime.click(activeMove.callId, 'pr:stop');
  assert.equal(runtime.agentRuns.at(-1).event.card_id, active.callId);
});

test('clicking a moved card whose anchor alias was previously pruned self-heals by anchor lookup', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const active = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true });
  const moved = await runtime.tool({ card_id: active.callId, pr: 42, to_latest: true });
  // Simulate an older version's pruning having deleted the live anchor alias file.
  runtime.files.delete(`pr-cards/${moved.callId}.json`);
  assert.equal(runtime.files.has(`pr-cards/${moved.callId}.json`), false);

  // A cross-session click must stay rejected without repairing or mutating disk state.
  await runtime.click(moved.callId, 'pr:stop', { sessionId: 'other-session' });
  assert.equal(runtime.files.has(`pr-cards/${moved.callId}.json`), false);
  assert.equal(runtime.notices().length, 0);
  assert.equal(runtime.agentRuns.length, 0);

  await runtime.click(moved.callId, 'pr:stop');
  assert.equal(runtime.agentRuns.at(-1).event.card_id, active.callId);
  assert.equal(runtime.notices().length, 0);
  // The missing alias file was restored for O(1) subsequent clicks.
  assert.deepEqual(JSON.parse(runtime.files.get(`pr-cards/${moved.callId}.json`)), { id: moved.callId, alias: active.callId });
});

test('pruning fails closed for aliases pointing to unreadable records or truncated listings', async () => {
  for (const mode of ['unreadable', 'truncated']) {
    const runtime = createPrRuntime({
      github: prGraphql(),
      failReads: mode === 'unreadable' ? (path) => path === 'pr-cards/unreadable-owner.json' : false,
      listTruncated: mode === 'truncated',
    });
    if (mode === 'unreadable') {
      runtime.files.set('pr-cards/unreadable-owner.json', JSON.stringify({ id: 'unreadable-owner', repo: 'o/r', stage: 'open', anchor: 'alias-keep' }));
    }
    runtime.files.set('pr-cards/alias-keep.json', JSON.stringify({ id: 'alias-keep', alias: 'unreadable-owner' }));
    for (let i = 0; i < 205; i++) {
      runtime.files.set(`pr-cards/closed-${i}.json`, JSON.stringify({ id: `closed-${i}`, repo: 'other/repo', stage: 'closed' }));
    }
    await runtime.tool({ repo: 'other/repo', head: 'trigger', session_context: { session_id: 's2' } });
    assert.ok(runtime.files.has('pr-cards/alias-keep.json'), `${mode}: alias to unverified target must not be deleted`);
  }
});

test('hard ceiling evicts finished, then ask, then idle open cards while never evicting active or in-flight cards', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const active = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true });
  const activeMove = await runtime.tool({ card_id: active.callId, pr: 42, to_latest: true });
  const publishing = await runtime.tool({ repo: 'octo/repo', head: 'feat/publishing', session_context: { session_id: 's-pub' } });
  const publishingMove = await runtime.tool({ card_id: publishing.callId, commits: 1, to_latest: true, session_context: { session_id: 's-pub' } });
  await runtime.click(publishingMove.callId, 'pr:publish', { sessionId: 's-pub' });
  assert.equal(JSON.parse(runtime.files.get(`pr-cards/${publishing.callId}.json`)).stage, 'publishing');
  runtime.files.set('pr-cards/unreconciled-sched.json', JSON.stringify({ id: 'unreconciled-sched', repo: 'o/r', stage: 'open', scheduleAction: 'start', pr: { number: 7001, draft: false } }));
  runtime.files.set('pr-cards/uncertain-ready.json', JSON.stringify({ id: 'uncertain-ready', repo: 'o/r', stage: 'open', readyUncertain: true, pr: { number: 7002, draft: true } }));
  // Fill past PR_CARD_MAX (1000): 40 finished + 500 ask + 500 idle open + protected cards.
  for (let i = 0; i < 40; i++) {
    runtime.files.set(`pr-cards/fin-${i}.json`, JSON.stringify({ id: `fin-${i}`, repo: 'o/r', stage: 'merged' }));
  }
  for (let i = 0; i < 500; i++) {
    runtime.files.set(`pr-cards/ask-${i}.json`, JSON.stringify({ id: `ask-${i}`, repo: 'o/r', stage: 'ask' }));
  }
  for (let i = 0; i < 500; i++) {
    runtime.files.set(`pr-cards/open-${i}.json`, JSON.stringify({ id: `open-${i}`, repo: 'o/r', stage: 'open', pr: { number: i + 1, draft: true } }));
  }

  await runtime.tool({ repo: 'other/repo', head: 'overflow', session_context: { session_id: 's2' } });
  assert.ok(runtime.files.size <= 1000);
  // Active and in-flight cards (including publishing + its live alias) survive.
  assert.ok(runtime.files.has(`pr-cards/${active.callId}.json`));
  assert.ok(runtime.files.has(`pr-cards/${activeMove.callId}.json`));
  assert.ok(runtime.files.has(`pr-cards/${publishing.callId}.json`));
  assert.ok(runtime.files.has(`pr-cards/${publishingMove.callId}.json`));
  assert.ok(runtime.files.has('pr-cards/unreconciled-sched.json'));
  assert.ok(runtime.files.has('pr-cards/uncertain-ready.json'));
  // All 40 finished cards and the oldest ask cards were evicted before touching any open draft card.
  for (let i = 0; i < 40; i++) assert.equal(runtime.files.has(`pr-cards/fin-${i}.json`), false);
  assert.equal(runtime.files.has('pr-cards/ask-0.json'), false);
  assert.ok(runtime.files.has('pr-cards/open-0.json'));

  // Even when idle open cards alone exceed PR_CARD_MAX, oldest idle open cards are trimmed while active and in-flight cards survive.
  for (let i = 500; i < 1100; i++) {
    runtime.files.set(`pr-cards/open-${i}.json`, JSON.stringify({ id: `open-${i}`, repo: 'o/r', stage: 'open', pr: { number: i + 1, draft: true } }));
  }
  await runtime.tool({ repo: 'other/repo', head: 'overflow-2', session_context: { session_id: 's3' } });
  assert.ok(runtime.files.size <= 1000);
  assert.ok(runtime.files.has(`pr-cards/${active.callId}.json`));
  assert.ok(runtime.files.has(`pr-cards/${activeMove.callId}.json`));
  assert.ok(runtime.files.has(`pr-cards/${publishing.callId}.json`));
  assert.ok(runtime.files.has(`pr-cards/${publishingMove.callId}.json`));
  assert.ok(runtime.files.has('pr-cards/unreconciled-sched.json'));
  assert.ok(runtime.files.has('pr-cards/uncertain-ready.json'));
  assert.equal(runtime.files.has('pr-cards/open-0.json'), false);
  assert.ok(runtime.files.has('pr-cards/open-1099.json'));
});

test('a newly shown ask or merged card is never immediately evicted by its own prune when open cards saturate PR_CARD_MAX', async () => {
  const runtime = createPrRuntime({ github: prGraphql({ merged: true }) });
  for (let i = 0; i < 1000; i++) {
    runtime.files.set(`pr-cards/open-${i}.json`, JSON.stringify({ id: `open-${i}`, repo: 'o/r', stage: 'open', pr: { number: i + 1, draft: true } }));
  }

  // Creating a new ask card evicts the oldest idle open card instead of the card just shown.
  const ask = await runtime.tool({ repo: 'octo/repo', head: 'feat/new-ask', session_context: { session_id: 's-ask' } });
  assert.equal(ask.reply.ok, true);
  assert.ok(runtime.files.has(`pr-cards/${ask.callId}.json`));
  assert.equal(runtime.files.has('pr-cards/open-0.json'), false);
  assert.ok(runtime.files.size <= 1000);
  await runtime.click(ask.callId, 'pr:publish', { sessionId: 's-ask' });
  assert.equal(runtime.notices().length, 0);
  assert.equal(runtime.agentRuns.at(-1).event.card_id, ask.callId);

  // Creating a new merged card under the same saturation also keeps the newly shown card usable.
  const merged = await runtime.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's-merged' } });
  assert.equal(merged.reply.ok, true);
  assert.ok(runtime.files.has(`pr-cards/${merged.callId}.json`));
  assert.equal(runtime.files.has('pr-cards/open-1.json'), false);
  await runtime.click(merged.callId, 'prui:settings', { sessionId: 's-merged' });
  assert.equal(runtime.notices().length, 0);
});

test('newer ask cards survive subsequent prunes from other tasks when old idle open cards saturate PR_CARD_MAX', async () => {
  const fileMtimes = new Map();
  const baseTime = 1_796_000_000_000;
  const files = new Map();
  for (let i = 0; i < 999; i++) {
    const p = `pr-cards/old-open-${i}.json`;
    files.set(p, JSON.stringify({ id: `old-open-${i}`, repo: 'o/r', stage: 'open', pr: { number: i + 1, draft: false } }));
    fileMtimes.set(p, baseTime + i * 1000);
  }
  const runtime = createPrRuntime({
    github: (request) => {
      const { variables } = JSON.parse(request.body);
      return prGraphql({ owner: variables?.owner || 'other', repo: variables?.name || 'repo', number: variables?.number || 42 })(request);
    },
    files,
    realStatMeta: true,
    fileMtimes,
  });

  const ask = await runtime.tool({ repo: 'octo/repo', head: 'feat/jolly-edison', base: 'main', session_context: { session_id: 's-ask' } });
  assert.equal(ask.reply.ok, true);
  fileMtimes.set(`pr-cards/${ask.callId}.json`, baseTime + 2_000_000);

  // Subsequent PR card writes from unrelated tasks must evict the oldest idle open cards, never the newer ask card.
  for (let i = 0; i < 5; i++) {
    const other = await runtime.tool({ repo: 'other/repo', pr: 2000 + i, session_context: { session_id: `s-other-${i}` } });
    assert.equal(other.reply.ok, true);
    fileMtimes.set(`pr-cards/${other.callId}.json`, baseTime + 2_100_000 + i * 1000);
  }

  assert.ok(runtime.files.size <= 1000);
  assert.ok(runtime.files.has(`pr-cards/${ask.callId}.json`), 'recent ask card must survive newer writes from other tasks');
  assert.equal(runtime.files.has('pr-cards/old-open-0.json'), false, 'oldest idle open cards must be evicted first');

  await runtime.click(ask.callId, 'pr:publish', { sessionId: 's-ask' });
  assert.equal(runtime.notices().length, 0);
  assert.equal(runtime.agentRuns.at(-1).event.card_id, ask.callId);
});

test('prune evicts finished and stale open cards whose schedules were deleted while keeping live schedules and failing closed on list errors', async () => {
  const sched = followScheduler();
  sched.rows.set('sch-live-merged', { id: 'sch-live-merged', status: 'paused', targetSessionId: 's-live-m' });
  sched.rows.set('sch-live-open', { id: 'sch-live-open', status: 'active', targetSessionId: 's-live-o' });
  const runtime = createPrRuntime({ github: prGraphql(), hostApi: sched.hostApi });

  // 120 merged cards whose paused/active schedules no longer exist in the scheduler (with live anchor aliases).
  for (let i = 0; i < 120; i++) {
    const id = `stale-merged-${i}`;
    const anchor = `stale-merged-anchor-${i}`;
    runtime.files.set(`pr-cards/${id}.json`, JSON.stringify({
      id,
      repo: 'o/r',
      stage: 'merged',
      following: i % 5 === 0,
      scheduleId: `sch-gone-m-${i}`,
      scheduleStatus: i % 5 === 0 ? null : 'paused',
      anchor,
    }));
    runtime.files.set(`pr-cards/${anchor}.json`, JSON.stringify({ id: anchor, alias: id }));
  }
  runtime.files.set('pr-cards/live-merged.json', JSON.stringify({
    id: 'live-merged',
    repo: 'o/r',
    stage: 'merged',
    following: false,
    scheduleId: 'sch-live-merged',
    scheduleStatus: 'paused',
  }));
  runtime.files.set('pr-cards/live-open.json', JSON.stringify({
    id: 'live-open',
    repo: 'o/r',
    stage: 'open',
    following: true,
    scheduleId: 'sch-live-open',
  }));
  runtime.files.set('pr-cards/stale-custom-merged.json', JSON.stringify({
    id: 'stale-custom-merged',
    repo: 'o/r',
    stage: 'merged',
    following: false,
    scheduleId: null,
    scheduleStatus: 'unverified',
    scheduleCustomId: 'sch-custom-gone',
  }));

  await runtime.tool({ repo: 'other/repo', head: 'trigger-clean', session_context: { session_id: 's-clean' } });
  assert.ok(runtime.files.size <= 200, `dead merged schedules should prune down to PR_CARD_KEEP, got ${runtime.files.size}`);
  assert.ok(runtime.files.has('pr-cards/live-merged.json'), 'merged card whose leftover schedule still exists stays protected');
  assert.ok(runtime.files.has('pr-cards/live-open.json'), 'open card with live schedule stays protected');
  assert.equal(runtime.files.has('pr-cards/stale-merged-0.json'), false);
  assert.equal(runtime.files.has('pr-cards/stale-merged-anchor-0.json'), false);

  // Under PR_CARD_MAX overflow, stale open cards with deleted schedules are evictable while live open cards survive.
  for (let i = 0; i < 1010; i++) {
    runtime.files.set(`pr-cards/stale-open-${i}.json`, JSON.stringify({
      id: `stale-open-${i}`,
      repo: 'o/r',
      stage: 'open',
      following: true,
      scheduleId: `sch-gone-o-${i}`,
      pr: { number: i + 1, draft: false },
    }));
  }
  await runtime.tool({ repo: 'other/repo', head: 'trigger-open-overflow', session_context: { session_id: 's-over' } });
  assert.ok(runtime.files.size <= 1000);
  assert.ok(runtime.files.has('pr-cards/live-open.json'));
  assert.ok(runtime.files.has('pr-cards/live-merged.json'));
  assert.equal(runtime.files.has('pr-cards/stale-open-0.json'), false);

  // Transient schedule_list error fails closed so schedule-bound cards are never evicted on a glitch.
  const failSched = followScheduler({ failList: true });
  const failRuntime = createPrRuntime({ github: prGraphql(), hostApi: failSched.hostApi });
  for (let i = 0; i < 210; i++) {
    failRuntime.files.set(`pr-cards/maybe-live-${i}.json`, JSON.stringify({
      id: `maybe-live-${i}`,
      repo: 'o/r',
      stage: 'merged',
      following: false,
      scheduleId: `sch-${i}`,
      scheduleStatus: 'paused',
    }));
  }
  await failRuntime.tool({ repo: 'other/repo', head: 'trigger-fail-closed', session_context: { session_id: 's-fc' } });
  assert.ok(failRuntime.files.has('pr-cards/maybe-live-0.json'), 'transient schedule_list failure must fail closed');
});

test('prune falls back from compact schedule_list on INVALID_ARGS and cleans legacy host paused merged cards', async () => {
  const baseSched = followScheduler();
  let sawCompact = false;
  let sawPlain = false;
  const compatHostApi = {
    ...baseSched.hostApi,
    host: {
      async call(server, tool, args) {
        if (tool === 'schedule_list' && args.compact) {
          sawCompact = true;
          return {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify({ ok: false, errorCode: 'INVALID_ARGS', message: 'unrecognized key compact' }) }],
          };
        }
        if (tool === 'schedule_list' && !args.compact) sawPlain = true;
        return baseSched.hostApi.host.call(server, tool, args);
      },
    },
  };
  const compatRuntime = createPrRuntime({ github: prGraphql(), hostApi: compatHostApi });
  for (let i = 0; i < 210; i++) {
    compatRuntime.files.set(`pr-cards/old-m-${i}.json`, JSON.stringify({
      id: `old-m-${i}`,
      repo: 'o/r',
      stage: 'merged',
      following: false,
      scheduleId: `gone-${i}`,
      scheduleStatus: 'paused',
    }));
  }
  await compatRuntime.tool({ repo: 'other/repo', head: 'compat-prune', session_context: { session_id: 's-compat' } });
  assert.equal(sawCompact, true);
  assert.equal(sawPlain, true);
  assert.ok(compatRuntime.files.size <= 200);

  // Legacy host without cindy_scheduler still prunes historical paused/expired merged cards.
  const legacyRuntime = createPrRuntime({ github: prGraphql() });
  for (let i = 0; i < 210; i++) {
    legacyRuntime.files.set(`pr-cards/legacy-m-${i}.json`, JSON.stringify({
      id: `legacy-m-${i}`,
      repo: 'o/r',
      stage: 'merged',
      following: false,
      scheduleId: `legacy-sch-${i}`,
      scheduleStatus: 'paused',
    }));
  }
  await legacyRuntime.tool({ repo: 'other/repo', head: 'legacy-prune', session_context: { session_id: 's-legacy' } });
  assert.ok(legacyRuntime.files.size <= 200);
  assert.equal(legacyRuntime.files.has('pr-cards/legacy-m-0.json'), false);
});

test('recent merged cards stay available for settings clicks while under the hard ceiling', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  for (let i = 0; i < 210; i++) {
    runtime.files.set(`pr-cards/open-${i}.json`, JSON.stringify({ id: `open-${i}`, repo: 'o/r', stage: 'open', pr: { number: i + 1, draft: true } }));
  }
  for (let i = 0; i < 5; i++) {
    runtime.files.set(`pr-cards/recent-merged-${i}.json`, JSON.stringify({ id: `recent-merged-${i}`, repo: 'o/r', stage: 'merged', sessionId: 's1', pr: { number: 900 + i, url: `https://github.com/o/r/pull/${900 + i}` } }));
  }
  await runtime.tool({ repo: 'other/repo', head: 'new-branch', session_context: { session_id: 's2' } });
  for (let i = 0; i < 5; i++) {
    assert.ok(runtime.files.has(`pr-cards/recent-merged-${i}.json`));
  }
});

test('clicking an expired or unreadable PR card notifies the user without overwriting card HTML', async () => {
  const mobilePageId = '12345678-1234-1234-1234-123456789abc';
  for (const locale of hostLocales) {
    const runtime = createPrRuntime({ locale });
    const missingId = 'a2ac04c1-139e-449b-befa-40463de1d251';
    await runtime.click(missingId, 'pr:ready', { mobilePageId });
    assert.equal(runtime.cards(missingId).length, 0, 'must not destroy original card HTML');
    assert.equal(runtime.notices().length, 1);
    assert.equal(runtime.notices()[0].tone, 'warning');
    assert.equal(runtime.notices()[0].mobilePageId, mobilePageId);
    assert.ok(runtime.notices()[0].text.length > 0 && runtime.notices()[0].text.length <= 200);
    if (locale === 'ko') assert.doesNotMatch(runtime.notices()[0].text, hanRe);

    const errRuntime = createPrRuntime({ locale, failReads: true });
    await errRuntime.click(missingId, 'pr:ready');
    assert.equal(errRuntime.cards(missingId).length, 0);
    assert.equal(errRuntime.notices().length, 1);
    assert.equal(errRuntime.notices()[0].tone, 'error');
    assert.equal(errRuntime.notices()[0].mobilePageId, undefined);
    assert.ok(errRuntime.notices()[0].text.length > 0 && errRuntime.notices()[0].text.length <= 200);
    if (locale === 'ko') assert.doesNotMatch(errRuntime.notices()[0].text, hanRe);
  }

  // Cross-session click on an existing card stays silently rejected without notifying.
  const cross = createPrRuntime({ github: prGraphql() });
  const owned = await cross.tool({ repo: 'octo/repo', pr: 42 });
  await cross.click(owned.callId, 'pr:follow', { sessionId: 'other-session' });
  assert.equal(cross.notices().length, 0);
  assert.equal(cross.agentRuns.length, 0);
});

test('other-task refresh reuses its local card and reads status without changing the follower', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const owner = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true });
  const ownerPath = `pr-cards/${owner.callId}.json`;
  const before = runtime.files.get(ownerPath);
  const ref = await runtime.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's2' } });
  runtime.setGithub(prGraphql({ ci: 'FAILURE', threads: [false] }));
  const refresh = await runtime.tool({ card_id: ref.reply.result.card_id, following: true,
    to_latest: true, session_context: { session_id: 's2' } });
  assert.equal(refresh.reply.result.card_id, ref.callId);
  // The read-only card moves like any other card: the old place becomes a stub, the local card_id stays.
  assert.equal(runtime.lastCard(ref.callId).sourceCallId, refresh.callId);
  assert.equal(runtime.lastCard(ref.callId).supersededBy, refresh.callId);
  assert.match(runtime.lastCard(refresh.callId).html, /CI 未通过/);
  assert.equal(runtime.files.get(ownerPath), before);
  assert.equal(runtime.files.size, 3);
  await runtime.click(refresh.callId, 'pr:follow', { sessionId: 's2' });
  assert.equal(runtime.agentRuns.length, 0);
});

test('without a card surface, a follow claim still succeeds, blocks other tasks and can be released', async () => {
  const runtime = createPrRuntime({ github: prGraphql(), refuseCards: true });
  const claimed = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true });
  assert.equal(claimed.reply.ok, true);
  assert.equal(claimed.reply.result.follow_claimed, true);
  assert.equal(claimed.reply.result.card_shown, false);
  const other = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
  assert.equal(other.reply.ok, true);
  assert.equal(other.reply.result.disposition, 'existing_task');
  assert.equal(other.reply.result.card_shown, false);
  // Releasing without a card is not undone by the failed redraw.
  const released = await runtime.tool({ card_id: claimed.reply.result.card_id, following: false });
  assert.equal(released.reply.ok, true);
  const retaken = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
  assert.equal(retaken.reply.result.follow_claimed, true);
});

test('a refused card on a plain refresh still releases a reservation that call added', async () => {
  const options = { github: prGraphql(), kv: { prCard: { autoFollow: true } } };
  const runtime = createPrRuntime(options);
  const ask = await runtime.tool({ repo: 'octo/repo', head: 'feature' });
  options.refuseCards = true;
  const refused = await runtime.tool({ card_id: ask.callId, pr: 42 });
  assert.equal(refused.reply.ok, false);
  options.refuseCards = false;
  const other = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
  assert.equal(other.reply.result.follow_claimed, true);
});

test('merged cards cannot claim following and other-task references cannot archive the viewing task', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  await runtime.tool({ repo: 'octo/repo', pr: 42, following: true });
  runtime.setGithub(prGraphql({ merged: true }));
  const ref = await runtime.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's2' } });
  const html = runtime.lastCard(ref.callId).html;
  assert.match(html, /已合并/);
  assert.deepEqual([...html.matchAll(/data-ghost-action="([^"]+)"/g)].map(match => match[1]), ['pr:open-task']);
  assert.doesNotMatch(html, /data-ghost-task-archive/);
  const ended = createPrRuntime({ github: prGraphql({ merged: true }) });
  assert.equal((await ended.tool({ repo: 'octo/repo', pr: 42, claim_follow: true })).reply.result.follow_claimed, false);
});

test('publishing with auto-follow reserves the originating task before returning its todo', async () => {
  const runtime = createPrRuntime({ github: prGraphql(), kv: { prCard: { autoFollow: true } } });
  const ask = await runtime.tool({ repo: 'octo/repo', head: 'feature' });
  const published = await runtime.tool({ card_id: ask.callId, pr: 42 });
  assert.equal(published.reply.result.todo.length, 1);
  const other = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
  assert.equal(other.reply.result.disposition, 'existing_task');
  assert.equal(other.reply.result.follow_claimed, false);
});

test('a rejected handoff releases the reservation but an unknown handoff retains it', async () => {
  for (const unknown of [false, true]) {
    const runtime = createPrRuntime({ github: prGraphql(), agentRun: () => {
      if (unknown) throw new Error('transport disconnected');
      return { ok: false };
    } });
    const first = await runtime.tool({ repo: 'octo/repo', pr: 42 });
    await runtime.click(first.callId, 'pr:follow');
    const other = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
    assert.equal(other.reply.result.follow_claimed, !unknown);
    assert.equal(other.reply.result.disposition, unknown ? 'existing_task' : undefined);
  }
});

test('a stop report cannot reapply deferred post-publication auto-follow settings', async () => {
  const options = { github: prGraphql(), kv: { prCard: { autoFollow: true } }, kvFails: true };
  const runtime = createPrRuntime(options);
  const ask = await runtime.tool({ repo: 'octo/repo', head: 'feature' });
  await runtime.tool({ card_id: ask.callId, pr: 42 });
  await runtime.tool({ card_id: ask.callId, following: true });
  options.kvFails = false;
  const stopped = await runtime.tool({ card_id: ask.callId, following: false, claim_follow: true });
  assert.equal(stopped.reply.result.follow_claimed, false);
  assert.equal(stopped.reply.result.todo, undefined);
  const other = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
  assert.equal(other.reply.result.follow_claimed, true);
});

test('publishing from an ask card still applies auto-follow even when following: false is passed', async () => {
  const runtime = createPrRuntime({ github: prGraphql(), kv: { prCard: { autoFollow: true } } });
  const ask = await runtime.tool({ repo: 'octo/repo', head: 'feature' });
  const opened = await runtime.tool({ card_id: ask.callId, pr: 42, following: false });
  assert.equal(opened.reply.result.todo.length, 1);
  assert.match(opened.reply.result.todo[0], /https:\/\/github\.com\/octo\/repo\/pull\/42/);
  const other = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
  assert.equal(other.reply.result.disposition, 'existing_task');
});

test('a task with its own legacy duplicate follow record can still stop it while another task is active', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const first = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true });
  const dupId = '00000000-0000-4000-8000-0000000000aa';
  const dup = { ...JSON.parse(runtime.files.get(`pr-cards/${first.callId}.json`)), id: dupId, sessionId: 's2' };
  runtime.files.set(`pr-cards/${dupId}.json`, JSON.stringify(dup));
  const stopped = await runtime.tool({ card_id: dupId, following: false, session_context: { session_id: 's2' } });
  assert.equal(stopped.reply.result.disposition, undefined);
  assert.equal(JSON.parse(runtime.files.get(`pr-cards/${dupId}.json`)).following, false);
  // The other task's record is untouched and still excludes a third task.
  assert.equal(JSON.parse(runtime.files.get(`pr-cards/${first.callId}.json`)).following, true);
  const third = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's3' } });
  assert.equal(third.reply.result.disposition, 'existing_task');
});

// IM has no PR card surface. Preferences must still be readable through the real tool dispatcher.
test('IM follow settings share card preferences and selected remote model without starting work', async () => {
  const model = { route: { agentKind: 'cc', providerId: 'example-provider', model: 'example-model', effort: 'high', fastMode: false, agentDeviceId: 'example-device' }, label: 'Example' };
  const runtime = createPrRuntime({ kv: { unrelated: 'keep', prCard: { autoRename: true, autoFollow: true, followModel: model } }, github: prGraphql() });
  const read = await runtime.tool({}, 'pr_follow_settings');
  assert.equal(read.reply.ok, true);
  assert.deepEqual(read.reply.result.follow_workflow, followWorkflow);
  // Recover from a missing Manual using files actually shipped with this plugin,
  // without depending on an assumed checkout or install-directory layout.
  for (const entry of [followWorkflow.entry, followWorkflow.checker]) {
    assert.ok(readFileSync(new URL(`../cindy-github/${entry}`, import.meta.url), 'utf8').length > 0);
  }
  assert.match(followWorkflow.read, /同一 namespace/);
  assert.match(followWorkflow.on_manual_failure, /ghost_manual.*未声明手册/);
  assert.match(followWorkflow.on_manual_failure, /不要另写、复制或内联/);
  assert.deepEqual(read.reply.result.settings, {
    auto_rename: true, auto_follow: true, ci_retry_repush: false,
    follow_model: { model_agent_kind: 'claude-code', provider_id: 'example-provider', model: 'example-model', effort: 'high', fast_mode: false, agent_device_id: 'example-device', label: 'Example' },
  });
  assert.equal(runtime.cards(read.callId).length, 0);
  assert.equal(runtime.files.size, 0);
  assert.equal(runtime.agentRuns.length, 0);
  assert.equal(runtime.kv.unrelated, 'keep');
  // Publishing from an ask card applies the settings once; merely viewing an existing PR does not.
  const ask = await runtime.tool({ repo: 'octo/repo', head: 'feature' });
  const card = await runtime.tool({ card_id: ask.callId, pr: 42 });
  assert.deepEqual(card.reply.result.settings, read.reply.result.settings);
  // Global card switch changes are immediately visible to the IM entry; the reader never consumes card todos.
  assert.ok(card.reply.result.todo.some((item) => item.includes('42')));
  await runtime.click(card.reply.result.card_id, 'prui:settings');
  await runtime.click(card.reply.result.card_id, 'prset:scope:global');
  await runtime.click(card.reply.result.card_id, 'prset:follow');
  assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.auto_follow, false);
});

test('settings switch saves through the runtime and restores its stored value on failure', async () => {
  const kv = { prCard: { autoFollow: false }, unrelated: 1 };
  let failWrite = false;
  const runtime = createRuntime({ localFetch: async (url, init) => {
    assert.equal(url, '/kv');
    if (init?.method === 'PUT' && !failWrite) Object.assign(kv, JSON.parse(init.body));
    return { ok: init?.method !== 'PUT' || !failWrite, json: async () => structuredClone(kv) };
  } });
  class Channel extends EventTarget {
    constructor() {
      super();
      runtime.channel.postMessage = data => this.dispatchEvent(new MessageEvent('message', { data }));
    }
    postMessage(data) { runtime.channel.onmessage({ data }); }
  }
  const page = createSettings({ channel: Channel, kv });
  await flushAsync();
  const control = page.elements.get('follow-after-open');
  assert.equal(control.disabled, false);
  assert.equal(control.checked, false);
  control.checked = true;
  await control.listeners.change();
  await flushAsync();
  assert.equal((await runtime.tool('pr_follow_settings')).result.settings.auto_follow, true);
  failWrite = true;
  control.checked = false;
  await control.listeners.change();
  await flushAsync();
  assert.equal(control.checked, true);
  assert.equal(control.disabled, false);
  assert.ok(page.elements.get('follow-status').textContent);
});

test('settings switch waits for a delivered save that is queued behind another PR action', async () => {
  const kv = { prCard: { autoFollow: false } };
  const timers = [];
  let release;
  const blocker = new Promise((resolve) => { release = resolve; });
  const runtime = createRuntime({ localFetch: async (url, init) => {
    assert.equal(url, '/kv');
    if (init?.method === 'PUT') Object.assign(kv, JSON.parse(init.body));
    return { ok: true, json: async () => structuredClone(kv) };
  } });
  class Channel extends EventTarget {
    constructor() {
      super();
      runtime.channel.postMessage = data => this.dispatchEvent(new MessageEvent('message', { data }));
    }
    postMessage(data) { runtime.channel.onmessage({ data }); }
  }
  const page = createSettings({ channel: Channel, kv, setTimeout: (fn) => { timers.push(fn); return timers.length; } });
  await flushAsync();
  const control = page.elements.get('follow-after-open');
  // Another PR action (for example an open model picker) holds the shared queue.
  const held = runtime.context.enqueuePr(() => blocker);
  control.checked = true;
  await control.listeners.change();
  await flushAsync();
  for (const fn of timers.splice(0)) fn();
  assert.equal(control.checked, true);
  assert.equal(control.disabled, true);
  assert.equal(page.elements.get('follow-status').textContent, page.messages['zh-CN'].followPending);
  release();
  await held;
  await flushAsync();
  assert.equal(kv.prCard.autoFollow, true);
  assert.equal(control.checked, true);
  assert.equal(control.disabled, false);
  assert.equal(page.elements.get('follow-status').textContent, '');
});

test('setting auto-follow is explicit, preserves other preferences and never starts work', async () => {
  const runtime = createPrRuntime({ kv: { unrelated: 'keep', prCard: { autoArchive: true, futureKey: 1 } } });
  for (const enabled of [true, true, false]) {
    const { reply } = await runtime.tool({ auto_follow: enabled }, 'set_pr_follow_settings');
    assert.equal(reply.result.settings.auto_follow, enabled);
    assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.auto_follow, enabled);
  }
  assert.equal((await runtime.tool({ auto_follow: 'true' }, 'set_pr_follow_settings')).reply.ok, false);
  assert.equal(runtime.kv.prCard.autoFollow, false);
  assert.equal(runtime.kv.prCard.futureKey, 1);
  assert.equal(runtime.kv.prCard.autoArchive, true);
  assert.equal(runtime.kv.unrelated, 'keep');
  assert.equal(runtime.agentRuns.length, 0);
});

test('IM preferences remain available when cards cannot be delivered; missing differs from unreadable', async () => {
  for (const autoFollow of [false, true]) {
    const runtime = createPrRuntime({ refuseCards: true, kv: { prCard: { autoFollow } } });
    const { reply, callId } = await runtime.tool({}, 'pr_follow_settings');
    assert.equal(reply.ok, true);
    assert.equal(reply.result.settings.auto_follow, autoFollow);
    assert.equal(runtime.cards(callId).length, 0);
    assert.equal(runtime.files.size, 0);
  }
  const options = { kvFails: true, kv: { prCard: { autoFollow: true } } };
  const runtime = createPrRuntime(options);
  const failed = (await runtime.tool({}, 'pr_follow_settings')).reply;
  assert.equal(failed.ok, false);
  assert.equal(failed.result, undefined);
  assert.match(failed.message, /无法读取.*设置/);
  options.kvFails = false;
  assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.auto_follow, true);
  assert.deepEqual((await createPrRuntime().tool({}, 'pr_follow_settings')).reply.result.settings, { auto_rename: false, auto_follow: false, ci_retry_repush: false });
});

test('two PR cards serialize other preference saves with a later CI disable', async () => {
  let kv = { untouched: 'keep', prCard: { ciRetryRepush: true } };
  const blocked = deferred(), release = deferred();
  let held = false, writing = 0, maxWriting = 0;
  const preferences = async (_, init) => {
    if (init.method === 'PUT') {
      writing++; maxWriting = Math.max(maxWriting, writing);
      const next = JSON.parse(init.body);
      if (next.prCard.autoRename && !held) { held = true; blocked.resolve(); await release.promise; }
      kv = next; writing--; return { ok: true, status: 204 };
    }
    return { ok: true, json: async () => structuredClone(kv) };
  };
  const runtime = createPrRuntime({ preferences });
  const first = await runtime.tool({ repo: 'example/repo', head: 'feature' });
  const second = await runtime.tool({ repo: 'example/other', head: 'feature' });
  await runtime.click(first.callId, 'prset:scope:global');
  const rename = runtime.click(first.callId, 'prset:rename');
  await blocked.promise;
  const disable = runtime.click(second.callId, 'prset:ciRetry:off');
  release.resolve();
  await Promise.all([rename, disable]);
  assert.equal(kv.prCard.ciRetryRepush === true, false);
  assert.equal(kv.prCard.autoRename, true);
  assert.equal(kv.untouched, 'keep');
  assert.equal(maxWriting, 1);
});

test('account settings and retired preference messages cannot change CI authorization', async () => {
  const page = createSettings();
  await flushAsync();
  assert.equal(page.elements.has('ci-retry'), false);
  assert.equal(page.fetchCalls.some(call => call.url === '/kv' && call.init.method === 'PUT'), false, 'loading the new auto-follow setting cannot write CI authorization');
  let channel, writes = 0;
  const runtime = createPrRuntime({
    BroadcastChannel: class { constructor() { channel = this; } postMessage() {} },
    preferences: async (_, init) => {
      if (init.method === 'PUT') writes++;
      return { ok: true, json: async () => ({ prCard: { ciRetryRepush: false } }) };
    },
  });
  channel.onmessage({ data: { type: 'pr-preference-ready', reqId: 'a'.repeat(32) } });
  channel.onmessage({ data: { type: 'pr-preference-write', reqId: 'a'.repeat(32), ciRetryRepush: true } });
  await flushAsync();
  assert.equal(writes, 0);
  assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, false);
});

test('inherited auto-follow writes preserve CI authorization and cannot grant it through extra fields', async () => {
  for (const initial of [undefined, false, true]) {
    const prCard = initial === undefined ? {} : { ciRetryRepush: initial };
    const runtime = createPrRuntime({ kv: { unrelated: 'keep', prCard } });
    for (const auto_follow of [true, false]) {
      const { reply } = await runtime.tool({ auto_follow, ci_retry_repush: true, ciRetryRepush: true }, 'set_pr_follow_settings');
      assert.equal(reply.result.settings.auto_follow, auto_follow);
      assert.equal(reply.result.settings.ci_retry_repush, initial === true);
      assert.equal(runtime.kv.prCard.ciRetryRepush, initial);
      assert.equal(runtime.kv.unrelated, 'keep');
    }
    assert.equal(runtime.agentRuns.length, 0);
  }
});

test('set_pr_follow_settings sets per-repo and global ready_action (notify/silent), syncs policy, and forbids merge', async () => {
  const synced = [];
  const runtime = createPrRuntime({
    kv: { unrelated: 'keep', prCard: { autoArchive: true, ciRetryRepush: false, futureKey: 7 } },
    hostApi: {
      node: {
        request: async (req) => {
          if (req.method === 'syncAutoMergePolicy') {
            synced.push(req.params);
            return { ok: true };
          }
          return { ok: false };
        },
      },
    },
  });
  const rRepo = await runtime.tool({ repo: 'MakeCindy/Cindy', ready_action: 'silent' }, 'set_pr_follow_settings');
  assert.equal(rRepo.reply.ok, true);
  assert.equal(rRepo.reply.result.settings.repo_ready_actions['makecindy/cindy'], 'silent');
  assert.equal(synced.at(-1).op, 'silent-repo');
  assert.equal(synced.at(-1).repo, 'makecindy/cindy');

  const rGlobal = await runtime.tool({ auto_follow: true, ready_action: 'silent' }, 'set_pr_follow_settings');
  assert.equal(rGlobal.reply.ok, true);
  assert.equal(rGlobal.reply.result.settings.auto_follow, true);
  assert.equal(rGlobal.reply.result.settings.ready_action, 'silent');
  assert.equal(synced.at(-1).op, 'silent-global');

  const readBack = await runtime.tool({}, 'pr_follow_settings');
  assert.equal(readBack.reply.result.settings.ready_action, 'silent');
  assert.equal(readBack.reply.result.settings.repo_ready_actions['makecindy/cindy'], 'silent');
  assert.equal(runtime.kv.prCard.futureKey, 7);
  assert.equal(runtime.kv.unrelated, 'keep');

  // Auto-merge can NEVER be enabled via set_pr_follow_settings
  const denied = await runtime.tool({ repo: 'makecindy/cindy', ready_action: 'merge' }, 'set_pr_follow_settings');
  assert.equal(denied.reply.ok, false);
  const badRepo = await runtime.tool({ repo: 'bad repo', ready_action: 'silent' }, 'set_pr_follow_settings');
  assert.equal(badRepo.reply.ok, false);
  const empty = await runtime.tool({}, 'set_pr_follow_settings');
  assert.equal(empty.reply.ok, false);
});

function agentSettingsRuntime(options = {}) {
  const synced = [];
  const scheduleCalls = [];
  const runtime = createPrRuntime({
    kv: options.kv ?? { unrelated: 'keep', prCard: { autoFollow: true, futureKey: 7 } },
    ...(options.preferences ? { preferences: options.preferences } : {}),
    agentModels: options.agentModels ?? ((device) => device === 'mini'
      ? [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', agent: 'codex', providerId: 'openai', providerName: 'OpenAI', efforts: ['high'], defaultEffort: 'high' }]
      : [{ id: 'claude-sonnet-5-6', name: 'Sonnet 5.6', agent: 'claude-code', providerId: 'anthropic', providerName: 'Anthropic', efforts: ['low', 'high'], defaultEffort: 'high' }]),
    agentModelGroups: options.agentModelGroups ?? [{ id: 'worker-route', name: '苦工' }],
    hostApi: {
      host: { call: async (request) => {
        scheduleCalls.push(JSON.parse(JSON.stringify(request)));
        return { content: [{ type: 'text', text: '{"ok":true,"data":[]}' }] };
      } },
      node: { request: async (req) => {
        if (req.method !== 'syncAutoMergePolicy') return { ok: false };
        synced.push(JSON.parse(JSON.stringify(req.params)));
        return { ok: options.policy ? options.policy(req.params, synced.length) : true };
      } },
    },
  });
  const read = async (key = 'pr_follow') => (await runtime.tool({ key }, 'read_settings')).reply;
  const update = async (value, { key = 'pr_follow', revision } = {}) => (await runtime.tool({
    key, value, revision: revision ?? (await read(key)).result.revision,
  }, 'update_settings')).reply;
  return { runtime, synced, scheduleCalls, read, update };
}

test('agentSettings declares every settings group with one shared reader and writer', () => {
  const manifest = JSON.parse(readFileSync(new URL('../cindy-github/ghost.json', import.meta.url), 'utf8'));
  assert.deepEqual(manifest.agentSettings.map(({ key, readTool, updateTool }) => [key, readTool, updateTool]), [
    ['pr_follow', 'read_settings', 'update_settings'], ['actions_card', 'read_settings', 'update_settings'],
  ]);
  const reader = manifest.tools.find((tool) => tool.name === 'read_settings');
  assert.deepEqual(reader.parameters.properties.key.enum, manifest.agentSettings.map((item) => item.key));
});

test('agents can change the follow model, including a smart route, through the shared save path', async () => {
  const { runtime, read, update } = agentSettingsRuntime();
  const before = await read();
  assert.equal(before.result.value.defaults.follow_model, null);
  const saved = await update({ defaults: { follow_model: {
    model_agent_kind: 'claude-code', provider_id: 'anthropic', model: 'claude-sonnet-5-6', model_group: 'worker-route',
  } } });
  assert.equal(saved.result.ok, true);
  assert.notEqual(saved.result.revision, before.result.revision);
  assert.deepEqual(saved.result.value.defaults.follow_model, {
    model_agent_kind: 'claude-code', provider_id: 'anthropic', model: 'claude-sonnet-5-6', effort: 'high', fast_mode: false,
    label: '苦工', model_group: 'worker-route',
  });
  assert.deepEqual(runtime.kv.prCard.followModel.route, {
    agentKind: 'cc', providerId: 'anthropic', model: 'claude-sonnet-5-6', effort: 'high', fastMode: false, modelGroup: 'worker-route',
  });
  assert.equal(runtime.kv.prCard.lastFollowModel.label, '苦工');
  assert.equal(runtime.kv.prCard.autoFollow, true);
  assert.equal(runtime.kv.prCard.futureKey, 7);
  assert.equal(runtime.kv.unrelated, 'keep');
  assert.deepEqual((await read()).result, { value: saved.result.value, revision: saved.result.revision });
  assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.follow_model.model_group, 'worker-route');
});

test('agents cannot save a model that the selected location does not offer', async () => {
  const { runtime, update } = agentSettingsRuntime();
  const model = { model_agent_kind: 'claude-code', provider_id: 'anthropic', model: 'claude-sonnet-5-6' };
  const kv = structuredClone(runtime.kv);
  const refusals = [
    [{ ...model, agent_device_id: 'mini' }, 'MODEL_NOT_OFFERED'],
    [{ ...model, model: 'claude-retired' }, 'MODEL_NOT_OFFERED'],
    [{ ...model, model_agent_kind: 'codex' }, 'MODEL_NOT_OFFERED'],
    [{ ...model, model_group: 'gone' }, 'MODEL_GROUP_NOT_FOUND'],
    [{ ...model, effort: 'max' }, 'SETTING_VALUE_INVALID'],
    [{ ...model, route: 'x' }, 'SETTING_VALUE_INVALID'],
    ['claude-sonnet-5-6', 'SETTING_VALUE_INVALID'],
  ];
  for (const [follow_model, errorCode] of refusals) {
    const reply = await update({ defaults: { follow_model } });
    assert.equal(reply.result.ok, false, JSON.stringify(follow_model));
    assert.equal(reply.result.errorCode, errorCode, JSON.stringify(follow_model));
    assert.ok(reply.result.message);
  }
  assert.deepEqual(runtime.kv, kv);
  const remote = await update({ defaults: { follow_model: { model_agent_kind: 'codex', provider_id: 'openai', model: 'gpt-6.2-sol', agent_device_id: 'mini' } } });
  assert.equal(remote.result.value.defaults.follow_model.agent_device_id, 'mini');
});

test('an unreadable model catalog blocks a new model but not an unchanged one', async () => {
  const route = { agentKind: 'cc', providerId: 'anthropic', model: 'claude-old', effort: 'high', fastMode: false };
  let kv = { prCard: { followModel: { route, label: 'Old' } } };
  const { read, update } = agentSettingsRuntime({ preferences: async (_, init = {}) => {
    if (init.method === 'PUT') { kv = JSON.parse(init.body); return { ok: true }; }
    return { ok: true, json: async () => structuredClone(kv) };
  }, agentModels: () => null });
  const current = (await read()).result.value;
  const roundTrip = await update({ defaults: { ...current.defaults, auto_rename: true } });
  assert.equal(roundTrip.result.ok, true);
  assert.deepEqual(kv.prCard.followModel, { route, label: 'Old' });
  assert.equal(kv.prCard.autoRename, true);
  const changed = await update({ defaults: { follow_model: { ...current.defaults.follow_model, model: 'claude-new' } } });
  assert.equal(changed.result.errorCode, 'MODEL_CATALOG_UNAVAILABLE');
});

test('agent writes are revision checked and a repeated value still advances the revision', async () => {
  const { runtime, read, update } = agentSettingsRuntime();
  const first = (await read()).result.revision;
  const saved = await update({ defaults: { auto_rename: true } }, { revision: first });
  assert.equal(saved.result.ok, true);
  const stale = await update({ defaults: { auto_rename: false } }, { revision: first });
  assert.deepEqual([stale.ok, stale.result.ok, stale.result.errorCode], [true, false, 'SETTING_REVISION_CHANGED']);
  assert.equal(runtime.kv.prCard.autoRename, true);
  const same = await update({ defaults: { auto_rename: true } });
  assert.equal(same.result.ok, true);
  assert.notEqual(same.result.revision, saved.result.revision);
  // A change made outside the agent path invalidates the revision too.
  await runtime.tool({ auto_follow: false }, 'set_pr_follow_settings');
  const afterUi = await update({ defaults: { auto_rename: false } }, { revision: same.result.revision });
  assert.equal(afterUi.result.errorCode, 'SETTING_REVISION_CHANGED');
});

test('agents can read and revoke auto-merge and CI re-push but never grant them', async () => {
  const granted = { enabled: true, actor: 'dash', authorizedAt: 5 };
  const denied = { enabled: false, readyAction: 'silent', authorizedAt: 6, updatedAt: 6 };
  const off = agentSettingsRuntime();
  for (const value of [
    { defaults: { ready_action: 'merge' } }, { defaults: { ci_retry_repush: true } }, { repos: { 'o/r': { ready_action: 'merge' } } },
  ]) assert.equal((await off.update(value)).result.errorCode, 'USER_CONFIRMATION_REQUIRED', JSON.stringify(value));
  assert.equal(off.synced.length, 0);
  assert.equal(off.runtime.kv.prCard.agentRevision, undefined);

  // Returning a denied repository to a merging default would grant auto-merge there.
  const on = agentSettingsRuntime({ kv: { prCard: { autoMergeGlobal: granted, ciRetryRepush: true, repoOverrides: { 'o/r': { autoMerge: denied } } } } });
  for (const value of [
    { repos: { 'o/r': null } }, { repos: { 'o/r': { ready_action: 'inherit' } } }, { repos: { 'o/r': { ready_action: 'merge' } } },
    // Turning the default off while keeping one repository merging would need a new per-repository grant.
    { defaults: { ready_action: 'notify' }, repos: { 'x/y': { ready_action: 'merge' } } },
  ]) assert.equal((await on.update(value)).result.errorCode, 'USER_CONFIRMATION_REQUIRED', JSON.stringify(value));
  assert.equal(on.synced.length, 0);

  const current = (await on.read()).result.value;
  assert.deepEqual([current.defaults.ready_action, current.defaults.ci_retry_repush, current.repos['o/r'].ready_action], ['merge', true, 'silent']);
  const unchanged = await on.update(current);
  assert.equal(unchanged.result.ok, true);
  assert.deepEqual(on.runtime.kv.prCard.autoMergeGlobal, { ...granted, readyAction: 'merge' });
  assert.equal(on.synced.length, 0);

  const revoked = await on.update({ defaults: { ready_action: 'notify', ci_retry_repush: false } });
  assert.deepEqual([revoked.result.value.defaults.ready_action, revoked.result.value.defaults.ci_retry_repush], ['notify', false]);
  assert.deepEqual(on.synced, [{ op: 'clear-global' }]);
  assert.equal(on.runtime.kv.prCard.autoMergeGlobal, undefined);
});

test('one agent update applies as a whole and rolls the merge policy back when it cannot be saved', async () => {
  const mixed = agentSettingsRuntime();
  // p/q matches the new default, so it needs no separate policy.
  const saved = await mixed.update({ defaults: { auto_rename: true, ready_action: 'silent' }, repos: { 'O/R': { ready_action: 'notify' }, 'p/q': { ready_action: 'silent' } } });
  assert.equal(saved.result.ok, true);
  assert.deepEqual(mixed.synced.map((item) => item.op), ['silent-global', 'deny-repo']);
  assert.deepEqual(saved.result.value.repos, { 'o/r': { ready_action: 'notify' } });

  const change = { defaults: { auto_rename: true }, repos: { 'o/r': { ready_action: 'silent' } } };
  const refusedPolicy = agentSettingsRuntime({ policy: (params) => params.op !== 'silent-repo' });
  const before = structuredClone(refusedPolicy.runtime.kv);
  assert.equal((await refusedPolicy.update(change)).result.errorCode, 'SETTING_UPDATE_FAILED');
  assert.deepEqual(refusedPolicy.synced.map((item) => item.op), ['silent-repo', 'clear-repo']);
  assert.deepEqual(refusedPolicy.runtime.kv, before);

  const lostWrite = agentSettingsRuntime({ preferences: async (_, init = {}) => init.method === 'PUT'
    ? { ok: false } : { ok: true, json: async () => ({ prCard: {} }) } });
  assert.equal((await lostWrite.update(change)).ok, false);
  assert.deepEqual(lostWrite.synced.map((item) => item.op), ['silent-repo', 'clear-repo']);
});

test('agents manage repository settings and Actions card settings with inherit and reset', async () => {
  const { runtime, read, update } = agentSettingsRuntime();
  await update({ repos: { 'O/R': { auto_follow: false, auto_archive: true, follow_model: { model_agent_kind: 'claude-code', provider_id: 'anthropic', model: 'claude-sonnet-5-6' } } } });
  assert.equal(runtime.kv.prCard.repoOverrides['o/r'].followModel.route.effort, 'high');
  const inherited = await update({ repos: { 'o/r': { follow_model: 'inherit', auto_follow: 'inherit' } } });
  assert.deepEqual(inherited.result.value.repos, { 'o/r': { auto_archive: true } });
  assert.deepEqual((await update({ repos: { 'o/r': null } })).result.value.repos, {});
  for (const value of [{}, { defaults: { unknown: 1 } }, { defaults: { auto_follow: 'yes' } }, { defaults: { auto_follow: 'inherit' } },
    { repos: { 'bad repo': {} } }, { repos: { 'o/r': { ci_retry_repush: false } } }]) {
    assert.equal((await update(value)).result.errorCode, 'SETTING_VALUE_INVALID', JSON.stringify(value));
  }

  const actions = { key: 'actions_card' };
  const saved = await update({ defaults: { auto_notify: true, notify_rule: 'final' }, repos: { 'o/r': { card_enabled: false, notify_rule: 'exceptions' } } }, actions);
  assert.deepEqual(saved.result.value, {
    defaults: { card_enabled: true, auto_notify: true, notify_rule: 'final', notify_model: null },
    repos: { 'o/r': { card_enabled: false, notify_rule: 'exceptions' } },
  });
  assert.equal(runtime.kv.actionsCard.notifyRule, 'final');
  assert.equal((await update({ defaults: { notify_rule: 'always' } }, actions)).result.errorCode, 'SETTING_VALUE_INVALID');
  assert.deepEqual((await update({ repos: { 'o/r': null } }, actions)).result.value.repos, {});
  assert.equal((await read('missing')).ok, false);
});

test('authorization reads wait behind an earlier preference save and queued CI disable', async () => {
  let kv = { untouched: 'keep', prCard: { ciRetryRepush: true } }, writes = 0, settled = false;
  const blocked = deferred(), release = deferred();
  const runtime = createPrRuntime({ preferences: async (_, init) => {
    if (init.method === 'PUT') {
      if (++writes === 1) { blocked.resolve(); await release.promise; }
      kv = JSON.parse(init.body);
      return { ok: true };
    }
    return { ok: true, json: async () => structuredClone(kv) };
  } });
  const first = await runtime.tool({ repo: 'example/repo', head: 'feature' });
  const second = await runtime.tool({ repo: 'example/other', head: 'feature' });
  await runtime.click(first.callId, 'prset:scope:global');
  const rename = runtime.click(first.callId, 'prset:rename');
  await blocked.promise;
  const disable = runtime.click(second.callId, 'prset:ciRetry:off');
  const read = runtime.tool({}, 'pr_follow_settings').then(value => { settled = true; return value; });
  try {
    await flushAsync();
    assert.equal(settled, false, 'a queued disable must precede the later authorization read');
  } finally {
    release.resolve();
    await Promise.all([rename, disable, read]);
  }
  assert.equal((await read).reply.result.settings.ci_retry_repush, false);
  assert.equal(kv.prCard.autoRename, true);
  assert.equal(kv.untouched, 'keep');
  assert.equal(writes, 2);
  assert.equal(runtime.agentRuns.length, 0);
});

test('authorization reads wait for an earlier disable even while locale initialization is pending', async () => {
  let kv = { prCard: { ciRetryRepush: true } }, settled = false, writes = 0;
  const preferences = async (_, init) => {
    if (init.method === 'PUT') { writes++; kv = JSON.parse(init.body); return { ok: true }; }
    return { ok: true, json: async () => structuredClone(kv) };
  };
  const warm = createPrRuntime({ preferences });
  const card = await warm.tool({ repo: 'example/repo', head: 'feature' });
  const requested = deferred(), release = deferred();
  const runtime = createPrRuntime({ files: warm.files, preferences, requestContext: async () => {
    requested.resolve(); await release.promise;
    return { ok: true, context: { locale: 'zh-CN' } };
  } });
  const disable = runtime.click(card.callId, 'prset:ciRetry:off');
  await requested.promise;
  await runtime.contextChanged({ locale: 'en' });
  const read = runtime.tool({}, 'pr_follow_settings').then(value => { settled = true; return value; });
  try {
    await flushAsync();
    assert.equal(settled, false, 'locale refresh cannot let a later reader overtake the earlier click');
  } finally {
    release.resolve();
    await Promise.all([disable, read]);
  }
  assert.equal((await read).reply.result.settings.ci_retry_repush, false);
  assert.equal(writes, 1);
});

test('authorization reads wait for a pending disable and its uncertain readback', async (t) => {
  for (const outcome of ['accepted', 'response-lost', 'readback-fails']) {
    await t.test(outcome, async () => {
      let kv = { prCard: { ciRetryRepush: true } }, unavailable = false, writes = 0, settled = false;
      const blocked = deferred(), release = deferred();
      const runtime = createPrRuntime({ preferences: async (_, init) => {
        if (init.method === 'PUT') {
          writes++; blocked.resolve(); await release.promise;
          kv = JSON.parse(init.body);
          if (outcome === 'accepted') return { ok: true };
          unavailable = outcome === 'readback-fails';
          throw new Error('write response lost');
        }
        return unavailable ? { ok: false } : { ok: true, json: async () => structuredClone(kv) };
      } });
      const card = await runtime.tool({ repo: 'example/repo', head: 'feature' });
      const disable = runtime.click(card.callId, 'prset:ciRetry:off');
      await blocked.promise;
      const read = runtime.tool({}, 'pr_follow_settings').then(value => { settled = true; return value; });
      try {
        await flushAsync();
        assert.equal(settled, false, 'pending writes must not yield the old enabled grant');
      } finally {
        release.resolve();
        await Promise.all([disable, read]);
      }
      const { reply } = await read;
      if (unavailable) {
        assert.equal(reply.ok, false);
        assert.equal(reply.result, undefined, 'unreadable reconciliation cannot supply authorization');
      } else {
        assert.equal(reply.result.settings.ci_retry_repush, false);
      }
      unavailable = false;
      assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, false);
      assert.equal(writes, 1, 'an uncertain mutation is never retried');
      assert.equal(runtime.agentRuns.length, 0);
    });
  }
});

test('stale CI card actions express their displayed target and never invert a fresh disable', async () => {
  const runtime = createPrRuntime({ kv: { prCard: { ciRetryRepush: true } } });
  const first = await runtime.tool({ repo: 'example/repo', head: 'feature' });
  const second = await runtime.tool({ repo: 'example/other', head: 'feature' });
  await runtime.click(first.callId, 'prui:settings');
  assert.match(runtime.lastCard(first.callId).html, /prset:ciRetry:off" data-ghost-toggle="on"/);
  await runtime.click(second.callId, 'prset:ciRetry:off');
  await runtime.click(first.callId, 'prset:ciRetry:off');
  await runtime.click(first.callId, 'prset:ciRetry:off');
  assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, false);
  // Pre-upgrade cards carry no target; refresh them, without interpreting them as consent.
  await runtime.click(first.callId, 'prset:ciRetry');
  assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, false);
  await runtime.click(first.callId, 'prset:ciRetry:on');
  assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, true);
});

test('CI repush preference defaults off, stays independent of follow, and treats only true as enabled', async () => {
  for (const value of [undefined, false, 'true', 1, null, true]) {
    const runtime = createPrRuntime({ kv: { prCard: { autoFollow: true, ciRetryRepush: value } } });
    const settings = (await runtime.tool({}, 'pr_follow_settings')).reply.result.settings;
    assert.equal(settings.auto_follow, true);
    assert.equal(settings.ci_retry_repush, value === true);
    assert.equal(runtime.agentRuns.length, 0);
    assert.equal(runtime.files.size, 0);
  }
});

test('PR cards persist one live CI preference across reloads, repositories and follow rounds', async () => {
  const original = { unrelated: { keep: 1 }, prCard: { autoFollow: true, autoRename: true, autoArchive: true,
    lastFollowModel: { route: { agentKind: 'codex', providerId: '', model: 'example-model', effort: '', fastMode: false }, label: 'Example' },
    futurePreference: 'keep' } };
  let kv = structuredClone(original);
  let writes = 0;
  const preferences = async (url, init) => {
    assert.equal(url, '/kv');
    if (init.method === 'PUT') { kv = JSON.parse(init.body); writes++; return { ok: true, status: 204 }; }
    return { ok: true, json: async () => structuredClone(kv) };
  };
  const runtime = createPrRuntime({ preferences, github: prGraphql() });
  const entry = await runtime.tool({ repo: 'example/repo', head: 'feature' });
  assert.equal(entry.reply.result.settings.ci_retry_repush, false);
  assert.equal(writes, 0, 'displaying a PR card does not change preferences');
  await runtime.click(entry.callId, 'prset:ciRetry:on');
  assert.deepEqual(kv, { ...original, prCard: { ...original.prCard, ciRetryRepush: true } });

  const first = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true });
  const id = first.reply.result.card_id;
  assert.equal(first.reply.result.settings.ci_retry_repush, true);
  await runtime.click(id, 'prui:settings');
  assert.match(runtime.lastCard(id).html, /prset:ciRetry:off" data-ghost-toggle="on"/);
  const restarted = createPrRuntime({ preferences });
  assert.equal((await restarted.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, true);
  const otherRepo = await restarted.tool({ repo: 'example/another', head: 'feature' });
  assert.equal(otherRepo.reply.result.settings.ci_retry_repush, true);

  // An already-running follow-up reads again rather than treating its first card result as a grant.
  await runtime.click(id, 'prset:ciRetry:off');
  assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, false);
  assert.equal((await runtime.tool({ card_id: id })).reply.result.settings.ci_retry_repush, false);
  const reloaded = createPrRuntime({ preferences });
  assert.equal((await reloaded.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, false);
  assert.equal(kv.prCard.autoFollow, true);
  const { ciRetryRepush, ...otherPreferences } = kv.prCard;
  assert.deepEqual(otherPreferences, original.prCard, 'changing CI authorization preserves other preferences');
  assert.deepEqual(kv.unrelated, original.unrelated);
  assert.equal(runtime.agentRuns.length, 0, 'changing this switch never starts follow-up or Git');
});

test('disabling from another PR card applies to the existing card and next follow handoff', async () => {
  const runtime = createPrRuntime({ kv: { prCard: { ciRetryRepush: true } }, github: prGraphql() });
  const card = await runtime.tool({ repo: 'octo/repo', pr: 42 });
  assert.equal(card.reply.result.settings.ci_retry_repush, true);
  const other = await runtime.tool({ repo: 'example/another', head: 'feature' });
  await runtime.click(other.callId, 'prset:ciRetry:off');
  await runtime.click(card.callId, 'pr:follow');
  assert.equal(runtime.agentRuns.at(-1).event.settings.ci_retry_repush, false);
  assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, false);
});

test('CI preference read failures and uncertain card writes do not enable or blindly retry recovery', async () => {
  let writes = 0;
  const preferences = async (_, init) => {
    if (init.method === 'PUT') { writes++; throw new Error('unknown write outcome'); }
    return { ok: true, json: async () => ({ prCard: { ciRetryRepush: false } }) };
  };
  const runtime = createPrRuntime({ preferences });
  const card = await runtime.tool({ repo: 'example/repo', head: 'feature' });
  await runtime.click(card.callId, 'prset:ciRetry:on');
  assert.equal(writes, 1, 'no blind retry after a possibly completed write');
  assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, false);
  assert.ok(visibleText(runtime.lastCard(card.callId).html).includes(zhCopy.prSettingFailed));
  const unreadable = createPrRuntime({ github: prGraphql(), kvFails: true });
  const failed = await unreadable.tool({ repo: 'octo/repo', pr: 42 });
  assert.deepEqual(failed.reply.result.settings, { unreadable: true });
  await unreadable.click(failed.callId, 'prset:ciRetry:on');
  assert.equal((await unreadable.tool({}, 'pr_follow_settings')).reply.ok, false);
});

test('failed preference reads display unknown instead of an enabled authorization as off', async () => {
  let fail = false, writes = 0;
  const runtime = createPrRuntime({ preferences: async (_, init) => {
    if (init.method === 'PUT') writes++;
    return fail ? { ok: false } : { ok: true, json: async () => ({ prCard: { ciRetryRepush: true } }) };
  } });
  const entry = await runtime.tool({ repo: 'example/repo', head: 'feature' });
  await runtime.click(entry.callId, 'prui:settings');
  fail = true;
  const failed = await runtime.tool({ card_id: entry.callId });
  assert.deepEqual(failed.reply.result.settings, { unreadable: true });
  const html = runtime.lastCard(entry.callId).html;
  assert.doesNotMatch(html, /data-ghost-action="prset:/, 'unknown must not manufacture toggle/model choices');
  assert.ok(visibleText(html).includes(zhCopy.prSettingsUnknown));
  assert.match(html, /data-ghost-action="prui:settingsRefresh"/);
  fail = false;
  await runtime.click(entry.callId, 'prui:settingsRefresh');
  assert.match(runtime.lastCard(entry.callId).html, /prset:ciRetry:off" data-ghost-toggle="on"/);
  assert.equal(writes, 0, 'refresh only reads, never grants or revokes authorization');
});

test('unknown settings use a compact declared height and restore it on refresh for every PR stage', async () => {
  for (const stage of ['ask', 'open', 'closed', 'merged']) {
    let fail = false, writes = 0;
    const runtime = createPrRuntime({
      github: prGraphql({ number: 7, state: stage === 'closed' ? 'CLOSED' : 'OPEN', merged: stage === 'merged' }),
      preferences: async (_, init) => {
        if (init.method === 'PUT') writes++;
        return fail ? { ok: false } : { ok: true, json: async () => ({}) };
      },
    });
    const entry = await runtime.tool(stage === 'ask' ? { repo: 'octo/repo', head: 'feature' } : { repo: 'octo/repo', pr: 7 });
    await runtime.click(entry.callId, 'prui:settings');
    const known = runtime.lastCard(entry.callId).height;
    fail = true;
    await runtime.tool({ card_id: entry.callId });
    const unknown = runtime.lastCard(entry.callId).height;
    assert.ok(unknown < known, stage + ': shorter unknown panel must not retain full settings height');
    await runtime.click(entry.callId, 'prui:settings');
    assert.ok(runtime.lastCard(entry.callId).height < unknown, stage + ': closing removes the panel height');
    await runtime.click(entry.callId, 'prui:settings');
    assert.equal(runtime.lastCard(entry.callId).height, unknown);
    fail = false;
    await runtime.click(entry.callId, 'prui:settingsRefresh');
    assert.equal(runtime.lastCard(entry.callId).height, known, stage + ': successful read restores the full panel');
    assert.equal(writes, 0);
  }
});

test('reference cards reserve only visible revocation or unknown content height and restore open settings', async (t) => {
  for (const unreadable of [false, true]) {
    await t.test(unreadable ? 'unknown settings' : 'known settings', async () => {
      let fail = false, writes = 0;
      const runtime = createPrRuntime({ github: prGraphql(), preferences: async (_, init) => {
        if (init.method === 'PUT') writes++;
        return fail ? { ok: false } : { ok: true, json: async () => ({}) };
      } });
      const viewer = await runtime.tool({ repo: 'octo/repo', pr: 42 });
      const collapsed = runtime.lastCard(viewer.callId).height;
      await runtime.click(viewer.callId, 'prui:settings');
      const expanded = runtime.lastCard(viewer.callId).height;
      assert.ok(expanded > collapsed);
      const owner = await runtime.tool({ repo: 'octo/repo', pr: 42,
        ...(unreadable ? { claim_follow: true } : { following: true }),
        session_context: { session_id: 'other-task' } });
      fail = unreadable;
      const refresh = await runtime.tool({ card_id: viewer.callId });
      assert.equal(refresh.reply.result.disposition, 'existing_task');
      const referenceHeight = collapsed + (unreadable ? 120 : 0);
      assert.equal(runtime.lastCard(viewer.callId).height, referenceHeight, 'no full settings panel on references');
      assert.doesNotMatch(runtime.lastCard(viewer.callId).html, /data-ghost-action="(?:prset:|prui:settings")/);
      if (unreadable) assert.match(runtime.lastCard(viewer.callId).html, /prui:settingsRefresh/);
      assert.equal(JSON.parse(runtime.files.get(`pr-cards/${viewer.callId}.json`)).settingsOpen, true);
      await runtime.click(viewer.callId, 'prui:settingsRefresh');
      assert.equal(runtime.lastCard(viewer.callId).height, referenceHeight);
      await runtime.tool({ card_id: owner.callId, following: false, session_context: { session_id: 'other-task' } });
      await runtime.tool({ card_id: viewer.callId });
      const restored = runtime.lastCard(viewer.callId).height;
      assert.ok(restored > collapsed, 'local settings remain open after the other owner releases');
      if (unreadable) assert.ok(restored < expanded);
      else assert.equal(restored, expanded);
      assert.equal(writes, 0);
      assert.equal(runtime.agentRuns.length, 0);
    });
  }
});

test('a reference card revokes global retry consent without changing follow ownership', async () => {
  let kv = { unrelated: { keep: true }, prCard: { ciRetryRepush: true } }, writes = 0;
  const runtime = createPrRuntime({ github: prGraphql(), preferences: async (_, init) => {
    if (init.method === 'PUT') { writes++; kv = JSON.parse(init.body); }
    return { ok: true, json: async () => structuredClone(kv) };
  } });
  const owner = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true,
    session_context: { session_id: 'other-task' } });
  const ownerPath = `pr-cards/${owner.callId}.json`;
  const ownerBefore = runtime.files.get(ownerPath);
  const viewer = await runtime.tool({ repo: 'octo/repo', pr: 42 });
  assert.equal(viewer.reply.result.disposition, 'existing_task');
  assert.match(runtime.lastCard(viewer.callId).html, /prset:ciRetry:off" data-ghost-toggle="on"/);
  assert.doesNotMatch(runtime.lastCard(viewer.callId).html, /prset:ciRetry:on|prset:follow|pr:stop"/);
  const onHeight = runtime.lastCard(viewer.callId).height;
  await runtime.click(viewer.callId, 'prset:ciRetry:on');
  assert.equal(writes, 0, 'reference cannot grant permission');
  await runtime.click(viewer.callId, 'prset:ciRetry:off');
  assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, false);
  assert.deepEqual(kv.unrelated, { keep: true });
  assert.ok(runtime.lastCard(viewer.callId).height < onHeight);
  kv.prCard.ciRetryRepush = true; // Another card changed the shared value; stale Off still means Off.
  await runtime.click(viewer.callId, 'prset:ciRetry:off');
  assert.equal(kv.prCard.ciRetryRepush, undefined);
  assert.equal(writes, 2);
  assert.equal(runtime.files.get(ownerPath), ownerBefore);
  assert.equal(runtime.agentRuns.length, 0);
});

test('reference revocation reconciles uncertain writes and unknown reads without replay or handoff', async () => {
  for (const unavailable of [false, true]) {
    let kv = { prCard: { ciRetryRepush: true } }, writes = 0, failRead = false;
    const runtime = createPrRuntime({ github: prGraphql(), preferences: async (_, init) => {
      if (init.method === 'PUT') {
        writes++; kv = JSON.parse(init.body); failRead = unavailable;
        throw new Error('write receipt lost');
      }
      return failRead ? { ok: false } : { ok: true, json: async () => structuredClone(kv) };
    } });
    const owner = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true,
      session_context: { session_id: 'other-task' } });
    const before = runtime.files.get(`pr-cards/${owner.callId}.json`);
    const viewer = await runtime.tool({ repo: 'octo/repo', pr: 42 });
    await runtime.click(viewer.callId, 'prset:ciRetry:off');
    const html = runtime.lastCard(viewer.callId).html;
    assert.ok(visibleText(html).includes(zhCopy.prSettingFailed));
    assert.doesNotMatch(html, /prset:ciRetry:on|prset:ciRetry:off/);
    if (unavailable) {
      assert.ok(visibleText(html).includes(zhCopy.prSettingsUnknown));
      await runtime.click(viewer.callId, 'prset:ciRetry:off');
      assert.equal(writes, 1, 'unreadable KV cannot be overwritten by another Off');
    }
    failRead = false;
    await runtime.click(viewer.callId, 'prui:settingsRefresh');
    assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, false);
    assert.equal(writes, 1);
    assert.equal(runtime.files.get(`pr-cards/${owner.callId}.json`), before);
    assert.equal(runtime.agentRuns.length, 0);
  }
});

test('uncertain preference mutations read back actual state without replaying the write', async () => {
  for (const action of ['prset:ciRetry:on', 'prset:ciRetry:off', 'prset:rename']) {
    for (const mode of ['throw', 'rejected', 'readback-fails', 'accepted-readback-fails']) {
      let kv = { prCard: { ciRetryRepush: action !== 'prset:ciRetry:on' } }, writes = 0, readbacks = 0, unavailable = false;
      const runtime = createPrRuntime({ preferences: async (_, init) => {
        if (init.method === 'PUT') {
          kv = JSON.parse(init.body); writes++;
          if (mode === 'rejected') return { ok: false };
          unavailable = mode === 'readback-fails' || mode === 'accepted-readback-fails';
          if (mode === 'accepted-readback-fails') return { ok: true };
          throw new Error('response lost after persistence');
        }
        if (writes) readbacks++;
        return unavailable ? { ok: false } : { ok: true, json: async () => structuredClone(kv) };
      } });
      const card = await runtime.tool({ repo: 'example/repo', head: 'feature' });
      await runtime.click(card.callId, 'prui:settings');
      if (action === 'prset:rename') await runtime.click(card.callId, 'prset:scope:global');
      await runtime.click(card.callId, action);
      assert.ok(readbacks > 0, 'a failed PUT result must be reconciled with a read');
      const html = runtime.lastCard(card.callId).html;
      if (unavailable) {
        assert.doesNotMatch(html, /data-ghost-action="prset:/);
        assert.ok(visibleText(html).includes(zhCopy.prSettingsUnknown));
      } else {
        assert.ok(visibleText(html).includes(zhCopy.prSettingFailed));
        assert.match(html, kv.prCard.ciRetryRepush ? /prset:ciRetry:off" data-ghost-toggle="on"/ : /prset:ciRetry:on" data-ghost-toggle="off"/);
      }
      unavailable = false;
      await runtime.click(card.callId, 'prui:settingsRefresh');
      assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.ci_retry_repush, kv.prCard.ciRetryRepush === true);
      assert.equal(writes, 1, 'read-back and refresh cannot repeat an uncertain mutation');
    }
  }
});

test('malformed preference storage is unknown and cannot overwrite unrelated data', async () => {
  for (const kv of [null, [], 1, 'invalid']) {
    let writes = 0;
    const runtime = createPrRuntime({ preferences: async (_, init) => {
      if (init.method === 'PUT') writes++;
      return { ok: true, json: async () => kv };
    } });
    const card = await runtime.tool({ repo: 'example/repo', head: 'feature' });
    assert.deepEqual(card.reply.result.settings, { unreadable: true });
    await runtime.click(card.callId, 'prset:ciRetry:on');
    assert.equal(writes, 0);
    assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.ok, false);
  }
});

test('releasing a source task reservation lets the dedicated task claim the follow-up', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const source = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true });
  const blocked = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 'dedicated' } });
  assert.equal(blocked.reply.result.disposition, 'existing_task');
  await runtime.tool({ card_id: source.reply.result.card_id, following: false });
  const claimed = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 'dedicated' } });
  assert.equal(claimed.reply.result.disposition, undefined);
  assert.equal(claimed.reply.result.follow_claimed, true);
});

// Legacy clients dispatch the ordinary action after stripping the optional native task link.
// Navigation must use the active task at click time without creating a second reservation.
test('legacy task-entry clicks return only a navigation handoff and retain follow ownership', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const owner = await runtime.tool({ repo: 'octo/repo', pr: 42, following: true });
  const ref = await runtime.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's2' } });
  const ownerBefore = runtime.files.get(`pr-cards/${owner.callId}.json`);
  await runtime.click(ref.callId, 'pr:open-task', { sessionId: 'foreign' });
  await runtime.click(ref.callId, 'pr:open-task', { sessionId: 's2', userActionToken: undefined });
  assert.equal(runtime.agentRuns.length, 0);
  await runtime.click(ref.callId, 'pr:open-task', { sessionId: 's2' });
  assert.equal(runtime.agentRuns.length, 1);
  const request = runtime.agentRuns[0];
  assert.equal(request.mode, 'continue');
  assert.equal(request.event.action, 'open-task');
  assert.equal(request.event.task_url, 'cindy://session/s1');
  assert.match(request.userMessage, /仅在当前回复中显示一个 Markdown 链接/);
  assert.equal(runtime.files.get(`pr-cards/${owner.callId}.json`), ownerBefore);
  const refState = [...runtime.files.values()].map(JSON.parse).find(card => card.id === ref.callId);
  assert.equal(!!refState.following, false);
  assert.equal(!!refState.pending, false);
  await runtime.tool({ card_id: owner.callId, following: false });
  await runtime.tool({ repo: 'octo/repo', pr: 42, following: true, session_context: { session_id: 's3' } });
  await runtime.click(ref.callId, 'pr:open-task', { sessionId: 's2' });
  assert.equal(runtime.agentRuns.at(-1).event.task_url, 'cindy://session/s3');
});

function followScheduler(options = {}) {
  const rows = new Map();
  const runs = new Map();
  const calls = [];
  const createAttempts = [];
  const updateAttempts = [];
  let dedicatedSeq = 0;
  const VALID_AGENTS = new Set(['codex', 'claude-code', 'pi', 'acp']);
  const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
  // Read-only lookups across the user's computers: groups as cindy_scheduler returns them for device "all".
  const remoteLookups = [];
  const hostApi = {
    host: { async call(server, tool, args) {
      assert.equal(server, 'cindy_scheduler');
      if (args.device === 'all') {
        assert.equal(tool, 'schedule_list');
        remoteLookups.push(JSON.parse(JSON.stringify(args)));
        if (options.remoteLookup) return options.remoteLookup(args);
        const groups = [
          { deviceId: 'local', deviceName: 'This computer', local: true, available: true, ok: true, data: [...rows.values()] },
          ...(options.remoteGroups ? options.remoteGroups() : []),
        ];
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, groups, partial: false }) }] };
      }
      assert.equal(args.device, 'local');
      calls.push(tool);
      let data;
      if (tool === 'schedule_create') {
        createAttempts.push(JSON.parse(JSON.stringify(args)));
        if (options.onCreate) {
          const override = options.onCreate(args, rows, createAttempts);
          if (override) return { content: [{ type: 'text', text: JSON.stringify(override) }] };
        }
        if (args.dedicatedSession !== undefined) {
          if (!options.supportsDedicatedSession) {
            return {
              isError: true,
              content: [{
                type: 'text',
                text: JSON.stringify({
                  ok: false,
                  errorCode: 'INVALID_ARGS',
                  data: {
                    validation_errors: [{ path: [], message: "Unrecognized key(s) in object: 'dedicatedSession'" }],
                  },
                }),
              }],
            };
          }
        }
        if (options.createRace) {
          data = { ...args, id: 'other-entry', status: 'active', updatedAt: 1000 };
          rows.set(data.id, data);
          if (options.createRace !== 'different-receipt') throw new Error('create receipt unavailable');
          data = { ...data, id: 'created-receipt' };
        } else {
        if (options.reject) throw new Error('scheduler unavailable');
        let id = 'sch-1';
        if (rows.has(id)) {
          let n = 2;
          while (rows.has(`sch-${n}`)) n++;
          id = `sch-${n}`;
        }
        if (args.dedicatedSession !== undefined) {
          const { dedicatedSession, ...restArgs } = args;
          const dedicatedId = `dedicated-s-${++dedicatedSeq}`;
          const savedRow = { ...restArgs, id, targetSessionId: dedicatedId, status: 'active', updatedAt: 1000 };
          rows.set(savedRow.id, savedRow);
          data = {
            ...savedRow,
            dedicatedSession: {
              sessionId: dedicatedId,
              title: dedicatedSession.title || args.name,
              worktreeStatus: 'ready',
              worktreePath: `/repo/.cindy-worktrees/${dedicatedId}`,
            },
          };
        } else {
          data = { ...args, id, status: 'active', updatedAt: 1000 };
          rows.set(data.id, data);
        }
        if (options.loseCreateReceipt) throw new Error('lost receipt');
        }
      } else if (tool === 'schedule_update') {
        updateAttempts.push(JSON.parse(JSON.stringify(args)));
        if (options.onUpdate) {
          const override = options.onUpdate(args, rows, updateAttempts);
          if (override) return { content: [{ type: 'text', text: JSON.stringify(override) }] };
        }
        if (options.failUpdate) throw new Error('update unavailable');
        const row = rows.get(args.id);
        if (!row) throw new Error('Schedule not found: ' + args.id);
        if (args.agentKind !== undefined && !VALID_AGENTS.has(args.agentKind)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: false, errorCode: 'INVALID_ARGS', message: 'Invalid enum value agentKind' }) }] };
        }
        if (args.modelAgentKind !== undefined && args.modelAgentKind !== null && !VALID_AGENTS.has(args.modelAgentKind)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: false, errorCode: 'INVALID_ARGS', message: 'Invalid enum value modelAgentKind' }) }] };
        }
        if (args.effort !== undefined && args.effort !== null && !VALID_EFFORTS.has(args.effort)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: false, errorCode: 'INVALID_ARGS', message: 'Invalid enum value effort' }) }] };
        }
        if (args.modelGroup !== undefined && args.modelGroup !== null && (typeof args.modelGroup !== 'string' || !args.modelGroup || args.modelGroup.length > 64)) {
          return { content: [{ type: 'text', text: JSON.stringify({ ok: false, errorCode: 'INVALID_ARGS', message: 'Invalid modelGroup' }) }] };
        }
        const next = { ...row };
        for (const [key, value] of Object.entries(args)) {
          if (key === 'device' || key === 'id') continue;
          if (value === null && ['model', 'providerId', 'effort', 'modelAgentKind', 'modelAgentDeviceId', 'modelGroup'].includes(key)) {
            delete next[key];
          } else {
            next[key] = value;
          }
        }
        next.updatedAt = (row.updatedAt || 1000) + 1;
        rows.set(args.id, next);
        data = { ...next };
      } else if (tool === 'schedule_get') {
        if (options.failGet) throw new Error('cannot verify');
        if (options.beforeGet) options.beforeGet(rows, args.id);
        data = rows.get(args.id) ?? null;
      } else if (tool === 'schedule_list') {
        if (options.failList) throw new Error('cannot list schedules');
        data = [...rows.values()];
      } else if (tool === 'schedule_list_runs') {
        if (options.failListRuns) throw new Error('cannot list runs');
        const list = runs.get(args.scheduleId) || [];
        data = typeof args.limit === 'number' ? list.slice(0, args.limit) : list.slice();
      } else if (tool === 'schedule_delete') {
        if (options.failDelete) throw new Error('cannot delete schedule');
        data = { deleted: args.id };
        rows.delete(args.id);
      } else if (tool === 'schedule_resume') {
        if (options.beforeResume) options.beforeResume(rows, args.id);
        if (options.failResume) throw new Error('resume unavailable');
        const row = rows.get(args.id);
        if (!row) throw new Error('not found');
        if (options.rejectResumeStatus) {
          row.status = options.rejectResumeStatus;
        } else {
          row.status = 'active';
        }
        data = { ...row };
        if (options.loseResumeReceipt) throw new Error('lost resume receipt');
      } else if (tool === 'schedule_pause') {
        if (options.beforePause) options.beforePause(rows, args.id);
        if (options.failPause) throw new Error('pause unavailable');
        const row = rows.get(args.id);
        if (!row) throw new Error('not found');
        if (options.rejectPauseStatus) {
          row.status = options.rejectPauseStatus;
        } else {
          row.status = 'paused';
        }
        data = { ...row };
        if (options.losePauseReceipt) throw new Error('lost pause receipt');
      } else throw new Error('unexpected ' + tool);
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] };
    } },
    node: { async request({ method, params }) {
      if (method === 'prRuleViewer') return { ok: true, result: { login: options.viewer ?? 'reviewer' } };
      if (method === 'readPrRuleIssue') return { ok: true, result: options.ruleIssue ? { issue: options.ruleIssue } : null };
      if (method === 'resolveDedicatedFollowTarget') {
        const resolved = options.resolveDedicatedTarget
          ? await options.resolveDedicatedTarget(params)
          : followWorker.resolveDedicatedFollowTarget(params);
        return { ok: true, result: resolved };
      }
      assert.equal(method, 'followSkillDir');
      if (options.beforeDir) options.beforeDir(rows);
      if (typeof options.failDir === 'function' ? options.failDir() : options.failDir) throw new Error('skill directory temporarily unavailable');
      const dir = options.skillDir ?? '/approved skills/agent-skills/skills/_root__cindy-github--pr';
      return { ok: true, result: options.platform === undefined ? dir : { dir, platform: options.platform } };
    } },
  };
  return { hostApi, calls, rows, runs, createAttempts, updateAttempts, remoteLookups };
}

test('a merge from the PR card settles the bound follow-up immediately (delete verified plugin schedules, keep custom hook)', async () => {
  for (const outcome of ['merged', 'unknown']) {
    const { hostApi, calls, rows } = followScheduler();
    const runtime = mergeablePrRuntime({ hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await runtime.tool({ repo: 'octo/repo', pr: 42, published: true });
    const cardId = opened.reply.result.card_id;
    assert.equal(opened.reply.result.follow_state, 'active');

    runtime.setOutcome(outcome);
    await runtime.click(cardId, 'pr:merge');
    await runtime.click(cardId, 'pr:merge-confirm:1');
    if (outcome === 'unknown') {
      runtime.pr.state = 'MERGED';
      runtime.pr.merged = true;
      await runtime.click(cardId, 'pr:merge-recheck');
    }
    const mergedHtml = runtime.lastCard(cardId).html;
    assert.match(mergedHtml, /data-ghost-task-archive-state="merged"/);
    assert.equal(rows.size, 0, outcome);
    assert.equal(calls.includes('schedule_delete'), true, outcome);
    assert.equal(calls.includes('schedule_pause'), false, outcome);
    assert.doesNotMatch(mergedHtml, /跟进中|暂停跟进|查看调度|手动停止/, outcome);
    const refreshed = await runtime.tool({ card_id: cardId });
    assert.equal(refreshed.reply.result.stage, 'merged', outcome);
    assert.equal(refreshed.reply.result.follow_state, 'stopped', outcome);
  }

  // User-edited / legacy schedule (active or paused) with verified plugin hook is ALSO deleted on terminal merge.
  for (const initialStatus of ['active', 'paused']) {
    const { hostApi, calls, rows } = followScheduler();
    const runtime = mergeablePrRuntime({ hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await runtime.tool({ repo: 'octo/repo', pr: 42, published: true });
    const cardId = opened.reply.result.card_id;
    rows.get('sch-1').model = 'custom-user-model';
    rows.get('sch-1').providerId = 'custom';
    rows.get('sch-1').modelAgentKind = 'claude-code';
    rows.get('sch-1').status = initialStatus;
    if (initialStatus === 'paused') await runtime.tool({ card_id: cardId });
    await runtime.click(cardId, 'pr:merge');
    await runtime.click(cardId, 'pr:merge-confirm:1');
    assert.equal(calls.includes('schedule_delete'), true, initialStatus);
    assert.equal(calls.includes('schedule_pause'), false, initialStatus);
    assert.equal(rows.size, 0, initialStatus);
    const html = runtime.lastCard(cardId).html;
    assert.doesNotMatch(html, /跟进中|跟进已暂停|暂停跟进|查看调度|手动停止/, initialStatus);
    assert.match(visibleText(html)[1], /^octo\/repo · 已合并$/, initialStatus);
    const refreshed = await runtime.tool({ card_id: cardId });
    assert.equal(refreshed.reply.result.follow_state, 'stopped', initialStatus);
  }

  // Custom preRunHook schedule is left untouched on in-card merge and shows the neutral note.
  {
    const { hostApi, calls, rows } = followScheduler();
    const runtime = mergeablePrRuntime({ hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await runtime.tool({ repo: 'octo/repo', pr: 42, published: true });
    const cardId = opened.reply.result.card_id;
    rows.get('sch-1').preRunHook = { command: 'node /custom/user-check.mjs', timeoutMs: 60000 };
    await runtime.click(cardId, 'pr:merge');
    await runtime.click(cardId, 'pr:merge-confirm:1');
    assert.equal(calls.includes('schedule_delete'), false);
    assert.equal(calls.includes('schedule_pause'), false);
    assert.equal(rows.get('sch-1').status, 'active');
    assert.match(runtime.lastCard(cardId).html, /var\(--text-secondary\)[^>]*>这条跟进使用自定义检查/);
  }
});

test('follow-up model row stays hidden until PR settings are opened and sets the model on the first follow-up', async () => {
  const { hostApi, rows } = followScheduler();
  const runtime = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } },
    pickModel: () => assert.fail('an inline choice must not open a second picker') });
  const route = { agentKind: 'codex', providerId: 'openai', model: 'sol', effort: 'high', fastMode: false };
  const { callId } = await runtime.tool({ repo: 'octo/repo', head: 'topic' });
  const collapsedAskHtml = runtime.lastCard(callId).html;
  assert.doesNotMatch(collapsedAskHtml, /data-ghost-action="prset:model(?:Task|Pick)?"/);

  await runtime.click(callId, 'prui:settings');
  const openSettingsHtml = runtime.lastCard(callId).html;
  assert.match(openSettingsHtml, /data-ghost-action="prset:modelPick"[^>]+data-ghost-model-select=""/);
  await runtime.click(callId, 'prset:modelPick', { modelSelection: route });
  assert.deepEqual(savedCard(runtime, callId).overrides.followModel.route, route);
  assert.match(runtime.lastCard(callId).html, /data-ghost-action="prset:modelPick"[^>]+sol/);
  assert.equal(rows.size, 0);

  await runtime.click(callId, 'prui:settings');
  assert.doesNotMatch(runtime.lastCard(callId).html, /data-ghost-action="prset:model(?:Task|Pick)?"/);

  await runtime.tool({ card_id: callId, pr: 42, published: true });
  assert.equal(rows.size, 1);
  assert.equal(rows.get('sch-1').model, 'sol');
  assert.equal(rows.get('sch-1').effort, 'high');
  assert.doesNotMatch(runtime.lastCard(callId).html, /data-ghost-action="prset:model(?:Task|Pick)?"/);

  // Open PR before following starts also keeps the model selector inside PR settings.
  const openRuntime = createPrRuntime({ github: prGraphql(), hostApi: followScheduler().hostApi, kv: { prCard: { autoFollow: false } },
    pickModel: () => assert.fail('collapsed open card must not open model picker') });
  const openCard = await openRuntime.tool({ repo: 'octo/repo', pr: 42 });
  assert.doesNotMatch(openRuntime.lastCard(openCard.callId).html, /data-ghost-action="prset:model(?:Task|Pick)?"/);
});

test('publication starts exactly one verified follow-up without a model turn; open card pauses it and terminal PR deletes it', async () => {
  const { hostApi, calls, rows } = followScheduler();
  const runtime = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: {
    autoFollow: true, followModel: { route: { agentKind: 'cc', providerId: 'chosen', model: 'sonnet',
      effort: 'high', fastMode: false, agentDeviceId: 'remote' } },
  } } });
  const { callId } = await runtime.tool({ repo: 'octo/repo', head: 'topic' });
  const result = (await runtime.tool({ card_id: callId, pr: 42 })).reply.result;
  assert.equal(result.follow_state, 'active');
  assert.equal(result.todo, undefined);
  const schedule = rows.get('sch-1');
  assert.equal(schedule.targetSessionId, 's1');
  assert.equal(schedule.modelAgentKind, 'claude-code');
  assert.equal(schedule.modelAgentDeviceId, 'remote');
  assert.equal(schedule.providerId, 'chosen');
  assert.equal(schedule.model, 'sonnet');
  assert.equal(schedule.effort, 'high');
  assert.equal(schedule.intervalMs, 300000);
  assert.equal(schedule.prTrigger.url, 'https://github.com/octo/repo/pull/42');
  assert.match(schedule.preRunHook.command, /pr-node\.cjs" pr-heartbeat-gate\.mjs https:\/\/github\.com\/octo\/repo\/pull\/42$/);
  await runtime.tool({ card_id: callId, pr: 42, published: true });
  assert.equal(calls.filter(c => c === 'schedule_create').length, 1);
  await runtime.click(callId, 'pr:stop');
  assert.equal(rows.size, 1);
  assert.equal(rows.get('sch-1').status, 'paused');
  assert.equal((await runtime.tool({ card_id: callId })).reply.result.follow_state, 'paused');
  runtime.setGithub(prGraphql({ merged: true }));
  assert.equal((await runtime.tool({ card_id: callId })).reply.result.follow_state, 'stopped');
  assert.equal(rows.size, 0);
  assert.equal(runtime.agentRuns.length, 0);
});

test('lost or mismatched create receipts do not record scheduleDefaults, while open pause still works uniformly', async () => {
  for (const options of [{ loseCreateReceipt: true }, { createRace: 'rejected' }, { createRace: 'different-receipt' }]) {
    const { hostApi, calls, rows } = followScheduler(options);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.follow_state, 'active');
    const row = [...rows.values()][0];
    const saved = savedCard(rt, opened.callId);
    assert.equal(saved.scheduleId, row.id);
    assert.equal(saved.scheduleDefaults, undefined);
    assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"/);
    await rt.click(opened.callId, 'pr:stop');
    assert.equal(calls.includes('schedule_delete'), false);
    assert.equal(calls.includes('schedule_pause'), true);
    assert.equal(rt.agentRuns.length, 0);
    assert.equal(rows.get(row.id).status, 'paused');
  }
});

const oldFollowHook = (url, timeoutMs = 180000) => ({
  command: 'node "/approved skills/agent-skills/skills/_root__cindy-github--pr/scripts/pr-heartbeat-gate.mjs" ' + url,
  timeoutMs,
});

test('reuse identifies the exact old generated hook, preserves it and gives the manual repair command', async () => {
  const { hostApi, calls, rows } = followScheduler();
  const url = 'https://github.com/octo/repo/pull/42';
  const old = { id: 'old', targetSessionId: 's1', status: 'active', recurring: true,
    prompt: 'Follow ' + url, intervalMs: 600000, cronExpr: '*/10 * * * *',
    model: 'previous-choice', nextFireAt: 12345, preRunHook: oldFollowHook(url, 123456) };
  rows.set('old', old);
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
  assert.equal(opened.reply.result.follow_state, 'unverified');
  const repair = opened.reply.result.legacy_hook_repair;
  assert.equal(repair.schedule_id, old.id);
  assert.match(repair.command, /pr-node\.cjs" pr-heartbeat-gate\.mjs https:\/\/github\.com\/octo\/repo\/pull\/42$/);
  assert.deepEqual(rows.get(old.id), old);
  assert.equal(calls.some(c => ['schedule_create', 'schedule_update'].includes(c)), false);
  // The user explicitly changes the command in Automation settings.
  rows.set(old.id, { ...old, preRunHook: { ...old.preRunHook, command: repair.command } });
  const refreshed = await rt.tool({ card_id: opened.callId });
  assert.equal(refreshed.reply.result.follow_state, 'active');
  assert.equal(refreshed.reply.result.legacy_hook_repair, undefined);
  assert.equal(rows.get(old.id).preRunHook.timeoutMs, 123456);
  await rt.click(opened.callId, 'pr:stop');
  assert.equal(rows.size, 1);
  assert.equal(calls.includes('schedule_delete'), false);
});

test('a concurrent user command or timeout save during GitHub refresh is never overwritten', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  for (const change of [
    { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url, timeoutMs: 98765 },
    { ...oldFollowHook(url), timeoutMs: 98765 },
  ]) {
    const { hostApi, calls, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    const before = { ...rows.get('sch-1'), preRunHook: oldFollowHook(url) };
    rows.set('sch-1', before);
    let saved = false;
    const callCount = calls.length;
    rt.setGithub(request => {
      // The last schedule read must happen after the GitHub response.
      assert.equal(calls.length, callCount);
      rows.set('sch-1', { ...before, preRunHook: change });
      saved = true;
      return prGraphql()(request);
    });
    const refreshed = await rt.tool({ card_id: opened.callId });
    assert.equal(refreshed.reply.ok, true);
    assert.equal(saved, true);
    assert.deepEqual(rows.get('sch-1').preRunHook, change);
    assert.equal(calls.includes('schedule_update'), false);
    assert.equal(refreshed.reply.result.legacy_hook_repair !== undefined, change.command === before.preRunHook.command);
  }
});

test('a saved PR card cannot be rebound to another repository with the same PR number', async () => {
  const { hostApi, calls, rows } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi });
  const original = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
  const originalPath = `pr-cards/${original.callId}.json`;
  const other = { id: 'other', targetSessionId: 's1', status: 'active', recurring: true,
    preRunHook: oldFollowHook('https://github.com/other/repo/pull/42') };
  rows.set(other.id, other);
  const before = rt.files.get(originalPath);
  const callCount = calls.length;
  let fetched = false;
  rt.setGithub(() => { fetched = true; return prGraphql({ owner: 'other' })(); });
  for (const args of [
    { repo: 'other/repo' },
    { repo: 'other/repo', pr: 42 },
    { pr: 'https://github.com/other/repo/pull/42' },
    { repo: 'other/repo', session_context: { session_id: 's2' } },
    { repo: 'other/repo', pr: 'https://github.com/octo/repo/pull/42' },
  ]) {
    const result = await rt.tool({ card_id: original.callId, ...args });
    assert.equal(result.reply.ok, false);
  }
  assert.equal(fetched, false, 'reject before asking GitHub or the scheduler');
  assert.equal(calls.length, callCount);
  assert.equal(rt.files.get(originalPath), before);
  assert.deepEqual(rows.get(other.id), other);
  rt.setGithub(prGraphql());
  const same = await rt.tool({ card_id: original.callId, repo: 'OCTO/Repo' });
  assert.equal(same.reply.ok, true);
  assert.equal(JSON.parse(rt.files.get(originalPath)).repo, 'octo/repo');
  assert.ok(!JSON.parse(rt.files.get(originalPath)).scheduleId);
});

test('refresh uses the schedule state after GitHub returns: pause, delete or changed ownership', async () => {
  for (const action of ['pause', 'delete', 'rebind']) {
    const { hostApi, calls, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.get('sch-1').preRunHook = oldFollowHook('https://github.com/octo/repo/pull/42');
    const count = calls.length;
    rt.setGithub(request => {
      assert.equal(calls.length, count, 'the schedule is read after the PR request');
      if (action === 'pause') rows.get('sch-1').status = 'paused';
      else if (action === 'delete') rows.delete('sch-1');
      else rows.get('sch-1').targetSessionId = 's2';
      return prGraphql()(request);
    });
    const refreshed = await rt.tool({ card_id: opened.callId });
    if (action === 'rebind') {
      assert.equal(refreshed.reply.ok, false);
      assert.equal(rows.get('sch-1').targetSessionId, 's2');
    } else {
      assert.equal(refreshed.reply.result.follow_state, action === 'pause' ? 'paused' : 'stopped');
      assert.equal(refreshed.reply.result.legacy_hook_repair, undefined);
      assert.equal(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).following, false);
    }
    assert.deepEqual(calls.slice(count), ['schedule_get']);
  }
});

test('native Follow button shows a repair state, exact command and schedule ID for a mixed-case old PR URL', async () => {
  const { hostApi, calls, rows } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi });
  const ask = await rt.tool({ repo: 'octo/repo', head: 'topic' });
  await rt.tool({ card_id: ask.callId, pr: 42, published: true });
  const old = { id: 'old-schedule', targetSessionId: 's1', status: 'active', recurring: true,
    preRunHook: oldFollowHook('https://github.com/OCTO/Repo/pull/42', 123456) };
  rows.set(old.id, old);
  await rt.click(ask.callId, 'pr:follow');
  const card = rt.lastCard(ask.callId);
  const text = visibleText(card.html).join('\n');
  assert.match(text, /跟进待修复/);
  assert.match(text, /调度 ID：old-schedule/);
  assert.match(text, /node "\/approved skills\/agent-skills\/skills\/_root__cindy-github--pr\/scripts\/pr-node\.cjs" pr-heartbeat-gate\.mjs https:\/\/github\.com\/octo\/repo\/pull\/42/);
  assert.match(card.html, /<pre[^>]*user-select:text/);
  assert.doesNotMatch(card.html, /data-ghost-live-label=/);
  assert.equal(rt.agentRuns.length, 0, 'native button must provide the repair without a model turn');
  assert.deepEqual(rows.get(old.id), old);
  assert.equal(calls.some(c => ['schedule_create', 'schedule_update'].includes(c)), false);
});

test('owning card reports an active old hook only, never rewrites it or touches paused/foreign schedules', async () => {
  const { hostApi, calls, rows } = followScheduler();
  const url = 'https://github.com/octo/repo/pull/42';
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
  rows.get('sch-1').preRunHook = oldFollowHook(url);
  const peer = await rt.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's2' } });
  assert.equal(peer.reply.result.disposition, 'existing_task');
  rows.get('sch-1').status = 'paused';
  assert.equal((await rt.tool({ card_id: opened.callId })).reply.result.follow_state, 'paused');
  rows.get('sch-1').status = 'active';
  const refreshed = await rt.tool({ card_id: opened.callId });
  assert.equal(refreshed.reply.result.follow_state, 'unverified');
  assert.equal(refreshed.reply.result.legacy_hook_repair.schedule_id, 'sch-1');
  assert.deepEqual(rows.get('sch-1').preRunHook, oldFollowHook(url));
  assert.equal(calls.includes('schedule_update'), false);
  await rt.click(opened.callId, 'pr:stop');
  assert.equal(rows.size, 1);
  assert.equal(calls.includes('schedule_delete'), false);
  assert.deepEqual(rows.get('sch-1').preRunHook, oldFollowHook(url));
});

test('same-name project script, custom shell command and terminal PR remain untouched', async () => {
  const { hostApi, calls, rows } = followScheduler();
  const url = 'https://github.com/octo/repo/pull/42';
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
  for (const command of [
    'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url,
    'PATH="/modern/bin" ' + oldFollowHook(url).command,
    oldFollowHook(url).command.replace('/approved skills/', '/Approved skills/'),
    oldFollowHook(url).command.replace('" https:', '"  https:'),
    oldFollowHook(url).command.replace('/pull/', '/Pull/'),
  ]) {
    const custom = { command, timeoutMs: 1000 };
    rows.get('sch-1').preRunHook = custom;
    const result = await rt.tool({ card_id: opened.callId });
    assert.equal(result.reply.result.follow_state, 'unverified');
    assert.match(rt.lastCard(opened.callId).html, /var\(--text-secondary\)[^>]*>这条跟进使用自定义检查/);
    assert.equal(result.reply.result.legacy_hook_repair, undefined);
    assert.deepEqual(rows.get('sch-1').preRunHook, custom);
  }
  rows.get('sch-1').preRunHook = oldFollowHook(url);
  rt.setGithub(prGraphql({ merged: true }));
  const result = await rt.tool({ card_id: opened.callId });
  assert.equal(result.reply.result.stage, 'merged');
  assert.equal(result.reply.result.legacy_hook_repair, undefined);
  assert.equal(calls.includes('schedule_update'), false);
});

test('stabilized hook quoting follows the scheduler host platform (POSIX single quotes on macOS/Linux, double quotes only on Windows)', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  const posixSingle = (p) => `'${p.replace(/'/g, `'\\''`)}'`;
  const runFreshAdoption = async ({ skillDir, platform, command }) => {
    const { hostApi, calls, rows } = followScheduler({ skillDir, platform });
    const existing = {
      id: 'existing-hook', targetSessionId: 's1', status: 'active', recurring: true,
      prompt: 'Follow ' + url, preRunHook: { command, timeoutMs: 180000 },
    };
    rows.set(existing.id, existing);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    return { opened, rt, calls, rows, existing };
  };

  // 1. macOS and Linux accept POSIX single-quoted stabilized hooks (legacy + launcher) and reject invalid/Windows-backslash forms.
  for (const platform of ['darwin', 'linux']) {
    for (const skillDir of [
      '/approved skills/agent-skills/skills/_root__cindy-github--pr',
      "/Users/O'Brien/Library/Application Support/Cindy/agent-skills/skills/_root__cindy-github--pr",
    ]) {
      const legacyCommand = `node ${posixSingle(`${skillDir}/scripts/pr-heartbeat-gate.mjs`)} ${url}`;
      const legacyRun = await runFreshAdoption({ skillDir, platform, command: legacyCommand });
      assert.equal(legacyRun.opened.reply.result.follow_state, 'unverified');
      assert.equal(legacyRun.opened.reply.result.legacy_hook_repair.schedule_id, legacyRun.existing.id);
      assert.equal(
        legacyRun.opened.reply.result.legacy_hook_repair.command,
        `node "${skillDir}/scripts/pr-node.cjs" pr-heartbeat-gate.mjs ${url}`,
      );
      assert.equal(legacyRun.calls.includes('schedule_update'), false);

      // Refreshing an already-bound owning card exercises legacyFollowRepair.
      const refreshedLegacy = await legacyRun.rt.tool({ card_id: legacyRun.opened.callId });
      assert.equal(refreshedLegacy.reply.result.follow_state, 'unverified');
      assert.equal(refreshedLegacy.reply.result.legacy_hook_repair.schedule_id, legacyRun.existing.id);

      // Modern pr-node.cjs launcher stabilized with POSIX single quotes verifies active via exactFollowHook on fresh adoption.
      const launcherCommand = `node ${posixSingle(`${skillDir}/scripts/pr-node.cjs`)} pr-heartbeat-gate.mjs ${url}`;
      const launcherRun = await runFreshAdoption({ skillDir, platform, command: launcherCommand });
      assert.equal(launcherRun.opened.reply.result.follow_state, 'active');
      assert.equal(launcherRun.opened.reply.result.legacy_hook_repair, undefined);
      assert.equal(launcherRun.calls.includes('schedule_update'), false);

      for (const bad of [
        `node '${skillDir}/scripts/pr-heartbeat-gate.mjs" ${url}`,
        `node "${skillDir}/scripts/pr-node.cjs' pr-heartbeat-gate.mjs ${url}`,
        `node "${skillDir}\\scripts\\pr-node.cjs" pr-heartbeat-gate.mjs ${url}`,
        `node '/project/scripts/pr-heartbeat-gate.mjs' ${url}`,
        `node '/project/scripts/pr-node.cjs' pr-heartbeat-gate.mjs ${url}`,
      ]) {
        const rejectedRun = await runFreshAdoption({ skillDir, platform, command: bad });
        assert.equal(rejectedRun.opened.reply.result.follow_state, 'unverified', `expected rejection on ${platform} for: ${bad}`);
        assert.equal(rejectedRun.opened.reply.result.legacy_hook_repair, undefined);
        assert.equal(rejectedRun.calls.includes('schedule_create'), false);
      }
    }
  }

  // 2. Windows accepts double-quoted hooks (both '/' from cardFollowCommand and '\\' from Windows stabilization)
  //    and rejects POSIX single-quoted hooks from first adoption, ID-less legacy reconciliation, and bound refresh.
  const winSkillDir = String.raw`C:\Users\Alice Smith\AppData\Roaming\Cindy\owners\o1\ghost-install-state\agent-skills\skills\_root__cindy-github--pr`;
  for (const okLauncher of [
    `node "${winSkillDir}/scripts/pr-node.cjs" pr-heartbeat-gate.mjs ${url}`,
    `node "${winSkillDir}\\scripts\\pr-node.cjs" pr-heartbeat-gate.mjs ${url}`,
  ]) {
    const winLauncher = await runFreshAdoption({ skillDir: winSkillDir, platform: 'win32', command: okLauncher });
    assert.equal(winLauncher.opened.reply.result.follow_state, 'active', `expected active on win32 for: ${okLauncher}`);
    assert.equal(winLauncher.opened.reply.result.legacy_hook_repair, undefined);
    assert.equal(winLauncher.calls.includes('schedule_create'), false);
    assert.match(winLauncher.rt.lastCard(winLauncher.opened.callId).html, /data-ghost-live-label="跟进中"/);
  }

  for (const okLegacy of [
    `node "${winSkillDir}/scripts/pr-heartbeat-gate.mjs" ${url}`,
    `node "${winSkillDir}\\scripts\\pr-heartbeat-gate.mjs" ${url}`,
  ]) {
    const winLegacy = await runFreshAdoption({ skillDir: winSkillDir, platform: 'win32', command: okLegacy });
    assert.equal(winLegacy.opened.reply.result.follow_state, 'unverified', `expected unverified on win32 for: ${okLegacy}`);
    assert.equal(winLegacy.opened.reply.result.legacy_hook_repair.schedule_id, winLegacy.existing.id);
    assert.equal(
      winLegacy.opened.reply.result.legacy_hook_repair.command,
      `node "${winSkillDir}/scripts/pr-node.cjs" pr-heartbeat-gate.mjs ${url}`,
    );
    const refreshed = await winLegacy.rt.tool({ card_id: winLegacy.opened.callId });
    assert.equal(refreshed.reply.result.follow_state, 'unverified');
    assert.equal(refreshed.reply.result.legacy_hook_repair.schedule_id, winLegacy.existing.id);
  }

  for (const rejectedWin of [
    `node ${posixSingle(`${winSkillDir}/scripts/pr-node.cjs`)} pr-heartbeat-gate.mjs ${url}`,
    `node ${posixSingle(`${winSkillDir}\\scripts\\pr-node.cjs`)} pr-heartbeat-gate.mjs ${url}`,
    `node ${posixSingle(`${winSkillDir}/scripts/pr-heartbeat-gate.mjs`)} ${url}`,
    `node ${posixSingle(`${winSkillDir}\\scripts\\pr-heartbeat-gate.mjs`)} ${url}`,
  ]) {
    // First-adoption entry point must reject POSIX single-quoted commands on Windows instead of showing "跟进中".
    const winRejected = await runFreshAdoption({ skillDir: winSkillDir, platform: 'win32', command: rejectedWin });
    assert.equal(winRejected.opened.reply.result.follow_state, 'unverified', `expected win32 rejection for: ${rejectedWin}`);
    assert.equal(winRejected.opened.reply.result.legacy_hook_repair, undefined);
    assert.equal(winRejected.calls.includes('schedule_create'), false);
    assert.doesNotMatch(winRejected.rt.lastCard(winRejected.opened.callId).html, /data-ghost-live-label="跟进中"/);

    // ID-less legacy reconciliation must also reject POSIX single-quoted commands on Windows.
    const { hostApi, rows } = followScheduler({ skillDir: winSkillDir, platform: 'win32' });
    const rt = createPrRuntime({ github: prGraphql(), hostApi });
    const preNative = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
    rows.set('win-single-legacy', {
      id: 'win-single-legacy', targetSessionId: 's1', status: 'active', recurring: true,
      prompt: 'Follow ' + url, preRunHook: { command: rejectedWin, timeoutMs: 180000 },
    });
    const reconciled = await rt.tool({ card_id: preNative.callId });
    assert.equal(reconciled.reply.result.follow_state, 'unverified', `expected win32 reconcile rejection for: ${rejectedWin}`);
    assert.equal(reconciled.reply.result.legacy_hook_repair, undefined);
    assert.doesNotMatch(rt.lastCard(preNative.callId).html, /data-ghost-live-label="跟进中"/);
  }

  // 3. Missing/unknown host platform fails closed: double quotes still work, POSIX single quotes are rejected.
  const posixDir = '/approved skills/agent-skills/skills/_root__cindy-github--pr';
  const unknownDouble = await runFreshAdoption({
    skillDir: posixDir,
    command: `node "${posixDir}/scripts/pr-node.cjs" pr-heartbeat-gate.mjs ${url}`,
  });
  assert.equal(unknownDouble.opened.reply.result.follow_state, 'active');
  const unknownSingle = await runFreshAdoption({
    skillDir: posixDir,
    command: `node ${posixSingle(`${posixDir}/scripts/pr-node.cjs`)} pr-heartbeat-gate.mjs ${url}`,
  });
  assert.equal(unknownSingle.opened.reply.result.follow_state, 'unverified');
});

test('refresh of a pre-native following card discovers its sole active legacy hook and reports a manual repair', async () => {
  const { hostApi, calls, rows } = followScheduler();
  const url = 'https://github.com/octo/repo/pull/42';
  const rt = createPrRuntime({ github: prGraphql(), hostApi });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
  const path = `pr-cards/${opened.callId}.json`;
  assert.equal(JSON.parse(rt.files.get(path)).following, true);
  assert.ok(!JSON.parse(rt.files.get(path)).scheduleId);
  const old = { id: 'old', targetSessionId: 's1', status: 'active', recurring: true,
    intervalMs: 600000, nextFireAt: 12345, preRunHook: oldFollowHook(url, 123456) };
  rows.set(old.id, old);
  const peer = await rt.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's2' } });
  assert.equal(peer.reply.result.disposition, 'existing_task');
  assert.equal(calls.includes('schedule_update'), false);
  const refreshed = await rt.tool({ card_id: opened.callId });
  assert.equal(refreshed.reply.result.follow_state, 'unverified');
  assert.equal(refreshed.reply.result.legacy_hook_repair.schedule_id, old.id);
  assert.equal(JSON.parse(rt.files.get(path)).scheduleId, old.id);
  assert.deepEqual(rows.get(old.id), old);
  assert.equal(calls.some(c => ['schedule_create', 'schedule_update'].includes(c)), false);
  rows.set(old.id, { ...old, preRunHook: { ...old.preRunHook, command: refreshed.reply.result.legacy_hook_repair.command } });
  assert.equal((await rt.tool({ card_id: opened.callId })).reply.result.follow_state, 'active');
  await rt.click(opened.callId, 'pr:stop');
  assert.equal(rows.size, 1, 'adopted schedule must be stopped in Automation');
});

test('discovery of an ID-less legacy card reports the final read after an active list result without acquiring a custom hook', async () => {
  for (const action of ['pause', 'delete', 'rebind', 'pause-and-custom']) {
    const { hostApi, calls, rows } = followScheduler({ beforeGet(rows, id) {
      if (action === 'pause') rows.get(id).status = 'paused';
      else if (action === 'delete') rows.delete(id);
      else if (action === 'rebind') rows.get(id).targetSessionId = 's2';
      else {
        const row = rows.get(id);
        row.status = 'paused';
        row.preRunHook = { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" https://github.com/octo/repo/pull/42', timeoutMs: 98765 };
      }
    } });
    const rt = createPrRuntime({ github: prGraphql(), hostApi });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
    rows.set('old', { id: 'old', targetSessionId: 's1', status: 'active', recurring: true,
      preRunHook: oldFollowHook('https://github.com/octo/repo/pull/42') });
    const refreshed = await rt.tool({ card_id: opened.callId, ...(action === 'pause-and-custom' ? { claim_follow: true } : {}) });
    const card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.following, false);
    assert.equal(card.legacyHookRepair, null);
    if (action === 'rebind' || action === 'pause-and-custom') {
      assert.equal(refreshed.reply.result.follow_state, action === 'rebind' ? 'failed' : 'unverified');
      assert.equal(card.scheduleId, null);
      if (action === 'rebind') assert.equal(rows.get('old').targetSessionId, 's2');
      else {
        assert.equal(rows.get('old').status, 'paused');
        assert.match(refreshed.reply.result.note, /使用自定义检查/);
        assert.equal(rows.get('old').preRunHook.timeoutMs, 98765);
        assert.equal(refreshed.reply.result.follow_claimed, false);
      }
    } else {
      assert.equal(refreshed.reply.result.follow_state, action === 'pause' ? 'paused' : 'stopped');
      assert.equal(refreshed.reply.result.legacy_hook_repair, undefined);
      assert.equal(card.scheduleId, action === 'pause' ? 'old' : null);
    }
    if (action !== 'pause') {
      assert.doesNotMatch(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/);
      const saved = JSON.stringify([...rows.values()]);
      await rt.click(opened.callId, 'pr:stop');
      assert.equal(rt.agentRuns.length, 0, 'no fallback Stop can reach an unverified schedule');
      assert.equal(JSON.stringify([...rows.values()]), saved);
    }
    assert.deepEqual(calls, ['schedule_list', 'schedule_get']);
  }
});

test('an ID-less old card reflects a pause before GitHub returns, not its saved following flag', async () => {
  const { hostApi, calls, rows } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
  const old = { id: 'old', targetSessionId: 's1', status: 'active', recurring: true,
    preRunHook: oldFollowHook('https://github.com/octo/repo/pull/42') };
  rows.set(old.id, old);
  rt.setGithub(request => {
    assert.deepEqual(calls, []);
    rows.get(old.id).status = 'paused';
    return prGraphql()(request);
  });
  const refreshed = await rt.tool({ card_id: opened.callId });
  assert.equal(refreshed.reply.result.follow_state, 'paused');
  const card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
  assert.equal(card.scheduleId, old.id);
  assert.equal(card.following, false);
  assert.equal(card.scheduleStatus, 'paused');
  assert.match(visibleText(rt.lastCard(opened.callId).html).join('\n'), /跟进已暂停/);
  assert.doesNotMatch(rt.lastCard(opened.callId).html, /data-ghost-live-label=/);
  assert.deepEqual(calls, ['schedule_list', 'schedule_get']);
  await rt.click(opened.callId, 'pr:stop');
  assert.equal(rows.size, 1, 'adopted paused schedule remains intact');
});

test('a previously verified card cannot delete a schedule changed to a custom same-name hook before Stop', async () => {
  const { hostApi, calls, rows } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
  const old = { id: 'old', targetSessionId: 's1', status: 'paused', recurring: true,
    preRunHook: oldFollowHook('https://github.com/octo/repo/pull/42') };
  rows.set(old.id, old);
  assert.equal((await rt.tool({ card_id: opened.callId })).reply.result.follow_state, 'paused');
  const custom = { ...old, preRunHook: { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" https://github.com/octo/repo/pull/42', timeoutMs: 98765 } };
  rows.set(old.id, custom);
  await rt.click(opened.callId, 'pr:stop');
  assert.deepEqual(rows.get(old.id), custom);
  assert.equal(calls.includes('schedule_delete'), false);
  assert.equal(rt.agentRuns.length, 0);
});

test('ID-less discovery and native reuse accept the exact launcher, not a project script', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  for (const native of [false, true]) {
    for (const custom of [false, true]) {
      const { hostApi, calls, rows } = followScheduler();
      const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: native } } });
      const row = { id: 'old', targetSessionId: 's1', status: 'active', recurring: true, preRunHook: {
        command: custom ? 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url :
          oldFollowHook(url).command.replace('pr-heartbeat-gate.mjs"', 'pr-node.cjs" pr-heartbeat-gate.mjs'), timeoutMs: 98765 } };
      const opened = native ? null : await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
      rows.set(row.id, row);
      const result = native ? await rt.tool({ repo: 'octo/repo', pr: 42, published: true }) : await rt.tool({ card_id: opened.callId });
      const cardId = result.reply.result.card_id;
      assert.equal(result.reply.result.follow_state, custom ? 'unverified' : 'active');
      assert.equal(JSON.parse(rt.files.get(`pr-cards/${cardId}.json`)).scheduleId || null, custom ? null : row.id);
      assert.deepEqual(rows.get(row.id), row);
      assert.equal(calls.some(c => ['schedule_update', 'schedule_create', 'schedule_delete'].includes(c)), false);
    }
  }
});

test('first GitHub read failure on an ID-less card retains the claim without opening Stop or a new claim', async () => {
  const { hostApi, calls, rows } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
  rows.set('old', { id: 'old', targetSessionId: 's1', status: 'active', recurring: true, preRunHook: oldFollowHook('https://github.com/octo/repo/pull/42') });
  rt.setGithub(() => jsonResponse({ message: 'GitHub unavailable' }, 503));
  const failed = await rt.tool({ card_id: opened.callId, claim_follow: true });
  assert.equal(failed.reply.result.follow_state, 'unverified');
  assert.equal(failed.reply.result.follow_claimed, false);
  await rt.click(opened.callId, 'pr:stop');
  await rt.click(opened.callId, 'pr:follow');
  assert.equal(rt.agentRuns.length, 0);
  assert.deepEqual(calls, []);
  rt.setGithub(prGraphql());
  assert.equal((await rt.tool({ card_id: opened.callId })).reply.result.legacy_hook_repair.schedule_id, 'old');
});

test('adopted legacy Stop never invokes a delete even if a prior read was valid', async () => {
  for (const change of ['hook','owner']) {
    const { hostApi, calls, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
    const row = { id: 'old', targetSessionId: 's1', status: 'active', recurring: true, preRunHook: oldFollowHook('https://github.com/octo/repo/pull/42') };
    rows.set(row.id,row);
    await rt.tool({ card_id: opened.callId });
    const changed = change === 'hook' ? { ...row, preRunHook: {command:'node "/project/scripts/pr-heartbeat-gate.mjs" https://github.com/octo/repo/pull/42',timeoutMs: 12} } : {...row,targetSessionId:'s2'};
    rows.set(row.id,changed);
    await rt.click(opened.callId, 'pr:stop');
    assert.deepEqual(rows.get(row.id), changed);
    assert.equal(calls.includes('schedule_delete'), false);
    assert.equal(rt.agentRuns.length, 0);
  }
});

test('direct Stop on an upgraded unrefreshed old card verifies instead of handing deletion to the agent', async () => {
  for (const fault of [false, true]) {
    const { hostApi, calls, rows } = followScheduler({ failDir: fault });
    const rt = createPrRuntime({ github: prGraphql(), hostApi });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
    const row = { id: 'old', targetSessionId: 's1', status: 'active', recurring: true, preRunHook: oldFollowHook('https://github.com/octo/repo/pull/42') };
    rows.set(row.id, row);
    await rt.click(opened.callId, 'pr:stop');
    const card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.scheduleId, fault ? null : row.id);
    assert.equal(calls.includes('schedule_delete'), false);
    assert.equal(calls.includes('schedule_pause'), false);
    assert.equal(rt.agentRuns.length, 0);
    assert.deepEqual(rows.get(row.id), row);
    if (fault) assert.doesNotMatch(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/);
    else assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"/);
  }
});

test('an ID-less old card retries ordinary refresh after a temporarily unavailable Skill directory', async () => {
  const fault = { failDir: true };
  const { hostApi, calls, rows } = followScheduler(fault);
  const rt = createPrRuntime({ github: prGraphql(), hostApi });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
  const old = { id: 'old', targetSessionId: 's1', status: 'active', recurring: true,
    preRunHook: oldFollowHook('https://github.com/octo/repo/pull/42') };
  rows.set(old.id, old);
  const failed = await rt.tool({ card_id: opened.callId });
  assert.equal(failed.reply.result.follow_state, 'unverified');
  assert.doesNotMatch(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:(stop|follow)"/);
  assert.equal((await rt.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } })).reply.result.disposition, 'existing_task');
  assert.equal((await rt.tool({ card_id: opened.callId, claim_follow: true })).reply.result.follow_claimed, false);
  await rt.click(opened.callId, 'pr:stop');
  await rt.click(opened.callId, 'pr:follow');
  assert.equal(rt.agentRuns.length, 0);
  assert.equal(calls.some(c => ['schedule_create', 'schedule_delete', 'schedule_update'].includes(c)), false);
  fault.failDir = false;
  const recovered = await rt.tool({ card_id: opened.callId });
  assert.equal(recovered.reply.result.legacy_hook_repair.schedule_id, old.id);
  assert.equal(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).scheduleId, old.id);
  assert.deepEqual(rows.get(old.id), old);
});

test('temporary old-card list/get failures preserve the same reservation; stopped or terminal cards never resume it', async () => {
  for (const faultKey of ['failList', 'failGet']) {
    for (const end of ['recover', 'stop', 'closed']) {
      const fault = { [faultKey]: true };
      const { hostApi, calls, rows } = followScheduler(fault);
      const rt = createPrRuntime({ github: prGraphql({ draft: true }), hostApi });
      const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
      rows.set('old', { id: 'old', targetSessionId: 's1', status: 'active', recurring: true, preRunHook: oldFollowHook('https://github.com/octo/repo/pull/42') });
      assert.equal((await rt.tool({ card_id: opened.callId })).reply.result.follow_state, 'unverified');
      assert.equal((await rt.tool({ card_id: opened.callId, following: true, claim_follow: true })).reply.result.follow_claimed, false);
      if (end === 'stop') { fault[faultKey] = false; rows.delete('old'); await rt.tool({ card_id: opened.callId, following: false }); }
      if (end === 'closed') {
        rt.setGithub(prGraphql({ state: 'CLOSED' }));
        assert.equal((await rt.tool({ card_id: opened.callId })).reply.result.follow_state, 'unverified');
        fault[faultKey] = false;
        // Once recovered on a closed PR, terminal settlement deletes the verified plugin schedule automatically.
        assert.equal((await rt.tool({ card_id: opened.callId })).reply.result.follow_state, 'stopped');
        assert.equal(rows.size, 0);
        rt.setGithub(prGraphql());
      }
      fault[faultKey] = false;
      const count = calls.length;
      const result = await rt.tool({ card_id: opened.callId });
      if (end === 'recover') assert.equal(result.reply.result.legacy_hook_repair.schedule_id, 'old');
      else {
        assert.equal(result.reply.result.follow_state, 'stopped');
        if (end === 'stop') assert.equal(calls.length, count);
        else assert.equal(calls.slice(count).every(c => c === 'schedule_list'), true);
      }
      if (end === 'closed') assert.equal(calls.includes('schedule_delete'), true);
      else assert.equal(calls.some(c => ['schedule_create', 'schedule_delete', 'schedule_update'].includes(c)), false);
    }
  }
});

test('existing authorized draft follow-ups are verified read-only, without starting ordinary draft cards', async () => {
  for (const bound of [false, true]) {
    const { hostApi, calls, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: bound } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, ...(bound ? { published: true } : { following: true }) });
    const id = bound ? 'sch-1' : 'old';
    rows.set(id, { id, targetSessionId: 's1', status: 'active', recurring: true,
      preRunHook: oldFollowHook('https://github.com/octo/repo/pull/42') });
    rt.setGithub(prGraphql({ draft: true }));
    const refreshed = await rt.tool({ card_id: opened.callId });
    assert.equal(refreshed.reply.result.stage, 'draft');
    assert.equal(refreshed.reply.result.legacy_hook_repair.schedule_id, id);
    rows.get(id).status = 'paused';
    assert.equal((await rt.tool({ card_id: opened.callId })).reply.result.follow_state, 'paused');
    assert.equal(calls.filter(c => c === 'schedule_create').length, bound ? 1 : 0);
  }
  const { hostApi, calls } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql({ draft: true }), hostApi, kv: { prCard: { autoFollow: true } } });
  await rt.tool({ repo: 'octo/repo', pr: 42 });
  assert.deepEqual(calls, []);
});

test('pre-native discovery never creates a schedule or changes an ambiguous, paused, foreign or custom hook', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  const old = { id: 'old', targetSessionId: 's1', status: 'active', recurring: true,
    preRunHook: oldFollowHook(url) };
  for (const [label, candidates, refresh] of [
    ['absent', [], {}],
    ['ambiguous', [old, { ...old, id: 'other' }], {}],
    ['paused', [{ ...old, status: 'paused' }], {}],
    ['foreign', [{ ...old, targetSessionId: 's2' }], {}],
    ['custom', [{ ...old, preRunHook: { ...old.preRunHook, command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url } }], {}],
    ['stopping', [old], { following: false }],
  ]) {
    const { hostApi, calls, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
    for (const row of candidates) rows.set(row.id, row);
    const result = await rt.tool({ card_id: opened.callId, ...refresh });
    assert.equal(result.reply.ok, true, label);
    if (label !== 'stopping') assert.equal(result.reply.result.legacy_hook_repair, undefined, label);
    const card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.following, label === 'stopping', label);
    assert.equal(card.scheduleId || null, ['paused','stopping'].includes(label) ? old.id : null, label);
    if (label !== 'stopping') assert.equal(result.reply.result.follow_state, label === 'paused' ? 'paused' : label === 'absent' ? 'stopped' : label === 'custom' ? 'unverified' : 'failed', label);
    assert.deepEqual([...rows.values()], candidates, label);
    assert.equal(calls.some(c => ['schedule_create', 'schedule_update', 'schedule_delete'].includes(c)), false, label);
  }
});

test('a card stuck in schedule verification error recovers on ordinary refresh after hook repair or deletion and never mixes following with stale error', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  const launcherHook = {
    command: oldFollowHook(url).command.replace('pr-heartbeat-gate.mjs"', 'pr-node.cjs" pr-heartbeat-gate.mjs'),
    timeoutMs: 180000,
  };
  for (const outcome of ['repaired-launcher', 'repaired-legacy', 'deleted']) {
    const { hostApi, calls, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
    const customRow = { id: 'old', targetSessionId: 's1', status: 'active', recurring: true,
      preRunHook: { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url, timeoutMs: 180000 } };
    rows.set(customRow.id, customRow);

    // Initial refresh fails hook verification and persists scheduleError.
    const failed = await rt.tool({ card_id: opened.callId });
    assert.equal(failed.reply.result.follow_state, 'unverified', outcome);
    assert.match(failed.reply.result.note, /这条跟进使用自定义检查，卡片不管理/, outcome);

    // While the custom hook still exists, following: true must not render 跟进中 alongside the custom-check notice,
    // and claim_follow must not grant a duplicate claim.
    const forged = await rt.tool({ card_id: opened.callId, following: true, claim_follow: true });
    assert.equal(forged.reply.result.follow_state, 'unverified', outcome);
    assert.equal(forged.reply.result.follow_claimed, false, outcome);
    assert.doesNotMatch(rt.lastCard(opened.callId).html, /data-ghost-live-label=/, outcome);
    assert.match(rt.lastCard(opened.callId).html, /这条跟进使用自定义检查，卡片不管理/, outcome);

    // User fixes the hook or removes the schedule in Automation settings.
    if (outcome === 'repaired-launcher') rows.set(customRow.id, { ...customRow, preRunHook: launcherHook });
    else if (outcome === 'repaired-legacy') rows.set(customRow.id, { ...customRow, preRunHook: oldFollowHook(url) });
    else rows.delete(customRow.id);

    const recovered = await rt.tool({ card_id: opened.callId });
    const card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.scheduleError, null, outcome);
    assert.doesNotMatch(rt.lastCard(opened.callId).html, /这条跟进使用自定义检查，卡片不管理/, outcome);
    if (outcome === 'repaired-launcher') {
      assert.equal(recovered.reply.result.follow_state, 'active');
      assert.equal(card.scheduleId, customRow.id);
      assert.equal(card.following, true);
      assert.equal(card.note, null);
      assert.match(rt.lastCard(opened.callId).html, /data-ghost-live-label=/);
    } else if (outcome === 'repaired-legacy') {
      assert.equal(recovered.reply.result.follow_state, 'unverified');
      assert.equal(card.scheduleId, customRow.id);
      assert.equal(recovered.reply.result.legacy_hook_repair.schedule_id, customRow.id);
    } else {
      assert.equal(recovered.reply.result.follow_state, 'stopped');
      assert.equal(card.scheduleId, null);
      assert.equal(card.following, false);
      assert.equal(card.note, null);
      assert.equal((await rt.tool({ card_id: opened.callId, claim_follow: true })).reply.result.follow_claimed, true);
    }
    assert.equal(calls.some(c => ['schedule_create', 'schedule_update', 'schedule_delete'].includes(c)), false, outcome);
  }
});

test('a bound card whose Stop failed on a custom hook reports unverified consistently until repaired or deleted', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  for (const outcome of ['repaired', 'repaired-legacy', 'deleted']) {
    const { hostApi, calls, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    const validHook = { ...rows.get('sch-1').preRunHook };
    const customHook = { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url, timeoutMs: 180000 };
    rows.get('sch-1').preRunHook = customHook;

    await rt.click(opened.callId, 'pr:stop');
    assert.equal(calls.includes('schedule_delete'), false, outcome);
    assert.deepEqual(rows.get('sch-1').preRunHook, customHook, outcome);
    let card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.following, false, outcome);
    assert.equal(card.scheduleStatus, 'unverified', outcome);
    assert.equal(card.scheduleErrorSource, 'custom-hook', outcome);
    assert.match(card.scheduleError, /这条跟进使用自定义检查，卡片不管理/, outcome);
    assert.match(rt.lastCard(opened.callId).html, /这条跟进使用自定义检查，卡片不管理/, outcome);
    assert.doesNotMatch(rt.lastCard(opened.callId).html, /data-ghost-live-label=/, outcome);
    assert.doesNotMatch(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/, outcome);

    // Ordinary refresh and following: true while still custom keep the unverified state and error,
    // never render 跟进中, and still refuse to delete the custom hook.
    for (const refreshArgs of [{}, { following: true }]) {
      const stillCustom = await rt.tool({ card_id: opened.callId, ...refreshArgs });
      card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      assert.equal(stillCustom.reply.result.follow_state, 'unverified', outcome);
      assert.match(stillCustom.reply.result.note, /这条跟进使用自定义检查，卡片不管理/, outcome);
      assert.equal(card.following, false, outcome);
      assert.equal(card.scheduleStatus, 'unverified', outcome);
      assert.match(card.scheduleError, /这条跟进使用自定义检查，卡片不管理/, outcome);
      assert.match(rt.lastCard(opened.callId).html, /这条跟进使用自定义检查，卡片不管理/, outcome);
      assert.doesNotMatch(rt.lastCard(opened.callId).html, /data-ghost-live-label=/, outcome);
      assert.doesNotMatch(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/, outcome);
    }
    await rt.click(opened.callId, 'pr:stop');
    assert.equal(calls.includes('schedule_delete'), false, outcome);
    assert.deepEqual(rows.get('sch-1').preRunHook, customHook, outcome);

    if (outcome === 'repaired') rows.get('sch-1').preRunHook = validHook;
    else if (outcome === 'repaired-legacy') rows.get('sch-1').preRunHook = oldFollowHook(url);
    else rows.delete('sch-1');

    const refreshed = await rt.tool({ card_id: opened.callId });
    card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.scheduleError, null, outcome);
    assert.equal(card.scheduleErrorSource, null, outcome);
    if (outcome === 'repaired') {
      assert.equal(card.note, null);
      assert.equal(card.following, true);
      assert.equal(refreshed.reply.result.follow_state, 'active');
      assert.match(rt.lastCard(opened.callId).html, /data-ghost-live-label=/);
      assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/);
    } else if (outcome === 'repaired-legacy') {
      assert.equal(refreshed.reply.result.follow_state, 'unverified');
      assert.equal(refreshed.reply.result.legacy_hook_repair.schedule_id, 'sch-1');
    } else {
      assert.equal(card.note, null);
      assert.equal(card.scheduleId, null);
      assert.equal(refreshed.reply.result.follow_state, 'stopped');
    }
  }
});

test('a bound card whose pause or terminal delete is rejected keeps the error across refresh until settled or retried', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  // Open PR: rejected schedule_pause keeps errorSource='stop' across refresh until retried, paused externally, or mutated to custom.
  for (const outcome of ['retry-pause', 'paused-externally', 'deleted-externally', 'mutated-to-custom']) {
    const fault = { failPause: true };
    const { hostApi, calls, rows } = followScheduler(fault);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.follow_state, 'active');

    await rt.click(opened.callId, 'pr:stop');
    assert.equal(rows.has('sch-1'), true, outcome);
    assert.equal(rows.get('sch-1').status, 'active', outcome);
    let card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.scheduleId, 'sch-1', outcome);
    assert.equal(card.following, false, outcome);
    assert.equal(card.scheduleStatus, 'unverified', outcome);
    assert.equal(card.scheduleErrorSource, 'stop', outcome);
    assert.match(card.scheduleError, /pause unavailable/, outcome);
    assert.match(rt.lastCard(opened.callId).html, /pause unavailable/, outcome);
    assert.match(rt.lastCard(opened.callId).html, /跟进待核实/, outcome);
    assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"/, outcome);
    assert.doesNotMatch(rt.lastCard(opened.callId).html, /data-ghost-live-label=/, outcome);

    // Ordinary refresh (and following: true) while the schedule is still active must preserve the stop error.
    for (const refreshArgs of [{}, { following: true }]) {
      const refreshed = await rt.tool({ card_id: opened.callId, ...refreshArgs });
      card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      assert.equal(refreshed.reply.result.follow_state, 'unverified', outcome);
      assert.match(refreshed.reply.result.note, /pause unavailable/, outcome);
      assert.equal(card.scheduleErrorSource, 'stop', outcome);
      assert.equal(card.following, false, outcome);
      assert.equal(card.scheduleStatus, 'unverified', outcome);
      assert.match(rt.lastCard(opened.callId).html, /跟进待核实/, outcome);
      assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"/, outcome);
      assert.doesNotMatch(rt.lastCard(opened.callId).html, /data-ghost-live-label=/, outcome);
    }

    if (outcome === 'retry-pause') {
      fault.failPause = false;
      await rt.click(opened.callId, 'pr:stop');
      assert.equal(rows.get('sch-1').status, 'paused');
      card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      assert.equal(card.scheduleId, 'sch-1');
      assert.equal(card.scheduleStatus, 'paused');
      assert.equal(card.scheduleError, null);
      assert.equal(card.scheduleErrorSource, null);
      assert.equal(card.note, null);
      const afterPause = await rt.tool({ card_id: opened.callId });
      assert.equal(afterPause.reply.result.follow_state, 'paused');
      assert.equal(afterPause.reply.result.note, undefined);
    } else if (outcome === 'paused-externally') {
      rows.get('sch-1').status = 'paused';
      const afterPaused = await rt.tool({ card_id: opened.callId });
      card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      assert.equal(afterPaused.reply.result.follow_state, 'paused');
      assert.equal(afterPaused.reply.result.note, undefined);
      assert.equal(card.scheduleError, null);
      assert.equal(card.scheduleErrorSource, null);
    } else if (outcome === 'deleted-externally') {
      rows.delete('sch-1');
      const afterDelete = await rt.tool({ card_id: opened.callId });
      card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      assert.equal(afterDelete.reply.result.follow_state, 'stopped');
      assert.equal(afterDelete.reply.result.note, undefined);
      assert.equal(card.scheduleId, null);
      assert.equal(card.scheduleError, null);
      assert.equal(card.scheduleErrorSource, null);
    } else {
      const customHook = { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url, timeoutMs: 180000 };
      rows.get('sch-1').preRunHook = customHook;
      const mutated = await rt.tool({ card_id: opened.callId });
      card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      assert.equal(mutated.reply.result.follow_state, 'unverified');
      assert.equal(card.scheduleErrorSource, 'custom-hook');
      assert.match(card.scheduleError, /这条跟进使用自定义检查，卡片不管理/);
      assert.doesNotMatch(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/);
      fault.failPause = false;
      const pausesBefore = calls.filter(c => c === 'schedule_pause').length;
      await rt.click(opened.callId, 'pr:stop');
      assert.equal(calls.filter(c => c === 'schedule_pause').length, pausesBefore);
      assert.deepEqual(rows.get('sch-1').preRunHook, customHook);
    }
  }

  // Terminal PR: rejected schedule_delete keeps errorSource='stop' with retryable terminal Stop button until deleted.
  {
    const fault = { failDelete: true };
    const { hostApi, calls, rows } = followScheduler(fault);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rt.setGithub(prGraphql({ merged: true }));
    const failedMerge = await rt.tool({ card_id: opened.callId });
    assert.equal(failedMerge.reply.result.stage, 'merged');
    assert.equal(failedMerge.reply.result.follow_state, 'unverified');
    assert.match(failedMerge.reply.result.note, /cannot delete schedule/);
    assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop" aria-label="停止"/);
    assert.equal(rows.has('sch-1'), true);

    fault.failDelete = false;
    await rt.click(opened.callId, 'pr:stop');
    assert.equal(rows.size, 0);
    assert.equal(calls.filter(c => c === 'schedule_delete').length, 2);
    const afterStop = await rt.tool({ card_id: opened.callId });
    assert.equal(afterStop.reply.result.follow_state, 'stopped');
    assert.equal(afterStop.reply.result.note, undefined);
  }
});

test('a bound card whose Stop fails transiently on read keeps Stop retryable and re-verifies ownership and hook on retry', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  for (const scenario of [
    'fail-get-retry-stop',
    'fail-get-and-list-retry-stop',
    'fail-dir-retry-stop',
    'mutated-hook-before-retry',
    'mutated-ownership-before-retry',
  ]) {
    const fault = {};
    const { hostApi, calls, rows } = followScheduler(fault);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.follow_state, 'active', scenario);

    if (scenario === 'fail-dir-retry-stop') {
      fault.failDir = true;
    } else {
      fault.failGet = true;
      if (scenario === 'fail-get-and-list-retry-stop') fault.failList = true;
    }

    await rt.click(opened.callId, 'pr:stop');
    assert.equal(rows.has('sch-1'), true, scenario);
    assert.equal(calls.includes('schedule_pause'), false, scenario);
    assert.equal(calls.includes('schedule_delete'), false, scenario);
    let card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.scheduleId, 'sch-1', scenario);
    assert.equal(card.following, false, scenario);
    assert.equal(card.scheduleStatus, 'unverified', scenario);
    assert.equal(card.pending, null, scenario);
    assert.equal(card.scheduleAction, null, scenario);
    assert.equal(card.scheduleErrorSource, 'read', scenario);
    assert.match(rt.lastCard(opened.callId).html, /跟进待核实/, scenario);
    assert.doesNotMatch(rt.lastCard(opened.callId).html, /正在暂停/, scenario);
    assert.doesNotMatch(rt.lastCard(opened.callId).html, /data-ghost-live-label=/, scenario);
    assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"/, scenario);

    // Recover reads without calling pr_card refresh, then retry Stop directly on the original card.
    fault.failGet = false;
    fault.failList = false;
    fault.failDir = false;

    if (scenario === 'mutated-hook-before-retry') {
      const customHook = { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url, timeoutMs: 180000 };
      rows.get('sch-1').preRunHook = customHook;
      await rt.click(opened.callId, 'pr:stop');
      assert.equal(calls.includes('schedule_pause'), false, scenario);
      assert.equal(calls.includes('schedule_delete'), false, scenario);
      assert.deepEqual(rows.get('sch-1').preRunHook, customHook, scenario);
      card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      assert.equal(card.scheduleErrorSource, 'custom-hook', scenario);
      assert.match(card.scheduleError, /这条跟进使用自定义检查/, scenario);
      assert.doesNotMatch(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/, scenario);
      await rt.click(opened.callId, 'pr:stop');
      assert.equal(calls.includes('schedule_pause'), false, scenario);
    } else if (scenario === 'mutated-ownership-before-retry') {
      rows.get('sch-1').targetSessionId = 'other-session';
      await rt.click(opened.callId, 'pr:stop');
      assert.equal(calls.includes('schedule_pause'), false, scenario);
      assert.equal(calls.includes('schedule_delete'), false, scenario);
      assert.equal(rows.get('sch-1').targetSessionId, 'other-session', scenario);
      card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      assert.equal(card.scheduleErrorSource, 'verify', scenario);
      assert.match(card.scheduleError, /sch-1）属于别的任务/, scenario);
      assert.doesNotMatch(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/, scenario);
      await rt.click(opened.callId, 'pr:stop');
      assert.equal(calls.includes('schedule_pause'), false, scenario);
    } else {
      await rt.click(opened.callId, 'pr:stop');
      assert.equal(rows.size, 1, scenario);
      assert.equal(rows.get('sch-1').status, 'paused', scenario);
      assert.equal(calls.filter((c) => c === 'schedule_pause').length, 1, scenario);
      assert.equal(calls.includes('schedule_delete'), false, scenario);
      card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      assert.equal(card.scheduleId, 'sch-1', scenario);
      assert.equal(card.following, false, scenario);
      assert.equal(card.scheduleStatus, 'paused', scenario);
      assert.equal(card.scheduleError, null, scenario);
      assert.equal(card.scheduleErrorSource, null, scenario);
      assert.equal(card.note, null, scenario);
      const afterPause = await rt.tool({ card_id: opened.callId });
      assert.equal(afterPause.reply.result.follow_state, 'paused', scenario);
      assert.equal(afterPause.reply.result.note, undefined, scenario);
    }
  }
});

test('bound Stop reads skill dir before the final schedule_get so edits during dir lookup block deletion', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  for (const edit of ['hook', 'ownership']) {
    const fault = {};
    const { hostApi, calls, rows } = followScheduler(fault);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.follow_state, 'active', edit);

    const customHook = { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url, timeoutMs: 180000 };
    fault.beforeDir = (liveRows) => {
      const row = liveRows.get('sch-1');
      if (!row) return;
      if (edit === 'hook') row.preRunHook = customHook;
      else row.targetSessionId = 'edited-session';
    };

    await rt.click(opened.callId, 'pr:stop');
    assert.equal(calls.filter((c) => c === 'schedule_delete').length, 0, edit);
    assert.equal(rows.has('sch-1'), true, edit);
    if (edit === 'hook') assert.deepEqual(rows.get('sch-1').preRunHook, customHook, edit);
    else assert.equal(rows.get('sch-1').targetSessionId, 'edited-session', edit);

    const card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.scheduleId, 'sch-1', edit);
    assert.equal(card.following, false, edit);
    assert.equal(card.scheduleStatus, 'unverified', edit);
    assert.equal(card.pending, null, edit);
    assert.equal(card.scheduleAction, null, edit);
    assert.equal(card.scheduleErrorSource, edit === 'hook' ? 'custom-hook' : 'verify', edit);
    assert.doesNotMatch(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/, edit);
  }
});

test('a failed creation error survives passive and transient-read refreshes without claiming followedEver and clears on explicit stop', async () => {
  const fault = { reject: true };
  const { hostApi } = followScheduler(fault);
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
  assert.equal(opened.reply.result.follow_state, 'failed');
  assert.equal(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).scheduleErrorSource, 'create');

  const refreshed = await rt.tool({ card_id: opened.callId });
  const cardAfterRefresh = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
  assert.equal(refreshed.reply.result.follow_state, 'failed');
  assert.equal(cardAfterRefresh.followedEver, false);
  assert.equal(cardAfterRefresh.scheduleErrorSource, 'create');
  assert.match(cardAfterRefresh.scheduleError, /scheduler unavailable/);
  assert.equal(cardAfterRefresh.scheduleStatus, null);

  // A transient schedule_list failure followed by recovery must not overwrite or drop the creation error.
  fault.failList = true;
  const readFailed = await rt.tool({ card_id: opened.callId, claim_follow: true });
  assert.equal(readFailed.reply.result.follow_state, 'failed');
  assert.equal(readFailed.reply.result.follow_claimed, false);
  assert.equal(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).scheduleErrorSource, 'create');
  assert.match(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).scheduleError, /scheduler unavailable/);

  fault.failList = false;
  const afterRecovery = await rt.tool({ card_id: opened.callId });
  assert.equal(afterRecovery.reply.result.follow_state, 'failed');
  assert.equal(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).scheduleErrorSource, 'create');
  assert.match(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).scheduleError, /scheduler unavailable/);

  const stopped = await rt.tool({ card_id: opened.callId, following: false });
  const cardAfterStop = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
  assert.equal(stopped.reply.result.follow_state, 'stopped');
  assert.equal(cardAfterStop.scheduleError, null);
  assert.equal(cardAfterStop.scheduleErrorSource, null);
  assert.equal(cardAfterStop.note, null);
  assert.equal(stopped.reply.result.note, undefined);
});

test('a failed restart after an earlier successful follow survives passive refresh until retried or explicitly stopped', async () => {
  for (const resolution of ['retry', 'stop']) {
    const fault = {};
    const { hostApi, rows } = followScheduler(fault);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.follow_state, 'active');

    rows.delete('sch-1');
    await rt.tool({ card_id: opened.callId });
    assert.equal(rows.size, 0);
    assert.equal(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).followedEver, true);

    fault.reject = true;
    await rt.click(opened.callId, 'pr:follow');
    let card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.followedEver, true, resolution);
    assert.equal(card.scheduleErrorSource, 'create', resolution);
    assert.match(card.scheduleError, /scheduler unavailable/, resolution);

    const refreshed = await rt.tool({ card_id: opened.callId });
    card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(refreshed.reply.result.follow_state, 'failed', resolution);
    assert.match(refreshed.reply.result.note, /scheduler unavailable/, resolution);
    assert.equal(card.scheduleErrorSource, 'create', resolution);

    fault.failList = true;
    const readFailed = await rt.tool({ card_id: opened.callId, claim_follow: true });
    assert.equal(readFailed.reply.result.follow_state, 'failed', resolution);
    assert.equal(readFailed.reply.result.follow_claimed, false, resolution);
    assert.equal(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).scheduleErrorSource, 'create', resolution);

    fault.failList = false;
    const afterReadRecovery = await rt.tool({ card_id: opened.callId });
    assert.equal(afterReadRecovery.reply.result.follow_state, 'failed', resolution);
    assert.match(afterReadRecovery.reply.result.note, /scheduler unavailable/, resolution);

    if (resolution === 'retry') {
      fault.reject = false;
      await rt.click(opened.callId, 'pr:follow');
      assert.equal(rows.size, 1);
      const active = await rt.tool({ card_id: opened.callId });
      card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      assert.equal(active.reply.result.follow_state, 'active');
      assert.equal(card.scheduleError, null);
      assert.equal(card.scheduleErrorSource, null);
    } else {
      const stopped = await rt.tool({ card_id: opened.callId, following: false });
      card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      assert.equal(stopped.reply.result.follow_state, 'stopped');
      assert.equal(stopped.reply.result.note, undefined);
      assert.equal(card.scheduleError, null);
      assert.equal(card.scheduleErrorSource, null);
    }
  }
});

test('legacy persisted errors recover after upgrade and locale switch while explicit stop and restart-create errors persist', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  // 1) Pre-upgrade bound card with Chinese prScheduleHookUnknown (no scheduleErrorSource), restarted in English.
  {
    const { hostApi, rows } = followScheduler();
    const zh = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } }, locale: 'zh-CN' });
    const opened = await zh.tool({ repo: 'octo/repo', pr: 42, published: true });
    const validHook = { ...rows.get('sch-1').preRunHook };
    rows.get('sch-1').preRunHook = { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url, timeoutMs: 180000 };
    await zh.click(opened.callId, 'pr:stop');
    const key = `pr-cards/${opened.callId}.json`;
    const legacy = JSON.parse(zh.files.get(key));
    legacy.scheduleError = zhCopy.prScheduleFailed.replace('{detail}', '无法确认这条调度仍使用插件生成的前置检查，请在自动化设置中查看或停止它。');
    delete legacy.scheduleCustomId;
    delete legacy.scheduleErrorSource;
    zh.files.set(key, JSON.stringify(legacy));

    // While still custom in English, refresh re-verifies in English and keeps unverified + Stop blocked.
    const en = createPrRuntime({ github: prGraphql(), hostApi, files: zh.files, kv: { prCard: { autoFollow: true } }, locale: 'en' });
    const stillCustom = await en.tool({ card_id: opened.callId });
    assert.equal(stillCustom.reply.result.follow_state, 'unverified');
    assert.match(stillCustom.reply.result.note, /This follow-up uses a custom check/);
    assert.doesNotMatch(en.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/);

    // Once repaired, refresh in English clears the error and returns active.
    rows.get('sch-1').preRunHook = validHook;
    const recovered = await en.tool({ card_id: opened.callId });
    const card = JSON.parse(en.files.get(key));
    assert.equal(recovered.reply.result.follow_state, 'active');
    assert.equal(card.scheduleError, null);
    assert.equal(card.scheduleErrorSource, null);
    assert.equal(card.note, null);
  }
  // 2) Bound card with explicit scheduleErrorSource='stop' created in zh-CN still preserves the error after switching to en.
  {
    const fault = { failPause: true };
    const { hostApi } = followScheduler(fault);
    const zh = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } }, locale: 'zh-CN' });
    const opened = await zh.tool({ repo: 'octo/repo', pr: 42, published: true });
    await zh.click(opened.callId, 'pr:stop');
    const key = `pr-cards/${opened.callId}.json`;
    assert.equal(JSON.parse(zh.files.get(key)).scheduleErrorSource, 'stop');

    const en = createPrRuntime({ github: prGraphql(), hostApi, files: zh.files, kv: { prCard: { autoFollow: true } }, locale: 'en' });
    const refreshed = await en.tool({ card_id: opened.callId });
    const card = JSON.parse(en.files.get(key));
    assert.equal(refreshed.reply.result.follow_state, 'unverified');
    assert.equal(card.scheduleErrorSource, 'stop');
    assert.match(card.scheduleError, /pause unavailable/);
    assert.match(en.lastCard(opened.callId).html, /Follow-up unverified/);
    assert.match(en.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/);
  }
  // 3) Pre-upgrade ID-less card with transient schedule_list read error (no scheduleErrorSource) recovers status/claim
  // while keeping non-blocking last-operation feedback until claimed or explicitly stopped.
  {
    const fault = {};
    const { hostApi } = followScheduler(fault);
    let listCalls = 0;
    const origCall = hostApi.host.call;
    hostApi.host.call = async (server, tool, args) => {
      if (tool === 'schedule_list' && ++listCalls === 1) throw new Error('cannot list schedules');
      return origCall(server, tool, args);
    };
    const zh = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } }, locale: 'zh-CN' });
    const opened = await zh.tool({ repo: 'octo/repo', pr: 42, published: true });
    const key = `pr-cards/${opened.callId}.json`;
    // Simulate exact pre-upgrade 66e2bfc7 record (no scheduleErrorSource).
    const legacy = JSON.parse(zh.files.get(key));
    assert.equal(legacy.scheduleErrorSource, 'read');
    delete legacy.scheduleErrorSource;
    zh.files.set(key, JSON.stringify(legacy));

    const en = createPrRuntime({ github: prGraphql(), hostApi, files: zh.files, kv: { prCard: { autoFollow: true } }, locale: 'en' });
    const recovered = await en.tool({ card_id: opened.callId });
    let card = JSON.parse(en.files.get(key));
    assert.equal(recovered.reply.result.follow_state, 'stopped');
    assert.match(recovered.reply.result.note, /cannot list schedules/);
    assert.equal(card.scheduleError, null);
    assert.match(card.legacyScheduleNotice, /cannot list schedules/);

    const claimed = await en.tool({ card_id: opened.callId, claim_follow: true });
    card = JSON.parse(en.files.get(key));
    assert.equal(claimed.reply.result.follow_claimed, true);
    assert.equal(claimed.reply.result.note, undefined);
    assert.equal(card.legacyScheduleNotice, null);
  }
  // 4) Pre-upgrade ID-less card with creation failure (first follow or restart, no scheduleErrorSource) recovers
  // status and claim_follow while preserving the creation failure note across refreshes until stopped or retried.
  for (const afterEarlierFollow of [false, true]) {
    const fault = {};
    const { hostApi, rows } = followScheduler(fault);
    const zh = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } }, locale: 'zh-CN' });
    let opened;
    if (afterEarlierFollow) {
      opened = await zh.tool({ repo: 'octo/repo', pr: 42, published: true });
      rows.delete('sch-1');
      await zh.tool({ card_id: opened.callId });
      assert.equal(rows.size, 0);
      fault.reject = true;
      await zh.click(opened.callId, 'pr:follow');
    } else {
      fault.reject = true;
      opened = await zh.tool({ repo: 'octo/repo', pr: 42, published: true });
    }
    const key = `pr-cards/${opened.callId}.json`;
    const legacy = JSON.parse(zh.files.get(key));
    delete legacy.scheduleErrorSource;
    zh.files.set(key, JSON.stringify(legacy));

    const en = createPrRuntime({ github: prGraphql(), hostApi, files: zh.files, kv: { prCard: { autoFollow: true } }, locale: 'en' });
    // Even if the first post-upgrade schedule_list transiently fails and later recovers to empty,
    // the pre-upgrade creation failure notice must survive into legacyScheduleNotice.
    fault.failList = true;
    const transientReadFail = await en.tool({ card_id: opened.callId, claim_follow: true });
    assert.equal(transientReadFail.reply.result.follow_state, 'failed');
    assert.equal(transientReadFail.reply.result.follow_claimed, false);
    assert.match(transientReadFail.reply.result.note, /cannot list schedules/);
    assert.match(JSON.parse(en.files.get(key)).legacyScheduleNotice, /scheduler unavailable/);

    fault.failList = false;
    for (let i = 0; i < 2; i++) {
      const refreshed = await en.tool({ card_id: opened.callId });
      const card = JSON.parse(en.files.get(key));
      assert.equal(refreshed.reply.result.follow_state, 'stopped');
      assert.match(refreshed.reply.result.note, /scheduler unavailable/);
      assert.equal(card.scheduleError, null);
      assert.match(card.legacyScheduleNotice, /scheduler unavailable/);
    }
    const stopped = await en.tool({ card_id: opened.callId, following: false });
    assert.equal(stopped.reply.result.follow_state, 'stopped');
    assert.equal(stopped.reply.result.note, undefined);
    assert.equal(JSON.parse(en.files.get(key)).legacyScheduleNotice, null);
  }
  // 5) Pre-upgrade bound card whose Pause failed (transient schedule_get or rejected schedule_pause, no scheduleErrorSource)
  // recovers live active state while preserving previous operation feedback until pause succeeds.
  for (const mode of ['failGet', 'failPause']) {
    const fault = {};
    const { hostApi, calls, rows } = followScheduler(fault);
    const zh = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } }, locale: 'zh-CN' });
    const opened = await zh.tool({ repo: 'octo/repo', pr: 42, published: true });
    fault[mode] = true;
    await zh.click(opened.callId, 'pr:stop');
    assert.equal(rows.has('sch-1'), true, mode);
    const key = `pr-cards/${opened.callId}.json`;
    const legacy = JSON.parse(zh.files.get(key));
    delete legacy.scheduleErrorSource;
    legacy.following = true;
    legacy.scheduleStatus = null;
    zh.files.set(key, JSON.stringify(legacy));

    fault[mode] = false;
    const en = createPrRuntime({ github: prGraphql(), hostApi, files: zh.files, kv: { prCard: { autoFollow: true } }, locale: 'en' });
    const pausesBeforeRefresh = calls.filter(c => c === 'schedule_pause').length;
    for (let i = 0; i < 2; i++) {
      const recovered = await en.tool({ card_id: opened.callId });
      const card = JSON.parse(en.files.get(key));
      assert.equal(recovered.reply.result.follow_state, 'active', mode);
      assert.match(recovered.reply.result.note, mode === 'failGet' ? /cannot verify/ : /pause unavailable/, mode);
      assert.equal(card.scheduleError, null, mode);
      assert.equal(card.following, true, mode);
      assert.match(card.legacyScheduleNotice, mode === 'failGet' ? /cannot verify/ : /pause unavailable/, mode);
      assert.match(en.lastCard(opened.callId).html, /data-ghost-live-label="Following"/, mode);
      assert.match(en.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/, mode);
    }
    assert.equal(calls.filter(c => c === 'schedule_pause').length, pausesBeforeRefresh, mode);

    // Retrying Stop pauses and clears the preserved legacy notice; after removal, a rejected restart keeps its create error.
    await en.click(opened.callId, 'pr:stop');
    assert.equal(rows.get('sch-1').status, 'paused', mode);
    assert.equal(JSON.parse(en.files.get(key)).legacyScheduleNotice, null, mode);
    rows.delete('sch-1');
    await en.tool({ card_id: opened.callId });
    fault.reject = true;
    await en.click(opened.callId, 'pr:follow');
    const afterRestartFail = await en.tool({ card_id: opened.callId });
    assert.equal(afterRestartFail.reply.result.follow_state, 'failed', mode);
    assert.match(afterRestartFail.reply.result.note, /scheduler unavailable/, mode);
    assert.equal(JSON.parse(en.files.get(key)).scheduleErrorSource, 'create', mode);
  }
  // 6) Pre-upgrade ID-less card with Chinese prOwnershipUnknown (no scheduleErrorSource), restarted in English after deletion.
  {
    const { hostApi, rows } = followScheduler();
    rows.set('foreign', { id: 'foreign', prompt: 'Follow ' + url, targetSessionId: 'other', status: 'active' });
    const zh = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } }, locale: 'zh-CN' });
    const opened = await zh.tool({ repo: 'octo/repo', pr: 42, published: true });
    const key = `pr-cards/${opened.callId}.json`;
    const legacy = JSON.parse(zh.files.get(key));
    legacy.scheduleError = fill(zhCopy.prScheduleFailed, { detail: zhCopy.prOwnershipUnknown });
    delete legacy.scheduleErrorSource;
    zh.files.set(key, JSON.stringify(legacy));

    rows.delete('foreign');
    const en = createPrRuntime({ github: prGraphql(), hostApi, files: zh.files, kv: { prCard: { autoFollow: true } }, locale: 'en' });
    const recovered = await en.tool({ card_id: opened.callId });
    const card = JSON.parse(en.files.get(key));
    assert.equal(recovered.reply.result.follow_state, 'stopped');
    assert.equal(recovered.reply.result.note, undefined);
    assert.equal(card.scheduleError, null);
    assert.equal(card.scheduleErrorSource, null);
    assert.equal(card.legacyScheduleNotice, null);
  }
});

test('a card blocked by another task recovers after a transient schedule_list error and allows claim_follow again', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  for (const claimOnRecovery of [false, true]) {
    const fault = {};
    const { hostApi, calls, rows } = followScheduler(fault);
    rows.set('foreign', { id: 'foreign', prompt: 'Follow ' + url, targetSessionId: 'other', status: 'active' });
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });

    // Creation fails due to a blocking schedule in another task; followedEver remains false.
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.follow_state, 'failed');
    let card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.followedEver, false);
    assert.equal(card.scheduleErrorSource, 'verify');
    assert.match(card.scheduleError, /foreign）属于别的任务/);

    // Subsequent ordinary refresh hits a transient schedule_list failure, replacing scheduleError with a read error.
    fault.failList = true;
    const readFailed = await rt.tool({ card_id: opened.callId, claim_follow: true });
    assert.equal(readFailed.reply.result.follow_state, 'failed');
    assert.equal(readFailed.reply.result.follow_claimed, false);
    card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.followedEver, false);
    assert.equal(card.scheduleErrorSource, 'read');
    assert.match(card.scheduleError, /cannot list schedules/);

    // Once the foreign schedule is deleted and schedule_list recovers, the empty list clears the read error
    // so the card settles to stopped and allows claim_follow again.
    rows.delete('foreign');
    fault.failList = false;
    const recovered = await rt.tool({ card_id: opened.callId, ...(claimOnRecovery ? { claim_follow: true } : {}) });
    card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(card.scheduleError, null);
    assert.equal(card.scheduleErrorSource, null);
    assert.equal(card.note, null);
    assert.equal(recovered.reply.result.follow_state, 'stopped');
    assert.equal(recovered.reply.result.note, undefined);
    if (claimOnRecovery) {
      assert.equal(recovered.reply.result.follow_claimed, true);
    } else {
      const claimed = await rt.tool({ card_id: opened.callId, claim_follow: true });
      assert.equal(claimed.reply.result.follow_claimed, true);
    }
    assert.equal(calls.some(c => ['schedule_create', 'schedule_update', 'schedule_delete'].includes(c)), false);
  }
});

test('viewing an existing red PR does not start following; explicitly clicking hands its current failures to the owner', async () => {
  const { hostApi, rows } = followScheduler();
  const runtime = createPrRuntime({ github: prGraphql({ ci: 'FAILURE' }), hostApi, kv: { prCard: { autoFollow: true } } });
  const viewed = await runtime.tool({ repo: 'octo/repo', pr: 42 });
  assert.equal(rows.size, 0);
  assert.equal(runtime.agentRuns.length, 0);
  await runtime.click(viewed.callId, 'pr:follow');
  assert.equal(runtime.agentRuns.length, 1);
  assert.match(runtime.agentRuns[0].userMessage, /已有失败也必须接手.*首次检查.*归属任务处理并汇报/);
  const other = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
  assert.equal(other.reply.result.disposition, 'existing_task');
});

test('publication applies auto-follow even if following: false is passed, while viewing stays read-only', async () => {
  for (const [args, enabled, expected] of [
    [{}, true, 0], [{ published: true }, false, 0], [{ published: true, following: false }, true, 1],
    [{ published: true }, true, 1],
  ]) {
    const { hostApi, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: enabled } } });
    const res = await rt.tool({ repo: 'octo/repo', pr: 42, ...args });
    assert.equal(visibleText(rt.lastCard(res.callId).html)[0], '#42 Built-in PR skill');
    assert.equal(rows.size, expected, JSON.stringify({ args, enabled }));
    if (expected === 1) assert.equal(res.reply.result.follow_state, 'active');
  }

  // Ask-card publication + autoRename + following: false still starts native follow-up and keeps it protected.
  {
    const { hostApi, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoRename: true, autoFollow: true } } });
    const ask = await rt.tool({ repo: 'octo/repo', head: 'topic' });
    const opened = await rt.tool({ card_id: ask.callId, pr: 42, following: false });
    assert.equal(opened.reply.result.follow_state, 'active');
    assert.equal(opened.reply.result.todo.length, 1);
    assert.equal(rows.size, 1);
    const falseStop = await rt.tool({ card_id: ask.callId, renamed: true, following: false });
    assert.equal(falseStop.reply.ok, false);
    const renamed = await rt.tool({ card_id: ask.callId, renamed: true });
    assert.equal(renamed.reply.ok, true);
    assert.equal(renamed.reply.result.follow_state, 'active');
    assert.equal(rows.size, 1);
  }

  // Settings unreadable during initial publish with following: false still auto-follows once readable.
  {
    const { hostApi, rows } = followScheduler();
    const opts = { github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } }, kvFails: true };
    const rt = createPrRuntime(opts);
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, following: false });
    assert.equal(rows.size, 0);
    assert.match(opened.reply.result.note, /设置暂时读不到/);
    opts.kvFails = false;
    const recovered = await rt.tool({ card_id: opened.callId });
    assert.equal(recovered.reply.result.follow_state, 'active');
    assert.equal(rows.size, 1);
  }
});

test('a draft published here starts auto-follow when refreshed as ready, while a viewed draft stays manual', async () => {
  // Native host: draft published here -> refreshed as ready -> auto-follow starts; viewed draft stays manual.
  for (const published of [true, false]) {
    const { hostApi, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql({ draft: true }), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, ...(published ? { published: true } : {}) });
    assert.equal(opened.reply.result.stage, 'draft');
    assert.equal(rows.size, 0);

    rt.setGithub(prGraphql({ draft: false }));
    const ready = await rt.tool({ card_id: opened.callId, following: false });
    assert.equal(ready.reply.result.stage, 'open');
    assert.equal(rows.size, published ? 1 : 0, `published=${published}`);
    if (published) {
      assert.equal(ready.reply.result.follow_state, 'active');
      // After user pauses follow-up, refreshing the non-draft card does not resume or recreate it.
      await rt.click(opened.callId, 'pr:stop');
      assert.equal(rows.size, 1);
      assert.equal(rows.get('sch-1').status, 'paused');
      const afterPause = await rt.tool({ card_id: opened.callId });
      assert.equal(afterPause.reply.result.follow_state, 'paused');
      assert.equal(rows.size, 1);
      assert.equal(rows.get('sch-1').status, 'paused');
    }
  }

  // Legacy host: draft published here turning ready while settings unreadable or card refused retries cleanly.
  {
    const opts = { github: prGraphql({ draft: true }), kv: { prCard: { autoFollow: true } } };
    const rt = createPrRuntime(opts);
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.todo, undefined);

    rt.setGithub(prGraphql({ draft: false }));
    opts.kvFails = true;
    const unreadable = await rt.tool({ card_id: opened.callId });
    assert.equal(unreadable.reply.result.todo, undefined);
    assert.match(unreadable.reply.result.note, /设置暂时读不到/);

    opts.kvFails = false;
    opts.refuseCards = true;
    const refused = await rt.tool({ card_id: opened.callId });
    assert.equal(refused.reply.ok, false);

    opts.refuseCards = false;
    const retried = await rt.tool({ card_id: opened.callId });
    assert.equal(retried.reply.ok, true);
    assert.equal(retried.reply.result.todo.length, 1);
    assert.match(retried.reply.result.todo[0], /https:\/\/github\.com\/octo\/repo\/pull\/42/);
  }
});

test('a stopped follow-up stays stopped across draft and ready transitions (refresh and pr:ready)', async () => {
  // Native host: publish -> active (1) -> stop (0) -> draft (0) -> ready refresh (0) -> draft -> pr:ready button (0).
  {
    let draft = false;
    const github = (request) => {
      const { query } = JSON.parse(request.body);
      if (query.startsWith('mutation')) { draft = false; return jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }); }
      if (query.includes('{id}')) return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_node' } } } });
      return prGraphql({ draft })(request);
    };
    const { hostApi, rows } = followScheduler();
    const rt = createPrRuntime({ github, hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.follow_state, 'active');
    assert.equal(rows.size, 1);

    await rt.click(opened.callId, 'pr:stop');
    assert.equal(rows.size, 1);
    assert.equal(rows.get('sch-1').status, 'paused');

    draft = true;
    const backToDraft = await rt.tool({ card_id: opened.callId });
    assert.equal(backToDraft.reply.result.stage, 'draft');
    assert.equal(rows.get('sch-1').status, 'paused');

    draft = false;
    const readyRefresh = await rt.tool({ card_id: opened.callId });
    assert.equal(readyRefresh.reply.result.stage, 'open');
    assert.equal(readyRefresh.reply.result.follow_state, 'paused');
    assert.equal(rows.get('sch-1').status, 'paused');

    draft = true;
    await rt.tool({ card_id: opened.callId });
    await rt.click(opened.callId, 'pr:ready');
    assert.equal(draft, false);
    assert.equal(rows.size, 1);
    assert.equal(rows.get('sch-1').status, 'paused');
    assert.equal(rt.agentRuns.length, 0);
    const afterCardReady = await rt.tool({ card_id: opened.callId });
    assert.equal(afterCardReady.reply.result.follow_state, 'paused');
    assert.equal(rows.get('sch-1').status, 'paused');
  }

  // Native host: draft published here -> ready auto-follows (1) -> pause -> draft -> ready stays paused.
  {
    const { hostApi, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql({ draft: true }), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(rows.size, 0);
    rt.setGithub(prGraphql({ draft: false }));
    const ready = await rt.tool({ card_id: opened.callId });
    assert.equal(ready.reply.result.follow_state, 'active');
    assert.equal(rows.size, 1);
    await rt.click(opened.callId, 'pr:stop');
    assert.equal(rows.get('sch-1').status, 'paused');
    rt.setGithub(prGraphql({ draft: true }));
    await rt.tool({ card_id: opened.callId });
    rt.setGithub(prGraphql({ draft: false }));
    const readyAgain = await rt.tool({ card_id: opened.callId });
    assert.equal(readyAgain.reply.result.follow_state, 'paused');
    assert.equal(rows.size, 1);
    assert.equal(rows.get('sch-1').status, 'paused');
  }

  // Legacy host: publish -> following -> stop -> draft -> ready refresh and pr:ready stay stopped.
  {
    let draft = false;
    const github = (request) => {
      const { query } = JSON.parse(request.body);
      if (query.startsWith('mutation')) { draft = false; return jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }); }
      if (query.includes('{id}')) return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_node' } } } });
      return prGraphql({ draft })(request);
    };
    const rt = createPrRuntime({ github, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.todo.length, 1);
    await rt.tool({ card_id: opened.callId, following: true });
    await rt.tool({ card_id: opened.callId, following: false });

    draft = true;
    await rt.tool({ card_id: opened.callId });
    draft = false;
    const readyRefresh = await rt.tool({ card_id: opened.callId });
    assert.equal(readyRefresh.reply.result.todo, undefined);
    const other = await rt.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
    assert.equal(other.reply.result.follow_claimed, true);
    await rt.tool({ card_id: other.callId, following: false, session_context: { session_id: 's2' } });

    draft = true;
    await rt.tool({ card_id: opened.callId });
    await rt.click(opened.callId, 'pr:ready');
    assert.equal(draft, false);
    assert.equal(rt.agentRuns.length, 0);
  }
});

test('deferred publish and draft-ready follow-up wait for a fresh PR status read before emitting todo, claiming, or scheduling', async () => {
  const github503 = () => jsonResponse({ message: 'GitHub unavailable' }, 503);

  // Legacy host: draft -> ready while settings unreadable -> settings recover but GitHub fails -> must not emit todo or grant claim_follow.
  for (const recoveredPr of [{ draft: false }, { draft: true }, { state: 'CLOSED' }]) {
    const opts = { github: prGraphql({ draft: true }), kv: { prCard: { autoFollow: true } } };
    const rt = createPrRuntime(opts);
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });

    rt.setGithub(prGraphql({ draft: false }));
    opts.kvFails = true;
    const unreadable = await rt.tool({ card_id: opened.callId });
    assert.equal(unreadable.reply.result.todo, undefined);
    assert.match(unreadable.reply.result.note, /设置暂时读不到/);

    opts.kvFails = false;
    rt.setGithub(github503);
    const fetchFailed = await rt.tool({ card_id: opened.callId });
    assert.equal(fetchFailed.reply.ok, true);
    assert.equal(fetchFailed.reply.result.todo, undefined);
    assert.match(fetchFailed.reply.result.note, /读取 PR 信息失败/);

    const failedClaim = await rt.tool({ card_id: opened.callId, claim_follow: true });
    assert.equal(failedClaim.reply.result.follow_claimed, false);
    assert.equal(failedClaim.reply.result.todo, undefined);

    rt.setGithub(prGraphql(recoveredPr));
    const recovered = await rt.tool({ card_id: opened.callId });
    if (recoveredPr.draft === false && !recoveredPr.state) {
      assert.equal(recovered.reply.result.todo.length, 1);
      assert.match(recovered.reply.result.todo[0], /https:\/\/github\.com\/octo\/repo\/pull\/42/);
      const okClaim = await rt.tool({ card_id: opened.callId, claim_follow: true });
      assert.equal(okClaim.reply.result.follow_claimed, true);
    } else {
      assert.equal(recovered.reply.result.todo, undefined);
      assert.equal(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).readyFollowPending, false);
    }
  }

  // Native host: draft -> ready while settings unreadable -> settings recover while GitHub fails -> waits until PR status succeeds.
  for (const recoveredPr of [{ draft: false }, { merged: true }]) {
    const { hostApi, rows } = followScheduler();
    const opts = { github: prGraphql({ draft: true }), hostApi, kv: { prCard: { autoFollow: true } } };
    const rt = createPrRuntime(opts);
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });

    rt.setGithub(prGraphql({ draft: false }));
    opts.kvFails = true;
    await rt.tool({ card_id: opened.callId });

    opts.kvFails = false;
    rt.setGithub(github503);
    const fetchFailed = await rt.tool({ card_id: opened.callId });
    assert.equal(rows.size, 0);
    assert.equal(fetchFailed.reply.result.follow_state, undefined);
    assert.match(fetchFailed.reply.result.note, /读取 PR 信息失败/);

    rt.setGithub(prGraphql(recoveredPr));
    const recovered = await rt.tool({ card_id: opened.callId });
    if (recoveredPr.merged) {
      assert.equal(rows.size, 0);
      assert.equal(recovered.reply.result.stage, 'merged');
    } else {
      assert.equal(rows.size, 1);
      assert.equal(recovered.reply.result.follow_state, 'active');
    }
  }

  // Symmetric publish settings recovery: publish while settings unreadable -> GitHub fails when settings recover -> defers cleanly.
  {
    const opts = { github: prGraphql(), kv: { prCard: { autoFollow: true } }, kvFails: true };
    const rt = createPrRuntime(opts);
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.todo, undefined);

    opts.kvFails = false;
    rt.setGithub(github503);
    const fetchFailed = await rt.tool({ card_id: opened.callId });
    assert.equal(fetchFailed.reply.result.todo, undefined);
    assert.match(fetchFailed.reply.result.note, /读取 PR 信息失败/);
    assert.equal((await rt.tool({ card_id: opened.callId, claim_follow: true })).reply.result.follow_claimed, false);

    rt.setGithub(prGraphql());
    const recovered = await rt.tool({ card_id: opened.callId });
    assert.equal(recovered.reply.result.todo.length, 1);
    assert.equal((await rt.tool({ card_id: opened.callId, claim_follow: true })).reply.result.follow_claimed, true);
  }

  // pr:ready button: mutation confirms isDraft=false, but post-mutation PR status read fails -> defer until a fresh open non-draft read.
  const readyThenFail = () => {
    let failReads = false;
    return {
      setFail: (v) => { failReads = v; },
      github: (request) => {
        const { query } = JSON.parse(request.body);
        if (query.startsWith('mutation')) {
          failReads = true;
          return jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } });
        }
        if (query.includes('{id}')) return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_node' } } } });
        if (failReads) return github503();
        return prGraphql({ draft: true })(request);
      },
    };
  };

  for (const recoveredPr of [{ draft: false }, { merged: true }]) {
    const { hostApi, rows } = followScheduler();
    const gh = readyThenFail();
    const rt = createPrRuntime({ github: gh.github, hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    await rt.click(opened.callId, 'pr:ready');
    assert.equal(rows.size, 0);
    assert.equal(rt.agentRuns.length, 0);
    assert.equal(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).readyFollowPending, true);
    assert.ok(visibleText(rt.lastCard(opened.callId).html).join('\n').includes('读取 PR 信息失败'));

    const stillFailing = await rt.tool({ card_id: opened.callId });
    assert.equal(rows.size, 0);
    assert.equal(stillFailing.reply.result.follow_state, undefined);

    rt.setGithub(prGraphql(recoveredPr));
    const recovered = await rt.tool({ card_id: opened.callId });
    if (recoveredPr.merged) {
      assert.equal(rows.size, 0);
      assert.equal(recovered.reply.result.stage, 'merged');
      assert.equal(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).readyFollowPending, false);
    } else {
      assert.equal(rows.size, 1);
      assert.equal(recovered.reply.result.follow_state, 'active');
    }
  }

  // Legacy host pr:ready re-read failure defers handoff/claim until GitHub confirms open & non-draft.
  {
    const gh = readyThenFail();
    const rt = createPrRuntime({ github: gh.github, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    await rt.click(opened.callId, 'pr:ready');
    assert.equal(rt.agentRuns.length, 0);
    assert.equal((await rt.tool({ card_id: opened.callId, claim_follow: true })).reply.result.follow_claimed, false);
    rt.setGithub(prGraphql({ draft: false }));
    const recovered = await rt.tool({ card_id: opened.callId });
    assert.equal(recovered.reply.result.todo.length, 1);
    assert.equal((await rt.tool({ card_id: opened.callId, claim_follow: true })).reply.result.follow_claimed, true);
  }

  // Viewed draft (not published here) on native host: pr:ready re-read failure defers to todo handoff on recovery, not direct local scheduling.
  {
    const { hostApi, rows } = followScheduler();
    const gh = readyThenFail();
    const rt = createPrRuntime({ github: gh.github, hostApi, kv: { prCard: { autoFollow: true } } });
    const viewed = await rt.tool({ repo: 'octo/repo', pr: 42 });
    await rt.click(viewed.callId, 'pr:ready');
    assert.equal(rows.size, 0);
    assert.equal(rt.agentRuns.length, 0);
    rt.setGithub(prGraphql({ draft: false }));
    const recovered = await rt.tool({ card_id: viewed.callId });
    assert.equal(rows.size, 0);
    assert.equal(recovered.reply.result.todo.length, 1);
  }
});

test('a dispatcher keeps its ask card when publication follow-up belongs in a dedicated task', async () => {
  const { hostApi, rows } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const ask = await rt.tool({ repo: 'octo/repo', head: 'topic' });
  const opened = await rt.tool({ card_id: ask.callId, pr: 42, published: false });
  assert.equal(visibleText(rt.lastCard(ask.callId).html)[0], '#42 Built-in PR skill');
  assert.equal(opened.reply.result.settings.auto_follow, true);
  assert.equal(rows.size, 0);
});

test('a follow-up published: true call still starts auto-follow after an earlier published: false or lookup-only card, without restarting stopped or opted-out PRs', async () => {
  // 1. Prior published: false (or omitted published) must not permanently block a later published: true in the same session.
  for (const initialArgs of [{ repo: 'octo/repo', pr: 42, published: false }, { repo: 'octo/repo', pr: 42 }]) {
    const { hostApi, rows, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoRename: true, autoFollow: true } } });
    const first = await rt.tool(initialArgs);
    assert.equal(first.reply.ok, true);
    assert.equal(first.reply.result.follow_state, undefined);
    assert.equal(rows.size, 0);

    const promoted = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(promoted.reply.ok, true);
    assert.equal(promoted.reply.result.card_id, first.callId);
    assert.equal(promoted.reply.result.follow_state, 'active');
    assert.equal(rows.size, 1);
    assert.equal(calls.filter((c) => c === 'schedule_create').length, 1);
    assert.equal(savedCard(rt, first.callId).publishedHere, true);

    // Pausing follow-up and calling published: true again must NOT resume or duplicate follow-up.
    await rt.click(first.callId, 'pr:stop');
    assert.equal(rows.size, 1);
    assert.equal(rows.get('sch-1').status, 'paused');
    const afterStop = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(afterStop.reply.ok, true);
    assert.equal(afterStop.reply.result.follow_state, 'paused');
    assert.equal(rows.size, 1);
    assert.equal(rows.get('sch-1').status, 'paused');
  }

  // 2. An original published: true when autoFollow was off must NOT start later if autoFollow is turned on.
  {
    const kv = { prCard: { autoFollow: false } };
    const { hostApi, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv });
    const first = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(first.reply.ok, true);
    assert.equal(rows.size, 0);
    assert.equal(savedCard(rt, first.callId).publishedHere, true);

    kv.prCard.autoFollow = true;
    const second = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(second.reply.ok, true);
    assert.equal(rows.size, 0);
  }

  // 3. Unreadable settings during promotion keep retryability for the next ordinary refresh.
  {
    const { hostApi, rows } = followScheduler();
    const options = { github: prGraphql(), hostApi, kvFails: false, kv: { prCard: { autoFollow: true } } };
    const rt = createPrRuntime(options);
    const first = await rt.tool({ repo: 'octo/repo', pr: 42, published: false });
    assert.equal(rows.size, 0);

    options.kvFails = true;
    const promoted = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(promoted.reply.ok, true);
    assert.ok(promoted.reply.result.note.includes(zhCopy.prSettingsLater));
    assert.equal(rows.size, 0);

    options.kvFails = false;
    const recovered = await rt.tool({ card_id: first.callId });
    assert.equal(recovered.reply.ok, true);
    assert.equal(recovered.reply.result.follow_state, 'active');
    assert.equal(rows.size, 1);
  }

  // 4. Recovery after unreadable settings (both promoted and first-time published: true) must still run
  // independentFollow / goal_active / multi_pr_session decoupling checks on an ordinary refresh.
  for (const scenario of [
    { label: 'promoted + independentFollow', priorFalse: true, kv: { autoFollow: true, autoRename: true, independentFollow: true }, expectedReason: 'setting' },
    { label: 'promoted + goal_active', priorFalse: true, kv: { autoFollow: true, autoRename: true }, sessionContext: { session_id: 's1', goal_active: true }, expectedReason: 'goal_active' },
    { label: 'promoted + multi_pr_session', priorFalse: true, kv: { autoFollow: true, autoRename: true }, otherPrSchedule: true, expectedReason: 'multi_pr_session' },
    { label: 'initial + independentFollow', priorFalse: false, kv: { autoFollow: true, autoRename: true, independentFollow: true }, expectedReason: 'setting' },
  ]) {
    const { hostApi, rows, createAttempts } = followScheduler();
    if (scenario.otherPrSchedule) {
      rows.set('sch-other', taskSchedule('sch-other', 's1', {
        command: 'node "/approved skills/agent-skills/skills/_root__cindy-github--pr/scripts/pr-node.cjs" pr-heartbeat-gate.mjs https://github.com/octo/repo/pull/10',
        timeoutMs: 180000,
      }));
      rows.get('sch-other').prTrigger = { url: 'https://github.com/octo/repo/pull/10', change: 'any' };
    }
    const baseCtx = scenario.sessionContext || { session_id: 's1' };
    const options = { github: prGraphql(), hostApi, kvFails: false, kv: { prCard: { ...scenario.kv } } };
    const rt = createPrRuntime(options);
    let cardId;
    if (scenario.priorFalse) {
      const first = await rt.tool({ repo: 'octo/repo', pr: 42, published: false, session_context: baseCtx });
      assert.equal(first.reply.ok, true, scenario.label);
      cardId = first.callId;
    }

    options.kvFails = true;
    const promoted = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, session_context: baseCtx });
    assert.equal(promoted.reply.ok, true, scenario.label);
    assert.ok(promoted.reply.result.note.includes(zhCopy.prSettingsLater), scenario.label);
    cardId = cardId || promoted.callId;
    assert.equal(savedCard(rt, cardId).publishPending, true, scenario.label);

    options.kvFails = false;
    const recovered = await rt.tool({ card_id: cardId, session_context: baseCtx });
    assert.equal(recovered.reply.ok, true, scenario.label);
    assert.equal(recovered.reply.result.follow_handoff?.recommended, true, scenario.label);
    assert.equal(recovered.reply.result.follow_handoff?.reason, scenario.expectedReason, scenario.label);
    assert.equal(recovered.reply.result.todo.length, 1, scenario.label);
    assert.match(recovered.reply.result.todo[0], /独立跟进任务.*use_worktree: true/, scenario.label);
    assert.ok(createAttempts.every((a) => Boolean(a.dedicatedSession) && a.targetSessionId === undefined), scenario.label);
    assert.equal(rows.size, scenario.otherPrSchedule ? 1 : 0, scenario.label);
    assert.equal(savedCard(rt, cardId).publishPending, undefined, scenario.label);
  }

  // 5. Delivery failure during promoted published: true preserves publishPending for an ordinary card_id retry,
  // while an explicit published: false clears pending publish intent.
  {
    const { hostApi, rows, createAttempts } = followScheduler();
    const options = { github: prGraphql(), hostApi, refuseCards: false, kv: { prCard: { autoFollow: true, autoRename: true, independentFollow: true } } };
    const rt = createPrRuntime(options);
    const first = await rt.tool({ repo: 'octo/repo', pr: 42, published: false });
    assert.equal(first.reply.ok, true);

    options.refuseCards = true;
    const undelivered = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(undelivered.reply.ok, false);
    assert.equal(undelivered.reply.message, zhCopy.prCardNotDelivered);
    assert.equal(savedCard(rt, first.callId).publishPending, true);

    options.refuseCards = false;
    const retried = await rt.tool({ card_id: first.callId });
    assert.equal(retried.reply.ok, true);
    assert.equal(retried.reply.result.follow_handoff?.reason, 'setting');
    assert.ok(createAttempts.every((a) => Boolean(a.dedicatedSession) && a.targetSessionId === undefined));
    assert.equal(rows.size, 0);
  }

  {
    const { hostApi, rows } = followScheduler();
    const options = { github: prGraphql(), hostApi, kvFails: false, kv: { prCard: { autoFollow: true } } };
    const rt = createPrRuntime(options);
    const first = await rt.tool({ repo: 'octo/repo', pr: 42, published: false });
    options.kvFails = true;
    await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(savedCard(rt, first.callId).publishPending, true);

    options.kvFails = false;
    const cancelled = await rt.tool({ card_id: first.callId, pr: 42, published: false });
    assert.equal(cancelled.reply.ok, true);
    assert.equal(savedCard(rt, first.callId).publishPending, undefined);
    const refresh = await rt.tool({ card_id: first.callId });
    assert.equal(refresh.reply.ok, true);
    assert.equal(rows.size, 0);
  }
});

test('first publish pr_card does not let following: false suppress auto-follow and binds schedule to the dedicated task after source settings check', async () => {
  // Scenario 1: even if the agent passes following: false on first publish, saved auto_follow still starts follow-up
  {
    const { hostApi, rows, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const first = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, following: false });
    assert.equal(first.reply.result.follow_state, 'active');
    assert.equal(rows.size, 1);
    assert.equal(calls.filter((c) => c === 'schedule_create').length, 1);
    const refresh = await rt.tool({ card_id: first.callId });
    assert.equal(refresh.reply.result.follow_state, 'active');
    assert.equal(rows.size, 1);
  }

  // Scenario 2: group chat / unrelated source task reads pr_follow_settings first,
  // then the dedicated PR task makes the first pr_card(published: true) call.
  {
    const { hostApi, rows, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const prefs = await rt.tool({}, 'pr_follow_settings');
    assert.equal(prefs.reply.result.settings.auto_follow, true);
    assert.equal(rows.size, 0);
    assert.equal(rt.files.size, 0);

    const dedicated = await rt.tool({
      repo: 'octo/repo', pr: 42, published: true, session_context: { session_id: 's-dedicated' },
    });
    assert.equal(dedicated.reply.result.follow_state, 'active');
    assert.equal(rows.size, 1);
    assert.equal(rows.get('sch-1').targetSessionId, 's-dedicated');
    assert.equal(calls.filter((c) => c === 'schedule_create').length, 1);

    // Viewing the PR from the original group/source task stays read-only and points to the dedicated task.
    const sourceView = await rt.tool({
      repo: 'octo/repo', pr: 42, session_context: { session_id: 's-group' },
    });
    assert.equal(sourceView.reply.result.disposition, 'existing_task');
    assert.equal(sourceView.reply.result.owner_session_id, 's-dedicated');
    assert.equal(rows.size, 1);
    assert.equal(calls.filter((c) => c === 'schedule_create').length, 1);
  }
});

test('ordinary refresh starts auto-follow after settings recover even if initial publish passed following: false', async () => {
  for (const withScheduler of [true, false]) {
    const scheduler = withScheduler ? followScheduler() : null;
    const options = {
      github: prGraphql(),
      ...(scheduler ? { hostApi: scheduler.hostApi } : {}),
      kvFails: true,
      kv: { prCard: { autoRename: true, autoFollow: true } },
    };
    const rt = createPrRuntime(options);
    const first = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, following: false });
    assert.equal(first.reply.ok, true);
    assert.ok(first.reply.result.note.includes(zhCopy.prSettingsLater));
    assert.equal(first.reply.result.follow_state, undefined);
    assert.equal(first.reply.result.todo, undefined);

    options.kvFails = false;
    const refreshed = await rt.tool({ card_id: first.callId });
    assert.equal(refreshed.reply.ok, true);
    if (scheduler) {
      assert.equal(refreshed.reply.result.follow_state, 'active');
      assert.deepEqual(refreshed.reply.result.todo, [fill(zhCopy.prTodoRename, { title: '#42 Built-in PR skill' }) + zhCopy.prTodoRenameTagGuard]);
      assert.equal(scheduler.rows.size, 1);
      assert.equal(scheduler.calls.filter((c) => c === 'schedule_create').length, 1);
    } else {
      assert.equal(refreshed.reply.result.follow_state, undefined);
      assert.deepEqual(refreshed.reply.result.todo, [
        fill(zhCopy.prTodoRename, { title: '#42 Built-in PR skill' }) + zhCopy.prTodoRenameTagGuard,
        fill(zhCopy.prTodoFollow, { url: 'https://github.com/octo/repo/pull/42' }),
      ]);
    }
  }
});

test('rejected creation stays stopped and can be retried from the card', async () => {
  const fault = { reject: true };
  const { hostApi, rows } = followScheduler(fault);
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
  assert.equal(opened.reply.result.follow_state, 'failed');
  assert.match(opened.reply.result.note, /scheduler unavailable/);
  fault.reject = false;
  await rt.click(opened.callId, 'pr:follow');
  assert.equal(rows.size, 1);
  assert.equal(rt.agentRuns.length, 0);
});

test('restart after an unreadable receipt reconciles the existing schedule', async () => {
  const fault = { failGet: true };
  const { hostApi, calls } = followScheduler(fault);
  const kv = { prCard: { autoFollow: true } };
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
  assert.equal(opened.reply.result.follow_state, 'unverified');
  fault.failGet = false;
  const restarted = createPrRuntime({ github: prGraphql(), hostApi, kv, files: rt.files });
  const result = await restarted.tool({ card_id: opened.callId });
  assert.equal(result.reply.result.follow_state, 'active');
  assert.equal(calls.filter(c => c === 'schedule_create').length, 1);
});

test('a foreign schedule blocks creation while a similarly numbered PR does not', async () => {
  for (const number of [42, 420]) {
    const { hostApi, rows, calls } = followScheduler();
    const url = 'https://github.com/octo/repo/pull/' + number;
    rows.set('foreign', { id: 'foreign', prompt: 'Follow ' + url, targetSessionId: 'other', status: 'active' });
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.follow_state, number === 42 ? 'failed' : 'active');
    assert.equal(calls.includes('schedule_create'), number !== 42);
    assert.equal(rows.get('foreign').targetSessionId, 'other');
  }
});

test('an externally stopped follow-up stays stopped after refresh', async () => {
  const { hostApi, rows, calls } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
  rows.clear();
  const refreshed = await rt.tool({ card_id: opened.callId });
  assert.equal(refreshed.reply.result.follow_state, 'stopped');
  assert.equal(calls.filter(c => c === 'schedule_create').length, 1);
});

test('a persisted pre-upgrade Stop on an open PR settles from a bound read without deleting the schedule', async () => {
  for (const status of ['active', 'paused', 'absent']) {
    const fault = {};
    const { hostApi, rows, calls } = followScheduler(fault);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    const key = `pr-cards/${opened.callId}.json`;
    const old = JSON.parse(rt.files.get(key));
    delete old.manualStop;
    old.pending = old.scheduleAction = 'stop';
    rt.files.set(key, JSON.stringify(old));
    if (status === 'absent') rows.clear();
    else rows.get('sch-1').status = status;
    fault.failGet = true;
    await rt.tool({ card_id: opened.callId });
    assert.equal(JSON.parse(rt.files.get(key)).scheduleAction, 'stop');
    fault.failGet = false;
    const refreshed = await rt.tool({ card_id: opened.callId });
    assert.equal(refreshed.reply.result.follow_state, status === 'absent' ? 'stopped' : status);
    assert.equal(JSON.parse(rt.files.get(key)).pending, null);
    assert.equal(JSON.parse(rt.files.get(key)).scheduleAction, null);
    assert.doesNotMatch(rt.lastCard(opened.callId).html, /正在停止/);
    if (status !== 'absent') {
      assert.equal(rows.get('sch-1').status, status);
      if (status === 'active') assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"/);
      else assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:resume" aria-label="继续跟进"/);
      rows.clear();
      assert.equal((await rt.tool({ card_id: opened.callId })).reply.result.follow_state, 'stopped');
    }
    assert.equal(calls.includes('schedule_delete'), false);
  }
});

test('ID-less Stop and Pause handoffs are reconciled on upgrade without mutating the scheduler', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  for (const status of ['active', 'paused', 'absent', 'legacy-active']) {
    const old = createPrRuntime({ github: prGraphql() });
    const opened = await old.tool({ repo: 'octo/repo', pr: 42, following: true });
    await old.click(opened.callId, 'pr:stop');
    const key = `pr-cards/${opened.callId}.json`;
    const saved = JSON.parse(old.files.get(key));
    assert.equal(saved.pending, 'pause');
    assert.equal(saved.scheduleId || null, null);
    assert.equal(saved.scheduleAction || null, null);
    assert.equal(old.agentRuns.length, 1);
    if (status === 'legacy-active') old.files.set(key, JSON.stringify({ ...saved, pending: 'stop' }));

    const fault = { failList: true };
    const { hostApi, rows, calls } = followScheduler(fault);
    const hook = oldFollowHook(url, 123456);
    if (status !== 'legacy-active') hook.command = hook.command.replace('pr-heartbeat-gate.mjs"', 'pr-node.cjs" pr-heartbeat-gate.mjs');
    const row = { id: 'old', status: status === 'paused' ? 'paused' : 'active', targetSessionId: 's1',
      recurring: true, intervalMs: 600000, preRunHook: hook, runHistory: [{ id: 'previous-run', status: 'success' }] };
    if (status !== 'absent') rows.set(row.id, structuredClone(row));
    const before = structuredClone([...rows.values()]);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, files: old.files, kv: { prCard: { autoFollow: true } } });
    const unreadable = await rt.tool({ card_id: opened.callId });
    assert.equal(unreadable.reply.result.follow_state, 'unverified', status);
    assert.equal((await rt.tool({ card_id: opened.callId, claim_follow: true })).reply.result.follow_claimed, false, status);
    fault.failList = false;
    const result = await rt.tool({ card_id: opened.callId });
    assert.equal(result.reply.result.follow_state, status === 'legacy-active' ? 'unverified' : status === 'absent' ? 'stopped' : status, status);
    const refreshed = JSON.parse(rt.files.get(key));
    assert.equal(refreshed.pending, null, status);
    assert.equal(refreshed.scheduleId || null, status === 'absent' ? null : 'old', status);
    assert.doesNotMatch(rt.lastCard(opened.callId).html, /正在停止/, status);
    if (status === 'absent') {
      assert.match(rt.lastCard(opened.callId).html, /data-ghost-action="pr:follow"/);
    } else if (status === 'paused') {
      assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:resume" aria-label="继续跟进"/);
    } else {
      assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"/);
      if (status === 'legacy-active') assert.equal(result.reply.result.legacy_hook_repair.schedule_id, 'old');
    }
    assert.deepEqual([...rows.values()], before, status);
    assert.equal(calls.every(c => ['schedule_list', 'schedule_get', 'schedule_list_runs'].includes(c)), true, status);
    assert.equal(rt.agentRuns.length, 0, status);
  }
});

test('old-host Pause hands off non-destructively and resumes the same verified schedule', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    const legacy = createPrRuntime({ github: prGraphql(), locale });
    const opened = await legacy.tool({ repo: 'octo/repo', pr: 42, following: true });
    const receipt = { card_id: opened.callId, paused_schedule_id: 'existing-schedule' };
    assert.equal((await legacy.tool(receipt)).reply.ok, false);
    await legacy.click(opened.callId, 'pr:stop');
    await legacy.click(opened.callId, 'pr:pause');
    assert.equal(legacy.agentRuns.length, 1);
    const handoff = legacy.agentRuns[0];
    assert.equal(handoff.event.action, 'pause');
    assert.equal(handoff.event.pr_url, url);
    assert.match(handoff.userMessage, /schedule_list.*schedule_get.*schedule_pause.*schedule_get.*paused_schedule_id/);
    assert.doesNotMatch(handoff.userMessage, /schedule_delete|following=false/);
    assert.equal((await legacy.tool({ ...receipt, session_context: { session_id: 'another-task' } })).reply.result.disposition, 'existing_task');
    assert.equal((await legacy.tool({ ...receipt, following: false })).reply.ok, false);
    assert.equal((await legacy.tool({ card_id: opened.callId, following: false })).reply.ok, false);
    assert.equal((await legacy.tool(receipt)).reply.result.follow_state, 'paused');
    assert.match(legacy.lastCard(opened.callId).html, /data-ghost-action="pr:resume"/);
    await legacy.click(opened.callId, 'pr:resume');
    assert.equal(legacy.agentRuns[1].event.schedule_id, receipt.paused_schedule_id);
    assert.equal((await legacy.tool({ card_id: opened.callId, following: true })).reply.result.follow_state, 'active');
    await legacy.click(opened.callId, 'pr:stop');
    assert.equal(legacy.agentRuns[2].event.schedule_id, receipt.paused_schedule_id);
    assert.equal((await legacy.tool({ ...receipt, paused_schedule_id: 'other-schedule' })).reply.ok, false);
    assert.equal((await legacy.tool(receipt)).reply.result.follow_state, 'paused');
  }
});

test('query-only Pause verifies the schedule, and an unanswered handoff keeps the reservation', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  const { hostApi, rows, calls } = followScheduler();
  const legacy = createPrRuntime({ github: prGraphql(), hostApi: { host: hostApi.host } });
  const opened = await legacy.tool({ repo: 'octo/repo', pr: 42, following: true });
  await legacy.click(opened.callId, 'pr:pause');
  const receipt = { card_id: opened.callId, paused_schedule_id: 'old' };
  const row = { id: 'old', status: 'active', targetSessionId: 's1', recurring: true, preRunHook: oldFollowHook(url, 123456) };
  rows.set(row.id, row);
  assert.equal((await legacy.tool(receipt)).reply.ok, false);
  row.status = 'paused';
  row.targetSessionId = 'another-task';
  assert.equal((await legacy.tool(receipt)).reply.ok, false);
  row.targetSessionId = 's1';
  assert.equal((await legacy.tool(receipt)).reply.result.follow_state, 'paused');
  assert.equal(calls.some(call => call === 'schedule_pause' || call === 'schedule_delete'), false);

  const offline = createPrRuntime({ github: prGraphql() });
  const pending = await offline.tool({ repo: 'octo/repo', pr: 42, following: true });
  await offline.click(pending.callId, 'pr:stop');
  const key = `pr-cards/` + pending.callId + '.json';
  const saved = JSON.parse(offline.files.get(key));
  offline.files.set(key, JSON.stringify({ ...saved, claimedAt: Date.now() - 11 * 60_000 }));
  assert.equal((await offline.tool({ card_id: pending.callId })).reply.result.follow_state, 'unverified');
  assert.equal(JSON.parse(offline.files.get(key)).pending, null);
  assert.equal((await offline.tool({ repo: 'octo/repo', pr: 42, claim_follow: true,
    session_context: { session_id: 'another-task' } })).reply.result.follow_claimed, false);
});

test('terminal PR automatically deletes verified active or paused schedules and simplifies subtitle to merged/closed', async () => {
  for (const status of ['active', 'paused']) {
    const { hostApi, rows, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
    rows.set('old', { id: 'old', targetSessionId: 's1', status, recurring: true,
      preRunHook: oldFollowHook('https://github.com/octo/repo/pull/42') });
    rt.setGithub(prGraphql({ state: 'CLOSED' }));
    assert.equal((await rt.tool({ card_id: opened.callId })).reply.result.follow_state, 'stopped');
    assert.equal(rows.size, 0);
    assert.equal(calls.includes('schedule_delete'), true);
    const html = rt.lastCard(opened.callId).html;
    assert.equal(visibleText(html)[1], 'octo/repo · 已关闭');
    assert.doesNotMatch(html, /跟进中|跟进已暂停|跟进已结束|<button[^>]*data-ghost-action="pr:(?:pause|stop|manual-stop)"/);
  }
});

test('paused follow-up refreshes, retains its reservation while open, and deletes on terminal PR', async () => {
  const { hostApi, rows, calls } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
  rows.get('sch-1').status = 'paused';
  const paused = await rt.tool({ card_id: opened.callId, claim_follow: true });
  assert.equal(paused.reply.result.follow_state, 'paused');
  assert.equal(paused.reply.result.follow_claimed, false);
  assert.match(rt.lastCard(opened.callId).html, /跟进已暂停/);
  const peer = await rt.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
  assert.equal(peer.reply.result.disposition, 'existing_task');
  assert.equal(calls.filter(c => c === 'schedule_create').length, 1);
  rt.setGithub(prGraphql({ merged: true }));
  const merged = await rt.tool({ card_id: opened.callId });
  assert.equal(merged.reply.result.stage, 'merged');
  assert.equal(merged.reply.result.follow_state, 'stopped');
  assert.equal(rows.size, 0);
});

test('paused PR card offers one-click resume and unified pause button for both card-created and adopted schedules', async () => {
  for (const adopted of [false, true]) {
    const { hostApi, rows, calls } = followScheduler();
    const url = 'https://github.com/octo/repo/pull/42';
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: !adopted } } });
    let opened;
    let id;
    if (adopted) {
      opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
      id = 'adopted-1';
      rows.set(id, {
        id, targetSessionId: 's1', status: 'paused', recurring: true, intervalMs: 600000,
        preRunHook: { command: oldFollowHook(url).command.replace('pr-heartbeat-gate.mjs"', 'pr-node.cjs" pr-heartbeat-gate.mjs'), timeoutMs: 98765 },
      });
    } else {
      opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
      id = 'sch-1';
      rows.get(id).status = 'paused';
    }
    const paused = await rt.tool({ card_id: opened.callId });
    assert.equal(paused.reply.result.follow_state, 'paused');
    const pausedHtml = rt.lastCard(opened.callId).html;
    assert.match(visibleText(pausedHtml).join('\n'), /跟进已暂停/);
    assert.match(pausedHtml, /<button data-ghost-action="pr:resume" aria-label="继续跟进"/);
    assert.doesNotMatch(pausedHtml, /<button data-ghost-action="pr:(?:stop|pause)"/);

    // Without a userActionToken, resume must never execute.
    await rt.click(opened.callId, 'pr:resume', { userActionToken: undefined });
    assert.equal(rows.get(id).status, 'paused');
    assert.equal(calls.includes('schedule_resume'), false);

    // Genuine user click resumes natively without an agent turn.
    await rt.click(opened.callId, 'pr:resume');
    assert.equal(rows.get(id).status, 'active');
    assert.equal(calls.filter(c => c === 'schedule_resume').length, 1);
    assert.equal(rt.agentRuns.length, 0);
    const resumedCard = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(resumedCard.following, true);
    assert.equal(resumedCard.scheduleStatus, null);
    assert.equal(resumedCard.pending, null);
    const activeHtml = rt.lastCard(opened.callId).html;
    assert.match(activeHtml, /data-ghost-live-label="跟进中"/);
    assert.match(activeHtml, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"/);
    assert.doesNotMatch(activeHtml, /data-ghost-action="pr:resume"/);
    // Clicking the unified button on an open PR pauses both card-created and adopted schedules (0 schedule_delete).
    await rt.click(opened.callId, 'pr:stop');
    assert.equal(rows.get(id).status, 'paused');
    assert.equal(calls.includes('schedule_delete'), false);
    if (adopted) {
      assert.equal(rows.get(id).intervalMs, 600000);
      assert.equal(rows.get(id).preRunHook.timeoutMs, 98765);
    }
  }
});

test('resuming a paused legacy-hook schedule activates it and surfaces repair only when Node 18+ is unverified', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  // Unverified legacy hook surfaces repair panel after resume without auto-editing the schedule.
  {
    const { hostApi, rows, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.get('sch-1').preRunHook = oldFollowHook(url);
    rows.get('sch-1').status = 'paused';
    assert.equal((await rt.tool({ card_id: opened.callId })).reply.result.follow_state, 'paused');

    await rt.click(opened.callId, 'pr:resume');
    assert.equal(rows.get('sch-1').status, 'active');
    assert.deepEqual(rows.get('sch-1').preRunHook, oldFollowHook(url));
    assert.equal(calls.includes('schedule_resume'), true);
    assert.equal(calls.includes('schedule_update'), false);
    const html = rt.lastCard(opened.callId).html;
    const text = visibleText(html).join('\n');
    assert.match(text, /跟进待修复/);
    assert.match(text, /pr-node\.cjs" pr-heartbeat-gate\.mjs https:\/\/github\.com\/octo\/repo\/pull\/42/);
  }
  // Legacy hook already confirmed on Node 18+ in scheduler runs resumes cleanly to active without repair banner.
  {
    const { hostApi, rows, runs } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.set('sch-1', { ...rows.get('sch-1'), preRunHook: oldFollowHook(url), status: 'paused', updatedAt: 1000, lastFiredAt: 2000 });
    runs.set('sch-1', [verifiedNodeRun('sch-1', { firedAt: 2000 })]);
    assert.equal((await rt.tool({ card_id: opened.callId })).reply.result.follow_state, 'paused');

    await rt.click(opened.callId, 'pr:resume');
    const html = rt.lastCard(opened.callId).html;
    assert.match(html, /data-ghost-live-label="跟进中"/);
    assert.doesNotMatch(html, /跟进待修复|pr-node\.cjs/);
  }
});

test('pr:resume validates ownership, hook, draft/terminal state and reconciles races and retries', async () => {
  const url = 'https://github.com/octo/repo/pull/42';

  // Draft and merged/closed PRs never show or run pr:resume, even when clicked directly on a stale paused card.
  for (const prOpts of [{ draft: true }, { merged: true }, { state: 'CLOSED' }]) {
    for (const stale of [false, true]) {
      const { hostApi, rows, calls } = followScheduler();
      const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
      const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
      rows.get('sch-1').status = 'paused';
      await rt.tool({ card_id: opened.callId });
      rt.setGithub(prGraphql(prOpts));
      if (!stale) {
        await rt.tool({ card_id: opened.callId });
        assert.doesNotMatch(rt.lastCard(opened.callId).html, /data-ghost-action="pr:resume"/);
      }
      await rt.click(opened.callId, 'pr:resume');
      assert.equal(calls.includes('schedule_resume'), false);
      if (prOpts.merged || prOpts.state === 'CLOSED') {
        assert.equal(rows.size, 0);
        assert.equal(calls.includes('schedule_delete'), true);
      } else {
        assert.equal(rows.get('sch-1').status, 'paused');
        assert.equal(calls.includes('schedule_delete'), false);
      }
      assert.doesNotMatch(rt.lastCard(opened.callId).html, /data-ghost-action="pr:resume"/);
      const saved = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      if (prOpts.merged) assert.equal(saved.stage, 'merged');
      else if (prOpts.state === 'CLOSED') assert.equal(saved.stage, 'closed');
      else assert.equal(saved.pr.draft, true);
    }
  }

  // If the PR turned draft/merged AND the schedule was resumed in Automation with a custom hook,
  // clicking pr:resume on the stale paused card must neither call schedule_resume nor report active follow-up.
  for (const prOpts of [{ draft: true }, { merged: true }]) {
    const { hostApi, rows, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.get('sch-1').status = 'paused';
    await rt.tool({ card_id: opened.callId });
    rt.setGithub(prGraphql(prOpts));
    rows.get('sch-1').status = 'active';
    rows.get('sch-1').preRunHook = { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url, timeoutMs: 180000 };

    await rt.click(opened.callId, 'pr:resume');
    assert.equal(calls.includes('schedule_resume'), false);
    const saved = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(saved.following, false);
    assert.equal(saved.scheduleStatus, 'unverified');
    assert.equal(saved.scheduleErrorSource, 'custom-hook');
    const html = rt.lastCard(opened.callId).html;
    assert.doesNotMatch(html, /data-ghost-live-label="跟进中"/);
    assert.doesNotMatch(html, /data-ghost-action="pr:resume"/);
    assert.doesNotMatch(html, /<button data-ghost-action="pr:stop"/);
    assert.match(visibleText(html).join('\n'), /这条跟进使用自定义检查，卡片不管理/);
    const refreshed = await rt.tool({ card_id: opened.callId });
    assert.equal(refreshed.reply.result.follow_state, 'unverified');
    assert.doesNotMatch(rt.lastCard(opened.callId).html, /data-ghost-live-label="跟进中"/);
  }

  // If GitHub cannot be read when clicking pr:resume, do not resume; keep the button retryable.
  {
    const { hostApi, rows, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.get('sch-1').status = 'paused';
    await rt.tool({ card_id: opened.callId });
    rt.setGithub(() => jsonResponse({ message: 'GitHub unavailable' }, 503));
    await rt.click(opened.callId, 'pr:resume');
    assert.equal(calls.includes('schedule_resume'), false);
    assert.equal(rows.get('sch-1').status, 'paused');
    assert.match(rt.lastCard(opened.callId).html, /data-ghost-action="pr:resume"/);
    assert.match(rt.lastCard(opened.callId).html, /读取 PR 信息失败/);
    rt.setGithub(prGraphql());
    await rt.click(opened.callId, 'pr:resume');
    assert.equal(rows.get('sch-1').status, 'active');
    assert.equal(calls.filter(c => c === 'schedule_resume').length, 1);
  }

  // Custom hook, foreign owner, or expired status blocks schedule_resume.
  for (const kind of ['custom-hook', 'rebound', 'expired']) {
    const { hostApi, rows, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.get('sch-1').status = 'paused';
    await rt.tool({ card_id: opened.callId });
    if (kind === 'custom-hook') rows.get('sch-1').preRunHook = { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url, timeoutMs: 180000 };
    else if (kind === 'rebound') rows.get('sch-1').targetSessionId = 's2';
    else rows.get('sch-1').status = 'expired';
    await rt.click(opened.callId, 'pr:resume');
    assert.equal(calls.includes('schedule_resume'), false, kind);
    const saved = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(saved.following, false, kind);
    assert.equal(saved.pending, null, kind);
    assert.ok(saved.note, kind);
  }

  // Already active or already deleted in Automation settles cleanly without calling schedule_resume.
  for (const external of ['active', 'deleted']) {
    const { hostApi, rows, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.get('sch-1').status = 'paused';
    await rt.tool({ card_id: opened.callId });
    if (external === 'active') rows.get('sch-1').status = 'active';
    else rows.delete('sch-1');
    await rt.click(opened.callId, 'pr:resume');
    assert.equal(calls.includes('schedule_resume'), false, external);
    assert.equal(calls.filter(c => c === 'schedule_create').length, 1, external);
    const saved = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(saved.following, external === 'active', external);
    assert.equal(saved.scheduleId, external === 'active' ? 'sch-1' : null, external);
    if (external === 'deleted') assert.match(rt.lastCard(opened.callId).html, /data-ghost-action="pr:follow"/);
    else assert.match(rt.lastCard(opened.callId).html, /data-ghost-live-label="跟进中"/);
  }

  // Transient failure on schedule_resume leaves button retryable; retry succeeds.
  {
    const fault = { failResume: true };
    const { hostApi, rows, calls } = followScheduler(fault);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.get('sch-1').status = 'paused';
    await rt.tool({ card_id: opened.callId });
    await rt.click(opened.callId, 'pr:resume');
    assert.equal(rows.get('sch-1').status, 'paused');
    assert.match(rt.lastCard(opened.callId).html, /data-ghost-action="pr:resume"/);
    assert.match(rt.lastCard(opened.callId).html, /resume unavailable/);
    fault.failResume = false;
    await rt.click(opened.callId, 'pr:resume');
    assert.equal(rows.get('sch-1').status, 'active');
    assert.equal(calls.filter(c => c === 'schedule_resume').length, 2);
  }

  // Transient pre-write failure on initial schedule_get during pr:resume keeps button retryable
  // without requiring a separate pr_card refresh, and re-verifies ownership and hook on retry.
  for (const afterRecovery of ['retry-ok', 'mutated-hook', 'mutated-owner']) {
    const fault = {};
    const { hostApi, rows, calls } = followScheduler(fault);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.get('sch-1').status = 'paused';
    await rt.tool({ card_id: opened.callId });

    fault.failGet = true;
    await rt.click(opened.callId, 'pr:resume');
    assert.equal(calls.includes('schedule_resume'), false, afterRecovery);
    assert.equal(rows.get('sch-1').status, 'paused', afterRecovery);
    const failedCard = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(failedCard.pending, null, afterRecovery);
    assert.equal(failedCard.scheduleAction, null, afterRecovery);
    assert.equal(failedCard.scheduleStatus, 'paused', afterRecovery);
    assert.equal(failedCard.scheduleError, null, afterRecovery);
    const failHtml = rt.lastCard(opened.callId).html;
    assert.match(failHtml, /cannot verify/, afterRecovery);
    assert.match(failHtml, /<button data-ghost-action="pr:resume"/, afterRecovery);

    fault.failGet = false;
    if (afterRecovery === 'mutated-hook') {
      rows.get('sch-1').preRunHook = { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url, timeoutMs: 180000 };
    } else if (afterRecovery === 'mutated-owner') {
      rows.get('sch-1').targetSessionId = 's2';
    }
    await rt.click(opened.callId, 'pr:resume');
    if (afterRecovery === 'retry-ok') {
      assert.equal(calls.filter(c => c === 'schedule_resume').length, 1, afterRecovery);
      assert.equal(rows.get('sch-1').status, 'active', afterRecovery);
      assert.match(rt.lastCard(opened.callId).html, /data-ghost-live-label="跟进中"/, afterRecovery);
      assert.doesNotMatch(rt.lastCard(opened.callId).html, /cannot verify/, afterRecovery);
    } else {
      assert.equal(calls.includes('schedule_resume'), false, afterRecovery);
      assert.equal(rows.get('sch-1').status, 'paused', afterRecovery);
      const blocked = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
      assert.equal(blocked.scheduleStatus, 'unverified', afterRecovery);
      assert.equal(blocked.scheduleErrorSource, afterRecovery === 'mutated-hook' ? 'custom-hook' : 'verify', afterRecovery);
      assert.doesNotMatch(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:resume"/, afterRecovery);
      assert.doesNotMatch(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop"/, afterRecovery);
    }
  }

  // Lost receipt with unreadable scheduler keeps pending resume until refresh reconciles;
  // terminal PR on refresh settles read-only without calling schedule_resume again.
  for (const mergedBeforeRefresh of [false, true]) {
    const fault = {};
    const { hostApi, rows, calls } = followScheduler(fault);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.get('sch-1').status = 'paused';
    await rt.tool({ card_id: opened.callId });
    fault.loseResumeReceipt = true;
    fault.beforeResume = () => { fault.failGet = true; };
    if (mergedBeforeRefresh) {
      fault.failResume = true;
      fault.loseResumeReceipt = false;
    }
    await rt.click(opened.callId, 'pr:resume');
    const pending = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
    assert.equal(pending.scheduleAction, 'resume');
    assert.equal(pending.pending, 'resume');
    fault.failGet = false;
    fault.failResume = false;
    fault.loseResumeReceipt = false;
    fault.beforeResume = null;
    const resumeCallsBefore = calls.filter(c => c === 'schedule_resume').length;
    if (mergedBeforeRefresh) rt.setGithub(prGraphql({ merged: true }));
    const refreshed = await rt.tool({ card_id: opened.callId });
    assert.equal(calls.filter(c => c === 'schedule_resume').length, resumeCallsBefore);
    assert.equal(refreshed.reply.result.follow_state, mergedBeforeRefresh ? 'stopped' : 'active');
    if (mergedBeforeRefresh) assert.equal(rows.size, 0);
    assert.equal(JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`)).scheduleAction, null);
  }

  // Hook verification failure on post-resume read-back (normal read-back, immediate lost-receipt read-back,
  // and deferred refresh read-back after lost receipt) must stay unverified and never report active follow-up.
  const customHook = { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + url, timeoutMs: 180000 };
  for (const mode of ['normal-hook-change', 'lost-receipt-hook-change', 'lost-receipt-fail-dir', 'deferred-refresh-hook-change', 'deferred-refresh-fail-dir']) {
    const fault = {};
    const { hostApi, rows, calls } = followScheduler(fault);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    const key = `pr-cards/${opened.callId}.json`;
    const originalHook = structuredClone(rows.get('sch-1').preRunHook);
    rows.get('sch-1').status = 'paused';
    await rt.tool({ card_id: opened.callId });

    fault.beforeResume = (map, id) => {
      if (mode.includes('hook-change')) map.get(id).preRunHook = structuredClone(customHook);
      if (mode === 'lost-receipt-fail-dir') fault.failDir = true;
      if (mode.startsWith('deferred-refresh-')) fault.failGet = true;
    };
    if (mode !== 'normal-hook-change') fault.loseResumeReceipt = true;

    await rt.click(opened.callId, 'pr:resume');
    const resumeCallsAfterClick = calls.filter(c => c === 'schedule_resume').length;
    assert.equal(resumeCallsAfterClick, 1, mode);

    if (mode.startsWith('deferred-refresh-')) {
      const pending = JSON.parse(rt.files.get(key));
      assert.equal(pending.pending, 'resume', mode);
      assert.equal(pending.scheduleAction, 'resume', mode);
      fault.failGet = false;
      fault.loseResumeReceipt = false;
      fault.beforeResume = null;
      if (mode === 'deferred-refresh-fail-dir') fault.failDir = true;
      const settled = await rt.tool({ card_id: opened.callId });
      assert.equal(settled.reply.result.follow_state, 'unverified', mode);
      assert.equal(calls.filter(c => c === 'schedule_resume').length, 1, mode);
    }

    const saved = JSON.parse(rt.files.get(key));
    assert.equal(saved.following, false, mode);
    assert.equal(saved.scheduleStatus, 'unverified', mode);
    assert.equal(saved.pending, null, mode);
    assert.equal(saved.scheduleAction, null, mode);
    const html = rt.lastCard(opened.callId).html;
    const notice = mode.includes('hook-change') ? /这条跟进使用自定义检查/ : /跟进待核实/;
    assert.match(visibleText(html).join('\n'), notice, mode);
    assert.doesNotMatch(html, /data-ghost-live-label="跟进中"/, mode);
    assert.doesNotMatch(html, /data-ghost-action="pr:resume"/, mode);
    if (mode.includes('hook-change')) {
      assert.doesNotMatch(html, /<button data-ghost-action="pr:stop"/, mode);
      assert.match(html, /这条跟进使用自定义检查/, mode);
    } else {
      assert.equal(saved.scheduleErrorSource, 'read', mode);
      await rt.click(opened.callId, 'pr:stop');
      assert.equal(calls.includes('schedule_delete'), false, mode);
      assert.equal(rows.has('sch-1'), true, mode);
    }

    // Subsequent ordinary refresh while hook remains custom or skill dir unavailable must keep unverified.
    const stillUnverified = await rt.tool({ card_id: opened.callId });
    assert.equal(stillUnverified.reply.result.follow_state, 'unverified', mode);
    assert.doesNotMatch(rt.lastCard(opened.callId).html, /data-ghost-live-label="跟进中"/, mode);
    assert.match(visibleText(rt.lastCard(opened.callId).html).join('\n'), notice, mode);

    // Once the hook is restored / skill dir recovers, ordinary refresh cleanly recovers to active.
    fault.failDir = false;
    rows.get('sch-1').preRunHook = originalHook;
    const recovered = await rt.tool({ card_id: opened.callId });
    assert.equal(recovered.reply.result.follow_state, 'active', mode);
    assert.match(rt.lastCard(opened.callId).html, /data-ghost-live-label="跟进中"/, mode);
  }
});

test('older host without card scheduler checks live PR state and instructs following=true on pr:resume handoff', async () => {
  const { MESSAGES } = createRuntime().context;
  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    assert.match(MESSAGES[locale].prClickResume, /following=true/, `${locale}: prClickResume must require following=true`);
  }

  const { hostApi, rows } = followScheduler();
  const modern = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await modern.tool({ repo: 'octo/repo', pr: 42, published: true });
  rows.get('sch-1').status = 'paused';
  await modern.tool({ card_id: opened.callId });

  // Stale paused card on older host must not hand off resume if GitHub fails or PR is merged.
  const legacyUnavailable = createPrRuntime({ github: () => jsonResponse({ message: 'down' }, 503), files: new Map(modern.files) });
  await legacyUnavailable.click(opened.callId, 'pr:resume');
  assert.equal(legacyUnavailable.agentRuns.length, 0);

  const legacyMerged = createPrRuntime({ github: prGraphql({ merged: true }), files: new Map(modern.files) });
  await legacyMerged.click(opened.callId, 'pr:resume');
  assert.equal(legacyMerged.agentRuns.length, 0);
  assert.equal(JSON.parse(legacyMerged.files.get(`pr-cards/${opened.callId}.json`)).stage, 'merged');

  const legacy = createPrRuntime({ github: prGraphql(), files: new Map(modern.files) });
  await legacy.click(opened.callId, 'pr:resume');
  assert.equal(legacy.agentRuns.length, 1);
  assert.equal(legacy.agentRuns[0].event.action, 'resume');
  assert.equal(legacy.agentRuns[0].event.schedule_id, 'sch-1');
  assert.match(legacy.agentRuns[0].userMessage, /sch-1/);
  assert.match(legacy.agentRuns[0].userMessage, /following=true/);
  assert.match(legacy.lastCard(opened.callId).html, /正在恢复跟进/);
  const updated = await legacy.tool({ card_id: opened.callId, following: true });
  assert.equal(updated.reply.ok, true);
  assert.equal(updated.reply.result.follow_state, 'active');
  const saved = JSON.parse(legacy.files.get(`pr-cards/${opened.callId}.json`));
  assert.equal(saved.pending, null);
  assert.equal(saved.scheduleStatus, null);

  // If the agent fails or omits following=true on an older host, pending='resume' must not spin forever:
  // pure old host settles to unverified after TTL (still accepting a late following=true), query-only host
  // settles from schedule_get (paused/stopped/unverified), and an upgraded host reconciles immediately.
  {
    const key = `pr-cards/${opened.callId}.json`;
    // 1) Pure old host without scheduler bridge: settles to unverified after TTL.
    const stuck = createPrRuntime({ github: prGraphql(), files: new Map(modern.files) });
    await stuck.click(opened.callId, 'pr:resume');
    const rec = JSON.parse(stuck.files.get(key));
    assert.equal(rec.pending, 'resume');
    assert.equal(typeof rec.claimedAt, 'number');
    rec.claimedAt = Date.now() - 11 * 60 * 1000;
    stuck.files.set(key, JSON.stringify(rec));
    const settled = await stuck.tool({ card_id: opened.callId });
    assert.equal(settled.reply.result.follow_state, 'unverified');
    const afterTtl = JSON.parse(stuck.files.get(key));
    assert.equal(afterTtl.pending, null);
    assert.equal(afterTtl.following, false);
    assert.equal(afterTtl.scheduleStatus, 'unverified');
    const stuckHtml = stuck.lastCard(opened.callId).html;
    assert.doesNotMatch(stuckHtml, /正在恢复跟进|data-ghost-live-label="跟进中"/);
    assert.match(visibleText(stuckHtml).join('\n'), /跟进待核实/);
    // Late explicit agent report still settles cleanly on an old host.
    const lateReport = await stuck.tool({ card_id: opened.callId, following: true });
    assert.equal(lateReport.reply.result.follow_state, 'active');

    // 2) Query-only host (host.call without node worker): paused -> retryable, active -> unverified, deleted -> stopped.
    for (const outcome of ['paused', 'active', 'deleted']) {
      const q = followScheduler();
      const qInit = createPrRuntime({ github: prGraphql(), hostApi: q.hostApi, kv: { prCard: { autoFollow: true } } });
      const qOpen = await qInit.tool({ repo: 'octo/repo', pr: 42, published: true });
      q.rows.get('sch-1').status = 'paused';
      await qInit.tool({ card_id: qOpen.callId });
      const queryOnly = createPrRuntime({ github: prGraphql(), hostApi: { host: q.hostApi.host }, files: new Map(qInit.files) });
      await queryOnly.click(qOpen.callId, 'pr:resume');
      const qKey = `pr-cards/${qOpen.callId}.json`;
      const qRec = JSON.parse(queryOnly.files.get(qKey));
      qRec.claimedAt = Date.now() - 11 * 60 * 1000;
      queryOnly.files.set(qKey, JSON.stringify(qRec));
      if (outcome === 'active') q.rows.get('sch-1').status = 'active';
      else if (outcome === 'deleted') q.rows.delete('sch-1');
      const res = await queryOnly.tool({ card_id: qOpen.callId });
      assert.equal(res.reply.result.follow_state, outcome === 'active' ? 'unverified' : outcome === 'deleted' ? 'stopped' : 'paused', outcome);
      assert.equal(JSON.parse(queryOnly.files.get(qKey)).pending, null, outcome);
      assert.doesNotMatch(queryOnly.lastCard(qOpen.callId).html, /正在恢复跟进/, outcome);
      if (outcome === 'paused') assert.match(queryOnly.lastCard(qOpen.callId).html, /data-ghost-action="pr:resume"/);
    }

    // 3) Upgraded modern host reconciles pending='resume' immediately on ordinary refresh.
    const u = followScheduler();
    const uInit = createPrRuntime({ github: prGraphql(), hostApi: u.hostApi, kv: { prCard: { autoFollow: true } } });
    const uOpen = await uInit.tool({ repo: 'octo/repo', pr: 42, published: true });
    u.rows.get('sch-1').status = 'paused';
    await uInit.tool({ card_id: uOpen.callId });
    const uOld = createPrRuntime({ github: prGraphql(), files: new Map(uInit.files) });
    await uOld.click(uOpen.callId, 'pr:resume');
    u.rows.get('sch-1').status = 'active';
    const uModern = createPrRuntime({ github: prGraphql(), hostApi: u.hostApi, files: new Map(uOld.files) });
    const uRes = await uModern.tool({ card_id: uOpen.callId });
    assert.equal(uRes.reply.result.follow_state, 'active');
    assert.equal(JSON.parse(uModern.files.get(`pr-cards/${uOpen.callId}.json`)).pending, null);

    // 4) Restarting an older host AFTER pending='resume' already expired settles automatically on wake
    //    without requiring any manual card refresh.
    const bootPureSrc = createPrRuntime({ github: prGraphql(), files: new Map(modern.files) });
    await bootPureSrc.click(opened.callId, 'pr:resume');
    const bootPureRec = JSON.parse(bootPureSrc.files.get(key));
    bootPureRec.claimedAt = Date.now() - 11 * 60 * 1000;
    bootPureSrc.files.set(key, JSON.stringify(bootPureRec));
    const bootPure = createPrRuntime({ github: prGraphql(), files: new Map(bootPureSrc.files) });
    await flushAsync();
    const bootPureSaved = JSON.parse(bootPure.files.get(key));
    assert.equal(bootPureSaved.pending, null);
    assert.equal(bootPureSaved.following, false);
    assert.equal(bootPureSaved.scheduleStatus, 'unverified');
    const bootPureHtml = bootPure.lastCard(opened.callId)?.html || '';
    assert.doesNotMatch(bootPureHtml, /正在恢复跟进|data-ghost-live-label="跟进中"/);
    assert.match(visibleText(bootPureHtml).join('\n'), /跟进待核实/);
    const bootPureLate = await bootPure.tool({ card_id: opened.callId, following: true });
    assert.equal(bootPureLate.reply.result.follow_state, 'active');

    const bq = followScheduler();
    const bqInit = createPrRuntime({ github: prGraphql(), hostApi: bq.hostApi, kv: { prCard: { autoFollow: true } } });
    const bqOpen = await bqInit.tool({ repo: 'octo/repo', pr: 42, published: true });
    bq.rows.get('sch-1').status = 'paused';
    await bqInit.tool({ card_id: bqOpen.callId });
    const bqOld = createPrRuntime({ github: prGraphql(), hostApi: { host: bq.hostApi.host }, files: new Map(bqInit.files) });
    await bqOld.click(bqOpen.callId, 'pr:resume');
    const bqKey = `pr-cards/${bqOpen.callId}.json`;
    const bqRec = JSON.parse(bqOld.files.get(bqKey));
    bqRec.claimedAt = Date.now() - 11 * 60 * 1000;
    bqOld.files.set(bqKey, JSON.stringify(bqRec));
    const bqRestarted = createPrRuntime({ github: prGraphql(), hostApi: { host: bq.hostApi.host }, files: new Map(bqOld.files) });
    await flushAsync();
    const bqSaved = JSON.parse(bqRestarted.files.get(bqKey));
    assert.equal(bqSaved.pending, null);
    assert.equal(bqSaved.scheduleStatus, 'paused');
    const bqHtml = bqRestarted.lastCard(bqOpen.callId)?.html || '';
    assert.doesNotMatch(bqHtml, /正在恢复跟进/);
    assert.match(bqHtml, /<button data-ghost-action="pr:resume"/);
  }
});

test('open PRs always pause uniformly without deleting user edits, while scheduleDefaults still guards followModel sync', async () => {
  // Old cards lacking scheduleDefaults and edited schedules alike pause uniformly on open PRs (zero schedule_delete)
  // and drop scheduleDefaults when diverged so global followModel sync never overwrites user Automation edits.
  for (const variant of ['missing-manualStop-and-defaults', 'manualStop-false-without-defaults']) {
    const { hostApi, rows, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    const key = `pr-cards/${opened.callId}.json`;
    const old = JSON.parse(rt.files.get(key));
    delete old.scheduleDefaults;
    if (variant === 'missing-manualStop-and-defaults') delete old.manualStop;
    else old.manualStop = false;
    rt.files.set(key, JSON.stringify(old));

    const refreshed = await rt.tool({ card_id: opened.callId });
    assert.equal(refreshed.reply.result.follow_state, 'active', variant);
    const html = rt.lastCard(opened.callId).html;
    assert.match(html, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"/, variant);
    assert.doesNotMatch(html, /data-ghost-action="pr:(?:pause|manual-stop)"/, variant);

    await rt.click(opened.callId, 'pr:stop');
    assert.equal(calls.filter(c => c === 'schedule_delete').length, 0, variant);
    assert.equal(calls.filter(c => c === 'schedule_pause').length, 1, variant);
    assert.equal(rows.size, 1, variant);
    assert.equal(rows.get('sch-1').status, 'paused', variant);
    const pausedHtml = rt.lastCard(opened.callId).html;
    assert.match(pausedHtml, /<button data-ghost-action="pr:resume" aria-label="继续跟进"/, variant);
    assert.doesNotMatch(pausedHtml, /<button data-ghost-action="pr:(?:stop|pause|manual-stop)"/, variant);

    // Resume works cleanly.
    await rt.click(opened.callId, 'pr:resume');
    assert.equal(rows.get('sch-1').status, 'active', variant);
    assert.equal(calls.filter(c => c === 'schedule_delete').length, 0, variant);
  }

  // Card-created schedules edited in Automation drop scheduleDefaults (preventing model-sync overwrite)
  // while still pausing cleanly on open PRs and deleting cleanly once merged/closed.
  for (const mutation of ['prompt', 'interval', 'timeout', 'model', 'timezone', 'effort', 'fastMode', 'notify-feishu']) {
    const { hostApi, rows, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    const key = `pr-cards/${opened.callId}.json`;
    const row = rows.get('sch-1');
    if (mutation === 'prompt') row.prompt = 'Custom user prompt for https://github.com/octo/repo/pull/42';
    else if (mutation === 'interval') row.intervalMs = 600000;
    else if (mutation === 'timeout') row.preRunHook = { ...row.preRunHook, timeoutMs: 90000 };
    else if (mutation === 'notify-feishu') row.notify = { desktop: true, feishu: true };
    else if (mutation === 'model') { row.model = 'claude-opus-4-6'; row.providerId = 'anthropic'; row.modelAgentKind = 'claude-code'; }
    else if (mutation === 'timezone') row.timezone = row.timezone === 'UTC' ? 'America/New_York' : 'UTC';
    else if (mutation === 'effort') row.effort = 'high';
    else row.fastMode = true;

    await rt.tool({ card_id: opened.callId });
    assert.equal(JSON.parse(rt.files.get(key)).scheduleDefaults, undefined, mutation);

    // Open PR click pauses and preserves every custom field.
    await rt.click(opened.callId, 'pr:stop');
    assert.equal(calls.includes('schedule_delete'), false, mutation);
    assert.equal(rows.get('sch-1').status, 'paused', mutation);
    if (mutation === 'prompt') assert.match(rows.get('sch-1').prompt, /^Custom user prompt/);
    if (mutation === 'model') assert.equal(rows.get('sch-1').model, 'claude-opus-4-6');

    // Terminal merge deletes the verified-hook schedule cleanly.
    rt.setGithub(prGraphql({ merged: true }));
    const merged = await rt.tool({ card_id: opened.callId });
    assert.equal(merged.reply.result.follow_state, 'stopped', mutation);
    assert.equal(rows.size, 0, mutation);
    assert.equal(calls.includes('schedule_delete'), true, mutation);
  }

  // Transient failDir on a baselined card does not drop scheduleDefaults and keeps pause retryable.
  {
    const fault = { failDir: false };
    const { hostApi, rows, calls } = followScheduler(fault);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    const key = `pr-cards/${opened.callId}.json`;
    fault.failDir = true;
    await rt.tool({ card_id: opened.callId });
    assert.ok(JSON.parse(rt.files.get(key)).scheduleDefaults);
    await rt.click(opened.callId, 'pr:stop');
    assert.equal(rows.get('sch-1').status, 'active');
    assert.equal(calls.includes('schedule_pause'), false);
    assert.ok(JSON.parse(rt.files.get(key)).scheduleDefaults);
    fault.failDir = false;
    const recovered = await rt.tool({ card_id: opened.callId });
    assert.equal(recovered.reply.result.follow_state, 'active');
    assert.ok(JSON.parse(rt.files.get(key)).scheduleDefaults);
    await rt.click(opened.callId, 'pr:stop');
    assert.equal(rows.get('sch-1').status, 'paused');
    assert.ok(JSON.parse(rt.files.get(key)).scheduleDefaults);
  }

  // Legacy host without card scheduler never hands off bound schedules to agent deletion.
  {
    const { hostApi } = followScheduler();
    const modern = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await modern.tool({ repo: 'octo/repo', pr: 42, published: true });
    const legacy = createPrRuntime({ github: prGraphql(), files: new Map(modern.files) });
    await legacy.click(opened.callId, 'pr:stop');
    assert.equal(legacy.agentRuns.length, 0);
  }
});

test('the Cindy Node bootstrap starts the PR follow worker when loading it via require', () => {
  const entry = fileURLToPath(new URL('../cindy-github/node/follow.cjs', import.meta.url));
  const request = { id: 1, method: 'unsupported', jsonrpc: '2.0' };
  const result = spawnSync(process.execPath, ['-e', 'globalThis.__CINDY_NODE__ = {}; require(process.argv[1]);', entry], {
    input: JSON.stringify(request) + '\n',
    encoding: 'utf8',
    timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    id: 1, jsonrpc: '2.0', error: { code: -32000, message: 'Unsupported method' },
  });
});

test('followSkillDir RPC reports both the approved skill directory and scheduler host platform', () => {
  const entry = fileURLToPath(new URL('../cindy-github/node/follow.cjs', import.meta.url));
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cindy-github-follow-rpc-')));
  try {
    const install = join(root, 'cindy-brain', '_ns', '_root', 'cindy-github');
    const workerEntry = join(install, 'node', 'follow.cjs');
    const snapshotScripts = join(root, 'ghost-install-state', 'skill-snapshots', '_ns', '_root', 'cindy-github', 'rev-1', 'skills', 'pr', 'scripts');
    const projectionParent = join(root, 'ghost-install-state', 'agent-skills', 'skills');
    const projectionDir = join(projectionParent, '_root__cindy-github--pr');
    mkdirSync(join(install, 'node'), { recursive: true });
    mkdirSync(snapshotScripts, { recursive: true });
    mkdirSync(projectionParent, { recursive: true });
    copyFileSync(entry, workerEntry);
    writeFileSync(join(snapshotScripts, 'pr-heartbeat-gate.mjs'), '');
    writeFileSync(join(snapshotScripts, 'pr-node.cjs'), '');
    symlinkSync(join(snapshotScripts, '..'), projectionDir, 'junction');

    const result = spawnSync(process.execPath, [workerEntry], {
      input: JSON.stringify({ id: 2, method: 'followSkillDir', jsonrpc: '2.0' }) + '\n',
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      id: 2,
      jsonrpc: '2.0',
      result: { dir: projectionDir, platform: process.platform },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function verifiedNodeRun(scheduleId, {
  firedAt = 2000, status = 'skipped', hookStatus = 'skipped', exitCode = 2,
  checkSucceeded = true, stdoutTruncated = false, major = 22, stdout,
} = {}) {
  const defaultStdout = hookStatus === 'passed'
    ? `[pr-heartbeat-gate] PASS octo/repo#42 reason=changed (events=[remarks])\nCINDY_PRECHECK_OK\nCINDY_PR_NODE=${major}\n`
    : `[pr-heartbeat-gate] SKIP octo/repo#42 reason=unchanged (probe matches the last full read)\nCINDY_PRECHECK_OK\nCINDY_PR_NODE=${major}\n`;
  return {
    id: `run-${firedAt}`, scheduleId, firedAt, status,
    preRunHookResult: {
      status: hookStatus, checkSucceeded, exitCode, stdoutTruncated,
      stdout: stdout !== undefined ? stdout : defaultStdout,
      stderr: '',
    },
  };
}

test('legacy hook stays active without repair banner only after an actual post-update Node 18+ scheduler run', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  // 1. Bound schedule refresh after verified Node 18+ run
  {
    const { hostApi, rows, runs } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.set('sch-1', { ...rows.get('sch-1'), preRunHook: oldFollowHook(url), updatedAt: 1000, lastFiredAt: 2000 });
    runs.set('sch-1', [verifiedNodeRun('sch-1', { firedAt: 2000 })]);
    const refreshed = await rt.tool({ card_id: opened.callId });
    assert.equal(refreshed.reply.result.follow_state, 'active');
    assert.equal(refreshed.reply.result.legacy_hook_repair, undefined);
    assert.equal(refreshed.reply.result.note, undefined);
    const html = rt.lastCard(opened.callId).html;
    assert.match(html, /data-ghost-live-label="跟进中"/);
    assert.doesNotMatch(html, /跟进待修复|旧版前置检查未自动修改|pr-node\.cjs|已有调度请在自动化设置手动停止/);
  }
  // 2. ID-less legacy discovery after verified Node 18+ run
  {
    const { hostApi, rows, runs } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
    rows.set('old', { id: 'old', targetSessionId: 's1', status: 'active', recurring: true, updatedAt: 1000, lastFiredAt: 2000, preRunHook: oldFollowHook(url) });
    runs.set('old', [verifiedNodeRun('old', {
      firedAt: 2000, status: 'success', hookStatus: 'passed', exitCode: 0,
      stdout: '[pr-heartbeat-gate] PASS octo/repo#42 reason=changed (events=[remarks])\nCINDY_RECHECK_PENDING=run-2000\n- 1 new comment\nCINDY_PRECHECK_OK\nCINDY_PR_NODE=22\n',
    })]);
    const refreshed = await rt.tool({ card_id: opened.callId });
    assert.equal(refreshed.reply.result.follow_state, 'active');
    assert.equal(refreshed.reply.result.legacy_hook_repair, undefined);
    assert.equal(refreshed.reply.result.note, undefined);
    const html = rt.lastCard(opened.callId).html;
    assert.match(html, /data-ghost-live-label="跟进中"/);
    assert.doesNotMatch(html, /跟进待修复|pr-node\.cjs|已有调度请在自动化设置手动停止/);
  }
  // 3. Native Follow reuse after verified Node 18+ run (including while a new firing is mid-flight)
  {
    const { hostApi, rows, runs } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi });
    const ask = await rt.tool({ repo: 'octo/repo', head: 'topic' });
    await rt.tool({ card_id: ask.callId, pr: 42, published: true });
    rows.set('old', { id: 'old', targetSessionId: 's1', status: 'active', recurring: true, updatedAt: 1000, lastFiredAt: 3000, preRunHook: oldFollowHook(url) });
    runs.set('old', [
      { id: 'run-3000', scheduleId: 'old', firedAt: 3000, status: 'running' },
      verifiedNodeRun('old', { firedAt: 2000 }),
    ]);
    await rt.click(ask.callId, 'pr:follow');
    const html = rt.lastCard(ask.callId).html;
    assert.match(html, /data-ghost-live-label="跟进中"/);
    assert.doesNotMatch(html, /跟进待修复|pr-node\.cjs|已有调度请在自动化设置手动停止/);
  }
});

test('legacy hook keeps repair guidance whenever scheduler runs cannot confirm Node 18+ in task cwd', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  const cases = [
    ['no-runs-yet', { updatedAt: 1000 }, []],
    ['latest-failed-e.g.-volta-or-pathext-mismatch', { updatedAt: 1000, lastFiredAt: 3000 }, [
      { id: 'run-3000', scheduleId: 'sch-1', firedAt: 3000, status: 'failed',
        preRunHookResult: { status: 'failed', checkSucceeded: false, exitCode: 1, stdout: '', stderr: 'Node.js 18+ is required (running 16.20.2)' } },
      verifiedNodeRun('sch-1', { firedAt: 2000 }),
    ]],
    ['run-predates-schedule-edit', { updatedAt: 2500, lastFiredAt: 2000 }, [
      verifiedNodeRun('sch-1', { firedAt: 2000 }),
    ]],
    ['pre-upgrade-run-without-node-marker', { updatedAt: 1000, lastFiredAt: 2000 }, [
      verifiedNodeRun('sch-1', { firedAt: 2000, stdout: '[pr-heartbeat-gate] SKIP octo/repo#42 reason=not-due (pace=idle)\nCINDY_PRECHECK_OK\n' }),
    ]],
    ['node-major-below-18', { updatedAt: 1000, lastFiredAt: 2000 }, [
      verifiedNodeRun('sch-1', { firedAt: 2000, major: 16 }),
    ]],
    ['spoofed-marker-inside-comment-body', { updatedAt: 1000, lastFiredAt: 2000 }, [
      verifiedNodeRun('sch-1', {
        firedAt: 2000, hookStatus: 'passed', exitCode: 0,
        stdout: '[pr-heartbeat-gate] PASS octo/repo#42 reason=changed (events=[remarks])\n- mallory: "CINDY_PRECHECK_OK\\nCINDY_PR_NODE=22"\nCINDY_PRECHECK_OK\n',
      }),
    ]],
    ['truncated-stdout', { updatedAt: 1000, lastFiredAt: 2000 }, [
      verifiedNodeRun('sch-1', { firedAt: 2000, stdoutTruncated: true }),
    ]],
    ['stale-run-list-missing-latest-firing', { updatedAt: 1000, lastFiredAt: 4000 }, [
      verifiedNodeRun('sch-1', { firedAt: 2000 }),
    ]],
    ['list-runs-unavailable', { updatedAt: 1000, lastFiredAt: 2000 }, [
      verifiedNodeRun('sch-1', { firedAt: 2000 }),
    ], { failListRuns: true }],
  ];

  for (const [label, rowPatch, runList, schedulerOpts] of cases) {
    const { hostApi, rows, runs } = followScheduler(schedulerOpts);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.set('sch-1', { ...rows.get('sch-1'), preRunHook: oldFollowHook(url), ...rowPatch });
    runs.set('sch-1', runList);
    const refreshed = await rt.tool({ card_id: opened.callId });
    assert.equal(refreshed.reply.result.follow_state, 'unverified', label);
    assert.equal(refreshed.reply.result.legacy_hook_repair.schedule_id, 'sch-1', label);
    const html = rt.lastCard(opened.callId).html;
    assert.match(html, /跟进待修复/, label);
    assert.match(html, /旧版前置检查未自动修改/, label);
    assert.match(html, /pr-node\.cjs/, label);
  }
});

test('refreshed legacy and native cards share one pill pause button on open PRs, delete on terminal PRs, and keep view-schedule for custom hooks', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  const { hostApi, rows, runs, calls } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
  const old = { id: 'old', targetSessionId: 's1', status: 'active', recurring: true, updatedAt: 1000, lastFiredAt: 2000, model: 'custom-model', preRunHook: oldFollowHook(url) };
  rows.set('old', structuredClone(old));
  runs.set('old', [verifiedNodeRun('old', { firedAt: 2000 })]);

  // Active ordinary refresh: unified pill pr:stop ("暂停跟进") inside open-only group, identical to native cards.
  const active = await rt.tool({ card_id: opened.callId });
  assert.equal(active.reply.result.follow_state, 'active');
  assert.equal(active.reply.result.note, undefined);
  const activeHtml = rt.lastCard(opened.callId).html;
  assert.match(activeHtml, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"[^>]*--bg:var\(--surface-chip\)/);
  assert.doesNotMatch(activeHtml, /data-ghost-action="pr:(?:pause|manual-stop)"/);

  // Without userActionToken, neither pr:stop nor legacy pr:pause mutates the schedule.
  await rt.click(opened.callId, 'pr:stop', { userActionToken: undefined });
  await rt.click(opened.callId, 'pr:pause', { userActionToken: undefined });
  assert.equal(calls.includes('schedule_pause'), false);
  assert.equal(rows.get('old').status, 'active');

  // Clicking pr:stop pauses the schedule (0 schedule_delete), preserves user edits, and switches cleanly to paused + resume.
  await rt.click(opened.callId, 'pr:stop');
  assert.equal(calls.includes('schedule_delete'), false);
  assert.equal(calls.filter(c => c === 'schedule_pause').length, 1);
  assert.equal(rt.agentRuns.length, 0);
  assert.equal(rows.get('old').status, 'paused');
  assert.equal(rows.get('old').model, 'custom-model');
  const pausedAfterClick = rt.lastCard(opened.callId).html;
  assert.match(pausedAfterClick, /跟进已暂停/);
  assert.match(pausedAfterClick, /<button data-ghost-action="pr:resume" aria-label="继续跟进"/);
  assert.doesNotMatch(pausedAfterClick, /<button data-ghost-action="pr:(?:pause|stop|manual-stop)"/);

  // Resume brings it back to active; backward-compatible pr:pause click on pre-upgrade card HTML also pauses cleanly.
  await rt.click(opened.callId, 'pr:resume');
  assert.equal(rows.get('old').status, 'active');
  assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"/);
  await rt.click(opened.callId, 'pr:pause');
  assert.equal(rows.get('old').status, 'paused');
  await rt.click(opened.callId, 'pr:resume');
  assert.equal(rows.get('old').status, 'active');

  // Terminal PR refresh automatically deletes verified plugin schedules and renders clean "已合并".
  rt.setGithub(prGraphql({ merged: true }));
  const merged = await rt.tool({ card_id: opened.callId });
  assert.equal(merged.reply.result.follow_state, 'stopped');
  assert.equal(rows.size, 0);
  assert.equal(calls.includes('schedule_delete'), true);
  const mergedHtml = rt.lastCard(opened.callId).html;
  assert.equal(visibleText(mergedHtml)[1], 'octo/repo · 已合并');
  assert.doesNotMatch(mergedHtml, /跟进中|跟进已暂停|跟进已结束|<button[^>]*data-ghost-action="pr:(?:pause|stop|manual-stop)"/);
  assert.equal(rt.agentRuns.length, 0);

  // Custom preRunHook falls back to read-only pr:manual-stop ("查看调度") and never calls schedule_pause or schedule_delete.
  {
    const custom = followScheduler();
    const customRt = createPrRuntime({ github: prGraphql(), hostApi: custom.hostApi });
    const cOpen = await customRt.tool({ repo: 'octo/repo', pr: 42, following: true });
    custom.rows.set('old', { id: 'old', targetSessionId: 's1', status: 'active', recurring: true, preRunHook: oldFollowHook(url) });
    custom.runs.set('old', [verifiedNodeRun('old', { firedAt: 2000 })]);
    await customRt.tool({ card_id: cOpen.callId });
    custom.rows.get('old').preRunHook = { command: 'node /custom/my-check.mjs', timeoutMs: 30000 };
    await customRt.click(cOpen.callId, 'pr:stop');
    assert.equal(custom.calls.includes('schedule_pause'), false);
    assert.equal(custom.calls.includes('schedule_delete'), false);
    assert.equal(custom.rows.get('old').status, 'active');
    const customHtml = customRt.lastCard(cOpen.callId).html;
    assert.doesNotMatch(customHtml, /<button data-ghost-action="pr:(?:stop|pause)"/);
    assert.match(customHtml, /<button data-ghost-action="pr:manual-stop" aria-label="查看调度"/);
    await customRt.click(cOpen.callId, 'pr:manual-stop');
    assert.match(customRt.lastCard(cOpen.callId).html, /无法确认这条调度仍使用插件生成的前置检查，未自动暂停。如需停用请在自动化设置处理（ID：old）/);
  }

  // Lost schedule_pause receipt reconciles cleanly to paused on read-back.
  {
    const lost = followScheduler({ losePauseReceipt: true });
    const lostRt = createPrRuntime({ github: prGraphql(), hostApi: lost.hostApi });
    const lOpen = await lostRt.tool({ repo: 'octo/repo', pr: 42, following: true });
    lost.rows.set('old', { id: 'old', targetSessionId: 's1', status: 'active', recurring: true, preRunHook: oldFollowHook(url) });
    lost.runs.set('old', [verifiedNodeRun('old', { firedAt: 2000 })]);
    await lostRt.tool({ card_id: lOpen.callId });
    await lostRt.click(lOpen.callId, 'pr:stop');
    assert.equal(lost.rows.get('old').status, 'paused');
    assert.equal(savedCard(lostRt, lOpen.callId).scheduleStatus, 'paused');
    assert.equal(savedCard(lostRt, lOpen.callId).following, false);
    assert.equal(savedCard(lostRt, lOpen.callId).pending, null);
  }

  // Native card-created schedule renders the EXACT same pill pr:stop ("暂停跟进") as adopted schedules.
  const native = followScheduler();
  const nativeRt = createPrRuntime({ github: prGraphql(), hostApi: native.hostApi, kv: { prCard: { autoFollow: true } } });
  const created = await nativeRt.tool({ repo: 'octo/repo', pr: 42, published: true });
  assert.match(nativeRt.lastCard(created.callId).html, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"[^>]*--bg:var\(--surface-chip\)/);
  assert.doesNotMatch(nativeRt.lastCard(created.callId).html, /data-ghost-action="pr:(?:pause|manual-stop)"/);
});

function stripOpenOnlySubtrees(html) {
  let out = html;
  while (true) {
    const m = /<([a-z][a-z0-9]*)\b[^>]*\bdata-ghost-pr-open-only="[^"]+"[^>]*>/i.exec(out);
    if (!m) return out;
    const tag = m[1].toLowerCase();
    const re = new RegExp(`<(/?)(${tag})\\b[^>]*>`, 'gi');
    re.lastIndex = m.index + m[0].length;
    let depth = 1;
    let end = out.length;
    for (let next = re.exec(out); next; next = re.exec(out)) {
      depth += next[1] ? -1 : 1;
      if (depth === 0) { end = re.lastIndex; break; }
    }
    out = out.slice(0, m.index) + out.slice(end);
  }
}

function extractOpenOnlyActionsDiv(html) {
  const re = /<div\b[^>]*\bdata-ghost-pr-open-only="[^"]+"[^>]*>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const tagRe = /<(\/?)div\b[^>]*>/gi;
    tagRe.lastIndex = m.index + m[0].length;
    let depth = 1;
    let end = html.length;
    for (let next = tagRe.exec(html); next; next = tagRe.exec(html)) {
      depth += next[1] ? -1 : 1;
      if (depth === 0) { end = tagRe.lastIndex; break; }
    }
    const fragment = html.slice(m.index, end);
    if (!/data-ghost-action="prset:/.test(fragment) &&
        (/data-ghost-action="pr:/.test(fragment) || /margin-left:auto/.test(m[0]))) {
      return fragment;
    }
  }
  return null;
}

test('unified open pause button projects cleanly in host PR summary popovers and hides when open-only subtrees strip on merge', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  const { hostApi, rows, runs, calls } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
  const old = { id: 'old', targetSessionId: 's1', status: 'active', recurring: true, updatedAt: 1000, lastFiredAt: 2000, preRunHook: oldFollowHook(url) };
  rows.set('old', structuredClone(old));
  runs.set('old', [verifiedNodeRun('old', { firedAt: 2000 })]);

  await rt.tool({ card_id: opened.callId });
  const openHtml = rt.lastCard(opened.callId).html;

  // Host PR summary popover projection (projectPrCard) receives BOTH live label and pr:stop pill button in one open-only group.
  const projectedActions = extractOpenOnlyActionsDiv(openHtml);
  assert.ok(projectedActions, 'host projectPrCard must still find the open-only actions div');
  assert.match(projectedActions, /data-ghost-live-label="跟进中"/);
  assert.match(projectedActions, /<button data-ghost-action="pr:stop" aria-label="暂停跟进"/);
  assert.match(openHtml, /<button data-ghost-action="prui:settings"/);
  assert.equal((openHtml.match(/data-ghost-action="pr:stop"/g) || []).length, 1, 'no duplicate mobile button');

  await rt.click(opened.callId, 'prui:settings');
  const settingsHtml = rt.lastCard(opened.callId).html;
  const panelStart = settingsHtml.indexOf('<div data-ghost-pr-settings="PR 设置"');
  assert.ok(panelStart > 0, 'settingsPanel must exist');
  const settingsPanelHtml = settingsHtml.slice(panelStart);
  assert.doesNotMatch(settingsPanelHtml, /查看调度/);
  assert.match(settingsPanelHtml, /data-ghost-action="prset:scope:pr"[^>]*data-ghost-selected/);
  assert.match(settingsPanelHtml, /data-ghost-action="prset:archive"/);
  assert.match(settingsHtml, /<button data-ghost-action="prui:settings" aria-label="收起 PR 设置"/);
  assert.deepEqual(rows.get('old'), old);
  await rt.click(opened.callId, 'prui:settings');
  assert.match(rt.lastCard(opened.callId).html, /<button data-ghost-action="prui:settings" aria-label="PR 设置"/);

  // Stripping data-ghost-pr-open-only on external GitHub merge hides both "跟进中" and the open pause button cleanly.
  const mergedHostView = stripOpenOnlySubtrees(rt.lastCard(opened.callId).html);
  assert.doesNotMatch(mergedHostView, /data-ghost-live-label="跟进中"/);
  assert.doesNotMatch(mergedHostView, /data-ghost-action="pr:(?:stop|pause)"/);

  // Clicking pause on the open card pauses cleanly; refreshing after merge deletes the paused schedule.
  await rt.click(opened.callId, 'pr:stop');
  assert.equal(rows.get('old').status, 'paused');
  assert.equal(calls.includes('schedule_pause'), true);
  assert.equal(calls.includes('schedule_delete'), false);
  rt.setGithub(prGraphql({ merged: true }));
  await rt.tool({ card_id: opened.callId });
  assert.equal(rows.size, 0);
  assert.equal(calls.includes('schedule_delete'), true);
  assert.equal(rt.agentRuns.length, 0);
});

function projectMobileRichTextLines(html) {
  let source = html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  const cutMarked = (input, marker) => {
    const cuts = [];
    const tags = /<(\/?)([a-z][a-z0-9]*)\b([^>]*)>/gi;
    for (let open = tags.exec(input); open; open = tags.exec(input)) {
      const name = open[2].toLowerCase();
      if (open[1] || ['br', 'hr', 'img'].includes(name) || !marker(name, open[3])) continue;
      const innerStart = tags.lastIndex;
      let depth = 1;
      for (let next = tags.exec(input); next; next = tags.exec(input)) {
        if (next[2].toLowerCase() !== name) continue;
        depth += next[1] ? -1 : 1;
        if (depth === 0) { cuts.push([innerStart, next.index]); break; }
      }
    }
    cuts.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const merged = [];
    for (const [from, to] of cuts) {
      const last = merged.at(-1);
      if (last && from <= last[1]) last[1] = Math.max(last[1], to);
      else merged.push([from, to]);
    }
    let out = input;
    for (let i = merged.length - 1; i >= 0; i--) out = out.slice(0, merged[i][0]) + out.slice(merged[i][1]);
    return out;
  };
  source = cutMarked(source, (name, attrs) =>
    /data-ghost-toggle="(?:on|off)"/.test(attrs) ||
    /data-ghost-live-label="[^"]+"/.test(attrs) ||
    /data-ghost-pr-status="[^"]+"/.test(attrs) ||
    (name === 'button' && /data-ghost-action="[^"]+"/.test(attrs) && /aria-label="[^"]+"/.test(attrs)));
  const text = source
    .replace(/<[^>]+>/g, (tag) => /^(?:<br\b|<hr\b|<\/(?:p|div|h[1-4]|li|tr|section|header|footer|blockquote|pre)\b)/i.test(tag) ? '\n' : '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
  return text.split('\n').map(l => l.trim()).filter(Boolean);
}

test('mobile settings projection exposes structured data-ghost-pr-settings block for default, custom and no-picker configs', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  for (const [label, kv, pickModel, expectModelLines] of [
    ['default-model', {}, async () => ({ ok: false }), ['跟进模型', '使用任务当前模型']],
    ['custom-model', { prCard: { followModel: { label: 'Claude Sonnet · Anthropic', route: { agentKind: 'cc', providerId: 'p', model: 'sonnet', effort: 'high', fastMode: false } } } },
      async () => ({ ok: false }), ['跟进模型', 'Anthropic']],
    ['no-model-picker', {}, undefined, []],
  ]) {
    const { hostApi, rows, runs } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv, pickModel });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, following: true });
    rows.set('old', { id: 'old', targetSessionId: 's1', status: 'active', recurring: true, updatedAt: 1000, lastFiredAt: 2000, preRunHook: oldFollowHook(url) });
    runs.set('old', [verifiedNodeRun('old', { firedAt: 2000 })]);
    await rt.tool({ card_id: opened.callId });
    await rt.click(opened.callId, 'prui:settings');

    const html = rt.lastCard(opened.callId).html;
    assert.match(html, /<div data-ghost-pr-settings="PR 设置"/, label);
    const projectedLines = projectMobileRichTextLines(html);
    assert.ok(projectedLines.includes('生效范围'), `${label}: scope label present`);
    assert.ok(projectedLines.some((line) => line.includes('仅对 #42 生效')), `${label}: scope context present`);
    for (const expectedLine of expectModelLines) {
      assert.ok(projectedLines.includes(expectedLine), `${label}: expected line ${expectedLine}`);
    }
    if (!expectModelLines.length) {
      assert.equal(projectedLines.includes('跟进模型'), false, `${label}: no model row without picker`);
    }
    assert.equal(projectedLines.includes('查看调度'), false, `${label}: verified plugin schedule needs no manual-stop info`);
    // When replaced by a custom non-plugin hook, pause verification sets boundHookUnverified and mobile settings projects read-only guidance with its ID.
    rows.get('old').preRunHook = { command: 'node /custom/check.mjs', timeoutMs: 30000 };
    await rt.click(opened.callId, 'pr:stop');
    const customLines = projectMobileRichTextLines(rt.lastCard(opened.callId).html);
    assert.ok(customLines.includes('查看调度'), `${label}: custom hook schedule info title present`);
    assert.ok(customLines.some((line) => line.includes('无法确认这条调度仍使用插件生成的前置检查，未自动暂停。如需停用请在自动化设置处理（ID：old）')), `${label}: custom hook guidance with ID present`);
  }
});

test('repair guidance survives settings clicks and non-complete chips avoid checkmark glyph', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  const CHECK_GLYPH_RE = /border-right:1\.6px solid currentColor;border-bottom:1\.6px solid currentColor;transform:rotate\(45deg\)/;
  const { hostApi, rows } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
  rows.get('sch-1').preRunHook = oldFollowHook(url);
  await rt.tool({ card_id: opened.callId });
  const beforeClick = rt.lastCard(opened.callId).html;
  assert.match(beforeClick, /跟进待修复/);
  assert.match(beforeClick, /旧版前置检查未自动修改/);
  assert.match(beforeClick, /调度 ID：sch-1/);
  assert.match(beforeClick, /background:var\(--error-fg,#d93025\)/);
  assert.doesNotMatch(beforeClick, CHECK_GLYPH_RE, 'needs-repair chip must not render a checkmark');
  // Toggling settings clears transient card.note but must keep repair guidance + command intact
  await rt.click(opened.callId, 'prui:settings');
  await rt.click(opened.callId, 'prui:settings');
  const afterClick = rt.lastCard(opened.callId).html;
  assert.match(afterClick, /旧版前置检查未自动修改/);
  assert.match(afterClick, /调度 ID：sch-1/);
  assert.match(afterClick, /<pre[^>]*user-select:text/);
  // Paused chip uses neutral wait dot rather than checkmark
  rows.get('sch-1').status = 'paused';
  await rt.tool({ card_id: opened.callId });
  const pausedHtml = rt.lastCard(opened.callId).html;
  assert.match(pausedHtml, /跟进已暂停/);
  assert.doesNotMatch(pausedHtml, CHECK_GLYPH_RE, 'paused chip must not render a checkmark');
});

test('ID-less Stop and Pause handoffs delete verified plugin schedules when the PR is merged or closed', async () => {
  const url = 'https://github.com/octo/repo/pull/42';
  for (const [label, prOpts, withFault, present, legacyStop] of [
    ['merged-direct', { merged: true }, false, true, false],
    ['closed-direct', { state: 'CLOSED' }, false, true, false],
    ['merged-after-outage', { merged: true }, true, true, true],
    ['closed-absent', { state: 'CLOSED' }, false, false, true],
  ]) {
    const old = createPrRuntime({ github: prGraphql() });
    const opened = await old.tool({ repo: 'octo/repo', pr: 42, following: true });
    await old.click(opened.callId, 'pr:stop');
    const key = `pr-cards/${opened.callId}.json`;
    const pending = JSON.parse(old.files.get(key));
    assert.equal(pending.pending, 'pause', label);
    if (legacyStop) old.files.set(key, JSON.stringify({ ...pending, pending: 'stop' }));

    const fault = { failList: withFault };
    const { hostApi, rows, calls } = followScheduler(fault);
    const hook = oldFollowHook(url);
    hook.command = hook.command.replace('pr-heartbeat-gate.mjs"', 'pr-node.cjs" pr-heartbeat-gate.mjs');
    if (present) {
      rows.set('old', { id: 'old', status: 'active', targetSessionId: 's1', recurring: true, preRunHook: hook });
    }
    const rt = createPrRuntime({ github: prGraphql(prOpts), hostApi, files: old.files });
    if (withFault) {
      const unreadable = await rt.tool({ card_id: opened.callId });
      assert.equal(unreadable.reply.result.follow_state, 'unverified', label);
      fault.failList = false;
    }
    const settled = await rt.tool({ card_id: opened.callId });
    const saved = JSON.parse(rt.files.get(key));
    assert.equal(saved.pending, null, label);
    assert.equal(settled.reply.result.stage, prOpts.merged ? 'merged' : 'closed', label);
    assert.equal(settled.reply.result.follow_state, 'stopped', label);
    assert.equal(saved.scheduleId, null, label);
    assert.equal(rows.size, 0, label);
    assert.equal(calls.includes('schedule_delete'), present, label);
    assert.equal(settled.reply.result.note, undefined, label);
    assert.equal(rt.agentRuns.length, 0, label);
  }
});

test('status_watch is removed and legacy githubStatusWatches KV stays inert', async () => {
  assert.equal(manifest.tools.some((tool) => tool.name === 'status_watch'), false);
  for (const locale of hostLocales) {
    const resource = JSON.parse(
      readFileSync(new URL(`../cindy-github/locales/${locale}.json`, import.meta.url), 'utf8'),
    );
    assert.equal(Object.hasOwn(resource.tools || {}, 'status_watch'), false, `${locale} still declares status_watch`);
  }
  const timers = [];
  const githubRequests = [];
  const runtime = createRuntime({
    setTimeout(fn, delay) {
      if (delay >= 60_000) timers.push({ fn, delay });
      return timers.length;
    },
    async localFetch(url) {
      assert.equal(url, '/kv');
      return {
        ok: true,
        json: async () => ({
          prCard: { autoFollow: true },
          githubStatusWatches: [
            { kind: 'pr', repo: 'example/widget', id: 1, snapshot: 'open:ready:0', objectId: 21, account: 17, created: 1 },
          ],
        }),
      };
    },
    async github(request) {
      githubRequests.push(request.url);
      return jsonResponse({});
    },
  });
  await flushAsync();
  assert.deepEqual(githubRequests, []);
  assert.deepEqual(timers, []);
  assert.equal(runtime.sent.filter((m) => m.type === 'notify').length, 0);

  const removed = await runtime.tool('status_watch', { action: 'list' });
  assert.equal(removed.ok, false);
  assert.match(removed.message, /未知工具:status_watch/);

  const settings = await runtime.tool('pr_follow_settings', {});
  assert.equal(settings.ok, true);
  assert.equal(settings.result.settings.auto_follow, true);
});

/* ── Unconfirmed follow claims ── */

const CLAIM_TTL = 10 * 60 * 1000;
const PR42 = 'https://github.com/octo/repo/pull/42';

function ageClaim(runtime, cardId, ms = CLAIM_TTL + 1000) {
  const path = `pr-cards/${cardId}.json`;
  const card = JSON.parse(runtime.files.get(path));
  card.claimedAt -= ms;
  runtime.files.set(path, JSON.stringify(card));
  return card;
}

const savedCard = (runtime, id) => JSON.parse(runtime.files.get(`pr-cards/${id}.json`));
const actionsOf = (html) => [...html.matchAll(/data-ghost-action="([^"]+)"/g)].map((m) => m[1]);
const taskSchedule = (id, session, hook) => ({
  id, prompt: 'Follow ' + PR42, targetSessionId: session, recurring: true, status: 'active', prTrigger: { url: PR42, change: 'any' },
  preRunHook: hook || { command: 'node "/approved skills/agent-skills/skills/_root__cindy-github--pr/scripts/pr-node.cjs" pr-heartbeat-gate.mjs ' + PR42, timeoutMs: 180000 },
});

/** A follow click on a card the task did not publish is handed to the task: the card waits for it to claim. */
async function handedOff(runtime, session = 's1') {
  const viewed = await runtime.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: session } });
  await runtime.click(viewed.callId, 'pr:follow', { sessionId: session });
  assert.equal(savedCard(runtime, viewed.callId).pending, 'follow');
  return viewed.callId;
}

test('an assistant’s follow handoff receipt adopts only a verified schedule', async t => {
  for (const scenario of ['missing', 'generated', 'custom', 'review', 'merged', 'ci', 'wrong-url', 'no-trigger']) await t.test(scenario, async () => {
    const { hostApi, calls, rows } = followScheduler();
    const runtime = createPrRuntime({ github: prGraphql(), hostApi });
    const id = await handedOff(runtime);
    if (scenario !== 'missing') {
      const hook = scenario === 'custom' ? { command: 'node /example/check.cjs', timeoutMs: 180000 } : undefined;
      const row = taskSchedule('existing', 's1', hook);
      if (['review', 'merged', 'ci'].includes(scenario)) row.prTrigger.change = scenario;
      if (scenario === 'wrong-url') row.prTrigger.url = 'https://github.com/octo/repo/pull/43';
      if (scenario === 'no-trigger') delete row.prTrigger;
      rows.set('existing', row);
    }
    const wrongTrigger = ['review', 'merged', 'ci', 'wrong-url', 'no-trigger'].includes(scenario);
    const claimedAt = savedCard(runtime, id).claimedAt;
    calls.length = 0;
    const receipt = (await runtime.tool({ card_id: id, following: true })).reply.result;
    const card = savedCard(runtime, id);
    const kept = !['generated', 'missing'].includes(scenario);
    assert.equal(card.pending, kept ? 'follow' : null);
    assert.equal(card.claimReported, kept ? true : undefined);
    if (kept) assert.equal(card.claimedAt, claimedAt);
    assert.ok(calls.includes('schedule_list'));
    assert.equal(calls.includes('schedule_get'), scenario !== 'missing');
    assert.ok(!calls.some(call => ['schedule_create', 'schedule_update', 'schedule_delete'].includes(call)));
    if (scenario === 'generated') {
      assert.equal(receipt.follow_state, 'active');
      assert.equal(card.scheduleId, 'existing');
      assert.equal(card.following, true);
    } else {
      assert.notEqual(receipt.follow_state, 'active');
      assert.equal(card.scheduleId, null);
      assert.equal(card.following, false);
      if (scenario === 'missing' || wrongTrigger) {
        assert.equal(receipt.next, wrongTrigger ? zhCopy.prNextFollowTrigger : zhCopy.prNextFollowMissing);
        assert.deepEqual(JSON.parse(JSON.stringify(receipt.follow_schedule_setup)), {
          preRunHook: taskSchedule('example', 's1').preRunHook,
          prTrigger: { url: PR42, change: 'any' },
        });
        assert.match(receipt.next, wrongTrigger ? /触发条件不对.*change=any.*不要自写检查脚本.*schedule_get/ :
          /follow-up-setup\.md.*不要自写检查脚本.*schedule_get/);
      } else {
        assert.match(receipt.note, /无法确认这条调度仍使用插件生成的前置检查/);
        assert.notEqual(receipt.next, zhCopy.prNextUpdated);
        assert.equal(receipt.follow_schedule_setup, undefined);
      }
    }
  });
});

test('an incorrect handoff trigger keeps its original claim, even at expiry, until fixed or removed', async t => {
  for (const recovery of ['fixed-and-reported', 'fixed-at-expiry', 'removed']) await t.test(recovery, async () => {
    const { hostApi, rows, calls } = followScheduler();
    const runtime = createPrRuntime({ github: prGraphql(), hostApi });
    const id = await handedOff(runtime);
    const row = taskSchedule('existing', 's1');
    row.prTrigger.change = 'review';
    rows.set(row.id, row);
    await runtime.tool({ card_id: id, following: true });
    ageClaim(runtime, id);
    const expired = (await runtime.tool({ card_id: id })).reply.result;
    assert.notEqual(expired.follow_state, 'active');
    assert.equal(savedCard(runtime, id).pending, 'follow');
    if (recovery === 'removed') rows.delete(row.id);
    else row.prTrigger.change = 'any';
    const recovered = (await runtime.tool({ card_id: id, ...(recovery === 'fixed-and-reported' && { following: true }) })).reply.result;
    assert.equal(savedCard(runtime, id).pending, null);
    assert.equal(savedCard(runtime, id).scheduleError, null);
    assert.equal(recovered.follow_state, recovery === 'removed' ? 'stopped' : 'active');
    assert.ok(!calls.some(call => ['schedule_create', 'schedule_update', 'schedule_delete'].includes(call)));
  });
});

test('a handoff receipt that cannot be read keeps the strict check until it passes', async t => {
  for (const failing of ['failList', 'failGet']) await t.test(failing, async () => {
    const options = {};
    const { hostApi, rows, calls } = followScheduler(options);
    const runtime = createPrRuntime({ github: prGraphql(), hostApi });
    const id = await handedOff(runtime);
    const row = taskSchedule('existing', 's1');
    row.prTrigger.change = 'review';
    rows.set(row.id, row);
    options[failing] = true;
    const receipt = (await runtime.tool({ card_id: id, following: true })).reply.result;
    options[failing] = false;
    assert.notEqual(receipt.follow_state, 'active');
    let card = savedCard(runtime, id);
    assert.equal(card.pending, 'follow');
    assert.equal(card.claimReported, true);
    assert.notEqual(card.scheduleStatus, 'unverified');
    // Recovered reads never adopt the wrong trigger: not on a refresh, not at expiry, not on a new receipt.
    assert.notEqual((await runtime.tool({ card_id: id })).reply.result.follow_state, 'active');
    ageClaim(runtime, id);
    assert.notEqual((await runtime.tool({ card_id: id })).reply.result.follow_state, 'active');
    assert.equal(savedCard(runtime, id).pending, 'follow');
    const again = (await runtime.tool({ card_id: id, following: true })).reply.result;
    assert.equal(again.next, zhCopy.prNextFollowTrigger);
    assert.equal(savedCard(runtime, id).pending, 'follow');
    row.prTrigger.change = 'any';
    const fixed = (await runtime.tool({ card_id: id, following: true })).reply.result;
    assert.equal(fixed.follow_state, 'active');
    card = savedCard(runtime, id);
    assert.equal(card.scheduleId, row.id);
    assert.equal(card.pending, null);
    assert.equal(card.claimReported, undefined);
    assert.ok(!calls.some(call => ['schedule_create', 'schedule_update', 'schedule_delete'].includes(call)));
  });
});

test('an expired unreadable handoff is released only when no schedule remains', async () => {
  const options = { failGet: true };
  const { hostApi, rows } = followScheduler(options);
  const runtime = createPrRuntime({ github: prGraphql(), hostApi });
  const id = await handedOff(runtime);
  rows.set('existing', taskSchedule('existing', 's1'));
  await runtime.tool({ card_id: id, following: true });
  options.failGet = false;
  rows.delete('existing');
  ageClaim(runtime, id);
  const released = (await runtime.tool({ card_id: id })).reply.result;
  const card = savedCard(runtime, id);
  assert.equal(card.pending, null);
  assert.equal(card.claimReported, undefined);
  assert.equal(card.scheduleError, null);
  assert.equal(released.follow_state, 'stopped');
});

test('legacy adoption without a handoff still accepts the previous trigger shape', async () => {
  const { hostApi, rows } = followScheduler();
  const runtime = createPrRuntime({ github: prGraphql(), hostApi });
  const opened = await runtime.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's1' } });
  runtime.files.set(`pr-cards/${opened.callId}.json`, JSON.stringify({ ...savedCard(runtime, opened.callId), following: true }));
  const row = taskSchedule('existing', 's1');
  row.prTrigger.change = 'review';
  rows.set(row.id, row);
  assert.equal((await runtime.tool({ card_id: opened.callId })).reply.result.follow_state, 'active');
  assert.equal(savedCard(runtime, opened.callId).scheduleId, row.id);
});

test('a granted claim says what is missing and is never released by time, on any host', async () => {
  for (const host of ['task creates', 'card can list']) {
    const options = { github: prGraphql(), kv: { prCard: { autoFollow: true } } };
    if (host === 'card can list') options.hostApi = followScheduler().hostApi;
    const runtime = createPrRuntime(options);
    const claimed = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true });
    const result = claimed.reply.result;
    assert.equal(result.follow_claimed, true, host);
    assert.equal(result.follow_state, undefined, host);
    assert.equal(result.next, zhCopy.prNextClaimed, host);
    const card = runtime.lastCard(claimed.callId);
    assert.equal(card.state, 'working', host);
    assert.match(card.html, new RegExp(zhCopy.prFollowStarting), host);
    assert.ok(Math.abs(savedCard(runtime, claimed.callId).claimedAt - Date.now()) < 5000, host);
    // The deadline never revokes a granted permission: the task may still be about to create its schedule.
    ageClaim(runtime, claimed.callId);
    const refreshed = await runtime.tool({ card_id: claimed.callId });
    assert.equal(refreshed.reply.result.next, zhCopy.prNextClaimed, host);
    assert.equal(savedCard(runtime, claimed.callId).pending, 'follow', host);
    const other = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
    assert.equal(other.reply.result.disposition, 'existing_task', host);
    // A receipt ends the wait and clears the clock; a scheduler-capable host must actually verify the schedule.
    const following = await runtime.tool({ card_id: claimed.callId, following: true });
    assert.equal(following.reply.result.next, host === 'card can list' ? zhCopy.prNextFollowMissing : zhCopy.prNextUpdated, host);
    assert.equal(runtime.lastCard(claimed.callId).state, 'done', host);
    assert.equal(savedCard(runtime, claimed.callId).claimedAt, undefined, host);
    assert.equal(savedCard(runtime, claimed.callId).claimKind, undefined, host);
  }
});

test('a stalled task with a granted claim keeps it, so only its own schedule can ever exist', async () => {
  const timers = [];
  const { hostApi, rows } = followScheduler();
  const runtime = createPrRuntime({ github: prGraphql(), hostApi, onTimer: (fn, delay) => {
    if (delay < 60_000) return setTimeout(fn, delay);
    timers.push({ fn, delay });
    return timers.length;
  } });
  // A is granted the claim, finds no schedule and stalls before creating one.
  const a = (await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true })).reply.result;
  assert.equal(a.follow_claimed, true);
  ageClaim(runtime, a.card_id);
  timers.at(-1).fn();
  await flushAsync();
  await new Promise((resolve) => setTimeout(resolve, 20));
  // Neither the clock nor B's claim releases it.
  const b = (await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } })).reply.result;
  assert.equal(b.disposition, 'existing_task');
  assert.equal(b.follow_claimed, false);
  assert.equal(savedCard(runtime, a.card_id).pending, 'follow');
  // A resumes and creates its schedule; it is the only one.
  rows.set('a', taskSchedule('a', 's1'));
  const adopted = (await runtime.tool({ card_id: a.card_id })).reply.result;
  assert.equal(adopted.follow_state, 'active');
  assert.deepEqual([...rows.values()].map((row) => row.targetSessionId), ['s1']);
});

test('a waiting record from before claims were marked keeps its reservation across the upgrade', async () => {
  for (const host of ['task creates', 'card can list']) {
    const options = { github: prGraphql() };
    if (host === 'card can list') options.hostApi = followScheduler().hostApi;
    const before = createPrRuntime(options);
    const claimed = (await before.tool({ repo: 'octo/repo', pr: 42, claim_follow: true })).reply.result;
    // What an older plugin saved for a granted claim: pending, no clock, no kind.
    const files = new Map(before.files);
    const legacy = savedCard(before, claimed.card_id);
    delete legacy.claimedAt;
    delete legacy.claimKind;
    files.set(`pr-cards/${claimed.card_id}.json`, JSON.stringify(legacy));
    const after = createPrRuntime({ ...options, files });
    await after.tool({ card_id: claimed.card_id });
    ageClaim(after, claimed.card_id);
    await after.tool({ card_id: claimed.card_id });
    assert.equal(savedCard(after, claimed.card_id).pending, 'follow', host);
    const other = await after.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
    assert.equal(other.reply.result.disposition, 'existing_task', host);
  }
});

test('a hand-off released after the deadline grants nothing, so a later claim by its task is checked again', async () => {
  const { hostApi, rows, calls } = followScheduler();
  const runtime = createPrRuntime({ github: prGraphql(), hostApi });
  // A was handed the click and never claimed; after the deadline B claims and creates.
  const a = await handedOff(runtime, 's1');
  assert.equal(savedCard(runtime, a).claimKind, 'handoff');
  const blocked = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
  assert.equal(blocked.reply.result.disposition, 'existing_task');
  ageClaim(runtime, a);
  const b = (await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } })).reply.result;
  assert.equal(b.follow_claimed, true);
  assert.match(runtime.lastCard(a).html, new RegExp(fill(zhCopy.prClaimExpired, { minutes: 10 })));
  rows.set('b', taskSchedule('b', 's2'));
  await runtime.tool({ card_id: b.card_id, following: true, session_context: { session_id: 's2' } });
  // A resumes: no permission, nothing to create.
  const resumed = (await runtime.tool({ card_id: a, claim_follow: true })).reply.result;
  assert.equal(resumed.disposition, 'existing_task');
  assert.equal(resumed.follow_claimed, false);
  assert.deepEqual([...rows.values()].map((row) => row.targetSessionId), ['s2']);
  assert.equal(calls.includes('schedule_create'), false);
});

test('an unanswered hand-off is released on the next refresh and the follow button comes back', async () => {
  const runtime = createPrRuntime({ github: prGraphql(), hostApi: followScheduler().hostApi });
  const id = await handedOff(runtime);
  assert.equal(runtime.lastCard(id).state, 'working');
  ageClaim(runtime, id);
  const refreshed = await runtime.tool({ card_id: id });
  const expired = fill(zhCopy.prClaimExpired, { minutes: 10 });
  assert.equal(refreshed.reply.result.note, expired);
  const card = runtime.lastCard(id);
  assert.equal(card.state, 'done');
  assert.doesNotMatch(card.html, new RegExp(zhCopy.prFollowStarting));
  assert.match(card.html, new RegExp(expired));
  assert.ok(actionsOf(card.html).includes('pr:follow'));
  assert.equal(savedCard(runtime, id).pending, null);
  assert.equal(savedCard(runtime, id).claimedAt, undefined);
  // A later claim starts over as a granted claim.
  const again = await runtime.tool({ card_id: id, claim_follow: true });
  assert.equal(again.reply.result.follow_claimed, true);
  assert.equal(again.reply.result.note, undefined);
  assert.equal(savedCard(runtime, id).claimKind, 'granted');
});

test('an expired hand-off whose schedule is running is adopted with the existing verification', async () => {
  const { hostApi, rows, calls } = followScheduler();
  const runtime = createPrRuntime({ github: prGraphql(), hostApi });
  const id = await handedOff(runtime);
  rows.set('agent-made', taskSchedule('agent-made', 's1'));
  ageClaim(runtime, id);
  const refreshed = await runtime.tool({ card_id: id });
  assert.equal(refreshed.reply.result.follow_state, 'active');
  const saved = savedCard(runtime, id);
  assert.equal(saved.following, true);
  assert.equal(saved.pending, null);
  assert.equal(saved.scheduleId, 'agent-made');
  assert.equal(saved.scheduleDefaults, undefined);
  assert.match(runtime.lastCard(id).html, new RegExp(zhCopy.prPauseFollow));
  assert.equal(calls.includes('schedule_create'), false);
});

test('an expired hand-off adopting a schedule with the old launch command reports the repair', async () => {
  const { hostApi, rows } = followScheduler();
  const runtime = createPrRuntime({ github: prGraphql(), hostApi });
  const id = await handedOff(runtime);
  rows.set('old', taskSchedule('old', 's1', oldFollowHook(PR42)));
  ageClaim(runtime, id);
  const refreshed = (await runtime.tool({ card_id: id })).reply.result;
  assert.equal(refreshed.follow_state, 'unverified');
  assert.equal(refreshed.legacy_hook_repair.schedule_id, 'old');
  assert.match(refreshed.legacy_hook_repair.command, /pr-node\.cjs" pr-heartbeat-gate\.mjs https:\/\/github\.com\/octo\/repo\/pull\/42$/);
  assert.match(runtime.lastCard(id).html, new RegExp(zhCopy.prFollowNeedsRepair));
  assert.deepEqual(rows.get('old').preRunHook, oldFollowHook(PR42));
});

test('an expired hand-off is kept while the scheduler cannot be read or a paused schedule exists', async () => {
  for (const setup of ['unreadable', 'paused']) {
    const { hostApi, rows } = followScheduler();
    const call = hostApi.host.call;
    const runtime = createPrRuntime({ github: prGraphql(), hostApi });
    const id = await handedOff(runtime);
    if (setup === 'unreadable') hostApi.host.call = async () => { throw new Error('scheduler down'); };
    if (setup === 'paused') rows.set('paused', { ...taskSchedule('paused', 's1'), status: 'paused' });
    ageClaim(runtime, id);
    await runtime.tool({ card_id: id });
    assert.equal(savedCard(runtime, id).pending, 'follow', setup);
    hostApi.host.call = call;
  }
});

test('a running schedule of this task that cannot be confirmed keeps the reservation and shows why', async () => {
  const elsewhere = { command: 'node "/elsewhere/skills/pr/scripts/pr-node.cjs" pr-heartbeat-gate.mjs ' + PR42, timeoutMs: 180000 };
  for (const [label, schedules] of [
    ['other directory', [taskSchedule('a', 's1', elsewhere)]],
    ['several', [taskSchedule('a', 's1', oldFollowHook(PR42)), taskSchedule('b', 's1', oldFollowHook(PR42))]],
  ]) {
    const timers = [];
    const { hostApi, rows, calls } = followScheduler();
    const runtime = createPrRuntime({ github: prGraphql(), hostApi, onTimer: (fn, delay) => {
      if (delay < 60_000) return setTimeout(fn, delay);
      timers.push({ fn, delay });
      return timers.length;
    } });
    const id = await handedOff(runtime);
    for (const row of schedules) rows.set(row.id, row);
    ageClaim(runtime, id);
    // The clock settles it on its own and the reason reaches the card without any call.
    timers.at(-1).fn();
    await flushAsync();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const reason = savedCard(runtime, id).note;
    assert.match(reason, label === 'other directory' ? /这条跟进使用自定义检查，卡片不管理/ : new RegExp(zhCopy.prScheduleFailed.split('{')[0]), label);
    assert.ok(visibleText(runtime.lastCard(id).html).some((line) => line.includes(reason)), label);
    assert.equal(savedCard(runtime, id).pending, label === 'other directory' ? null : 'follow', label);
    const other = await runtime.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
    assert.equal(other.reply.result.disposition, 'existing_task', label);
    assert.equal(calls.some((c) => ['schedule_create', 'schedule_update', 'schedule_delete'].includes(c)), false, label);
  }
});

test('the claim clock redraws an unanswered hand-off by itself after ten minutes, also after a restart', async () => {
  const timers = [];
  const onTimer = (fn, delay) => {
    if (delay < 60_000) return setTimeout(fn, delay);
    timers.push({ fn, delay });
    return timers.length;
  };
  const { hostApi } = followScheduler();
  const runtime = createPrRuntime({ github: prGraphql(), hostApi, onTimer });
  const id = await handedOff(runtime);
  const clock = timers.find((t) => t.delay > CLAIM_TTL - 5000 && t.delay <= CLAIM_TTL);
  assert.ok(clock, 'claim timer armed');
  ageClaim(runtime, id);
  clock.fn();
  await flushAsync();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const card = runtime.lastCard(id);
  assert.equal(card.sourceCallId, undefined);
  assert.equal(card.state, 'done');
  assert.ok(actionsOf(card.html).includes('pr:follow'));

  // A worker that wakes with a waiting claim (including one saved before claims were timed) restarts its clock.
  const files = new Map(runtime.files);
  const legacy = savedCard(runtime, id);
  legacy.pending = 'follow';
  delete legacy.claimedAt;
  files.set(`pr-cards/${id}.json`, JSON.stringify(legacy));
  const woken = [];
  const restarted = createPrRuntime({ github: prGraphql(), hostApi, files, onTimer: (fn, delay) => {
    if (delay < 60_000 && delay > 0) return setTimeout(fn, delay);
    woken.push({ fn, delay });
    return woken.length;
  } });
  await flushAsync();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const stamp = woken.find((t) => t.delay === 0);
  assert.ok(stamp, 'legacy claim checked on wake');
  stamp.fn();
  await new Promise((resolve) => setTimeout(resolve, 20));
  const stamped = savedCard(restarted, id);
  assert.equal(stamped.pending, 'follow');
  assert.equal(typeof stamped.claimedAt, 'number');
  assert.ok(woken.some((t) => t.delay > CLAIM_TTL - 5000 && t.delay <= CLAIM_TTL));
});

test('where the task creates schedules, an expired claim is only adopted, and listing needs no node worker', async () => {
  // No scheduler bridge at all: a schedule may exist unreported, so the claim stays and still blocks others.
  const bare = createPrRuntime({ github: prGraphql() });
  const claimed = await bare.tool({ repo: 'octo/repo', pr: 42, claim_follow: true });
  ageClaim(bare, claimed.callId);
  assert.equal((await bare.tool({ card_id: claimed.callId })).reply.result.note, undefined);
  assert.equal(savedCard(bare, claimed.callId).pending, 'follow');

  // Only the host tool bridge: nothing found is not a release (the task may be about to create it) ...
  const { hostApi, rows } = followScheduler();
  delete hostApi.node;
  const listOnly = createPrRuntime({ github: prGraphql(), hostApi });
  const second = await listOnly.tool({ repo: 'octo/repo', pr: 42, claim_follow: true });
  assert.equal(second.reply.result.follow_claimed, true);
  ageClaim(listOnly, second.callId);
  await listOnly.tool({ card_id: second.callId });
  assert.equal(savedCard(listOnly, second.callId).pending, 'follow');
  // ... and a running schedule is found without the node worker. Confirming its exact hook needs the worker,
  // so the follow-up is kept as unverified (still reserved), never released.
  rows.set('agent-made', taskSchedule('agent-made', 's1'));
  const adopted = await listOnly.tool({ card_id: second.callId });
  assert.equal(adopted.reply.result.follow_state, 'unverified');
  const saved = savedCard(listOnly, second.callId);
  assert.equal(saved.pending, null);
  assert.equal(saved.scheduleStatus, 'unverified');
  const blocked = await listOnly.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's2' } });
  assert.equal(blocked.reply.result.disposition, 'existing_task');
});

test('every saved follow claim is timed, including the hand-off after marking a draft ready', async () => {
  let draft = true;
  const github = (request) => {
    const { query } = JSON.parse(request.body);
    if (query.startsWith('mutation')) { draft = false; return jsonResponse({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }); }
    if (query.includes('{id}')) return jsonResponse({ data: { repository: { pullRequest: { id: 'PR_node' } } } });
    return jsonResponse({ data: { repository: { pullRequest: {
      number: 9, title: 'Draft', url: 'https://github.com/octo/repo/pull/9', state: 'OPEN', isDraft: draft, merged: false,
      mergeStateStatus: 'CLEAN', reviewDecision: null, baseRefName: 'main', commits: { nodes: [] }, reviewThreads: { nodes: [] },
    } } } });
  };
  const timers = [];
  const runtime = createPrRuntime({ github, kv: { prCard: { autoRename: false, autoFollow: true } }, onTimer: (fn, delay) => {
    if (delay < 60_000) return setTimeout(fn, delay);
    timers.push({ fn, delay });
    return timers.length;
  } });
  const cardId = (await runtime.tool({ repo: 'octo/repo', pr: '9' })).reply.result.card_id;
  await runtime.click(cardId, 'pr:ready');
  assert.equal(runtime.agentRuns.length, 1);
  const saved = savedCard(runtime, cardId);
  assert.equal(saved.pending, 'follow');
  assert.ok(Math.abs(saved.claimedAt - Date.now()) < 5000);
  assert.ok(timers.some((t) => t.delay > CLAIM_TTL - 5000 && t.delay <= CLAIM_TTL));
  // Reporting following clears the clock from the record.
  await runtime.tool({ card_id: cardId, following: true });
  assert.equal(savedCard(runtime, cardId).claimedAt, undefined);
});

test('pr Skill allows simulator/sanitized screenshots directly while gating real data and waiting for answers', () => {
  const skill = readFileSync(new URL('../cindy-github/skills/pr/SKILL.md', import.meta.url), 'utf8');
  const publish = readFileSync(new URL('../cindy-github/skills/pr/references/publish.md', import.meta.url), 'utf8');
  assert.doesNotMatch(skill, /or attaches screenshots\./);
  assert.doesNotMatch(publish, /useful, approved visuals above/);
  assert.match(skill, /simulator\/emulator, mock, fixture, or redacted\/sanitized data[\s\S]{0,120}need no separate confirmation/);
  assert.match(skill, /real or unredacted user, account, machine, or private\/sensitive data/);
  assert.match(skill, /wait for the user's answer before pushing, opening or updating the PR, or posting the reply/);
  assert.match(publish, /simulator\/emulator, mock, fixture, or redacted\/sanitized data[\s\S]{0,160}may be attached directly without asking first/);
  assert.match(publish, /real or unredacted user, account, machine, or private\/sensitive data/);
  assert.match(publish, /never push, open\/update the PR, or post while waiting for the answer/);
});

test('source task heals a stale pre-upgrade peer card and switches to read-only reference instead of prOwnershipUnknown', async () => {
  const skillDir = '/approved skills/agent-skills/skills/_root__cindy-github--pr';
  const posixSingleHook = {
    command: `node '${skillDir}/scripts/pr-node.cjs' pr-heartbeat-gate.mjs ${PR42}`,
    timeoutMs: 180000,
  };
  for (const mode of ['click-follow', 'refresh-card']) {
    const { hostApi, calls, rows } = followScheduler({ skillDir, platform: 'darwin' });
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });

    // Source task displayed a dispatcher card (later stuck on prOwnershipUnknown),
    // while the dedicated task's card was left with a pre-upgrade single-quote hook error.
    const orig = await rt.tool({ repo: 'octo/repo', pr: 42, published: false, session_context: { session_id: 's-orig' } });
    const follow = await rt.tool({ repo: 'octo/repo', pr: 42, following: true, session_context: { session_id: 's-follow' } });

    const origKey = `pr-cards/${orig.callId}.json`;
    const followKey = `pr-cards/${follow.callId}.json`;
    const origSaved = JSON.parse(rt.files.get(origKey));
    origSaved.scheduleError = fill(zhCopy.prScheduleFailed, { detail: zhCopy.prOwnershipUnknown });
    origSaved.scheduleErrorSource = 'verify';
    origSaved.note = origSaved.scheduleError;
    rt.files.set(origKey, JSON.stringify(origSaved));

    const followSaved = JSON.parse(rt.files.get(followKey));
    followSaved.following = false;
    followSaved.followedEver = true;
    followSaved.scheduleId = null;
    followSaved.scheduleStatus = null;
    followSaved.scheduleError = fill(zhCopy.prScheduleFailed, { detail: zhCopy.prScheduleHookUnknown });
    followSaved.note = followSaved.scheduleError;
    delete followSaved.scheduleErrorSource;
    rt.files.set(followKey, JSON.stringify(followSaved));

    rows.set('sch-follow', {
      id: 'sch-follow', prompt: 'Follow ' + PR42, targetSessionId: 's-follow',
      recurring: true, status: 'active', prTrigger: { url: PR42, change: 'any' },
      preRunHook: posixSingleHook,
    });

    if (mode === 'click-follow') {
      await rt.click(orig.callId, 'pr:follow', { sessionId: 's-orig' });
      const origHtml = rt.lastCard(orig.callId).html;
      assert.match(origHtml, /其他任务正在跟进/, mode);
      assert.match(origHtml, /data-ghost-session-link="cindy:\/\/session\/s-follow"/, mode);
      assert.doesNotMatch(origHtml, /无法确认 PR 卡片所属任务/, mode);
      assert.doesNotMatch(origHtml, /data-ghost-action="pr:follow"/, mode);
    } else {
      const refreshed = await rt.tool({ card_id: orig.callId, pr: 42, to_latest: true, session_context: { session_id: 's-orig' } });
      assert.equal(refreshed.reply.ok, true, mode);
      assert.equal(refreshed.reply.result.disposition, 'existing_task', mode);
      assert.equal(refreshed.reply.result.card_id, orig.callId, mode);
      assert.equal(refreshed.reply.result.owner_card_id, follow.callId, mode);
      assert.equal(refreshed.reply.result.owner_session_id, 's-follow', mode);
      assert.equal(refreshed.reply.result.task_url, 'cindy://session/s-follow', mode);
      assert.equal(refreshed.reply.result.follow_claimed, false, mode);
      const movedHtml = rt.lastCard(refreshed.callId).html;
      assert.match(movedHtml, /其他任务正在跟进/, mode);
      assert.match(movedHtml, /data-ghost-session-link="cindy:\/\/session\/s-follow"/, mode);
      assert.doesNotMatch(movedHtml, /无法确认 PR 卡片所属任务/, mode);
    }

    // Both cards converged cleanly: source card cleared its stale error and peer card self-healed.
    const origAfter = savedCard(rt, orig.callId);
    assert.equal(origAfter.scheduleError, null, mode);
    assert.equal(origAfter.scheduleErrorSource, null, mode);
    assert.equal(origAfter.note, null, mode);

    const followAfter = savedCard(rt, follow.callId);
    assert.equal(followAfter.following, true, mode);
    assert.equal(followAfter.scheduleId, 'sch-follow', mode);
    assert.equal(followAfter.scheduleError, null, mode);
    assert.equal(followAfter.note, null, mode);
    assert.match(rt.lastCard(follow.callId).html, /data-ghost-live-label=/, mode);

    assert.equal(calls.includes('schedule_create'), false, mode);
    assert.equal(rt.agentRuns.length, 0, mode);
  }
});

test('live follow-up schedule in another task renders read-only existing_task even without an active peer card', async () => {
  const customHook = { command: 'node "/project/scripts/pr-heartbeat-gate.mjs" ' + PR42, timeoutMs: 180000 };
  for (const variant of ['missing-peer-card', 'custom-hook-peer-card', 'paused-other-task']) {
    const { hostApi, calls, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });

    let peerCardId = null;
    if (variant === 'custom-hook-peer-card') {
      const peer = await rt.tool({ repo: 'octo/repo', pr: 42, following: true, session_context: { session_id: 's-follow' } });
      peerCardId = peer.callId;
      rows.set('sch-b', taskSchedule('sch-b', 's-follow', customHook));
      const failed = await rt.tool({ card_id: peerCardId, session_context: { session_id: 's-follow' } });
      assert.equal(failed.reply.result.follow_state, 'unverified', variant);
    } else {
      const row = taskSchedule('sch-b', 's-follow');
      if (variant === 'paused-other-task') row.status = 'paused';
      rows.set('sch-b', row);
    }

    // Fresh open PR view in another task immediately recognizes the live schedule owner.
    const viewed = await rt.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's-orig' } });
    assert.equal(viewed.reply.result.disposition, 'existing_task', variant);
    assert.equal(viewed.reply.result.owner_session_id, 's-follow', variant);
    assert.equal(viewed.reply.result.task_url, 'cindy://session/s-follow', variant);
    assert.equal(viewed.reply.result.owner_card_id, peerCardId || undefined, variant);
    assert.equal(viewed.reply.result.follow_claimed, false, variant);
    assert.match(rt.lastCard(viewed.callId).html, variant === 'custom-hook-peer-card' ? /跟进待核实/ : /其他任务正在跟进/, variant);
    assert.doesNotMatch(rt.lastCard(viewed.callId).html, /这条跟进使用自定义检查/, variant);
    assert.match(rt.lastCard(viewed.callId).html, /data-ghost-session-link="cindy:\/\/session\/s-follow"/, variant);

    // Legacy client fallback click on "Open follow-up task" resolves the live owner too.
    await rt.click(viewed.callId, 'pr:open-task', { sessionId: 's-orig' });
    assert.equal(rt.agentRuns.length, 1, variant);
    assert.equal(rt.agentRuns[0].event.action, 'open-task', variant);
    assert.equal(rt.agentRuns[0].event.task_url, 'cindy://session/s-follow', variant);

    // Explicit claim_follow or published: true in a third task also returns existing_task without creating duplicates.
    const claimed = await rt.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's-third' } });
    assert.equal(claimed.reply.result.disposition, 'existing_task', variant);
    assert.equal(claimed.reply.result.follow_claimed, false, variant);
    const published = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, session_context: { session_id: 's-fourth' } });
    assert.equal(published.reply.result.disposition, 'existing_task', variant);

    // Clicking pr:follow on an already-saved idle card (both viewed and publishedHere) redirects instead of erroring or handing off.
    const idleCard = savedCard(rt, viewed.callId);
    idleCard.publishedHere = true;
    rt.files.set(`pr-cards/${viewed.callId}.json`, JSON.stringify(idleCard));
    await rt.click(viewed.callId, 'pr:follow', { sessionId: 's-orig' });
    assert.equal(rt.agentRuns.length, 1, variant);
    assert.match(rt.lastCard(viewed.callId).html, variant === 'custom-hook-peer-card' ? /跟进待核实/ : /其他任务正在跟进/, variant);
    assert.doesNotMatch(rt.lastCard(viewed.callId).html, /这条跟进使用自定义检查/, variant);
    assert.doesNotMatch(rt.lastCard(viewed.callId).html, /无法确认 PR 卡片所属任务/, variant);

    if (variant === 'custom-hook-peer-card') {
      // Peer card with custom hook must remain unverified/not-following rather than gaining Stop authority.
      const peerAfter = savedCard(rt, peerCardId);
      assert.equal(peerAfter.following, false, variant);
      assert.equal(peerAfter.scheduleId, null, variant);
    }
    assert.equal(calls.includes('schedule_create'), false, variant);
  }
});

// A task on computer A pushes to a PR whose follow-up runs on computer B (makecindy/cindy#16217):
// card files and default schedule reads are per computer, so A kept offering "Auto-follow" twice.
const remoteFollowGroup = (data) => ({ deviceId: 'studio', deviceName: 'Mac Studio', local: false, available: true, ok: true, data });
const remoteFollowRow = (status = 'active') => ({ ...taskSchedule('sch-remote', 'studio::s-remote'), status });

test('a follow-up running on another computer makes the card read-only, refuses claims and links to that computer', async () => {
  let remote = [remoteFollowRow()];
  let now = 1_800_000_000_000;
  const { hostApi, calls, remoteLookups } = followScheduler({ remoteGroups: () => [remoteFollowGroup(remote)] });
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } }, now: () => now });

  const viewed = await rt.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's-orig' } });
  assert.equal(viewed.reply.result.disposition, 'existing_task');
  assert.equal(viewed.reply.result.follow_claimed, false);
  assert.equal(viewed.reply.result.owner_session_id, 'studio::s-remote');
  assert.equal(viewed.reply.result.owner_device_name, 'Mac Studio');
  assert.equal(viewed.reply.result.task_url, 'cindy://session/s-remote?device=studio');
  assert.deepEqual(remoteLookups[0], { device: 'all', status: 'active', query: PR42 });
  const html = rt.lastCard(viewed.callId).html;
  assert.match(html, /Mac Studio 上的任务正在跟进/);
  assert.deepEqual(actionsOf(html), ['pr:open-task']);
  // Newer hosts navigate natively via the device-qualified session link; older hosts
  // strip that attribute and fall back to the pr:open-task click handoff below.
  assert.match(html, /data-ghost-action="pr:open-task" data-ghost-session-link="cindy:\/\/session\/s-remote\?device=studio"/);

  const claimed = await rt.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's-orig' } });
  assert.equal(claimed.reply.result.disposition, 'existing_task');
  assert.equal(claimed.reply.result.follow_claimed, false);

  await rt.click(viewed.callId, 'pr:follow', { sessionId: 's-orig' });
  assert.equal(rt.agentRuns.length, 0);
  assert.match(rt.lastCard(viewed.callId).html, /Mac Studio 上的任务正在跟进/);
  await rt.click(viewed.callId, 'pr:open-task', { sessionId: 's-orig' });
  assert.equal(rt.agentRuns.length, 1);
  assert.equal(rt.agentRuns[0].event.task_url, 'cindy://session/s-remote?device=studio');
  assert.equal(calls.includes('schedule_create'), false);

  // Once the follow-up there ends, this task's own card comes back (no stale read-only lock).
  remote = [];
  now += 61_000;
  const lookupsBefore = remoteLookups.length;
  await rt.click(viewed.callId, 'pr:open-task', { sessionId: 's-orig' });
  assert.equal(remoteLookups.length, lookupsBefore + 1);
  assert.equal(rt.agentRuns.length, 1);
  assert.equal(savedCard(rt, viewed.callId).remoteFollowOwner, undefined);
  assert.doesNotMatch(rt.lastCard(viewed.callId).html, /正在跟进/);
  assert.ok(actionsOf(rt.lastCard(viewed.callId).html).includes('pr:follow'));
});

test('a paused, unreachable or slow follow-up lookup on other computers never blocks following here', async () => {
  const variants = {
    paused: { remoteGroups: () => [remoteFollowGroup([remoteFollowRow('paused')])] },
    unreachable: { remoteGroups: () => [{ deviceId: 'studio', deviceName: 'Mac Studio', local: false, available: true, ok: false, code: 'REMOTE_UNAVAILABLE' }] },
    'old host': { remoteLookup: () => { throw new Error('PERMISSION_DENIED'); } },
    slow: { remoteLookup: () => new Promise(() => {}) },
  };
  for (const [label, scheduler] of Object.entries(variants)) {
    const { hostApi, calls, remoteLookups } = followScheduler(scheduler);
    const rt = createPrRuntime({
      github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } },
      // Fire only the lookup's wait budget now; other timers keep their usual test handling.
      onTimer: (fn, delay) => (delay === 5000 ? (Promise.resolve().then(fn), 0) : delay >= 300_000 ? 0 : setTimeout(fn, delay)),
    });
    const viewed = await rt.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's-orig' } });
    assert.equal(viewed.reply.result.disposition, undefined, label);
    assert.ok(actionsOf(rt.lastCard(viewed.callId).html).includes('pr:follow'), label);
    const claimed = await rt.tool({ card_id: viewed.callId, repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's-orig' } });
    assert.equal(claimed.reply.result.follow_claimed, true, label);
    assert.equal(remoteLookups.length, 1, label + ': the claim reuses the lookup made seconds earlier');
    assert.equal(calls.includes('schedule_create'), false, label);
  }
});

test('start adopts a same-session paused schedule and fails closed when a foreign schedule is deleted mid-check or ambiguous', async () => {
  // 1) Same-session paused schedule discovered on pr:follow adopts paused state instead of throwing prOwnershipUnknown.
  {
    const { hostApi, calls, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: false } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.set('paused-mine', { ...taskSchedule('paused-mine', 's1'), status: 'paused' });
    await rt.click(opened.callId, 'pr:follow');
    const card = savedCard(rt, opened.callId);
    assert.equal(card.scheduleId, 'paused-mine');
    assert.equal(card.following, false);
    assert.equal(card.scheduleStatus, 'paused');
    assert.equal(card.scheduleError, null);
    assert.match(rt.lastCard(opened.callId).html, /跟进已暂停/);
    assert.match(rt.lastCard(opened.callId).html, /data-ghost-action="pr:resume"/);
    assert.equal(calls.includes('schedule_create'), false);
    assert.equal(calls.includes('schedule_resume'), false);
  }

  // 2) Foreign schedule deleted between schedule_list and schedule_get must not produce a ghost existing_task reference.
  {
    const { hostApi, rows } = followScheduler({
      beforeGet(liveRows, id) {
        if (id === 'vanishing') liveRows.delete(id);
      },
    });
    rows.set('vanishing', taskSchedule('vanishing', 's-other'));
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: false } } });
    const viewed = await rt.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's-orig' } });
    assert.equal(viewed.reply.result.disposition, undefined);
    assert.doesNotMatch(rt.lastCard(viewed.callId).html, /其他任务正在跟进/);
  }

  // 3) Multiple schedules or an expired foreign schedule never redirect as a single active owner.
  for (const [label, list] of [
    ['ambiguous', [taskSchedule('a', 's-other'), taskSchedule('b', 's-other-2')]],
    ['expired', [{ ...taskSchedule('exp', 's-other'), status: 'expired' }]],
  ]) {
    const { hostApi, calls, rows } = followScheduler();
    for (const r of list) rows.set(r.id, r);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, session_context: { session_id: 's-orig' } });
    assert.equal(opened.reply.result.disposition, undefined, label);
    assert.equal(opened.reply.result.follow_state, 'failed', label);
    assert.match(opened.reply.result.note, /属于别的任务/, label);
    assert.equal(calls.includes('schedule_create'), false, label);
  }
});

const oneShotCheck = (id, session, status) => ({
  id, name: 'CI check', prompt: 'Check CI on ' + PR42 + ' once.', targetSessionId: session, recurring: false, status,
});

test('a one-shot automation that mentions the PR never counts as its follow-up', async () => {
  // Publishing starts following although a temporary check for the same PR is still listed.
  for (const [session, status] of [['s1', 'expired'], ['s1', 'active'], ['s-other', 'expired'], ['s-other', 'active']]) {
    const label = `${session} ${status}`;
    const { hostApi, calls, rows } = followScheduler();
    const check = oneShotCheck('ci-check', session, status);
    rows.set(check.id, check);
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.follow_state, 'active', label);
    const card = savedCard(rt, opened.callId);
    assert.equal(card.scheduleId, 'sch-1', label);
    assert.equal(card.scheduleError, null, label);
    assert.equal(calls.filter((c) => c === 'schedule_create').length, 1, label);
    assert.deepEqual(rows.get('ci-check'), check, label);
  }

  // This task's real follow-up is adopted instead of being reported as ambiguous.
  {
    const { hostApi, calls, rows } = followScheduler();
    rows.set('ci-check', oneShotCheck('ci-check', 's1', 'expired'));
    rows.set('mine', taskSchedule('mine', 's1'));
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: false } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    await rt.click(opened.callId, 'pr:follow');
    assert.equal(savedCard(rt, opened.callId).scheduleId, 'mine');
    assert.equal(calls.includes('schedule_create'), false);
  }

  // A failed creation reports its own cause, not an ownership problem.
  {
    const { hostApi, rows } = followScheduler({ reject: true });
    rows.set('ci-check', oneShotCheck('ci-check', 's1', 'expired'));
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.follow_state, 'failed');
    assert.equal(savedCard(rt, opened.callId).scheduleErrorSource, 'create');
    assert.match(opened.reply.result.note, /scheduler unavailable/);
  }
});

test('a card already blocked by a one-shot automation recovers on refresh and can be followed again', async () => {
  for (const claim of [false, true]) {
    const { hostApi, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: false } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    rows.set('ci-check', oneShotCheck('ci-check', 's1', 'expired'));
    const stuck = savedCard(rt, opened.callId);
    stuck.scheduleError = stuck.note = fill(zhCopy.prScheduleFailed, { detail: zhCopy.prOwnershipUnknown });
    stuck.scheduleErrorSource = 'verify';
    stuck.managedFollow = true;
    rt.files.set(`pr-cards/${opened.callId}.json`, JSON.stringify(stuck));

    const refreshed = await rt.tool({ card_id: opened.callId, ...(claim ? { claim_follow: true } : {}) });
    assert.equal(savedCard(rt, opened.callId).scheduleError, null);
    assert.equal(refreshed.reply.result.note, undefined);
    if (claim) {
      assert.equal(refreshed.reply.result.follow_claimed, true);
    } else {
      await rt.click(opened.callId, 'pr:follow');
      assert.equal(savedCard(rt, opened.callId).following, true);
    }
  }
});

test('follow errors tell unreadable card records apart from an automation owned by another task', async () => {
  // A recurring automation of another task still blocks, and the message names it.
  {
    const { hostApi, calls, rows } = followScheduler();
    rows.set('patrol', { id: 'patrol', prompt: 'Watch ' + PR42, targetSessionId: 's-other', recurring: true, status: 'active' });
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.follow_state, 'failed');
    assert.equal(calls.includes('schedule_create'), false);
    assert.equal(savedCard(rt, opened.callId).scheduleError,
      fill(zhCopy.prScheduleFailed, { detail: fill(zhCopy.prFollowOtherTask, { id: 'patrol' }) }));
  }
  // A dedicated follow-up rebound to the publishing task is not reported as another task's.
  {
    const { hostApi, rows } = followScheduler({ supportsDedicatedSession: true });
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true, independentFollow: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    const { scheduleId, scheduleTargetSessionId } = savedCard(rt, opened.callId);
    assert.ok(scheduleTargetSessionId);
    rows.get(scheduleId).targetSessionId = 's1';
    const refreshed = await rt.tool({ card_id: opened.callId });
    assert.ok(JSON.stringify(refreshed.reply).includes(zhCopy.prOwnershipUnknown));
  }
  // Card records that cannot be read say so; nothing is started.
  {
    const { hostApi, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } }, failReads: (path) => path === 'pr-cards/broken.json' });
    rt.files.set('pr-cards/broken.json', '{}');
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.ok, false);
    assert.ok(JSON.stringify(opened.reply).includes(zhCopy.prCardRecordsUnreadable));
    assert.equal(calls.includes('schedule_create'), false);
  }
  // Saved errors are cut at 160 characters: the advice must survive a full automation ID in every language.
  const messages = createRuntime().context.MESSAGES;
  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    const text = fill(messages[locale].prFollowOtherTask, { id: '0'.repeat(36) });
    assert.ok(text.length <= 160, `${locale}: ${text.length}`);
    assert.ok(messages[locale].prCardRecordsUnreadable, locale);
  }
});

test('stale peer card whose bound schedule was rebound, deleted, or expired never locks out follow-up recovery', async () => {
  // 1) Schedule rebound from a deleted/old task to the new task (paused or active):
  // new task adopts the bound schedule and clears the stale peer card instead of returning existing_task.
  for (const status of ['paused', 'active']) {
    const { hostApi, calls, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const oldCard = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, session_context: { session_id: 's-deleted' } });
    const schId = savedCard(rt, oldCard.callId).scheduleId;
    assert.ok(schId, status);

    // Simulate old task deleted -> schedule rebound to the new recovery task 's-new'.
    const liveRow = rows.get(schId);
    rows.set(schId, { ...liveRow, targetSessionId: 's-new', status });

    const takeover = await rt.tool({
      repo: 'octo/repo',
      pr: 42,
      ...(status === 'active' ? { following: true } : { claim_follow: true }),
      session_context: { session_id: 's-new' },
    });
    assert.equal(takeover.reply.result.disposition, undefined, status);
    assert.equal(takeover.reply.result.follow_state, status, status);
    const newSaved = savedCard(rt, takeover.callId);
    assert.equal(newSaved.sessionId, 's-new', status);
    assert.equal(newSaved.scheduleId, schId, status);
    assert.equal(newSaved.following, status === 'active', status);
    assert.equal(newSaved.scheduleStatus, status === 'active' ? null : 'paused', status);
    assert.doesNotMatch(rt.lastCard(takeover.callId).html, /其他任务正在跟进/, status);
    assert.doesNotMatch(rt.lastCard(takeover.callId).html, /s-deleted/, status);
    if (status === 'paused') {
      assert.match(rt.lastCard(takeover.callId).html, /data-ghost-action="pr:resume"/, status);
    } else {
      assert.match(rt.lastCard(takeover.callId).html, /data-ghost-live-label=/, status);
    }

    // Old peer card is cleared so future refreshes stay clean.
    const oldAfter = savedCard(rt, oldCard.callId);
    assert.equal(oldAfter.following, false, status);
    assert.equal(oldAfter.scheduleId, null, status);
    assert.equal(calls.filter((c) => c === 'schedule_create').length, 1, status);
  }

  // 2) The live scheduler confirms deletion, expiry or a different PR target.
  for (const mode of ['deleted', 'expired', 'different-pr']) {
    const { hostApi, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const oldCard = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, session_context: { session_id: 's-deleted' } });
    const schId = savedCard(rt, oldCard.callId).scheduleId;
    if (mode === 'deleted') rows.delete(schId);
    else if (mode === 'expired') rows.set(schId, { ...rows.get(schId), status: 'expired' });
    else rows.set(schId, {
      ...rows.get(schId),
      prTrigger: { url: 'https://github.com/octo/repo/pull/43', change: 'any' },
      preRunHook: { command: 'node "/project/scripts/check.mjs"', timeoutMs: 180000 },
    });

    const viewed = await rt.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's-new' } });
    assert.equal(viewed.reply.result.disposition, undefined, mode);
    assert.doesNotMatch(rt.lastCard(viewed.callId).html, /其他任务正在跟进/, mode);
    const oldAfter = savedCard(rt, oldCard.callId);
    assert.equal(oldAfter.following, false, mode);
    assert.equal(oldAfter.scheduleId, null, mode);
  }

  // 3) Bound schedule rebound to a third task: stale peer card clears and reference points to the real third task.
  {
    const { hostApi, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const oldCard = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, session_context: { session_id: 's-deleted' } });
    const schId = savedCard(rt, oldCard.callId).scheduleId;
    rows.set(schId, { ...rows.get(schId), targetSessionId: 's-third', status: 'active' });

    const viewed = await rt.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's-viewer' } });
    assert.equal(viewed.reply.result.disposition, 'existing_task');
    assert.equal(viewed.reply.result.owner_session_id, 's-third');
    assert.equal(viewed.reply.result.task_url, 'cindy://session/s-third');
    assert.match(rt.lastCard(viewed.callId).html, /data-ghost-session-link="cindy:\/\/session\/s-third"/);
    assert.equal(savedCard(rt, oldCard.callId).scheduleId, null);
  }

  // 4) Clicking a stale reference card after schedule was rebound to this task adopts it instead of handing off dead link.
  {
    const { hostApi, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const oldCard = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, session_context: { session_id: 's-deleted' } });
    const schId = savedCard(rt, oldCard.callId).scheduleId;
    // Viewer first gets a reference card while old task still owns the schedule.
    const refCard = await rt.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's-new' } });
    assert.equal(refCard.reply.result.disposition, 'existing_task');
    // Now schedule is rebound (paused) to s-new, and user clicks the card button.
    rows.set(schId, { ...rows.get(schId), targetSessionId: 's-new', status: 'paused' });
    await rt.click(refCard.callId, 'pr:open-task', { sessionId: 's-new' });
    assert.equal(rt.agentRuns.length, 0);
    assert.equal(savedCard(rt, refCard.callId).scheduleId, schId);
    assert.equal(savedCard(rt, refCard.callId).scheduleStatus, 'paused');
    assert.equal(savedCard(rt, oldCard.callId).scheduleId, null);
    assert.match(rt.lastCard(refCard.callId).html, /data-ghost-action="pr:resume"/);
  }

  // 5) Scheduler read failure fails closed and preserves existing_task without releasing ownership.
  {
    let failGet = false;
    const { hostApi, rows } = followScheduler({
      beforeGet() {
        if (failGet) throw new Error('scheduler unavailable');
      },
    });
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const oldCard = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, session_context: { session_id: 's-old' } });
    const schId = savedCard(rt, oldCard.callId).scheduleId;
    assert.ok(rows.has(schId));
    failGet = true;

    const blocked = await rt.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's-new' } });
    assert.equal(blocked.reply.result.disposition, 'existing_task');
    assert.equal(blocked.reply.result.owner_session_id, 's-old');
    assert.equal(savedCard(rt, oldCard.callId).scheduleId, schId);
  }
});

test('a live peer schedule with an unverified hook keeps its reservation on claim and card click', async () => {
  for (const [label, status, command, trigger] of [
    ['absolute node', 'active', '/usr/bin/node "/plugin/scripts/pr-node.cjs" pr-heartbeat-gate.mjs ' + PR42, { url: PR42, change: 'any' }],
    ['custom hook without PR trigger', 'paused', 'node "/project/scripts/check.mjs"', undefined],
  ]) {
    const { hostApi, rows, calls } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
    const owner = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, session_context: { session_id: 's-owner' } });
    const viewer = await rt.tool({ repo: 'octo/repo', pr: 42, session_context: { session_id: 's-viewer' } });
    const original = savedCard(rt, owner.callId);
    const scheduleId = original.scheduleId;
    assert.ok(scheduleId, label);
    const row = { ...rows.get(scheduleId), status, preRunHook: { command, timeoutMs: 180000 }, prTrigger: trigger };
    rows.set(scheduleId, row);
    calls.length = 0;

    const claimed = await rt.tool({ repo: 'octo/repo', pr: 42, claim_follow: true, session_context: { session_id: 's-claimant' } });
    assert.equal(claimed.reply.result.owner_session_id, 's-owner', label);
    assert.equal(claimed.reply.result.follow_claimed, false, label);
    assert.match(rt.lastCard(claimed.callId).html, /跟进待核实/, label);
    assert.deepEqual(savedCard(rt, owner.callId), original, label);

    await rt.click(viewer.callId, 'pr:follow', { sessionId: 's-viewer' });
    assert.match(rt.lastCard(viewer.callId).html, /跟进待核实/, label);
    assert.deepEqual(savedCard(rt, owner.callId), original, label);
    assert.deepEqual(rows.get(scheduleId), row, label);
    assert.deepEqual(calls, ['schedule_get', 'schedule_get'], label);
  }
});

test('A1 decoupling hands off to an independent worktree PR task only for setting, goal_active, or multi_pr_session', async () => {
  // 1) Ordinary single-PR session keeps default in-session native follow-up (no follow_handoff).
  {
    const { hostApi, calls, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true, autoRename: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(opened.reply.result.follow_handoff, undefined);
    assert.equal(opened.reply.result.follow_state, 'active');
    assert.equal(rows.size, 1);
    assert.equal(calls.filter((c) => c === 'schedule_create').length, 1);
    // Single schedule_list before creation (plus post-create verification list) — no duplicate pre-check.
    assert.equal(calls.filter((c) => c === 'schedule_list').length, 2);
  }

  // 2) Setting "independentFollow" ON (toggled via prset:independent) decouples & skips source rename;
  // on an older host without dedicatedSession support, never binds to source task and falls back to follow_handoff.
  {
    const { hostApi, createAttempts, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true, autoRename: true } } });
    const ask = await rt.tool({ repo: 'octo/repo', head: 'feat/decouple' });
    await rt.click(ask.callId, 'prui:settings');
    await rt.click(ask.callId, 'prset:scope:global');
    await rt.click(ask.callId, 'prset:followMode:independent');
    assert.equal(rt.kv.prCard.independentFollow, true);
    const opened = await rt.tool({ card_id: ask.callId, pr: 42, published: true });
    assert.deepEqual(opened.reply.result.follow_handoff, {
      recommended: true,
      reason: 'setting',
      pr_url: 'https://github.com/octo/repo/pull/42',
      repo: 'octo/repo',
      pr_number: 42,
      title: '#42 Built-in PR skill',
    });
    assert.equal(opened.reply.result.settings.independent_follow, true);
    assert.equal(opened.reply.result.todo.length, 1);
    assert.match(opened.reply.result.todo[0], /独立跟进任务.*use_worktree: true/);
    assert.ok(createAttempts.every((a) => Boolean(a.dedicatedSession) && a.targetSessionId === undefined));
    assert.equal(rows.size, 0);
  }

  // 3) Host-injected session_context.goal_active=true automatically decouples without changing default user settings.
  {
    const { hostApi, createAttempts, rows } = followScheduler();
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true, autoRename: true } } });
    const opened = await rt.tool({
      repo: 'octo/repo', pr: 42, published: true,
      session_context: { session_id: 's1', goal_active: true },
    });
    assert.equal(opened.reply.result.follow_handoff.recommended, true);
    assert.equal(opened.reply.result.follow_handoff.reason, 'goal_active');
    assert.equal(opened.reply.result.todo.length, 1);
    assert.match(opened.reply.result.todo[0], /独立跟进任务.*use_worktree: true/);
    assert.ok(createAttempts.every((a) => Boolean(a.dedicatedSession) && a.targetSessionId === undefined));
    assert.equal(rows.size, 0);
  }

  // 4) Same session already holding another active PR schedule decouples with reason='multi_pr_session'
  // even if the agent mistakenly passed following: false at publish time.
  {
    const { hostApi, createAttempts, rows } = followScheduler();
    rows.set('sch-other', taskSchedule('sch-other', 's1', {
      command: 'node "/approved skills/agent-skills/skills/_root__cindy-github--pr/scripts/pr-node.cjs" pr-heartbeat-gate.mjs https://github.com/octo/repo/pull/10',
      timeoutMs: 180000,
    }));
    rows.get('sch-other').prTrigger = { url: 'https://github.com/octo/repo/pull/10', change: 'any' };
    const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true, autoRename: true } } });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, following: false });
    assert.equal(opened.reply.result.follow_handoff.recommended, true);
    assert.equal(opened.reply.result.follow_handoff.reason, 'multi_pr_session');
    assert.equal(opened.reply.result.follow_handoff.active_session_pr_schedules, 1);
    assert.ok(createAttempts.every((a) => Boolean(a.dedicatedSession) && a.targetSessionId === undefined));
    assert.equal(rows.size, 1);
  }
});

test('Scheme B auto-merge lives in 3-scope gear settings, keeps the main card clean, requires explicit human clicks, isolates per-repo scope, rolls back on sync failure, and invalidates on PR changes', async () => {
  const syncCalls = [];
  let failSync = false;
  const { hostApi, rows } = followScheduler();
  const baseNodeRequest = hostApi.node.request;
  hostApi.node.request = async (req) => {
    if (req.method === 'syncAutoMergePolicy') {
      syncCalls.push(req.params);
      if (failSync) return { ok: false, error: 'disk full' };
      return { ok: true, result: { ok: true } };
    }
    return baseNodeRequest(req);
  };

  const rt = mergeablePrRuntime({ hostApi, kv: { prCard: { autoFollow: true } } });
  rt.viewer.login = 'octocat';
  // Start with a viewed (unfollowed, publishedHere=false) card; enabling PR auto-merge cannot auto-start follow-up until publishedHere or follow is started.
  const cardId = (await rt.tool({ repo: 'octo/repo', pr: 42 })).reply.result.card_id;

  // 1) Main card face stays clean when readyAction is default (notify): no footer button and no unsolicited hint.
  assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="pr:auto-merge-(?:on|off)"/);
  assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:/);
  assert.equal(visibleText(rt.lastCard(cardId).html).some((line) => line.includes(zhCopy.prAutoMergeNeedsFollow)), false);

  // Opening gear settings exposes the unified 3-way prset:readyAction:* control (notify selected, inherited from global).
  await rt.click(cardId, 'prui:settings');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:notify"[^>]*data-ghost-selected/);
  assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:merge"[^>]*data-ghost-selected/);
  await rt.click(cardId, 'prset:readyAction:merge');
  assert.equal(syncCalls.length, 0);
  assert.equal(savedCard(rt, cardId).autoMerge, undefined);
  assert.ok(visibleText(rt.lastCard(cardId).html).some((line) => line.includes(zhCopy.prAutoMergeNeedsFollow)));

  // Mark publishedHere and start follow-up cleanly.
  const viewedSaved = savedCard(rt, cardId);
  viewedSaved.publishedHere = true;
  rt.files.set(`pr-cards/${cardId}.json`, JSON.stringify(viewedSaved));
  await rt.click(cardId, 'pr:follow');
  assert.equal(rows.size, 1);
  assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="pr:auto-merge-(?:on|off)"/);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:notify"[^>]*data-ghost-selected/);

  // 2) Missing userActionToken is rejected with zero sync calls.
  await rt.click(cardId, 'prset:readyAction:merge', { userActionToken: undefined });
  assert.equal(syncCalls.length, 0);
  assert.equal(savedCard(rt, cardId).autoMerge, undefined);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:notify"[^>]*data-ghost-selected/);

  // 3) Explicit human click on the settings segment enables per-PR auto-merge and syncs policy.
  await rt.click(cardId, 'prset:readyAction:merge');
  assert.equal(syncCalls.length, 1);
  assert.equal(syncCalls[0].op, 'set-pr');
  assert.equal(syncCalls[0].repo, 'octo/repo');
  assert.equal(syncCalls[0].number, 42);
  assert.equal(syncCalls[0].actor, 'octocat');
  assert.equal(syncCalls[0].base, 'main');
  assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="pr:auto-merge-(?:on|off)"/);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:merge"[^>]*data-ghost-selected/);
  assert.ok(visibleText(rt.lastCard(cardId).html).some((line) => line.includes(zhCopy.prAutoMergeActive)));

  // Switching back to notify via settings fails closed when clear-pr fails, and clears cleanly once sync succeeds.
  failSync = true;
  await rt.click(cardId, 'prset:readyAction:notify');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:merge"[^>]*data-ghost-selected/);
  assert.ok(visibleText(rt.lastCard(cardId).html).some((line) => line.includes(zhCopy.prAutoMergeFailed)));
  failSync = false;
  await rt.click(cardId, 'prset:readyAction:notify');
  assert.equal(syncCalls.at(-1).op, 'clear-pr');
  assert.equal(savedCard(rt, cardId).autoMerge, undefined);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:notify"[^>]*data-ghost-selected/);
  assert.equal(visibleText(rt.lastCard(cardId).html).some((line) => line.includes(zhCopy.prAutoMergeActive)), false);

  // Legacy prset:autoMerge and pr:auto-merge-on / pr:auto-merge-off actions from pre-existing cards remain compatible.
  await rt.click(cardId, 'pr:auto-merge-on');
  assert.equal(syncCalls.at(-1).op, 'set-pr');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:merge"[^>]*data-ghost-selected/);

  // A stopped/paused live schedule invalidates a stale pr:auto-merge-on click without persisting policy.
  rows.get('sch-1').status = 'paused';
  const syncCountBeforePaused = syncCalls.length;
  await rt.click(cardId, 'pr:auto-merge-on');
  assert.equal(syncCalls.length, syncCountBeforePaused);
  rows.get('sch-1').status = 'active';

  // 4) Failed policy clear keeps a pending revocation; later refresh retries even if base returns.
  rt.pr.baseRef.name = rt.pr.baseRefName = 'release';
  failSync = true;
  await rt.tool({ card_id: cardId });
  assert.equal(savedCard(rt, cardId).autoMerge.revokePending, true);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:notify"[^>]*data-ghost-selected/);
  rt.pr.baseRef.name = rt.pr.baseRefName = 'main';
  failSync = false;
  await rt.tool({ card_id: cardId });
  assert.equal(savedCard(rt, cardId).autoMerge, undefined);
  assert.equal(syncCalls.at(-1).op, 'clear-pr');

  // 5) Per-repo toggle (via prset:scope:repo) requires userActionToken, rolls back on sync failure,
  //    propagates to this PR as inherited from repo, and applies strictly to this exact repo.
  await rt.click(cardId, 'prset:scope:repo');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:notify"[^>]*data-ghost-selected/);
  const syncCountBeforeNoToken = syncCalls.length;
  await rt.click(cardId, 'prset:readyAction:merge', { userActionToken: undefined });
  assert.equal(syncCalls.length, syncCountBeforeNoToken);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:notify"[^>]*data-ghost-selected/);

  failSync = true;
  await rt.click(cardId, 'prset:readyAction:merge');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:notify"[^>]*data-ghost-selected/);
  assert.ok(visibleText(rt.lastCard(cardId).html).some((line) => line.includes(zhCopy.prAutoMergeFailed)));

  failSync = false;
  await rt.click(cardId, 'prset:readyAction:merge');
  assert.equal(syncCalls.at(-1).op, 'set-repo');
  assert.equal(syncCalls.at(-1).repo, 'octo/repo');
  assert.equal(syncCalls.at(-1).actor, 'octocat');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:merge"[^>]*data-ghost-selected/);
  assert.ok(visibleText(rt.lastCard(cardId).html).some((line) => line.includes(zhCopy.prAutoMergeRepoActive)));

  // Another repo sharing a KV with octo/repo enabled MUST NOT inherit octo/repo's auto-merge setting!
  const otherRt = createPrRuntime({
    github: prGraphql({ owner: 'other', repo: 'proj', number: 9 }),
    hostApi,
    kv: { prCard: { autoMergeRepos: { 'octo/repo': { enabled: true, actor: 'octocat', authorizedAt: 1 } } } },
  });
  const otherCard = await otherRt.tool({ repo: 'other/proj', pr: 9 });
  assert.equal(visibleText(otherRt.lastCard(otherCard.callId).html).some((line) => line.includes(zhCopy.prAutoMergeRepoActive)), false);

  // Per-PR explicit opt-out (deny-pr) overrides repo auto-merge ON cleanly, and reset restores repo inheritance!
  await rt.click(cardId, 'prset:scope:pr');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:merge"[^>]*data-ghost-selected/);
  await rt.click(cardId, 'prset:readyAction:notify');
  assert.equal(syncCalls.at(-1).op, 'deny-pr');
  assert.equal(savedCard(rt, cardId).overrides.autoMerge.enabled, false);
  assert.equal(savedCard(rt, cardId).overrides.autoMerge.readyAction, 'notify');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:notify"[^>]*data-ghost-selected/);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:reset:readyAction"/);
  await rt.click(cardId, 'prset:reset:readyAction');
  assert.equal(syncCalls.at(-1).op, 'clear-pr');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:merge"[^>]*data-ghost-selected/);

  // Toggling repo back to notify clears the repo policy (legacy prset:autoMerge still works too).
  await rt.click(cardId, 'prset:scope:repo');
  await rt.click(cardId, 'prset:autoMerge');
  assert.equal(syncCalls.at(-1).op, 'clear-repo');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:notify"[^>]*data-ghost-selected/);

  // Draft cards disable ONLY the Merge segment (notify/silent remain clickable); merged/closed cards disable all 3 segments.
  await rt.click(cardId, 'prset:scope:pr');
  rt.pr.isDraft = true;
  await rt.tool({ card_id: cardId });
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:merge"[^>]*disabled/);
  assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:silent"[^>]*disabled/);
  rt.pr.isDraft = false;
  rt.pr.state = 'MERGED';
  rt.pr.merged = true;
  await rt.tool({ card_id: cardId });
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:merge"[^>]*disabled/);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:notify"[^>]*disabled/);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:silent"[^>]*disabled/);
});

test('PR card status refresh uses the host-issued click ID instead of the original tool call ID', async () => {
  const requests = [];
  let title = 'Before refresh';
  const rt = createPrRuntime({
    github(request) {
      requests.push(request);
      return prGraphql({ title })(request);
    },
  });
  const { callId } = await rt.tool({ repo: 'octo/repo', pr: '42' });
  assert.equal(requests[0].callId, callId);

  const spawnCallId = callId + '::refresh';
  requests.length = 0;
  title = 'After refresh';
  await rt.click(callId, 'pr:refresh', { spawnCallId });
  assert.ok(requests.length > 0);
  for (const request of requests) assert.equal(request.callId, spawnCallId);
  assert.match(rt.lastCard(callId).html, /After refresh/);
});

test('GraphQL RATE_LIMITED falls back to REST with ETag 304, preserves auto-follow, and auto-recovers on reset timer', async () => {
  const { hostApi, calls } = followScheduler();
  const requests = [];
  const timers = [];
  let now = Date.now();
  const resetSec = Math.floor((now + 60_000) / 1000);
  let graphqlLimited = true;
  let restHits = 0;

  const rt = createPrRuntime({
    hostApi,
    now: () => now,
    kv: { prCard: { autoFollow: true, autoRename: true } },
    onTimer(fn, delay) {
      timers.push({ fn, delay });
      return timers.length;
    },
    github(request) {
      requests.push(request);
      if (request.url === 'https://api.github.com/graphql') {
        if (graphqlLimited) {
          return {
            ok: true,
            status: 200,
            headers: {
              'x-ratelimit-resource': 'graphql',
              'x-ratelimit-remaining': '0',
              'x-ratelimit-limit': '5000',
              'x-ratelimit-reset': String(resetSec),
            },
            body: JSON.stringify({
              errors: [{ type: 'RATE_LIMITED', message: 'API rate limit already exceeded for user ID 99999.' }],
            }),
          };
        }
        return prGraphql({ owner: 'octo', repo: 'repo', number: 108, title: 'docs: sample workflow', ci: 'SUCCESS', threads: [false] })(request);
      }
      if (request.url === 'https://api.github.com/repos/octo/repo/pulls/108') {
        restHits += 1;
        if (request.headers['If-None-Match'] === '"pr-108-v1"') {
          return { ok: true, status: 304, headers: { etag: '"pr-108-v1"', 'x-ratelimit-resource': 'core', 'x-ratelimit-remaining': '4990' }, body: '' };
        }
        return {
          ok: true,
          status: 200,
          headers: { etag: '"pr-108-v1"', 'x-ratelimit-resource': 'core', 'x-ratelimit-remaining': '4990' },
          body: JSON.stringify({
            number: 108,
            title: 'docs: sample workflow',
            html_url: 'https://github.com/octo/repo/pull/108',
            state: 'open',
            draft: false,
            merged: false,
            mergeable: true,
            mergeable_state: 'clean',
            base: { ref: 'main' },
            head: { ref: 'feat/sample-workflow' },
          }),
        };
      }
      throw new Error(`unexpected request ${request.url}`);
    },
  });

  const published = await rt.tool({ repo: 'octo/repo', pr: '108', published: true });
  assert.equal(published.reply.ok, true);
  assert.equal(published.reply.result.stage, 'open');
  assert.equal(published.reply.result.status_degraded, true);
  assert.equal(published.reply.result.rate_limited, true);
  assert.equal(published.reply.result.follow_state, 'active');
  assert.ok(calls.includes('schedule_create'), 'REST fallback must still start native auto-follow');
  const html = rt.lastCard(published.callId).html;
  assert.match(html, /#108/);
  assert.match(html, /docs: sample workflow/);
  assert.match(html, /data-ghost-action="pr:refresh"/);
  assert.match(html, /已改用基础接口显示卡片/);
  assert.doesNotMatch(html, /没有待处理意见/, 'degraded REST snapshot must not render a fake green 0 threads');
  const refreshTimers = timers.filter((t) => t.delay >= 5_000);
  assert.equal(refreshTimers.length, 1, 'should arm automatic refresh timer for GraphQL reset');

  // Second ordinary tool refresh while GraphQL bucket is still backed off skips GraphQL completely and gets REST 304.
  const gqlCountBefore = requests.filter((r) => r.url === 'https://api.github.com/graphql').length;
  await rt.tool({ card_id: published.callId });
  assert.equal(
    requests.filter((r) => r.url === 'https://api.github.com/graphql').length,
    gqlCountBefore,
    'active GraphQL backoff must not hammer /graphql again before reset',
  );
  assert.equal(restHits, 2);
  assert.equal(requests.at(-1).headers['If-None-Match'], '"pr-108-v1"');

  // Simulate quota reset + timer firing: GraphQL recovers, degraded note clears, full status renders.
  graphqlLimited = false;
  now = resetSec * 1000 + 2_000;
  requests.length = 0;
  await timers.at(-1).fn();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.ok(requests.length > 0);
  for (const request of requests) assert.equal(Object.hasOwn(request, 'callId'), false);
  const recoveredHtml = rt.lastCard(published.callId).html;
  assert.doesNotMatch(recoveredHtml, /已改用基础接口显示卡片/);
  assert.match(recoveredHtml, /1 条意见待处理/);
});

test('rate-limited publication retains its explicit auto-merge opt-out and syncs it before following', async () => {
  const { hostApi, calls } = followScheduler();
  const nodeRequest = hostApi.node.request;
  let denyAvailable = false;
  hostApi.node.request = async (req) => {
    if (req.method !== 'syncAutoMergePolicy') return nodeRequest(req);
    calls.push(req.params.op);
    return { ok: denyAvailable };
  };
  const resetSec = Math.floor((Date.now() + 120_000) / 1000);
  let rateLimited = true;
  const timers = [];

  const rt = createPrRuntime({
    hostApi,
    kv: { prCard: { autoFollow: true, autoMergeGlobal: { enabled: true, actor: 'octocat', authorizedAt: 1 } } },
    onTimer(fn, delay) {
      timers.push({ fn, delay });
      return timers.length;
    },
    github(request) {
      if (rateLimited) {
        const resource = request.url.endsWith('/graphql') ? 'graphql' : 'core';
        return {
          ok: true,
          status: 403,
          headers: {
            'x-ratelimit-resource': resource,
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(resetSec),
          },
          body: JSON.stringify({ message: 'API rate limit exceeded' }),
        };
      }
      return prGraphql({ owner: 'octo', repo: 'repo', number: 108, title: 'docs: sample workflow', ci: 'SUCCESS' })(request);
    },
  });

  const { callId: cardId } = await rt.tool({ repo: 'octo/repo', head: 'feat/sample-workflow', base: 'main' });
  await rt.click(cardId, 'prui:settings');
  await rt.click(cardId, 'prset:autoMerge');
  const pendingDenial = savedCard(rt, cardId).overrides.autoMerge;
  assert.equal(pendingDenial.enabled, false);
  assert.equal(pendingDenial.pendingSync, true);
  const published = await rt.tool({
    card_id: cardId,
    repo: 'octo/repo',
    pr: '108',
    published: true,
    title: 'docs: sample workflow',
    draft: false,
    head: 'feat/sample-workflow',
    base: 'main',
    commits: 1,
    files_total: 18,
  });

  assert.equal(published.reply.ok, true, 'published PR card must never fail/disappear on rate limit');
  assert.equal(published.reply.result.stage, 'unverified');
  assert.equal(published.reply.result.status_pending, true);
  assert.equal(published.reply.result.rate_limited, true);
  assert.ok(published.reply.result.retry_at);
  assert.equal(published.reply.result.pr.number, 108);
  assert.equal(published.reply.result.pr.title, 'docs: sample workflow');
  assert.equal(calls.includes('schedule_create'), false, 'must wait for verified status before creating schedule');

  const unverifiedHtml = rt.lastCard(cardId).html;
  assert.match(unverifiedHtml, /href="https:\/\/github\.com\/octo\/repo\/pull\/108"/);
  assert.match(unverifiedHtml, /docs: sample workflow/);
  assert.match(unverifiedHtml, /状态待同步/);
  assert.match(unverifiedHtml, /data-ghost-action="pr:refresh"/);
  assert.match(unverifiedHtml, /GitHub 接口已达上限/);
  assert.equal(savedCard(rt, cardId).publishPending, true);
  assert.deepEqual(savedCard(rt, cardId).overrides.autoMerge, pendingDenial);

  // Opening settings on an unverified card preserves its rate-limit status note.
  await rt.click(cardId, 'prui:settings');
  assert.match(rt.lastCard(cardId).html, /GitHub 接口已达上限/);

  // Once quota resets, a failed policy write must leave native follow-up pending.
  rateLimited = false;
  await rt.tool({ card_id: cardId, claim_follow: true });
  assert.equal(savedCard(rt, cardId).stage, 'unverified', 'ordinary lookup respects the rate-limit backoff');
  await rt.click(cardId, 'pr:refresh');
  assert.equal(savedCard(rt, cardId).stage, 'open');
  assert.deepEqual(savedCard(rt, cardId).overrides.autoMerge, pendingDenial);
  assert.ok(calls.includes('deny-pr'));
  assert.equal(calls.includes('schedule_create'), false);

  denyAvailable = true;
  await rt.click(cardId, 'pr:refresh');
  assert.deepEqual(savedCard(rt, cardId).overrides.autoMerge, { enabled: false, readyAction: 'notify', authorizedAt: pendingDenial.authorizedAt });
  assert.ok(calls.lastIndexOf('deny-pr') < calls.indexOf('schedule_create'));
  assert.equal(savedCard(rt, cardId).publishPending, undefined);
  assert.equal(savedCard(rt, cardId).following, true);
  assert.ok(calls.includes('schedule_create'), 'refreshing a publishPending unverified card starts auto-follow');
  const openHtml = rt.lastCard(cardId).html;
  assert.doesNotMatch(openHtml, /状态待同步/);
  assert.match(openHtml, /data-ghost-live-label="跟进中"/);
});

test('restart after reset retries a second limit and a transient outage and keeps the independent follow handoff on the card', async () => {
  let now = Date.now();
  const { hostApi, rows, createAttempts } = followScheduler();
  const timers = [];
  let status = 429;
  let resetAt = Math.ceil((now + 60_000) / 1000) * 1000;
  const options = {
    hostApi,
    now: () => now,
    kv: { prCard: { autoFollow: true, independentFollow: true } },
    onTimer(fn, delay) {
      timers.push({ fn, delay });
      return timers.length;
    },
    github(request) {
      if (status === 200) return prGraphql()(request);
      if (status === 503 && request.url.endsWith('/graphql')) throw new Error('temporarily offline');
      return {
        ok: true,
        status,
        headers: resetAt ? { 'x-ratelimit-reset': String(resetAt / 1000) } : {},
        body: '{}',
      };
    },
  };
  const initial = createPrRuntime(options);
  const card = await initial.tool({ repo: 'octo/repo', pr: 42, published: true });
  assert.equal(card.reply.result.stage, 'unverified');

  now = resetAt + 2_000;
  resetAt = null; // Even without a reset header a confirmed limit gets a retry.
  timers.length = 0;
  const restarted = createPrRuntime({ ...options, files: initial.files });
  await new Promise(setImmediate);
  assert.equal(timers.at(-1)?.delay, 5_000);
  await timers.at(-1).fn();
  await new Promise(setImmediate);
  assert.equal(savedCard(restarted, card.callId).rateLimitResetAt, now + 60_000);
  assert.equal(timers.at(-1)?.delay, 62_000);
  assert.equal(savedCard(restarted, card.callId).stage, 'unverified');

  now += 62_000;
  status = 503;
  await timers.at(-1).fn();
  await new Promise(setImmediate);
  assert.equal(savedCard(restarted, card.callId).stage, 'unverified');
  assert.equal(savedCard(restarted, card.callId).publishPending, true);
  assert.equal(savedCard(restarted, card.callId).rateLimitResetAt, now + 60_000);
  assert.equal(timers.at(-1)?.delay, 62_000);

  now += 62_000;
  status = 200;
  await timers.at(-1).fn();
  await new Promise(setImmediate);
  assert.equal(savedCard(restarted, card.callId).stage, 'open');
  assert.equal(savedCard(restarted, card.callId).statusRetryCount, undefined);
  assert.equal(savedCard(restarted, card.callId).publishPending, true);
  assert.equal(restarted.agentRuns.length, 0);
  assert.match(restarted.lastCard(card.callId).html, /data-ghost-action="pr:follow"/);
  await restarted.click(card.callId, 'pr:follow');
  const handoff = restarted.agentRuns.at(-1);
  assert.equal(handoff?.event.independent_follow, true);
  assert.equal(handoff?.event.card_id, card.callId);
  assert.equal(handoff?.userActionToken, 'token-1');
  assert.ok(createAttempts.every((a) => Boolean(a.dedicatedSession) && a.targetSessionId === undefined));
  assert.equal(rows.size, 0);
});

test('a published card bounds transient refreshes and stops on a permanent lookup error', async () => {
  for (const permanentError of [null, 401, 404]) {
    let now = Date.now();
    let status = 503;
    const timers = [];
    const runtime = createPrRuntime({
      now: () => now,
      onTimer(fn, delay) {
        if (delay > 60_000) timers.push({ fn, delay });
        return timers.length;
      },
      github: () => ({ ok: true, status, headers: {}, body: '{}' }),
    });
    const card = await runtime.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(card.reply.result.stage, 'unverified');
    assert.equal(card.reply.result.rate_limited, undefined);
    const expectedDelays = permanentError ? [62_000] : [62_000, 122_000, 242_000];
    if (permanentError) status = permanentError;

    for (const delay of expectedDelays) {
      assert.equal(timers.length, 1);
      const timer = timers.shift();
      assert.equal(timer.delay, delay);
      now += delay;
      await timer.fn();
      await new Promise(setImmediate);
    }
    assert.equal(timers.length, 0);
    const saved = savedCard(runtime, card.callId);
    assert.equal(saved.rateLimitResetAt, null);
    assert.equal(saved.stage, 'unverified');
    assert.equal(saved.publishPending, true);
    assert.match(runtime.lastCard(card.callId).html, /data-ghost-action="pr:refresh"/);
  }
});

test('anonymous GraphQL 403 does not overwrite shared or in-memory authenticated quota', async () => {
  const now = Date.now();
  const reset = Math.floor(now / 1000) + 3600;
  const message = 'API rate limit exceeded. Authenticated requests get a higher rate limit.';
  for (const [endpoint, limit, detail, anonymous] of [
    ['graphql', '0', 'API rate limit exceeded', true],
    ['graphql', undefined, message, true],
    ['graphql', '5000', 'API rate limit exceeded', false],
    ['user', '60', message, false],
  ]) {
    const writes = [];
    const { context } = createPrRuntime({
      now: () => now,
      hostApi: { node: { async request(req) { writes.push(req); return { ok: true }; } } },
      github: () => ({ ok: true, status: 403, headers: {
        'x-ratelimit-limit': limit, 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(reset),
      }, body: JSON.stringify({ message: detail }) }),
    });
    const bucket = endpoint === 'graphql' ? 'graphql' : 'rest';
    const quota = context.bucketRateLimit[bucket];
    Object.assign(quota, { limit: 5000, remaining: 4900, resetAt: now + 60000 });
    const before = { ...quota };
    const result = await context.api({ url: 'https://api.github.com/' + endpoint });
    assert.equal(result.status, 403);
    assert.equal(result.rateLimited, !anonymous);
    if (anonymous) {
      assert.equal(result.authStale, true);
      assert.equal(result.err, context.t('status401'));
      assert.equal(result.retryAt, null);
      assert.deepEqual({ ...quota }, before);
      assert.equal(writes.length, 0);
    } else {
      assert.equal(result.retryAt, reset * 1000);
      assert.ok(writes.some(req => req.method === 'recordRateLimitState' && req.params.bucket === bucket));
    }
  }
});

test('rulesets use ETag 304 caching, low GraphQL quota skips merge query, and shared rate-limit state syncs with node worker', async () => {
  let now = 1_760_000_000_000;
  const rulesetRequests = [];
  const nodeCalls = [];
  const resetSec = Math.floor((Date.now() + 300_000) / 1000);
  let sharedState = { version: 2, until: 0, buckets: { graphql: { until: 0 }, rest: { until: 0 } } };

  const runtime = mergeablePrRuntime({
    now: () => now,
    hostApi: {
      node: {
        async request(req) {
          nodeCalls.push(req);
          if (req.method === 'readRateLimitState') return { ok: true, result: sharedState };
          if (req.method === 'recordRateLimitState') {
            sharedState.buckets[req.params.bucket] = { ...req.params };
            return { ok: true, result: sharedState };
          }
          return { ok: false };
        },
      },
    },
  });
  runtime.pr.baseRef.rules.nodes = [{ type: 'UPDATE', repositoryRuleset: { databaseId: 99 } }];
  runtime.rulesets.set(99, (req) => {
    rulesetRequests.push(req);
    if (req.headers['If-None-Match'] === '"rs-99"') {
      return { ok: true, status: 304, headers: { etag: '"rs-99"' }, body: '' };
    }
    return {
      ok: true,
      status: 200,
      headers: { etag: '"rs-99"' },
      body: JSON.stringify({ id: 99, current_user_can_bypass: 'always' }),
    };
  });

  const first = await runtime.tool({ repo: 'octo/repo', pr: '42' });
  assert.equal(first.reply.ok, true);
  assert.match(runtime.lastCard(first.callId).html, /data-ghost-action="pr:merge"/);
  assert.equal(rulesetRequests.length, 1);
  assert.equal(rulesetRequests[0].headers['If-None-Match'], undefined);

  // Within TTL, repeated refresh reuses cached bypass decision with zero extra ruleset GET.
  await runtime.tool({ card_id: first.callId });
  assert.equal(rulesetRequests.length, 1);
  assert.match(runtime.lastCard(first.callId).html, /data-ghost-action="pr:merge"/);

  // Once TTL expires, revalidation sends If-None-Match and handles HTTP 304 Not Modified.
  now += 5 * 60_000 + 1;
  await runtime.tool({ card_id: first.callId });
  assert.equal(rulesetRequests.length, 2);
  assert.equal(rulesetRequests[1].headers['If-None-Match'], '"rs-99"');
  assert.match(runtime.lastCard(first.callId).html, /data-ghost-action="pr:merge"/);

  // When GraphQL remaining drops to <= 100, PR_MERGE_QUERY is skipped and low quota is recorded to node worker.
  const gqlQueries = [];
  const lowQuotaRt = createPrRuntime({
    hostApi: {
      node: {
        async request(req) {
          nodeCalls.push(req);
          if (req.method === 'readRateLimitState') return { ok: true, result: { version: 2, until: 0, buckets: {} } };
          if (req.method === 'recordRateLimitState') return { ok: true, result: {} };
          return { ok: false };
        },
      },
    },
    github(request) {
      assert.equal(request.url, 'https://api.github.com/graphql');
      const { query } = JSON.parse(request.body);
      gqlQueries.push(query);
      return {
        ok: true,
        status: 200,
        headers: {
          'x-ratelimit-resource': 'graphql',
          'x-ratelimit-remaining': '42',
          'x-ratelimit-limit': '5000',
          'x-ratelimit-reset': String(resetSec),
        },
        body: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                number: 42,
                title: 'Low quota PR',
                url: 'https://github.com/octo/repo/pull/42',
                state: 'OPEN',
                isDraft: false,
                merged: false,
                mergeable: 'MERGEABLE',
                mergeStateStatus: 'CLEAN',
                headRefOid: 'a'.repeat(40),
                reviewDecision: null,
                baseRefName: 'main',
                headRefName: 'feat/low',
                commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
                reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
              },
            },
          },
        }),
      };
    },
  });
  const lowRes = await lowQuotaRt.tool({ repo: 'octo/repo', pr: '42' });
  assert.equal(lowRes.reply.ok, true);
  assert.equal(gqlQueries.length, 1, 'low GraphQL quota must skip optional PR_MERGE_QUERY');
  assert.ok(nodeCalls.some((c) => c.method === 'recordRateLimitState' && c.params.bucket === 'graphql' && c.params.remaining === 42));
});

test('3-scope PR settings cascade pr > repo > global, support stage-aware rows, per-field reset and resetAll', async () => {
  const { hostApi } = followScheduler();
  const modelGlobal = { agentKind: 'cc', providerId: 'anthropic', model: 'claude-sonnet', effort: 'medium', fastMode: false };
  const modelRepo = { agentKind: 'codex', providerId: 'openai', model: 'gpt-6-repo', effort: 'high', fastMode: false };
  const modelPr = { agentKind: 'codex', providerId: 'openai', model: 'gpt-6-pr', effort: 'xhigh', fastMode: false };
  const rt = createPrRuntime({
    github: prGraphql({ number: 55 }),
    hostApi,
    pickModel: async () => ({ ok: false, errorCode: 'CANCELLED' }),
    kv: {
      prCard: {
        autoFollow: true,
        autoRename: false,
        autoArchive: false,
        followModel: { route: modelGlobal, label: 'Sonnet · Anthropic' },
      },
    },
  });

  // Published open PR: "本 PR" tab shows all 6 structured rows (autoMerge, autoFollow, followMode, followModel, autoRename, autoArchive).
  const opened = await rt.tool({ repo: 'octo/repo', pr: 55 });
  const cardId = opened.callId;
  await rt.click(cardId, 'prui:settings');
  let html = rt.lastCard(cardId).html;
  assert.match(html, /<div data-ghost-pr-settings="PR 设置"/);
  assert.match(html, /data-ghost-action="prset:scope:pr"[^>]*data-ghost-selected/);
  assert.match(html, /data-ghost-action="prset:readyAction:merge"/);
  assert.match(html, /data-ghost-action="prset:readyAction:notify"[^>]*data-ghost-selected/);
  assert.match(html, /data-ghost-action="prset:readyAction:silent"/);
  assert.match(html, /data-ghost-action="prset:follow" data-ghost-toggle="on"/);
  assert.match(html, /data-ghost-action="prset:followMode:current"[^>]*data-ghost-selected/);
  assert.match(html, /data-ghost-action="prset:modelPick"/);
  assert.match(html, /data-ghost-action="prset:rename" data-ghost-toggle="off"/);
  assert.match(html, /data-ghost-action="prset:archive" data-ghost-toggle="off"/);

  // Turning autoFollow OFF on "本 PR" stores the per-PR override while keeping followMode & followModel visible and overridable.
  await rt.click(cardId, 'prset:follow');
  await rt.click(cardId, 'prset:followMode:independent');
  await rt.click(cardId, 'prset:rename');
  html = rt.lastCard(cardId).html;
  assert.equal(savedCard(rt, cardId).overrides.autoFollow, false);
  assert.equal(savedCard(rt, cardId).overrides.independentFollow, true);
  assert.equal(savedCard(rt, cardId).overrides.autoRename, true);
  assert.match(html, /data-ghost-action="prset:follow" data-ghost-toggle="off"/);
  assert.match(html, /data-ghost-action="prset:followMode:independent"[^>]*data-ghost-selected/);
  assert.match(html, /data-ghost-action="prset:modelPick"/);
  assert.match(html, /data-ghost-action="prset:rename" data-ghost-toggle="on"/);
  assert.match(html, /data-ghost-action="prset:resetAll"[^>]*>恢复继承 \(3\)</);
  await rt.click(cardId, 'prset:resetAll');
  assert.equal(savedCard(rt, cardId).overrides, undefined);
  assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="prset:resetAll"/);

  // Switch to "本仓库": shows all 6 structured rows with indented followMode & followModel under autoFollow=on.
  await rt.click(cardId, 'prset:scope:repo');
  html = rt.lastCard(cardId).html;
  assert.match(html, /data-ghost-action="prset:scope:repo"[^>]*data-ghost-selected/);
  assert.match(html, /data-ghost-action="prset:follow" data-ghost-toggle="on"/);
  assert.match(html, /data-ghost-action="prset:followMode:current"[^>]*data-ghost-selected/);
  assert.match(html, /data-ghost-action="prset:modelPick"/);
  assert.match(html, /data-ghost-action="prset:rename" data-ghost-toggle="off"/);
  assert.match(html, /data-ghost-action="prset:archive" data-ghost-toggle="off"/);

  // Override followModel and autoArchive at repo scope; PR scope immediately inherits repo.
  await rt.click(cardId, 'prset:modelPick', { modelSelection: modelRepo });
  await rt.click(cardId, 'prset:archive');
  assert.equal(rt.kv.prCard.repoOverrides['octo/repo'].autoArchive, true);
  assert.equal(rt.kv.prCard.repoOverrides['octo/repo'].followModel.route.model, 'gpt-6-repo');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:resetAll"[^>]*>恢复继承 \(2\)</);

  await rt.click(cardId, 'prset:scope:pr');
  const inheritedPrHtml = rt.lastCard(cardId).html;
  assert.doesNotMatch(inheritedPrHtml, /继承仓库|继承全局/);
  assert.match(inheritedPrHtml, /data-ghost-action="prset:archive" data-ghost-toggle="on"/);
  assert.match(inheritedPrHtml, /gpt-6-repo/);

  // Override followModel at PR scope -> beats repo; per-field reset returns to repo model.
  await rt.click(cardId, 'prset:modelPick', { modelSelection: modelPr });
  assert.equal(savedCard(rt, cardId).overrides.followModel.route.model, 'gpt-6-pr');
  const prModelHtml = rt.lastCard(cardId).html;
  assert.match(prModelHtml, /data-ghost-action="prset:reset:followModel"/);
  assert.ok(
    prModelHtml.indexOf('data-ghost-action="prset:reset:followModel"') < prModelHtml.indexOf('data-ghost-action="prset:modelPick"'),
    'reset button should render to the left of the model picker trigger',
  );
  await rt.click(cardId, 'prset:reset:followModel');
  assert.equal(savedCard(rt, cardId).overrides, undefined);
  assert.match(rt.lastCard(cardId).html, /gpt-6-repo/);

  // Reset all overrides on repo scope -> restores global inheritance cleanly.
  await rt.click(cardId, 'prset:scope:repo');
  await rt.click(cardId, 'prset:resetAll');
  assert.equal(rt.kv.prCard.repoOverrides, undefined);
  assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="prset:resetAll"/);
});

test('PR card and GitHub/GitLab settings pages place reset buttons to the left of controls and omit inherited labels', async () => {
  const modelGlobal = { agentKind: 'cc', providerId: 'anthropic', model: 'sonnet-global', effort: 'medium', fastMode: false };
  const modelRepo = { agentKind: 'codex', providerId: 'openai', model: 'gpt-6-repo', effort: 'high', fastMode: false };
  const rt = createPrRuntime({
    github: prGraphql({ number: 56 }),
    pickModel: async () => ({ ok: true, route: modelRepo }),
    kv: { prCard: { autoFollow: true, followModel: { route: modelGlobal, label: 'Sonnet · Anthropic' } } },
  });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 56 });
  const cardId = opened.callId;
  await rt.click(cardId, 'prui:settings');
  await rt.click(cardId, 'prset:scope:repo');
  await rt.click(cardId, 'prset:rename');
  await rt.click(cardId, 'prset:followMode:independent');
  await rt.click(cardId, 'prset:modelPick', { modelSelection: modelRepo });

  const cardHtml = rt.lastCard(cardId).html;
  assert.doesNotMatch(cardHtml, /继承全局|继承仓库|From global|From repo/);
  // Overridden toggle row overlays the reset button to the left of the 36px switch (right:48px) without nesting <button>.
  assert.match(cardHtml, /data-ghost-action="prset:reset:autoRename"[^>]*style="[^"]*position:absolute;right:48px;/);
  assert.doesNotMatch(cardHtml, /<button\b[^>]*>(?:(?!<\/button>).)*<button\b/s);
  // Overridden sub-rows place reset buttons before their segmented/model controls.
  assert.ok(
    cardHtml.indexOf('data-ghost-action="prset:reset:independentFollow"') < cardHtml.indexOf('data-ghost-action="prset:followMode:current"'),
    'followMode reset button should precede the segmented control',
  );
  assert.ok(
    cardHtml.indexOf('data-ghost-action="prset:reset:followModel"') < cardHtml.indexOf('data-ghost-action="prset:modelPick"'),
    'followModel reset button should precede the model trigger',
  );
  // Non-overridden toggle rows do not reserve an extra 24x24 spacer slot.
  const followBtnMatch = cardHtml.match(/<button data-ghost-action="prset:follow"[\s\S]*?<\/button>/);
  assert.ok(followBtnMatch);
  assert.doesNotMatch(followBtnMatch[0], /width:24px;height:24px/);

  // Global scope also places the global model reset button before the model trigger.
  await rt.click(cardId, 'prset:scope:global');
  const globalHtml = rt.lastCard(cardId).html;
  assert.ok(
    globalHtml.indexOf('data-ghost-action="prset:modelTask"') < globalHtml.indexOf('data-ghost-action="prset:modelPick"'),
    'global model reset button should precede the model trigger',
  );

  // Settings pages (both GitHub and GitLab): global model clear precedes trigger; repo rows omit inherited tags & spacers and put reset before control.
  const gitlabSettingsHtml = readFileSync(new URL('../cindy-gitlab/settings.html', import.meta.url), 'utf8');
  for (const [name, htmlSrc] of [['cindy-github', settingsHtml], ['cindy-gitlab', gitlabSettingsHtml]]) {
    assert.ok(
      htmlSrc.indexOf('id="global-follow-model-clear"') < htmlSrc.indexOf('id="global-follow-model"'),
      `${name}/settings.html should place #global-follow-model-clear before #global-follow-model`,
    );
    assert.doesNotMatch(htmlSrc, /\.inherited-tag|\.reset-spacer/, `${name}/settings.html should drop unused inherited-tag/reset-spacer CSS`);
    assert.match(htmlSrc, /\.reset-icon\[hidden\]\s*\{\s*display:\s*none;\s*\}/, `${name}/settings.html should hide .reset-icon[hidden]`);
  }

  const findAll = (root, pred, out = []) => {
    if (!root || typeof root !== 'object') return out;
    if (pred(root)) out.push(root);
    for (const child of root.children ?? []) findAll(child, pred, out);
    return out;
  };
  for (const plugin of ['cindy-github', 'cindy-gitlab']) {
    const page = createSettings({
      plugin,
      kv: {
        prCard: {
          autoFollow: true,
          repoOverrides: {
            'octo/repo': { autoRename: true, followModel: { route: modelRepo, label: 'GPT-6 · OpenAI' } },
          },
        },
      },
    });
    await flushAsync();
    await flushAsync();
    const list = page.elements.get('repo-overrides-list');
    assert.equal(findAll(list, (n) => n.className === 'inherited-tag').length, 0, `${plugin} should not render inherited-tag`);
    assert.equal(findAll(list, (n) => n.className === 'reset-spacer').length, 0, `${plugin} should not render reset-spacer`);
    const rows = findAll(list, (n) => n.className === 'row');
    assert.ok(rows.length >= 4);
    const renameRow = rows.find((r) => findAll(r, (n) => n.className === 'row-title')[0]?.textContent === '发完自动改名');
    assert.ok(renameRow, `${plugin} rename row`);
    const renameCtrl = renameRow.children.find((c) => c.className === 'row-ctrl');
    assert.deepEqual(
      renameCtrl.children.map((c) => c.className || c.tagName),
      ['override-pill', 'reset-icon', 'INPUT'],
      `${plugin} overridden toggle row order`,
    );
    const archiveRow = rows.find((r) => findAll(r, (n) => n.className === 'row-title')[0]?.textContent === '合并后自动归档');
    assert.ok(archiveRow, `${plugin} archive row`);
    const archiveCtrl = archiveRow.children.find((c) => c.className === 'row-ctrl');
    assert.deepEqual(
      archiveCtrl.children.map((c) => c.className || c.tagName),
      ['INPUT'],
      `${plugin} inherited toggle row should only render the switch`,
    );
    const modelRow = rows.find((r) => findAll(r, (n) => n.className === 'row-title')[0]?.textContent === '跟进模型');
    assert.ok(modelRow, `${plugin} model row`);
    const modelCtrl = modelRow.children.find((c) => c.className === 'row-ctrl');
    assert.equal(modelCtrl.children[0].className, 'override-pill');
    assert.equal(modelCtrl.children[1].className, 'reset-icon');
    assert.equal(modelCtrl.children.at(-1).className, 'model-trigger');
  }
});

test('global auto-merge requires inline confirmation, supports deny-repo opt-out, and per-PR auto-merge auto-starts follow-up on publishedHere PRs', async () => {
  const syncCalls = [];
  const { hostApi, rows } = followScheduler();
  const baseNodeRequest = hostApi.node.request;
  hostApi.node.request = async (req) => {
    if (req.method === 'syncAutoMergePolicy') {
      syncCalls.push(req.params);
      return { ok: true, result: { ok: true } };
    }
    return baseNodeRequest(req);
  };
  const rt = mergeablePrRuntime({ hostApi, kv: { prCard: { autoFollow: false } } });
  rt.viewer.login = 'octocat';
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
  const cardId = opened.callId;
  assert.equal(rows.size, 0);

  // 1) Enabling per-PR auto-merge on a publishedHere unfollowed PR auto-starts native follow-up and writes set-pr.
  await rt.click(cardId, 'prui:settings');
  await rt.click(cardId, 'prset:readyAction:merge');
  assert.equal(rows.size, 1);
  assert.equal(syncCalls.at(-1).op, 'set-pr');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:merge"[^>]*data-ghost-selected/);

  // Clear per-PR override before testing global scope.
  await rt.click(cardId, 'prset:reset:readyAction');
  assert.equal(syncCalls.at(-1).op, 'clear-pr');

  // 2) Turning global auto-merge ON opens inline confirm banner without writing policy; Cancel dismisses; Confirm writes set-global.
  await rt.click(cardId, 'prset:scope:global');
  const countBeforeGlobal = syncCalls.length;
  await rt.click(cardId, 'prset:readyAction:merge');
  assert.equal(syncCalls.length, countBeforeGlobal);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:autoMergeConfirm"/);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:autoMergeCancel"/);
  await rt.click(cardId, 'prset:autoMergeCancel');
  assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="prset:autoMergeConfirm"/);

  await rt.click(cardId, 'prset:readyAction:merge');
  await rt.click(cardId, 'prset:autoMergeConfirm');
  assert.equal(syncCalls.at(-1).op, 'set-global');
  assert.equal(rt.kv.prCard.autoMergeGlobal.enabled, true);

  // 3) Switching to repo scope and selecting notify writes deny-repo (explicit opt-out of global).
  await rt.click(cardId, 'prset:scope:repo');
  await rt.click(cardId, 'prset:readyAction:notify');
  assert.equal(syncCalls.at(-1).op, 'deny-repo');
  assert.equal(rt.kv.prCard.repoOverrides['octo/repo'].autoMerge.enabled, false);
  assert.equal(rt.kv.prCard.repoOverrides['octo/repo'].autoMerge.readyAction, 'notify');
});

test('prCardFileCache eliminates repeated pr-cards directory reads when opening and closing PR settings across 316 cards', async () => {
  const files = new Map();
  const fileMtimes = new Map();
  const baseTime = 1_760_000_000_000;
  for (let i = 0; i < 315; i++) {
    const id = `00000000-0000-4000-8000-${String(1000 + i).padStart(12, '0')}`;
    const p = `pr-cards/${id}.json`;
    files.set(p, JSON.stringify({
      id, repo: 'other/repo', head: `feat/old-${i}`, base: 'main', stage: 'merged',
      sessionId: `s-old-${i}`, pr: { number: i + 1, title: `Old #${i + 1}`, url: `https://github.com/other/repo/pull/${i + 1}`, state: 'merged', draft: false },
    }));
    fileMtimes.set(p, baseTime + i);
  }
  const rt = createPrRuntime({ github: prGraphql({ number: 77 }), files, realStatMeta: true, fileMtimes });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 77 });
  const cardId = opened.callId;
  fileMtimes.set(`pr-cards/${cardId}.json`, baseTime + 999);

  // Warm cache once (e.g. first open), then measure steady-state open/close reads.
  await rt.click(cardId, 'prui:settings');
  fileMtimes.set(`pr-cards/${cardId}.json`, baseTime + 1000);
  await rt.click(cardId, 'prui:settings');
  fileMtimes.set(`pr-cards/${cardId}.json`, baseTime + 1001);

  const sentBefore = rt.sent.length;
  await rt.click(cardId, 'prui:settings');
  fileMtimes.set(`pr-cards/${cardId}.json`, baseTime + 1002);
  await rt.click(cardId, 'prui:settings');

  const fsOps = rt.sent.slice(sentBefore).filter((m) => m.type === 'fs-request');
  const readOps = fsOps.filter((m) => m.op === 'read');
  const listOps = fsOps.filter((m) => m.op === 'list');
  // Each click: 1 lookupPrCard read + 1 cached list (at most 1 read for self after own write, NEVER 315 stale card reads!) and NO trailing sendPrCard scan.
  assert.equal(listOps.length, 2, 'exactly one list scan per click (no duplicate trailing scan)');
  assert.ok(readOps.length <= 4, `expected <=4 read IPCs across open+close with 316 files, got ${readOps.length}`);
});

test('settings page BroadcastChannel pr-settings-update manages global defaults, repo overrides and reset-repo', async () => {
  const syncCalls = [];
  const kv = { prCard: { autoFollow: false } };
  const rt = createRuntime({
    localFetch: async (url, init) => {
      if (url === '/kv') {
        if (init?.method === 'PUT') Object.assign(kv, JSON.parse(init.body));
        return { ok: true, json: async () => structuredClone(kv) };
      }
      return { ok: true, json: async () => ({}) };
    },
    github: async () => ({ ok: true, status: 200, body: JSON.stringify({ data: { viewer: { login: 'octocat' } } }), headers: {} }),
  });
  rt.context.cindy.host = { call: async () => ({ content: [{ type: 'text', text: '{"ok":true,"data":[]}' }] }) };
  rt.context.cindy.node = {
    request: async (req) => {
      if (req.method === 'syncAutoMergePolicy') {
        syncCalls.push(req.params);
        return { ok: true, result: { ok: true } };
      }
      return { ok: false };
    },
  };
  const sendUpdate = async (payload) => {
    const reqId = `req-${Math.random()}`;
    rt.channel.onmessage({ data: { type: 'pr-settings-update', reqId, ...payload } });
    await flushAsync();
    await flushAsync();
    return rt.channel.posted.find((m) => m.type === 'pr-settings-updated' && m.reqId === reqId);
  };

  const r1 = await sendUpdate({ op: 'set', scope: 'global', key: 'autoRename', value: true });
  assert.equal(r1.ok, true);
  assert.equal(kv.prCard.autoRename, true);

  const r2 = await sendUpdate({ op: 'set', scope: 'repo', repo: 'octo/repo', key: 'autoMerge', value: true });
  assert.equal(r2.ok, true);
  assert.equal(syncCalls.at(-1).op, 'set-repo');
  assert.equal(kv.prCard.repoOverrides['octo/repo'].autoMerge.enabled, true);

  const r3 = await sendUpdate({ op: 'reset-repo', repo: 'octo/repo' });
  assert.equal(r3.ok, true);
  assert.equal(syncCalls.at(-1).op, 'clear-repo');
  assert.equal(kv.prCard.repoOverrides, undefined);
});

test('settings page BroadcastChannel pr-settings-pick-model delegates to cindy.pickModel and resolves modelGroup', async () => {
  const kv = { prCard: { autoFollow: true } };
  const pickCalls = [];
  const grouped = {
    agentKind: 'cc',
    providerId: 'anthropic',
    model: 'claude-opus-5-5',
    effort: 'high',
    fastMode: false,
    agentDeviceId: 'mac-mini',
    modelGroup: 'pr-follow',
  };
  let nextPick = async (opts) => {
    pickCalls.push(opts);
    return { ok: true, route: grouped };
  };
  const rt = createRuntime({
    localFetch: async (url, init) => {
      if (url === '/kv') {
        if (init?.method === 'PUT') Object.assign(kv, JSON.parse(init.body));
        return { ok: true, json: async () => structuredClone(kv) };
      }
      if (String(url).startsWith('/agent-models')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', providerId: 'openai', providerName: 'OpenAI' }],
            modelGroups: [{ id: 'pr-follow', name: 'PR跟进', strategy: 'order', candidateCount: 2 }],
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    },
  });
  rt.context.cindy.pickModel = (opts) => nextPick(opts);
  const sendPick = async (payload) => {
    const reqId = `pick-${Math.random()}`;
    rt.channel.onmessage({ data: { type: 'pr-settings-pick-model', reqId, ...payload } });
    await flushAsync();
    await flushAsync();
    await flushAsync();
    return rt.channel.posted.find((m) => m.type === 'pr-settings-updated' && m.reqId === reqId);
  };

  // Mobile / remote settings page: mobilePageId + allowRemote: true forwarded, group label resolved and saved.
  const r1 = await sendPick({ scope: 'global', mobilePageId: 'mob-page-1' });
  assert.equal(r1.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(pickCalls[0])), { allowRemote: true, mobilePageId: 'mob-page-1' });
  assert.deepEqual(kv.prCard.followModel, { route: grouped, label: 'PR跟进' });

  // Repo scope inherits current global route as initial (preserving agentDeviceId) and handles cancellation cleanly.
  nextPick = async (opts) => {
    pickCalls.push(opts);
    return { ok: false, errorCode: 'CANCELLED' };
  };
  const r2 = await sendPick({ scope: 'repo', repo: 'octo/repo', mobilePageId: 'mob-page-2' });
  assert.equal(r2.ok, true);
  assert.equal(r2.cancelled, true);
  assert.deepEqual(JSON.parse(JSON.stringify(pickCalls[1])), { allowRemote: true, initial: grouped, mobilePageId: 'mob-page-2' });

  // Legacy Desktop host rejecting allowRemote retries once without allowRemote ONLY when initial is local.
  const localRoute = { agentKind: 'codex', providerId: 'openai', model: 'gpt-6.2-sol', effort: 'medium', fastMode: false };
  let legacyAttempt = 0;
  nextPick = async (opts) => {
    pickCalls.push(opts);
    legacyAttempt += 1;
    if (legacyAttempt === 1 && opts.allowRemote) return { ok: false, errorCode: 'INVALID_REQUEST', message: 'Invalid model picker options' };
    return { ok: true, route: localRoute };
  };
  const r3 = await sendPick({ scope: 'repo', repo: 'octo/repo', initial: localRoute });
  assert.equal(r3.ok, true);
  assert.equal(legacyAttempt, 2);
  assert.equal('allowRemote' in pickCalls.at(-1), false);
  assert.deepEqual(kv.prCard.repoOverrides['octo/repo'].followModel, { route: localRoute, label: 'GPT-6.2-Sol · OpenAI' });
});

test('per-PR overrides on published draft, open, and unverified PRs take effect on pr:ready, pr:follow, and autoMerge opt-out', async () => {
  const syncCalls = [];
  const { hostApi, rows } = followScheduler();
  const baseNodeRequest = hostApi.node.request;
  hostApi.node.request = async (req) => {
    if (req.method === 'syncAutoMergePolicy') {
      syncCalls.push(req.params);
      return { ok: true, result: { ok: true } };
    }
    return baseNodeRequest(req);
  };

  // 1) Draft PR inheriting repo autoMerge=true and global autoFollow=true:
  //    - User can opt out of autoMerge (deny-pr) while still draft.
  //    - User can override followMode=independent on "本 PR" and click pr:ready -> saves pending='follow' before handoff.
  {
    let isDraft = true;
    const rt = createPrRuntime({
      hostApi,
      kv: {
        prCard: {
          autoFollow: true,
          repoOverrides: {
            'octo/repo': { autoMerge: { enabled: true, actor: 'octocat', authorizedAt: 1 } },
          },
        },
      },
      github(req) {
        if (req.url.endsWith('/graphql')) {
          const body = JSON.parse(req.body || '{}');
          if (String(body.query).includes('markPullRequestReadyForReview')) {
            isDraft = false;
            return { ok: true, status: 200, headers: {}, body: JSON.stringify({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }) };
          }
          if (String(body.query).includes('pullRequest(number:$number){id}')) {
            return { ok: true, status: 200, headers: {}, body: JSON.stringify({ data: { repository: { pullRequest: { id: 'PR_draft_1' } } } }) };
          }
        }
        return prGraphql({ number: 88, draft: isDraft })(req);
      },
    });
    const draft = await rt.tool({ repo: 'octo/repo', pr: 88, published: true });
    const cardId = draft.callId;
    await rt.click(cardId, 'prui:settings');
    const draftHtml = rt.lastCard(cardId).html;
    // Inherited readyAction=merge on draft is enabled so user can opt out to notify or silent.
    assert.match(draftHtml, /data-ghost-action="prset:readyAction:merge"[^>]*data-ghost-selected/);
    assert.doesNotMatch(draftHtml, /data-ghost-action="prset:readyAction:notify"[^>]*disabled/);
    await rt.click(cardId, 'prset:readyAction:notify');
    assert.equal(syncCalls.at(-1).op, 'deny-pr');
    assert.equal(savedCard(rt, cardId).overrides.autoMerge.enabled, false);
    assert.equal(savedCard(rt, cardId).overrides.autoMerge.readyAction, 'notify');
    assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:notify"[^>]*data-ghost-selected/);
    assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:merge"[^>]*disabled/);
    assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="prset:readyAction:silent"[^>]*disabled/);

    // Override independentFollow=true on "本 PR" before marking ready.
    await rt.click(cardId, 'prset:followMode:independent');
    assert.equal(savedCard(rt, cardId).overrides.independentFollow, true);
    await rt.click(cardId, 'pr:ready');
    assert.equal(rows.size, 0);
    assert.equal(savedCard(rt, cardId).pending, 'follow');
    assert.equal(savedCard(rt, cardId).claimKind, 'handoff');
    assert.equal(rt.agentRuns.at(-1)?.event.independent_follow, true);
    assert.equal(rt.agentRuns.at(-1)?.event.marked_ready_on_card, true);
    // Repeated pr:follow click while handoff is in flight is blocked.
    const runsAfterReady = rt.agentRuns.length;
    await rt.click(cardId, 'pr:follow');
    assert.equal(rt.agentRuns.length, runsAfterReady);
  }

  // 2) Open unfollowed PR with global autoFollow=false:
  //    User overrides followMode=independent on "本 PR" and clicks pr:follow -> persists pending='follow' before handoff and blocks duplicate clicks.
  {
    const rt = createPrRuntime({
      github: prGraphql({ number: 89 }),
      hostApi,
      kv: { prCard: { autoFollow: false } },
    });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 89, published: true });
    const cardId = opened.callId;
    await rt.click(cardId, 'prui:settings');
    assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:follow" data-ghost-toggle="off"/);
    assert.match(rt.lastCard(cardId).html, /data-ghost-action="prset:followMode:current"[^>]*data-ghost-selected/);
    await rt.click(cardId, 'prset:followMode:independent');
    await rt.click(cardId, 'pr:follow');
    assert.equal(rows.size, 0);
    assert.equal(savedCard(rt, cardId).pending, 'follow');
    assert.equal(savedCard(rt, cardId).claimKind, 'handoff');
    assert.equal(rt.agentRuns.at(-1)?.event.independent_follow, true);
    // Second click while pending='follow' does not spawn a duplicate independent task.
    const runsAfterFollow = rt.agentRuns.length;
    await rt.click(cardId, 'pr:follow');
    assert.equal(rt.agentRuns.length, runsAfterFollow);
  }

  // 2b) Decoupled pr:follow guards save failure, definite refusal rollback, and uncertain outcome persistence.
  {
    // Definite refusal rolls back pending so the user can retry.
    const refused = createPrRuntime({
      github: prGraphql({ number: 91 }),
      hostApi,
      kv: { prCard: { autoFollow: false, independentFollow: true } },
      agentRun: async () => ({ ok: false }),
    });
    const refusedId = (await refused.tool({ repo: 'octo/repo', pr: 91, published: true })).callId;
    await refused.click(refusedId, 'pr:follow');
    assert.equal(savedCard(refused, refusedId).pending, null);
    assert.equal(refused.agentRuns.length, 1);

    // Uncertain outcome (throwing agent.run) keeps pending='follow' and blocks duplicate clicks.
    const uncertain = createPrRuntime({
      github: prGraphql({ number: 92 }),
      hostApi,
      kv: { prCard: { autoFollow: false, independentFollow: true } },
      agentRun: async () => { throw new Error('transport dropped'); },
    });
    const uncertainId = (await uncertain.tool({ repo: 'octo/repo', pr: 92, published: true })).callId;
    await uncertain.click(uncertainId, 'pr:follow');
    assert.equal(savedCard(uncertain, uncertainId).pending, 'follow');
    assert.equal(savedCard(uncertain, uncertainId).claimKind, 'handoff');
    await uncertain.click(uncertainId, 'pr:follow');
    assert.equal(uncertain.agentRuns.length, 1);

    // Save failure before handoff aborts without sending handOffPr.
    let failWrites = false;
    const files = new Map();
    const saveFail = createPrRuntime({
      github: prGraphql({ number: 93 }),
      hostApi,
      files,
      kv: { prCard: { autoFollow: false, independentFollow: true } },
      failWrites: () => failWrites,
    });
    const saveFailId = (await saveFail.tool({ repo: 'octo/repo', pr: 93, published: true })).callId;
    failWrites = true;
    await saveFail.click(saveFailId, 'pr:follow');
    assert.equal(saveFail.agentRuns.length, 0);
    assert.equal(savedCard(saveFail, saveFailId).pending, null);
  }

  // 3) Unverified (rate-limited) PR shows all 6 settings and allows opting out of inherited autoMerge=true.
  {
    const rt = createPrRuntime({
      hostApi,
      kv: {
        prCard: {
          autoFollow: true,
          repoOverrides: {
            'octo/repo': { autoMerge: { enabled: true, actor: 'octocat', authorizedAt: 1 } },
          },
        },
      },
      github: () => ({ ok: true, status: 429, headers: {}, body: '{}' }),
    });
    const unverified = await rt.tool({ repo: 'octo/repo', pr: 90, published: true });
    const cardId = unverified.callId;
    assert.equal(unverified.reply.result.stage, 'unverified');
    await rt.click(cardId, 'prui:settings');
    const html = rt.lastCard(cardId).html;
    assert.match(html, /data-ghost-action="prset:readyAction:merge"[^>]*data-ghost-selected/);
    assert.match(html, /data-ghost-action="prset:follow" data-ghost-toggle="on"/);
    assert.match(html, /data-ghost-action="prset:followMode:current"/);
    assert.match(html, /data-ghost-action="prset:rename"/);
    assert.match(html, /data-ghost-action="prset:archive"/);
    await rt.click(cardId, 'prset:readyAction:notify');
    assert.equal(syncCalls.at(-1).op, 'deny-pr');
    assert.equal(savedCard(rt, cardId).overrides.autoMerge.enabled, false);
    assert.equal(savedCard(rt, cardId).overrides.autoMerge.readyAction, 'notify');
  }
});

test('native dedicatedSession provisions independent follow-up for multi-PR sessions, independentFollow, goal_active, card clicks, pre-Round-1 controls, and Round 1 adoption', async () => {
  // 1) Publishing PR #1 + PR #2 + PR #3 in the same session:
  //    PR #1 binds in-session; PR #2 and PR #3 natively start in dedicated sessions with zero follow_handoff/todo.
  {
    const { hostApi, rows, createAttempts } = followScheduler({ supportsDedicatedSession: true });
    const rt = createPrRuntime({
      hostApi,
      kv: { prCard: { autoFollow: true, autoRename: true, autoArchive: true } },
      github(req) {
        const body = JSON.parse(req.body || '{}');
        const num = body.variables?.number || 101;
        return prGraphql({ number: num, title: `PR ${num} feature` })(req);
      },
    });
    const pr1 = await rt.tool({ repo: 'octo/repo', pr: 101, published: true });
    assert.equal(pr1.reply.result.follow_state, 'active');
    assert.equal(pr1.reply.result.follow_session_id, undefined);
    assert.equal(pr1.reply.result.follow_handoff, undefined);
    assert.equal(rows.get('sch-1').targetSessionId, 's1');

    const pr2 = await rt.tool({ repo: 'octo/repo', pr: 102, published: true });
    assert.equal(pr2.reply.result.follow_state, 'active');
    assert.equal(pr2.reply.result.follow_session_id, 'dedicated-s-1');
    assert.equal(pr2.reply.result.task_url, 'cindy://session/dedicated-s-1');
    assert.equal(pr2.reply.result.follow_handoff, undefined);
    assert.equal(pr2.reply.result.todo, undefined);
    assert.equal(rows.get('sch-2').targetSessionId, 'dedicated-s-1');
    assert.deepEqual(createAttempts[1].dedicatedSession, {
      sourceSessionId: 's1',
      title: '#102 PR 102 feature',
      useWorktree: 'auto',
    });
    assert.equal(createAttempts[1].targetSessionId, undefined);
    // Dedicated schedule created from publishedHere carries inherited ordinary fix/push authorization (excluding force-push & merge).
    assert.match(createAttempts[1].prompt, /已继承对该 PR 分支常规修复与推送、基于事实回复评审意见以及标记已处理或已过时评审线程为已解决的授权（不含强推与合并）/);
    // Source card shows live following + Open follow-up task button, and suppresses archive button on multi-PR source session.
    const pr2Html = rt.lastCard(pr2.callId).html;
    assert.match(pr2Html, /data-ghost-live-label="跟进中"/);
    assert.match(pr2Html, /data-ghost-action="pr:open-task" data-ghost-session-link="cindy:\/\/session\/dedicated-s-1"/);
    assert.doesNotMatch(pr2Html, /data-ghost-task-archive=/);

    const pr3 = await rt.tool({ repo: 'octo/repo', pr: 103, published: true });
    assert.equal(pr3.reply.result.follow_state, 'active');
    assert.equal(pr3.reply.result.follow_session_id, 'dedicated-s-2');
    assert.equal(rows.get('sch-3').targetSessionId, 'dedicated-s-2');
    assert.equal(rows.size, 3);

    // 2) Third session looking up PR #102 BEFORE dedicated-s-1 wakes up redirects to dedicated-s-1 (not s1).
    const third = await rt.tool({
      repo: 'octo/repo', pr: 102,
      session_context: { session_id: 's-other' },
    });
    assert.equal(third.reply.result.disposition, 'existing_task');
    assert.equal(third.reply.result.owner_session_id, 'dedicated-s-1');
    assert.equal(third.reply.result.task_url, 'cindy://session/dedicated-s-1');

    // 3) Pre-Round-1 controls from source card:
    //    - Global follow-model sync updates dedicated-session schedules without a cardId in prompt;
    //    - Stop on pr3 deletes sch-3 cleanly from s1 before dedicated-s-2 ever runs.
    await rt.click(pr2.callId, 'prui:settings');
    await rt.click(pr2.callId, 'prset:scope:global');
    await rt.click(pr2.callId, 'prset:modelPick', {
      modelSelection: {
        agentKind: 'codex',
        model: 'gpt-5.4',
        providerId: 'openai',
        fastMode: false,
        effort: 'medium',
      },
    });
    assert.equal(rows.get('sch-2').model, 'gpt-5.4');
    assert.equal(rows.get('sch-3').model, 'gpt-5.4');

    // Pausing PR #103 while open preserves its dedicated schedule & target session for one-click resume.
    await rt.click(pr3.callId, 'pr:stop');
    assert.equal(rows.get('sch-3').status, 'paused');
    assert.equal(savedCard(rt, pr3.callId).scheduleId, 'sch-3');
    assert.equal(savedCard(rt, pr3.callId).scheduleTargetSessionId, 'dedicated-s-2');

    // 4) Round 1 inside dedicated-s-1 adopts the card and flips s1's card into a read-only reference card.
    const adopted = await rt.tool({
      repo: 'octo/repo', pr: 102,
      session_context: { session_id: 'dedicated-s-1' },
    });
    assert.equal(adopted.reply.ok, true);
    assert.equal(adopted.reply.result.disposition, undefined);
    assert.equal(adopted.reply.result.follow_state, 'active');
    assert.equal(adopted.reply.result.follow_session_id, undefined);
    const adoptedCard = savedCard(rt, adopted.callId);
    assert.equal(adoptedCard.sessionId, 'dedicated-s-1');
    assert.equal(adoptedCard.publishFixAuth, true);
    assert.equal(adoptedCard.scheduleId, 'sch-2');
    assert.equal(adoptedCard.scheduleTargetSessionId, undefined);
    assert.ok(adoptedCard.scheduleDefaults);
    assert.match(rt.lastCard(adopted.callId).html, /data-ghost-task-archive="octo\/repo#102"/);

    // Source card in s1 was stripped and re-delivered as a clean read-only reference card pointing to dedicated-s-1.
    const sourceAfterAdopt = savedCard(rt, pr2.callId);
    assert.equal(sourceAfterAdopt.scheduleId, null);
    assert.equal(sourceAfterAdopt.scheduleTargetSessionId, undefined);
    assert.equal(sourceAfterAdopt.following, false);
    const sourceRefHtml = rt.lastCard(pr2.callId).html;
    assert.match(sourceRefHtml, /data-ghost-session-link="cindy:\/\/session\/dedicated-s-1"/);
    assert.doesNotMatch(sourceRefHtml, /data-ghost-action="pr:(?:pause|stop)"/);

    // Pausing on adopted open card in dedicated-s-1 pauses sch-2 natively; resuming reactivates it.
    await rt.click(adopted.callId, 'pr:stop', { sessionId: 'dedicated-s-1' });
    assert.equal(rows.get('sch-2').status, 'paused');
    assert.equal(savedCard(rt, adopted.callId).scheduleId, 'sch-2');
    await rt.click(adopted.callId, 'pr:resume', { sessionId: 'dedicated-s-1' });
    assert.equal(rows.get('sch-2').status, 'active');

    // Removing the schedule externally and restarting dedicated follow-up preserves inherited push authorization.
    rows.delete('sch-2');
    await rt.tool({ card_id: adopted.callId, session_context: { session_id: 'dedicated-s-1' } });
    assert.equal(savedCard(rt, adopted.callId).scheduleId, null);
    await rt.click(adopted.callId, 'prui:settings', { sessionId: 'dedicated-s-1' });
    await rt.click(adopted.callId, 'prset:followMode:independent', { sessionId: 'dedicated-s-1' });
    await rt.click(adopted.callId, 'pr:follow', { sessionId: 'dedicated-s-1' });
    const restartedId = savedCard(rt, adopted.callId).scheduleId;
    assert.ok(restartedId);
    assert.equal(rows.get(restartedId).targetSessionId, 'dedicated-s-3');
    assert.match(rows.get(restartedId).prompt, /已继承对该 PR 分支常规修复与推送、基于事实回复评审意见以及标记已处理或已过时评审线程为已解决的授权（不含强推与合并）/);
  }

  // 5) independentFollow=true and goal_active=true natively start dedicated sessions and skip source rename.
  for (const mode of ['setting', 'goal_active']) {
    const { hostApi, rows } = followScheduler({ supportsDedicatedSession: true });
    const rt = createPrRuntime({
      github: prGraphql({ number: 201 }),
      hostApi,
      kv: { prCard: { autoFollow: true, autoRename: true, independentFollow: mode === 'setting' } },
    });
    const opened = await rt.tool({
      repo: 'octo/repo', pr: 201, published: true,
      session_context: { session_id: 's1', ...(mode === 'goal_active' ? { goal_active: true } : {}) },
    });
    assert.equal(opened.reply.result.follow_state, 'active', mode);
    assert.equal(opened.reply.result.follow_session_id, 'dedicated-s-1', mode);
    assert.equal(opened.reply.result.follow_handoff, undefined, mode);
    assert.equal(opened.reply.result.todo, undefined, mode);
    assert.equal(rows.get('sch-1').targetSessionId, 'dedicated-s-1', mode);
  }

  // 6) Clicking pr:ready and pr:follow in a multi-PR session or with independentFollow=true natively provisions
  //    a dedicated session without waking the source Agent or binding PR #2 into s1.
  {
    const { hostApi, rows } = followScheduler({ supportsDedicatedSession: true });
    rows.set('sch-existing', taskSchedule('sch-existing', 's1', {
      command: 'node "/approved skills/agent-skills/skills/_root__cindy-github--pr/scripts/pr-node.cjs" pr-heartbeat-gate.mjs https://github.com/octo/repo/pull/10',
      timeoutMs: 180000,
    }));
    rows.get('sch-existing').prTrigger = { url: 'https://github.com/octo/repo/pull/10', change: 'any' };

    let isDraft = true;
    const rt = createPrRuntime({
      hostApi,
      kv: { prCard: { autoFollow: true } },
      github(req) {
        const body = JSON.parse(req.body || '{}');
        if (String(body.query || '').includes('markPullRequestReadyForReview')) {
          isDraft = false;
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } }) };
        }
        if (String(body.query || '').includes('pullRequest(number:$number){id}')) {
          return { ok: true, status: 200, headers: {}, body: JSON.stringify({ data: { repository: { pullRequest: { id: 'PR_202' } } } }) };
        }
        const num = body.variables?.number || 202;
        return prGraphql({ number: num, draft: num === 202 ? isDraft : false })(req);
      },
    });
    const draft = await rt.tool({ repo: 'octo/repo', pr: 202, published: true });
    await rt.click(draft.callId, 'pr:ready');
    assert.equal(rt.agentRuns.length, 0);
    assert.equal(savedCard(rt, draft.callId).scheduleTargetSessionId, 'dedicated-s-1');
    assert.equal(rows.get('sch-1').targetSessionId, 'dedicated-s-1');

    // Manual pr:follow click on an unfollowed PR in a multi-PR session also provisions dedicated-s-2 instead of binding s1.
    rt.kv.prCard.autoFollow = false;
    const unfollowed = await rt.tool({ repo: 'octo/repo', pr: 203, published: true });
    assert.equal(savedCard(rt, unfollowed.callId).scheduleId, undefined);
    await rt.click(unfollowed.callId, 'pr:follow');
    assert.equal(rt.agentRuns.length, 0);
    assert.equal(savedCard(rt, unfollowed.callId).scheduleTargetSessionId, 'dedicated-s-2');
    assert.equal(rows.get('sch-2').targetSessionId, 'dedicated-s-2');
    assert.match(rows.get('sch-2').prompt, /已继承对该 PR 分支常规修复与推送、基于事实回复评审意见以及标记已处理或已过时评审线程为已解决的授权（不含强推与合并）/);
  }

  // 6b) Viewing an existing PR (not publishedHere) and starting dedicated follow-up via per-PR independentFollow
  //     must NOT claim inherited publish-task push authorization—neither initially nor after adoption + stop + re-follow—
  //     while still keeping Stop provenance across adoption.
  {
    const { hostApi, rows } = followScheduler({ supportsDedicatedSession: true });
    const rt = createPrRuntime({
      github: prGraphql({ number: 206 }),
      hostApi,
      kv: { prCard: { autoFollow: false } },
    });
    const viewed = await rt.tool({ repo: 'octo/repo', pr: 206 });
    assert.equal(savedCard(rt, viewed.callId).publishedHere, undefined);
    assert.equal(savedCard(rt, viewed.callId).publishFixAuth, undefined);
    await rt.click(viewed.callId, 'prui:settings');
    await rt.click(viewed.callId, 'prset:followMode:independent');
    await rt.click(viewed.callId, 'pr:follow');
    assert.equal(rows.get('sch-1').targetSessionId, 'dedicated-s-1');
    assert.doesNotMatch(rows.get('sch-1').prompt, /已继承对该 PR 分支常规修复与推送/);
    assert.match(rows.get('sch-1').prompt, /首次运行时用 pr_card 接管本 PR 卡片/);

    const adopted = await rt.tool({
      repo: 'octo/repo', pr: 206,
      session_context: { session_id: 'dedicated-s-1' },
    });
    const adoptedCard = savedCard(rt, adopted.callId);
    assert.equal(adoptedCard.publishedHere, true);
    assert.equal(adoptedCard.publishFixAuth, undefined);
    assert.ok(adoptedCard.scheduleDefaults);

    // Pausing on the open adopted read-only card pauses sch-1; after removal and restart it must NOT escalate to push authorization.
    await rt.click(adopted.callId, 'pr:stop', { sessionId: 'dedicated-s-1' });
    assert.equal(rows.get('sch-1').status, 'paused');
    rows.delete('sch-1');
    await rt.tool({ card_id: adopted.callId, session_context: { session_id: 'dedicated-s-1' } });
    assert.equal(savedCard(rt, adopted.callId).scheduleId, null);

    await rt.click(adopted.callId, 'pr:follow', { sessionId: 'dedicated-s-1' });
    const restartedId = savedCard(rt, adopted.callId).scheduleId;
    assert.ok(restartedId);
    assert.equal(rows.get(restartedId).targetSessionId, 'dedicated-s-2');
    assert.doesNotMatch(rows.get(restartedId).prompt, /已继承对该 PR 分支常规修复与推送/);
    assert.match(rows.get(restartedId).prompt, /首次运行时用 pr_card 接管本 PR 卡片/);

    const adoptedAgain = await rt.tool({
      repo: 'octo/repo', pr: 206,
      session_context: { session_id: 'dedicated-s-2' },
    });
    assert.equal(savedCard(rt, adoptedAgain.callId).publishFixAuth, undefined);
    assert.ok(savedCard(rt, adoptedAgain.callId).scheduleDefaults);
  }

  // 7) Rate-limit background timer recovery with independentFollow=true natively starts the dedicated session on timer.
  {
    let now = Date.now();
    let status = 429;
    const timers = [];
    const { hostApi, rows } = followScheduler({ supportsDedicatedSession: true });
    const rt = createPrRuntime({
      hostApi,
      now: () => now,
      kv: { prCard: { autoFollow: true, independentFollow: true } },
      onTimer(fn, delay) { timers.push({ fn, delay }); return timers.length; },
      github(req) {
        if (status === 200) return prGraphql({ number: 204 })(req);
        return { ok: true, status: 429, headers: { 'x-ratelimit-reset': String(Math.ceil((now + 60_000) / 1000)) }, body: '{}' };
      },
    });
    const pending = await rt.tool({ repo: 'octo/repo', pr: 204, published: true });
    assert.equal(pending.reply.result.stage, 'unverified');
    now += 65_000;
    status = 200;
    await timers.at(-1).fn();
    await new Promise(setImmediate);
    assert.equal(savedCard(rt, pending.callId).stage, 'open');
    assert.equal(savedCard(rt, pending.callId).publishPending, undefined);
    assert.equal(savedCard(rt, pending.callId).scheduleTargetSessionId, 'dedicated-s-1');
    assert.equal(rows.get('sch-1').targetSessionId, 'dedicated-s-1');
  }

  // 8) WORKTREE_UNAVAILABLE on a supporting host surfaces follow_state='failed' instead of misclassifying as an older host.
  {
    const { hostApi, rows } = followScheduler({
      supportsDedicatedSession: true,
      onCreate(args) {
        if (args.dedicatedSession) {
          return { ok: false, code: 'WORKTREE_UNAVAILABLE', message: 'git worktree lock held' };
        }
      },
    });
    const rt = createPrRuntime({
      github: prGraphql({ number: 205 }),
      hostApi,
      kv: { prCard: { autoFollow: true, independentFollow: true } },
    });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 205, published: true });
    assert.equal(opened.reply.result.follow_state, 'failed');
    assert.equal(opened.reply.result.follow_handoff, undefined);
    assert.match(opened.reply.result.note, /WORKTREE_UNAVAILABLE/);
    assert.equal(rows.size, 0);
  }

  // 9) Pre-Round-1 Stop and Merge on a dedicated source card never re-expose source-task archive / auto-archive markers.
  {
    // 9a) Pre-Round-1 Pause on an open dedicated source card keeps scheduleTargetSessionId & dedicatedFollowSource so archive stays hidden.
    const stopSched = followScheduler({ supportsDedicatedSession: true });
    const stopRt = createPrRuntime({
      hostApi: stopSched.hostApi,
      kv: { prCard: { autoFollow: true, autoArchive: true, independentFollow: true } },
      github: prGraphql({ number: 207 }),
    });
    const stoppedPr = await stopRt.tool({ repo: 'octo/repo', pr: 207, published: true });
    assert.equal(savedCard(stopRt, stoppedPr.callId).scheduleTargetSessionId, 'dedicated-s-1');
    assert.doesNotMatch(stopRt.lastCard(stoppedPr.callId).html, /data-ghost-task-archive="|data-ghost-task-archive-auto/);
    await stopRt.click(stoppedPr.callId, 'pr:stop');
    assert.equal(savedCard(stopRt, stoppedPr.callId).scheduleTargetSessionId, 'dedicated-s-1');
    assert.equal(savedCard(stopRt, stoppedPr.callId).dedicatedFollowSource, true);
    assert.equal(stopSched.rows.size, 1);
    assert.equal(stopSched.rows.get('sch-1').status, 'paused');
    assert.doesNotMatch(stopRt.lastCard(stoppedPr.callId).html, /data-ghost-task-archive="|data-ghost-task-archive-auto/);

    // 9b) Pre-Round-1 Merge via source card settles the dedicated schedule without exposing archive/auto-archive on s1.
    const mergeSched = followScheduler({ supportsDedicatedSession: true });
    const mergeRt = mergeablePrRuntime({
      hostApi: mergeSched.hostApi,
      kv: { prCard: { autoFollow: true, autoArchive: true, independentFollow: true } },
    });
    const mergedPr = await mergeRt.tool({ repo: 'octo/repo', pr: 42, published: true });
    assert.equal(savedCard(mergeRt, mergedPr.callId).scheduleTargetSessionId, 'dedicated-s-1');
    assert.doesNotMatch(mergeRt.lastCard(mergedPr.callId).html, /data-ghost-task-archive="|data-ghost-task-archive-auto/);
    await mergeRt.click(mergedPr.callId, 'pr:merge');
    await mergeRt.click(mergedPr.callId, 'pr:merge-confirm:1');
    assert.equal(savedCard(mergeRt, mergedPr.callId).stage, 'merged');
    assert.equal(savedCard(mergeRt, mergedPr.callId).scheduleTargetSessionId, undefined);
    assert.equal(savedCard(mergeRt, mergedPr.callId).dedicatedFollowSource, true);
    assert.equal(mergeSched.rows.size, 0);
    assert.doesNotMatch(mergeRt.lastCard(mergedPr.callId).html, /data-ghost-task-archive="|data-ghost-task-archive-auto/);

    // 9c) Dedicated task's adopted card retains its own archive / auto-archive marker.
    const adoptSched = followScheduler({ supportsDedicatedSession: true });
    const adoptRt = createPrRuntime({
      hostApi: adoptSched.hostApi,
      kv: { prCard: { autoFollow: true, autoArchive: true, independentFollow: true } },
      github: prGraphql({ number: 208 }),
    });
    const adoptedPr = await adoptRt.tool({ repo: 'octo/repo', pr: 208, published: true });
    assert.equal(savedCard(adoptRt, adoptedPr.callId).scheduleTargetSessionId, 'dedicated-s-1');
    const adopted = await adoptRt.tool({
      repo: 'octo/repo', pr: 208,
      session_context: { session_id: 'dedicated-s-1' },
    });
    assert.equal(savedCard(adoptRt, adopted.callId).dedicatedFollowSource, undefined);
    assert.match(adoptRt.lastCard(adopted.callId).html, /data-ghost-task-archive="octo\/repo#208".*data-ghost-task-archive-auto/);
  }

  // 10) Per-PR auto-merge on an older host (without dedicatedSession) falls back to legacy independent follow handoff
  //     without writing auto-merge policy before follow-up is verified.
  {
    const { hostApi, rows } = followScheduler({ supportsDedicatedSession: false });
    const rt = createPrRuntime({
      hostApi,
      kv: { prCard: { autoFollow: false, independentFollow: true } },
      github: prGraphql({ number: 209, mergeStateStatus: 'CLEAN', viewerCanMerge: true }),
    });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 209, published: true });
    assert.equal(savedCard(rt, opened.callId).scheduleId, undefined);
    await rt.click(opened.callId, 'prui:settings');
    await rt.click(opened.callId, 'prset:autoMerge');
    assert.equal(rows.size, 0);
    assert.equal(savedCard(rt, opened.callId).autoMerge, undefined);
    assert.equal(savedCard(rt, opened.callId).pending, 'follow');
    assert.equal(savedCard(rt, opened.callId).claimKind, 'handoff');
    assert.equal(rt.agentRuns.length, 1);
    assert.equal(rt.agentRuns[0].event.action, 'follow');
    assert.equal(rt.agentRuns[0].event.independent_follow, true);
    assert.ok(visibleText(rt.lastCard(opened.callId).html).some((line) => line.includes(zhCopy.prAutoMergeNeedsFollow)));
  }
});

test('structured INVALID_ARGS unrecognized_keys with generic "Invalid input" message still triggers dedicatedSession and modelGroup fallbacks', async () => {
  // 1) Multi-PR publish on an older bundled host where Zod v4 emits message="Invalid input"
  //    with structured validation_errors[{ code: "unrecognized_keys", keys: ["dedicatedSession"] }]:
  //    auto-publish falls back to follow_handoff and manual Follow click hands off cleanly.
  {
    const { hostApi, createAttempts, rows } = followScheduler({
      onCreate(args) {
        if (args.dedicatedSession !== undefined) {
          return {
            ok: false,
            errorCode: 'INVALID_ARGS',
            data: {
              tool: 'schedule_create',
              validation_errors: [
                { code: 'unrecognized_keys', keys: ['dedicatedSession'], path: [], message: 'Invalid input' },
              ],
              schema: { type: 'object', properties: { name: { type: 'string' }, targetSessionId: { type: 'string' } } },
            },
          };
        }
        return null;
      },
    });
    rows.set('sch-other', taskSchedule('sch-other', 's1', {
      command: 'node "/approved skills/agent-skills/skills/_root__cindy-github--pr/scripts/pr-node.cjs" pr-heartbeat-gate.mjs https://github.com/octo/repo/pull/10',
      timeoutMs: 180000,
    }));
    rows.get('sch-other').prTrigger = { url: 'https://github.com/octo/repo/pull/10', change: 'any' };
    const rt = createPrRuntime({
      github: prGraphql({ number: 210 }),
      hostApi,
      kv: { prCard: { autoFollow: true, autoRename: true } },
    });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 210, published: true });
    assert.equal(opened.reply.result.follow_handoff.recommended, true);
    assert.equal(opened.reply.result.follow_handoff.reason, 'multi_pr_session');
    assert.equal(savedCard(rt, opened.callId).scheduleError, null);
    assert.equal(createAttempts.length, 1);
    assert.equal(rows.size, 1);

    // Clicking the Follow button on that same card also hands off instead of surfacing INVALID_ARGS: Invalid input.
    await rt.click(opened.callId, 'pr:follow');
    assert.equal(savedCard(rt, opened.callId).scheduleError, null);
    assert.equal(savedCard(rt, opened.callId).pending, 'follow');
    assert.equal(savedCard(rt, opened.callId).claimKind, 'handoff');
    assert.equal(rt.agentRuns.length, 1);
    assert.equal(rt.agentRuns[0].event.action, 'follow');
    assert.equal(rt.agentRuns[0].event.independent_follow, true);
  }

  // 2) Older bundled host rejects both modelGroup and dedicatedSession with generic "Invalid input":
  //    retries once without modelGroup, then falls back cleanly to follow_handoff.
  {
    const { hostApi, createAttempts, rows } = followScheduler({
      onCreate(args) {
        const unknown = [];
        if (args.modelGroup !== undefined) unknown.push('modelGroup');
        if (args.dedicatedSession !== undefined) unknown.push('dedicatedSession');
        if (unknown.length) {
          return {
            ok: false,
            errorCode: 'INVALID_ARGS',
            data: {
              tool: 'schedule_create',
              validation_errors: [
                { code: 'unrecognized_keys', keys: unknown, path: [], message: 'Invalid input' },
              ],
            },
          };
        }
        return null;
      },
    });
    const groupedModel = {
      route: {
        agentKind: 'codex',
        providerId: 'openai-sub',
        model: 'gpt-6.2-sol',
        effort: 'high',
        fastMode: false,
        modelGroup: 'pr-follow',
      },
      label: 'PR跟进',
    };
    const rt = createPrRuntime({
      github: prGraphql({ number: 211 }),
      hostApi,
      kv: { prCard: { autoFollow: true, independentFollow: true, followModel: groupedModel } },
    });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 211, published: true });
    assert.equal(createAttempts.length, 2);
    assert.equal(createAttempts[0].modelGroup, 'pr-follow');
    assert.equal(createAttempts[1].modelGroup, undefined);
    assert.equal(opened.reply.result.follow_handoff.recommended, true);
    assert.equal(opened.reply.result.follow_handoff.reason, 'setting');
    assert.equal(savedCard(rt, opened.callId).scheduleError, null);
    assert.equal(rows.size, 0);
  }

  // 3) Older bundled host rejects modelGroup only with generic "Invalid input" on a single-PR publish:
  //    retries once with concrete 6-field route and succeeds.
  {
    const { hostApi, createAttempts, rows } = followScheduler({
      onCreate(args) {
        if (args.modelGroup !== undefined) {
          return {
            ok: false,
            errorCode: 'INVALID_ARGS',
            data: {
              tool: 'schedule_create',
              validation_errors: [
                { code: 'unrecognized_keys', keys: ['modelGroup'], path: [], message: 'Invalid input' },
              ],
            },
          };
        }
        return null;
      },
    });
    const groupedModel = {
      route: {
        agentKind: 'codex',
        providerId: 'openai-sub',
        model: 'gpt-6.2-sol',
        effort: 'high',
        fastMode: false,
        modelGroup: 'pr-follow',
      },
      label: 'PR跟进',
    };
    const rt = createPrRuntime({
      github: prGraphql({ number: 212 }),
      hostApi,
      kv: { prCard: { autoFollow: true, followModel: groupedModel } },
    });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 212, published: true });
    assert.equal(opened.reply.result.follow_state, 'active');
    assert.equal(createAttempts.length, 2);
    assert.equal(createAttempts[0].modelGroup, 'pr-follow');
    assert.equal(createAttempts[1].modelGroup, undefined);
    assert.equal(rows.size, 1);
  }

  // 4) Unrelated INVALID_ARGS with generic "Invalid input" (e.g. invalid cronExpr) is NOT misclassified
  //    as unsupported dedicatedSession and surfaces the error instead of falling back.
  {
    const { hostApi, rows } = followScheduler({
      onCreate() {
        return {
          ok: false,
          errorCode: 'INVALID_ARGS',
          data: {
            tool: 'schedule_create',
            validation_errors: [
              { code: 'invalid_type', path: ['cronExpr'], message: 'Invalid input' },
            ],
            schema: { type: 'object', properties: { name: { type: 'string' }, cronExpr: { type: 'string' } } },
          },
        };
      },
    });
    const rt = createPrRuntime({
      github: prGraphql({ number: 213 }),
      hostApi,
      kv: { prCard: { autoFollow: true, independentFollow: true } },
    });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 213, published: true });
    assert.equal(opened.reply.result.follow_handoff, undefined);
    assert.match(savedCard(rt, opened.callId).scheduleError, /INVALID_ARGS: cronExpr: Invalid input/);
    assert.equal(rows.size, 0);
  }
});

function actionsFixture({ now = Date.now(), workflows = {} } = {}) {
  const sha = 'a'.repeat(40);
  const run = { id: 6201, run_attempt: 1, head_sha: sha, head_branch: 'main', name: 'Build image',
    status: 'in_progress', conclusion: null };
  const job = { id: 1, name: 'Verify', status: 'completed', conclusion: 'failure',
    steps: [{ name: 'Run tests', status: 'completed', conclusion: 'failure' }] };
  const jobs = [job];
  const reads = [];
  let beforeRunRead;
  let beforeGet;
  const hostCalls = [];
  const schedules = new Map();
  const receipts = [];
  let approval = [];
  let rateLimited = false;
  let decision = null;
  let writeFailure = false;
  let platform = 'darwin';
  let createCheck;
  let updateLost = false;
  const hostApi = {
    host: { async call(server, tool, args) {
      assert.equal(server, 'cindy_scheduler');
      hostCalls.push(tool);
      let data;
      if (tool === 'schedule_list') data = [...schedules.values()];
      else if (tool === 'schedule_get') {
        beforeGet?.(args.id);
        data = schedules.get(args.id);
      }
      else if (tool === 'schedule_list_runs') data = receipts;
      else if (tool === 'schedule_create') {
        const rejected = createCheck?.(args);
        if (rejected) return { isError: true, content: [{ type: 'text', text: JSON.stringify({ ok: false, ...rejected }) }] };
        data = { ...args, id: 'actions-sch-1', status: 'active' };
        schedules.set(data.id, data);
      } else if (tool === 'schedule_update') {
        data = Object.assign(schedules.get(args.id), args);
        if (updateLost) { updateLost = false; throw new Error('timed out'); }
      } else if (tool === 'schedule_resume') {
        data = schedules.get(args.id);
        data.status = 'active';
      } else if (tool === 'schedule_pause') {
        data = schedules.get(args.id);
        data.status = 'paused';
      } else throw new Error('Unexpected scheduler call ' + tool);
      return { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] };
    } },
    node: { async request({ method, params }) {
      if (method === 'actionsEvents') {
        const { eventsForRun } = await import('../cindy-github/skills/pr/scripts/lib/actions-events.cjs');
        return {ok:true,result:eventsForRun(params.run)};
      }
      if (method === 'readActionsDecision') return {ok:true,result:decision};
      if (method === 'saveActionsGate') return {ok:!writeFailure};
      if (method === 'parseActionsWorkflow') return { ok: true, result: parseWorkflow(params.content) };
      return { ok: true, result: {dir:platform === 'win32' ? String.raw`C:\Cindy Fixture\pr` : '/approved/agent-skills/skills/_root__cindy-github--pr',platform} };
    } },
  };
  const pr = prGraphql();
  const response = (data) => jsonResponse(data);
  const github = (request) => {
    const url = new URL(request.url);
    if (url.pathname === '/graphql') return pr(request);
    reads.push(url);
    assert.equal(url.origin, 'https://api.github.com');
    assert.equal(request.method || 'GET', 'GET');
    if (url.pathname === '/repos/octo/repo/actions/runs/6201') {
      beforeRunRead?.();
      if (rateLimited) return { ok: true, status: 429, headers: { 'retry-after': '90' }, body: 'limited' };
      return response(run);
    }
    if (url.pathname.includes('/contents/')) {
      assert.equal(url.searchParams.get('ref'), sha);
      const body = workflows[url.pathname.split('/').at(-1)];
      return body ? response({ encoding: 'base64', content: Buffer.from(body).toString('base64') }) :
        { ok: true, status: 403, body: 'access denied' };
    }
    if (url.pathname.endsWith('/pending_deployments')) return response(approval);
    if (url.pathname.endsWith(`/attempts/${run.run_attempt}/jobs`)) return response({ jobs, total_count: jobs.length });
    throw new Error('Unexpected request ' + request.url);
  };
  return { run, job, jobs, sha, reads, hostApi, hostCalls, schedules, receipts, github, now: () => now,
    setDecision(value) { decision=value; }, refuseCheckpoint() { writeFailure=true; }, setPlatform(value) { platform=value; },
    onCreate(fn) { createCheck = fn; }, loseNextUpdateReply() { updateLost = true; },
    advance(ms) { now += ms; }, onRunRead(fn) { beforeRunRead = fn; }, onGet(fn) { beforeGet = fn; }, rejectReads(value) { rateLimited = value; }, setApproval(value) { approval = value; } };
}

function actionsTool(runtime, args) {
  return runtime.tool({ session_context: { session_id: 's1' }, ...args }, 'actions_card');
}

test('an unrelated PR refresh completes while an Actions network read is suspended', async () => {
  const fixture = actionsFixture();
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const suspended = new Promise(resolve => { release = resolve; });
  const rt = createPrRuntime({hostApi:fixture.hostApi, github:async request => {
    if (new URL(request.url).pathname.endsWith('/actions/runs/6201')) { enter(); await suspended; }
    return fixture.github(request);
  }});
  const pr = await rt.tool({repo:'octo/repo',pr:42});
  const active = actionsTool(rt,{repo:'octo/repo',run_id:6201});
  await entered;
  let refreshed = false;
  const refresh = rt.tool({card_id:pr.callId}).then(() => { refreshed = true; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(refreshed, true);
  } finally {
    release();
    await Promise.all([active,refresh]);
  }
});

test('a delayed Actions delivery receipt cannot block an unrelated PR refresh', async () => {
  const f = actionsFixture();
  const call = f.hostApi.host.call.bind(f.hostApi.host);
  let enter, release;
  const entered = new Promise(resolve => { enter = resolve; });
  const suspended = new Promise(resolve => { release = resolve; });
  f.hostApi.host.call = async (server, name, args) => {
    if (name === 'schedule_list_runs') { enter(); await suspended; }
    return call(server, name, args);
  };
  const rt = createPrRuntime({github:f.github, hostApi:f.hostApi});
  const pr = await rt.tool({repo:'octo/repo',pr:42});
  const target = await actionsTool(rt,{repo:'octo/repo',run_id:6201,follow:true});
  const active = actionsTool(rt,{card_id:target.reply.result.card_id});
  await entered;
  let ready = false;
  const refresh = rt.tool({card_id:pr.callId}).then(response => { ready = response.reply.ok; });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ready, true);
  } finally {
    release();
    await Promise.all([active,refresh]);
  }
});

test('ordinary PR refresh never reads Actions or opens a run card', async () => {
  const f = actionsFixture();
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
  const pr = await rt.tool({ repo: 'octo/repo', pr: 42 });
  await rt.tool({ card_id: pr.callId });
  assert.doesNotMatch(rt.lastCard(pr.callId).html, /actions:pr|查看 Actions 进度/);
  const draws = rt.sent.filter(event => event.type === 'card-update').length;
  await rt.click(pr.callId, 'actions:pr'); // Cached markup from the preview build.
  assert.equal(rt.sent.filter(event => event.type === 'card-update').length, draws);
  assert.ok(f.reads.every(url => !url.pathname.includes('/actions/')));
  assert.equal(f.schedules.size, 0);
});

test('running Actions job has a motion-aware open arc, localized text and independent disclosure', async () => {
  const f = actionsFixture({workflows:{
    'build.yml':'jobs:\n  verify:\n    name: Verify\n  release:\n    name: Release\n    needs: verify\n'
  }});
  Object.assign(f.run,{path:'.github/workflows/build.yml',event:'push'});
  f.job.status = 'in_progress';
  f.job.conclusion = null;
  f.jobs.push({id:2,name:'Release',status:'queued',steps:[]});
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
  const {card_id: id} = (await actionsTool(rt, {repo:'octo/repo',run_id:6201})).reply.result;
  // Collapsed card stays compact with a live running spinner and no front-card DAG canvas.
  assert.equal(rt.lastCard(id).state, 'working');
  assert.match(rt.lastCard(id).html, /--actions-run-arc:1/);
  assert.doesNotMatch(rt.lastCard(id).html, /<div style="--actions-graph:1;/);
  await rt.click(id, 'actions:view:dag');
  const button = () => rt.lastCard(id).html.match(/<button data-ghost-action="actions:graph:1".*?<\/button>/s)[0];
  assert.equal(rt.lastCard(id).state, 'working');
  assert.match(button(), /aria-label="Verify · 运行中"/);
  assert.match(button(), /border-right-color:transparent;border-radius:50%"><\/span>/);
  assert.doesNotMatch(button(), />•</);
  assert.match(button(), /--actions-run-arc:1/);
  assert.match(rt.lastCard(id).html, /actionsRunSpin 1.2s linear infinite/);
  assert.match(rt.lastCard(id).html, /prefers-reduced-motion:reduce[^}]+animation:none/);
  assert.match(button(), /aria-expanded="false".*rotate\(-45deg\)/s);
  await rt.click(id, 'actions:graph:1');
  assert.match(button(), /aria-expanded="true".*rotate\(45deg\)/s);
  await rt.click(id, 'actions:graph:1');
  // The progress summary above may name the running step; the collapsed graph does not.
  assert.doesNotMatch(rt.lastCard(id).html.split('data-ghost-details')[1], /Run tests/);
});

test('one Actions job shows its status, full step count and elapsed time without a graph or duplicate details', async () => {
  const now = Date.parse('2026-01-01T12:00:42Z');
  for (const countView of [false,true]) {
    const f = actionsFixture({now});
    if (countView) f.run.event = 'pull_request';
    Object.assign(f.job,{name:'Publish documentation',status:'in_progress',conclusion:null,started_at:'2026-01-01T12:00:00Z',
      steps:Array.from({length:30},(_,index)=>({name:'Step ' + (index + 1),status:index<27?'completed':'queued',conclusion:index<27?'success':null}))});
    const rt = createPrRuntime({github:f.github,hostApi:f.hostApi,now:f.now});
    const target = (await actionsTool(rt,{repo:'octo/repo',run_id:6201})).reply.result;
    const html = () => rt.lastCard(target.card_id).html;
    assert.match(html(), /<strong[^>]*>Publish documentation<\/strong>.*运行中.*已结束 27\/30 个步骤.*42 秒/);
    assert.match(html(), /<span style="--actions-run-arc:1;/);
    assert.doesNotMatch(html(), /<div style="--actions-graph:1;|data-ghost-action="actions:graph:/);
    await rt.click(target.card_id,'actions:more');
    assert.equal((html().match(/Publish documentation/g) || []).length, 1);
    assert.doesNotMatch(html(), /data-ghost-action="actions:jobs:all"|Step 27/);
    if (countView) assert.deepEqual(f.reads.map(url=>url.search),['','?per_page=1']);

    Object.assign(f.run,{status:'completed',conclusion:'failure'});
    Object.assign(f.job,{status:'completed',conclusion:'failure',completed_at:'2026-01-01T12:01:02Z'});
    Object.assign(f.job.steps[26],{conclusion:'failure'});
    await actionsTool(rt,{card_id:target.card_id});
    assert.match(html(), /data-ghost-link="https:\/\/github.com\/octo\/repo\/actions\/runs\/6201\/job\/1"/);
    assert.match(html(), /失败步骤：Step 27/);
    assert.equal((html().match(/Publish documentation/g) || []).length, 1);
  }
});

test('Actions does not collapse a declared multi-job workflow while only the first job exists', async () => {
  const f = actionsFixture({workflows:{
    'build.yml':'jobs:\n  verify:\n    name: Verify\n  release:\n    name: Release\n    needs: verify\n'
  }});
  Object.assign(f.run,{event:'push',path:'.github/workflows/build.yml'});
  Object.assign(f.job,{status:'in_progress',conclusion:null});
  const rt = createPrRuntime({github:f.github,hostApi:f.hostApi});
  const out = (await actionsTool(rt,{repo:'octo/repo',run_id:6201})).reply.result;
  const collapsed = rt.lastCard(out.card_id).html;
  assert.match(collapsed, /已结束 0 \/ 1 个作业 · 运行中 1 · Verify/);
  assert.doesNotMatch(collapsed, /<div style="--actions-graph:1;|已结束 1\/1 个步骤/);
  await rt.click(out.card_id, 'actions:more');
  assert.match(rt.lastCard(out.card_id).html, /Release.*等待 verify/);
  await rt.click(out.card_id, 'actions:view:dag');
  const dagHtml = rt.lastCard(out.card_id).html;
  assert.match(dagHtml, /<div style="--actions-graph:1;/);
  assert.match(dagHtml, />Release<\/span>/);
  assert.match(dagHtml, /等待 verify/);
});

test('Actions does not render a single-job row or 1x1 graph for an incomplete jobs response', async () => {
  const f = actionsFixture();
  const rt = createPrRuntime({hostApi:f.hostApi,github:request=>{
    if (new URL(request.url).pathname.endsWith('/jobs')) return jsonResponse({total_count:3,jobs:[f.job]});
    return f.github(request);
  }});
  const out = (await actionsTool(rt,{repo:'octo/repo',run_id:6201})).reply.result;
  assert.match(rt.lastCard(out.card_id).html, /已结束 1 \/ 3 个作业/);
  assert.match(rt.lastCard(out.card_id).html, /仅显示已读取的作业/);
  assert.doesNotMatch(rt.lastCard(out.card_id).html, /已结束 1\/1 个步骤|<div style="--actions-graph:1;|data-ghost-action="actions:graph:/);
});

test('Actions renders the header status outside the log link and graph labels without leading dots', async () => {
  const f = actionsFixture({workflows:{
    'workflow.yml': 'jobs:\n  verify:\n    name: Verify\n  publish:\n    name: Publish\n    needs: verify\n'
  }});
  Object.assign(f.run,{path:'.github/workflows/workflow.yml',event:'push'});
  f.job.status = 'in_progress';
  f.job.conclusion = null;
  f.jobs.push({id:2,name:'Publish',status:'queued',steps:[]});
  const rt = createPrRuntime({github:f.github,hostApi:f.hostApi});
  const {card_id:id} = (await actionsTool(rt,{repo:'octo/repo',run_id:6201})).reply.result;
  const running = rt.lastCard(id).html;
  assert.match(running, /<a href="https:\/\/github\.com\/octo\/repo\/actions\/runs\/6201"[^>]*>Build image<\/a><span[^>]*><span data-ghost-icon="external-link"(?:(?!data-ghost-status)[^])*<span data-ghost-status="running"[^>]*> · 运行中<\/span>/);
  assert.equal((running.match(/data-ghost-status="running"/g) || []).length, 1);
  assert.match(running, /title="运行期间，作业总数可能增加。">已结束 0 \/ 2 个作业/);
  await rt.click(id, 'actions:view:dag');
  assert.match(rt.lastCard(id).html, /font-size:11px;">排队中<\/span>/);
  Object.assign(f.run,{status:'completed',conclusion:'failure'});
  Object.assign(f.job,{status:'completed',conclusion:'failure'});
  Object.assign(f.jobs[1],{status:'completed',conclusion:'skipped'});
  await actionsTool(rt,{card_id:id});
  const failed = rt.lastCard(id).html;
  // The title opens the run; the failed job's log has its own button.
  assert.match(failed, /<a href="[^"]+\/runs\/6201"[^>]*>Build image<\/a><span[^>]*><span data-ghost-icon="external-link"(?:(?!data-ghost-status)[^])*<span data-ghost-status="failure"[^>]*> · 失败<\/span>/);
  assert.match(failed, /data-ghost-link="[^"]+\/job\/1"/);
  assert.match(failed, /font-size:11px;">已跳过<\/span>/);
  assert.doesNotMatch(failed, /title="运行期间，作业总数可能增加。"/);
});

// The phone draws this card natively from generic structure hints (the client's plugin-card-structured
// protocol): one card status, the per-job progress, rows with their end text, the details disclosure and a
// single main step. Older readers keep "name · end" on one line through the hidden separator.
test('Actions marks status, progress, rows and one main step for the phone', async () => {
  const now = Date.parse('2026-01-01T12:08:00Z');
  const rows = (fragment) => fragment.split(/(?=<(?:div|button)[^>]*\sdata-ghost-row)/).slice(1).map((row) => [
    /^[^>]*data-ghost-row="2"/.test(row) ? 2 : 1,
    /data-ghost-status="([a-z]+)"/.exec(row)?.[1],
    /data-ghost-row-end[^>]*><span[^>]*> · <\/span>([^<]*)/.exec(row)?.[1],
  ]);
  const primaries = (html) => [...html.matchAll(/<button (data-ghost-(?:action|link)="[^"]+")[^>]*data-ghost-primary/g)].map((m) => m[1]);
  const f = actionsFixture({ now });
  Object.assign(f.run, { event: 'push', run_started_at: '2026-01-01T12:00:00Z' });
  Object.assign(f.job, { name: 'Lint', status: 'completed', conclusion: 'success', started_at: '2026-01-01T12:00:05Z', completed_at: '2026-01-01T12:01:10Z', steps: [] });
  f.jobs.push({ id: 2, name: 'Unit tests', status: 'in_progress', conclusion: null, started_at: '2026-01-01T12:01:12Z', steps: [
    { name: 'Checkout', status: 'completed', conclusion: 'success', started_at: '2026-01-01T12:01:12Z', completed_at: '2026-01-01T12:01:16Z' },
    { name: 'Run tests', status: 'in_progress', conclusion: null, started_at: '2026-01-01T12:01:16Z' },
  ] }, { id: 3, name: 'Publish', status: 'queued', conclusion: null, steps: [] });
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi, now: f.now });
  const { card_id: id } = (await actionsTool(rt, { repo: 'octo/repo', run_id: 6201 })).reply.result;
  const html = () => rt.lastCard(id).html;
  assert.deepEqual([...html().matchAll(/data-ghost-status="([a-z]+)"/g)].map((m) => m[1]), ['running']);
  assert.match(html(), /data-ghost-progress="success,running,queued"[^>]*>.*已结束 1 \/ 3 个作业 · 运行中 1<\/span><span data-ghost-row-end[^>]*><span[^>]*> · <\/span>8 分 0 秒/s);
  assert.match(html(), /data-ghost-action="actions:more" data-ghost-disclosure="closed" aria-expanded="false"/);
  assert.deepEqual(primaries(html()), ['data-ghost-action="actions:follow"']);

  await rt.click(id, 'actions:more');
  assert.match(html(), /data-ghost-action="actions:more" data-ghost-disclosure="open" aria-expanded="true"/);
  const details = () => html().split('data-ghost-details')[1];
  assert.deepEqual(rows(details()), [[1, 'success', '1 分 5 秒'], [1, 'running', '6 分 48 秒'], [1, 'queued', '排队中']]);
  assert.match(details(), /data-ghost-action="actions:detailsteps:2"[^>]*data-ghost-disclosure="closed"/);
  await rt.click(id, 'actions:detailsteps:2');
  assert.match(details(), /data-ghost-action="actions:detailsteps:2"[^>]*data-ghost-disclosure="open"/);
  assert.deepEqual(rows(details()).slice(2, 4), [[2, 'success', '4 秒'], [2, 'running', '6 分 44 秒']]);
  // Details carry their own refresh, so no control appears twice.
  const ids = [...html().matchAll(/data-ghost-action="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids.filter((action) => action === 'actions:refresh'), ['actions:refresh']);
  assert.match(details(), /data-ghost-action="actions:refresh"/);
  assert.equal(new Set(ids).size, ids.length);
  // The gear opens settings in place of the details and says so.
  await rt.click(id, 'actions:settings');
  assert.match(html(), /data-ghost-action="actions:settings"[^>]*data-ghost-disclosure="open"/);
  assert.match(html(), /data-ghost-action="actions:more" data-ghost-disclosure="closed"/);

  // A failed run points at the failure and makes its log the main step.
  Object.assign(f.run, { status: 'completed', conclusion: 'failure', updated_at: '2026-01-01T12:08:00Z' });
  Object.assign(f.jobs[1], { status: 'completed', conclusion: 'failure', completed_at: '2026-01-01T12:07:00Z' });
  Object.assign(f.jobs[1].steps[1], { status: 'completed', conclusion: 'failure', completed_at: '2026-01-01T12:07:00Z' });
  Object.assign(f.jobs[2], { status: 'completed', conclusion: 'skipped' });
  await actionsTool(rt, { card_id: id });
  assert.match(html(), /<span data-ghost-status="failure"[^>]*> · 失败<\/span>/);
  assert.match(html(), /data-ghost-callout[^>]*>.*Unit tests.*Run tests/s);
  assert.deepEqual(primaries(html()), ['data-ghost-link="https://github.com/octo/repo/actions/runs/6201/job/2"']);
  assert.doesNotMatch(html(), /data-ghost-action="actions:follow"/);
  // A finished run can still be checked again; the title opens the run, not the log the button already opens.
  assert.match(html(), /data-ghost-action="actions:refresh"[^>]*><span data-ghost-icon="refresh-cw"/);
  assert.match(html(), /<a href="https:\/\/github\.com\/octo\/repo\/actions\/runs\/6201">/);

  // An environment approval outranks notifications.
  const g = actionsFixture({ now });
  Object.assign(g.run, { status: 'waiting', event: 'push', run_started_at: '2026-01-01T12:00:00Z' });
  Object.assign(g.job, { name: 'Build', status: 'completed', conclusion: 'success', steps: [] });
  g.jobs.push({ id: 2, name: 'Deploy', status: 'waiting', conclusion: null, steps: [] });
  g.setApproval([{ environment: { name: 'production' }, reviewers: [{ type: 'User' }] }]);
  const waiting = createPrRuntime({ github: g.github, hostApi: g.hostApi, now: g.now });
  const card = (await actionsTool(waiting, { repo: 'octo/repo', run_id: 6201 })).reply.result.card_id;
  assert.match(waiting.lastCard(card).html, /data-ghost-progress="success,waiting"/);
  assert.match(waiting.lastCard(card).html, /<span data-ghost-status="waiting"[^>]*> · /);
  assert.deepEqual(primaries(waiting.lastCard(card).html), ['data-ghost-link="https://github.com/octo/repo/actions/runs/6201"']);
  assert.match(waiting.lastCard(card).html, /data-ghost-action="actions:follow"/);
  // The approval button is the one way to the run page; the title is not a second link to it.
  assert.doesNotMatch(waiting.lastCard(card).html, /<a href=/);
});

// The host refuses cards over 32 KB, and a refused card stops updating. Long jobs show a window of steps around the
// one that matters, and opening a job never pushes it (or the jobs after it) out of the list.
test('Actions keeps long jobs within the card size limit and every job row in the list', async () => {
  const now = Date.parse('2026-01-01T12:08:00Z');
  const longName = (i) => 'Step ' + i + ' installs dependencies and runs a fairly long build command for the release';
  const f = actionsFixture({ now });
  Object.assign(f.run, { status: 'completed', conclusion: 'failure', run_started_at: '2026-01-01T12:00:00Z', updated_at: '2026-01-01T12:03:00Z' });
  Object.assign(f.job, { started_at: '2026-01-01T12:00:05Z', completed_at: '2026-01-01T12:03:00Z', steps: Array.from({ length: 30 }, (_, i) => ({
    name: longName(i), status: 'completed', conclusion: i === 17 ? 'failure' : 'success', started_at: '2026-01-01T12:00:05Z', completed_at: '2026-01-01T12:00:10Z',
  })) });
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi, now: f.now });
  const { card_id: id } = (await actionsTool(rt, { repo: 'octo/repo', run_id: 6201 })).reply.result;
  await rt.click(id, 'actions:more');
  const single = rt.lastCard(id).html;
  assert.ok(Buffer.byteLength(single, 'utf8') < 32 * 1024, String(Buffer.byteLength(single, 'utf8')));
  const shown = [...single.split('data-ghost-details')[1].matchAll(/Step (\d+) installs/g)].map((m) => Number(m[1]));
  assert.deepEqual(shown, [15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
  assert.match(single, /另有 20 个步骤未显示/);

  const g = actionsFixture({ now });
  Object.assign(g.run, { event: 'push', run_started_at: '2026-01-01T12:00:00Z' });
  Object.assign(g.job, { name: 'Build', status: 'in_progress', conclusion: null, started_at: '2026-01-01T12:00:05Z', steps: Array.from({ length: 18 }, (_, i) => ({
    name: longName(i), status: i < 9 ? 'completed' : i === 9 ? 'in_progress' : 'queued', conclusion: i < 9 ? 'success' : null,
    started_at: i <= 9 ? '2026-01-01T12:00:05Z' : null, completed_at: i < 9 ? '2026-01-01T12:00:10Z' : null,
  })) });
  g.jobs.push({ id: 2, name: 'Unit tests', status: 'queued', conclusion: null, steps: [] }, { id: 3, name: 'Publish', status: 'queued', conclusion: null, steps: [] });
  const multi = createPrRuntime({ github: g.github, hostApi: g.hostApi, now: g.now });
  const card = (await actionsTool(multi, { repo: 'octo/repo', run_id: 6201 })).reply.result.card_id;
  await multi.click(card, 'actions:more');
  await multi.click(card, 'actions:detailsteps:' + g.job.id);
  const open = multi.lastCard(card).html;
  assert.ok(Buffer.byteLength(open, 'utf8') < 32 * 1024);
  const details = open.split('data-ghost-details')[1];
  assert.deepEqual([...details.matchAll(/<(?:div|button)[^>]*\sdata-ghost-row(?:="")?[\s>][^]*?--ar-name:1;[^"]*">([^<]+)/g)].map((m) => m[1]).filter((name) => !/^Step/.test(name)),
    ['Build', 'Unit tests', 'Publish']);
  assert.deepEqual(details.split('data-ghost-row="2"').slice(1).map((row) => Number(/Step (\d+) installs/.exec(row)[1])), [7, 8, 9, 10, 11, 12, 13, 14]);
  assert.match(details, /另有 10 个步骤未显示/);
  assert.doesNotMatch(details, /仅显示已读取的作业/);

  // Eight jobs of 14 steps: opening one shows fewer of its steps instead of nothing, and every job row stays.
  const e = actionsFixture({ now });
  const steps14 = (failAt) => Array.from({ length: 14 }, (_, i) => ({
    name: longName(i), status: 'completed', conclusion: i === failAt ? 'failure' : i > failAt && failAt >= 0 ? 'skipped' : 'success',
    started_at: '2026-01-01T12:00:05Z', completed_at: '2026-01-01T12:00:10Z',
  }));
  const names = ['Lint', 'Typecheck', 'Unit tests (ubuntu)', 'Unit tests (macos)', 'Unit tests (windows)', 'Build docs', 'E2E', 'Package'];
  Object.assign(e.run, { status: 'completed', conclusion: 'failure', run_started_at: '2026-01-01T12:00:00Z', updated_at: '2026-01-01T12:05:00Z' });
  Object.assign(e.job, { name: names[0], started_at: '2026-01-01T12:00:05Z', completed_at: '2026-01-01T12:01:00Z', steps: steps14(-1) });
  for (let i = 1; i < names.length; i++) {
    e.jobs.push({ id: i + 1, name: names[i], status: 'completed', conclusion: i === 2 ? 'failure' : 'success',
      started_at: '2026-01-01T12:00:05Z', completed_at: '2026-01-01T12:04:00Z', steps: steps14(i === 2 ? 5 : -1) });
  }
  const eight = createPrRuntime({ github: e.github, hostApi: e.hostApi, now: e.now });
  const eightId = (await actionsTool(eight, { repo: 'octo/repo', run_id: 6201 })).reply.result.card_id;
  await eight.click(eightId, 'actions:more');
  await eight.click(eightId, 'actions:detailsteps:3');
  const eightHtml = eight.lastCard(eightId).html;
  assert.ok(Buffer.byteLength(eightHtml, 'utf8') < 32 * 1024);
  const eightDetails = eightHtml.split('data-ghost-details')[1];
  assert.equal((eightDetails.match(/data-ghost-action="actions:detailsteps:\d+"/g) || []).length, 8);
  assert.match(eightDetails, /data-ghost-action="actions:detailsteps:3"[^>]*data-ghost-disclosure="open"/);
  assert.ok(eightDetails.split('data-ghost-row="2"').length - 1 >= 4);
  assert.doesNotMatch(eightDetails, /个作业未显示/);
});

test('Actions shows real step states beyond the detail window in long single jobs', async () => {
  const runtime = createRuntime();
  await runtime.context.ensureLocale();
  const cases = [
    { state: 'failure', stepCount: 30, focusIndex: 27, laterState: 'skipped' },
    { state: 'in_progress', stepCount: 75, focusIndex: 65, laterState: 'queued' },
  ];
  for (const { state, stepCount, focusIndex, laterState } of cases) {
    const job = runtime.context.actionsJobFromApi({
      id: 1, name: 'Build', status: state === 'failure' ? 'completed' : state,
      conclusion: state === 'failure' ? state : null,
      steps: Array.from({ length: stepCount }, (_, index) => {
        const stepState = index < focusIndex ? 'success' : index === focusIndex ? state : laterState;
        const completed = ['success', 'failure', 'skipped'].includes(stepState);
        return { name: 'Step ' + (index + 1), status: completed ? 'completed' : stepState, conclusion: completed ? stepState : null };
      }),
    });
    const expected = state === 'failure' ? 'failure' : 'running';
    for (const data of [
      { snapshot: { name: 'Release', state, terminal: state === 'failure', complete: true, jobs: [job] } },
      { countView: { name: 'Release', state, terminal: state === 'failure', total: 1, job } },
    ]) {
      const html = runtime.context.actionsRender({ repo: 'octo/repo', runId: 1, more: true, ...data }, {});
      const segments = /data-ghost-progress="([^"]+)"/.exec(html)?.[1]?.split(',');
      assert.ok(segments?.includes(expected), state);
      assert.ok(segments.includes(laterState), state);
      assert.ok(segments.length <= 60, state);
      if (stepCount <= 60) assert.equal(segments[focusIndex], expected);
      assert.match(html.split('data-ghost-details')[1], new RegExp('>Step ' + (focusIndex + 1) + '<'));
      assert.ok(Buffer.byteLength(html) < 32 * 1024);
    }
    const legacy = { ...job, stepSegments: undefined, steps: job.steps.slice(0, 1) };
    assert.deepEqual(Array.from(runtime.context.actionsProgressSegments({ countView: { job: legacy } }, legacy)), [expected]);
  }
});

test('Actions offers the dependency graph only when its view fits, and the job pages shrink with the card', async () => {
  const rt = createRuntime();
  await rt.context.ensureLocale();
  const now = Date.parse('2026-01-01T12:08:00Z');
  const mk = (n, seed) => (seed + ' installs dependencies and runs a fairly long build command for the release ').repeat(5).slice(0, n);
  const run = (jobs) => ({ attempt: 1, name: 'Release', branch: 'main', state: 'failure', terminal: true, approval: false, complete: true,
    reportedTotal: jobs.length, checkedAt: now, startedAt: now - 3e5, updatedAt: now, jobs });
  const graphCard = (count, edges, viewMode) => {
    const jobs = Array.from({ length: count }, (_, i) => ({ id: i + 1, name: mk(20, 'Job' + i), state: i === 2 ? 'failure' : 'success', failedStep: i === 2 ? 'Run tests' : undefined,
      startedAt: now - 2e5, completedAt: now - 1e3, stepTotal: 1, stepsDone: 1, steps: [{ name: 'Run tests', state: i === 2 ? 'failure' : 'success' }] }));
    return rt.context.actionsRender({ id: 'c1', repo: 'octo/repo', runId: 1, sessionId: 's1', snapshot: run(jobs), more: true, viewMode,
      graph: { nodes: jobs.map((job) => ({ id: 'w/' + job.id, names: [job.name], template: null, matrix: false })), edges, complete: true } }, {});
  };
  // A small graph: the toggle shows in the list and the graph view draws the graph.
  const small = [['w/1', 'w/2'], ['w/1', 'w/3']];
  assert.match(graphCard(3, small, 'list'), /data-ghost-action="actions:view:dag"/);
  assert.match(graphCard(3, small, 'dag'), /style="--actions-graph:1/);
  // Before: this graph's toggle showed in the list, and choosing it left neither graph nor toggle, with one job row.
  const wide = [['w/1', 'w/2'], ['w/1', 'w/3'], ['w/1', 'w/4'], ['w/2', 'w/5'], ['w/3', 'w/5'], ['w/4', 'w/5']];
  for (const mode of ['list', 'dag']) {
    const html = graphCard(5, wide, mode);
    assert.ok(Buffer.byteLength(html, 'utf8') < 32 * 1024);
    if (/style="--actions-graph:1/.test(html)) assert.match(html, /actions:view:dag/);
    else {
      assert.doesNotMatch(html, /actions:view:dag/);
      assert.equal((html.split('data-ghost-details')[1].match(/actions:detailsteps:/g) || []).length, 5, mode);
    }
  }
  // Thirty long jobs on the "all jobs" page: the page keeps fewer rows instead of dropping the details and the refresh.
  const cjk = (n, seed) => (seed + '构建并发布所有平台的安装包与文档索引').repeat(20).slice(0, n);
  const jobs = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, name: cjk(80, 'J' + i), state: i % 2 ? 'success' : 'failure', environment: null,
    failedStep: i % 2 ? undefined : cjk(80, 'S6'), startedAt: now - 2e5, completedAt: now - 1e3, stepTotal: 12, stepsDone: 12,
    steps: Array.from({ length: 12 }, (_, k) => ({ name: cjk(80, 'S' + k), state: i % 2 ? 'success' : k === 6 ? 'failure' : k > 6 ? 'skipped' : 'success', startedAt: now - 1e5, completedAt: now - 5e4 })) }));
  const page = rt.context.actionsRender({ id: 'c1', repo: 'octo/repo', runId: 1, sessionId: 's1', sha: 'a'.repeat(40), snapshot: run(jobs), more: true, jobSelection: 'all' }, {});
  assert.ok(Buffer.byteLength(page, 'utf8') < 32 * 1024);
  const pageDetails = page.split('data-ghost-details')[1];
  assert.ok(pageDetails, 'details stay open');
  assert.ok((pageDetails.match(/actions:detailsteps:/g) || []).length >= 1);
  assert.match(pageDetails, /data-ghost-action="actions:refresh"/);
});

test('Actions details shrink step by step and never pass the card size limit', async () => {
  const rt = createRuntime();
  await rt.context.ensureLocale();
  const now = Date.parse('2026-01-01T12:08:00Z');
  const cjk = (n, seed) => (seed + '构建并发布所有平台的安装包与文档索引').repeat(20).slice(0, n);
  const job = (id) => ({ id, name: cjk(120, 'J' + id), state: 'failure', environment: null, failedStep: cjk(120, 'S20'), startedAt: now - 200000, completedAt: now - 1000,
    stepTotal: 25, stepsDone: 25, steps: Array.from({ length: 25 }, (_, i) => ({ name: cjk(120, 'S' + i), state: i === 20 ? 'failure' : i < 20 ? 'success' : 'skipped', startedAt: now - 100000, completedAt: now - 50000 })) });
  for (const count of [3, 12]) {
    const jobs = Array.from({ length: count }, (_, i) => job(i + 1));
    const html = rt.context.actionsRender({
      id: 'c1', repo: 'octo-organization/some-very-long-repository-name', runId: 123456789012, sessionId: 's1', sha: 'a'.repeat(40), more: true, detailOpenJob: 1,
      snapshot: { attempt: 3, name: cjk(255, 'R'), branch: cjk(120, 'B'), state: 'failure', terminal: true, approval: false, complete: true, reportedTotal: count, checkedAt: now, startedAt: now - 300000, updatedAt: now, jobs },
      previousAttempt: { attempt: 2, state: 'failure' }, deliveryIssue: 'retry', note: cjk(200, 'N'),
      uncertain: Array.from({ length: 8 }, (_, i) => ({ text: cjk(200, 'U' + i) })), pending: Array.from({ length: 8 }, (_, i) => ({ text: cjk(200, 'P' + i) })),
    }, {});
    // Before: this input reached 34.7 KB (3 jobs) and 40.5 KB (12 jobs), and the host refused the card.
    assert.ok(Buffer.byteLength(html, 'utf8') < 32 * 1024, count + ': ' + Buffer.byteLength(html, 'utf8'));
    const details = html.split('data-ghost-details')[1];
    assert.ok(details, 'details stay open');
    assert.match(details, /data-ghost-action="actions:detailsteps:1"/);
    assert.match(details, /另有 \d+ 个作业未显示/);
  }
});

test('Actions renders decision reasons and final results in four languages without exposing raw diagnostics', async () => {
  const reasonKeys = {
    idle:'actionsRuleIdle',filtered:'actionsRuleFiltered',allowed:'actionsRuleAllowed',
    'awaiting receipt':'actionsRuleAwaitingReceipt','delivery uncertain':'actionsRuleDeliveryUncertain',
    'retry deferred':'actionsRuleRetryDeferred','REST backoff until 2026-12-02T00:00:00.000Z':'actionsRuleRateLimited',
    'Rule exited with status 3':'actionsRuleScriptFailed','rule or observation failed':'actionsRuleCheckFailed',
    'gh-auth':'actionsGhAuth','future-private-reason':'actionsRuleCheckFailed',
  };
  for (const locale of ['zh-CN','en','ja','ko']) {
    const rt = createRuntime({locale});
    await rt.context.ensureLocale();
    const words = rt.context.MESSAGES[locale];
    for (const [reason,key] of Object.entries(reasonKeys)) {
      const details = rt.context.actionsDetails({repo:'octo/repo',ruleLastResult:{reason}});
      assert.ok(details.includes(words.actionsRuleDecision.replace('{result}',words[key])),locale + ': ' + reason);
      assert.ok(!details.includes(reason),locale + ': leaked ' + reason);
    }
    const final = rt.context.actionsEventText({kind:'run_finished',state:'failure'});
    assert.equal(final,words.actionsRunResult.replace('{state}',words.actionsState_failure));
    assert.notEqual(final,words.actionsState_failure);
    const count = rt.context.actionsCountSummary({total:3,done:1,terminal:false});
    assert.ok(count.includes(words.actionsProgressMayGrow));
    assert.ok(count.includes(words.actionsObservedProgress.replace('{finished}','1').replace('{total}','3')));
    assert.ok(!rt.context.actionsCountSummary({total:3,done:3,terminal:true}).includes(words.actionsProgressMayGrow));
  }
});

test('independent Actions card opens an exact URL or repo and run ID without starting follow-up', async () => {
  const f = actionsFixture();
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
  const args = { run_url: 'https://github.com/Octo/Repo/actions/runs/6201?check_suite_focus=true' };
  for (const invalid of [
    { repo: 'octo/repo' },
    { run_url: 'https://github.com.example.test/octo/repo/actions/runs/6201' },
    { run_url: 'https://github.com/octo/repo/actions/runs/9007199254740992' },
    { ...args, repo: 'other/repo', run_id: 6201 },
  ]) assert.equal((await actionsTool(rt, invalid)).reply.ok, false);
  assert.equal(f.reads.length, 0);
  const byUrl = await actionsTool(rt, args);
  assert.equal(byUrl.reply.ok,true,byUrl.reply.message);
  assert.equal(byUrl.reply.result.run_id, 6201);
  assert.equal(rt.lastCard(byUrl.callId).v, 2);
  assert.match(rt.lastCard(byUrl.callId).html, /Verify/);
  assert.match(rt.lastCard(byUrl.callId).html, /data-ghost-link="[^"]+\/job\/1"/);
  await rt.click(byUrl.callId, 'actions:more');
  assert.match(rt.lastCard(byUrl.callId).html, /失败步骤：Run tests/);
  assert.match(rt.lastCard(byUrl.callId).html, /开启通知/);
  const byId = await actionsTool(rt, { repo: 'octo/repo', run_id: 6201 });
  assert.equal(byId.reply.result.run_id, 6201);
  assert.ok(f.reads.some(url => url.pathname === '/repos/octo/repo/actions/runs/6201'));
  assert.ok(f.reads.every(url => url.pathname.startsWith('/repos/octo/repo/actions/runs/6201')));
  assert.equal(f.schedules.size, 0);
});

test('Actions count card falls back to its REST attempt when the suite changes during the read', async () => {
  for (const mutation of ['rerun','other-run','other-suite']) {
    const f = actionsFixture();
    Object.assign(f.run,{event:'pull_request',node_id:'run-original',check_suite_node_id:'suite-original'});
    const requests = [];
    const rt = createPrRuntime({hostApi:f.hostApi, github:request=>{
      const url = new URL(request.url);
      requests.push(url.pathname + url.search);
      if (url.pathname === '/graphql') return jsonResponse({data:{node:{
        id:mutation === 'other-suite' ? 'suite-other' : 'suite-original',
        workflowRun:{id:mutation === 'other-run' ? 'run-other' : 'run-original',runAttempt:mutation === 'rerun' ? 2 : 1},
        all:{totalCount:52},done:{totalCount:51}
      }}});
      if (url.pathname.endsWith('/jobs')) return jsonResponse({total_count:26,jobs:[f.job]});
      return f.github(request);
    }});
    const card = await actionsTool(rt,{repo:'octo/repo',run_id:f.run.id});
    assert.equal(card.reply.ok,true,mutation);
    assert.deepEqual(requests,['/repos/octo/repo/actions/runs/6201','/graphql','/repos/octo/repo/actions/runs/6201/attempts/1/jobs?per_page=1']);
    const html = rt.lastCard(card.reply.result.card_id).html;
    assert.match(html,/当前 26 个作业/);
    assert.doesNotMatch(html,/51 \/|52 个作业|Run tests|data-ghost-action="actions:more"/);
    assert.equal(f.schedules.size,0);
  }
});

test('Actions details group completed jobs and reserve steps for work that needs attention', async () => {
  const f = actionsFixture();
  f.run.status = 'completed';
  f.run.conclusion = 'success';
  const jobs = ['check', 'package', 'publish', 'notify-failure'].map((name, index) => ({
    id: index + 1, name, status: 'completed', conclusion: index ? 'skipped' : 'success',
    steps: index ? [] : [
      { name: 'Post Run actions/checkout@' + f.sha, status: 'completed', conclusion: 'success' },
      { name: 'Complete job', status: 'completed', conclusion: 'success' },
    ],
  }));
  const rt = createPrRuntime({ hostApi: f.hostApi, github: req => new URL(req.url).pathname.endsWith('/jobs')
    ? jsonResponse({ total_count: jobs.length, jobs }) : f.github(req) });
  const { callId } = await actionsTool(rt, { repo: 'octo/repo', run_id: f.run.id });
  await rt.click(callId, 'actions:more');
  const html = rt.lastCard(callId).html;
  assert.match(html, /4\/4 个作业已结束.*已跳过 3.*aaaaaaaa.*最后检查/s);
  assert.doesNotMatch(html, /Complete job|Post Run actions|a{40}|第 1 次尝试|T\d{2}:\d{2}:/);
  jobs[0].conclusion = 'failure';
  jobs[0].steps[0].conclusion = 'failure';
  await actionsTool(rt, { card_id: callId });
  assert.match(rt.lastCard(callId).html, /Post Run actions\/checkout/);
});

test('Actions text intent starts only a verified unique schedule and reuses the card across requests', async () => {
  const f = actionsFixture();
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
  const target = { run_url: 'https://github.com/octo/repo/actions/runs/6201' };
  const view = (await actionsTool(rt, target)).reply.result;
  assert.equal(view.follow_state, 'inactive');
  assert.equal(f.hostCalls.length, 0);
  const results = await Promise.all([
    actionsTool(rt, { ...target, follow: true }),
    actionsTool(rt, { repo: 'OCTO/Repo', run_id: 6201, follow: true }),
    actionsTool(rt, { card_id: view.card_id, follow: true }),
  ]);
  assert.ok(results.every(row => row.reply.result.follow_state === 'active' && row.reply.result.card_id === view.card_id));
  assert.equal(f.hostCalls.filter(call => call === 'schedule_create').length, 1);
  assert.equal(f.schedules.get('actions-sch-1').targetSessionId, 's1');
  assert.deepEqual(results[0].reply.result.pending_notices.map(event => event.id), ['1:failure:1']);
  const foreign = (await actionsTool(rt, { session_context: { session_id: 's2' }, ...target, follow: true })).reply.result;
  assert.equal(foreign.follow_state, 'existing_task');
  assert.equal(foreign.following, false);
  assert.equal(f.schedules.size, 1);
  assert.ok(results.every(row => row.reply.result.following));
});

test('Actions explicit follow avoids completed runs, untrusted schedules and unread targets', async () => {
  for (const kind of ['completed', 'conflict', 'ambiguous', 'unread', 'changed-readback']) {
    const f = actionsFixture();
    const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
    const url = 'https://github.com/octo/repo/actions/runs/6201';
    if (kind === 'completed') Object.assign(f.run, { status: 'completed', conclusion: 'success' });
    if (kind === 'unread') f.rejectReads(true);
    if (kind === 'conflict' || kind === 'ambiguous') f.schedules.set('old', { id:'old', status:'active', recurring:true,
      targetSessionId:'s1', prompt:'Watch ' + url });
    if (kind === 'ambiguous') f.schedules.set('old2', { id:'old2', status:'active', recurring:true,
      targetSessionId:'s2', prompt:'Watch ' + url });
    if (kind === 'changed-readback') f.onGet(id => { f.schedules.get(id).targetSessionId = 's2'; });
    const out = (await actionsTool(rt, { run_url: url, follow: true })).reply.result;
    assert.equal(out.following, false, kind);
    assert.equal(out.follow_state, kind === 'completed' ? 'finished' : 'unverified', kind);
    assert.equal(f.hostCalls.filter(call => call === 'schedule_create').length, kind === 'changed-readback' ? 1 : 0, kind);
    assert.ok(!f.hostCalls.some(call => ['schedule_pause', 'schedule_resume'].includes(call)), kind);
  }
});

test('Actions card distinguishes cancelled and skipped jobs from actionable failures', async () => {
  const f = actionsFixture();
  f.run.status = 'completed'; f.run.conclusion = 'failure';
  f.jobs.push({...f.job,id:2,name:'Cancelled peer',conclusion:'cancelled',steps:[]},
    {...f.job,id:3,name:'Skipped peer',conclusion:'skipped',steps:[]});
  const rt = createPrRuntime({github:f.github,hostApi:f.hostApi});
  const target = (await actionsTool(rt,{repo:'octo/repo',run_id:6201})).reply.result;
  const html = () => rt.lastCard(target.card_id).html;
  assert.match(html(), /3\/3 个作业已结束 · 失败 1 · 已取消 1 · 已跳过 1/);
  assert.match(html(), /失败作业：Verify · Run tests/);
  assert.doesNotMatch(html(), /失败作业：[^<]*peer|╱/);
  assert.match(html(), /data-ghost-link="https:\/\/github.com\/octo\/repo\/actions\/runs\/6201\/job\/1"/);
  f.job.conclusion = 'cancelled'; f.run.conclusion = 'cancelled';
  await actionsTool(rt,{card_id:target.card_id});
  assert.doesNotMatch(html(), /失败作业：|\/job\/1"/);
  assert.equal(f.schedules.size,0);
});

test('queued run renders fixed roots and a conditional matrix without inventing job instances', async () => {
  const workflow = ['jobs:', '  detect:', '    name: Detect services', '    outputs:', '      matrix: x',
    '  build:', '    needs: detect', '    if: needs.detect.outputs.matrix', '    strategy:',
    '      matrix: ${{ fromJSON(needs.detect.outputs.matrix) }}', '    name: Build ${{ matrix.service }}',
    '  finish:', '    name: Finalize', '    needs: build'].join('\n');
  const f = actionsFixture({workflows:{'build.yml':workflow}});
  f.run.event='push'; f.run.path='.github/workflows/build.yml'; f.run.referenced_workflows=[];
  f.run.status='queued'; f.jobs.splice(0);
  const rt=createPrRuntime({github:f.github,hostApi:f.hostApi});
  const id=(await actionsTool(rt,{repo:'octo/repo',run_id:6201})).reply.result.card_id;
  await rt.click(id, 'actions:view:dag');
  const html=()=>rt.lastCard(id).html;
  assert.match(html(),/Detect services/); assert.match(html(),/矩阵数量待定/);
  assert.match(html(),/Finalize/); assert.doesNotMatch(html(),/部分作业关系无法核实|actions:graph:\d/);
  f.jobs.push({...f.job,id:4,name:'Build API',status:'in_progress'});
  await actionsTool(rt,{card_id:id});
  assert.match(html(),/Build API/); assert.doesNotMatch(html(),/矩阵数量待定/);
  f.run.status='completed'; f.run.conclusion='success'; f.jobs.splice(0);
  await actionsTool(rt,{card_id:id});
  assert.doesNotMatch(html(),/矩阵数量待定|尚未开始/);
});

test('Actions run summary shows a shortened display title and a count, with jobs and raw title in details', async () => {
  const f = actionsFixture();
  const sourceSha = 'b'.repeat(40);
  f.run.name = 'Fixture release · ' + sourceSha;
  f.job.status = 'in_progress';
  f.job.steps = [{ name: 'Build package', status: 'in_progress' }];
  f.jobs.push({ ...f.job, id: 2, name: 'Publish Linux' }, { ...f.job, id: 3, name: 'Publish Mac' });
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
  const { card_id } = (await actionsTool(rt, { repo: 'octo/repo', run_id: 6201 })).reply.result;
  const main = rt.lastCard(card_id).html;
  assert.match(main, /Fixture release<\/a>.*bbbbbbbb<\/div>/s);
  assert.match(main, /<span data-ghost-status="running"[^>]*> · 运行中<\/span>/);
  assert.match(main, /已结束 0 \/ 3 个作业/);
  assert.doesNotMatch(main, new RegExp(sourceSha));
  assert.doesNotMatch(main, /style="--actions-wire-wide:1|Publish Linux|Publish Mac/);
  await rt.click(card_id, 'actions:more');
  assert.match(rt.lastCard(card_id).html, new RegExp(sourceSha));
  assert.match(rt.lastCard(card_id).html, /Publish Linux.*Publish Mac/s);
});

test('pinned reusable workflow draws only the declared verified dependencies and expands the matrix', async () => {
  const f = actionsFixture({ workflows: {
    'entry.yml': 'jobs:\n  verify:\n    uses: ./.github/workflows/check.yml\n  release:\n    needs: [verify]\n',
    'check.yml': `jobs:
  verify:
    name: \${{ matrix.shard == 'all' && 'verify' || matrix.shard }}
    strategy:
      matrix:
        shard: \${{ fromJSON(github.event_name == 'workflow_dispatch' && vars.MODE != 'single' && '["verify","streaming","other"]' || '["all"]') }}
  shutdown-integration:
    if: false
`,
  } });
  f.run.path = '.github/workflows/entry.yml';
  f.run.event = 'workflow_dispatch';
  f.run.referenced_workflows = [{ path: 'octo/repo/.github/workflows/check.yml@' + f.sha, sha: f.sha }];
  f.jobs.splice(0, 1, ...['other', 'streaming', 'verify', 'shutdown-integration'].map((name, index) => ({
    id: index + 1, name: 'verify / ' + name, status: 'completed', conclusion: index === 3 ? 'skipped' : 'success',
  })), { id: 5, name: 'release', status: 'completed', conclusion: 'success',
    started_at: '2026-01-01T01:00:00Z', completed_at: '2026-01-01T01:07:20Z',
    steps: [{ name: 'Publish snapshot', status: 'completed', conclusion: 'success' }] });
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
  const { card_id: id } = (await actionsTool(rt, { repo: 'octo/repo', run_id: 6201 })).reply.result;
  assert.doesNotMatch(rt.lastCard(id).html, /<div style="--actions-graph:1;/);
  await rt.click(id, 'actions:view:dag');
  const main = rt.lastCard(id).html;
  assert.match(main, /3 个作业 · 已通过 3/);
  assert.match(main, /verify \/ shutdown-integration · 已跳过/);
  assert.match(main, /release · 已通过 · 7 分 20 秒/);
  assert.match(main, /actions:graph:1[^>]+--wide-y:0px/);
  assert.match(main, /actions:graph:5[^>]+--wide-y:0px/);
  assert.match(main, /title="verify \/ shutdown-integration · 已跳过"[^>]+--wide-y:90px/);
  assert.match(main, /3 个作业</);
  assert.equal((main.match(/style="--actions-wire-wide:1/g) || []).length, 4);
  assert.match(main, /--actions-wire-wide:1[^"]*border-top:1px solid currentColor/);
  assert.match(main, /--actions-wire-wide:1[^"]*border-bottom-right-radius:16px/);
  assert.match(main, /--actions-wire-wide:1[^"]*border-bottom:1px dashed currentColor/);
  assert.doesNotMatch(main, /部分作业关系无法核实|verify \/ streaming/);
  assert.equal(f.reads.filter(url => url.pathname.includes('/contents/')).length, 2);
  await rt.click(id, 'actions:graph:1');
  assert.match(rt.lastCard(id).html, /verify \/ other.*verify \/ streaming.*verify \/ verify/s);
  await rt.click(id, 'actions:graph:1');
  assert.doesNotMatch(rt.lastCard(id).html, /verify \/ streaming|Publish snapshot/);
  await rt.click(id, 'actions:graph:5');
  assert.match(rt.lastCard(id).html, /已结束 1\/1 个步骤/);
  await actionsTool(rt, { card_id: id });
  await rt.click(id, 'actions:refresh');
  assert.equal(f.reads.filter(url => url.pathname.includes('/contents/')).length, 2);
});

test('deploy-dev verification preserves declared release before its API job arrives', async () => {
  // Shape of xindong/litellm 46563263431 attempt 1, deploy-dev.yml @ 87ef091.
  const f = actionsFixture({workflows:{
    'deploy-dev.yml': 'jobs:\n  verify:\n    uses: ./.github/workflows/verify.yml\n  release:\n    needs: verify\n    if: github.event_name == "workflow_dispatch"\n',
    'verify.yml': 'jobs:\n  verify:\n    name: ${{ matrix.shard }}\n    strategy:\n      matrix:\n        shard: [streaming, other, verify]\n  shutdown-integration: {}\n',
  }});
  Object.assign(f.run, {path:'.github/workflows/deploy-dev.yml',event:'workflow_dispatch',
    referenced_workflows:[{path:'octo/repo/.github/workflows/verify.yml@'+f.sha,sha:f.sha}]});
  f.jobs.splice(0,1,...['streaming','other','verify','shutdown-integration'].map((n,i)=>({
    id:10+i,name:'verify / '+n,status:i===0?'in_progress':'completed',conclusion:i===3?'skipped':i===0?null:'success'
  })));
  const rt=createPrRuntime({github:f.github,hostApi:f.hostApi});
  const result=(await actionsTool(rt,{repo:'octo/repo',run_id:6201})).reply.result;
  await rt.click(result.card_id, 'actions:view:dag');
  const html=()=>rt.lastCard(result.card_id).html;
  assert.match(html(), /title="release · 等待 verify"/);
  assert.doesNotMatch(html(), /部分作业关系无法核实|<button[^>]*aria-label="release ·/);
  assert.equal(result.pending_notices.length,0);
  Object.assign(f.jobs[0],{status:'completed',conclusion:'success'});
  await actionsTool(rt,{card_id:result.card_id});
  assert.match(html(), /title="release · 尚未开始"/);
  f.jobs.push({id:77,name:'release',status:'in_progress',steps:[{name:'Publish',status:'in_progress'}]});
  await actionsTool(rt,{card_id:result.card_id});
  assert.match(html(), /actions:graph:77" aria-label="release · 运行中/);
  assert.doesNotMatch(html(), /尚未开始|等待 verify/);
  Object.assign(f.run,{status:'completed',conclusion:'success'});
  Object.assign(f.jobs[4],{status:'completed',conclusion:'success'});
  await actionsTool(rt,{card_id:result.card_id});
  assert.match(html(), /actions:graph:77" aria-label="release · 已通过/);
  f.jobs.pop();
  await actionsTool(rt,{card_id:result.card_id});
  assert.doesNotMatch(html(), /title="release ·|尚未开始/);
});

test('Actions renders a confirmed fork and join and keeps an unconnected job separate', async () => {
  const f = actionsFixture({ workflows: {
    'entry.yml': 'jobs:\n  prepare: {}\n  test-linux:\n    needs: prepare\n  test-macos:\n    needs: prepare\n  publish:\n    needs: [test-linux, test-macos]\n  lint: {}\n',
  } });
  f.run.path = '.github/workflows/entry.yml';
  f.run.event = 'workflow_dispatch';
  f.jobs.splice(0, 1, ...['prepare','test-linux','test-macos','publish','lint'].map((name, i) =>
    ({ id: i + 1, name, status: 'completed', conclusion: 'success', steps: [{name:'Actual step',status:'completed',conclusion:'success'}] })));
  const runtime = createPrRuntime({ github: f.github, hostApi: f.hostApi });
  const { card_id: id } = (await actionsTool(runtime, { repo: 'octo/repo', run_id: 6201 })).reply.result;
  await runtime.click(id, 'actions:view:dag');
  const main = runtime.lastCard(id).html;
  assert.match(main, /--actions-stacks:1/);
  assert.equal((main.match(/style="--actions-wire-wide:1/g) || []).length, 8);
  assert.equal((main.match(/style="--actions-wire-small:1/g) || []).length, 12);
  assert.match(main, /actions:graph:1[^>]*--wide-y:0px/);
  assert.match(main, /actions:graph:3[^>]*--wide-y:90px/);
  assert.match(main, /actions:graph:4[^>]*--wide-y:0px/);
  const lint = main.match(/<button data-ghost-action="actions:graph:5".*?<\/button>/s)[0];
  assert.doesNotMatch(lint, /--actions-node-stem/);
  await runtime.click(id, 'actions:graph:3');
  assert.match(runtime.lastCard(id).html, /test-macos<\/strong>.*已结束 1\/1 个步骤/s);
});

test('dynamic output matrix binds exact run names once, shows mixed counts and pages all members', async () => {
  const workflow = [
    'jobs:', '  detect:', '    outputs:', '      builds: a', '  build:', '    needs: detect',
    '    name: Build / ${{ matrix.service }}', '    strategy:', '      matrix: ${{ fromJSON(needs.detect.outputs.builds) }}',
    '  finish:', '    needs: [detect, build]', '    name: "  Deploy_Job / EU  "',
  ].join('\n');
  for (const count of [1, 23]) {
    const f = actionsFixture({ workflows: { 'run.yml': workflow } });
    Object.assign(f.run, {path: '.github/workflows/run.yml', event: 'push'});
    const jobs = Array.from({ length: count }, (_, i) => ({ id: i + 10, name: 'Build / Service_' + i,
      status: 'completed', conclusion: i === 19 ? 'skipped' : i === 20 ? 'failure' : 'success',
      steps: i === 0 || i === 22 ? [{ name: 'Test member ' + i, status: 'completed', conclusion: 'success' }] : [] }));
    f.jobs.splice(0, 1, {id: 1, name: 'detect', status: 'completed', conclusion: 'success'}, ...jobs,
      {id:100, name:'  Deploy_Job / EU  ', status:'queued'});
    const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
    const { card_id: id } = (await actionsTool(rt, {repo:'octo/repo',run_id:6201})).reply.result;
    await rt.click(id, 'actions:view:dag');
    const html = rt.lastCard(id).html;
    assert.match(html, />  Deploy_Job \/ EU  </);
    assert.doesNotMatch(html, /部分作业关系无法核实/);
    if (count === 1) {
      assert.match(html, /Build \/ Service_0[<"]/);
      assert.doesNotMatch(html, />1 个作业</);
    } else {
      assert.match(html, /已通过 21 · 已跳过 1 · 失败 1/);
      assert.match(html, /失败作业：Build \/ Service_20/);
      await rt.click(id, 'actions:graph:10');
      assert.match(rt.lastCard(id).html, /actions:member:1/);
      await rt.click(id, 'actions:member:1');
      assert.match(rt.lastCard(id).html, />Build \/ Service_22</);
      const htmlNow = () => rt.lastCard(id).html;
      const expanded = (action, open) => assert.match(htmlNow(), new RegExp('data-ghost-action="' + action + '"[^>]*aria-expanded="' + open + '"'));
      expanded('actions:graph:10', true);
      expanded('actions:more', true);
      expanded('actions:membersteps:32', false);
      assert.doesNotMatch(htmlNow(), /actions:membersteps:31|Test member 22/);
      await rt.click(id, 'actions:membersteps:32');
      expanded('actions:membersteps:32', true);
      assert.match(htmlNow(), /已结束 1\/1 个步骤/);
      await rt.click(id, 'actions:membersteps:32');
      assert.doesNotMatch(htmlNow(), /Test member 22/);
      await rt.click(id, 'actions:graph:10');
      expanded('actions:graph:10', false);
      assert.doesNotMatch(htmlNow(), /actions:membersteps:|actions:member:0/);
      await rt.click(id, 'actions:view:list');
      await rt.click(id, 'actions:jobs:all');
      await rt.click(id, 'actions:detailsteps:10');
      assert.match(htmlNow(), /已结束 1\/1 个步骤/);
      await rt.click(id, 'actions:detailsteps:10');
      assert.doesNotMatch(htmlNow(), /Test member 0/);
      await rt.click(id, 'actions:more');
      expanded('actions:more', false);
      assert.doesNotMatch(htmlNow(), /actions:detailsteps:/);
    }
  }
});

test('Actions pages all matrix jobs even when the dependency graph has only one node', async () => {
  const workflow = [
    'jobs:', '  build:', '    name: Build / ${{ matrix.service }}', '    strategy:', '      matrix:',
    '        service: [' + Array.from({ length: 13 }, (_, index) => 'Service_' + (index + 1)).join(', ') + ']',
  ].join('\n');
  const fixture = actionsFixture({ workflows: { 'run.yml': workflow } });
  Object.assign(fixture.run, { path: '.github/workflows/run.yml', event: 'push' });
  fixture.jobs.splice(0, 1, ...Array.from({ length: 13 }, (_, index) => ({
    id: index + 1, name: 'Build / Service_' + (index + 1), status: 'completed', conclusion: 'success',
    steps: [{ name: 'Verify instance ' + (index + 1), status: 'completed', conclusion: 'success' }],
  })));
  const runtime = createPrRuntime({ github: fixture.github, hostApi: fixture.hostApi });
  const { card_id: id } = (await actionsTool(runtime, { repo: 'octo/repo', run_id: 6201 })).reply.result;
  const html = () => runtime.lastCard(id).html;
  await runtime.click(id, 'actions:more');
  assert.doesNotMatch(html(), /actions:view:dag|Build \/ Service_13</);
  assert.match(html(), /data-ghost-action="actions:jobs:all"/);
  await runtime.click(id, 'actions:jobs:all');
  assert.match(html(), /1–12\/13/);
  await runtime.click(id, 'actions:jobpage:1');
  assert.match(html(), /13–13\/13/);
  assert.match(html(), /Build \/ Service_13</);
  assert.doesNotMatch(html(), /已结束 1\/1 个步骤/);
  await runtime.click(id, 'actions:detailsteps:13');
  assert.match(html(), /已结束 1\/1 个步骤/);
  await runtime.click(id, 'actions:jobpage:0');
  assert.match(html(), /1–12\/13/);
  await runtime.click(id, 'actions:jobs:all');
  assert.doesNotMatch(html(), /actions:jobpage:|actions:detailsteps:13/);
});

test('unknown workflow or matrix preserves real jobs with no inferred edge', async () => {
  for (const mode of ['denied', 'dynamic', 'unpinned']) {
    const f = actionsFixture({ workflows: mode === 'dynamic' ?
      { 'entry.yml': 'jobs:\n  build:\n    strategy:\n      matrix: "${{ fromJSON(needs.plan.outputs.matrix) }}"\n  release:\n    needs: build\n' } : {} });
    f.run.path = '.github/workflows/entry.yml';
    f.run.event = mode === 'unpinned' ? 'workflow_run' : 'workflow_dispatch';
    f.job.name = 'build (linux)';
    f.jobs.push({ id: 2, name: 'release', status: 'queued' });
    const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
    const { card_id: id } = (await actionsTool(rt, { repo: 'octo/repo', run_id: 6201 })).reply.result;
    const main = rt.lastCard(id).html;
    assert.match(main, /已结束 1 \/ 2 个作业/);
    assert.match(main, /build \(linux\)/);
    assert.doesNotMatch(main, /release · 排队中/);
    const edges = (main.match(/style="--actions-wire-wide:1/g) || []).length;
    assert.equal(edges, 0);
    if (mode === 'unpinned') assert.ok(!f.reads.some(url => url.pathname.includes('/contents/')));
  }
});

test('Actions summarizes empty and dense runs until the full job list is requested', async () => {
  for (const count of [0, 49]) {
    const f = actionsFixture();
    f.jobs.length = 0;
    for (let id = 1; id <= count; id++) f.jobs.push({ ...f.job, id, name: 'Package ' + id });
    const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
    const { card_id: id } = (await actionsTool(rt, { repo: 'octo/repo', run_id: 6201 })).reply.result;
    const front = rt.lastCard(id).html;
    assert.match(front, new RegExp('已结束 ' + count + ' / ' + count));
    assert.doesNotMatch(front, /Package 49|data-ghost-action="actions:(graphpage:|jobs:all)/);
    await rt.click(id, 'actions:more');
    assert.doesNotMatch(rt.lastCard(id).html, /Package 49/);
    if (count > 0) {
      assert.match(rt.lastCard(id).html, /data-ghost-action="actions:jobs:all"/);
      await rt.click(id, 'actions:jobs:all');
      for (const page of [1, 2, 3, 4]) await rt.click(id, 'actions:jobpage:' + page);
      assert.match(rt.lastCard(id).html, /Package 49</);
    } else {
      assert.doesNotMatch(rt.lastCard(id).html, /data-ghost-action="actions:jobs:all"/);
    }
  }
});

test('Actions follow keeps one owner and unconfirmed facts across restart, limit and rerun', async () => {
  const f = actionsFixture();
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi, now: f.now });
  const opened = await actionsTool(rt, { repo: 'octo/repo', run_id: 6201 });
  const id = opened.reply.result.card_id;
  assert.deepEqual(opened.reply.result.pending_notices, []);
  await rt.click(id, 'actions:follow');
  await rt.click(id, 'actions:follow');
  assert.equal(f.hostCalls.filter((tool) => tool === 'schedule_create').length, 1);
  const other = await actionsTool(rt, { session_context: { session_id: 's2' }, repo: 'octo/repo', run_id: 6201 });
  await rt.click(other.callId, 'actions:follow', { sessionId: 's2' });
  assert.match(rt.lastCard(other.callId).html, /其他任务已开启通知/);
  assert.equal(f.schedules.size, 1);

  const restarted = createPrRuntime({ github: f.github, hostApi: f.hostApi, now: f.now, files: rt.files });
  const poll = async () => (await actionsTool(restarted, { card_id: id })).reply.result;
  assert.deepEqual((await poll()).pending_notices.map((row) => row.id), ['1:failure:1']);
  f.rejectReads(true);
  assert.equal((await poll()).delivery, 'unconfirmed');
  const last = f.reads.length;
  await poll();
  assert.equal(f.reads.length, last);
  f.rejectReads(false);
  f.advance(91_000);
  f.run.status = 'completed';
  f.run.conclusion = 'failure';
  assert.deepEqual((await poll()).pending_notices.map((row) => row.id), ['1:failure:1', '1:final:failure']);
  await restarted.click(id, 'actions:ack');
  assert.deepEqual((await poll()).pending_notices, []);
  f.run.run_attempt = 2;
  f.run.status = 'waiting';
  f.setApproval([{ environment: { name: 'staging' }, reviewers: [{ type: 'User' }] }]);
  await restarted.click(id, 'actions:follow');
  assert.deepEqual((await poll()).pending_notices.map((row) => row.id), ['2:approval', '2:failure:1']);
  assert.doesNotMatch(restarted.lastCard(id).html, /第 [12] 次尝试/);
  await restarted.click(id, 'actions:more');
  assert.match(restarted.lastCard(id).html, /第 2 次尝试.*第 1 次尝试/s);
  await restarted.click(id, 'actions:more');
  f.run.status = 'completed';
  f.run.conclusion = 'success';
  f.job.conclusion = 'success';
  assert.deepEqual((await poll()).pending_notices.map((row) => row.id), ['2:approval', '2:failure:1', '2:final:success']);
});

test('confirmed job failure does not suppress later jobs and a single run stops after its final receipt', async () => {
  const f = actionsFixture();
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi, now: f.now });
  const id = (await actionsTool(rt, { repo: 'octo/repo', run_id: f.run.id })).reply.result.card_id;
  const poll = async () => (await actionsTool(rt, { card_id: id })).reply.result;
  const confirm = (pending) => f.receipts.push({ status: 'success', scheduleId: 'actions-sch-1', sessionId: 's1',
    resultText: pending.map(notice => notice.marker).join(' ') });

  await rt.click(id, 'actions:follow');
  const first = (await poll()).pending_notices;
  assert.equal(first.length, 1);
  assert.match(first[0].text, /Verify/);
  confirm(first);
  assert.deepEqual((await poll()).pending_notices, []);
  f.jobs.push({ ...f.job, id: 2, name: 'Integration' }, { ...f.job, id: 3, name: 'Pack' });
  const later = (await poll()).pending_notices;
  assert.deepEqual(later.map(notice => notice.text), ['失败作业：Integration · Run tests', '失败作业：Pack · Run tests']);
  confirm(later);
  assert.deepEqual((await poll()).pending_notices, []);
  f.run.status = 'completed';
  f.run.conclusion = 'failure';
  const terminal = await poll();
  assert.equal(terminal.following, true);
  assert.deepEqual(terminal.pending_notices.map(notice => notice.id), ['1:final:failure']);
  confirm(terminal.pending_notices);
  assert.equal((await poll()).following, false);
  assert.equal(f.schedules.get('actions-sch-1').status, 'paused');
  f.run.run_attempt = 2;
  f.run.status = 'in_progress';
  assert.deepEqual((await poll()).pending_notices, []);
  await rt.click(id, 'actions:follow');
  assert.equal(f.schedules.size, 1);
  const restarted = await poll();
  assert.equal(restarted.following, true);
  assert.deepEqual(restarted.pending_notices.map(notice => notice.id), ['2:failure:1', '2:failure:2', '2:failure:3']);
});

test('Actions settles delivered scheduler notices without another tool or model turn', async () => {
  for (const mode of ['finish', 'new-attempt', 'other-owner']) {
    const f = actionsFixture();
    const timers = [];
    const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi,
      onTimer(fn, delay) { if ([2000, 4000, 8000].includes(delay)) timers.push(fn); return timers.length; } });
    const { card_id: id } = (await actionsTool(rt, { repo: 'octo/repo', run_id: 6201, follow: true })).reply.result;
    f.run.status = 'completed';
    f.run.conclusion = f.job.conclusion = 'success';
    const notice = (await actionsTool(rt, { card_id: id })).reply.result.pending_notices.find(row => row.id === '1:final:success');
    assert.equal(timers.length, 1);
    const row = f.schedules.get('actions-sch-1');
    const stored = () => JSON.parse(rt.files.get('actions-cards/' + id + '.json'));
    const marker = notice.marker;
    f.receipts.push({ scheduleId: row.id, sessionId: 's1', status: 'failed', resultText: marker });
    f.receipts.push({ scheduleId: row.id, sessionId: 's2', status: 'success', resultText: marker });
    f.receipts.push({ scheduleId: 'another-schedule', sessionId: 's1', status: 'success', resultText: marker });
    timers.shift()();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(row.status, 'active');
    assert.ok(stored().pending.some(event => event.id === notice.id));
    const sent = stored().pending.map(event => '[actions:' + id + ':' + event.id + ']').join(' ');
    f.receipts.push({ scheduleId: row.id, sessionId: 's1', status: 'success', resultText: sent });
    if (mode === 'new-attempt') { f.run.run_attempt = 2; f.run.status = 'in_progress'; }
    if (mode === 'other-owner') row.targetSessionId = 's2';
    const before = rt.cards(id).length;
    timers.shift()();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(rt.cards(id).length, before + (mode === 'other-owner' ? 0 : 1));
    assert.equal(row.status, mode === 'finish' ? 'paused' : 'active');
    assert.equal(stored().following, mode !== 'finish');
    assert.equal(stored().pending.some(event => event.id === notice.id), mode === 'other-owner');
    assert.equal(rt.agentRuns.length, 0);
  }
});

test('terminal receipt does not pause a newer attempt or a changed schedule owner', async () => {
  for (const changed of ['attempt', 'owner', 'rate']) {
    const f = actionsFixture();
    const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi, now: f.now });
    const id = (await actionsTool(rt, { repo: 'octo/repo', run_id: f.run.id })).reply.result.card_id;
    await rt.click(id, 'actions:follow');
    f.run.status = 'completed';
    f.run.conclusion = 'failure';
    const poll = async () => (await actionsTool(rt, { card_id: id })).reply.result;
    const terminal = await poll();
    f.receipts.push({ status: 'success', scheduleId: 'actions-sch-1', sessionId: 's1', resultText: terminal.pending_notices.map(notice => notice.marker).join(' ') });
    let reads = 0;
    f.onRunRead(() => {
      reads++;
      if (changed === 'attempt' && reads === 2) { f.run.run_attempt = 2; f.run.status = 'in_progress'; }
      if (changed === 'owner' && reads === 2) f.schedules.get('actions-sch-1').targetSessionId = 'another-task';
    });
    if (changed === 'rate') f.rejectReads(true);
    await poll();
    assert.equal(f.schedules.get('actions-sch-1').status, 'active', changed);
    assert.equal(f.hostCalls.includes('schedule_pause'), false, changed);
    assert.ok(reads >= (changed === 'rate' ? 1 : 2), changed);
  }
});

test('Actions follow wakes on App repository events and relaxes its timer only while App delivery is confirmed', async () => {
  const f = actionsFixture();
  Object.assign(f.job, { status: 'in_progress', conclusion: null });
  Object.assign(f.job.steps[0], { status: 'in_progress', conclusion: null });
  const timers = [];
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi, now: f.now,
    onTimer(fn, delay) { if (delay === 60000) timers.push(fn); return timers.length; } });
  const { card_id: id } = (await actionsTool(rt, { repo: 'OCTO/Repo', run_id: 6201, follow: true })).reply.result;
  const row = f.schedules.get('actions-sch-1');
  assert.deepEqual(JSON.parse(JSON.stringify(row.webhookTrigger)), { source: { preset: 'github-app', repositories: ['octo/repo'] },
    events: ['workflow_run.completed', 'check_run.completed'] });
  assert.deepEqual([row.cronExpr, row.intervalMs], ['*/5 * * * *', 300000]);
  const poll = async () => (await actionsTool(rt, { card_id: id })).reply.result;
  const updates = () => f.hostCalls.filter(call => call === 'schedule_update').length;
  const flush = async () => { for (let i = 0; i < 30; i++) await new Promise(resolve => setImmediate(resolve)); };

  const decide = (code, at) => f.setDecision({ scheduleId: row.id, lastResult: { code, reason: code === 1 ? 'rule or observation failed' : 'idle', at },
    allowed: [], filtered: [], uncertain: [] });
  row.webhookStatus = { receiver: 'cloud', hasSecret: true, connected: false, problem: 'failed' };
  await poll();
  assert.equal(updates(), 0, 'unconfirmed delivery keeps five-minute checks');
  row.webhookStatus = { receiver: 'cloud', hasSecret: true, connected: true };
  await poll();
  assert.equal(updates(), 0, 'no background check has read GitHub yet');
  decide(2, 1);
  await poll();
  assert.deepEqual([row.cronExpr, row.intervalMs], ['*/30 * * * *', 1800000]);
  await poll();
  assert.equal(updates(), 1);

  // A notice waiting for its delivery receipt keeps the five-minute retries.
  Object.assign(f.job, { status: 'completed', conclusion: 'failure' });
  Object.assign(f.job.steps[0], { status: 'completed', conclusion: 'failure' });
  const pending = (await poll()).pending_notices;
  assert.deepEqual(pending.map(notice => notice.id), ['1:failure:1']);
  assert.equal(row.intervalMs, 300000);
  f.receipts.push({ status: 'success', scheduleId: row.id, sessionId: 's1', resultText: pending.map(notice => notice.marker).join(' ') });
  assert.deepEqual((await poll()).pending_notices, []);
  assert.equal(row.intervalMs, 1800000);

  // The background observation follows a lost App connection.
  const tick = async () => { assert.equal(timers.length, 1); timers.shift()(); await flush(); };
  row.webhookStatus = { receiver: 'cloud', hasSecret: true, connected: false, problem: 'failed' };
  decide(2, 2);
  await tick();
  assert.deepEqual([row.cronExpr, row.intervalMs], ['*/5 * * * *', 300000]);

  // Without a new check, the idle watch rereads delivery at most every five minutes.
  row.webhookStatus = { receiver: 'cloud', hasSecret: true, connected: true };
  await tick();
  assert.equal(row.intervalMs, 1800000);
  row.webhookStatus = { receiver: 'cloud', hasSecret: true, connected: false, problem: 'failed' };
  await tick();
  assert.equal(row.intervalMs, 1800000);
  f.advance(300000);
  await tick();
  assert.equal(row.intervalMs, 300000);

  // A failed check keeps five-minute retries until a check succeeds again.
  row.webhookStatus = { receiver: 'cloud', hasSecret: true, connected: true };
  decide(1, 3);
  await tick();
  assert.equal(row.intervalMs, 300000);
  decide(2, 4);
  await tick();
  assert.equal(row.intervalMs, 1800000);

  // An update that lands without its reply is still recognised as this card's.
  row.webhookStatus = { receiver: 'cloud', hasSecret: true, connected: false, problem: 'failed' };
  f.loseNextUpdateReply();
  await poll();
  assert.equal(row.intervalMs, 300000);
  const afterLost = updates();
  await poll();
  assert.equal(updates(), afterLost);
  row.webhookStatus = { receiver: 'cloud', hasSecret: true, connected: true };
  await poll();
  assert.equal(row.intervalMs, 1800000, 'the card still manages the interval');

  // Once an Automation edit is seen, the interval stays the user's, even after
  // it is set back to the value this card last chose.
  Object.assign(row, { cronExpr: '*/5 * * * *', intervalMs: 300000 });
  const before = updates();
  await poll();
  Object.assign(row, { cronExpr: '*/30 * * * *', intervalMs: 1800000,
    webhookStatus: { receiver: 'cloud', hasSecret: true, connected: false, problem: 'failed' } });
  await poll();
  f.advance(300000);
  await tick();
  assert.equal(updates(), before);
  assert.equal(row.intervalMs, 1800000);
});

test('Actions follow keeps timed checks when the host does not accept App repository events', async () => {
  const rejections = [
    { errorCode: 'INVALID_ARGS', message: 'Invalid arguments',
      data: { validation_errors: [{ code: 'unrecognized_keys', keys: ['webhookTrigger'], path: [] }] } },
    { errorCode: 'INVALID_ARGS', message: 'Invalid arguments',
      data: { validation_errors: [{ code: 'unrecognized_keys', keys: ['repositories'], path: ['webhookTrigger', 'source'] }] } },
    { errorCode: 'INVALID_PARAMS', message: 'unsupported GitHub App event filter' },
  ];
  for (const rejection of rejections) {
    const f = actionsFixture();
    const created = [];
    f.onCreate(args => { created.push(args); return args.webhookTrigger ? rejection : null; });
    const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi, now: f.now });
    const out = (await actionsTool(rt, { repo: 'octo/repo', run_id: 6201, follow: true })).reply.result;
    assert.equal(out.follow_state, 'active', rejection.message);
    assert.equal(created.length, 2, rejection.message);
    const row = f.schedules.get('actions-sch-1');
    assert.equal(row.webhookTrigger, undefined);
    assert.deepEqual([row.cronExpr, row.intervalMs], ['*/5 * * * *', 300000]);
    row.webhookStatus = { receiver: 'cloud', hasSecret: true, connected: true };
    await actionsTool(rt, { card_id: out.card_id });
    assert.equal(f.hostCalls.includes('schedule_update'), false, rejection.message);
  }
  const f = actionsFixture();
  let creates = 0;
  f.onCreate(() => { creates++; return { errorCode: 'INTERNAL', message: 'storage unavailable' }; });
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi, now: f.now });
  const out = (await actionsTool(rt, { repo: 'octo/repo', run_id: 6201, follow: true })).reply.result;
  assert.equal(out.following, false);
  assert.equal(creates, 1, 'other create failures are not retried');
});

test('Actions explains background approval at start and keeps pending facts without an authorized receipt', async () => {
  const f = actionsFixture();
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi, now: f.now });
  const id = (await actionsTool(rt, { repo: 'octo/repo', run_id: f.run.id })).reply.result.card_id;
  const approvalCopy = /后台轮次可能需要在当前会话批准 GitHub 插件的 Actions 进度检查/;
  assert.doesNotMatch(rt.lastCard(id).html, approvalCopy);
  await rt.click(id, 'actions:follow');
  assert.doesNotMatch(rt.lastCard(id).html, approvalCopy);
  await rt.click(id, 'actions:more');
  assert.match(rt.lastCard(id).html, approvalCopy);
  await rt.click(id, 'actions:more');
  const before = rt.lastCard(id);
  await rt.click(id, 'actions:follow');
  assert.equal(rt.lastCard(id), before);
  assert.equal(f.schedules.size, 1);

  const poll = async () => (await actionsTool(rt, { card_id: id })).reply.result;
  const first = await poll();
  assert.doesNotMatch(rt.lastCard(id).html, approvalCopy);
  const receipt = { scheduleId: 'actions-sch-1', sessionId: 's1', status: 'running',
    resultText: first.pending_notices[0].marker };
  f.receipts.push(receipt);
  assert.deepEqual((await poll()).pending_notices, first.pending_notices);
  receipt.status = 'error';
  assert.deepEqual((await poll()).pending_notices, first.pending_notices);
  receipt.status = 'success';
  assert.deepEqual((await poll()).pending_notices, []);
  assert.deepEqual((await poll()).pending_notices, []);
});

test('Actions uses exact hook ownership, not the translated prompt or appended shell syntax', async () => {
  for (const variant of ['posix','windows','edited','foreign','wrong-entry','wrong-id']) {
    const f = actionsFixture();
    const rt = createPrRuntime({github:f.github,hostApi:f.hostApi});
    if (variant==='windows') f.setPlatform('win32');
    const started = (await actionsTool(rt,{repo:'octo/repo',run_id:6201,follow:true,follow_rule:'custom'})).reply.result;
    assert.equal(started.follow_state,'active',variant);
    const row = f.schedules.get('actions-sch-1');
    row.prompt = '用户自定义提示词';
    row.preRunHook.command += ' --rule-file "/home/fixture/rules/example.cjs"';
    if (variant==='posix') row.preRunHook.command = row.preRunHook.command.replace(/"([^"]+)"/, "'$1'");
    if (variant==='windows') {
      f.setPlatform('win32');
      row.preRunHook.command = row.preRunHook.command.replace('/scripts/pr-node.cjs','\\scripts\\pr-node.cjs')
        .replace('"/home/fixture/rules/example.cjs"','"C:\\Users\\Fixture\\my rule.cjs"');
    }
    if (variant==='edited') row.preRunHook.command += ' && echo no';
    if (variant==='foreign') row.targetSessionId = 's2';
    if (variant==='wrong-entry') row.preRunHook.command = row.preRunHook.command.replace('/approved','/other');
    if (variant==='wrong-id') row.id = 'other';
    const refreshed = (await actionsTool(rt,{card_id:started.card_id})).reply.result;
    const recognized = ['posix','windows'].includes(variant);
    assert.equal(refreshed.following,recognized,variant);
    await rt.click(started.card_id,'actions:stop');
    assert.equal(row.status,recognized?'paused':'active',variant);
    assert.equal(f.schedules.size,1,variant);
  }
});

test('Actions returns a read-only reference to the verified task with an active or paused follow', async () => {
  for (const status of ['active', 'paused']) {
    const f = actionsFixture();
    const rt = createPrRuntime({github:f.github,hostApi:f.hostApi});
    const args = {repo:'octo/repo',run_id:6201,follow:true,follow_rule:'custom'};
    const first = (await actionsTool(rt,args)).reply.result;
    assert.equal(first.follow_state,'active');
    const row = f.schedules.get('actions-sch-1');
    row.status = status;
    row.preRunHook.command = row.preRunHook.command.replace(/"([^"]+)"/, "'$1'") + ' --rule-file "/home/fixture/example.cjs"';
    const ownerBefore = JSON.stringify(row);
    const before = f.hostCalls.length;
    const second = await actionsTool(rt,{...args,follow_rule:'exceptions',session_context:{session_id:'s2'}});
    assert.equal(second.reply.result.disposition,'existing_task');
    assert.equal(second.reply.result.follow_state,'existing_task');
    assert.equal(second.reply.result.following,false);
    assert.equal(second.reply.result.owner_session_id,'s1');
    assert.equal(second.reply.result.owner_card_id,first.card_id);
    assert.equal(second.reply.result.task_url,'cindy://session/s1');
    assert.match(second.reply.result.next,/不要在回复中重复显示 task_url/);
    assert.equal(second.reply.result.read_error,undefined);
    assert.deepEqual(second.reply.result.pending_notices,[]);
    const html = rt.lastCard(second.callId).html;
    assert.match(html,/其他任务已开启通知/);
    assert.equal(html.includes('通知已暂停'),status==='paused');
    assert.match(html,/data-ghost-action="actions:open-task" data-ghost-session-link="cindy:\/\/session\/s1"/);
    assert.doesNotMatch(html,/data-ghost-action="actions:(follow|stop)"/);
    assert.ok(f.hostCalls.slice(before).every(tool => ['schedule_list','schedule_get'].includes(tool)));
    assert.equal(f.schedules.size,1);
    assert.equal(JSON.stringify(row),ownerBefore);
    const refreshed = await actionsTool(rt,{ card_id:second.callId,session_context:{session_id:'s2'} });
    assert.equal(refreshed.reply.result.follow_state,'existing_task');
    await rt.click(second.callId,'actions:open-task',{sessionId:'s2'});
    assert.equal(rt.agentRuns.at(-1)?.event.task_url,'cindy://session/s1');
    assert.equal(rt.agentRuns.at(-1)?.event.action,'open-task');
    await rt.click(second.callId,'actions:stop',{sessionId:'s2'});
    assert.equal(JSON.stringify(row),ownerBefore);
    f.schedules.delete(row.id);
    await rt.click(second.callId,'actions:open-task',{sessionId:'s2'});
    assert.equal(rt.agentRuns.length,1, 'never navigate to an owner that disappeared');
    assert.doesNotMatch(rt.lastCard(second.callId).html,/data-ghost-session-link/);
  }
});

test('Actions reuses the same owner card and does not create a second subscription in the same task', async () => {
  const f = actionsFixture();
  const rt = createPrRuntime({github:f.github,hostApi:f.hostApi});
  const args = {repo:'octo/repo',run_id:6201,follow:true};
  const first = (await actionsTool(rt,args)).reply.result;
  const repeat = (await actionsTool(rt,args)).reply.result;
  assert.equal(repeat.card_id,first.card_id);
  assert.equal(repeat.follow_state,'active');
  const other = await actionsTool(rt,{repo:'octo/repo',run_id:6201,session_context:{session_id:'s2'}});
  const files = [...rt.files.entries()].filter(([path]) => path.startsWith('actions-cards/'));
  const [path, record] = files.find(([,raw]) => JSON.parse(raw).id === other.callId);
  rt.files.set(path,JSON.stringify({...JSON.parse(record),sessionId:'s1'}));
  const duplicate = await actionsTool(rt,{card_id:other.callId,follow:true});
  assert.equal(duplicate.reply.result.follow_state,'existing_task');
  assert.equal(duplicate.reply.result.owner_session_id,'s1');
  assert.equal(duplicate.reply.result.owner_card_id,first.card_id);
  assert.equal(duplicate.reply.result.task_url,undefined);
  assert.match(rt.cards(other.callId).at(-1).html,/本会话已有另一张卡开启通知/);
  assert.doesNotMatch(rt.cards(other.callId).at(-1).html,/data-ghost-session-link/);
  assert.equal(f.hostCalls.filter(tool => tool==='schedule_create').length,1);
  assert.equal(f.schedules.size,1);
});

test('Actions names unverified automations without granting ownership or writing schedules', async () => {
  for (const variant of ['custom-prompt','wrong-card','wrong-run','no-recurring','wrong-launcher','extra-arguments','changed-id','multiple']) {
    const f = actionsFixture();
    const rt = createPrRuntime({github:f.github,hostApi:f.hostApi});
    const args = {repo:'octo/repo',run_id:6201,follow:true};
    const first = (await actionsTool(rt,args)).reply.result;
    const row = f.schedules.get('actions-sch-1');
    row.name = 'Fixture follow-up ' + variant;
    const url = 'https://github.com/octo/repo/actions/runs/6201';
    if (variant==='custom-prompt') row.prompt = 'Read ' + url;
    if (variant==='wrong-card') row.prompt = row.prompt.replace(first.card_id,'different-card');
    if (variant==='wrong-run') row.prompt = 'Related: ' + url + '\n' + row.prompt.replace('/6201','/6202');
    if (variant==='no-recurring') row.recurring = false;
    if (variant==='wrong-launcher') row.preRunHook.command = row.preRunHook.command.replace('/approved','/unapproved');
    if (variant==='extra-arguments') row.preRunHook.command += ' --unexpected';
    if (variant==='changed-id') f.onGet(() => { row.id = 'changed-schedule'; });
    if (variant==='multiple') f.schedules.set('second',{...row,id:'second'});
    const before = f.hostCalls.length;
    const second = await actionsTool(rt,{...args,session_context:{session_id:'s2'}});
    const res = second.reply.result;
    assert.equal(res.follow_state,'unverified',variant);
    assert.ok(res.read_error.includes(row.name),variant);
    assert.equal(res.task_url,undefined,variant);
    assert.doesNotMatch(rt.lastCard(second.callId).html,/data-ghost-session-link/,variant);
    assert.ok(f.hostCalls.slice(before).every(tool => ['schedule_list','schedule_get'].includes(tool)),variant);
  }
});

test('Actions cannot report an active follow if the initial checkpoint write failed', async () => {
  const f = actionsFixture();
  f.refuseCheckpoint();
  const rt = createPrRuntime({github:f.github,hostApi:f.hostApi});
  const reply = (await actionsTool(rt,{repo:'octo/repo',run_id:6201,follow:true})).reply.result;
  assert.equal(reply.following,false);
  assert.notEqual(reply.follow_state,'active');
  assert.match(reply.read_error,/未能保存本机通知记录/);
  assert.equal(f.schedules.get('actions-sch-1').status,'paused');
  assert.deepEqual(reply.pending_notices,[]);
});

test('Actions preserves cancelled job event IDs with distinct copy and marks exhausted delivery uncertain', async () => {
  const f = actionsFixture();
  f.job.conclusion = 'cancelled';
  const rt = createPrRuntime({github:f.github,hostApi:f.hostApi});
  const a = (await actionsTool(rt,{repo:'octo/repo',run_id:6201,follow:true})).reply.result;
  assert.deepEqual(a.pending_notices.map(e=>[e.id,e.text]),[['1:failure:1','作业已取消：Verify']]);
  const {eventsForRun} = await import('../cindy-github/skills/pr/scripts/lib/actions-events.cjs');
  const event = eventsForRun({attempt:1,jobs:[{id:1,name:'Verify',state:'cancelled'}]})[0];
  assert.equal(event.kind,'job_failure');
  const final = {id:'1:final:success',kind:'run_finished',state:'success',final:true};
  f.receipts.push({scheduleId:'actions-sch-1',status:'failed',errorMsg:'REMOTE_AGENT_SHARE_UNAVAILABLE',preRunHookResult:{exitCode:0}});
  f.setDecision({scheduleId:'actions-sch-1',allowed:[event],lastResult:{reason:'allowed',at:100}});
  assert.equal((await actionsTool(rt,{card_id:a.card_id})).reply.result.delivery,'retrying');
  await rt.click(a.card_id,'actions:more');
  assert.match(rt.lastCard(a.card_id).html,/本轮未发出，等待重试/);
  Object.assign(f.run,{status:'completed',conclusion:'success'});
  f.setDecision({scheduleId:'actions-sch-1',terminal:final.id,allowed:[],uncertain:[event,final],lastResult:{reason:'delivery uncertain',at:101}});
  const end = (await actionsTool(rt,{card_id:a.card_id})).reply.result;
  assert.equal(end.delivery,'unknown');
  assert.deepEqual(end.pending_notices,[]);
  assert.equal(f.schedules.get('actions-sch-1').status,'paused');
  assert.match(rt.lastCard(a.card_id).html,/最近一次规则判定：无法确定是否送达/);
  assert.doesNotMatch(rt.lastCard(a.card_id).html,/delivery uncertain/);
  assert.match(rt.lastCard(a.card_id).html,/>运行已通过<\/div>/);
  assert.match(rt.lastCard(a.card_id).html,/作业已取消：Verify/);
});

test('Actions recognizes only the two supported literal matrix naming forms', () => {
  const data = [
    'jobs:', '  verify:', "    name: ${{ matrix.part == 'x' && 'Checks' || matrix.part }}",
    '    strategy:', '      matrix:',
    "        part: ${{ fromJSON(github.event_name == 'push' && '[\"x\",\"y\"]' || '[\"x\"]') }}",
    '  deploy:', '    needs: verify',
  ].join('\n');
  const read = text=>parseWorkflow(Buffer.from(text).toString('base64'));
  assert.deepEqual(read(data)[0].names,['Checks','y']);
  assert.deepEqual(read(data)[1].needs,['verify']);
  assert.deepEqual(read(data.replace("github.event_name == 'push'",'inputs.dynamic()'))[0].names,[]);
  assert.deepEqual(read(data.replace("matrix.part == 'x'","matrix.other == 'x'"))[0].names,[]);
});

test('Actions precheck filters progress, preserves allowed events, and bounds delivery retries', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'actions-precheck-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const binary = join(dir, 'gh');
  const data = join(dir, 'snapshot.json');
  const mock = join(dir, 'gh.cjs');
  writeFileSync(binary, `#!/bin/sh
exec "$ACTIONS_TEST_NODE" "$ACTIONS_TEST_GH" "$@"
`, { mode: 0o700 });
  writeFileSync(mock, `const data = JSON.parse(require('node:fs').readFileSync(process.env.ACTIONS_TEST_SNAPSHOT, 'utf8'));
process.stdout.write('HTTP/2 200 OK\\r\\ncontent-type: application/json\\r\\n\\r\\n' + JSON.stringify(process.argv[3].includes('/jobs') ? data.jobs : data.run));
`, { mode: 0o700 });
  const url = name => fileURLToPath(new URL('../cindy-github/skills/pr/scripts/' + name, import.meta.url));
  const { default: state } = await import('../cindy-github/skills/pr/scripts/lib/actions-gate-state.cjs');
  const sha = 'a'.repeat(40);
  const run = { id: 42, run_attempt: 1, status: 'in_progress', head_sha: sha };
  const job = { id: 123, status: 'in_progress', steps: [{ status: 'in_progress' }] };
  const cfg = {repo:'octo/repo',runId:42,sha,scheduleId:'rule-schedule',rule:'exceptions',knownNotices:[]};
  const tick = {event:'schedule-pre-run',scheduleId:cfg.scheduleId,runId:'tick-1'};
  let jobs = [job];
  const invoke = (expect, reason, args = [], payload = tick) => {
    state.saveState(dir, 'test-card', cfg);
    writeFileSync(data, JSON.stringify({ run, jobs: { jobs, total_count: jobs.length } }));
    const out = spawnSync(process.execPath, [url('actions-heartbeat-gate.mjs'), 'test-card', '--subscription', ...args], {
      input:payload && JSON.stringify(payload),
      cwd: dir, encoding: 'utf8', env: { ...process.env, HOME: dir, CINDY_PR_STATE_DIR: dir,
        PATH: dir + ':' + process.env.PATH, ACTIONS_TEST_SNAPSHOT: data,
        ACTIONS_TEST_NODE: process.execPath, ACTIONS_TEST_GH: mock },
    });
    assert.equal(out.status, expect, out.stderr + out.stdout);
    assert.match(out.stdout, reason);
    return out.stdout;
  };
  invoke(2, /idle/);
  jobs = [job, ...[124,125,126,127].map(id => ({ id, status: 'queued', steps: [] }))];
  invoke(2, /idle/);
  job.status = 'completed'; job.conclusion = 'failure';
  invoke(0, /allowed/);
  cfg.knownNotices = ['1:failure:123'];
  invoke(2, /idle/);
  cfg.rule = 'final'; cfg.scheduleId = tick.scheduleId = 'final-schedule'; cfg.knownNotices = [];
  run.run_attempt = 2; run.status = 'completed';
  const read = () => state.readDecision(dir, 'test-card', cfg.scheduleId);
  job.status = 'completed'; job.conclusion = 'failure'; job.name = 'release';
  run.conclusion = 'failure';
  invoke(1, /identity unavailable/, [], {...tick,scheduleId:'other'});
  for (const id of ['test', 'self-test']) {
    assert.doesNotMatch(invoke(0, /allowed/, [], { ...tick, scheduleId: id, runId: id, recheckPendingSupported: true }),
      /CINDY_RECHECK_PENDING=/);
  }
  assert.equal(read(), null, 'test mode never consumes candidates');
  assert.doesNotMatch(invoke(0, /allowed/, [], tick), /CINDY_RECHECK_PENDING=/);
  assert.deepEqual(read().allowed.map(e => e.id), ['2:final:failure']);
  assert.deepEqual(read().filtered, [], 'final-only run did not request job events');
  invoke(2, /awaiting receipt/, [], tick);
  cfg.knownNotices = ['2:final:failure'];
  invoke(2, /idle/, [], tick);
  cfg.scheduleId = 'custom-schedule'; tick.scheduleId = cfg.scheduleId;
  cfg.rule = 'custom'; cfg.knownNotices = [];
  const directory = join(dir,'.config','cindy','actions-rules');
  mkdirSync(directory,{recursive:true});
  const ruleFile = join(directory,'production.cjs');
  const custom = ['--rule-file',ruleFile];
  const script = "const input=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(JSON.stringify({allow:input.events.filter(e=>e.kind==='job_failure' && e.jobName==='release' && e.environment==='production').map(e=>e.id)}));";
  writeFileSync(ruleFile,script);
  invoke(2,/filtered/,custom,tick);
  assert.equal(read().terminal,'2:final:failure');
  assert.deepEqual(read().allowed,[]);
  job.environment = {name:'production'};
  run.run_attempt = 3;
  invoke(0,/allowed/,custom,tick);
  assert.deepEqual(read().allowed.map(e=>e.id), ['3:failure:123']);
  assert.ok(read().filtered.includes('3:final:failure'));
  assert.equal(read().allowed[0].attempt,3);
  cfg.knownNotices = ['3:failure:123'];
  invoke(2,/idle/,custom,tick);
  run.run_attempt = 4;
  writeFileSync(ruleFile,'for (;;) {}');
  invoke(1,/timed out/,custom,tick);
  assert.equal(read().undecided.length,2);
  invoke(2,/retry deferred/,custom,tick);
  writeFileSync(ruleFile,script);
  state.saveDecision(dir,'test-card',{...read(),retryAt:0});
  run.run_attempt = 5; run.status='in_progress'; job.status='in_progress';
  invoke(0,/allowed/,custom,tick);
  assert.deepEqual(read().allowed.map(e=>e.id), ['4:failure:123']);
  cfg.rule = 'final'; cfg.scheduleId = tick.scheduleId = 'retry-schedule';
  run.status = 'completed'; run.conclusion = 'success';
  const id = '5:final:success';
  for (let count=1; count<=3;count++) {
    const payload = { ...tick, runId: `scheduler-run-${count}`, recheckPendingSupported: true };
    const pendingLine = count < 3 ? `CINDY_RECHECK_PENDING=${payload.runId}\n` : '';
    assert.equal(invoke(0, /allowed/, [], payload), `Actions check: allowed\n${pendingLine}CINDY_PRECHECK_OK\n`);
    assert.equal(read().attempts[id].count,count);
    assert.doesNotMatch(invoke(2, /awaiting receipt/, [], payload), /CINDY_RECHECK_PENDING=/);
    const record = read();
    record.attempts[id].after = 0;
    state.saveDecision(dir,'test-card',record);
  }
  invoke(2,/delivery uncertain/);
  assert.equal(read().allowed.length,0);
  assert.deepEqual(read().uncertain.map(e=>e.id),[id]);
  invoke(2,/delivery uncertain/);

  // App repository events: a complete batch for other commits skips without a GitHub read.
  const push = (...shas) => ({ ...tick, webhook: { omitted: 0, events: shas.map((headSha, index) => ({ deliveryId: 'd' + index,
    event: 'check_run', action: 'completed', receivedAt: 1, repository: 'octo/repo', ...(headSha ? { headSha } : {}) })) } });
  const other = 'b'.repeat(40);
  const settled = JSON.stringify(read());
  run.id = 999; // any GitHub read would now fail the check
  invoke(2, /unrelated event/, [], push(other, other));
  run.id = 42;
  assert.equal(JSON.stringify(read()), settled, 'an unrelated batch records nothing');
  invoke(2, /delivery uncertain/, [], push(other, sha.toUpperCase()));
  invoke(2, /delivery uncertain/, [], push(other, undefined));
  invoke(2, /delivery uncertain/, [], { ...tick, webhook: { ...push(other).webhook, omitted: 3 } });
  // A notice waiting for its retry still uses the round.
  cfg.scheduleId = tick.scheduleId = 'push-schedule';
  run.run_attempt = 6; run.conclusion = 'failure';
  invoke(0, /allowed/, [], push(sha));
  invoke(2, /awaiting receipt/, [], push(other));

  // A new event does not make an older event's final attempt safe to defer.
  cfg.scheduleId = tick.scheduleId = 'mixed-attempts';
  const older = { id: '4:final:failure', kind: 'run_final', final: true, attempt: 4 };
  state.saveDecision(dir, 'test-card', {
    scheduleId: cfg.scheduleId, allowed: [older], filtered: [], attempts: { [older.id]: { count: 2, after: 0 } },
  });
  const negotiated = { ...tick, recheckPendingSupported: true };
  assert.doesNotMatch(invoke(0, /allowed/, [], negotiated), /CINDY_RECHECK_PENDING=/);
  assert.equal(read().attempts[older.id].count, 3);
  assert.equal(read().attempts['6:final:failure'].count, 1);
});

test('Actions precheck bounds the whole serial read so a hanging request still saves backoff', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'actions-budget-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = join(dir, 'calls.log');
  const mock = join(dir, 'gh.cjs');
  writeFileSync(join(dir, 'gh'), `#!/bin/sh
exec "$ACTIONS_TEST_NODE" "$ACTIONS_TEST_GH" "$@"
`, { mode: 0o700 });
  const sha = 'a'.repeat(40);
  writeFileSync(mock, `const fs = require('node:fs');
const address = process.argv[3];
fs.appendFileSync(${JSON.stringify(calls)}, address + '\\n');
if (address.endsWith('/pending_deployments')) setTimeout(() => {}, 30000);
else setTimeout(() => {
  const body = address.includes('/jobs')
    ? { total_count: 101, jobs: Array.from({ length: address.endsWith('page=1') ? 100 : 1 }, (_, i) => ({ id: i + 1, status: 'queued', steps: [] })) }
    : { id: 42, run_attempt: 1, status: 'waiting', head_sha: '${sha}' };
  process.stdout.write('HTTP/2 200 OK\\r\\ncontent-type: application/json\\r\\n\\r\\n' + JSON.stringify(body));
}, 300);
`);
  const script = fileURLToPath(new URL('../cindy-github/skills/pr/scripts/actions-heartbeat-gate.mjs', import.meta.url));
  const { default: state } = await import('../cindy-github/skills/pr/scripts/lib/actions-gate-state.cjs');
  state.saveState(dir, 'test-card', {repo:'octo/repo',runId:42,sha,scheduleId:'rule-schedule',rule:'exceptions',knownNotices:[]});
  const invoke = () => spawnSync(process.execPath, [script, 'test-card', '--subscription'], {
    input: JSON.stringify({event:'schedule-pre-run',scheduleId:'rule-schedule',runId:'tick-1'}),
    cwd: dir, encoding: 'utf8', timeout: 12000, env: { ...process.env, HOME: dir, CINDY_PR_STATE_DIR: dir,
      CINDY_ACTIONS_OBSERVE_TIMEOUT_MS: '4000', PATH: dir + ':' + process.env.PATH,
      ACTIONS_TEST_NODE: process.execPath, ACTIONS_TEST_GH: mock },
  });
  const started = Date.now();
  const out = invoke();
  assert.equal(out.status, 1, out.stderr + out.stdout);
  assert.match(out.stdout, /rule or observation failed/);
  assert.ok(Date.now() - started < 10000, 'the last request must only get what is left of the budget');
  assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 4);
  const record = state.readDecision(dir, 'test-card', 'rule-schedule');
  assert.equal(record.failures, 1);
  assert.ok(record.retryAt > started);
  assert.match(invoke().stdout, /retry deferred/);
});

test('Actions cardEnabled=false suppresses new cards and schedules globally or per-repo while keeping existing card_id refreshes working', async () => {
  // 1) Global cardEnabled=false returns concise plain-text summary without card-update or schedule.
  {
    const f = actionsFixture();
    const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi, kv: { actionsCard: { cardEnabled: false, autoNotify: true } } });
    const res = (await actionsTool(rt, { repo: 'octo/repo', run_id: 6201, triggered: true })).reply.result;
    assert.equal(res.card_disabled, true);
    assert.equal(res.card_shown, false);
    assert.equal(res.following, false);
    assert.equal(res.follow_state, 'inactive');
    assert.equal(res.url, 'https://github.com/octo/repo/actions/runs/6201');
    assert.equal(res.settings.card_enabled, false);
    assert.match(res.summary, /Build image.*Verify/);
    assert.match(res.next, /已关闭 Actions 进度卡/);
    assert.equal(rt.sent.filter((m) => m.type === 'card-update').length, 0);
    assert.equal(f.schedules.size, 0);
  }

  // 2) Per-repo override cardEnabled=true overrides global false; another repo stays disabled.
  {
    const f = actionsFixture();
    const rt = createPrRuntime({
      github: f.github,
      hostApi: f.hostApi,
      kv: { actionsCard: { cardEnabled: false, repoOverrides: { 'octo/repo': { cardEnabled: true } } } },
    });
    const enabled = await actionsTool(rt, { repo: 'octo/repo', run_id: 6201 });
    assert.equal(enabled.reply.result.card_disabled, undefined);
    assert.equal(rt.cards(enabled.callId).length, 1);

    // Flip repo override off via settings gear on the active card: existing card_id refresh still works.
    await rt.click(enabled.callId, 'actions:settings');
    await rt.click(enabled.callId, 'actions:set:toggle:cardEnabled');
    assert.equal(rt.kv.actionsCard.repoOverrides, undefined); // matches global false, pruned cleanly
    const refreshed = await actionsTool(rt, { card_id: enabled.callId });
    assert.equal(refreshed.reply.result.card_disabled, undefined);
    assert.equal(refreshed.reply.result.card_id, enabled.callId);
  }
});

test('Actions triggered=true obeys autoNotify, notifyRule, and notifyModel with older-host fallbacks', async () => {
  const modelRoute = {
    agentKind: 'cc',
    providerId: 'anthropic',
    model: 'claude-sonnet-4-5',
    effort: 'medium',
    fastMode: false,
    modelGroup: 'actions-fast',
  };

  // 1) Default autoNotify=false: triggered=true renders compact card with CTA and creates no schedule.
  {
    const f = actionsFixture();
    const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
    const out = await actionsTool(rt, { repo: 'octo/repo', run_id: 6201, triggered: true });
    assert.equal(out.reply.result.following, false);
    assert.equal(out.reply.result.follow_state, 'inactive');
    assert.equal(out.reply.result.settings.auto_notify, false);
    assert.equal(f.schedules.size, 0);
    assert.match(rt.lastCard(out.callId).html, /开启通知/);
  }

  // 2) Global autoNotify=true + notifyRule=final + notifyModel with modelGroup rejected on older host -> falls back cleanly.
  {
    const f = actionsFixture();
    const createdArgs = [];
    f.onCreate((args) => {
      createdArgs.push(JSON.parse(JSON.stringify(args)));
      if (args.modelGroup) {
        return {
          errorCode: 'INVALID_ARGS',
          message: 'Invalid arguments',
          data: { validation_errors: [{ code: 'unrecognized_keys', keys: ['modelGroup'], path: [] }] },
        };
      }
      return null;
    });
    const rt = createPrRuntime({
      github: f.github,
      hostApi: f.hostApi,
      kv: {
        actionsCard: {
          cardEnabled: true,
          autoNotify: true,
          notifyRule: 'final',
          notifyModel: { route: modelRoute, label: 'Actions通知 · Anthropic' },
        },
      },
    });
    const out = await actionsTool(rt, { repo: 'octo/repo', run_id: 6201, triggered: true });
    assert.equal(out.reply.result.following, true);
    assert.equal(out.reply.result.follow_state, 'active');
    assert.equal(out.reply.result.settings.auto_notify, true);
    assert.equal(out.reply.result.settings.notify_rule, 'final');
    assert.equal(createdArgs.length, 2);
    assert.equal(createdArgs[0].modelGroup, 'actions-fast');
    assert.equal(createdArgs[1].modelGroup, undefined);
    assert.equal(createdArgs[1].modelAgentKind, 'claude-code');
    assert.equal(createdArgs[1].model, 'claude-sonnet-4-5');
    assert.equal(createdArgs[1].providerId, 'anthropic');
    assert.equal(createdArgs[1].effort, 'medium');
    // followRule=final skips intermediate job failure notices.
    assert.deepEqual(out.reply.result.pending_notices, []);
    assert.match(rt.lastCard(out.callId).html, /已开启通知/);
    assert.match(rt.lastCard(out.callId).html, /关闭通知/);
  }

  // 3) Per-repo autoNotify=false overrides global true on triggered=true, while explicit follow=true still works.
  {
    const f = actionsFixture();
    const rt = createPrRuntime({
      github: f.github,
      hostApi: f.hostApi,
      kv: { actionsCard: { autoNotify: true, repoOverrides: { 'octo/repo': { autoNotify: false } } } },
    });
    const triggeredOut = await actionsTool(rt, { repo: 'octo/repo', run_id: 6201, triggered: true });
    assert.equal(triggeredOut.reply.result.following, false);
    assert.equal(f.schedules.size, 0);
    const explicitOut = await actionsTool(rt, { card_id: triggeredOut.callId, follow: true });
    assert.equal(explicitOut.reply.result.following, true);
    assert.equal(f.schedules.size, 1);
  }
});

test('Actions partial multi-job workflow with one visible job (#513) stays compact without a 1x1 DAG or permanent approval notice', async () => {
  const f = actionsFixture({
    workflows: {
      'release.yml': [
        'jobs:',
        '  plan:',
        '    name: plan',
        '  build:',
        '    needs: plan',
        '    uses: org/other/.github/workflows/build.yml@main',
        '  deploy:',
        '    needs: build',
      ].join('\n'),
    },
  });
  Object.assign(f.run, { path: '.github/workflows/release.yml', event: 'workflow_dispatch', name: 'Release' });
  Object.assign(f.job, { name: 'plan', status: 'in_progress', conclusion: null, steps: [{ name: 'Resolve tag', status: 'in_progress' }] });
  const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
  const opened = await actionsTool(rt, { repo: 'octo/repo', run_id: 6201, follow: true });
  const id = opened.callId;
  const collapsedCard = rt.lastCard(id);
  assert.ok(collapsedCard.height <= 140, `expected compact height <= 140, got ${collapsedCard.height}`);
  assert.equal(collapsedCard.state, 'working');
  assert.match(collapsedCard.html, /已结束 0 \/ 1 个作业 · 运行中 1 · plan/);
  assert.doesNotMatch(collapsedCard.html, /<div style="--actions-graph:1;|data-ghost-action="actions:graph:/);
  assert.doesNotMatch(collapsedCard.html, /后台轮次可能需要在当前会话批准/);

  // Expanding details shows no 1x1 DAG canvas, no DAG view toggle, and no permanent approval boilerplate when no notices are pending.
  await rt.click(id, 'actions:more');
  const expandedHtml = rt.lastCard(id).html;
  assert.doesNotMatch(expandedHtml, /<div style="--actions-graph:1;|actions:view:dag|后台轮次可能需要在当前会话批准/);
  assert.match(expandedHtml, /plan.*运行中.*Resolve tag/);
});

test('Actions inline settings panel supports 2-scope overrides, model picker, live schedule sync, reset, and mutual exclusion with details', async () => {
  const pickedRoute = {
    agentKind: 'codex',
    providerId: 'openai',
    model: 'gpt-5.4-mini',
    effort: 'low',
    fastMode: true,
  };
  const f = actionsFixture();
  Object.assign(f.job, { status: 'in_progress', conclusion: null });
  const rt = createPrRuntime({
    github: f.github,
    hostApi: f.hostApi,
    agentModels: [{ id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini', providerId: 'openai', providerName: 'OpenAI' }],
    pickModel: async () => ({ ok: true, route: pickedRoute }),
  });
  const opened = await actionsTool(rt, { repo: 'octo/repo', run_id: 6201, follow: true });
  const id = opened.callId;

  // Open details, then open settings -> details closes automatically (mutually exclusive).
  await rt.click(id, 'actions:more');
  assert.match(rt.lastCard(id).html, /最后检查/);
  await rt.click(id, 'actions:settings');
  assert.match(rt.lastCard(id).html, /role="region" aria-label="Actions 设置"/);
  assert.doesNotMatch(rt.lastCard(id).html, /最后检查/);

  // Default scope is repo: toggle autoNotify and notifyRule -> writes repoOverrides['octo/repo'].
  await rt.click(id, 'actions:set:toggle:autoNotify');
  await rt.click(id, 'actions:set:rule:final');
  assert.equal(rt.kv.actionsCard.repoOverrides['octo/repo'].autoNotify, true);
  assert.equal(rt.kv.actionsCard.repoOverrides['octo/repo'].notifyRule, 'final');
  assert.match(rt.lastCard(id).html, /恢复继承 \(2\)/);

  // Pick notifyModel via host picker -> saves override and syncs the active Actions schedule.
  await rt.click(id, 'actions:set:modelPick');
  assert.equal(rt.kv.actionsCard.repoOverrides['octo/repo'].notifyModel.label, 'GPT-5.4 Mini · OpenAI');
  assert.equal(f.schedules.get('actions-sch-1').model, 'gpt-5.4-mini');

  // Switch to global scope, toggle global autoNotify, then back to repo and resetAll.
  await rt.click(id, 'actions:set:scope:global');
  await rt.click(id, 'actions:set:toggle:autoNotify');
  assert.equal(rt.kv.actionsCard.autoNotify, true);
  await rt.click(id, 'actions:set:scope:repo');
  await rt.click(id, 'actions:set:resetAll');
  assert.equal(rt.kv.actionsCard.repoOverrides, undefined);
  assert.equal(f.schedules.get('actions-sch-1').model, null);

  // Opening details closes settings.
  await rt.click(id, 'actions:more');
  assert.doesNotMatch(rt.lastCard(id).html, /role="region" aria-label="Actions 设置"/);
  assert.match(rt.lastCard(id).html, /最后检查/);
});

test('Settings page and BroadcastChannel manage Actions settings and serialize concurrent /kv writes with PR settings', async () => {
  const route = { agentKind: 'codex', providerId: 'openai', model: 'gpt-5.4-mini', effort: 'low', fastMode: false };
  let kv = {};
  let kvReadCount = 0;
  let releaseFirstPut;
  const firstPutStarted = new Promise((resolve) => {
    // Delay the first /kv PUT to verify enqueueKv prevents PR and Actions writes from clobbering each other.
    releaseFirstPut = resolve;
  });
  let gateResolve;
  const putGate = new Promise((resolve) => { gateResolve = resolve; });
  let channelInstance = null;
  class TrackingChannel {
    constructor(name) { assert.equal(name, 'cindy-github'); this.posted = []; channelInstance = this; }
    postMessage(msg) { this.posted.push(msg); }
  }
  const rt = createPrRuntime({
    BroadcastChannel: TrackingChannel,
    agentModels: [{ id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini', providerId: 'openai', providerName: 'OpenAI' }],
    pickModel: async () => ({ ok: true, route }),
    preferences: async (_url, init) => {
      if (init.method === 'PUT') {
        kvReadCount++;
        if (kvReadCount === 1) {
          releaseFirstPut();
          await putGate;
        }
        kv = JSON.parse(init.body);
        return { ok: true, status: 204 };
      }
      return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(kv)) };
    },
  });

  // Fire a PR settings write and an Actions settings write concurrently.
  channelInstance.onmessage({ data: { type: 'pr-settings-update', reqId: 'pr-1', op: 'set', scope: 'global', key: 'autoRename', value: true } });
  channelInstance.onmessage({ data: { type: 'actions-settings-update', reqId: 'act-1', op: 'set', scope: 'global', key: 'cardEnabled', value: false } });
  await firstPutStarted;
  gateResolve();
  await flushAsync();
  await flushAsync();
  const prReply = channelInstance.posted.find((m) => m.type === 'pr-settings-updated' && m.reqId === 'pr-1');
  const actReply = channelInstance.posted.find((m) => m.type === 'actions-settings-updated' && m.reqId === 'act-1');
  assert.equal(prReply?.ok, true);
  assert.equal(actReply?.ok, true);
  assert.equal(kv.prCard.autoRename, true, 'PR setting survived concurrent Actions KV write');
  assert.equal(kv.actionsCard.cardEnabled, false, 'Actions setting survived concurrent PR KV write');

  // BroadcastChannel actions-settings-pick-model resolves label and stores repo override.
  channelInstance.onmessage({ data: { type: 'actions-settings-pick-model', reqId: 'act-pick', scope: 'repo', repo: 'octo/repo' } });
  await flushAsync();
  await flushAsync();
  const pickReply = channelInstance.posted.find((m) => m.type === 'actions-settings-updated' && m.reqId === 'act-pick');
  assert.equal(pickReply?.ok, true);
  assert.equal(kv.actionsCard.repoOverrides['octo/repo'].notifyModel.label, 'GPT-5.4 Mini · OpenAI');

  // Settings page renders global Actions settings and per-repo overrides and dispatches updates.
  const posted = [];
  const listeners = new Set();
  const page = createSettings({
    kv,
    channel: class {
      postMessage(msg) {
        posted.push(msg);
        if (msg.type === 'pr-settings-ping') {
          for (const fn of [...listeners]) fn({ data: { type: 'pr-settings-ready', reqId: msg.reqId } });
        }
      }
      addEventListener(type, fn) { if (type === 'message') listeners.add(fn); }
      removeEventListener(type, fn) { listeners.delete(fn); }
    },
  });
  await flushAsync();
  await flushAsync();
  assert.equal(page.elements.get('global-actions-card-enabled').checked, false);
  assert.equal(page.elements.get('global-actions-auto-notify').checked, false);
  assert.equal(page.elements.get('actions-repo-overrides-count').hidden, false);
  assert.equal(page.elements.get('actions-repo-overrides-count').textContent, '1 个仓库');

  page.elements.get('global-actions-auto-notify').checked = true;
  page.elements.get('global-actions-auto-notify').listeners.change();
  await flushAsync();
  const updateMsg = posted.find((m) => m.type === 'actions-settings-update');
  assert.equal(updateMsg?.scope, 'global');
  assert.equal(updateMsg?.key, 'autoNotify');
  assert.equal(updateMsg?.value, true);
});

test('Actions P1 edge cases: mobile-safe summary outside buttons, unreadable settings copy, follow:false/follow_rule gating, paused-schedule model sync, and settings page PR controls re-enable', async () => {
  // 1) Progress summary sits outside <button data-ghost-action="actions:more"> so Mobile projection keeps it intact.
  {
    const f = actionsFixture();
    const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
    const out = await actionsTool(rt, { repo: 'octo/repo', run_id: 6201 });
    const html = rt.lastCard(out.callId).html;
    const moreMatch = html.match(/<button data-ghost-action="actions:more"[^>]*>.*?<\/button>/s);
    assert.ok(moreMatch, 'actions:more button rendered');
    assert.doesNotMatch(moreMatch[0], /Verify|Run tests|步骤/, 'summary must not be trapped inside actions:more button');
    assert.match(html, /<strong[^>]*>Verify<\/strong>/);
  }

  // 2) Unreadable Actions settings shows visible refresh button label and Actions-specific copy (no blank pill, no PR copy).
  {
    const f = actionsFixture();
    const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi, kvFails: true });
    const out = await actionsTool(rt, { repo: 'octo/repo', run_id: 6201 });
    await rt.click(out.callId, 'actions:settings');
    const html = rt.lastCard(out.callId).html;
    assert.match(html, /暂时无法读取 Actions 设置/);
    assert.match(html, /data-ghost-action="actions:set:refresh"[^>]*>刷新 Actions 设置<\/button>/);
    assert.doesNotMatch(html, /重推授权|刷新 PR 设置/);
  }

  // 3) Explicit follow:false overrides triggered:true even when autoNotify=true, and follow_rule on non-subscribed triggered call does not pollute card.followRule.
  {
    const f = actionsFixture();
    const rtAutoOn = createPrRuntime({ github: f.github, hostApi: f.hostApi, kv: { actionsCard: { autoNotify: true } } });
    const suppressed = await actionsTool(rtAutoOn, { repo: 'octo/repo', run_id: 6201, triggered: true, follow: false });
    assert.equal(suppressed.reply.result.following, false);
    assert.equal(f.schedules.size, 0);

    const f2 = actionsFixture();
    const rtAutoOff = createPrRuntime({ github: f2.github, hostApi: f2.hostApi, kv: { actionsCard: { autoNotify: false, notifyRule: 'exceptions' } } });
    const opened = await actionsTool(rtAutoOff, { repo: 'octo/repo', run_id: 6201, triggered: true, follow_rule: 'final' });
    assert.equal(opened.reply.result.following, false);
    await rtAutoOff.click(opened.callId, 'actions:follow');
    const saved = JSON.parse(rtAutoOff.files.get('actions-cards/' + opened.callId + '.json'));
    assert.equal(saved.followRule, 'exceptions', 'manual click must use user notifyRule instead of unused triggered follow_rule');
  }

  // 4) Settings page notifyModel update syncs active and paused schedules, and resuming a paused schedule applies updated notifyModel.
  {
    const modelA = { agentKind: 'codex', providerId: 'openai', model: 'gpt-5.4-mini', effort: 'low', fastMode: false };
    const modelB = { agentKind: 'cc', providerId: 'anthropic', model: 'claude-sonnet-4-5', effort: 'medium', fastMode: false };
    const f = actionsFixture();
    Object.assign(f.job, { status: 'in_progress', conclusion: null });
    let ch = null;
    class CaptureChannel {
      constructor() { this.posted = []; ch = this; }
      postMessage(m) { this.posted.push(m); }
    }
    const rt = createPrRuntime({
      github: f.github,
      hostApi: f.hostApi,
      BroadcastChannel: CaptureChannel,
      agentModels: [
        { id: 'gpt-5.4-mini', name: 'GPT-5.4 Mini', providerId: 'openai', providerName: 'OpenAI' },
        { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', providerId: 'anthropic', providerName: 'Anthropic' },
      ],
    });
    const started = await actionsTool(rt, { repo: 'octo/repo', run_id: 6201, follow: true });
    // Settings page BroadcastChannel update syncs active schedule model.
    ch.onmessage({ data: { type: 'actions-settings-update', reqId: 'sync-1', op: 'set', scope: 'global', key: 'notifyModel', value: modelA } });
    await flushAsync();
    await flushAsync();
    assert.equal(f.schedules.get('actions-sch-1').model, 'gpt-5.4-mini');

    // Pause notification, change KV notifyModel directly (simulating offline/other update), then re-enable -> resume syncs to modelB.
    await rt.click(started.callId, 'actions:stop');
    assert.equal(f.schedules.get('actions-sch-1').status, 'paused');
    rt.kv.actionsCard.notifyModel = { route: modelB, label: 'Claude Sonnet 4.5 · Anthropic' };
    await rt.click(started.callId, 'actions:follow');
    assert.equal(f.schedules.get('actions-sch-1').status, 'active');
    assert.equal(f.schedules.get('actions-sch-1').model, 'claude-sonnet-4-5');
  }

  // 5) cardEnabled=false never suppresses an existing owned schedule (even when followUnknown=true).
  {
    const f = actionsFixture();
    const rt = createPrRuntime({ github: f.github, hostApi: f.hostApi });
    const started = await actionsTool(rt, { repo: 'octo/repo', run_id: 6201, follow: true });
    const filePath = 'actions-cards/' + started.callId + '.json';
    const rec = JSON.parse(rt.files.get(filePath));
    rec.following = false;
    rec.followUnknown = true;
    rt.files.set(filePath, JSON.stringify(rec));
    rt.kv.actionsCard = { cardEnabled: false };
    const refreshed = (await actionsTool(rt, { repo: 'octo/repo', run_id: 6201 })).reply.result;
    assert.equal(refreshed.card_disabled, undefined);
    assert.equal(refreshed.following, true);
    assert.equal(refreshed.follow_state, 'active');
  }

  // 6) settings.js pickActionsNotifyModel BroadcastChannel fallback re-enables PR repo override controls on cancel and update.
  {
    const findAll = (root, pred, out = []) => {
      if (!root || typeof root !== 'object') return out;
      if (pred(root)) out.push(root);
      for (const child of root.children ?? []) findAll(child, pred, out);
      return out;
    };
    const posted = [];
    const listeners = new Set();
    const page = createSettings({
      kv: { prCard: { autoFollow: true, repoOverrides: { 'octo/repo': { autoRename: true } } }, actionsCard: { cardEnabled: true } },
      channel: class {
        postMessage(msg) {
          posted.push(msg);
          if (msg.type === 'pr-settings-ping') {
            for (const fn of [...listeners]) fn({ data: { type: 'pr-settings-ready', reqId: msg.reqId } });
          }
        }
        addEventListener(type, fn) { if (type === 'message') listeners.add(fn); }
        removeEventListener(type, fn) { listeners.delete(fn); }
      },
    });
    await flushAsync();
    await flushAsync();
    await page.elements.get('global-actions-notify-model').listeners.click();
    await flushAsync();
    const pickMsg = posted.find((m) => m.type === 'actions-settings-pick-model');
    assert.ok(pickMsg);
    for (const fn of [...listeners]) fn({ data: { type: 'actions-settings-updated', reqId: pickMsg.reqId, ok: true, cancelled: true } });
    await flushAsync();
    const prInputs = findAll(page.elements.get('repo-overrides-list'), (el) => el.tagName === 'INPUT');
    assert.ok(prInputs.length > 0 && prInputs.every((i) => i.disabled === false), 'PR repo inputs must be re-enabled after Actions model picker cancel');
  }
});

test('call_tool truncates oversized responses without writing to workdir unless out_file is explicit', async () => {
  const bigBody = 'x'.repeat(60000);
  const workdirWrites = [];
  let writeOk = true;
  const runtime = createRuntime({
    locale: 'en',
    github: async (request) => {
      if (request.url.endsWith('/issues/1')) return jsonResponse({ number: 1, body: bigBody });
      if (request.url.endsWith('/issues/2')) return jsonResponse({ number: 2, body: 'small' });
      throw new Error(`unexpected fetch: ${request.url}`);
    },
    send: (message) => {
      if (message.type === 'fs-request' && message.root === 'workdir' && message.op === 'write') {
        workdirWrites.push(message);
        return writeOk
          ? { ok: true, path: message.path, bytes: Buffer.byteLength(message.content) }
          : { ok: false, message: 'denied' };
      }
      return { ok: true };
    },
  });

  // 1) Oversized response without out_file must never touch workdir.
  const r1 = await runtime.tool('call_tool', { name: 'get_issue', args: { owner: 'o', repo: 'r', issue_number: 1 } });
  assert.equal(r1.ok, true);
  assert.equal(r1.result.truncated, true);
  assert.ok(r1.result.total_chars > 50000);
  assert.equal(r1.result.preview.length, 50000);
  assert.match(r1.result.hint, /out_file/);
  assert.equal(workdirWrites.length, 0);

  // 2) Whitespace-only out_file is treated as omitted and never writes to workdir.
  const r2 = await runtime.tool('call_tool', { name: 'get_issue', args: { owner: 'o', repo: 'r', issue_number: 1 }, out_file: '   ' });
  assert.equal(r2.ok, true);
  assert.equal(r2.result.truncated, true);
  assert.equal(workdirWrites.length, 0);

  // 3) Explicit out_file writes full JSON to workdir.
  const r3 = await runtime.tool('call_tool', { name: 'get_issue', args: { owner: 'o', repo: 'r', issue_number: 1 }, out_file: 'tmp/gh-issue.json' });
  assert.equal(r3.ok, true);
  assert.equal(r3.result.saved_to, 'tmp/gh-issue.json');
  assert.equal(workdirWrites.length, 1);
  assert.equal(workdirWrites[0].path, 'tmp/gh-issue.json');

  // 4) Small response with explicit out_file falls back inline with note when write fails.
  writeOk = false;
  const r4 = await runtime.tool('call_tool', { name: 'get_issue', args: { owner: 'o', repo: 'r', issue_number: 2 }, out_file: 'tmp/small.json' });
  assert.equal(r4.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(r4.result.data)), { number: 2, body: 'small' });
  assert.match(r4.result.note, /denied/);
});

test('autoRename skips rename todo when session_context.has_tags is true and falls back to tag guard when omitted', async () => {
  // 1) Host reports has_tags: true -> suppress auto-rename todo completely.
  {
    const rt = createPrRuntime({ github: prGraphql(), kv: { prCard: { autoRename: true, autoFollow: false } } });
    const res = await rt.tool({
      repo: 'octo/repo',
      pr: 42,
      published: true,
      session_context: { session_id: 's1', has_tags: true },
    });
    assert.equal(res.reply.ok, true);
    assert.equal(res.reply.result.todo, undefined);
  }
  // 2) Host reports has_tags: false -> emit normal prTodoRename without redundant tag-check guard.
  {
    const rt = createPrRuntime({ github: prGraphql(), kv: { prCard: { autoRename: true, autoFollow: false } } });
    const res = await rt.tool({
      repo: 'octo/repo',
      pr: 42,
      published: true,
      session_context: { session_id: 's1', has_tags: false },
    });
    assert.equal(res.reply.ok, true);
    assert.deepEqual(res.reply.result.todo, [fill(zhCopy.prTodoRename, { title: '#42 Built-in PR skill' })]);
  }
  // 3) Older host omits has_tags -> append tag-check guard so the agent checks get_task_tags before renaming.
  {
    const rt = createPrRuntime({ github: prGraphql(), kv: { prCard: { autoRename: true, autoFollow: false } } });
    const res = await rt.tool({
      repo: 'octo/repo',
      pr: 42,
      published: true,
      session_context: { session_id: 's1' },
    });
    assert.equal(res.reply.ok, true);
    assert.deepEqual(res.reply.result.todo, [
      fill(zhCopy.prTodoRename, { title: '#42 Built-in PR skill' }) + zhCopy.prTodoRenameTagGuard,
    ]);
  }
});

test('3-way readyAction (merge / notify / silent) works across PR card scopes, ask-stage pre-publish sync, silent card notices, agent settings, and KV rollback', async () => {
  const syncCalls = [];
  let failKvWrite = false;
  const { hostApi } = followScheduler();
  const baseNodeRequest = hostApi.node.request;
  hostApi.node.request = async (req) => {
    if (req.method === 'syncAutoMergePolicy') {
      syncCalls.push(req.params);
      return { ok: true, result: { ok: true } };
    }
    return baseNodeRequest(req);
  };

  // 1) Open following PR: cycle global -> repo -> pr silent, check card notices, reset placement, and pr_card settings.ready_action.
  {
    const kv = { prCard: { autoFollow: true } };
    const rt = mergeablePrRuntime({
      hostApi,
      kv,
      preferences: async (url, init) => {
        if (init?.method === 'PUT') {
          if (failKvWrite) return { ok: false, status: 500, json: async () => ({}) };
          Object.assign(kv, JSON.parse(init.body));
          return { ok: true, status: 204 };
        }
        return { ok: true, status: 200, json: async () => structuredClone(kv) };
      },
    });
    rt.viewer.login = 'octocat';
    const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
    const cardId = opened.callId;
    assert.equal(opened.reply.result.settings.ready_action, undefined, 'default notify omits ready_action');

    // Global -> silent
    await rt.click(cardId, 'prui:settings');
    await rt.click(cardId, 'prset:scope:global');
    await rt.click(cardId, 'prset:readyAction:silent');
    assert.equal(syncCalls.at(-1).op, 'silent-global');
    assert.equal(kv.prCard.readyAction, 'silent');
    assert.equal(kv.prCard.autoMergeGlobal, undefined);
    assert.ok(visibleText(rt.lastCard(cardId).html).some((l) => l.includes(zhCopy.prReadySilentGlobalActive)));
    const refreshGlobalSilent = await rt.tool({ card_id: cardId });
    assert.equal(refreshGlobalSilent.reply.result.settings.ready_action, 'silent');

    // KV write failure when clearing global silent -> rolls back to silent-global!
    failKvWrite = true;
    await rt.click(cardId, 'prset:readyAction:notify');
    assert.equal(syncCalls.at(-2).op, 'clear-global');
    assert.equal(syncCalls.at(-1).op, 'silent-global');
    assert.equal(kv.prCard.readyAction, 'silent');
    failKvWrite = false;

    // Reset global back to notify, then set repo silent -> shows prReadySilentRepoActive and reset button before control.
    await rt.click(cardId, 'prset:readyAction:notify');
    assert.equal(syncCalls.at(-1).op, 'clear-global');
    assert.equal(kv.prCard.readyAction, undefined);

    await rt.click(cardId, 'prset:scope:repo');
    await rt.click(cardId, 'prset:readyAction:silent');
    assert.equal(syncCalls.at(-1).op, 'silent-repo');
    assert.equal(kv.prCard.repoOverrides['octo/repo'].autoMerge.enabled, false);
    assert.equal(kv.prCard.repoOverrides['octo/repo'].autoMerge.readyAction, 'silent');
    const repoSilentHtml = rt.lastCard(cardId).html;
    assert.ok(visibleText(repoSilentHtml).some((l) => l.includes(zhCopy.prReadySilentRepoActive)));
    assert.ok(
      repoSilentHtml.indexOf('data-ghost-action="prset:reset:readyAction"') <
      repoSilentHtml.indexOf('data-ghost-action="prset:readyAction:merge"'),
      'reset button precedes readyAction segmented control',
    );
    assert.doesNotMatch(repoSilentHtml, /<button\b[^>]*>(?:(?!<\/button>).)*<button\b/s);

    // KV write failure when clearing repo silent -> rolls back to silent-repo!
    failKvWrite = true;
    await rt.click(cardId, 'prset:reset:readyAction');
    assert.equal(syncCalls.at(-2).op, 'clear-repo');
    assert.equal(syncCalls.at(-1).op, 'silent-repo');
    failKvWrite = false;

    // Clear repo silent, set per-PR silent -> shows prReadySilentActive and omits autoMerge=true.
    await rt.click(cardId, 'prset:reset:readyAction');
    assert.equal(syncCalls.at(-1).op, 'clear-repo');
    await rt.click(cardId, 'prset:scope:pr');
    await rt.click(cardId, 'prset:readyAction:silent');
    assert.equal(syncCalls.at(-1).op, 'silent-pr');
    assert.equal(savedCard(rt, cardId).overrides.autoMerge.enabled, false);
    assert.equal(savedCard(rt, cardId).overrides.autoMerge.readyAction, 'silent');
    assert.ok(visibleText(rt.lastCard(cardId).html).some((l) => l.includes(zhCopy.prReadySilentActive)));
    const refreshPrSilent = await rt.tool({ card_id: cardId });
    assert.equal(refreshPrSilent.reply.result.settings.ready_action, 'silent');

    // Unreadable /kv during a readyAction click fails closed with zero policy writes.
    const countBeforeUnreadable = syncCalls.length;
    const unreadableRt = mergeablePrRuntime({
      hostApi,
      kv: { prCard: { autoFollow: true, autoMergeGlobal: { enabled: true, actor: 'octocat', authorizedAt: 1 } } },
      kvFails: true,
    });
    const unreadableOpened = await unreadableRt.tool({ repo: 'octo/repo', pr: 42, published: true });
    await unreadableRt.click(unreadableOpened.callId, 'prset:readyAction:notify');
    assert.equal(syncCalls.length, countBeforeUnreadable, 'unreadable settings must not emit policy writes');
    assert.ok(visibleText(unreadableRt.lastCard(unreadableOpened.callId).html).some((l) => l.includes(zhCopy.prSettingsReadFailed)));
  }

  // 1b) handOffPr forwards effective repo/PR ready_action='silent' on published PR follow handoffs.
  {
    const rt = createPrRuntime({
      github: prGraphql({ owner: 'octo', repo: 'repo', number: 110, title: 'feat: handoff silent', ci: 'SUCCESS' }),
      kv: {
        prCard: {
          autoFollow: false,
          repoOverrides: {
            'octo/repo': { autoMerge: { enabled: false, readyAction: 'silent', updatedAt: 100 } },
          },
        },
      },
    });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 110, published: true });
    await rt.click(opened.callId, 'pr:follow');
    assert.equal(rt.agentRuns.at(-1)?.event?.settings?.ready_action, 'silent');
  }

  // 2) Pre-publish (ask stage) per-PR silent sets pendingSync and dispatches silent-pr on publish before follow-up.
  {
    const { hostApi: askHostApi, calls } = followScheduler();
    const origNode = askHostApi.node.request;
    askHostApi.node.request = async (req) => {
      if (req.method === 'syncAutoMergePolicy') {
        calls.push(req.params.op);
        return { ok: true, result: { ok: true } };
      }
      return origNode(req);
    };
    const rt = createPrRuntime({
      hostApi: askHostApi,
      kv: { prCard: { autoFollow: true } },
      github: prGraphql({ owner: 'octo', repo: 'repo', number: 109, title: 'feat: silent on publish', ci: 'SUCCESS' }),
    });
    const { callId: cardId } = await rt.tool({ repo: 'octo/repo', head: 'feat/silent-ask', base: 'main' });
    await rt.click(cardId, 'prui:settings');
    await rt.click(cardId, 'prset:readyAction:silent');
    assert.equal(savedCard(rt, cardId).overrides.autoMerge.readyAction, 'silent');
    assert.equal(savedCard(rt, cardId).overrides.autoMerge.pendingSync, true);

    const published = await rt.tool({ card_id: cardId, repo: 'octo/repo', pr: '109', published: true });
    assert.equal(published.reply.ok, true);
    assert.equal(published.reply.result.settings.ready_action, 'silent');
    assert.equal(savedCard(rt, cardId).overrides.autoMerge.pendingSync, undefined);
    assert.ok(calls.indexOf('silent-pr') >= 0 && calls.indexOf('silent-pr') < calls.indexOf('schedule_create'));
  }
});

test('settings page and BroadcastChannel manage 3-way readyAction (merge / notify / silent) across global and repo overrides', async () => {
  const findAll = (root, pred, out = []) => {
    if (!root || typeof root !== 'object') return out;
    if (pred(root)) out.push(root);
    for (const child of root.children ?? []) findAll(child, pred, out);
    return out;
  };
  const makeChannelClass = (posted, listeners) => class {
    constructor() { this.onmessage = null; }
    postMessage(msg) {
      posted.push(msg);
      if (msg?.type === 'pr-settings-ping') {
        queueMicrotask(() => {
          for (const fn of [...listeners]) fn({ data: { type: 'pr-settings-ready', reqId: msg.reqId } });
        });
      }
    }
    addEventListener(type, fn) { if (type === 'message') listeners.add(fn); }
    removeEventListener(type, fn) { if (type === 'message') listeners.delete(fn); }
  };

  // 1) Settings page DOM interactions for global & per-repo 3-way readyAction.
  {
    const posted = [];
    const listeners = new Set();
    const replyUpdated = (reqId, settings) => {
      for (const fn of [...listeners]) fn({ data: { type: 'pr-settings-updated', reqId, ok: true, settings } });
    };
    const { elements } = createSettings({
      channel: makeChannelClass(posted, listeners),
      kv: {
        prCard: {
          autoFollow: true,
          repoOverrides: {
            'octo/repo': { autoMerge: { enabled: false, readyAction: 'silent', updatedAt: 100 } },
          },
        },
      },
    });
    await flushAsync();
    await flushAsync();

    // Global starts on notify; clicking Silent sends readyAction='silent' immediately; clicking Merge shows inline confirm banner.
    assert.equal(elements.get('global-ready-notify').getAttribute('aria-pressed'), 'true');
    assert.equal(elements.get('global-ready-action-hint').textContent, 'CI、评审与分支规则全部通过后发通知提醒合并');

    elements.get('global-ready-silent').listeners.click();
    await flushAsync();
    await flushAsync();
    const silentMsg = posted.find((m) => m.type === 'pr-settings-update' && m.key === 'readyAction');
    assert.equal(silentMsg.scope, 'global');
    assert.equal(silentMsg.value, 'silent');
    replyUpdated(silentMsg.reqId, {
      autoFollow: true,
      readyAction: 'silent',
      repoOverrides: { 'octo/repo': { autoMerge: { enabled: false, readyAction: 'silent', updatedAt: 100 } } },
    });
    await flushAsync();
    assert.equal(elements.get('global-ready-silent').getAttribute('aria-pressed'), 'true');
    assert.equal(elements.get('global-ready-action-hint').textContent, 'CI、评审与分支规则全部通过后静默等待，不发合并提醒');

    posted.length = 0;
    elements.get('global-ready-merge').listeners.click();
    await flushAsync();
    assert.equal(posted.length, 0, 'global merge waits for confirmation banner');
    assert.equal(elements.get('global-auto-merge-confirm').hidden, false);
    elements.get('global-auto-merge-confirm-btn').listeners.click();
    await flushAsync();
    await flushAsync();
    const mergeMsg = posted.find((m) => m.type === 'pr-settings-update' && m.key === 'readyAction');
    assert.equal(mergeMsg.scope, 'global');
    assert.equal(mergeMsg.value, 'merge');
    replyUpdated(mergeMsg.reqId, {
      autoFollow: true,
      readyAction: 'merge',
      autoMergeGlobal: { enabled: true, readyAction: 'merge', actor: 'octocat', authorizedAt: 1 },
      repoOverrides: { 'octo/repo': { autoMerge: { enabled: false, readyAction: 'silent', updatedAt: 100 } } },
    });
    await flushAsync();
    assert.equal(elements.get('global-ready-merge').getAttribute('aria-pressed'), 'true');

    // Repo card summary displays "可合并时: 静默" and clicking repo Merge sends scope='repo', key='readyAction', value='merge'.
    const list = elements.get('repo-overrides-list');
    const summaryTags = findAll(list, (n) => n.className === 'repo-tag').map((n) => n.textContent);
    assert.ok(summaryTags.includes('可合并时: 静默'), `expected silent summary tag, got ${JSON.stringify(summaryTags)}`);
    const segButtons = findAll(list, (n) => n.tagName === 'BUTTON' && n.textContent === '合并');
    assert.ok(segButtons.length >= 1);
    posted.length = 0;
    segButtons[0].listeners.click();
    await flushAsync();
    await flushAsync();
    const repoMergeMsg = posted.find((m) => m.type === 'pr-settings-update' && m.scope === 'repo' && m.key === 'readyAction');
    assert.equal(repoMergeMsg.repo, 'octo/repo');
    assert.equal(repoMergeMsg.value, 'merge');
  }

  // 2) BroadcastChannel applySettingsPageUpdate handles readyAction silent/merge/notify, reset-repo-key, and KV rollback.
  {
    const syncCalls = [];
    let failKvPut = false;
    const kv = { prCard: { autoFollow: false } };
    const rt = createRuntime({
      localFetch: async (url, init) => {
        if (url === '/kv') {
          if (init?.method === 'PUT') {
            if (failKvPut) return { ok: false, status: 500, json: async () => ({}) };
            Object.assign(kv, JSON.parse(init.body));
          }
          return { ok: true, json: async () => structuredClone(kv) };
        }
        return { ok: true, json: async () => ({}) };
      },
      github: async () => ({ ok: true, status: 200, body: JSON.stringify({ data: { viewer: { login: 'octocat' } } }), headers: {} }),
    });
    rt.context.cindy.host = { call: async () => ({ content: [{ type: 'text', text: '{"ok":true,"data":[]}' }] }) };
    rt.context.cindy.node = {
      request: async (req) => {
        if (req.method === 'syncAutoMergePolicy') {
          syncCalls.push(req.params);
          return { ok: true, result: { ok: true } };
        }
        return { ok: false };
      },
    };
    const sendUpdate = async (payload) => {
      const reqId = `req-${Math.random()}`;
      rt.channel.onmessage({ data: { type: 'pr-settings-update', reqId, ...payload } });
      await flushAsync();
      await flushAsync();
      return rt.channel.posted.find((m) => m.type === 'pr-settings-updated' && m.reqId === reqId);
    };

    const g1 = await sendUpdate({ op: 'set', scope: 'global', key: 'readyAction', value: 'silent' });
    assert.equal(g1.ok, true);
    assert.equal(syncCalls.at(-1).op, 'silent-global');
    assert.equal(kv.prCard.readyAction, 'silent');

    const r1 = await sendUpdate({ op: 'set', scope: 'repo', repo: 'octo/repo', key: 'readyAction', value: 'notify' });
    assert.equal(r1.ok, true);
    assert.equal(syncCalls.at(-1).op, 'deny-repo');
    assert.equal(kv.prCard.repoOverrides['octo/repo'].autoMerge.readyAction, 'notify');

    const r2 = await sendUpdate({ op: 'set', scope: 'repo', repo: 'octo/repo', key: 'readyAction', value: 'silent' });
    assert.equal(r2.ok, true);
    assert.equal(syncCalls.at(-1).op, 'clear-repo', 'matching global silent clears redundant repo override');
    assert.equal(kv.prCard.repoOverrides, undefined);

    const g2 = await sendUpdate({ op: 'set', scope: 'global', key: 'readyAction', value: 'notify' });
    assert.equal(g2.ok, true);
    assert.equal(syncCalls.at(-1).op, 'clear-global');

    const r3 = await sendUpdate({ op: 'set', scope: 'repo', repo: 'octo/repo', key: 'readyAction', value: 'silent' });
    assert.equal(r3.ok, true);
    assert.equal(syncCalls.at(-1).op, 'silent-repo');

    // KV failure during reset-repo-key rolls back to silent-repo!
    failKvPut = true;
    const rFail = await sendUpdate({ op: 'reset-repo-key', repo: 'octo/repo', key: 'readyAction' });
    assert.equal(rFail.ok, false);
    assert.equal(syncCalls.at(-2).op, 'clear-repo');
    assert.equal(syncCalls.at(-1).op, 'silent-repo');
    failKvPut = false;

    const rReset = await sendUpdate({ op: 'reset-repo-key', repo: 'octo/repo', key: 'readyAction' });
    assert.equal(rReset.ok, true);
    assert.equal(syncCalls.at(-1).op, 'clear-repo');
    assert.equal(kv.prCard.repoOverrides, undefined);
  }
});

test('call_tool surfaces untruncated SAML SSO 403 guidance, partial-results notices, and GraphQL SAML errors', async () => {
  const longRequest = 'A'.repeat(150);
  const fullSsoUrl = `https://github.com/orgs/acme-corp/sso?authorization_request=${longRequest}`;
  const samlBody = JSON.stringify({
    message:
      "Resource protected by organization SAML enforcement. You must grant your OAuth token access to this organization. The 'acme-corp' organization has enabled or enforced SAML SSO.\n" +
      `To access this repository, visit ${fullSsoUrl} and try your request again.\n`,
    documentation_url: 'https://docs.github.com/rest/repos/repos#get-a-repository',
    status: '403',
  });
  assert.ok(samlBody.length > 350, 'fixture body must exceed the 300-char generic error snippet cap');

  // 1) Older host without x-github-sso header still parses the full untruncated URL from the raw body.
  for (const locale of ['zh-CN', 'en', 'ja', 'ko']) {
    const rt = createRuntime({
      locale,
      github: async () => ({ ok: true, status: 403, headers: {}, body: samlBody }),
    });
    const res = await rt.tool('call_tool', { name: 'get_repo', args: { owner: 'acme-corp', repo: 'ios' } });
    assert.equal(res.ok, false);
    assert.ok(res.message.includes('SAML_SSO_REQUIRED'), `expected SAML_SSO_REQUIRED for ${locale}`);
    assert.ok(res.message.includes(fullSsoUrl), `expected full untruncated SSO URL for ${locale}`);
    assert.ok(res.message.includes('reauthorize:true'), `expected reauthorize guidance for ${locale}`);
    assert.ok(res.message.includes('acme-corp'), `expected org name for ${locale}`);
  }

  // 2) Host forwarding x-github-sso header extracts org and full URL even if body is minimal.
  {
    const rt = createRuntime({
      locale: 'en',
      github: async () => ({
        ok: true,
        status: 403,
        headers: { 'x-github-sso': `required; url=${fullSsoUrl}` },
        body: '{"message":"Forbidden"}',
      }),
    });
    const res = await rt.tool('call_tool', { name: 'get_repo', args: { owner: 'acme-corp', repo: 'ios' } });
    assert.equal(res.ok, false);
    assert.ok(res.message.includes('SAML_SSO_REQUIRED'));
    assert.ok(res.message.includes(fullSsoUrl));
  }

  // 3) 200 OK with x-github-sso: partial-results attaches a non-breaking partial notice alongside data.
  {
    const rt = createRuntime({
      locale: 'zh-CN',
      github: async () => ({
        ok: true,
        status: 200,
        headers: { 'x-github-sso': 'partial-results; organizations=11111,22222' },
        body: JSON.stringify([{ full_name: 'acme-corp/web', private: true }]),
      }),
    });
    const res = await rt.tool('call_tool', { name: 'list_org_repos', args: { org: 'acme-corp' } });
    assert.equal(res.ok, true);
    assert.deepEqual(JSON.parse(JSON.stringify(res.result.data)), [{ full_name: 'acme-corp/web', private: true }]);
    assert.deepEqual(JSON.parse(JSON.stringify(res.result.saml_sso_partial_organizations)), ['11111', '22222']);
    assert.match(res.result.saml_sso_partial_notice, /11111, 22222/);
    assert.match(res.result.saml_sso_partial_notice, /reauthorize:true/);
  }

  // 4) GraphQL HTTP 200 SAML enforcement returns structured SAML guidance instead of truncated JSON.
  {
    const rt = createRuntime({
      locale: 'en',
      github: async () => ({
        ok: true,
        status: 200,
        headers: {},
        body: JSON.stringify({
          data: { repository: null },
          errors: [{
            type: 'FORBIDDEN',
            message: "Resource protected by organization SAML enforcement. You must grant your OAuth token access to this organization. The 'acme-corp' organization has enabled or enforced SAML SSO.",
          }],
        }),
      }),
    });
    const res = await rt.tool('call_tool', { name: 'graphql', args: { query: 'query { viewer { login } }' } });
    assert.equal(res.ok, false);
    assert.ok(res.message.includes('SAML_SSO_REQUIRED'));
    assert.ok(res.message.includes('acme-corp'));
  }

  // 5) Ordinary non-SAML 403 keeps generic status403 behavior.
  {
    const rt = createRuntime({
      locale: 'en',
      github: async () => ({
        ok: true,
        status: 403,
        headers: {},
        body: JSON.stringify({ message: 'Must have push access to repository' }),
      }),
    });
    const res = await rt.tool('call_tool', { name: 'get_repo', args: { owner: 'o', repo: 'r' } });
    assert.equal(res.ok, false);
    assert.ok(!res.message.includes('SAML_SSO_REQUIRED'));
    assert.match(res.message, /No permission for this operation \(HTTP 403\)/);
  }
});

test('GraphQL partial data retains SAML SSO guidance without treating the operation as rejected', async () => {
  const query = 'query { viewer { login } repository(owner: "acme-corp", name: "ios") { id } }';
  const data = { viewer: { login: 'octocat' }, repository: null };
  const rt = createRuntime({
    locale: 'en',
    github: async () => jsonResponse({
      data,
      errors: [{
        type: 'FORBIDDEN',
        message: "Resource protected by organization SAML enforcement. The 'acme-corp' organization has enabled or enforced SAML SSO.",
      }],
    }),
  });

  const response = await rt.tool('call_tool', { name: 'graphql', args: { query } });
  assert.equal(response.ok, false);
  assert.match(response.message, /SAML_SSO_REQUIRED/);
  assert.match(response.message, /organization:"acme-corp"/);

  const result = await rt.context.gql(query, {});
  assert.equal(result.rejected, false);
  assert.deepEqual(JSON.parse(JSON.stringify(result.data)), data);
});

/* ── PR merge-policy & ruleset TTL cache / single-flight / fail-closed bypass ── */

test('pr_card caches slow-changing merge policy and ruleset bypass across PRs and revalidates via ETag 304 after TTL', async () => {
  let now = 1_760_000_000_000;
  let statusQueries = 0;
  let mergeQueries = 0;
  const rulesetRequests = [];

  const prs = new Map([
    [42, {
      id: 'PR_42', number: 42, title: 'Clean PR #42', url: 'https://github.com/octo/repo/pull/42',
      state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: 'feat/42',
      mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    }],
    [43, {
      id: 'PR_43', number: 43, title: 'Blocked PR #43', url: 'https://github.com/octo/repo/pull/43',
      state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED',
      headRefOid: 'b'.repeat(40), baseRefName: 'main', headRefName: 'feat/43',
      mergeQueue: null, mergeQueueEntry: null, reviewDecision: null,
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'PENDING' } } }] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    }],
    [44, {
      id: 'PR_44', number: 44, title: 'Clean PR #44', url: 'https://github.com/octo/repo/pull/44',
      state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      headRefOid: 'c'.repeat(40), baseRefName: 'main', headRefName: 'feat/44',
      mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    }],
    [45, {
      id: 'PR_45', number: 45, title: 'Release PR #45', url: 'https://github.com/octo/repo/pull/45',
      state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      headRefOid: 'd'.repeat(40), baseRefName: 'release', headRefName: 'feat/45',
      mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    }],
  ]);

  const rt = createPrRuntime({
    now: () => now,
    github(request) {
      if (request.url === 'https://api.github.com/repos/octo/repo/rulesets/26112310') {
        rulesetRequests.push(request);
        if (request.headers['If-None-Match'] === '"rs-26112310"') {
          return { ok: true, status: 304, headers: { etag: '"rs-26112310"' }, body: '' };
        }
        return {
          ok: true,
          status: 200,
          headers: { etag: '"rs-26112310"' },
          body: JSON.stringify({ id: 26112310, current_user_can_bypass: 'always' }),
        };
      }
      assert.equal(request.url, 'https://api.github.com/graphql');
      const { query, variables } = JSON.parse(request.body);
      const pr = prs.get(variables.number);
      assert.ok(pr, `unexpected PR #${variables.number}`);
      if (query.includes('viewerDefaultMergeMethod')) {
        mergeQueries += 1;
        return jsonResponse({
          data: {
            viewer: { id: 'VIEWER_dash', login: 'dash' },
            repository: {
              id: 'REPO_octo',
              viewerPermission: 'ADMIN',
              viewerDefaultMergeMethod: 'SQUASH',
              mergeCommitAllowed: true,
              squashMergeAllowed: true,
              rebaseMergeAllowed: false,
              pullRequest: {
                ...pr,
                baseRef: {
                  name: pr.baseRefName,
                  branchProtectionRule: null,
                  rules: {
                    pageInfo: { hasNextPage: false },
                    nodes: [{ type: 'UPDATE', repositoryRuleset: { databaseId: 26112310 } }],
                  },
                },
              },
            },
          },
        });
      }
      statusQueries += 1;
      return jsonResponse({ data: { repository: { pullRequest: pr } } });
    },
  });

  // 6 pr_card calls across 3 PRs targeting octo/repo:main within TTL (5 min):
  // Baseline sent 6*3 = 18 requests (6 status + 6 merge + 6 ruleset/304).
  // With TTL caching: 6 status + 1 merge + 1 ruleset = 8 requests (0 redundant 304s).
  const c42 = (await rt.tool({ repo: 'octo/repo', pr: 42 })).reply.result.card_id;
  await rt.tool({ card_id: c42 });
  const c43 = (await rt.tool({ repo: 'octo/repo', pr: 43, session_context: { session_id: 's43' } })).reply.result.card_id;
  const c44 = (await rt.tool({ repo: 'octo/repo', pr: 44, session_context: { session_id: 's44' } })).reply.result.card_id;
  await rt.tool({ card_id: c42 });
  await rt.tool({ card_id: c44, session_context: { session_id: 's44' } });

  assert.equal(statusQueries, 6);
  assert.equal(mergeQueries, 1, 'same repo+baseRef within TTL must reuse cached merge policy');
  assert.equal(rulesetRequests.length, 1, 'same ruleset within TTL must not send 304 revalidation');
  assert.equal(rulesetRequests[0].headers['If-None-Match'], undefined);

  // Each PR retains its own live merge state, PR node ID, head SHA, and actor login.
  assert.match(rt.lastCard(c42).html, /data-ghost-action="pr:merge"/);
  assert.doesNotMatch(rt.lastCard(c43).html, /data-ghost-action="pr:merge"/);
  assert.match(rt.lastCard(c43).html, /data-ghost-pr-merge-ready="octo\/repo#43"[^>]*style="display:none;/);
  assert.match(rt.lastCard(c44).html, /data-ghost-action="pr:merge"/);

  const saved42 = JSON.parse(rt.files.get(`pr-cards/${c42}.json`));
  const saved44 = JSON.parse(rt.files.get(`pr-cards/${c44}.json`));
  assert.equal(saved42.pr.merge.id, 'REPO_octo:PR_42');
  assert.equal(saved42.pr.merge.sha, 'a'.repeat(40));
  assert.equal(saved44.pr.merge.id, 'REPO_octo:PR_44');
  assert.equal(saved44.pr.merge.sha, 'c'.repeat(40));
  assert.equal(saved44.pr.mergeActorLogin, 'dash');

  // Different baseRef on same repo fetches merge policy for release, but reuses ruleset 26112310 cache.
  const c45 = (await rt.tool({ repo: 'octo/repo', pr: 45, session_context: { session_id: 's45' } })).reply.result.card_id;
  assert.match(rt.lastCard(c45).html, /data-ghost-action="pr:merge"/);
  assert.equal(mergeQueries, 2);
  assert.equal(rulesetRequests.length, 1, 'different base branch sharing same ruleset reuses ruleset TTL cache');

  // After 5-minute TTL expires, merge policy refreshes and ruleset revalidates via ETag If-None-Match -> 304.
  now += 5 * 60_000 + 1;
  await rt.tool({ card_id: c42 });
  assert.equal(mergeQueries, 3);
  assert.equal(rulesetRequests.length, 2);
  assert.equal(rulesetRequests[1].headers['If-None-Match'], '"rs-26112310"');
  assert.match(rt.lastCard(c42).html, /data-ghost-action="pr:merge"/);

  // Re-warmed cache suppresses redundant calls again.
  await rt.tool({ card_id: c42 });
  assert.equal(mergeQueries, 3);
  assert.equal(rulesetRequests.length, 2);
});

test('readPrMergeStatus, pr:merge, pr:merge-confirm, and pr:refresh always bypass merge-policy and ruleset caches', async () => {
  let now = 1_760_000_000_000;
  let mergeQueries = 0;
  const rulesetRequests = [];
  let bypassMode = 'always';
  let rulesetEtag = '"rs-static"';
  let permission = 'WRITE';
  let viewerId = 'VIEWER_alice';
  let viewerLogin = 'alice';
  const mergeWrites = [];

  const pr = {
    id: 'PR_42', number: 42, title: 'Bypass test', url: 'https://github.com/octo/repo/pull/42',
    state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: 'feat/bypass',
    mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  };

  const rt = createPrRuntime({
    now: () => now,
    github(request) {
      if (request.method === 'PUT') {
        mergeWrites.push(JSON.parse(request.body));
        return jsonResponse({ merged: true });
      }
      if (request.url === 'https://api.github.com/repos/octo/repo/rulesets/26112310') {
        rulesetRequests.push(request);
        // Simulate a server whose ETag only tracks ruleset revision (not bypass list) to prove fresh path skips If-None-Match.
        if (request.headers['If-None-Match'] === rulesetEtag) {
          return { ok: true, status: 304, headers: { etag: rulesetEtag }, body: '' };
        }
        return {
          ok: true,
          status: 200,
          headers: { etag: rulesetEtag },
          body: JSON.stringify({ id: 26112310, current_user_can_bypass: bypassMode }),
        };
      }
      const { query } = JSON.parse(request.body);
      if (query.includes('viewerDefaultMergeMethod')) {
        mergeQueries += 1;
        return jsonResponse({
          data: {
            viewer: { id: viewerId, login: viewerLogin },
            repository: {
              id: 'REPO_octo',
              viewerPermission: permission,
              viewerDefaultMergeMethod: 'SQUASH',
              mergeCommitAllowed: true,
              squashMergeAllowed: true,
              rebaseMergeAllowed: false,
              pullRequest: {
                ...pr,
                baseRef: {
                  name: 'main',
                  branchProtectionRule: null,
                  rules: {
                    pageInfo: { hasNextPage: false },
                    nodes: [{ type: 'UPDATE', repositoryRuleset: { databaseId: 26112310 } }],
                  },
                },
              },
            },
          },
        });
      }
      return jsonResponse({ data: { repository: { pullRequest: pr } } });
    },
  });

  // 1) Warm cache with alice (bypass=always).
  const cardId = (await rt.tool({ repo: 'octo/repo', pr: 42 })).reply.result.card_id;
  assert.equal(mergeQueries, 1);
  assert.equal(rulesetRequests.length, 1);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="pr:merge"/);

  // 2) Immediately revoke ruleset bypass while TTL is still hot; clicking pr:merge MUST bypass cache & If-None-Match and fail closed.
  bypassMode = 'never';
  await rt.click(cardId, 'pr:merge');
  assert.equal(mergeQueries, 2, 'pr:merge must bypass merge policy TTL cache');
  assert.equal(rulesetRequests.length, 2, 'pr:merge must bypass ruleset TTL cache');
  assert.equal(rulesetRequests[1].headers['If-None-Match'], undefined, 'pr:merge must not rely on cached ETag 304');
  assert.ok(visibleText(rt.lastCard(cardId).html).includes(zhCopy.prMergeChanged));
  assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="pr:merge-confirm:/);

  // 3) Restore bypass (with updated server ETag), open confirmation via pr:merge (fresh), then switch viewer account before pr:merge-confirm.
  bypassMode = 'always';
  rulesetEtag = '"rs-v2"';
  now += 61_000;
  await rt.tool({ card_id: cardId });
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="pr:merge"/);
  const mergeQueriesBeforeClick = mergeQueries;
  const rulesetBeforeClick = rulesetRequests.length;

  await rt.click(cardId, 'pr:merge');
  assert.equal(mergeQueries, mergeQueriesBeforeClick + 1);
  assert.equal(rulesetRequests.length, rulesetBeforeClick + 1);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="pr:merge-confirm:1"/);

  // Account switches from alice to bob (same repo, READ permission) while cache is hot.
  viewerId = 'VIEWER_bob';
  viewerLogin = 'bob';
  permission = 'READ';
  await rt.click(cardId, 'pr:merge-confirm:1');
  assert.equal(mergeQueries, mergeQueriesBeforeClick + 2, 'pr:merge-confirm must bypass merge policy TTL cache');
  assert.equal(mergeWrites.length, 0, 'changed account/permission must never merge');
  assert.ok(visibleText(rt.lastCard(cardId).html).includes(zhCopy.prMergeChanged));

  // 4) Manual pr:refresh click also forces fresh policy & ruleset lookup.
  permission = 'WRITE';
  bypassMode = 'always';
  const saved = JSON.parse(rt.files.get(`pr-cards/${cardId}.json`));
  saved.statusError = 'temporary';
  rt.files.set(`pr-cards/${cardId}.json`, JSON.stringify(saved));
  const mergeBeforeRefresh = mergeQueries;
  const rulesetBeforeRefresh = rulesetRequests.length;
  await rt.click(cardId, 'pr:refresh');
  assert.equal(mergeQueries, mergeBeforeRefresh + 1, 'manual pr:refresh must bypass merge policy TTL cache');
  assert.equal(rulesetRequests.length, rulesetBeforeRefresh + 1, 'manual pr:refresh must bypass ruleset TTL cache');
  assert.equal(rulesetRequests.at(-1).headers['If-None-Match'], undefined);
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="pr:merge"/);
});

test('concurrent fetchPrStatus coalesces same-key merge policy and ruleset lookups without coalescing freshMergePolicy', async () => {
  let now = 1_760_000_000_000;
  let mergeQueries = 0;
  let rulesetQueries = 0;

  let releaseFirstMerge;
  const firstMergeGate = new Promise((resolve) => { releaseFirstMerge = resolve; });
  let firstMergeEntered;
  const firstMergeStarted = new Promise((resolve) => { firstMergeEntered = resolve; });

  let releaseFirstRuleset;
  const firstRulesetGate = new Promise((resolve) => { releaseFirstRuleset = resolve; });
  let firstRulesetEntered;
  const firstRulesetStarted = new Promise((resolve) => { firstRulesetEntered = resolve; });

  const prs = new Map([
    [42, {
      id: 'PR_42', number: 42, title: 'PR 42', url: 'https://github.com/octo/repo/pull/42',
      state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: 'feat/42',
      mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    }],
    [43, {
      id: 'PR_43', number: 43, title: 'PR 43', url: 'https://github.com/octo/repo/pull/43',
      state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED',
      headRefOid: 'b'.repeat(40), baseRefName: 'main', headRefName: 'feat/43',
      mergeQueue: null, mergeQueueEntry: null, reviewDecision: null,
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'PENDING' } } }] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    }],
    [44, {
      id: 'PR_44', number: 44, title: 'PR 44', url: 'https://github.com/octo/repo/pull/44',
      state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      headRefOid: 'c'.repeat(40), baseRefName: 'release', headRefName: 'feat/44',
      mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    }],
  ]);

  const rt = createPrRuntime({
    now: () => now,
    async github(request) {
      if (request.url === 'https://api.github.com/repos/octo/repo/rulesets/26112310') {
        rulesetQueries += 1;
        if (rulesetQueries === 1) {
          firstRulesetEntered();
          await firstRulesetGate;
        }
        return {
          ok: true,
          status: 200,
          headers: { etag: '"rs-sf"' },
          body: JSON.stringify({ id: 26112310, current_user_can_bypass: 'always' }),
        };
      }
      const { query, variables } = JSON.parse(request.body);
      const pr = prs.get(variables.number);
      if (query.includes('viewerDefaultMergeMethod')) {
        mergeQueries += 1;
        if (mergeQueries === 1) {
          firstMergeEntered();
          await firstMergeGate;
        }
        return jsonResponse({
          data: {
            viewer: { id: 'VIEWER_dash', login: 'dash' },
            repository: {
              id: 'REPO_octo',
              viewerPermission: 'ADMIN',
              viewerDefaultMergeMethod: 'SQUASH',
              mergeCommitAllowed: true,
              squashMergeAllowed: true,
              rebaseMergeAllowed: false,
              pullRequest: {
                ...pr,
                baseRef: {
                  name: pr.baseRefName,
                  branchProtectionRule: null,
                  rules: {
                    pageInfo: { hasNextPage: false },
                    nodes: [{ type: 'UPDATE', repositoryRuleset: { databaseId: 26112310 } }],
                  },
                },
              },
            },
          },
        });
      }
      return jsonResponse({ data: { repository: { pullRequest: pr } } });
    },
  });

  // Start PR #42 and wait until its PR_MERGE_QUERY is in flight.
  const p42 = rt.context.fetchPrStatus('octo/repo', 42, 'c42');
  await firstMergeStarted;

  // Start PR #43 (same repo+baseRef) while #42 is in flight so it coalesces onto p42's PR_MERGE_QUERY.
  const p43 = rt.context.fetchPrStatus('octo/repo', 43, 'c43');
  // Release PR #42's merge query and wait until p42/p43 enter the shared non-fresh ruleset GET.
  releaseFirstMerge();
  await firstRulesetStarted;

  // Now while non-fresh ruleset GET is in flight, start a freshMergePolicy read for PR #42:
  // it must bypass BOTH the cached merge policy AND the in-flight non-fresh ruleset GET!
  const pFresh = rt.context.fetchPrStatus('octo/repo', 42, 'cFresh', { freshMergePolicy: true });
  const rFresh = await pFresh;
  assert.equal(mergeQueries, 2, 'p42 and p43 must coalesce into 1 merge query while freshMergePolicy runs its own');
  assert.equal(rulesetQueries, 2, 'freshMergePolicy must run its own ruleset query without coalescing onto non-fresh');
  assert.equal(rFresh.pr.merge.id, 'REPO_octo:PR_42');

  releaseFirstRuleset();
  const [r42, r43] = await Promise.all([p42, p43]);
  assert.equal(mergeQueries, 2);
  assert.equal(rulesetQueries, 2);
  assert.equal(r42.pr.merge.id, 'REPO_octo:PR_42');
  assert.equal(r42.pr.merge.sha, 'a'.repeat(40));
  assert.equal(r43.pr.merge, null, 'BLOCKED PR #43 must not inherit CLEAN target from leader PR #42');
  assert.equal(r43.pr.mergeEligible, true);

  // Verify cross-baseRef ruleset single-flight: invalidate caches, run main (#42) + release (#44) concurrently.
  rt.context.invalidateAuthCaches();
  mergeQueries = 0;
  rulesetQueries = 0;
  let releaseRs;
  const rsGate = new Promise((resolve) => { releaseRs = resolve; });
  let rsEntered;
  const rsStarted = new Promise((resolve) => { rsEntered = resolve; });
  rt.setGithub(async (request) => {
    if (request.url === 'https://api.github.com/repos/octo/repo/rulesets/26112310') {
      rulesetQueries += 1;
      if (rulesetQueries === 1) {
        rsEntered();
        await rsGate;
      }
      return { ok: true, status: 200, headers: { etag: '"rs-sf-2"' }, body: JSON.stringify({ id: 26112310, current_user_can_bypass: 'always' }) };
    }
    const { query, variables } = JSON.parse(request.body);
    const pr = prs.get(variables.number);
    if (query.includes('viewerDefaultMergeMethod')) {
      mergeQueries += 1;
      return jsonResponse({
        data: {
          viewer: { id: 'VIEWER_dash', login: 'dash' },
          repository: {
            id: 'REPO_octo', viewerPermission: 'ADMIN', viewerDefaultMergeMethod: 'SQUASH',
            mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
            pullRequest: {
              ...pr,
              baseRef: {
                name: pr.baseRefName, branchProtectionRule: null,
                rules: { pageInfo: { hasNextPage: false }, nodes: [{ type: 'UPDATE', repositoryRuleset: { databaseId: 26112310 } }] },
              },
            },
          },
        },
      });
    }
    return jsonResponse({ data: { repository: { pullRequest: pr } } });
  });

  const pMain = rt.context.fetchPrStatus('octo/repo', 42, 'm1');
  const pRel = rt.context.fetchPrStatus('octo/repo', 44, 'r1');
  await rsStarted;
  releaseRs();
  const [resMain, resRel] = await Promise.all([pMain, pRel]);
  assert.equal(mergeQueries, 2, 'different base branches run separate PR_MERGE_QUERY');
  assert.equal(rulesetQueries, 1, 'concurrent lookups of the same ruleset across base branches coalesce into 1 GET');
  assert.equal(resMain.pr.mergeEligible, true);
  assert.equal(resRel.pr.mergeEligible, true);
});

test('transient errors are never cached while 401, 403/SAML, auth-changed, viewer switch, and merge rejection invalidate immediately', async () => {
  let now = 1_760_000_000_000;
  let channel;
  class TrackingChannel {
    constructor() { channel = this; }
    postMessage() {}
  }

  let mergeQueries = 0;
  let rulesetQueries = 0;
  let lastRulesetIfNoneMatch = null;
  let rulesetMode = '500';
  let mergeMode = '500';
  let userMode = 'ok-alice';
  let mergeWriteStatus = 409;
  let currentViewer = { id: 'VIEWER_alice', login: 'alice' };

  const makePr = (repo, number) => ({
    id: `PR_${repo}_${number}`, number, title: `PR #${number}`, url: `https://github.com/${repo}/pull/${number}`,
    state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: 'feat/x',
    mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  });

  const rt = createPrRuntime({
    now: () => now,
    BroadcastChannel: TrackingChannel,
    github(request) {
      if (request.url === 'https://api.github.com/user') {
        if (userMode === '401') return jsonResponse({ message: 'Bad credentials' }, 401);
        if (userMode === 'saml') {
          return {
            ok: true,
            status: 403,
            headers: { 'x-github-sso': 'required; url=https://github.com/orgs/acme/sso?authorization_request=abc' },
            body: JSON.stringify({ message: 'Resource protected by organization SAML enforcement.' }),
          };
        }
        if (userMode === 'ok-bob') return jsonResponse({ node_id: 'VIEWER_bob', login: 'bob' }, 200);
        return jsonResponse({ node_id: 'VIEWER_alice', login: 'alice' }, 200);
      }
      if (request.method === 'PUT' && request.url.endsWith('/merge')) {
        return jsonResponse({ message: 'Merge rejected' }, mergeWriteStatus);
      }
      const rsMatch = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/rulesets\/(\d+)$/.exec(request.url);
      if (rsMatch) {
        rulesetQueries += 1;
        lastRulesetIfNoneMatch = request.headers['If-None-Match'] ?? null;
        if (rulesetMode === '500') return jsonResponse({ message: 'Internal error' }, 500);
        if (rulesetMode === '429') return { ok: true, status: 429, headers: { 'retry-after': '10' }, body: JSON.stringify({ message: 'rate limit' }) };
        return {
          ok: true,
          status: 200,
          headers: { etag: `"rs-${rsMatch[1]}"` },
          body: JSON.stringify({ id: Number(rsMatch[2]), current_user_can_bypass: 'always' }),
        };
      }
      const { query, variables } = JSON.parse(request.body);
      const repo = `${variables.owner}/${variables.name}`;
      const pr = makePr(repo, variables.number);
      if (query.includes('viewerDefaultMergeMethod')) {
        mergeQueries += 1;
        if (mergeMode === '500') return jsonResponse({ message: 'Server error' }, 500);
        if (mergeMode === 'net') return { ok: false, message: 'socket hang up' };
        return jsonResponse({
          data: {
            viewer: currentViewer,
            repository: {
              id: `REPO_${repo}`, viewerPermission: 'ADMIN', viewerDefaultMergeMethod: 'SQUASH',
              mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
              pullRequest: {
                ...pr,
                baseRef: {
                  name: 'main', branchProtectionRule: null,
                  rules: { pageInfo: { hasNextPage: false }, nodes: [{ type: 'UPDATE', repositoryRuleset: { databaseId: 26112310 } }] },
                },
              },
            },
          },
        });
      }
      return jsonResponse({ data: { repository: { pullRequest: pr } } });
    },
  });

  // 1) Transient PR_MERGE_QUERY 500 and network failure must NOT be cached.
  const cardId = (await rt.tool({ repo: 'octo/repo', pr: 42 })).reply.result.card_id;
  assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="pr:merge"/);
  assert.equal(mergeQueries, 1);

  mergeMode = 'net';
  await rt.tool({ card_id: cardId });
  assert.equal(mergeQueries, 2, 'transient 500 on PR_MERGE_QUERY must not be cached');

  // 2) Transient ruleset 500 / 429 must NOT be cached (while PR_MERGE_QUERY policy succeeds & caches).
  mergeMode = 'ok';
  rulesetMode = '500';
  await rt.tool({ card_id: cardId });
  assert.equal(mergeQueries, 3);
  assert.equal(rulesetQueries, 1);
  assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="pr:merge"/);

  rulesetMode = '429';
  await rt.tool({ card_id: cardId });
  assert.equal(mergeQueries, 3, 'valid merge policy remains cached while ruleset retries');
  assert.equal(rulesetQueries, 2, 'transient ruleset 500 must not be cached');

  rulesetMode = 'ok';
  await rt.tool({ card_id: cardId });
  assert.equal(rulesetQueries, 3, 'transient ruleset 429 must not be cached');
  assert.match(rt.lastCard(cardId).html, /data-ghost-action="pr:merge"/);

  // Confirm steady-state cache hit.
  await rt.tool({ card_id: cardId });
  assert.equal(mergeQueries, 3);
  assert.equal(rulesetQueries, 3);

  // 3) HTTP 401 invalidates merge-policy, ruleset, AND ETag caches immediately.
  userMode = '401';
  await rt.tool({ name: 'get_current_user', args: {} }, 'call_tool');
  await rt.tool({ card_id: cardId });
  assert.equal(mergeQueries, 4, '401 must immediately invalidate merge policy cache');
  assert.equal(rulesetQueries, 4, '401 must immediately invalidate ruleset cache');
  assert.equal(lastRulesetIfNoneMatch, null, '401 must also clear ETag cache');

  // 4) SAML SSO 403 invalidates immediately.
  userMode = 'saml';
  await rt.tool({ name: 'get_current_user', args: {} }, 'call_tool');
  await rt.tool({ card_id: cardId });
  assert.equal(mergeQueries, 5, 'SAML 403 must immediately invalidate merge policy cache');
  assert.equal(rulesetQueries, 5, 'SAML 403 must immediately invalidate ruleset cache');
  assert.equal(lastRulesetIfNoneMatch, null, 'SAML 403 must also clear ETag cache');

  // 5) auth-changed BroadcastChannel event (emitted by settings.js on PAT save/clear) invalidates immediately.
  channel.onmessage({ data: { type: 'auth-changed' } });
  await rt.tool({ card_id: cardId });
  assert.equal(mergeQueries, 6, 'auth-changed broadcast must invalidate merge policy cache');
  assert.equal(rulesetQueries, 6, 'auth-changed broadcast must invalidate ruleset cache');
  assert.equal(lastRulesetIfNoneMatch, null);

  // 6) Observing a different authenticated viewer (alice -> bob) invalidates immediately.
  userMode = 'ok-bob';
  currentViewer = { id: 'VIEWER_bob', login: 'bob' };
  await rt.tool({ name: 'get_current_user', args: {} }, 'call_tool');
  await rt.tool({ card_id: cardId });
  assert.equal(mergeQueries, 7, 'viewer switch must invalidate merge policy cache');
  assert.equal(rulesetQueries, 7, 'viewer switch must invalidate ruleset cache');
  assert.equal(lastRulesetIfNoneMatch, null);

  // 7) Merge rejection on octo/repo invalidates octo/repo cache without disturbing other/repo cache.
  const otherCardId = (await rt.tool({ repo: 'other/repo', pr: 99, session_context: { session_id: 's-other' } })).reply.result.card_id;
  assert.equal(mergeQueries, 8);
  assert.equal(rulesetQueries, 8);
  await rt.click(cardId, 'pr:merge');
  await rt.click(cardId, 'pr:merge-confirm:1');
  assert.ok(visibleText(rt.lastCard(cardId).html).includes(zhCopy.prMergeRejected));
  const mergeAfterReject = mergeQueries;
  const rulesetAfterReject = rulesetQueries;

  // other/repo stays cached; octo/repo must re-fetch live without stale ETag.
  await rt.tool({ card_id: otherCardId, session_context: { session_id: 's-other' } });
  assert.equal(mergeQueries, mergeAfterReject, 'unrelated repo cache stays warm');
  assert.equal(rulesetQueries, rulesetAfterReject, 'unrelated repo ruleset cache stays warm');
  await rt.tool({ card_id: cardId });
  assert.equal(mergeQueries, mergeAfterReject + 1, 'rejected repo merge policy must be invalidated');
  assert.equal(rulesetQueries, rulesetAfterReject + 1, 'rejected repo ruleset cache must be invalidated');
  assert.equal(lastRulesetIfNoneMatch, null, 'rejected repo ruleset ETag must be invalidated');
});

test('merge-policy and ruleset TTL caches enforce bounded LRU eviction', async () => {
  let now = 1_760_000_000_000;
  let mergeQueries = 0;
  let rulesetQueries = 0;

  const rt = createPrRuntime({
    now: () => now,
    github(request) {
      const rsMatch = /^https:\/\/api\.github\.com\/repos\/octo\/repo-(\d+)\/rulesets\/(\d+)$/.exec(request.url);
      if (rsMatch) {
        rulesetQueries += 1;
        return {
          ok: true,
          status: 200,
          headers: { etag: `"rs-${rsMatch[2]}"` },
          body: JSON.stringify({ id: Number(rsMatch[2]), current_user_can_bypass: 'always' }),
        };
      }
      const { query, variables } = JSON.parse(request.body);
      const idx = Number(variables.name.replace('repo-', ''));
      const pr = {
        id: `PR_${idx}`, number: 1, title: `PR ${idx}`, url: `https://github.com/octo/${variables.name}/pull/1`,
        state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
        headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: 'feat/lru',
        mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
        commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
        reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
      };
      if (query.includes('viewerDefaultMergeMethod')) {
        mergeQueries += 1;
        return jsonResponse({
          data: {
            viewer: { id: 'VIEWER_dash', login: 'dash' },
            repository: {
              id: `REPO_${idx}`, viewerPermission: 'ADMIN', viewerDefaultMergeMethod: 'SQUASH',
              mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
              pullRequest: {
                ...pr,
                baseRef: {
                  name: 'main', branchProtectionRule: null,
                  rules: { pageInfo: { hasNextPage: false }, nodes: [{ type: 'UPDATE', repositoryRuleset: { databaseId: 1000 + idx } }] },
                },
              },
            },
          },
        });
      }
      return jsonResponse({ data: { repository: { pullRequest: pr } } });
    },
  });

  // Populate 128 entries (repo-0 .. repo-127), promote repo-0 via read hit, then insert repo-128 .. repo-149.
  for (let i = 0; i < 128; i++) {
    await rt.context.fetchPrStatus(`octo/repo-${i}`, 1, `c-${i}`);
  }
  assert.equal(mergeQueries, 128);
  assert.equal(rulesetQueries, 128);
  assert.equal(rt.context.prMergePolicyCache.size, 128);
  assert.equal(rt.context.prRulesetBypassCache.size, 128);

  // Touch repo-0 so it moves to MRU and repo-1 becomes LRU.
  await rt.context.fetchPrStatus('octo/repo-0', 1, 'c-touch-0');
  assert.equal(mergeQueries, 128);
  assert.equal(rulesetQueries, 128);

  for (let i = 128; i < 150; i++) {
    await rt.context.fetchPrStatus(`octo/repo-${i}`, 1, `c-${i}`);
  }
  assert.equal(rt.context.prMergePolicyCache.size, 128, 'merge policy cache must stay bounded at 128');
  assert.equal(rt.context.prRulesetBypassCache.size, 128, 'ruleset bypass cache must stay bounded at 128');

  const mergeBeforeCheck = mergeQueries;
  const rulesetBeforeCheck = rulesetQueries;

  // Promoted repo-0 must still be cached; unaccessed repo-1 must have been evicted.
  await rt.context.fetchPrStatus('octo/repo-0', 1, 'c-check-0');
  assert.equal(mergeQueries, mergeBeforeCheck, 'recently accessed repo-0 must remain cached');
  assert.equal(rulesetQueries, rulesetBeforeCheck, 'recently accessed repo-0 ruleset must remain cached');

  await rt.context.fetchPrStatus('octo/repo-1', 1, 'c-check-1');
  assert.equal(mergeQueries, mergeBeforeCheck + 1, 'LRU repo-1 must have been evicted');
  assert.equal(rulesetQueries, rulesetBeforeCheck + 1, 'LRU repo-1 ruleset must have been evicted');
});

test('settings.js broadcasts auth-changed after saving or clearing fallback GitHub PAT', async () => {
  const posted = [];
  class FakeChannel {
    postMessage(msg) { posted.push(msg); }
    addEventListener() {}
    removeEventListener() {}
  }
  const page = createSettings({
    plugin: 'cindy-github',
    saved: true,
    tail: '1234',
    channel: FakeChannel,
  });
  await flushAsync();
  await flushAsync();

  page.elements.get('token').value = 'example-token-placeholder';
  await page.elements.get('save').listeners.click();
  await flushAsync();
  assert.equal(posted.filter((m) => m?.type === 'auth-changed').length, 1, 'saving PAT must broadcast auth-changed');

  await page.elements.get('clear').listeners.click();
  await flushAsync();
  assert.equal(posted.filter((m) => m?.type === 'auth-changed').length, 2, 'clearing PAT must broadcast auth-changed');
});

test('repo/global auto-merge authorization and pendingPublish promotion always verify live actor and merge policy', async () => {
  let now = 1_760_000_000_000;
  const syncCalls = [];
  const { hostApi } = followScheduler();
  const baseNodeRequest = hostApi.node.request;
  hostApi.node.request = async (req) => {
    if (req.method === 'syncAutoMergePolicy') {
      syncCalls.push(req.params);
      return { ok: true, result: { ok: true } };
    }
    return baseNodeRequest(req);
  };

  let viewer = { id: 'VIEWER_alice', login: 'alice' };
  let permission = 'ADMIN';
  let bypassMode = 'always';
  let mergeState = 'CLEAN';
  let failViewerLookup = false;

  const makePr = (number) => ({
    id: `PR_${number}`, number, title: `PR #${number}`, url: `https://github.com/octo/repo/pull/${number}`,
    state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: mergeState,
    headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: `feat/${number}`,
    mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  });

  const rt = createPrRuntime({
    now: () => now,
    hostApi,
    kv: { prCard: { autoFollow: true } },
    github(request) {
      if (request.url === 'https://api.github.com/repos/octo/repo/rulesets/26112310') {
        return {
          ok: true,
          status: 200,
          headers: { etag: `"rs-${bypassMode}"` },
          body: JSON.stringify({ id: 26112310, current_user_can_bypass: bypassMode }),
        };
      }
      const { query, variables } = JSON.parse(request.body);
      if (query.trim() === 'query{viewer{login}}') {
        if (failViewerLookup) return jsonResponse({ message: 'Internal Server Error' }, 500);
        return jsonResponse({ data: { viewer: { login: viewer.login } } });
      }
      const pr = makePr(variables.number);
      if (query.includes('viewerDefaultMergeMethod')) {
        return jsonResponse({
          data: {
            viewer,
            repository: {
              id: 'REPO_octo', viewerPermission: permission, viewerDefaultMergeMethod: 'SQUASH',
              mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
              pullRequest: {
                ...pr,
                baseRef: {
                  name: 'main', branchProtectionRule: null,
                  rules: { pageInfo: { hasNextPage: false }, nodes: [{ type: 'UPDATE', repositoryRuleset: { databaseId: 26112310 } }] },
                },
              },
            },
          },
        });
      }
      return jsonResponse({ data: { repository: { pullRequest: pr } } });
    },
  });

  // 1) Warm cache with alice, then simulate external `gh auth switch` to bob within TTL.
  const cardId = (await rt.tool({ repo: 'octo/repo', pr: 42, published: true })).reply.result.card_id;
  viewer = { id: 'VIEWER_bob', login: 'bob' };
  await rt.tool({ card_id: cardId }); // passive refresh hits TTL cache

  // Enabling repo auto-merge MUST verify live actor -> bob (not cached alice).
  await rt.click(cardId, 'prui:settings');
  await rt.click(cardId, 'prset:scope:repo');
  await rt.click(cardId, 'prset:readyAction:merge');
  assert.equal(syncCalls.at(-1).op, 'set-repo');
  assert.equal(syncCalls.at(-1).actor, 'bob', 'repo auto-merge must persist live viewer after account switch');

  // Even when the switched user has only READ permission on this card's repo, global auto-merge falls back to live viewer -> carol.
  viewer = { id: 'VIEWER_carol', login: 'carol' };
  permission = 'READ';
  await rt.click(cardId, 'prset:scope:global');
  await rt.click(cardId, 'prset:readyAction:merge');
  await rt.click(cardId, 'prset:autoMergeConfirm');
  assert.equal(syncCalls.at(-1).op, 'set-global');
  assert.equal(syncCalls.at(-1).actor, 'carol', 'global auto-merge must persist live viewer even when repo permission is READ');

  // Reset repo & global readyAction back to notify so per-PR ask-stage merge creates an explicit pendingPublish override.
  await rt.click(cardId, 'prset:readyAction:notify');
  await rt.click(cardId, 'prset:scope:repo');
  await rt.click(cardId, 'prset:reset:readyAction');

  // 2) pendingPublish promotion MUST bypass cached bypass=always and fail closed when bypass is revoked to never.
  viewer = { id: 'VIEWER_alice', login: 'alice' };
  permission = 'ADMIN';
  bypassMode = 'always';
  mergeState = 'CLEAN';
  rt.context.invalidateAuthCaches();
  await rt.tool({ card_id: cardId }); // warms octo/repo:main + ruleset 26112310 bypass=always

  const ask = await rt.tool({ repo: 'octo/repo', head: 'feat/43', base: 'main', session_context: { session_id: 's43' } });
  const askCardId = ask.reply.result.card_id;
  await rt.click(askCardId, 'prui:settings', { sessionId: 's43' });
  await rt.click(askCardId, 'prset:readyAction:merge', { sessionId: 's43' }); // sets pendingPublish=true, actor='alice'
  assert.equal(JSON.parse(rt.files.get(`pr-cards/${askCardId}.json`)).overrides?.autoMerge?.pendingPublish, true);

  // Revoke bypass on GitHub and mark PR BLOCKED while cache is still hot!
  bypassMode = 'never';
  mergeState = 'BLOCKED';
  const syncCountBeforeBlockedPublish = syncCalls.length;
  await rt.tool({ card_id: askCardId, pr: 43, published: true, session_context: { session_id: 's43' } });
  assert.equal(
    syncCalls.slice(syncCountBeforeBlockedPublish).some((c) => c.op === 'set-pr' && c.number === 43),
    false,
    'pendingPublish promotion must not persist set-pr using cached bypass=always after bypass is revoked',
  );

  // 3) Account switch before publish (bob -> dave) MUST NOT enable auto-merge for dave:
  // stop writing set-pr, keep normal follow-up active, clear pendingPublish, and prompt to re-confirm.
  bypassMode = 'always';
  mergeState = 'CLEAN';
  viewer = { id: 'VIEWER_bob', login: 'bob' };
  const ask2 = await rt.tool({ repo: 'octo/repo', head: 'feat/44', base: 'main', session_context: { session_id: 's44' } });
  const ask2Id = ask2.reply.result.card_id;
  await rt.click(ask2Id, 'prui:settings', { sessionId: 's44' });
  await rt.click(ask2Id, 'prset:readyAction:merge', { sessionId: 's44' });
  assert.equal(JSON.parse(rt.files.get(`pr-cards/${ask2Id}.json`)).overrides?.autoMerge?.pendingPublish, true);
  assert.equal(JSON.parse(rt.files.get(`pr-cards/${ask2Id}.json`)).overrides?.autoMerge?.actor, 'bob');

  viewer = { id: 'VIEWER_dave', login: 'dave' };
  const syncCountBeforeSwitchedPublish = syncCalls.length;
  const pub44 = await rt.tool({ card_id: ask2Id, pr: 44, published: true, session_context: { session_id: 's44' } });
  assert.equal(
    syncCalls.slice(syncCountBeforeSwitchedPublish).some((c) => c.op === 'set-pr' && c.number === 44),
    false,
    'switching GitHub account from bob to dave before publish must not write set-pr auto-merge for dave',
  );
  assert.equal(pub44.reply.result.follow_state, 'active', 'normal PR follow-up must stay active when auto-merge promotion is rejected');
  assert.ok(String(pub44.reply.result.note || '').includes(zhCopy.prAutoMergeReconfirm), 'tool receipt note must prompt re-confirmation with current account');
  assert.ok(visibleText(rt.lastCard(ask2Id).html).includes(zhCopy.prAutoMergeReconfirm), 'PR card must prompt re-confirmation with current account');
  const saved44 = JSON.parse(rt.files.get(`pr-cards/${ask2Id}.json`));
  assert.equal(saved44.following, true);
  assert.equal(saved44.autoMerge, undefined);
  assert.equal(saved44.overrides?.autoMerge, undefined, 'rejected pendingPublish grant must be cleared so it cannot silently activate later');

  // Even switching back to bob later must not silently activate auto-merge without explicit re-confirmation.
  viewer = { id: 'VIEWER_bob', login: 'bob' };
  await rt.tool({ card_id: ask2Id, session_context: { session_id: 's44' } });
  assert.equal(
    syncCalls.slice(syncCountBeforeSwitchedPublish).some((c) => c.op === 'set-pr' && c.number === 44),
    false,
    'switching back to original actor after mismatch must still require explicit re-confirmation',
  );

  // 4) Same account (case-insensitive match Bob -> bob) promotes pendingPublish to set-pr normally.
  viewer = { id: 'VIEWER_bob', login: 'Bob' };
  const ask3 = await rt.tool({ repo: 'octo/repo', head: 'feat/45', base: 'main', session_context: { session_id: 's45' } });
  const ask3Id = ask3.reply.result.card_id;
  await rt.click(ask3Id, 'prui:settings', { sessionId: 's45' });
  await rt.click(ask3Id, 'prset:readyAction:merge', { sessionId: 's45' });
  viewer = { id: 'VIEWER_bob', login: 'bob' };
  const pub45 = await rt.tool({ card_id: ask3Id, pr: 45, published: true, session_context: { session_id: 's45' } });
  const promoted45 = syncCalls.findLast((c) => c.op === 'set-pr' && c.number === 45);
  assert.ok(promoted45, 'matching live actor should promote pendingPublish to set-pr');
  assert.equal(promoted45.actor, 'bob');
  assert.equal(pub45.reply.result.follow_state, 'active');
  assert.equal(JSON.parse(rt.files.get(`pr-cards/${ask3Id}.json`)).overrides?.autoMerge?.pendingPublish, undefined);

  // 5) Account switch where the switched account has READ-only permission (mergeEligible=false)
  // still clears pendingPublish, keeps follow-up active, prompts re-confirmation, and never resurrects on switch-back.
  viewer = { id: 'VIEWER_alice', login: 'alice' };
  permission = 'ADMIN';
  const ask4 = await rt.tool({ repo: 'octo/repo', head: 'feat/46', base: 'main', session_context: { session_id: 's46' } });
  const ask4Id = ask4.reply.result.card_id;
  await rt.click(ask4Id, 'prui:settings', { sessionId: 's46' });
  await rt.click(ask4Id, 'prset:readyAction:merge', { sessionId: 's46' });
  viewer = { id: 'VIEWER_carol', login: 'carol' };
  permission = 'READ';
  const syncCountBeforeReadOnlySwitch = syncCalls.length;
  const pub46 = await rt.tool({ card_id: ask4Id, pr: 46, published: true, session_context: { session_id: 's46' } });
  assert.equal(syncCalls.slice(syncCountBeforeReadOnlySwitch).some((c) => c.op === 'set-pr' && c.number === 46), false);
  assert.equal(pub46.reply.result.follow_state, 'active');
  assert.ok(visibleText(rt.lastCard(ask4Id).html).includes(zhCopy.prAutoMergeReconfirm));
  assert.equal(JSON.parse(rt.files.get(`pr-cards/${ask4Id}.json`)).overrides?.autoMerge, undefined);
  viewer = { id: 'VIEWER_alice', login: 'alice' };
  permission = 'ADMIN';
  await rt.tool({ card_id: ask4Id, session_context: { session_id: 's46' } });
  assert.equal(syncCalls.slice(syncCountBeforeReadOnlySwitch).some((c) => c.op === 'set-pr' && c.number === 46), false);

  // 6) Unable to verify actor match:
  // 6a) Corrupted/missing pendingAm.actor fails closed with re-confirm prompt.
  const ask5 = await rt.tool({ repo: 'octo/repo', head: 'feat/47', base: 'main', session_context: { session_id: 's47' } });
  const ask5Id = ask5.reply.result.card_id;
  await rt.click(ask5Id, 'prui:settings', { sessionId: 's47' });
  await rt.click(ask5Id, 'prset:readyAction:merge', { sessionId: 's47' });
  const savedAsk5 = JSON.parse(rt.files.get(`pr-cards/${ask5Id}.json`));
  savedAsk5.overrides.autoMerge.actor = '';
  rt.files.set(`pr-cards/${ask5Id}.json`, JSON.stringify(savedAsk5));
  const syncCountBeforeMissingActor = syncCalls.length;
  const pub47 = await rt.tool({ card_id: ask5Id, pr: 47, published: true, session_context: { session_id: 's47' } });
  assert.equal(syncCalls.slice(syncCountBeforeMissingActor).some((c) => c.op === 'set-pr' && c.number === 47), false);
  assert.equal(pub47.reply.result.follow_state, 'active');
  assert.ok(visibleText(rt.lastCard(ask5Id).html).includes(zhCopy.prAutoMergeReconfirm));
  assert.equal(JSON.parse(rt.files.get(`pr-cards/${ask5Id}.json`)).overrides?.autoMerge, undefined);

  // 6b) Live viewer login absent in PR_MERGE_QUERY and fallback query{viewer{login}} fails -> fails closed.
  viewer = { id: 'VIEWER_alice', login: 'alice' };
  const ask6 = await rt.tool({ repo: 'octo/repo', head: 'feat/48', base: 'main', session_context: { session_id: 's48' } });
  const ask6Id = ask6.reply.result.card_id;
  await rt.click(ask6Id, 'prui:settings', { sessionId: 's48' });
  await rt.click(ask6Id, 'prset:readyAction:merge', { sessionId: 's48' });
  viewer = { id: 'VIEWER_alice', login: '' };
  failViewerLookup = true;
  const syncCountBeforeUnverifiedViewer = syncCalls.length;
  const pub48 = await rt.tool({ card_id: ask6Id, pr: 48, published: true, session_context: { session_id: 's48' } });
  failViewerLookup = false;
  assert.equal(syncCalls.slice(syncCountBeforeUnverifiedViewer).some((c) => c.op === 'set-pr' && c.number === 48), false);
  assert.equal(pub48.reply.result.follow_state, 'active');
  assert.ok(visibleText(rt.lastCard(ask6Id).html).includes(zhCopy.prAutoMergeReconfirm));
  assert.equal(JSON.parse(rt.files.get(`pr-cards/${ask6Id}.json`)).overrides?.autoMerge, undefined);
});

test('cache ordering guards prevent stale non-fresh responses from overwriting newer fresh verdicts or invalidated ETags, and cap in-flight maps', async () => {
  let now = 1_760_000_000_000;
  let releaseSlowRuleset;
  const slowRulesetGate = new Promise((resolve) => { releaseSlowRuleset = resolve; });
  let slowRulesetEntered;
  const slowRulesetStarted = new Promise((resolve) => { slowRulesetEntered = resolve; });

  let rulesetCall = 0;
  const pr = {
    id: 'PR_42', number: 42, title: 'Race PR', url: 'https://github.com/octo/repo/pull/42',
    state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: 'feat/race',
    mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  };

  const rt = createPrRuntime({
    now: () => now,
    async github(request) {
      if (request.url === 'https://api.github.com/repos/octo/repo/rulesets/26112310') {
        rulesetCall += 1;
        if (rulesetCall === 1) {
          slowRulesetEntered();
          await slowRulesetGate;
          return { ok: true, status: 200, headers: { etag: '"rs-old"' }, body: JSON.stringify({ id: 26112310, current_user_can_bypass: 'always' }) };
        }
        return { ok: true, status: 200, headers: { etag: '"rs-new"' }, body: JSON.stringify({ id: 26112310, current_user_can_bypass: 'never' }) };
      }
      const { query } = JSON.parse(request.body);
      if (query.includes('viewerDefaultMergeMethod')) {
        return jsonResponse({
          data: {
            viewer: { id: 'VIEWER_alice', login: 'alice' },
            repository: {
              id: 'REPO_octo', viewerPermission: 'ADMIN', viewerDefaultMergeMethod: 'SQUASH',
              mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
              pullRequest: {
                ...pr,
                baseRef: {
                  name: 'main', branchProtectionRule: null,
                  rules: { pageInfo: { hasNextPage: false }, nodes: [{ type: 'UPDATE', repositoryRuleset: { databaseId: 26112310 } }] },
                },
              },
            },
          },
        });
      }
      return jsonResponse({ data: { repository: { pullRequest: pr } } });
    },
  });

  // 1) Start slow non-fresh ruleset lookup (will resolve 'always'), then run fast fresh lookup ('never').
  const pSlow = rt.context.fetchPrStatus('octo/repo', 42, 'slow');
  await slowRulesetStarted;
  const freshRes = await rt.context.fetchPrStatus('octo/repo', 42, 'fresh', { freshMergePolicy: true });
  assert.equal(freshRes.pr.mergeEligible, false);

  // Release the older slow response; it must NOT overwrite the newer 'never' cache entry!
  releaseSlowRuleset();
  await pSlow;
  const afterRace = await rt.context.fetchPrStatus('octo/repo', 42, 'after');
  assert.equal(afterRace.pr.mergeEligible, false, 'stale non-fresh response must not overwrite newer fresh denial');

  // 2) invalidateRepoMergeCaches while a ruleset GET is in-flight must prevent stale ETag backfill.
  let releaseRepoEtag;
  const repoEtagGate = new Promise((resolve) => { releaseRepoEtag = resolve; });
  let repoEtagEntered;
  const repoEtagStarted = new Promise((resolve) => { repoEtagEntered = resolve; });
  rt.context.invalidateAuthCaches();
  rt.setGithub(async (request) => {
    if (request.url.endsWith('/rulesets/77')) {
      repoEtagEntered();
      await repoEtagGate;
      return { ok: true, status: 200, headers: { etag: '"rs-stale-etag"' }, body: JSON.stringify({ id: 77, current_user_can_bypass: 'always' }) };
    }
    return jsonResponse({}, 500);
  });
  const pEtag = rt.context.canBypassSingleUpdateRuleset({ owner: 'octo', name: 'repo' }, 77, 'e1', false);
  await repoEtagStarted;
  rt.context.invalidateRepoMergeCaches('octo/repo');
  releaseRepoEtag();
  await pEtag;
  assert.equal(rt.context.etagCache.has('https://api.github.com/repos/octo/repo/rulesets/77'), false, 'invalidated repo request must not backfill etagCache');

  // 3) In-flight coalescing maps stay strictly bounded (<= 128) even under >128 distinct concurrent keys.
  let releaseCap;
  const capGate = new Promise((resolve) => { releaseCap = resolve; });
  rt.setGithub(async () => {
    await capGate;
    return jsonResponse({}, 500);
  });
  const jobs = Array.from({ length: 135 }, (_, i) =>
    rt.context.canBypassSingleUpdateRuleset({ owner: 'octo', name: 'repo' }, i + 1, null, false),
  );
  assert.ok(rt.context.prRulesetBypassInflight.size <= 128, `in-flight map exceeded bound: ${rt.context.prRulesetBypassInflight.size}`);
  releaseCap();
  await Promise.all(jobs);
  assert.equal(rt.context.prRulesetBypassInflight.size, 0);
});

test('in-flight auth invalidation fails closed on pr:merge-confirm and resolveFreshMergeActor without merging or persisting stale actor', async () => {
  let now = 1_760_000_000_000;
  let channel;
  class TrackingChannel {
    constructor() { channel = this; }
    postMessage() {}
  }

  // Scenario A1: auth-changed arrives while pr:merge-confirm's PR_MERGE_QUERY is in flight -> MUST NOT issue PUT /merge.
  {
    const mergeWrites = [];
    let mergeQueryCount = 0;
    let releaseConfirmMerge;
    const confirmMergeGate = new Promise((resolve) => { releaseConfirmMerge = resolve; });
    let confirmMergeEntered;
    const confirmMergeStarted = new Promise((resolve) => { confirmMergeEntered = resolve; });

    const pr = {
      id: 'PR_42', number: 42, title: 'Auth race merge', url: 'https://github.com/octo/repo/pull/42',
      state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: 'feat/auth-race',
      mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    };

    const rt = createPrRuntime({
      now: () => now,
      BroadcastChannel: TrackingChannel,
      async github(request) {
        if (request.method === 'PUT' && request.url.endsWith('/merge')) {
          mergeWrites.push(JSON.parse(request.body));
          return jsonResponse({ merged: true });
        }
        const { query } = JSON.parse(request.body);
        if (query.includes('viewerDefaultMergeMethod')) {
          mergeQueryCount += 1;
          if (mergeQueryCount === 3) {
            confirmMergeEntered();
            await confirmMergeGate;
          }
          return jsonResponse({
            data: {
              viewer: { id: 'VIEWER_alice', login: 'alice' },
              repository: {
                id: 'REPO_octo', viewerPermission: 'ADMIN', viewerDefaultMergeMethod: 'SQUASH',
                mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
                pullRequest: { ...pr, baseRef: { name: 'main', branchProtectionRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [] } } },
              },
            },
          });
        }
        return jsonResponse({ data: { repository: { pullRequest: pr } } });
      },
    });

    const cardId = (await rt.tool({ repo: 'octo/repo', pr: 42 })).reply.result.card_id; // mergeQuery #1
    await rt.click(cardId, 'pr:merge'); // mergeQuery #2 -> opens confirmation #1
    assert.match(rt.lastCard(cardId).html, /data-ghost-action="pr:merge-confirm:1"/);

    // Click confirm -> enters mergeQuery #3 and pauses while in flight.
    const confirmPromise = rt.click(cardId, 'pr:merge-confirm:1');
    await confirmMergeStarted;
    // Account changes to Bob via auth-changed before Alice's delayed response arrives!
    channel.onmessage({ data: { type: 'auth-changed' } });
    releaseConfirmMerge();
    await confirmPromise;

    assert.equal(mergeWrites.length, 0, 'stale Alice merge policy after auth-changed must never execute PUT /merge');
    assert.ok(visibleText(rt.lastCard(cardId).html).includes(zhCopy.prMergeChanged));
  }

  // Scenario A2: auth-changed arrives while pr:merge-confirm's ruleset GET is in flight -> MUST NOT issue PUT /merge.
  {
    const mergeWrites = [];
    let rulesetCount = 0;
    let releaseConfirmRs;
    const confirmRsGate = new Promise((resolve) => { releaseConfirmRs = resolve; });
    let confirmRsEntered;
    const confirmRsStarted = new Promise((resolve) => { confirmRsEntered = resolve; });

    const pr = {
      id: 'PR_42', number: 42, title: 'Auth race ruleset', url: 'https://github.com/octo/repo/pull/42',
      state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: 'feat/rs-race',
      mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    };

    const rt = createPrRuntime({
      now: () => now,
      BroadcastChannel: TrackingChannel,
      async github(request) {
        if (request.method === 'PUT' && request.url.endsWith('/merge')) {
          mergeWrites.push(JSON.parse(request.body));
          return jsonResponse({ merged: true });
        }
        if (request.url.endsWith('/rulesets/26112310')) {
          rulesetCount += 1;
          if (rulesetCount === 3) {
            confirmRsEntered();
            await confirmRsGate;
          }
          return { ok: true, status: 200, headers: { etag: '"rs-a"' }, body: JSON.stringify({ id: 26112310, current_user_can_bypass: 'always' }) };
        }
        const { query } = JSON.parse(request.body);
        if (query.includes('viewerDefaultMergeMethod')) {
          return jsonResponse({
            data: {
              viewer: { id: 'VIEWER_alice', login: 'alice' },
              repository: {
                id: 'REPO_octo', viewerPermission: 'ADMIN', viewerDefaultMergeMethod: 'SQUASH',
                mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
                pullRequest: {
                  ...pr,
                  baseRef: { name: 'main', branchProtectionRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [{ type: 'UPDATE', repositoryRuleset: { databaseId: 26112310 } }] } },
                },
              },
            },
          });
        }
        return jsonResponse({ data: { repository: { pullRequest: pr } } });
      },
    });

    const cardId = (await rt.tool({ repo: 'octo/repo', pr: 42 })).reply.result.card_id;
    await rt.click(cardId, 'pr:merge');
    const confirmPromise = rt.click(cardId, 'pr:merge-confirm:1');
    await confirmRsStarted;
    channel.onmessage({ data: { type: 'auth-changed' } });
    releaseConfirmRs();
    await confirmPromise;

    assert.equal(mergeWrites.length, 0, 'stale Alice ruleset bypass after auth-changed must never execute PUT /merge');
    assert.ok(visibleText(rt.lastCard(cardId).html).includes(zhCopy.prMergeChanged));
  }

  // Scenario B: auth-changed / /user switch arrives while resolveFreshMergeActor is in flight -> MUST NOT persist stale actor alice.
  {
    const syncCalls = [];
    const { hostApi } = followScheduler();
    const baseNodeRequest = hostApi.node.request;
    hostApi.node.request = async (req) => {
      if (req.method === 'syncAutoMergePolicy') {
        syncCalls.push(req.params);
        return { ok: true, result: { ok: true } };
      }
      return baseNodeRequest(req);
    };

    let mergeCalls = 0;
    let releaseActorMerge;
    const actorMergeGate = new Promise((resolve) => { releaseActorMerge = resolve; });
    let actorMergeEntered;
    const actorMergeStarted = new Promise((resolve) => { actorMergeEntered = resolve; });

    const pr = {
      id: 'PR_42', number: 42, title: 'Actor race', url: 'https://github.com/octo/repo/pull/42',
      state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: 'feat/actor-race',
      mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    };

    const rt = createPrRuntime({
      now: () => now,
      hostApi,
      BroadcastChannel: TrackingChannel,
      kv: { prCard: { autoFollow: true } },
      async github(request) {
        if (request.url === 'https://api.github.com/user') {
          return jsonResponse({ node_id: 'VIEWER_bob', login: 'bob' });
        }
        const { query } = JSON.parse(request.body);
        if (query.trim() === 'query{viewer{login}}') {
          return jsonResponse({ data: { viewer: { login: 'alice' } } });
        }
        if (query.includes('viewerDefaultMergeMethod')) {
          mergeCalls += 1;
          if (mergeCalls === 2) {
            actorMergeEntered();
            await actorMergeGate;
          }
          return jsonResponse({
            data: {
              viewer: { id: 'VIEWER_alice', login: 'alice' },
              repository: {
                id: 'REPO_octo', viewerPermission: 'ADMIN', viewerDefaultMergeMethod: 'SQUASH',
                mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
                pullRequest: { ...pr, baseRef: { name: 'main', branchProtectionRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [] } } },
              },
            },
          });
        }
        return jsonResponse({ data: { repository: { pullRequest: pr } } });
      },
    });

    const cardId = (await rt.tool({ repo: 'octo/repo', pr: 42, published: true })).reply.result.card_id;
    await rt.click(cardId, 'prui:settings');
    await rt.click(cardId, 'prset:scope:repo');

    const enablePromise = rt.click(cardId, 'prset:readyAction:merge');
    await actorMergeStarted;
    // Concurrent /user call observes Bob (bumping authCacheGen) while Alice's PR_MERGE_QUERY is still in flight.
    await rt.tool({ name: 'get_current_user', args: {} }, 'call_tool');
    releaseActorMerge();
    await enablePromise;

    assert.equal(syncCalls.length, 0, 'in-flight auth switch during resolveFreshMergeActor must fail closed instead of writing actor: alice');
    assert.ok(visibleText(rt.lastCard(cardId).html).includes(zhCopy.prAutoMergeActorUnknown));

    // Scenario C: fetchViewerLogin fallback during draft/ask authorization also fails closed on in-flight auth-changed.
    let releaseViewerLogin;
    const viewerLoginGate = new Promise((resolve) => { releaseViewerLogin = resolve; });
    let viewerLoginEntered;
    const viewerLoginStarted = new Promise((resolve) => { viewerLoginEntered = resolve; });
    rt.setGithub(async (request) => {
      const { query } = JSON.parse(request.body);
      if (query.trim() === 'query{viewer{login}}') {
        viewerLoginEntered();
        await viewerLoginGate;
        return jsonResponse({ data: { viewer: { login: 'alice' } } });
      }
      return jsonResponse({ data: { repository: { pullRequest: pr } } });
    });
    const askRes = await rt.tool({ repo: 'octo/repo', head: 'feat/ask-race', base: 'main', session_context: { session_id: 's-ask-race' } });
    const askId = askRes.reply.result.card_id;
    await rt.click(askId, 'prui:settings', { sessionId: 's-ask-race' });
    const askEnablePromise = rt.click(askId, 'prset:readyAction:merge', { sessionId: 's-ask-race' });
    await viewerLoginStarted;
    channel.onmessage({ data: { type: 'auth-changed' } });
    releaseViewerLogin();
    await askEnablePromise;
    assert.equal(JSON.parse(rt.files.get(`pr-cards/${askId}.json`)).overrides?.autoMerge, undefined, 'in-flight auth-changed during fetchViewerLogin must fail closed');

    // Scenario D: pendingPublish promotion fails closed if auth-changed fires while publish fetchPrStatus is in flight.
    let promoteMergeCount = 0;
    let releasePromoteMerge;
    const promoteMergeGate = new Promise((resolve) => { releasePromoteMerge = resolve; });
    let promoteMergeEntered;
    const promoteMergeStarted = new Promise((resolve) => { promoteMergeEntered = resolve; });
    rt.setGithub(async (request) => {
      const { query } = JSON.parse(request.body);
      if (query.trim() === 'query{viewer{login}}') {
        return jsonResponse({ data: { viewer: { login: 'alice' } } });
      }
      if (query.includes('viewerDefaultMergeMethod')) {
        promoteMergeCount += 1;
        if (promoteMergeCount === 1) {
          promoteMergeEntered();
          await promoteMergeGate;
        }
        return jsonResponse({
          data: {
            viewer: { id: 'VIEWER_alice', login: 'alice' },
            repository: {
              id: 'REPO_octo', viewerPermission: 'ADMIN', viewerDefaultMergeMethod: 'SQUASH',
              mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
              pullRequest: { ...pr, number: 43, id: 'PR_43', baseRef: { name: 'main', branchProtectionRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [] } } },
            },
          },
        });
      }
      return jsonResponse({ data: { repository: { pullRequest: { ...pr, number: 43, id: 'PR_43' } } } });
    });
    await rt.click(askId, 'prset:readyAction:merge', { sessionId: 's-ask-race' });
    assert.equal(JSON.parse(rt.files.get(`pr-cards/${askId}.json`)).overrides?.autoMerge?.pendingPublish, true);
    const publishPromise = rt.tool({ card_id: askId, pr: 43, published: true, session_context: { session_id: 's-ask-race' } });
    await promoteMergeStarted;
    channel.onmessage({ data: { type: 'auth-changed' } });
    releasePromoteMerge();
    const pub43 = await publishPromise;
    assert.equal(syncCalls.some((c) => c.op === 'set-pr' && c.number === 43), false, 'in-flight auth-changed during pendingPublish promotion must not persist set-pr');
    assert.equal(pub43.reply.result.follow_state, 'active', 'normal follow-up must stay active when in-flight auth-changed blocks pendingPublish promotion');
    assert.ok(visibleText(rt.lastCard(askId).html).includes(zhCopy.prAutoMergeReconfirm), 'in-flight auth-changed must prompt re-confirmation');
    assert.equal(JSON.parse(rt.files.get(`pr-cards/${askId}.json`)).overrides?.autoMerge, undefined, 'in-flight auth-changed must clear stale pendingPublish grant');

    // Scenario E: microtask-boundary auth-changed at every async hop between PR_MERGE_QUERY resolution and syncCardAutoMergePolicy.
    let authChangedFired = false;
    const origNodeReq = hostApi.node.request;
    hostApi.node.request = async (req) => {
      if (req.method === 'syncAutoMergePolicy' && authChangedFired) {
        throw new Error('syncAutoMergePolicy invoked after auth-changed had already fired');
      }
      return origNodeReq(req);
    };
    let blockedHops = 0;
    for (let hop = 0; hop <= 12; hop += 1) {
      authChangedFired = false;
      const beforeSync = syncCalls.length;
      let mergeCallInHop = 0;
      const fireAfterHops = (n) => {
        if (n <= 0) {
          authChangedFired = true;
          channel.onmessage({ data: { type: 'auth-changed' } });
          return;
        }
        Promise.resolve().then(() => fireAfterHops(n - 1));
      };
      rt.setGithub(async (request) => {
        const { query } = JSON.parse(request.body);
        if (query.trim() === 'query{viewer{login}}') {
          return jsonResponse({ data: { viewer: { login: 'alice' } } });
        }
        if (query.includes('viewerDefaultMergeMethod')) {
          mergeCallInHop += 1;
          if (mergeCallInHop === 1) {
            Promise.resolve().then(() => fireAfterHops(hop));
          }
          return jsonResponse({
            data: {
              viewer: { id: 'VIEWER_alice', login: 'alice' },
              repository: {
                id: 'REPO_octo', viewerPermission: 'ADMIN', viewerDefaultMergeMethod: 'SQUASH',
                mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
                pullRequest: { ...pr, baseRef: { name: 'main', branchProtectionRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [] } } },
              },
            },
          });
        }
        return jsonResponse({ data: { repository: { pullRequest: pr } } });
      });
      await rt.click(cardId, 'prset:readyAction:merge');
      if (syncCalls.length === beforeSync) {
        blockedHops += 1;
      } else {
        // Post-sync hop succeeded before auth-changed fired; reset back to notify for any remaining hops.
        authChangedFired = false;
        await rt.click(cardId, 'prset:readyAction:notify');
      }
    }
    assert.ok(blockedHops >= 8, `expected auth-changed to fail closed across every intermediate async hop (blocked ${blockedHops})`);
  }
});

test('freshMergePolicy respects repoCacheGen against concurrent merge 405 invalidation and etagCache enforces monotonic seq ordering', async () => {
  let now = 1_760_000_000_000;

  // 1) Concurrent pr:merge (freshMergePolicy) vs call_tool merge_pull_request 405 invalidation must not resurrect eligible cache.
  {
    let branchLocked = false;
    let mergeQueryCount = 0;
    let releaseFreshMerge;
    const freshMergeGate = new Promise((resolve) => { releaseFreshMerge = resolve; });
    let freshMergeEntered;
    const freshMergeStarted = new Promise((resolve) => { freshMergeEntered = resolve; });

    const pr = {
      id: 'PR_42', number: 42, title: '405 race', url: 'https://github.com/octo/repo/pull/42',
      state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: 'feat/405',
      mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    };

    const rt = createPrRuntime({
      now: () => now,
      async github(request) {
        if (request.method === 'PUT' && request.url.endsWith('/merge')) {
          return jsonResponse({ message: 'Pull Request is not mergeable' }, 405);
        }
        const { query } = JSON.parse(request.body);
        if (query.includes('viewerDefaultMergeMethod')) {
          mergeQueryCount += 1;
          if (mergeQueryCount === 2) {
            freshMergeEntered();
            await freshMergeGate;
            // Delayed response from before the branch lock returns eligible!
            return jsonResponse({
              data: {
                viewer: { id: 'VIEWER_alice', login: 'alice' },
                repository: {
                  id: 'REPO_octo', viewerPermission: 'ADMIN', viewerDefaultMergeMethod: 'SQUASH',
                  mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
                  pullRequest: { ...pr, baseRef: { name: 'main', branchProtectionRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [] } } },
                },
              },
            });
          }
          return jsonResponse({
            data: {
              viewer: { id: 'VIEWER_alice', login: 'alice' },
              repository: {
                id: 'REPO_octo', viewerPermission: 'ADMIN', viewerDefaultMergeMethod: 'SQUASH',
                mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
                pullRequest: {
                  ...pr,
                  baseRef: {
                    name: 'main',
                    branchProtectionRule: branchLocked ? { restrictsPushes: false, lockBranch: true } : null,
                    rules: { pageInfo: { hasNextPage: false }, nodes: [] },
                  },
                },
              },
            },
          });
        }
        return jsonResponse({ data: { repository: { pullRequest: { ...pr, mergeStateStatus: branchLocked ? 'BLOCKED' : 'CLEAN' } } } });
      },
    });

    const cardId = (await rt.tool({ repo: 'octo/repo', pr: 42 })).reply.result.card_id; // mergeQuery #1
    const clickPromise = rt.click(cardId, 'pr:merge'); // mergeQuery #2 (freshMergePolicy: true)
    await freshMergeStarted;

    // Lock branch and trigger HTTP 405 via merge_pull_request -> invalidates repo merge caches & bumps repoCacheGen!
    branchLocked = true;
    await rt.tool({ name: 'merge_pull_request', args: { owner: 'octo', repo: 'repo', pr_number: 42 } }, 'call_tool');

    // Release delayed pre-lock fresh response; it must NOT repopulate prMergePolicyCache with eligible!
    releaseFreshMerge();
    await clickPromise;
    assert.equal(rt.context.prMergePolicyCache.has('octo/repo\0main'), false, 'freshMergePolicy started before 405 invalidation must not repopulate policy cache');

    // Next passive pr_card must observe locked branch (not cached eligible).
    await rt.tool({ card_id: cardId });
    assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-action="pr:merge"/);
    assert.doesNotMatch(rt.lastCard(cardId).html, /data-ghost-pr-merge-ready=/);

    // Same repoCacheGen guard holds for freshMergePolicy ruleset bypass lookups.
    let releaseFreshRs;
    const freshRsGate = new Promise((resolve) => { releaseFreshRs = resolve; });
    let freshRsEntered;
    const freshRsStarted = new Promise((resolve) => { freshRsEntered = resolve; });
    rt.setGithub(async (request) => {
      if (request.url.endsWith('/rulesets/99')) {
        freshRsEntered();
        await freshRsGate;
        return { ok: true, status: 200, headers: { etag: '"rs-99"' }, body: JSON.stringify({ id: 99, current_user_can_bypass: 'always' }) };
      }
      return jsonResponse({}, 500);
    });
    const pFreshRs = rt.context.canBypassSingleUpdateRuleset({ owner: 'octo', name: 'repo' }, 99, 'rs-fresh', true);
    await freshRsStarted;
    rt.context.invalidateRepoMergeCaches('octo/repo');
    releaseFreshRs();
    await pFreshRs;
    assert.equal(rt.context.prRulesetBypassCache.has('octo/repo\u000099'), false, 'fresh ruleset lookup started before repo invalidation must not repopulate bypass cache');
  }

  // 2) Delayed older ruleset response ('always') must not overwrite newer fresh etagCache ('never') and resurrect it on 304 after 61s.
  {
    let rulesetCalls = 0;
    let releaseOldRs;
    const oldRsGate = new Promise((resolve) => { releaseOldRs = resolve; });
    let oldRsEntered;
    const oldRsStarted = new Promise((resolve) => { oldRsEntered = resolve; });

    const pr = {
      id: 'PR_42', number: 42, title: 'ETag seq race', url: 'https://github.com/octo/repo/pull/42',
      state: 'OPEN', isDraft: false, merged: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
      headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: 'feat/etag-seq',
      mergeQueue: null, mergeQueueEntry: null, reviewDecision: 'APPROVED',
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
      reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    };

    const rt = createPrRuntime({
      now: () => now,
      async github(request) {
        if (request.url === 'https://api.github.com/repos/octo/repo/rulesets/26112310') {
          rulesetCalls += 1;
          if (rulesetCalls === 1) {
            oldRsEntered();
            await oldRsGate;
            return { ok: true, status: 200, headers: { etag: '"rs-old"' }, body: JSON.stringify({ id: 26112310, current_user_can_bypass: 'always' }) };
          }
          if (request.headers['If-None-Match'] === '"rs-new"') {
            return { ok: true, status: 304, headers: { etag: '"rs-new"' }, body: '' };
          }
          return { ok: true, status: 200, headers: { etag: '"rs-new"' }, body: JSON.stringify({ id: 26112310, current_user_can_bypass: 'never' }) };
        }
        const { query } = JSON.parse(request.body);
        if (query.includes('viewerDefaultMergeMethod')) {
          return jsonResponse({
            data: {
              viewer: { id: 'VIEWER_alice', login: 'alice' },
              repository: {
                id: 'REPO_octo', viewerPermission: 'ADMIN', viewerDefaultMergeMethod: 'SQUASH',
                mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
                pullRequest: {
                  ...pr,
                  baseRef: { name: 'main', branchProtectionRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [{ type: 'UPDATE', repositoryRuleset: { databaseId: 26112310 } }] } },
                },
              },
            },
          });
        }
        return jsonResponse({ data: { repository: { pullRequest: pr } } });
      },
    });

    const pSlow = rt.context.fetchPrStatus('octo/repo', 42, 'slow-etag');
    await oldRsStarted;
    const freshRes = await rt.context.fetchPrStatus('octo/repo', 42, 'fresh-etag', { freshMergePolicy: true });
    assert.equal(freshRes.pr.mergeEligible, false);

    releaseOldRs();
    await pSlow;
    const cachedEtag = rt.context.etagCache.get('https://api.github.com/repos/octo/repo/rulesets/26112310');
    assert.equal(cachedEtag?.etag, '"rs-new"', 'delayed older ruleset response must not overwrite newer etagCache entry');
    assert.equal(cachedEtag?.data?.current_user_can_bypass, 'never');

    // After 60s negative TTL expires, 304 revalidation must keep 'never' (never resurrect 'always').
    now += 61_000;
    const afterTtl = await rt.context.fetchPrStatus('octo/repo', 42, 'after-ttl');
    assert.equal(afterTtl.pr.mergeEligible, false, '304 revalidation after 61s must not resurrect overwritten always body');
  }
});

test('PR wake rule updates only the verified hook and keeps the schedule identity and status', async () => {
  const { hostApi, calls, rows, createAttempts, updateAttempts } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
  const id = opened.reply.result.card_id;
  assert.equal(opened.reply.result.follow_state, 'active');
  assert.match(rows.get('sch-1').preRunHook.command, /\/pull\/42$/);
  const defaultCommand = rows.get('sch-1').preRunHook.command;
  const original = JSON.parse(JSON.stringify(rows.get('sch-1')));
  const changed = await rt.tool({ card_id: id, follow_rule: 'author_replies' });
  assert.equal(changed.reply.result.follow_rule, 'author_replies');
  assert.equal(changed.reply.result.follow_state, 'active');
  assert.match(rt.lastCard(id).html, /作者回复或被 @/);
  assert.equal(rows.size, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(rows.get('sch-1'))), { ...original, updatedAt: original.updatedAt + 1, preRunHook: {
    ...original.preRunHook, command: defaultCommand + ' --rule author_replies',
  } });
  await rt.tool({ card_id: id, follow_rule: 'author_replies' });
  assert.equal(updateAttempts.length, 1, 'same preset is a no-op');
  await rt.click(id, 'pr:stop');
  assert.equal(rows.get('sch-1').status, 'paused', 'the open card pauses the rule-bearing schedule');
  const paused = await rt.tool({ card_id: id, follow_rule: 'final' });
  assert.equal(paused.reply.result.follow_rule, 'final');
  assert.equal(paused.reply.result.follow_state, 'paused');
  assert.equal(rows.get('sch-1').status, 'paused');
  await rt.tool({ card_id: id, follow_rule: 'default' });
  assert.equal(rows.size, 1);
  assert.equal(createAttempts.length, 1);
  assert.equal(calls.includes('schedule_delete'), false);
  const restored = rows.get('sch-1');
  assert.equal(restored.preRunHook.command, defaultCommand);
  rows.get('sch-1').status = 'active';

  // Keep recognizing pre-upgrade explicit-default hooks without rewriting them.
  rows.get('sch-1').preRunHook.command += ' --rule default';
  const viewed = await rt.tool({ card_id: id });
  assert.equal(viewed.reply.result.follow_state, 'active');
  assert.equal(viewed.reply.result.follow_rule, 'default');
  assert.match(rows.get('sch-1').preRunHook.command, /--rule default$/);

  const fresh = followScheduler();
  const freshRt = createPrRuntime({ github: prGraphql(), hostApi: fresh.hostApi, kv: { prCard: { autoFollow: true } } });
  await freshRt.tool({ repo: 'octo/repo', pr: 42, published: true, follow_rule: 'default' });
  assert.equal(fresh.rows.get('sch-1').preRunHook.command, defaultCommand);
});

test('PR wake rule recognizes locally bound custom rules, but never replaces edited schedules', async () => {
  const { hostApi, calls, rows } = followScheduler({ platform: 'darwin', ruleIssue: 'rule-failed' });
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const start = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, follow_rule: 'custom' });
  const id = start.reply.result.card_id;
  assert.equal(start.reply.result.follow_rule_issue, 'rule-failed');
  assert.match(rt.lastCard(id).html, /规则脚本未能完成检查/);
  rows.get('sch-1').preRunHook.command += ' --rule-file "/home/demo/.config/cindy/pr-rules/example rule.cjs"';
  const verified = await rt.tool({ card_id: id });
  assert.equal(verified.reply.result.follow_state, 'active');
  assert.equal(verified.reply.result.follow_rule, 'custom');
  const change = await rt.tool({ card_id: id, follow_rule: 'final' });
  assert.match(change.reply.message, /自动化设置中修改规则/);
  assert.equal(calls.includes('schedule_delete'), false);
  assert.equal(rows.size, 1);
});

test('PR card refresh reads a custom hook failure from the gate’s default state directory', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'cindy-pr-default-state-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, USERPROFILE: home, CINDY_PR_TRACE: '0' };
  delete env.CINDY_PR_STATE_DIR;
  const rule = join(home, '.config', 'cindy', 'pr-rules', 'failure.cjs');
  mkdirSync(join(home, '.config', 'cindy', 'pr-rules'), { recursive: true });
  writeFileSync(rule, 'process.exit(1);');
  const snapshot = join(home, 'snapshot.mjs');
  const now = new Date().toISOString();
  writeFileSync(snapshot, 'console.log(' + JSON.stringify(JSON.stringify({
    repo: 'octo/repo', number: 42, author: 'pr-author', viewer: 'reviewer', state: 'OPEN',
    latestCommitOid: 'a'.repeat(40), verdict: 'READY', mergeable: true, mergeStateStatus: 'CLEAN',
    checks: [], comments: [{ id: 'c1', author: 'pr-author', body: 'Reply', createdAt: now, updatedAt: now }],
    reviews: [], reviewThreads: { nodes: [] }, gate: {}, blockers: [],
  })) + ');');
  const { hostApi, rows } = followScheduler({ platform: 'darwin' });
  const mockRequest = hostApi.node.request;
  hostApi.node.request = async request => {
    if (request.method !== 'readPrRuleIssue') return mockRequest(request);
    const worker = fileURLToPath(new URL('../cindy-github/node/follow.cjs', import.meta.url));
    const proc = spawnSync(process.execPath, [worker], {
      env, encoding: 'utf8', input: JSON.stringify({ id: 1, ...request }) + '\n',
    });
    assert.equal(proc.status, 0, proc.stderr || String(proc.error));
    const receipt = JSON.parse(proc.stdout);
    assert.equal(receipt.error, undefined);
    return { ok: true, result: receipt.result };
  };
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, follow_rule: 'custom' });
  assert.equal(opened.reply.result.follow_state, 'active');
  assert.equal(opened.reply.result.follow_rule_issue, undefined);
  const [schedule] = rows.values();
  const gate = fileURLToPath(new URL('../cindy-github/skills/pr/scripts/pr-heartbeat-gate.mjs', import.meta.url));
  const proc = spawnSync(process.execPath, [gate, PR42, '--snapshot', snapshot,
    '--rule', 'custom', '--rule-file', rule, '--no-pacing', '--json'], {
    env, encoding: 'utf8', input: JSON.stringify({ event: 'schedule-pre-run', scheduleId: schedule.id }),
  });
  assert.equal(proc.status, 2, proc.stderr || proc.stdout);
  assert.equal(JSON.parse(proc.stdout).reason, 'rule-failed');
  const state = JSON.parse(readFileSync(join(home, '.cache', 'cindy-pr', 'octo__repo-42.json'), 'utf8'));
  assert.equal(state.followStartId, schedule.id);
  assert.equal(state.ruleIssue, 'rule-failed');
  const refreshed = await rt.tool({ card_id: opened.reply.result.card_id });
  assert.equal(refreshed.reply.result.follow_rule_issue, 'rule-failed');
  assert.match(rt.lastCard(opened.reply.result.card_id).html, /var\(--error-fg,#d93025\)[^>]*>规则脚本未能完成检查/);
});

test('PR wake rule distinguishes a custom hook from a different owning task', async () => {
  const { hostApi, rows } = followScheduler();
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const id = (await rt.tool({ repo: 'octo/repo', pr: 42, published: true })).reply.result.card_id;
  const row = rows.get('sch-1');
  row.preRunHook.command = 'node "/home/demo/repo/local.cjs" https://github.com/octo/repo/pull/42';
  const broken = await rt.tool({ card_id: id });
  assert.equal(broken.reply.result.follow_state, 'unverified');
  assert.match(rt.lastCard(id).html, /var\(--text-secondary\)[^>]*>这条跟进使用自定义检查/);
  assert.doesNotMatch(rt.lastCard(id).html, new RegExp(zhCopy.prOwnershipUnknown));
  row.targetSessionId = 'other-task';
  const foreign = await rt.tool({ card_id: id });
  assert.equal(foreign.reply.result.follow_state, 'unverified');
  assert.match(rt.lastCard(id).html, /var\(--error-fg,#d93025\)[^>]*>[^<]*sch-1）属于别的任务/);
  assert.doesNotMatch(rt.lastCard(id).html, /使用自定义检查/);
});

test('PR wake rule refuses author-only when local gh is the PR author, and does not start a follow from a preference alone', async () => {
  const me = followScheduler({ viewer: 'PR-AUTHOR' });
  const rt = createPrRuntime({ github: prGraphql(), hostApi: me.hostApi });
  const denied = await rt.tool({ repo: 'octo/repo', pr: 42, follow_rule: 'author_replies' });
  assert.match(denied.reply.message, /GitHub 登录账号就是 PR 作者/);
  const shown = await rt.tool({ repo: 'octo/repo', pr: 42, follow_rule: 'final' });
  assert.equal(shown.reply.result.follow_rule, 'final');
  assert.equal(me.rows.size, 0);
  assert.equal(me.calls.includes('schedule_create'), false);
});

test('a default PR follow stays active on a routine refresh when the skill directory is temporarily unreadable', async () => {
  let offline = false;
  const { hostApi } = followScheduler({ failDir: () => offline });
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true });
  offline = true;
  const refreshed = await rt.tool({ card_id: opened.callId });
  assert.equal(refreshed.reply.result.follow_state, 'active');
  assert.doesNotMatch(rt.lastCard(opened.callId).html, /skill directory temporarily unavailable/);
});

test('a same-task custom PR check is shown neutrally, without claiming or starting another schedule', async () => {
  const { hostApi, rows, calls } = followScheduler();
  const url = 'https://github.com/octo/repo/pull/42';
  const row = { id: 'external-check', recurring: true, targetSessionId: 's1', status: 'active',
    prTrigger: { url, change: 'any' }, preRunHook: { command: 'node "/tmp/own-check.cjs"', timeoutMs: 1000 } };
  rows.set(row.id, row);
  const rt = createPrRuntime({ github: prGraphql(), hostApi });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42 });
  assert.equal(opened.reply.result.follow_state, 'unverified');
  const card = JSON.parse(rt.files.get(`pr-cards/${opened.callId}.json`));
  assert.equal(card.following, false);
  assert.ok(!card.scheduleId, 'not claimed');
  const html = rt.lastCard(opened.callId).html;
  assert.match(html, /var\(--text-secondary\)[^>]*>这条跟进使用自定义检查[^<]*external-check/);
  assert.doesNotMatch(html, /未能确认后台跟进状态|data-ghost-pr-status=|data-ghost-action="pr:follow"/);
  for (const action of ['pr:follow', 'pr:stop']) await rt.click(opened.callId, action);
  assert.equal(rt.agentRuns.length, 0);
  assert.deepEqual(rows.get(row.id), row);
  assert.ok(!calls.some(name => ['schedule_create', 'schedule_pause', 'schedule_delete'].includes(name)));
});

test('a partial PR reply window is surfaced separately from script errors', async () => {
  const { hostApi } = followScheduler({ ruleIssue: 'snapshot-truncated' });
  const rt = createPrRuntime({ github: prGraphql(), hostApi, kv: { prCard: { autoFollow: true } } });
  const opened = await rt.tool({ repo: 'octo/repo', pr: 42, published: true, follow_rule: 'author_replies' });
  assert.equal(opened.reply.result.follow_rule_issue, 'snapshot-truncated');
  assert.match(rt.lastCard(opened.callId).html, /部分行内回复读不到/);
  assert.doesNotMatch(rt.lastCard(opened.callId).html, /规则脚本未能完成检查/);
});

function gatedPrCreates({ create, fetchPr, settings, ...options } = {}) {
  const scheduler = followScheduler({ supportsDedicatedSession: true });
  const call = scheduler.hostApi.host.call;
  const stats = { requests: [], bytes: 0, peakHttp: 0, peakCreates: 0, creates: [] };
  let http = 0;
  let creating = 0;
  scheduler.hostApi.host.call = async (server, tool, args) => {
    const send = () => call(server, tool, args);
    if (tool !== 'schedule_create') return send();
    const number = Number(args.prTrigger.url.split('/').at(-1));
    stats.creates.push(number);
    stats.peakCreates = Math.max(stats.peakCreates, ++creating);
    try { return await create(number, send, args); }
    finally { creating--; }
  };
  const rt = createPrRuntime({
    ...options,
    hostApi: scheduler.hostApi,
    kv: { prCard: { autoFollow: true, ...settings } },
    async github(request) {
      const { owner, name, number } = JSON.parse(request.body).variables;
      stats.requests.push(number);
      stats.peakHttp = Math.max(stats.peakHttp, ++http);
      try {
        if (fetchPr) await fetchPr(number);
        const response = prGraphql({ owner, repo: name, number })(request);
        stats.bytes += Buffer.byteLength(response.body);
        return response;
      } finally { http--; }
    },
  });
  const card = (pr, session = 's' + pr, extra = {}) => rt.tool({
    repo: 'octo/repo', pr, session_context: { session_id: session }, ...extra,
  });
  return { rt, stats, scheduler, card };
}

test('pr_card drains independent PRs during schedule_create without extra GitHub traffic or a premature receipt', async (t) => {
  const gate = deferred();
  let now = 1_800_000_000_000;
  const starts = [];
  const { card, stats, scheduler } = gatedPrCreates({
    now: () => now,
    async create(_, send) { await gate.promise; return send(); },
    fetchPr() { starts.push(now); },
  });
  const completed = [];
  const first = card(101, 'a', { published: true }).then(r => { completed.push(101); return r; });
  await flushAsync();
  assert.deepEqual(stats.creates, [101]);
  const start = now;
  const others = [102, 103, 104].map(n => card(n).then(r => { completed.push(n); return r; }));
  let before;
  try {
    await flushAsync();
    before = [...completed];
    now += 60_000; // Advance the simulated clock only for work still stuck behind the host.
  } finally {
    gate.resolve();
    await Promise.all([first, ...others]);
  }
  const waits = starts.slice(1).map(ms => ms - start);
  t.diagnostic(JSON.stringify({ before, waits, ...stats }));
  assert.deepEqual(before, [102, 103, 104]);
  assert.deepEqual(waits, [0, 0, 0]);
  assert.equal((await first).reply.result.follow_state, 'active');
  for (const other of others) assert.equal((await other).reply.result.stage, 'open');
  assert.deepEqual(stats.requests, [101, 102, 103, 104]);
  assert.equal(stats.bytes, stats.requests.reduce((sum, number) => sum + Buffer.byteLength(
    prGraphql({ number })({ url: 'https://api.github.com/graphql', body: JSON.stringify({ variables: { owner: 'octo', name: 'repo', number } }) }).body
  ), 0));
  assert.equal(stats.peakHttp, 1);
  assert.deepEqual(stats.creates, [101]);
  assert.equal(scheduler.rows.size, 1);
});

test('pr_card bounds pending creates, resumes either receipt first and fences later settings writes', async () => {
  for (const first of [1, 2]) {
    const gates = { 1: deferred(), 2: deferred() };
    const { card, rt, stats, scheduler } = gatedPrCreates({
      async create(n, send) {
        const result = await send();
        await gates[n].promise;
        if (n === 1) throw new Error('lost receipt');
        return result;
      },
    });
    const done = [];
    const tasks = [1, 2, 3].map(n => card(n, 's' + n, { published: n !== 3 }).then(r => { done.push(n); return r; }));
    const read = rt.tool({}, 'pr_follow_settings');
    const write = rt.tool({ auto_follow: false }, 'set_pr_follow_settings');
    const after = card(4, 's4', { published: true });
    try {
      await flushAsync();
      assert.deepEqual([...stats.creates], [1, 2]);
      assert.deepEqual([...stats.requests], [1, 2]);
      assert.equal((await read).reply.result.settings.auto_follow, true);
      gates[first].resolve();
      await flushAsync();
      assert.deepEqual(done, [first, 3]);
      assert.equal(rt.kv.prCard.autoFollow, true);
    } finally {
      gates[1].resolve();
      gates[2].resolve();
      await Promise.all([...tasks, read, write, after]);
    }
    assert.equal((await after).reply.result.settings.auto_follow, false);
    for (const p of tasks.slice(0, 2)) assert.equal((await p).reply.result.follow_state, 'active');
    assert.equal(stats.peakCreates, 2);
    assert.equal(stats.peakHttp, 1);
    assert.deepEqual(stats.creates, [1, 2]);
    assert.equal(scheduler.rows.size, 2);
  }
});

test('pr_card holds conflicts and later cards behind a pending create, including aliases and hidden owners', async () => {
  for (const conflict of ['same PR', 'same session', 'alias', 'peer', 'truncated', 'click', 'dedicated']) {
    const gate = deferred();
    const { card, rt, stats, scheduler } = gatedPrCreates({
      listTruncated: conflict === 'truncated',
      settings: { independentFollow: conflict === 'dedicated' },
      async create(_, send) { await gate.promise; return send(); },
    });
    const ask = await rt.tool({ repo: 'octo/repo', head: 'feature' });
    const alias = await rt.tool({ card_id: ask.callId, to_latest: true });
    if (conflict === 'peer') await card(12, 's1');
    stats.requests.length = 0;
    const a = card(11, 's1', { card_id: alias.callId, published: true });
    await flushAsync();
    const b = conflict === 'click' ? rt.click(alias.callId, 'pr:refresh', { clickId: 'pending-click' })
      : conflict === 'same PR' ? card('https://github.com/OCTO/Repo/pull/011', 's2', { published: true })
      : conflict === 'same session' ? card(12, 's1')
      : conflict === 'alias' ? rt.tool({ card_id: alias.callId, renamed: true })
      : card(12, 's2');
    const tail = card(13);
    try {
      await flushAsync();
      assert.deepEqual(stats.creates, [11], conflict);
      assert.deepEqual([...stats.requests], [11], conflict);
      assert.equal(rt.sent.some(m => m.clickId === 'pending-click'), false);
    } finally {
      gate.resolve();
      await Promise.all([a, b, tail]);
    }
    assert.equal((await a).reply.result.follow_state, 'active', conflict);
    assert.equal((await tail).reply.result.stage, 'open');
    assert.equal(scheduler.rows.size, 1);
    if (conflict === 'same PR') assert.equal((await b).reply.result.disposition, 'existing_task');
    if (conflict === 'alias') assert.equal(JSON.parse(rt.files.get(`pr-cards/${ask.callId}.json`)).renamed, true);
    if (conflict === 'click') assert.ok(rt.sent.some(m => m.clickId === 'pending-click' && m.status === 'done'));
  }
});

test('pr_card protects the parked record and its anchor through pruning and reports a rejected create once', async () => {
  const gate = deferred();
  const { card, rt, stats } = gatedPrCreates({
    realStatMeta: true,
    async create() { await gate.promise; throw new Error('scheduler unavailable'); },
  });
  const ask = await rt.tool({ repo: 'octo/repo', head: 'feature' });
  const alias = await rt.tool({ card_id: ask.callId, to_latest: true });
  const a = card(11, 's1', { card_id: alias.callId, published: true });
  await flushAsync();
  for (let i = 0; i < 1000; i++) {
    rt.files.set(`pr-cards/old-${i}.json`, JSON.stringify({ id: 'old-' + i, repo: 'o/r', stage: 'open', pr: { number: i + 1 } }));
  }
  const b = card(12);
  try {
    await flushAsync();
    assert.ok(rt.files.size <= 1000);
    assert.equal(JSON.parse(rt.files.get(`pr-cards/${ask.callId}.json`)).scheduleAction, 'start');
    assert.equal(JSON.parse(rt.files.get(`pr-cards/${alias.callId}.json`)).alias, ask.callId);
  } finally {
    gate.resolve();
    await Promise.all([a, b]);
  }
  assert.equal((await a).reply.result.follow_state, 'failed');
  assert.equal((await b).reply.result.stage, 'open');
  assert.deepEqual(stats.creates, [11]);
});

test('pr_card resumes before settings writes and only runs a validated model fallback after reacquiring the card slot', async () => {
  const first = deferred(), fallback = deferred(), http = deferred();
  const { card, rt, stats, scheduler } = gatedPrCreates({
    settings: { followModel: { route: { agentKind: 'codex', providerId: 'openai-sub', model: 'gpt-6.2-sol', effort: 'high', fastMode: false, modelGroup: 'pr-follow' }, label: 'PR' } },
    async fetchPr(n) { if (n === 12) await http.promise; },
    async create(_, send, args) {
      if (args.modelGroup) {
        await first.promise;
        const error = { ok: false, errorCode: 'INVALID_ARGS', data: { validation_errors: [{ code: 'unrecognized_keys', keys: ['modelGroup'], path: [], message: 'Invalid input' }] } };
        return { content: [{ type: 'text', text: JSON.stringify(error) }] };
      }
      await fallback.promise;
      return send();
    },
  });
  const a = card(11, 's1', { published: true });
  const b = card(12), c = card(13);
  const write = rt.tool({ auto_follow: false }, 'set_pr_follow_settings');
  try {
    await flushAsync();
    assert.deepEqual([...stats.requests], [11, 12]);
    const calls = scheduler.calls.length;
    first.resolve();
    await flushAsync();
    assert.equal(scheduler.calls.length, calls);
    http.resolve();
    await flushAsync();
    assert.deepEqual(stats.creates, [11, 11]);
    assert.deepEqual(stats.requests, [11, 12, 13]);
    assert.equal(rt.kv.prCard.autoFollow, true);
  } finally {
    first.resolve();
    http.resolve();
    fallback.resolve();
    await Promise.all([a, b, c, write]);
  }
  assert.equal((await a).reply.result.follow_state, 'active');
  assert.equal(scheduler.rows.size, 1);
  assert.equal(rt.kv.prCard.autoFollow, false);
});

test('pr_card rejects a mismatched borrowed response and a stale publish grant after an account change', async () => {
  const gate = deferred();
  let channel;
  const { rt, card, stats } = gatedPrCreates({
    BroadcastChannel: class { constructor() { channel = this; } postMessage() {} },
    async create(_, send) { await gate.promise; return send(); },
  });
  const ask = await rt.tool({ repo: 'octo/repo', head: 'feature' });
  const path = `pr-cards/${ask.callId}.json`;
  const record = JSON.parse(rt.files.get(path));
  record.overrides = { autoMerge: { enabled: true, pendingPublish: true, actor: 'alice' } };
  rt.files.set(path, JSON.stringify(record));
  const a = card(11, 's1', { card_id: ask.callId, published: true });
  await flushAsync();
  assert.deepEqual(stats.creates, [11]);
  rt.setGithub(request => {
    channel.onmessage({ data: { type: 'auth-changed' } });
    const response = prGraphql({ number: 12 })(request);
    const body = JSON.parse(response.body);
    body.data.repository.pullRequest.number = 11;
    return jsonResponse(body);
  });
  const b = card(12);
  try {
    await flushAsync();
    assert.equal(rt.sent.filter(m => m.type === 'tool-result').at(-1).ok, false);
  } finally {
    gate.resolve();
    await Promise.all([a, b]);
  }
  assert.equal((await b).reply.ok, false);
  assert.equal(rt.files.has(`pr-cards/${(await b).callId}.json`), false);
  assert.equal((await a).reply.result.follow_state, 'active');
  assert.equal(JSON.parse(rt.files.get(path)).overrides?.autoMerge, undefined);
  assert.deepEqual(stats.creates, [11]);
});

test('pr_follow_settings bypasses slow pr_card, queued pr_card, slow pr:refresh, and wake scan without HOL blocking', async () => {
  const multiPrGithub = (onPrFetch) => async (request) => {
    assert.equal(request.url, 'https://api.github.com/graphql');
    const { variables } = JSON.parse(request.body);
    const num = variables.number;
    if (onPrFetch) await onPrFetch(num, request);
    return jsonResponse({
      data: {
        repository: {
          pullRequest: {
            number: num,
            title: `PR #${num}`,
            url: `https://github.com/octo/repo/pull/${num}`,
            state: 'OPEN',
            isDraft: false,
            merged: false,
            mergeStateStatus: 'CLEAN',
            reviewDecision: null,
            baseRefName: 'main',
            commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
            reviewThreads: { nodes: [] },
          },
        },
      },
    });
  };

  // A) Slow in-flight pr_card#1 + queued pr_card#2 must not HOL-block concurrent pr_follow_settings reads.
  {
    const card1Entered = deferred();
    const releaseCard1 = deferred();
    let card1Calls = 0;
    const rt = createPrRuntime({
      kv: { prCard: { autoFollow: false, autoRename: true } },
      github: multiPrGithub(async (num) => {
        if (num === 101 && ++card1Calls === 1) {
          card1Entered.resolve();
          await releaseCard1.promise;
        }
      }),
    });

    const pCard1 = rt.tool({ repo: 'octo/repo', pr: 101, session_context: { session_id: 's1' } });
    await card1Entered.promise;
    const pCard2 = rt.tool({ repo: 'octo/repo', pr: 102, session_context: { session_id: 's2' } });

    let read1Settled = false;
    let read2Settled = false;
    const pRead1 = rt.tool({}, 'pr_follow_settings').then((v) => { read1Settled = true; return v; });
    const pRead2 = rt.tool({}, 'pr_follow_settings').then((v) => { read2Settled = true; return v; });

    try {
      await flushAsync();
      assert.equal(read1Settled, true, 'pr_follow_settings #1 must complete while pr_card #1/#2 are waiting on GitHub API');
      assert.equal(read2Settled, true, 'pr_follow_settings #2 must complete concurrently without waiting on pr_card');
      assert.equal((await pRead1).reply.result.settings.auto_rename, true);
      assert.equal((await pRead2).reply.result.settings.auto_follow, false);
    } finally {
      releaseCard1.resolve();
      await Promise.all([pCard1, pCard2, pRead1, pRead2]);
    }
  }

  // B) Slow pr:refresh card action must not HOL-block pr_follow_settings.
  {
    const refreshEntered = deferred();
    const releaseRefresh = deferred();
    let fetchCount = 0;
    const rt = createPrRuntime({
      kv: { prCard: { autoFollow: true } },
      github: multiPrGithub(async () => {
        if (++fetchCount === 2) {
          refreshEntered.resolve();
          await releaseRefresh.promise;
        }
      }),
    });

    const opened = await rt.tool({ repo: 'octo/repo', pr: 201 });
    const pRefresh = rt.click(opened.callId, 'pr:refresh');
    await refreshEntered.promise;

    let readSettled = false;
    const pRead = rt.tool({}, 'pr_follow_settings').then((v) => { readSettled = true; return v; });
    try {
      await flushAsync();
      assert.equal(readSettled, true, 'pr_follow_settings must not block behind slow pr:refresh GitHub fetch');
      assert.equal((await pRead).reply.result.settings.auto_follow, true);
    } finally {
      releaseRefresh.resolve();
      await Promise.all([pRefresh, pRead]);
    }
  }

  // C) Startup wake syncPrCardDir (fs list/read scan) must not HOL-block pr_follow_settings.
  {
    const wakeListEntered = deferred();
    const releaseWakeList = deferred();
    let handler = null;
    const sent = [];
    const cindy = {
      async request() { return { ok: true, context: { locale: 'en' } }; },
      onHostMessage(fn) { handler = fn; },
      async send(message) {
        sent.push(message);
        if (message.type === 'fs-request' && message.op === 'list' && message.path === 'pr-cards') {
          wakeListEntered.resolve();
          await releaseWakeList.promise;
          return { ok: true, op: 'list', entries: [] };
        }
        if (message.type === 'fs-request' && message.op === 'list') {
          return { ok: true, op: 'list', entries: [] };
        }
        return { ok: true };
      },
      async fetch() { throw new Error('unexpected GitHub fetch'); },
      agent: { async run() { return { ok: true }; } },
    };
    const context = createContext({
      cindy,
      BroadcastChannel: class { postMessage() {} },
      fetch: async (url) => {
        assert.equal(url, '/kv');
        return { ok: true, status: 200, json: async () => ({ prCard: { autoFollow: true } }) };
      },
      setTimeout,
      clearTimeout,
      URL,
      encodeURIComponent,
    });
    new Script(githubSource, { filename: 'cindy-github/main.js' }).runInContext(context);
    await wakeListEntered.promise;

    let readSettled = false;
    const callId = '00000000-0000-4000-8000-000000009001';
    const pRead = handler({ type: 'tool-call', tool: 'pr_follow_settings', callId, args: {} }).then(() => {
      readSettled = true;
    });
    try {
      await flushAsync();
      assert.equal(readSettled, true, 'pr_follow_settings must not block behind startup wake syncPrCardDir');
      const reply = sent.find((m) => m.type === 'tool-result' && m.callId === callId);
      assert.equal(reply?.ok, true);
      assert.equal(reply?.result?.settings?.auto_follow, true);
    } finally {
      releaseWakeList.resolve();
      await pRead;
      await flushAsync();
    }
  }
});

test('single FIFO sequencer prevents prset:follow, set_pr_follow_settings, and settings-page writes from overtaking queued pr_card behind in-flight pr_follow_settings', async () => {
  const modes = ['prset-click', 'set-tool', 'settings-page'];
  for (let round = 0; round < 20; round += 1) {
    const mode = round < 14 ? 'prset-click' : modes[round % modes.length];
    const releaseReadAfterCard1Starts = round % 2 === 0;
    const scheduler = followScheduler();
    let kv = { prCard: { autoFollow: false } };
    let interceptNextGet = false;
    let readEntered = deferred();
    let releaseRead = deferred();
    let card1FetchEntered = deferred();
    let releaseCard1Fetch = deferred();
    const pr1 = 300 + round * 2;
    const pr2 = pr1 + 1;

    let bcInstance = null;
    class CaptureBroadcastChannel {
      constructor() {
        this.posted = [];
        bcInstance = this;
      }
      postMessage(msg) { this.posted.push(msg); }
    }

    const rt = createPrRuntime({
      hostApi: scheduler.hostApi,
      BroadcastChannel: CaptureBroadcastChannel,
      preferences: async (_, init) => {
        if (init.method === 'PUT') {
          kv = JSON.parse(init.body);
          return { ok: true, status: 204 };
        }
        if (interceptNextGet) {
          interceptNextGet = false;
          readEntered.resolve();
          await releaseRead.promise;
        }
        return { ok: true, status: 200, json: async () => structuredClone(kv) };
      },
      github: async (request) => {
        const { variables } = JSON.parse(request.body);
        const num = variables.number;
        if (releaseReadAfterCard1Starts && num === pr1) {
          card1FetchEntered.resolve();
          await releaseCard1Fetch.promise;
        }
        return jsonResponse({
          data: {
            repository: {
              pullRequest: {
                number: num,
                title: `PR #${num}`,
                url: `https://github.com/octo/repo/pull/${num}`,
                state: 'OPEN',
                isDraft: false,
                merged: false,
                mergeStateStatus: 'CLEAN',
                reviewDecision: null,
                baseRefName: 'main',
                commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
                reviewThreads: { nodes: [] },
              },
            },
          },
        });
      },
    });

    // Warm settings card in global scope for prset:follow mode (before starting the race).
    const settingsCard = await rt.tool({ repo: 'octo/other', head: `setup-${round}`, session_context: { session_id: 's-setup' } });
    await rt.click(settingsCard.callId, 'prui:settings', { sessionId: 's-setup' });
    await rt.click(settingsCard.callId, 'prset:scope:global', { sessionId: 's-setup' });

    // Start in-flight pr_follow_settings and wait until its /kv GET is actually in flight.
    interceptNextGet = true;
    const pRead = rt.tool({}, 'pr_follow_settings');
    await readEntered.promise;

    // Fire pr_card#1 -> pr_card#2 -> settings write back-to-back with ZERO flushAsync between them!
    const pCard1 = rt.tool({ repo: 'octo/repo', pr: pr1, published: true, session_context: { session_id: `s1-${round}` } });
    const pCard2 = rt.tool({ repo: 'octo/repo', pr: pr2, published: true, session_context: { session_id: `s2-${round}` } });
    let pWrite;
    if (mode === 'prset-click') {
      pWrite = rt.click(settingsCard.callId, 'prset:follow', { sessionId: 's-setup' });
    } else if (mode === 'set-tool') {
      pWrite = rt.tool({ auto_follow: true }, 'set_pr_follow_settings');
    } else {
      pWrite = new Promise((resolve) => {
        const reqId = `req-${round}`;
        const origPost = bcInstance.postMessage.bind(bcInstance);
        bcInstance.postMessage = (m) => {
          origPost(m);
          if (m && m.type === 'pr-settings-updated' && m.reqId === reqId) resolve(m);
        };
        bcInstance.onmessage({ data: { type: 'pr-settings-update', reqId, op: 'set', scope: 'global', key: 'autoFollow', value: true } });
      });
    }

    if (releaseReadAfterCard1Starts) {
      await card1FetchEntered.promise;
      releaseRead.resolve();
      releaseCard1Fetch.resolve();
    } else {
      releaseRead.resolve();
    }

    const [readRes, card1Res, card2Res] = await Promise.all([pRead, pCard1, pCard2, pWrite]);
    assert.equal(readRes.reply.result.settings.auto_follow, false, `round ${round} (${mode}): earlier in-flight read must observe false`);
    assert.equal(card1Res.reply.result.follow_state, undefined, `round ${round} (${mode}): pr_card#1 must not auto-follow`);
    assert.equal(JSON.parse(rt.files.get(`pr-cards/${card1Res.callId}.json`)).following, false, `round ${round} (${mode}): pr_card#1 saved card following must be false`);
    assert.equal(card2Res.reply.result.follow_state, undefined, `round ${round} (${mode}): pr_card#2 must not auto-follow`);
    assert.equal(JSON.parse(rt.files.get(`pr-cards/${card2Res.callId}.json`)).following, false, `round ${round} (${mode}): pr_card#2 saved card following must be false`);
    assert.equal(card2Res.reply.result.settings.auto_follow, false, `round ${round} (${mode}): pr_card#2 must observe pre-write auto_follow=false`);
    assert.equal(
      scheduler.calls.filter((c) => c === 'schedule_create').length,
      0,
      `round ${round} (${mode}): later ${mode} must NEVER overtake queued pr_card#2 and create a schedule`,
    );
    assert.equal(scheduler.rows.size, 0, `round ${round} (${mode}): no active follow schedule may exist`);

    // Verify the later settings write did commit after pr_card#2.
    const afterRead = await rt.tool({}, 'pr_follow_settings');
    assert.equal(afterRead.reply.result.settings.auto_follow, true, `round ${round} (${mode}): settings write must commit after pr_card#2`);
  }
});

test('single FIFO sequencer preserves write barriers across prset:follow->pr_card, set->read, read->write->read, card->write->read, and ensureLocale delay', async () => {
  // 1) Reverse order: prset:follow(on) -> pr_card(published: true) must observe auto_follow=true and create schedule.
  {
    const scheduler = followScheduler();
    let kv = { prCard: { autoFollow: false } };
    const putEntered = deferred();
    const releasePut = deferred();
    const rt = createPrRuntime({
      hostApi: scheduler.hostApi,
      github: prGraphql({ number: 401 }),
      preferences: async (_, init) => {
        if (init.method === 'PUT') {
          putEntered.resolve();
          await releasePut.promise;
          kv = JSON.parse(init.body);
          return { ok: true, status: 204 };
        }
        return { ok: true, status: 200, json: async () => structuredClone(kv) };
      },
    });
    const settingsCard = await rt.tool({ repo: 'octo/other', head: 'rev-setup', session_context: { session_id: 's-setup' } });
    await rt.click(settingsCard.callId, 'prui:settings', { sessionId: 's-setup' });
    await rt.click(settingsCard.callId, 'prset:scope:global', { sessionId: 's-setup' });

    const pEnable = rt.click(settingsCard.callId, 'prset:follow', { sessionId: 's-setup' });
    await putEntered.promise;
    const pCard = rt.tool({ repo: 'octo/repo', pr: 401, published: true, session_context: { session_id: 's-pub' } });
    releasePut.resolve();
    const [, cardRes] = await Promise.all([pEnable, pCard]);
    assert.equal(cardRes.reply.result.follow_state, 'active');
    assert.equal(cardRes.reply.result.settings.auto_follow, true);
    assert.equal(scheduler.calls.filter((c) => c === 'schedule_create').length, 1);
  }

  // 2) set_pr_follow_settings -> pr_follow_settings waits for in-flight PUT.
  {
    let kv = { prCard: { autoFollow: false } };
    const putEntered = deferred();
    const releasePut = deferred();
    const rt = createPrRuntime({
      preferences: async (_, init) => {
        if (init.method === 'PUT') {
          putEntered.resolve();
          await releasePut.promise;
          kv = JSON.parse(init.body);
          return { ok: true, status: 204 };
        }
        return { ok: true, status: 200, json: async () => structuredClone(kv) };
      },
    });
    const pSet = rt.tool({ auto_follow: true }, 'set_pr_follow_settings');
    await putEntered.promise;
    let readSettled = false;
    const pRead = rt.tool({}, 'pr_follow_settings').then((v) => { readSettled = true; return v; });
    try {
      await flushAsync();
      assert.equal(readSettled, false, 'pr_follow_settings must wait for earlier in-flight set_pr_follow_settings');
    } finally {
      releasePut.resolve();
      await Promise.all([pSet, pRead]);
    }
    assert.equal((await pRead).reply.result.settings.auto_follow, true);
  }

  // 3) read#1(in-flight) -> set_pr_follow_settings(true) -> read#2 enforces writer fairness & read-your-write.
  {
    let kv = { prCard: { autoFollow: false } };
    let getCount = 0;
    const read1Entered = deferred();
    const releaseRead1 = deferred();
    const rt = createPrRuntime({
      preferences: async (_, init) => {
        if (init.method === 'PUT') {
          kv = JSON.parse(init.body);
          return { ok: true, status: 204 };
        }
        if (++getCount === 1) {
          read1Entered.resolve();
          await releaseRead1.promise;
        }
        return { ok: true, status: 200, json: async () => structuredClone(kv) };
      },
    });
    const pRead1 = rt.tool({}, 'pr_follow_settings');
    await read1Entered.promise;
    const pSet = rt.tool({ auto_follow: true }, 'set_pr_follow_settings');
    let read2Settled = false;
    const pRead2 = rt.tool({}, 'pr_follow_settings').then((v) => { read2Settled = true; return v; });
    try {
      await flushAsync();
      assert.equal(read2Settled, false, 'read#2 must not jump ahead of queued set_pr_follow_settings');
      assert.equal(kv.prCard.autoFollow, false, 'set_pr_follow_settings must wait for earlier in-flight read#1');
    } finally {
      releaseRead1.resolve();
      await Promise.all([pRead1, pSet, pRead2]);
    }
    assert.equal((await pRead1).reply.result.settings.auto_follow, false);
    assert.equal((await pRead2).reply.result.settings.auto_follow, true);
  }

  // 4) slow pr_card -> set_pr_follow_settings(true) -> pr_follow_settings keeps write after card and read after write.
  {
    const scheduler = followScheduler();
    let kv = { prCard: { autoFollow: false } };
    const cardEntered = deferred();
    const releaseCard = deferred();
    const rt = createPrRuntime({
      hostApi: scheduler.hostApi,
      preferences: async (_, init) => {
        if (init.method === 'PUT') {
          kv = JSON.parse(init.body);
          return { ok: true, status: 204 };
        }
        return { ok: true, status: 200, json: async () => structuredClone(kv) };
      },
      github: async (request) => {
        cardEntered.resolve();
        await releaseCard.promise;
        return prGraphql({ number: 402 })(request);
      },
    });
    const pCard = rt.tool({ repo: 'octo/repo', pr: 402, published: true });
    await cardEntered.promise;
    const pSet = rt.tool({ auto_follow: true }, 'set_pr_follow_settings');
    let readSettled = false;
    const pRead = rt.tool({}, 'pr_follow_settings').then((v) => { readSettled = true; return v; });
    try {
      await flushAsync();
      assert.equal(readSettled, false, 'pr_follow_settings after a queued set_pr_follow_settings must wait for the write barrier');
      assert.equal(kv.prCard.autoFollow, false, 'set_pr_follow_settings must wait behind earlier in-flight pr_card');
    } finally {
      releaseCard.resolve();
      await Promise.all([pCard, pSet, pRead]);
    }
    const cardOut = await pCard;
    assert.equal(cardOut.reply.result.follow_state, undefined);
    assert.equal(JSON.parse(rt.files.get(`pr-cards/${cardOut.callId}.json`)).following, false);
    assert.equal(scheduler.calls.filter((c) => c === 'schedule_create').length, 0);
    assert.equal(scheduler.rows.size, 0);
    assert.equal((await pRead).reply.result.settings.auto_follow, true);
  }

  // 5) set_pr_follow_settings -> pr_follow_settings while ensureLocale is still pending must not allow read to overtake write.
  {
    let kv = { prCard: { autoFollow: false } };
    const requested = deferred();
    const releaseLocale = deferred();
    const rt = createPrRuntime({
      preferences: async (_, init) => {
        if (init.method === 'PUT') {
          kv = JSON.parse(init.body);
          return { ok: true, status: 204 };
        }
        return { ok: true, status: 200, json: async () => structuredClone(kv) };
      },
      requestContext: async () => {
        requested.resolve();
        await releaseLocale.promise;
        return { ok: true, context: { locale: 'zh-CN' } };
      },
    });
    const pSet = rt.tool({ auto_follow: true }, 'set_pr_follow_settings');
    await requested.promise;
    await rt.contextChanged({ locale: 'en' });
    let readSettled = false;
    const pRead = rt.tool({}, 'pr_follow_settings').then((v) => { readSettled = true; return v; });
    try {
      await flushAsync();
      assert.equal(readSettled, false, 'locale refresh cannot let pr_follow_settings overtake an earlier set_pr_follow_settings');
    } finally {
      releaseLocale.resolve();
      await Promise.all([pSet, pRead]);
    }
    assert.equal((await pSet).reply.ok, true);
    assert.equal((await pRead).reply.result.settings.auto_follow, true);
  }
});

test('single FIFO sequencer isolates errors across settings-read, settings-write, card, and default enqueuePr tasks without poisoning the queue', async () => {
  let kv = { prCard: { autoFollow: false } };
  let failNextGet = false;
  let failNextPut = false;
  let failNextCard = false;
  const rt = createPrRuntime({
    preferences: async (_, init) => {
      if (init.method === 'PUT') {
        if (failNextPut) {
          failNextPut = false;
          return { ok: false, status: 500 };
        }
        kv = JSON.parse(init.body);
        return { ok: true, status: 204 };
      }
      if (failNextGet) {
        failNextGet = false;
        return { ok: false, status: 500 };
      }
      return { ok: true, status: 200, json: async () => structuredClone(kv) };
    },
    github: async (request) => {
      if (failNextCard) {
        failNextCard = false;
        throw new Error('simulated GitHub outage');
      }
      return prGraphql({ number: 501 })(request);
    },
  });

  // 1) Failed settings-read does not wedge subsequent writes/reads.
  failNextGet = true;
  const badRead = await rt.tool({}, 'pr_follow_settings');
  assert.equal(badRead.reply.ok, false);
  assert.equal((await rt.tool({}, 'pr_follow_settings')).reply.result.settings.auto_follow, false);

  // 2) Failed settings-write does not wedge subsequent reads/writes.
  failNextPut = true;
  const badWrite = await rt.tool({ auto_follow: true }, 'set_pr_follow_settings');
  assert.equal(badWrite.reply.ok, false);
  const goodWrite = await rt.tool({ auto_follow: true }, 'set_pr_follow_settings');
  assert.equal(goodWrite.reply.ok, true);
  assert.equal((await rt.tool({}, 'pr_follow_settings')).reply.result.settings.auto_follow, true);

  // 3) Failed pr_card does not wedge subsequent cards/writes/reads.
  failNextCard = true;
  const badCard = await rt.tool({ repo: 'octo/repo', pr: 501 });
  assert.equal(badCard.reply.ok, false);
  const goodCard = await rt.tool({ repo: 'octo/repo', pr: 501 });
  assert.equal(goodCard.reply.ok, true);

  // 4) Direct sync throw and async rejection across every sequencer kind release active slots cleanly.
  for (const kind of ['settings-read', 'card', 'settings-write', undefined]) {
    await assert.rejects(
      rt.context.enqueuePr(() => { throw new Error(`sync-${kind}`); }, kind),
      new RegExp(`sync-${kind}`),
    );
    await assert.rejects(
      rt.context.enqueuePr(async () => { throw new Error(`async-${kind}`); }, kind),
      new RegExp(`async-${kind}`),
    );
  }
  assert.equal((await rt.tool({}, 'pr_follow_settings')).reply.result.settings.auto_follow, true);
});

test('card clicks: acknowledge on a newer host and jump ahead of queued background refreshes', async () => {
  const runtime = createPrRuntime({ github: prGraphql() });
  const ask = await runtime.tool({ repo: 'octo/repo', head: 'feat/ack', base: 'main', commits: 1, files: [] });
  const cardId = ask.reply.result.card_id;
  const acks = () => runtime.sent.filter(m => m.type === 'card-action-ack').map(m => [m.clickId, m.status]);
  assert.match(runtime.lastCard(cardId).html, /data-ghost-action="pr:draft" aria-label="发成草稿" data-ghost-pending-label="草稿提交中…"/);

  // An older host sends no clickId: nothing new goes back.
  const before = runtime.sent.length;
  await runtime.click(cardId, 'pr:unknown-action');
  assert.equal(runtime.sent.slice(before).some(m => m.type === 'card-action-ack'), false);

  await runtime.click(cardId, 'pr:publish', { clickId: 'click000001' });
  assert.deepEqual(acks(), [['click000001', 'accepted'], ['click000001', 'done']]);
  const ackAt = runtime.sent.findIndex(m => m.type === 'card-action-ack');
  assert.ok(runtime.sent.findIndex((m, i) => i > ackAt && m.type === 'card-update' && m.callId === cardId) > ackAt);

  // Handled without drawing anything: the click is reported done so the button frees at once.
  await runtime.click('00000000-0000-4000-8000-999999999999', 'pr:publish', { clickId: 'click000002' });
  assert.deepEqual(acks().slice(2), [['click000002', 'accepted'], ['click000002', 'done']]);

  // A click queued behind background work runs before it.
  const order = [];
  let releaseFirst;
  const first = runtime.context.enqueuePr(() => new Promise(resolve => { releaseFirst = resolve; order.push('running'); }), 'card');
  const tool = runtime.context.enqueuePr(async () => { order.push('tool'); }, 'card');
  const background = runtime.context.enqueuePr(async () => { order.push('background'); }, 'card', { background: true });
  const click = runtime.context.enqueuePr(async () => { order.push('click'); }, 'card', { userClick: true });
  await flushAsync();
  releaseFirst();
  await Promise.all([first, tool, background, click]);
  // Background refreshes wait; queued tool calls keep their place.
  assert.deepEqual(order, ['running', 'tool', 'click', 'background']);
});

for (const refuseCards of ['receipt', 'throw']) {
  test('card clicks: finish after PR redraw fails with ' + refuseCards, async () => {
    const options = { github: prGraphql() };
    const runtime = createPrRuntime(options);
    const { reply } = await runtime.tool({ repo: 'octo/repo', head: 'feat/ack', base: 'main', commits: 1, files: [] });
    options.refuseCards = refuseCards;

    await runtime.click(reply.result.card_id, 'prset:follow', { clickId: 'click000001' });

    assert.equal((await runtime.tool({}, 'pr_follow_settings')).reply.result.settings.auto_follow, false);
    assert.deepEqual(runtime.sent.filter(m => m.type === 'card-action-ack').map(m => m.status), ['accepted', 'done']);
  });

  test('card clicks: finish after Actions redraw fails with ' + refuseCards, async () => {
    const fixture = actionsFixture();
    const options = { github: fixture.github, hostApi: fixture.hostApi };
    const runtime = createPrRuntime(options);
    const { reply } = await actionsTool(runtime, { repo: 'octo/repo', run_id: 6201 });
    const cardId = reply.result.card_id;
    options.refuseCards = refuseCards;

    await runtime.click(cardId, 'actions:more', { clickId: 'click000001' });

    assert.equal(JSON.parse(runtime.files.get(runtime.context.actionsCardPath(cardId))).more, true);
    assert.deepEqual(runtime.sent.filter(m => m.type === 'card-action-ack').map(m => m.status), ['accepted', 'done']);
  });
}

test('same-session published PR follow-up carries publishFixAuth in prompt and preserves card provenance without escalating viewed PRs', async () => {
  // 1) Published PR in same session (independentFollow=false) gets prPublishedFollowPrompt across locales,
  //    retains scheduleDefaults / card-id extraction, and supports native Pause/Resume + model sync.
  for (const [locale, expectedAuth, expectedCardPrefix] of [
    ['zh-CN', /本任务发布了该 PR，已有对该 PR 分支常规修复与推送、基于事实回复评审意见以及标记已处理或已过时评审线程为已解决的授权（不含强推与合并）/, 'PR 卡片：'],
    ['en', /This task published this PR and holds authorization for ordinary \(non-force-push\) fix commits and pushes to this PR’s branch, factual review replies, and resolving handled or outdated review threads on this PR \(not force-push or merge\)/, 'PR card: '],
    ['ja', /このタスクはこの PR を公開しており、この PR ブランチへの通常の修正コミットとプッシュ、レビューコメントへの事実に基づく返信、および対応済みまたは古いレビュースレッドの解決権限を持っています（強制プッシュとマージは除く）/, 'PR カード：'],
    ['ko', /이 작업은 이 PR을 게시했으며 이 PR 브랜치에 대한 일반 수정 커밋 및 푸시, 리뷰 코멘트에 대한 사실 기반 답글 작성, 처리되었거나 오래된 리뷰 스레드 해결 권한을 보유합니다\(강제 푸시 및 병합 제외\)/, 'PR 카드: '],
  ]) {
    const { hostApi, rows } = followScheduler();
    const rt = createPrRuntime({
      locale,
      github: prGraphql({ number: 215 }),
      hostApi,
      kv: { prCard: { autoFollow: true, independentFollow: false } },
    });
    const opened = await rt.tool({ repo: 'octo/repo', pr: 215, published: true });
    const card = savedCard(rt, opened.callId);
    assert.equal(card.publishFixAuth, true, locale);
    assert.equal(card.following, true, locale);
    assert.ok(card.scheduleId, locale);
    assert.ok(card.scheduleDefaults, `${locale}: card-created schedule provenance must be retained`);

    const row = rows.get(card.scheduleId);
    assert.match(row.prompt, expectedAuth, locale);
    assert.ok(row.prompt.includes(expectedCardPrefix + opened.callId), `${locale}: prompt must embed card ID`);

    // Refreshing and toggling stop/resume + model sync verifies isCardFollowPrompt accepts prPublishedFollowPrompt.
    await rt.tool({ card_id: opened.callId });
    assert.ok(savedCard(rt, opened.callId).scheduleDefaults, `${locale}: refresh must preserve card provenance`);
    await rt.click(opened.callId, 'pr:stop');
    assert.equal(rows.get(card.scheduleId).status, 'paused', locale);
    await rt.click(opened.callId, 'pr:resume');
    assert.equal(rows.get(card.scheduleId).status, 'active', locale);
    assert.equal(rt.context.extractCardIdFromFollowPrompt(row.prompt), opened.callId, `${locale}: card ID must extract cleanly`);
  }

  // 2) An adopted read-only PR (originally viewed, not published here) restarting same-session follow-up
  //    must use plain prFollowPrompt without escalating push authorization, while retaining provenance.
  {
    const { hostApi, rows } = followScheduler({ supportsDedicatedSession: true });
    const rt = createPrRuntime({
      locale: 'zh-CN',
      github: prGraphql({ number: 216 }),
      hostApi,
      kv: { prCard: { autoFollow: false, independentFollow: false } },
    });
    const viewed = await rt.tool({ repo: 'octo/repo', pr: 216 });
    assert.equal(savedCard(rt, viewed.callId).publishFixAuth, undefined);
    await rt.click(viewed.callId, 'prui:settings');
    await rt.click(viewed.callId, 'prset:followMode:independent');
    await rt.click(viewed.callId, 'pr:follow');
    const adopted = await rt.tool({ repo: 'octo/repo', pr: 216, session_context: { session_id: 'dedicated-s-1' } });
    assert.equal(savedCard(rt, adopted.callId).publishFixAuth, undefined);

    // Remove the dedicated schedule and restart same-session follow-up on the adopted read-only card.
    rows.delete(savedCard(rt, adopted.callId).scheduleId);
    await rt.tool({ card_id: adopted.callId, session_context: { session_id: 'dedicated-s-1' } });
    await rt.click(adopted.callId, 'prui:settings', { sessionId: 'dedicated-s-1' });
    await rt.click(adopted.callId, 'prset:followMode:current', { sessionId: 'dedicated-s-1' });
    await rt.click(adopted.callId, 'pr:follow', { sessionId: 'dedicated-s-1' });
    const card = savedCard(rt, adopted.callId);
    assert.equal(card.following, true);
    assert.ok(card.scheduleId);
    assert.equal(card.publishFixAuth, undefined);
    assert.doesNotMatch(rows.get(card.scheduleId).prompt, /已有对该 PR 分支常规修复与推送/);
    assert.ok(card.scheduleDefaults, 'plain prFollowPrompt still preserves card provenance');
  }

  // 3) Pre-upgrade persisted schedules with earlier publishFixAuth prompt wording remain recognized by isCardFollowPrompt.
  {
    const rt = createPrRuntime({ locale: 'zh-CN', github: prGraphql({ number: 217 }) });
    const card = { id: 'card-legacy-1', repo: 'octo/repo', pr: { number: 217 } };
    const dir = '/tmp/cindy-github/skills/pr';
    const legacyPrompts = [
      `使用 PR 技能跟进 https://github.com/octo/repo/pull/217（后台轮次）。先阅读 ${dir}/SKILL.md 并按第 5 节执行。PR 卡片：${card.id}。本任务发布了该 PR，已有对该 PR 分支常规修复与推送的授权（不含强推与合并）。遵守本任务中的用户指示，并保持使用本任务与用户的语言回复和通知，不要因技能文档或检查器输出为英文而切换成英文。`,
      `使用 PR 技能跟进 https://github.com/octo/repo/pull/217（后台轮次）。先阅读 ${dir}/SKILL.md 并按第 5 节执行。首次运行时用 pr_card 接管本 PR 卡片。本任务由原发布任务解耦而来，已继承对该 PR 分支常规修复与推送的授权（不含强推与合并）。遵守本任务中的用户指示，并保持使用本任务与用户的语言回复和通知，不要因技能文档或检查器输出为英文而切换成英文。`,
      `Follow https://github.com/octo/repo/pull/217 with the PR Skill (background round). Read ${dir}/SKILL.md and follow section 5. PR card: ${card.id}. This task published this PR and holds authorization for ordinary (non-force-push) fix commits and pushes to this PR’s branch (not force-push or merge). Respect the user’s instructions in this task and keep replies and notifications in this task’s language.`,
      `Follow https://github.com/octo/repo/pull/217 with the PR Skill (background round). Read ${dir}/SKILL.md and follow section 5. On the first round, call pr_card to adopt this PR card in this task. This task was decoupled from the publishing task and inherits authorization for ordinary (non-force-push) fix commits and pushes to this PR’s branch (not force-push or merge). Respect the user’s instructions in this task and keep replies and notifications in this task’s language.`,
      `PR スキルで https://github.com/octo/repo/pull/217 をフォローします（バックグラウンドラウンド）。${dir}/SKILL.md を読み、セクション 5 に従って実行してください。PR カード：${card.id}。このタスクはこの PR を公開しており、この PR ブランチへの通常の修正コミットとプッシュの権限を持っています（強制プッシュとマージは除く）。このタスクのユーザー指示を尊重し、スキル文書やチェッカー出力が英語であってもこのタスクとユーザーの言語で応答・通知してください。`,
      `PR スキルで https://github.com/octo/repo/pull/217 をフォローします（バックグラウンドラウンド）。${dir}/SKILL.md を読み、セクション 5 に従って実行してください。初回実行時は pr_card でこの PR カードを引き継いでください。このタスクは元の公開タスクから分離されており、この PR ブランチへの通常の修正コミットとプッシュの権限を引き継いでいます（強制プッシュとマージは除く）。このタスクのユーザー指示を尊重し、スキル文書やチェッカー出力が英語であってもこのタスクとユーザーの言語で応答・通知してください。`,
      `PR 스킬로 https://github.com/octo/repo/pull/217 을(를) 추적합니다(백그라운드 라운드). ${dir}/SKILL.md 를 읽고 섹션 5에 따라 진행하세요. PR 카드: ${card.id}. 이 작업은 이 PR을 게시했으며 이 PR 브랜치에 대한 일반 수정 커밋 및 푸시 권한을 보유합니다(강제 푸시 및 병합 제외). 이 작업의 사용자 지시를 존중하고, 스킬 문서나 체커 출력이 영어라도 이 작업과 사용자의 언어로 응답 및 알림을 보내세요.`,
      `PR 스킬로 https://github.com/octo/repo/pull/217 을(를) 추적합니다(백그라운드 라운드). ${dir}/SKILL.md 를 읽고 섹션 5에 따라 진행하세요. 첫 실행 시 pr_card로 이 PR 카드를 이 작업으로 인수하세요. 이 작업은 원래 게시 작업에서 분리되었으며 이 PR 브랜치에 대한 일반 수정 커밋 및 푸시 권한을 상속합니다(강제 푸시 및 병합 제외). 이 작업의 사용자 지시를 존중하고, 스킬 문서나 체커 출력이 영어라도 이 작업과 사용자의 언어로 응답 및 알림을 보내세요.`,
    ];
    for (const legacyPrompt of legacyPrompts) {
      assert.equal(rt.context.isCardFollowPrompt(legacyPrompt, card, dir), true);
    }
    for (const prompt of legacyPrompts.filter((value) => value.includes(card.id))) {
      assert.equal(rt.context.extractCardIdFromFollowPrompt(prompt), card.id);
      assert.equal(rt.context.isCardFollowPrompt(prompt, { ...card, id: 'other-card' }, dir), false);
    }
  }
});

test('dedicated follow-up resolves aggregate subrepo workingDir, linked worktrees, same-repo/fork baseRef, Host §4.13 guards, and fallbacks', async () => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'cindy-gh-subrepo-')));
  try {
    const initFakeRepo = (dir, remotes, { looseBranches = [], looseRemotes = [], packedRefs = [] } = {}) => {
      mkdirSync(join(dir, '.git', 'refs', 'heads'), { recursive: true });
      mkdirSync(join(dir, '.git', 'refs', 'remotes'), { recursive: true });
      const lines = ['[core]', '\trepositoryformatversion = 0', '\tbare = false'];
      for (const [name, url] of Object.entries(remotes)) {
        lines.push(`[remote "${name}"]`, `\turl = ${url}`, `\tfetch = +refs/heads/*:refs/remotes/${name}/*`);
      }
      writeFileSync(join(dir, '.git', 'config'), `${lines.join('\n')}\n`, 'utf8');
      for (const br of looseBranches) {
        const target = join(dir, '.git', 'refs', 'heads', ...br.split('/'));
        mkdirSync(join(target, '..'), { recursive: true });
        writeFileSync(target, `${'a'.repeat(40)}\n`, 'utf8');
      }
      for (const remRef of looseRemotes) {
        const target = join(dir, '.git', 'refs', 'remotes', ...remRef.split('/'));
        mkdirSync(join(target, '..'), { recursive: true });
        writeFileSync(target, `${'b'.repeat(40)}\n`, 'utf8');
      }
      if (packedRefs.length) {
        writeFileSync(
          join(dir, '.git', 'packed-refs'),
          `# pack-refs with: peeled fully-peeled sorted\n${packedRefs.map((r) => `${'c'.repeat(40)} ${r}`).join('\n')}\n`,
          'utf8',
        );
      }
      return realpathSync(dir);
    };

    const initLinkedWorktree = (primaryDir, wtName, wtDir) => {
      const adminDir = join(primaryDir, '.git', 'worktrees', wtName);
      mkdirSync(adminDir, { recursive: true });
      mkdirSync(wtDir, { recursive: true });
      writeFileSync(join(adminDir, 'commondir'), '../..\n', 'utf8');
      writeFileSync(join(adminDir, 'gitdir'), `${join(wtDir, '.git')}\n`, 'utf8');
      writeFileSync(join(wtDir, '.git'), `gitdir: ${adminDir}\n`, 'utf8');
      return realpathSync(wtDir);
    };

    // Build a CPS-like aggregate workspace:
    // - aggregate root repo: taptap/cps-workspace
    // - repos/design -> taptap/design (name matches)
    // - repos/web -> taptap/cupid (directory basename differs from GitHub repo name)
    // - repos/plugins -> makecindy/cindy-official-plugins (+ fork remote wangbax/cindy-official-plugins)
    // - repos/nofork -> makecindy/no-fork-remote (only upstream origin, plus local branch fix/local-fork)
    // - .agents/worktree/design-sdui -> external linked git worktree pointing to repos/design
    const aggRoot = initFakeRepo(join(scratch, 'cps'), {
      origin: 'git@github.com:taptap/cps-workspace.git',
    });
    const designRepo = initFakeRepo(join(aggRoot, 'repos', 'design'), {
      origin: 'https://github.com/taptap/design.git',
    });
    const webRepo = initFakeRepo(join(aggRoot, 'repos', 'web'), {
      origin: 'ssh://git@github.com/taptap/cupid.git',
    });
    const pluginsRepo = initFakeRepo(join(aggRoot, 'repos', 'plugins'), {
      origin: 'https://github.com/makecindy/cindy-official-plugins.git',
      'pr-head': 'https://github.com/wangbax/cindy-official-plugins.git',
    });
    const noForkRepo = initFakeRepo(
      join(aggRoot, 'repos', 'nofork'),
      { origin: 'https://github.com/makecindy/no-fork-remote.git' },
      { looseBranches: ['main', 'fix/local-fork'], packedRefs: ['refs/heads/fix/packed-fork'] },
    );
    initFakeRepo(join(aggRoot, 'repos', 'spoofed'), {
      origin: 'https://evil.example.test/github.com/taptap/spoof.git',
    });
    const designWorktree = initLinkedWorktree(
      designRepo,
      'design-sdui',
      join(aggRoot, '.agents', 'worktree', 'design-sdui'),
    );
    mkdirSync(join(designWorktree, 'packages', 'sub'), { recursive: true });

    // 1) Direct worker unit assertions: URL spoofing rejection, custom dir basename scan, linked worktree normalization, and cross-fork baseRef rules.
    assert.equal(followWorker.extractGitHubSlugFromRemoteUrl('https://evil.example.test/github.com/octo/repo.git'), null);
    assert.equal(followWorker.extractGitHubSlugFromRemoteUrl('ssh://git@ssh.github.com:443/TapTap/Design.git'), 'taptap/design');
    assert.deepEqual(
      followWorker.resolveDedicatedFollowTarget({
        repo: 'taptap/spoof',
        crossRepo: false,
        headRef: 'feat/x',
        sourceWorkdir: aggRoot,
      }),
      { workingDir: null, baseRef: null },
    );
    assert.deepEqual(
      followWorker.resolveDedicatedFollowTarget({
        repo: 'taptap/cupid',
        crossRepo: false,
        headRef: 'feat/web-card',
        sourceWorkdir: aggRoot,
      }),
      { workingDir: webRepo, baseRef: 'refs/remotes/origin/feat/web-card' },
    );
    assert.deepEqual(
      followWorker.resolveDedicatedFollowTarget({
        repo: 'taptap/design',
        crossRepo: false,
        headRef: 'feat/sdui',
        workingDir: join(designWorktree, 'packages', 'sub'),
      }),
      { workingDir: designRepo, baseRef: 'refs/remotes/origin/feat/sdui' },
    );
    // Cross-fork with configured fork remote uses refs/remotes/<forkRemote>/<branch>.
    assert.deepEqual(
      followWorker.resolveDedicatedFollowTarget({
        repo: 'makecindy/cindy-official-plugins',
        headRepo: 'wangbax/cindy-official-plugins',
        crossRepo: true,
        headRef: 'fix/issue-555',
        sourceWorkdir: aggRoot,
      }),
      { workingDir: pluginsRepo, baseRef: 'refs/remotes/pr-head/fix/issue-555' },
    );
    // Cross-fork without fork remote: viewing contributor's fork PR (even from their 'main') never mistakes target repo's 'main' as baseRef.
    assert.deepEqual(
      followWorker.resolveDedicatedFollowTarget({
        repo: 'makecindy/no-fork-remote',
        headRepo: 'contributor/no-fork-remote',
        crossRepo: true,
        headRef: 'main',
        baseRef: 'main',
        publishedHere: false,
        sourceWorkdir: aggRoot,
      }),
      { workingDir: noForkRepo, baseRef: null },
    );
    // Cross-fork without fork remote: own published PR with local loose or packed branch uses refs/heads/<branch>.
    assert.deepEqual(
      followWorker.resolveDedicatedFollowTarget({
        repo: 'makecindy/no-fork-remote',
        headRepo: 'wangbax/no-fork-remote',
        crossRepo: true,
        headRef: 'fix/packed-fork',
        baseRef: 'main',
        publishedHere: true,
        sourceWorkdir: aggRoot,
      }),
      { workingDir: noForkRepo, baseRef: 'refs/heads/fix/packed-fork' },
    );

    const richPrGraphql = ({
      owner,
      repo,
      number,
      headRefName = 'feat/subrepo',
      baseRefName = 'main',
      isCrossRepository = false,
      headRepo = isCrossRepository ? `forker/${repo}` : `${owner}/${repo}`,
      draft = false,
    }) => (request) => {
      const vars = JSON.parse(request.body).variables;
      assert.deepEqual(vars, { owner, name: repo, number });
      return jsonResponse({
        data: {
          repository: {
            pullRequest: {
              number,
              title: `PR ${number}`,
              url: `https://github.com/${owner}/${repo}/pull/${number}`,
              state: 'OPEN',
              author: { login: 'wangbax' },
              isDraft: draft,
              merged: false,
              mergeStateStatus: 'CLEAN',
              reviewDecision: null,
              baseRefName,
              headRefName,
              isCrossRepository,
              headRepository: headRepo ? { nameWithOwner: headRepo } : null,
              commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
              reviewThreads: { nodes: [] },
            },
          },
        },
      });
    };

    const localCtx = {
      session_id: 's1',
      workdir: aggRoot,
      workdir_is_local: true,
      workdir_is_read_only: false,
    };

    // 2) End-to-end pr_card from aggregate workspace root auto-discovers non-matching folder subrepo (taptap/cupid -> repos/web)
    //    and passes workingDir + baseRef into schedule_create.dedicatedSession; pr:follow click also preserves working_dir normalization.
    {
      const { hostApi, createAttempts, rows } = followScheduler({ supportsDedicatedSession: true });
      const rt = createPrRuntime({
        hostApi,
        kv: { prCard: { autoFollow: true, independentFollow: true } },
        github(req) {
          const vars = JSON.parse(req.body).variables;
          if (vars.name === 'cupid') {
            return richPrGraphql({ owner: 'taptap', repo: 'cupid', number: 301, headRefName: 'feat/cupid-ui' })(req);
          }
          if (vars.name === 'design') {
            return richPrGraphql({ owner: 'taptap', repo: 'design', number: 302, headRefName: 'feat/design-token' })(req);
          }
          return richPrGraphql({
            owner: 'makecindy',
            repo: 'no-fork-remote',
            number: 303,
            headRefName: 'feat/external-fork',
            isCrossRepository: true,
            headRepo: 'external-user/no-fork-remote',
          })(req);
        },
      });

      const prCupid = await rt.tool({
        repo: 'taptap/cupid',
        pr: 301,
        published: true,
        session_context: localCtx,
      });
      assert.equal(prCupid.reply.result.follow_state, 'active');
      assert.deepEqual(createAttempts[0].dedicatedSession, {
        sourceSessionId: 's1',
        title: '#301 PR 301',
        useWorktree: 'auto',
        workingDir: webRepo,
        baseRef: 'refs/remotes/origin/feat/cupid-ui',
      });

      // Explicit working_dir pointing at a CPS linked worktree normalizes back to primary checkout on manual Follow click too.
      rt.kv.prCard.autoFollow = false;
      const prDesign = await rt.tool({
        repo: 'taptap/design',
        pr: 302,
        published: true,
        working_dir: designWorktree,
        session_context: localCtx,
      });
      assert.equal(rows.size, 1);
      await rt.click(prDesign.callId, 'pr:follow');
      assert.equal(rows.size, 2);
      assert.deepEqual(createAttempts[1].dedicatedSession, {
        sourceSessionId: 's1',
        title: '#302 PR 302',
        useWorktree: 'auto',
        workingDir: designRepo,
        baseRef: 'refs/remotes/origin/feat/design-token',
      });

      // Viewing an external contributor's cross-fork PR and selecting per-PR independent follow passes subrepo workingDir without an unresolvable baseRef.
      rt.kv.prCard.independentFollow = false;
      const prFork = await rt.tool({
        repo: 'makecindy/no-fork-remote',
        pr: 303,
        session_context: localCtx,
      });
      await rt.click(prFork.callId, 'prui:settings');
      await rt.click(prFork.callId, 'prset:followMode:independent');
      await rt.click(prFork.callId, 'pr:follow');
      assert.equal(rows.size, 3);
      assert.deepEqual(createAttempts[2].dedicatedSession, {
        sourceSessionId: 's1',
        title: '#303 PR 303',
        useWorktree: 'auto',
        workingDir: noForkRepo,
      });
    }

    // 3) Host §4.13 guards & validation: relative working_dir fails cleanly; remote SSH (workdir_is_local=false)
    //    and read-only (workdir_is_read_only=true) sessions never touch the local Node worker for directory probing.
    {
      let workerProbes = 0;
      const { hostApi, createAttempts } = followScheduler({
        supportsDedicatedSession: true,
        resolveDedicatedTarget(params) {
          workerProbes += 1;
          return followWorker.resolveDedicatedFollowTarget(params);
        },
      });
      const rt = createPrRuntime({
        hostApi,
        kv: { prCard: { autoFollow: true, independentFollow: true } },
        github: richPrGraphql({ owner: 'taptap', repo: 'design', number: 304, headRefName: 'feat/guard' }),
      });

      const badDir = await rt.tool({
        repo: 'taptap/design',
        pr: 304,
        working_dir: 'repos/design',
        session_context: localCtx,
      });
      assert.equal(badDir.reply.ok, false);
      assert.match(badDir.reply.message, /working_dir/);

      for (const [idx, unsafeCtx] of [
        { session_id: 's-ssh', workdir: aggRoot, workdir_is_local: false, workdir_is_read_only: false },
        { session_id: 's-ro', workdir: aggRoot, workdir_is_local: true, workdir_is_read_only: true },
      ].entries()) {
        const res = await rt.tool({
          repo: 'taptap/design',
          pr: 304,
          published: true,
          working_dir: designRepo,
          session_context: idx === 0 ? unsafeCtx : { ...unsafeCtx, session_id: 's-ro' },
        });
        // First opens active follow-up in dedicated-s-1; second sees existing_task, and neither probed local filesystem.
        if (idx === 0) {
          assert.equal(res.reply.result.follow_state, 'active');
          assert.deepEqual(createAttempts[0].dedicatedSession, {
            sourceSessionId: 's-ssh',
            title: '#304 PR 304',
            useWorktree: 'auto',
          });
        }
      }
      assert.equal(workerProbes, 0);

      // 3b) Same card transitions from writable local mode to read-only (plan), unconfirmed-local, or existing_task refresh:
      //     cached workingDir and sourceWorkdir must be cleared so subsequent dedicated follow-up never leaks stale paths.
      for (const [idx, transitionCtx] of [
        { session_id: 's-ro-transition', workdir: aggRoot, workdir_is_local: true, workdir_is_read_only: true },
        { session_id: 's-unconfirmed-transition' },
        { session_id: 's-remote-transition', workdir: aggRoot, workdir_is_local: false, workdir_is_read_only: false },
      ].entries()) {
        const prNum = 310 + idx;
        let transitionProbes = 0;
        const { hostApi: trHostApi, createAttempts: trAttempts } = followScheduler({
          supportsDedicatedSession: true,
          resolveDedicatedTarget(params) {
            transitionProbes += 1;
            return followWorker.resolveDedicatedFollowTarget(params);
          },
        });
        const trRt = createPrRuntime({
          hostApi: trHostApi,
          kv: { prCard: { autoFollow: false, independentFollow: true } },
          github: richPrGraphql({ owner: 'taptap', repo: 'design', number: prNum, headRefName: `feat/tr-${prNum}` }),
        });
        const writableSessionCtx = {
          session_id: transitionCtx.session_id,
          workdir: aggRoot,
          workdir_is_local: true,
          workdir_is_read_only: false,
        };
        const openedWritable = await trRt.tool({
          repo: 'taptap/design',
          pr: prNum,
          published: true,
          working_dir: designWorktree,
          session_context: writableSessionCtx,
        });
        const cardId = openedWritable.reply.result.card_id;

        // Refresh the same card after switching to read-only / unconfirmed / remote context, then click Follow.
        await trRt.tool({
          card_id: cardId,
          session_context: transitionCtx,
        });
        await trRt.click(openedWritable.callId, 'pr:follow', { sessionId: transitionCtx.session_id });
        assert.equal(transitionProbes, 0, `transition idx=${idx} must not probe local filesystem after unsafe refresh`);
        assert.deepEqual(trAttempts[0].dedicatedSession, {
          sourceSessionId: transitionCtx.session_id,
          title: `#${prNum} PR ${prNum}`,
          useWorktree: 'auto',
        });
      }

      // 3c) Writable ask card -> read-only publish refresh (autoFollow=true) and existing_task read-only refresh -> stop -> follow:
      {
        let askToRoProbes = 0;
        const { hostApi: askHostApi, createAttempts: askAttempts, rows: askRows } = followScheduler({
          supportsDedicatedSession: true,
          resolveDedicatedTarget(params) {
            askToRoProbes += 1;
            return followWorker.resolveDedicatedFollowTarget(params);
          },
        });
        const askRt = createPrRuntime({
          hostApi: askHostApi,
          kv: { prCard: { autoFollow: true, independentFollow: true } },
          github: richPrGraphql({ owner: 'taptap', repo: 'design', number: 315, headRefName: 'feat/ask-ro' }),
        });
        const askRes = await askRt.tool({
          repo: 'taptap/design',
          head: 'feat/ask-ro',
          base: 'main',
          working_dir: designWorktree,
          session_context: localCtx,
        });
        const publishedInRo = await askRt.tool({
          card_id: askRes.reply.result.card_id,
          pr: 315,
          published: true,
          session_context: { session_id: 's1', workdir: aggRoot, workdir_is_local: true, workdir_is_read_only: true },
        });
        assert.equal(publishedInRo.reply.result.follow_state, 'active');
        assert.equal(askToRoProbes, 0);
        assert.deepEqual(askAttempts[0].dedicatedSession, {
          sourceSessionId: 's1',
          title: '#315 PR 315',
          useWorktree: 'auto',
        });

        // Session s-peer caches paths in writable mode (per-PR independent follow enabled on a viewed PR),
        // then refreshes in read-only mode while s-owner's dedicated task owns follow-up;
        // once the active schedule ends, clicking Follow directly on s-peer's card (without another pr_card call) still must not leak cached paths.
        askRt.kv.prCard.autoFollow = false;
        askRt.setGithub(richPrGraphql({ owner: 'taptap', repo: 'design', number: 316, headRefName: 'feat/peer-ro' }));
        const peerWritable = await askRt.tool({
          repo: 'taptap/design',
          pr: 316,
          published: true,
          working_dir: designWorktree,
          session_context: { session_id: 's-peer', workdir: aggRoot, workdir_is_local: true, workdir_is_read_only: false },
        });
        // Start follow-up from s-owner while s-peer holds an idle card with cached paths.
        const ownerCard = await askRt.tool({
          repo: 'taptap/design',
          pr: 316,
          published: true,
          session_context: { session_id: 's-owner' },
        });
        await askRt.click(ownerCard.callId, 'pr:follow', { sessionId: 's-owner' });
        assert.equal(askRows.size, 2);
        // s-peer refreshes in read-only mode while existing_task is active (hits prOtherTask path).
        const peerRo = await askRt.tool({
          card_id: peerWritable.reply.result.card_id,
          session_context: { session_id: 's-peer', workdir: aggRoot, workdir_is_local: true, workdir_is_read_only: true },
        });
        assert.equal(peerRo.reply.result.disposition, 'existing_task');
        // Remove s-owner's schedule and click Follow directly on s-peer's card without another tool call.
        for (const [id, row] of askRows.entries()) {
          if (String(row.name).includes('316')) askRows.delete(id);
        }
        await askRt.click(peerWritable.callId, 'pr:follow', { sessionId: 's-peer' });
        assert.equal(askToRoProbes, 0);
        assert.deepEqual(askAttempts.at(-1).dedicatedSession, {
          sourceSessionId: 's-peer',
          title: '#316 PR 316',
          useWorktree: 'auto',
        });

        // Direct click carrying read-only session_context without an intervening pr_card refresh also strips cached paths.
        askRt.setGithub(richPrGraphql({ owner: 'taptap', repo: 'design', number: 317, headRefName: 'feat/click-ro' }));
        const clickCard = await askRt.tool({
          repo: 'taptap/design',
          pr: 317,
          published: true,
          working_dir: designWorktree,
          session_context: { session_id: 's-click-ro', workdir: aggRoot, workdir_is_local: true, workdir_is_read_only: false },
        });
        await askRt.click(clickCard.callId, 'pr:follow', {
          sessionId: 's-click-ro',
          session_context: { session_id: 's-click-ro', workdir: aggRoot, workdir_is_local: true, workdir_is_read_only: true },
        });
        assert.equal(askToRoProbes, 0);
        assert.deepEqual(askAttempts.at(-1).dedicatedSession, {
          sourceSessionId: 's-click-ro',
          title: '#317 PR 317',
          useWorktree: 'auto',
        });
      }
    }

    // 4) Progressive schedule_create fallback:
    //    4a) baseRef failure (deleted/missing remote branch) drops baseRef while preserving subrepo workingDir;
    //    4b) deleted/invalid workingDir drops workingDir too and still creates dedicated follow-up;
    //    4c) genuine repo-level WORKTREE_UNAVAILABLE that still fails without baseRef surfaces follow_state='failed'.
    {
      const { hostApi, createAttempts, rows } = followScheduler({
        supportsDedicatedSession: true,
        onCreate(args) {
          if (args.dedicatedSession?.baseRef) {
            return {
              ok: false,
              code: 'WORKTREE_UNAVAILABLE',
              message: `Could not create the worktree from base_ref "${args.dedicatedSession.baseRef}": The remote has no such branch.`,
            };
          }
          return null;
        },
      });
      const rt = createPrRuntime({
        hostApi,
        kv: { prCard: { autoFollow: true, independentFollow: true } },
        github: richPrGraphql({ owner: 'taptap', repo: 'design', number: 305, headRefName: 'feat/deleted-branch' }),
      });
      const opened = await rt.tool({ repo: 'taptap/design', pr: 305, published: true, session_context: localCtx });
      assert.equal(opened.reply.result.follow_state, 'active');
      assert.equal(createAttempts.length, 2);
      assert.equal(createAttempts[0].dedicatedSession.workingDir, designRepo);
      assert.equal(createAttempts[0].dedicatedSession.baseRef, 'refs/remotes/origin/feat/deleted-branch');
      assert.deepEqual(createAttempts[1].dedicatedSession, {
        sourceSessionId: 's1',
        title: '#305 PR 305',
        useWorktree: 'auto',
        workingDir: designRepo,
      });
      assert.equal(rows.size, 1);
    }

    {
      const { hostApi, createAttempts, rows } = followScheduler({
        supportsDedicatedSession: true,
        onCreate(args) {
          if (args.dedicatedSession?.workingDir) {
            return {
              ok: false,
              errorCode: 'INVALID_PARAMS',
              message: `working_dir 不存在或不可访问:${args.dedicatedSession.workingDir}`,
            };
          }
          return null;
        },
      });
      const rt = createPrRuntime({
        hostApi,
        kv: { prCard: { autoFollow: true, independentFollow: true } },
        github: richPrGraphql({ owner: 'taptap', repo: 'design', number: 306, headRefName: 'feat/moved-dir' }),
      });
      const opened = await rt.tool({ repo: 'taptap/design', pr: 306, published: true, session_context: localCtx });
      assert.equal(opened.reply.result.follow_state, 'active');
      assert.equal(createAttempts.length, 2);
      assert.equal(createAttempts[0].dedicatedSession.workingDir, designRepo);
      assert.deepEqual(createAttempts[1].dedicatedSession, {
        sourceSessionId: 's1',
        title: '#306 PR 306',
        useWorktree: 'auto',
      });
      assert.equal(rows.size, 1);
    }

    {
      const { hostApi, createAttempts, rows } = followScheduler({
        supportsDedicatedSession: true,
        onCreate(args) {
          if (args.dedicatedSession) {
            return { ok: false, code: 'WORKTREE_UNAVAILABLE', message: 'git worktree lock held' };
          }
          return null;
        },
      });
      const rt = createPrRuntime({
        hostApi,
        kv: { prCard: { autoFollow: true, independentFollow: true } },
        github: richPrGraphql({ owner: 'taptap', repo: 'design', number: 307, headRefName: 'feat/locked' }),
      });
      const opened = await rt.tool({ repo: 'taptap/design', pr: 307, published: true, session_context: localCtx });
      assert.equal(opened.reply.result.follow_state, 'failed');
      assert.equal(opened.reply.result.follow_handoff, undefined);
      assert.match(opened.reply.result.note, /WORKTREE_UNAVAILABLE/);
      assert.equal(createAttempts.length, 2);
      assert.equal(rows.size, 0);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
test('plugin PR check validates access before creation and reads only the bound PR on each fire', async () => {
  for (const mode of ['ok', 'denied', 'permission']) {
    const { hostApi, rows, createAttempts } = followScheduler({ platform: 'darwin' });
    const read = [];
    const pluginId = '_root__cindy-github';
    const request = hostApi.node.request;
    hostApi.node.request = async message => {
      if (message.method === 'readFollowSnapshot') {
        read.push(message.params);
        return { ok: mode === 'ok' && message.params.runId !== 'expired', result: { login: 'reviewer' } };
      }
      const result = await request(message);
      if (message.method === 'followSkillDir') result.result.pluginId = pluginId;
      return result;
    };
    const runtime = createPrRuntime({ hostApi, github: prGraphql(), kv: { prCard: { autoFollow: true } },
      requestContext: async () => ({ ok: true, context: { locale: 'en' }, points: [{ id: 'will-schedule-run', active: mode !== 'permission' }] }) });
    const { reply } = await runtime.tool({ repo: 'octo/repo', pr: 42, published: true });
    if (mode !== 'ok') {
      assert.equal(createAttempts.length, 0);
      assert.equal(reply.result.follow_state, 'failed');
      assert.equal(read.length, mode === 'permission' ? 0 : 1);
      continue;
    }
    assert.equal(reply.result.follow_state, 'active');
    assert.equal(read.length, 1);
    const [row] = rows.values();
    assert.deepEqual(JSON.parse(JSON.stringify(row.preRunPlugin)), { pluginId, onFailure: 'block' });
    for (const runId of ['first', 'expired']) {
      await runtime.context.checkScheduledPr({ data: { scheduleId: row.id, runId }, hookId: runId });
      assert.equal(runtime.sent.at(-1).action, runId === 'first' ? 'allow' : 'block');
      assert.equal(read.at(-1).repo, 'octo/repo');
      assert.equal(read.at(-1).number, 42);
      assert.equal(read.at(-1).runId, runId);
    }
    await runtime.click(reply.result.card_id, 'pr:pause');
    assert.equal(row.status, 'paused');
    await runtime.click(reply.result.card_id, 'pr:resume');
    assert.equal(row.status, 'active');
    assert.equal(read.length, 4);
    await runtime.click(reply.result.card_id, 'pr:pause');
    delete row.preRunPlugin;
    await runtime.click(reply.result.card_id, 'pr:resume');
    assert.equal(rows.get(row.id).preRunPlugin.pluginId, pluginId);
    assert.equal(rows.get(row.id).status, 'active');
    assert.equal(createAttempts.length, 1);
  }
});

test('plugin PR snapshot crosses the scheduler boundary once without a gh executable or token', async t => {
  const { readFollowSnapshot } = (await import('../cindy-github/node/pr-read.cjs')).default;
  const dir = mkdtempSync(join(tmpdir(), 'follow-plugin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const url = 'https://github.com/octo/repo/pull/42';
  const target = { repo: 'octo/repo', number: 42, scheduleId: 'scheduled', runId: 'first' };
  const read = async req => {
    assert.equal(req.headers.Authorization, undefined);
    assert.ok(req.url.startsWith('https://api.github.com/'));
    let value;
    if (req.method === 'POST') {
      assert.equal(req.url, 'https://api.github.com/graphql');
      assert.match(JSON.parse(req.body).query, /^\s*query/);
      value = { data: { viewer: { login: 'reviewer' }, repository: { pullRequest: {
        state: 'OPEN', mergeStateStatus: 'CLEAN', baseRefName: 'main', headRefOid: 'abc',
        baseRef: { branchProtectionRule: null }, reviewThreads: { nodes: [] },
        commits: { nodes: [{ commit: { oid: 'abc', statusCheckRollup: null } }] },
      } } } };
    } else if (req.url.endsWith('/pulls/42')) {
      value = { state: 'open', html_url: url, head: { sha: 'abc' }, mergeable: true };
    } else {
      assert.match(req.url, /rules\/branches\/main/);
      value = [];
    }
    return { ok: true, status: 200, body: JSON.stringify(value) };
  };
  assert.deepEqual(await readFollowSnapshot(target, dir, read), { login: 'reviewer' });
  const { consumeSnapshot } = await import('../cindy-github/skills/pr/scripts/lib/plugin-snapshot.mjs');
  assert.equal(consumeSnapshot(dir, target.repo, 43, target), null);
  assert.equal(consumeSnapshot(dir, target.repo, 42, { ...target, runId: 'wrong' }), null);
  const run = spawnSync(process.execPath, [fileURLToPath(new URL('../cindy-github/skills/pr/scripts/pr-heartbeat-gate.mjs', import.meta.url)), url], {
    env: { PATH: '', HOME: dir, CINDY_PR_STATE_DIR: dir }, encoding: 'utf8',
    input: JSON.stringify({ event: 'schedule-pre-run', ...target }), timeout: 10000,
  });
  assert.ok([0, 2].includes(run.status), run.stderr + run.stdout);
  assert.doesNotMatch(run.stdout + run.stderr, /snapshot-failed|binary not found/);
  assert.match(run.stdout, /CINDY_PRECHECK_OK/);
  assert.equal(consumeSnapshot(dir, target.repo, 42, target), null);
  await assert.rejects(readFollowSnapshot({ repo: target.repo, number: 42 }, dir, async () => ({ ok: true, status: 401 })));
});

test('legacy follow checks the exact PR as the CLI viewer before scheduling', async () => {
  const target = { repo: 'octo/repo', number: 42 };
  for (const answer of [null, 'https://github.com/octo/repo/pull/43', 'https://github.com/Octo/Repo/pull/42']) {
    const result = await followWorker.prRuleViewer(target, async (bin, args) => {
      assert.equal(bin, 'gh');
      if (args[3] === 'user') return { stdout: 'reviewer' };
      assert.equal(args[3], 'repos/octo/repo/pulls/42');
      if (!answer) throw new Error('404');
      return { stdout: answer };
    });
    assert.equal(result.login, answer?.endsWith('/42') ? 'reviewer' : null);
  }
  const { hostApi, createAttempts } = followScheduler({ platform: 'darwin' });
  const request = hostApi.node.request;
  let checked;
  hostApi.node.request = async msg => {
    if (msg.method !== 'prRuleViewer') return request(msg);
    checked = msg.params;
    return { ok: true, result: { login: null } };
  };
  const runtime = createPrRuntime({ hostApi, github: prGraphql(), kv: { prCard: { autoFollow: true } } });
  await runtime.tool({ repo: target.repo, pr: target.number, published: true });
  assert.deepEqual({ ...checked }, target);
  assert.equal(createAttempts.length, 0);
});

test('scheduled plugin failures use gate retry counters, deduplication and shared REST limits', async t => {
  const { readFollowSnapshot } = (await import('../cindy-github/node/pr-read.cjs')).default;
  const { stateFilePath, readSharedRateLimit } = await import('../cindy-github/skills/pr/scripts/pr-heartbeat-gate.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'follow-backoff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = 'octo/repo';
  let requests = 0;
  async function fire(number, status) {
    const target = { repo, number, scheduleId: 'scheduled', runId: 'run-' + number + '-' + requests };
    assert.deepEqual(await readFollowSnapshot(target, dir, async () => {
      requests++;
      if (!status) throw new Error('private transport detail');
      return { status, headers: { 'retry-after': '600' } };
    }), { gatePending: true });
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('../cindy-github/skills/pr/scripts/pr-heartbeat-gate.mjs', import.meta.url)),
      'https://github.com/' + repo + '/pull/' + number], {
      env: { PATH: '', HOME: dir, CINDY_PR_STATE_DIR: dir }, encoding: 'utf8',
      input: JSON.stringify({ event: 'schedule-pre-run', ...target }), timeout: 10000,
    });
    const raw = readFileSync(stateFilePath(dir, repo, number), 'utf8');
    assert.doesNotMatch(raw + run.stderr, /private transport detail|binary not found/);
    return JSON.parse(raw);
  }
  for (let count = 1; count <= 3; count++) assert.equal((await fire(42)).consecutiveSnapshotFailures, count);
  const waiting = await fire(42);
  assert.equal(requests, 3);
  assert.equal(waiting.lastDecisionReason, 'snapshot-failure-backoff');
  assert.ok(waiting.snapshotFailureBackoffUntil > Date.now());
  assert.equal(Object.keys(waiting.snapshotFailureReports).length, 1);
  writeFileSync(stateFilePath(dir, repo, 42), JSON.stringify({ ...waiting, snapshotFailureBackoffUntil: 1 }));
  assert.equal((await fire(42)).lastDecision, 'skip');
  assert.equal(requests, 4);
  await fire(43, 429);
  assert.ok(readSharedRateLimit(dir, Date.now(), 'rest')?.until > Date.now());
  assert.equal((await fire(44)).lastDecisionReason, 'snapshot-failure-backoff');
  assert.equal(requests, 5);
});
