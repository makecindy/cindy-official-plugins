import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..', '..');
const mainSource = fs.readFileSync(path.join(root, 'kiro-acp', 'main.js'), 'utf8');
const settingsSource = fs.readFileSync(path.join(root, 'kiro-acp', 'settings.js'), 'utf8');
const settingsHtml = fs.readFileSync(path.join(root, 'kiro-acp', 'settings.html'), 'utf8');

const AVAILABLE = {
  available: true,
  installed: true,
  source: 'auto',
  path: '/Users/test/.local/bin/kiro-cli',
  version: '3.10.0',
  auth: { state: 'signed-in', method: 'cli' },
};

function tick(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeChannelClass(onPost) {
  const instances = [];
  class FakeChannel {
    constructor(name) {
      this.name = name;
      this.posted = [];
      this.onmessage = null;
      instances.push(this);
    }
    postMessage(message) {
      this.posted.push(message);
      if (typeof onPost === 'function') onPost(message);
    }
    deliver(message) { if (typeof this.onmessage === 'function') this.onmessage({ data: message }); }
  }
  return { FakeChannel, instances };
}

test('settings.js and settings.html cover every DOM id and all four COPY dictionaries have identical keys', () => {
  const htmlIds = new Set([...settingsHtml.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  for (const match of settingsSource.matchAll(/document\.getElementById\('([^']+)'\)/g)) {
    assert.ok(htmlIds.has(match[1]), `settings.js references missing DOM id "${match[1]}"`);
  }
  const match = settingsSource.match(/var COPY = (\{[\s\S]*?\n  \});/);
  assert.ok(match, 'COPY dictionary found in settings.js');
  const copy = vm.runInNewContext(`(${match[1]})`);
  const enKeys = Object.keys(copy.en).sort();
  for (const locale of ['zh-CN', 'ja', 'ko']) {
    assert.ok(copy[locale], `locale ${locale} exists`);
    assert.deepEqual(Object.keys(copy[locale]).sort(), enKeys, `locale ${locale} keys must match en`);
    for (const key of enKeys) {
      assert.ok(copy[locale][key] !== undefined && copy[locale][key] !== '', `${locale}.${key} must not be empty`);
    }
  }
  for (const key of ['cliTitle', 'cliDesc', 'checkUpdate', 'updatingCli', 'cancelUpdate', 'cliCancelled', 'cliManualUpdate']) {
    assert.ok(enKeys.includes(key), `missing CLI copy key ${key}`);
  }
  assert.doesNotMatch(settingsHtml, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(settingsHtml, /\son[a-z]+\s*=/i);
});

async function loadMain() {
  const posted = [];
  const { FakeChannel, instances } = makeChannelClass((message) => posted.push(message));
  const publishes = [];
  const nodeRequests = [];
  const hostListeners = [];
  const pendingCli = [];
  let detectCalls = 0;

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Object,
    Array,
    String,
    Boolean,
    Number,
    Date,
    Math,
    JSON,
    Error,
    fetch: (url, options = {}) => {
      if (url === '/kv' && (!options.method || options.method === 'GET')) {
        return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve(null) });
      }
      if (url === '/kv' && options.method === 'PUT') return Promise.resolve({ ok: true, status: 200 });
      if (url === '/harnesses' && options.method === 'PUT') {
        publishes.push(JSON.parse(options.body));
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve(null) });
    },
    cindy: {
      request: () => Promise.resolve({ ok: true, context: { locale: 'en' } }),
      onHostMessage: (fn) => hostListeners.push(fn),
      node: {
        request: (request) => {
          nodeRequests.push(request);
          if (request.method === 'detect') {
            detectCalls++;
            return Promise.resolve({ ok: true, result: AVAILABLE });
          }
          if (request.method === 'listModels') {
            return Promise.resolve({ ok: true, result: { supported: true, models: [], modes: ['default'] } });
          }
          if (request.method === 'cliMaintenance') {
            return new Promise((resolve, reject) => pendingCli.push({ request, resolve, reject }));
          }
          if (request.method === 'cliMaintenanceCancel') {
            return Promise.resolve({ ok: true, result: { ok: true, cancelled: true } });
          }
          return Promise.resolve({ ok: true, result: { ok: true } });
        },
      },
    },
    BroadcastChannel: FakeChannel,
  };
  vm.runInNewContext(mainSource, sandbox, { filename: 'main.js' });
  await tick(40);
  return {
    channel: instances[0],
    posted,
    publishes,
    nodeRequests,
    hostListeners,
    pendingCli,
    detectCalls: () => detectCalls,
    deliver: (message) => {
      instances[0].deliver(message);
    },
  };
}

test('main.js handles cliMaintenance RPCs, cli-state broadcasts, sanitized progress, and cancel', async () => {
  const driver = await loadMain();
  const lastCliState = () => driver.posted.filter((message) => message.type === 'cli-state').at(-1)?.cliState;

  driver.deliver({ type: 'cli-maintenance-request', reqId: 'check-1', action: 'check' });
  await tick(10);
  assert.ok(driver.posted.some((message) => message.type === 'cli-maintenance-ack' && message.reqId === 'check-1'));
  assert.equal(driver.pendingCli.length, 1);
  const checkRequest = driver.pendingCli[0].request;
  assert.equal(checkRequest.params.action, 'check');
  assert.equal(checkRequest.timeoutMs, 40000);
  assert.equal(Object.hasOwn(checkRequest, 'maxTotalMs'), false);
  assert.equal(lastCliState().busy, true);
  assert.equal(lastCliState().op, 'check');

  driver.pendingCli.shift().resolve({
    ok: true,
    result: {
      ok: true,
      state: 'newer',
      currentVersion: '3.10.0',
      latestVersion: '3.11.0',
      cliPath: AVAILABLE.path,
      installUrl: 'https://kiro.dev/cli/',
      installCommand: 'curl -fsSL https://cli.kiro.dev/install | bash',
    },
  });
  await tick(20);
  let state = lastCliState();
  assert.equal(state.busy, false);
  assert.equal(state.state, 'newer');
  assert.equal(state.error, null);
  assert.equal(state.currentVersion, '3.10.0');
  assert.equal(state.latestVersion, '3.11.0');
  assert.equal(state.cliPath, AVAILABLE.path);
  assert.equal(typeof state.checkedAt, 'number');

  const listener = driver.hostListeners[0];
  assert.equal(typeof listener, 'function');
  listener({
    type: 'event',
    name: 'node-notification',
    method: 'cli-progress',
    params: {
      op: 'update',
      events: [
        { kind: 'step', stage: 'updating', message: 'Running kiro-cli update...' },
        { kind: 'log', line: 'Authorization: Bearer supersecret123456' },
        { kind: 'log', line: 'token=abc123' },
      ],
    },
  });
  state = lastCliState();
  assert.ok(state.logs.includes('Running kiro-cli update...'));
  const serializedLogs = state.logs.join('\n');
  assert.doesNotMatch(serializedLogs, /supersecret123456|abc123/);
  assert.match(serializedLogs, /Bearer \[REDACTED\]/);
  assert.match(serializedLogs, /token=\[REDACTED\]/);

  const beforeUpdate = driver.nodeRequests.filter((request) => request.method === 'cliMaintenance').length;
  driver.deliver({ type: 'cli-maintenance-request', reqId: 'update-1', action: 'update' });
  await tick(10);
  assert.equal(driver.pendingCli.length, 1);
  const updateRequest = driver.pendingCli[0].request;
  assert.equal(updateRequest.params.action, 'update');
  assert.equal(updateRequest.params.expectedCliPath, AVAILABLE.path);
  assert.equal(updateRequest.timeoutMs, 30000);
  assert.equal(updateRequest.maxTotalMs, 300000);
  assert.equal(lastCliState().busy, true);
  assert.equal(lastCliState().op, 'update');
  assert.equal(lastCliState().logs.length, 0);
  listener({
    type: 'event',
    name: 'node-notification',
    method: 'cli-progress',
    params: { op: 'update', events: [{ kind: 'step', stage: 'updating', message: 'Running kiro-cli update...' }] },
  });
  assert.ok(lastCliState().logs.includes('Running kiro-cli update...'));

  driver.deliver({ type: 'cli-maintenance-request', reqId: 'update-2', action: 'update' });
  await tick(10);
  assert.equal(
    driver.nodeRequests.filter((request) => request.method === 'cliMaintenance').length,
    beforeUpdate + 1,
    'a concurrent CLI request must not start another worker request',
  );
  assert.equal(driver.pendingCli.length, 1);

  driver.pendingCli.shift().resolve({
    ok: true,
    result: { ok: true, state: 'installed', previousVersion: '3.10.0', version: '3.11.0', cliPath: AVAILABLE.path },
  });
  await tick(50);
  state = lastCliState();
  assert.equal(state.busy, false);
  assert.equal(state.state, 'installed');
  assert.equal(state.currentVersion, '3.11.0');
  assert.equal(state.latestVersion, '3.11.0');
  assert.equal(state.cliPath, AVAILABLE.path);
  assert.ok(state.logs.includes('Running kiro-cli update...'));
  assert.ok(driver.detectCalls() >= 2, 'successful update must refresh engine status');

  driver.deliver({ type: 'cli-maintenance-request', reqId: 'check-2', action: 'check' });
  await tick(10);
  assert.equal(driver.pendingCli.length, 1);
  driver.pendingCli.shift().resolve({
    ok: true,
    result: {
      ok: true,
      state: 'newer',
      currentVersion: '3.11.0',
      latestVersion: '3.12.0',
      cliPath: AVAILABLE.path,
    },
  });
  await tick(20);
  assert.equal(lastCliState().state, 'newer');

  driver.deliver({ type: 'cli-maintenance-request', reqId: 'update-3', action: 'update' });
  await tick(10);
  assert.equal(driver.pendingCli.length, 1);
  driver.deliver({ type: 'cli-maintenance-request', reqId: 'cancel-1', action: 'cancel' });
  await tick(10);
  assert.ok(driver.posted.some((message) => message.type === 'cli-maintenance-ack' && message.reqId === 'cancel-1'));
  assert.ok(driver.nodeRequests.some((request) => request.method === 'cliMaintenanceCancel'));
  driver.pendingCli.shift().resolve({
    ok: true,
    result: { ok: false, state: 'cancelled', error: 'cancelled', detail: 'Update cancelled.' },
  });
  await tick(20);
  state = lastCliState();
  assert.equal(state.busy, false);
  assert.equal(state.state, 'cancelled');
  assert.equal(state.error, 'cancelled');
});

test('main.js clears stale CLI update state after a path change and blocks stale updates', async () => {
  const driver = await loadMain();
  const lastCliState = () => driver.posted.filter((message) => message.type === 'cli-state').at(-1)?.cliState;

  driver.deliver({ type: 'cli-maintenance-request', reqId: 'check-path-1', action: 'check' });
  await tick(10);
  driver.pendingCli.shift().resolve({
    ok: true,
    result: {
      ok: true,
      state: 'newer',
      currentVersion: '3.10.0',
      latestVersion: '3.11.0',
      cliPath: '/opt/kiro-a/kiro-cli',
    },
  });
  await tick(20);
  assert.equal(lastCliState().state, 'newer');
  assert.equal(lastCliState().cliPath, '/opt/kiro-a/kiro-cli');

  driver.deliver({ type: 'path-request', reqId: 'path-1', op: 'set', path: '/opt/kiro-b/kiro-cli' });
  await tick(40);
  assert.ok(driver.nodeRequests.some((request) => request.method === 'setKiroPath'));
  assert.equal(lastCliState().state, 'unknown');
  assert.equal(lastCliState().cliPath, null);
  assert.equal(lastCliState().busy, false);

  const before = driver.nodeRequests.filter((request) => request.method === 'cliMaintenance').length;
  driver.deliver({ type: 'cli-maintenance-request', reqId: 'update-stale-1', action: 'update' });
  await tick(20);
  assert.equal(
    driver.nodeRequests.filter((request) => request.method === 'cliMaintenance').length,
    before,
    'a stale update after a path change must not reach the worker',
  );
  assert.equal(lastCliState().busy, false);
});

function makeFakeElement(id) {
  return {
    id,
    _textContent: '',
    children: [],
    hidden: false,
    disabled: false,
    value: '',
    className: '',
    style: {},
    attrs: {},
    listeners: {},
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    get textContent() { return this._textContent + this.children.map((child) => child.textContent).join(''); },
    set textContent(value) { this._textContent = String(value); this.children = []; },
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(name, value) { this.attrs[name] = String(value); },
    removeAttribute(name) { delete this.attrs[name]; },
    getAttribute(name) { return this.attrs[name]; },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    click() {
      if (this.disabled) return;
      for (const fn of this.listeners.click || []) fn({ preventDefault() {} });
    },
    trigger(type) {
      for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, target: this });
    },
  };
}

async function loadSettings({ locale = 'en' } = {}) {
  const ids = [...settingsHtml.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
  const elements = {};
  for (const id of ids) elements[id] = makeFakeElement(id);
  const { FakeChannel, instances } = makeChannelClass();
  const posted = [];
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Object,
    Array,
    String,
    Boolean,
    Number,
    Math,
    JSON,
    Error,
    crypto: { randomUUID: () => 'req-' + Math.random().toString(16).slice(2) },
    document: {
      documentElement: { lang: '' },
      activeElement: null,
      getElementById: (id) => elements[id] || null,
      createElement: (tag) => makeFakeElement(tag),
    },
    fetch: (url) => {
      if (url === '/harnesses/open-settings') return Promise.resolve({ ok: false, status: 405 });
      return Promise.resolve({ ok: true, status: 200 });
    },
    cindy: {
      request: () => Promise.resolve({ ok: true, context: { uiLocale: locale } }),
      onHostMessage: () => {},
    },
    BroadcastChannel: class extends FakeChannel {
      postMessage(message) {
        posted.push(message);
        const channel = this;
        if (message.type === 'detect-request') {
          setTimeout(() => {
            channel.deliver({ type: 'detect-ack', reqId: message.reqId });
            channel.deliver({
              type: 'detect-result',
              reqId: message.reqId,
              snapshot: {
                ok: true,
                result: AVAILABLE,
                modelsCount: 0,
                modelsState: 'ready',
                checkedAt: Date.now(),
                engineMode: 'auto',
              },
            });
          }, 1);
        }
        if (message.type === 'usage-request') {
          setTimeout(() => {
            channel.deliver({ type: 'usage-ack', reqId: message.reqId });
            channel.deliver({ type: 'usage-result', reqId: message.reqId, usageDetail: { ok: false } });
          }, 1);
        }
        if (message.type === 'cli-maintenance-request') {
          setTimeout(() => {
            channel.deliver({ type: 'cli-maintenance-ack', reqId: message.reqId });
          }, 1);
        }
      }
    },
  };
  vm.runInNewContext(settingsSource, sandbox, { filename: 'settings.js' });
  await tick(40);
  const channel = instances[0];
  return {
    elements,
    posted,
    deliver: (message) => channel.deliver(message),
    deliverCliState: (cliState) => channel.deliver({ type: 'cli-state', cliState }),
  };
}

test('settings.js drives CLI check/update/cancel UI and renders errors, guidance, and logs', async () => {
  const ui = await loadSettings();
  const el = ui.elements;
  assert.equal(el['cli-title'].textContent, 'CLI updates');
  assert.equal(el['cli-check'].textContent, 'Check for updates');
  assert.equal(el['cli-update'].hidden, true);
  assert.equal(el['cli-cancel'].hidden, true);
  assert.equal(el['cli-log'].hidden, true);

  el['cli-check'].click();
  let request = ui.posted.filter((message) => message.type === 'cli-maintenance-request').at(-1);
  assert.equal(request.action, 'check');
  assert.equal(el['cli-check'].disabled, true);
  assert.equal(el['cli-check'].textContent, 'Checking for updates…');
  assert.equal(el['cli-cancel'].hidden, false);

  ui.deliverCliState({ busy: true, op: 'check', state: 'unknown', logs: [], error: null });
  await tick(5);
  assert.equal(el['cli-feedback'].textContent, 'Checking for updates…');

  ui.deliverCliState({
    busy: false,
    op: 'check',
    state: 'newer',
    currentVersion: '3.10.0',
    latestVersion: '3.11.0',
    cliPath: '/Users/test/.local/bin/kiro-cli',
    error: null,
    checkedAt: Date.now(),
    installUrl: 'https://kiro.dev/cli/',
    installCommand: 'curl -fsSL https://cli.kiro.dev/install | bash',
    logs: [],
  });
  await tick(5);
  assert.equal(el['cli-update'].hidden, false);
  assert.equal(el['cli-update'].textContent, 'Update to v3.11.0');
  assert.equal(el['cli-check'].disabled, false);
  assert.equal(el['cli-feedback'].textContent, 'Update available: v3.10.0 → v3.11.0');
  assert.equal(el['cli-cancel'].hidden, true);

  el['cli-update'].click();
  request = ui.posted.filter((message) => message.type === 'cli-maintenance-request').at(-1);
  assert.equal(request.action, 'update');
  assert.equal(el['cli-update'].textContent, 'Updating kiro-cli…');
  assert.equal(el['cli-cancel'].hidden, false);
  assert.equal(el['cli-cancel'].textContent, 'Cancel');
  assert.equal(el['cli-check'].disabled, true);

  ui.deliverCliState({
    busy: true,
    op: 'update',
    state: 'unknown',
    logs: ['Running kiro-cli update...'],
    stage: 'updating',
    detail: 'Running kiro-cli update...',
    error: null,
  });
  await tick(5);
  assert.equal(el['cli-feedback'].textContent, 'Updating kiro-cli…');
  assert.equal(el['cli-log'].hidden, false);
  assert.equal(el['cli-log'].textContent, 'Running kiro-cli update...');
  assert.equal(el['cli-cancel'].textContent, 'Cancel');

  el['cli-cancel'].click();
  request = ui.posted.filter((message) => message.type === 'cli-maintenance-request').at(-1);
  assert.equal(request.action, 'cancel');
  assert.equal(el['cli-cancel'].textContent, 'Cancelling…');
  assert.equal(el['cli-cancel'].disabled, true);

  ui.deliverCliState({
    busy: false,
    op: 'update',
    state: 'cancelled',
    error: 'cancelled',
    detail: 'Update cancelled.',
    checkedAt: Date.now(),
    logs: ['Running kiro-cli update...'],
  });
  await tick(5);
  assert.equal(el['cli-feedback'].textContent, 'Operation cancelled.');
  assert.equal(el['cli-cancel'].hidden, true);
  assert.equal(el['cli-update'].hidden, true);
  assert.equal(el['cli-check'].disabled, false);
  assert.equal(el['cli-log'].textContent, 'Running kiro-cli update...');

  ui.deliverCliState({
    busy: false,
    op: 'update',
    state: 'installed',
    currentVersion: '3.11.0',
    latestVersion: '3.11.0',
    error: null,
    checkedAt: Date.now(),
    logs: ['Running kiro-cli update...'],
  });
  await tick(5);
  assert.equal(el['cli-feedback'].textContent, 'kiro-cli updated to v3.11.0.');

  ui.deliverCliState({
    busy: false,
    op: 'check',
    state: 'current',
    currentVersion: '3.11.0',
    latestVersion: '3.11.0',
    error: null,
    checkedAt: Date.now(),
    logs: [],
  });
  await tick(5);
  assert.equal(el['cli-feedback'].textContent, 'kiro-cli is up to date (v3.11.0).');
  assert.equal(el['cli-update'].hidden, true);
  const countBefore = ui.posted.filter((message) => message.type === 'cli-maintenance-request').length;
  el['cli-update'].click();
  assert.equal(
    ui.posted.filter((message) => message.type === 'cli-maintenance-request').length,
    countBefore,
    'update cannot start when no newer version is offered',
  );

  ui.deliverCliState({
    busy: false,
    op: 'check',
    state: 'unsupported',
    error: 'unsupported',
    currentVersion: '3.11.0',
    detail: 'Self-update is not supported',
    installUrl: 'https://kiro.dev/cli/',
    installCommand: 'curl -fsSL https://cli.kiro.dev/install | bash',
    checkedAt: Date.now(),
    logs: [],
  });
  await tick(5);
  assert.match(el['cli-feedback'].textContent, /In-place update is not supported/);
  assert.match(el['cli-feedback'].textContent, /https:\/\/kiro\.dev\/cli\//);
  assert.equal(el['cli-feedback'].attrs['data-tone'], 'warning');

  ui.deliverCliState({
    busy: false,
    op: 'check',
    state: 'missing',
    error: null,
    currentVersion: null,
    detail: null,
    installUrl: 'https://kiro.dev/cli/',
    installCommand: 'curl -fsSL https://cli.kiro.dev/install | bash',
    checkedAt: Date.now(),
    logs: [],
  });
  await tick(5);
  assert.match(el['cli-feedback'].textContent, /kiro-cli is not installed/);
  assert.match(el['cli-feedback'].textContent, /curl -fsSL/);
  assert.equal(el['cli-feedback'].attrs['data-tone'], 'warning');

  ui.deliverCliState({
    busy: false,
    op: 'update',
    state: 'unknown',
    error: 'update-failed',
    detail: 'permission denied',
    checkedAt: Date.now(),
    logs: [],
  });
  await tick(5);
  assert.equal(el['cli-feedback'].textContent, 'CLI update failed: permission denied');
  assert.equal(el['cli-feedback'].attrs['data-tone'], 'error');
});

test('settings.js clears stale CLI update state after a successful path change', async () => {
  const ui = await loadSettings();
  const el = ui.elements;
  ui.deliverCliState({
    busy: false,
    op: 'check',
    state: 'newer',
    currentVersion: '3.10.0',
    latestVersion: '3.11.0',
    cliPath: '/opt/kiro-a/kiro-cli',
    error: null,
    checkedAt: Date.now(),
    logs: ['Update available'],
  });
  await tick(5);
  assert.equal(el['cli-update'].hidden, false);

  el['path-input'].value = '/opt/kiro-b/kiro-cli';
  el['path-form'].trigger('submit');
  await tick(5);
  const pathRequest = ui.posted.filter((message) => message.type === 'path-request').at(-1);
  assert.ok(pathRequest);
  ui.deliver({
    type: 'path-result',
    reqId: pathRequest.reqId,
    result: { ok: true, path: '/opt/kiro-b/kiro-cli', version: '3.10.0' },
  });
  await tick(5);
  assert.equal(el['cli-update'].hidden, true);
  assert.equal(el['cli-feedback'].textContent, '');
  assert.equal(el['path-feedback'].textContent, 'Saved. Using this kiro-cli.');

  const countBefore = ui.posted.filter((message) => message.type === 'cli-maintenance-request').length;
  el['cli-update'].click();
  assert.equal(
    ui.posted.filter((message) => message.type === 'cli-maintenance-request').length,
    countBefore,
    'stale update state must not start after a path change',
  );
});

test('settings.js localizes the CLI maintenance section in all four supported languages', async () => {
  const expected = {
    en: ['CLI updates', 'Check for updates'],
    'zh-CN': ['CLI 更新', '检查更新'],
    ja: ['CLI の更新', '更新を確認'],
    ko: ['CLI 업데이트', '업데이트 확인'],
  };
  for (const [locale, [title, check]] of Object.entries(expected)) {
    const ui = await loadSettings({ locale });
    assert.equal(ui.elements['cli-title'].textContent, title, `${locale} title`);
    assert.equal(ui.elements['cli-check'].textContent, check, `${locale} check button`);
    assert.ok(ui.elements['cli-desc'].textContent.trim().length > 0, `${locale} description`);
  }
});
