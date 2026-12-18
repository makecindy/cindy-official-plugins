import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const root = path.resolve(import.meta.dirname, '..', '..', 'kiro-acp');
const mainSource = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
const settingsSource = fs.readFileSync(path.join(root, 'settings.js'), 'utf8');

function makeChannelClass() {
  const instances = [];
  class FakeChannel {
    constructor(name) {
      this.name = name;
      this.posted = [];
      this.onmessage = null;
      instances.push(this);
    }
    postMessage(message) { this.posted.push(message); }
    deliver(message) { if (typeof this.onmessage === 'function') this.onmessage({ data: message }); }
  }
  return { FakeChannel, instances };
}

function tick(ms = 0) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Loads main.js in a vm with stubbed host APIs and returns a driver. */
async function loadMain({ detect, listModels, usageDetail, kv } = {}) {
  const { FakeChannel, instances } = makeChannelClass();
  const publishes = [];
  const fetchCalls = [];
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: (url, options) => {
      fetchCalls.push({ url, options });
      if (url === '/kv') {
        return Promise.resolve({ ok: Boolean(kv), status: kv ? 200 : 404, json: () => Promise.resolve(kv || null) });
      }
      if (url === '/harnesses') {
        publishes.push(JSON.parse(options.body));
        return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
      }
      return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve(null) });
    },
    cindy: {
      request: () => Promise.resolve({ ok: true, context: { locale: 'en' } }),
      node: {
        request: (request) => {
          if (request.method === 'detect') return Promise.resolve({ ok: true, result: typeof detect === 'function' ? detect() : detect });
          if (request.method === 'listModels') return listModels;
          if (request.method === 'usageDetail' && usageDetail) return usageDetail();
          return Promise.resolve({ ok: false });
        },
      },
      onHostMessage: () => {},
    },
    BroadcastChannel: FakeChannel,
  };
  vm.runInNewContext(mainSource, sandbox, { filename: 'main.js' });
  // Let the initial detect() finish.
  await tick(20);
  const channel = instances[0];
  return {
    channel,
    publishes,
    fetchCalls,
    async detectRequest(reqId, refreshModels) {
      channel.deliver({ type: 'detect-request', reqId, refreshModels });
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const result = channel.posted.find((m) => m.type === 'detect-result' && m.reqId === reqId);
        if (result) return result.snapshot;
        await tick(5);
      }
      throw new Error('detect-result not received');
    },
    async usageRequest(reqId) {
      channel.deliver({ type: 'usage-request', reqId, force: true });
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const result = channel.posted.find((m) => m.type === 'usage-result' && m.reqId === reqId);
        if (result) return result;
        await tick(5);
      }
      throw new Error('usage-result not received');
    },
    snapshots() {
      return channel.posted.filter((m) => m.type === 'snapshot-updated').map((m) => m.snapshot);
    },
  };
}

const AVAILABLE = {
  available: true,
  installed: true,
  source: 'auto',
  path: '/Users/test/.local/bin/kiro-cli',
  version: '3.8.2',
  auth: { state: 'signed-in', method: 'cli', identity: 'dev@example.test' },
};

test('main.js reports model probing, then ready, so the settings page can explain the empty picker', async () => {
  let resolveModels;
  const pendingModels = new Promise((resolve) => { resolveModels = resolve; });
  const driver = await loadMain({ detect: AVAILABLE, listModels: pendingModels });

  const snapshot = await driver.detectRequest('req-probe', false);
  assert.equal(snapshot.result.available, true);
  assert.equal(snapshot.modelsState, 'probing');
  assert.equal(snapshot.modelsCount, 0);

  resolveModels({
    ok: true,
    result: {
      supported: true,
      models: [
        { id: 'kimi-k3', name: 'kimi-k3', efforts: ['low', 'high', 'max'], defaultEffort: 'max' },
        { id: 'deepseek-3.2', name: 'deepseek-3.2' },
      ],
    },
  });
  await tick(20);

  const latest = driver.snapshots().at(-1);
  assert.equal(latest.modelsState, 'ready');
  assert.equal(latest.modelsCount, 2);
  const published = driver.publishes.at(-1).harnesses[0];
  assert.equal(published.available, true);
  assert.equal(published.reportsUsage, true);
  assert.equal(published.remoteWorkspace, true);
  assert.deepEqual(published.models.map((m) => m.id), ['kimi-k3', 'deepseek-3.2']);
});

test('main.js turns a model probe failure into a recoverable failed state', async () => {
  const driver = await loadMain({
    detect: AVAILABLE,
    listModels: Promise.resolve({ ok: false, errorCode: 'TIMEOUT', message: 'worker did not answer' }),
  });

  await driver.detectRequest('req-fail', false);
  await tick(20);
  const failed = driver.snapshots().at(-1);
  assert.equal(failed.result.available, true);
  assert.equal(failed.modelsState, 'failed');
  assert.equal(failed.modelsError, 'worker-failed');
  assert.equal(driver.publishes.at(-1).harnesses[0].available, true);

  // A forced re-check recovers once the probe answers again.
  const recovered = await loadMain({
    detect: AVAILABLE,
    listModels: Promise.resolve({ ok: true, result: { supported: true, models: [{ id: 'glm-5', name: 'glm-5' }] } }),
  });
  await recovered.detectRequest('req-ok', true);
  await tick(20);
  assert.equal(recovered.snapshots().at(-1).modelsState, 'ready');
  assert.equal(recovered.snapshots().at(-1).modelsCount, 1);
});

test('main.js reports not-signed-in when the model probe is refused, without keeping stale models', async () => {
  const driver = await loadMain({
    detect: AVAILABLE,
    listModels: Promise.resolve({ ok: true, result: { supported: false, reason: 'not-signed-in' } }),
  });

  await driver.detectRequest('req-auth', false);
  await tick(20);
  const signedOut = driver.snapshots().at(-1);
  assert.equal(signedOut.modelsState, 'not-signed-in');
  assert.equal(signedOut.result.available, false);
  assert.equal(signedOut.result.reason, 'not-signed-in');
  const published = driver.publishes.at(-1).harnesses[0];
  assert.equal(published.available, false);
  assert.equal(published.reason, 'not-signed-in');
  assert.equal(published.models, undefined);
});

test('main.js keeps cached models across a restart instead of showing an empty picker', async () => {
  const driver = await loadMain({
    detect: AVAILABLE,
    listModels: new Promise(() => {}),
    kv: { models: [{ id: 'kimi-k3', name: 'kimi-k3', efforts: ['low', 'high', 'max'] }], modelsListedAt: Date.now() },
  });
  const snapshot = await driver.detectRequest('req-cache', false);
  assert.equal(snapshot.modelsCount, 1);
  assert.equal(snapshot.modelsState, 'ready');
  assert.deepEqual(driver.publishes.at(-1).harnesses[0].models.map((m) => m.id), ['kimi-k3']);
});

test('main.js clears quota and ignores an older account response after detection changes', async () => {
  let account = AVAILABLE;
  let nextUsage = Promise.resolve({ ok: true, result: { ok: true, detail: { plan: 'KIRO PRO' } } });
  const driver = await loadMain({
    detect: () => account,
    listModels: Promise.resolve({ ok: true, result: { supported: true, models: [] } }),
    usageDetail: () => nextUsage,
  });
  const first = await driver.usageRequest('usage-a');
  assert.equal(first.snapshot.usageDetail.detail.plan, 'KIRO PRO');

  let finishOld;
  nextUsage = new Promise((resolve) => { finishOld = resolve; });
  const old = driver.usageRequest('usage-old');
  await tick(5);
  account = { ...AVAILABLE, auth: { ...AVAILABLE.auth, identity: 'other@example.test' } };
  const switched = await driver.detectRequest('detect-b', false);
  assert.equal(switched.usageDetail, null);
  nextUsage = Promise.resolve({ ok: true, result: { ok: true, detail: { plan: 'KIRO FREE' } } });
  const fresh = await driver.usageRequest('usage-b');
  assert.equal(fresh.snapshot.usageDetail.detail.plan, 'KIRO FREE');
  finishOld({ ok: true, result: { ok: true, detail: { plan: 'KIRO PRO' } } });
  const delayed = await old;
  assert.equal(delayed.snapshot.usageDetail.detail.plan, 'KIRO FREE');
  assert.equal(delayed.usageDetail.detail.plan, 'KIRO FREE');
});

class FakeElement {
  constructor(id) {
    this.id = id;
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.placeholder = '';
    this.attrs = {};
    this.listeners = {};
  }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  removeAttribute(name) { delete this.attrs[name]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  click() { for (const fn of this.listeners.click || []) fn({ preventDefault() {} }); }
}

/** Loads settings.js with a fake DOM and returns the rendered elements. */
async function loadSettings() {
  const ids = [
    'badge', 'label-version', 'label-path', 'label-auth', 'label-models', 'version', 'path',
    'auth', 'models', 'recheck', 'detail', 'note', 'guide', 'providers-row', 'open-providers',
    'providers-hint', 'path-title', 'path-status', 'path-form', 'path-input', 'path-save',
    'path-clear', 'path-help', 'path-feedback', 'foot',
  ];
  const elements = {};
  for (const id of ids) {
    const element = new FakeElement(id);
    elements[id] = element;
    const camel = id.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    elements[camel] = elements[camel] || element;
  }
  const { FakeChannel, instances } = makeChannelClass();
  const posted = [];
  const detectRequests = [];
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    crypto: { randomUUID: () => 'req-' + Math.random().toString(16).slice(2) },
    document: {
      documentElement: { lang: '' },
      activeElement: null,
      getElementById: (id) => elements[id] || null,
    },
    fetch: (url) => {
      if (url === '/harnesses/open-settings') return Promise.resolve({ ok: false, status: 405 });
      return Promise.resolve({ ok: true, status: 200 });
    },
    cindy: { request: () => Promise.resolve({ ok: true, context: { uiLocale: 'en' } }), onHostMessage: () => {} },
    BroadcastChannel: class extends FakeChannel {
      postMessage(message) {
        posted.push(message);
        if (message.type === 'usage-request') {
          setTimeout(() => {
            this.deliver({ type: 'usage-ack', reqId: message.reqId });
            this.deliver({ type: 'usage-result', reqId: message.reqId, usageDetail: { ok: false } });
          }, 1);
        }
        if (message.type === 'detect-request') {
          detectRequests.push(message);
          setTimeout(() => {
            this.deliver({ type: 'detect-ack', reqId: message.reqId });
            this.deliver({
              type: 'detect-result',
              reqId: message.reqId,
              snapshot: {
                ok: true,
                result: AVAILABLE,
                modelsCount: 0,
                modelsState: 'probing',
                checkedAt: Date.now(),
              },
            });
          }, 1);
        }
      }
    },
  };
  vm.runInNewContext(settingsSource, sandbox, { filename: 'settings.js' });
  await tick(30);
  const channel = instances[0];
  return { elements, channel, posted, detectRequests };
}

test('settings.js shows probing, failure, sign-in and ready states distinctly', async () => {
  const { elements, channel, posted } = await loadSettings();

  // Probing after install: ready engine, model list still being read.
  channel.deliver({
    type: 'snapshot-updated',
    snapshot: { ok: true, result: AVAILABLE, modelsCount: 0, modelsState: 'probing' },
  });
  assert.equal(elements.badge.textContent, 'Ready');
  assert.equal(elements.models.textContent, 'Reading model list…');
  assert.equal(elements.labelModels.hidden, false);
  assert.match(elements.note.textContent, /Default/);
  assert.equal(elements.note.hidden, false);

  // Probe failed: a recoverable warning, not a dead end.
  channel.deliver({
    type: 'snapshot-updated',
    snapshot: { ok: true, result: AVAILABLE, modelsCount: 0, modelsState: 'failed', modelsError: 'probe-failed' },
  });
  assert.equal(elements.models.textContent, 'Could not read models');
  assert.match(elements.note.textContent, /could not be read/);
  assert.match(elements.note.textContent, /probe-failed/);
  assert.equal(elements.note.attrs['data-tone'], 'warning');

  // Signed out: distinct badge + login guide.
  channel.deliver({
    type: 'snapshot-updated',
    snapshot: {
      ok: true,
      result: { ...AVAILABLE, available: false, reason: 'not-signed-in', message: 'Sign in with kiro-cli login.' },
      modelsCount: 0,
      modelsState: 'not-signed-in',
    },
  });
  assert.equal(elements.badge.textContent, 'Sign-in required');
  assert.equal(elements.guide.hidden, false);
  assert.match(elements.guide.textContent, /kiro-cli login/);

  // Ready: model count is shown.
  channel.deliver({
    type: 'snapshot-updated',
    snapshot: { ok: true, result: AVAILABLE, modelsCount: 6, modelsState: 'ready' },
  });
  assert.equal(elements.models.textContent, '6 discovered');
  assert.equal(elements.note.hidden, true);

  // The re-check button reuses the same detect path with a forced model refresh.
  const before = posted.filter((m) => m.type === 'detect-request').length;
  elements.recheck.click();
  await tick(20);
  const requests = posted.filter((m) => m.type === 'detect-request');
  assert.equal(requests.length, before + 1);
  assert.equal(requests.at(-1).refreshModels, true);
});

test('settings.js explains a not-signed-in snapshot even before the model probe publishes', async () => {
  const { elements, channel } = await loadSettings();
  channel.deliver({
    type: 'snapshot-updated',
    snapshot: {
      ok: true,
      result: AVAILABLE,
      modelsCount: 0,
      modelsState: 'not-signed-in',
    },
  });
  assert.equal(elements.badge.textContent, 'Sign-in required');
  assert.equal(elements.models.hidden, true);
  assert.equal(elements.guide.hidden, false);
});
