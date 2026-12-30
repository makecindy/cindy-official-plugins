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
async function loadMain({ timer = setTimeout, delayPut, detect, listModels, usageDetail, diagnostics, setEngineMode, kv } = {}) {
  const { FakeChannel, instances } = makeChannelClass();
  const publishes = [];
  const fetchCalls = [];
  const nodeRequests = [];
  const hostListeners = [];
  const sandbox = {
    console,
    setTimeout: timer,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: (url, options) => {
      fetchCalls.push({ url, options });
      if (delayPut && options?.method === 'PUT') {
        const delay = delayPut(url, JSON.parse(options.body));
        if (delay) return delay;
      }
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
          nodeRequests.push(request);
          if (request.method === 'detect') return Promise.resolve({ ok: true, result: typeof detect === 'function' ? detect() : detect });
          if (request.method === 'listModels') return typeof listModels === 'function' ? listModels(request) : listModels;
          if (request.method === 'usageDetail' && usageDetail) return usageDetail();
          if (request.method === 'diagnostics' && diagnostics) return diagnostics();
          if (request.method === 'setEngineMode' && setEngineMode) return setEngineMode(request.params && request.params.mode, request);
          return Promise.resolve({ ok: false });
        },
      },
      onHostMessage: (fn) => hostListeners.push(fn),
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
    nodeRequests,
    hostMessage(message) {
      for (const listener of hostListeners) listener(message);
    },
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
    async diagnosticsRequest(reqId) {
      channel.deliver({ type: 'diagnostics-request', reqId });
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const result = channel.posted.find((m) => m.type === 'diagnostics-result' && m.reqId === reqId);
        if (result) return result;
        await tick(5);
      }
      throw new Error('diagnostics-result not received');
    },
    async engineModeRequest(reqId, mode) {
      channel.deliver({ type: 'engine-mode-request', reqId, mode });
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        const result = channel.posted.find((m) => m.type === 'engine-mode-result' && m.reqId === reqId);
        if (result) return result;
        await tick(5);
      }
      throw new Error('engine-mode-result not received');
    },
    snapshots() {
      return channel.posted.filter((m) => m.type === 'snapshot-updated').map((m) => m.snapshot);
    },
  };
}

const AVAILABLE = {
  modelOwner: 'owner', modelEpoch: 'epoch',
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
      supported: true, modelOwner: 'owner', modelEpoch: 'epoch',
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
  assert.equal(published.hostToolsOnly, true);
  assert.equal(Object.hasOwn(published, 'guestWorkspace'), false);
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
    listModels: Promise.resolve({ ok: true, result: { supported: true, modelOwner: 'owner', modelEpoch: 'epoch', models: [{ id: 'glm-5', name: 'glm-5' }] } }),
  });
  await recovered.detectRequest('req-ok', true);
  await tick(20);
  assert.equal(recovered.snapshots().at(-1).modelsState, 'ready');
  assert.equal(recovered.snapshots().at(-1).modelsCount, 1);
});

test('main.js keeps account pool available when default login is signed out, without publishing stale models', async () => {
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
  assert.equal(published.available, true);
  assert.equal(published.reason, undefined);
  assert.deepEqual(published.accounts.methods.map((m) => m.id), ['kiro-google', 'kiro-github']);
  assert.deepEqual(published.accounts.methods.map((m) => m.kind), ['browser', 'browser']);
  assert.deepEqual(published.accounts.methods.map((m) => m.label), ['Google sign-in', 'GitHub sign-in']);
  assert.equal(published.models, undefined);
});

test('main.js keeps cached models across a restart instead of showing an empty picker', async () => {
  const driver = await loadMain({
    detect: AVAILABLE,
    listModels: new Promise(() => {}),
    kv: { modelOwner: 'owner', models: [{ id: 'kimi-k3', name: 'kimi-k3', efforts: ['low', 'high', 'max'] }], modelsListedAt: Date.now() },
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
    listModels: Promise.resolve({ ok: true, result: { supported: true, modelOwner: 'owner', modelEpoch: 'epoch', models: [] } }),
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
    this.children = [];
    this.style = {};
    this.textContent = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.placeholder = '';
    this.attrs = {};
    this.listeners = {};
  }
  get textContent() { return this._textContent + this.children.map((child) => child.textContent).join(''); }
  set textContent(value) {
    this._textContent = String(value);
    this.children = [];
  }
  appendChild(child) { this.children.push(child); return child; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  removeAttribute(name) { delete this.attrs[name]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  click() { for (const fn of this.listeners.click || []) fn({ preventDefault() {} }); }
  trigger(type) { for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, target: this }); }
}

/** Loads settings.js with a fake DOM and returns the rendered elements. */
async function loadSettings({ manualUsage = false, diagnostics = null, clipboard = null } = {}) {
  const ids = [
    'badge', 'label-version', 'label-path', 'label-auth', 'label-models', 'version', 'path',
    'auth', 'models', 'recheck', 'detail', 'note', 'guide', 'providers-row', 'open-providers',
    'providers-hint', 'path-title', 'path-status', 'path-form', 'path-input', 'path-save',
    'path-clear', 'path-help', 'path-feedback', 'foot',
    'usage-section', 'usage-title', 'usage-status', 'usage-refresh', 'usage-bars', 'usage-note',
    'diag-title', 'diag-desc', 'diag-status', 'diag-run', 'diag-output', 'diag-copy-row',
    'diag-copy', 'diag-note',
    'engine-title', 'engine-status', 'engine-select', 'engine-option-auto', 'engine-option-v3',
    'engine-option-v2', 'engine-help', 'engine-feedback',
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
  const diagnosticsRequests = [];
  const resultTimers = new Map();
  const sandbox = {
    console,
    setTimeout: (fn, ms) => {
      if (ms !== 32000 && ms !== 60000) return setTimeout(fn, ms);
      const timer = Symbol('result-timeout');
      resultTimers.set(timer, { fn, ms });
      return timer;
    },
    clearTimeout: (timer) => {
      if (!resultTimers.delete(timer)) clearTimeout(timer);
    },
    setInterval,
    clearInterval,
    crypto: { randomUUID: () => 'req-' + Math.random().toString(16).slice(2) },
    document: {
      documentElement: { lang: '' },
      activeElement: null,
      getElementById: (id) => elements[id] || null,
      createElement: (tag) => new FakeElement(tag),
    },
    fetch: (url) => {
      if (url === '/harnesses/open-settings') return Promise.resolve({ ok: false, status: 405 });
      return Promise.resolve({ ok: true, status: 200 });
    },
    cindy: { request: () => Promise.resolve({ ok: true, context: { uiLocale: 'en' } }), onHostMessage: () => {} },
    ...(clipboard ? {
      navigator: {
        clipboard: {
          writeText: (text) => {
            clipboard.push(text);
            return Promise.resolve();
          },
        },
      },
    } : {}),
    BroadcastChannel: class extends FakeChannel {
      postMessage(message) {
        posted.push(message);
        if (message.type === 'usage-request') {
          setTimeout(() => {
            this.deliver({ type: 'usage-ack', reqId: message.reqId });
            if (!manualUsage) this.deliver({ type: 'usage-result', reqId: message.reqId, usageDetail: { ok: false } });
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
        if (message.type === 'diagnostics-request') {
          diagnosticsRequests.push(message);
          setTimeout(() => {
            this.deliver({ type: 'diagnostics-ack', reqId: message.reqId });
            if (diagnostics) {
              this.deliver({ type: 'diagnostics-result', reqId: message.reqId, diagnostics });
            }
          }, 1);
        }
      }
    },
  };
  vm.runInNewContext(settingsSource, sandbox, { filename: 'settings.js' });
  await tick(30);
  const channel = instances[0];
  return {
    elements, channel, posted, detectRequests, diagnosticsRequests, resultTimers,
    engineRequests: () => posted.filter((m) => m.type === 'engine-mode-request'),
    async respondEngineMode(request, result, snapshot) {
      channel.deliver({ type: 'engine-mode-ack', reqId: request.reqId });
      channel.deliver({ type: 'engine-mode-result', reqId: request.reqId, result, snapshot });
      await tick();
    },
    usageRequests: () => posted.filter((m) => m.type === 'usage-request'),
    async respondUsage(request, usageDetail, snapshot) {
      channel.deliver({ type: 'usage-result', reqId: request.reqId, usageDetail, snapshot });
      await tick();
    },
    async expireUsageRequest() {
      assert.equal(resultTimers.size, 1, 'only the outstanding usage request may expire');
      const [timer, entry] = resultTimers.entries().next().value;
      assert.equal(entry.ms, 60000, 'usage result timeout must outlast the slow worker probe');
      resultTimers.delete(timer);
      entry.fn();
      await tick();
    },
  };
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


function quota(plan, remaining, total) {
  return {
    ok: true,
    detail: {
      plan,
      planCredits: { remaining, total, remainingPercent: Math.round(remaining / total * 100) },
    },
  };
}

function quotaSnapshot(result, usageDetail) {
  return { ok: true, result, modelsCount: 1, modelsState: 'ready', usageDetail };
}

function assertRenderedQuota(elements, plan, balance, width) {
  assert.equal(elements.usageSection.hidden, false);
  assert.equal(elements.usageStatus.textContent, plan);
  assert.equal(elements.usageBars.children.length, 1);
  const [header, track] = elements.usageBars.children[0].children;
  assert.equal(header.children[0].textContent, plan);
  assert.equal(header.children[1].textContent, balance);
  assert.equal(track.children[0].style.width, width);
  assert.equal(elements.usageNote.hidden, true);
}

test('settings.js clears the previous account quota while a reply is pending and renders only the new account', async () => {
  const driver = await loadSettings({ manualUsage: true });
  const { elements, channel } = driver;
  const aQuota = quota('KIRO PRO', 75, 100);
  assert.equal(driver.usageRequests().length, 1);
  await driver.respondUsage(driver.usageRequests()[0], aQuota, quotaSnapshot(AVAILABLE, aQuota));
  assertRenderedQuota(elements, 'KIRO PRO', '75 / 100 credits left (75%)', '75%');

  elements.usageRefresh.click();
  const oldRequest = driver.usageRequests().at(-1);
  assert.equal(oldRequest.force, true);
  const accountB = { ...AVAILABLE, auth: { ...AVAILABLE.auth, identity: 'other@example.test' } };
  const switched = quotaSnapshot(accountB, null);
  channel.deliver({ type: 'snapshot-updated', snapshot: switched });
  assert.equal(elements.usageSection.hidden, false);
  assert.equal(elements.usageBars.children.length, 0);
  assert.equal(elements.usageStatus.textContent, 'Checking credits…');
  assert.equal(elements.usageNote.hidden, true);
  assert.equal(driver.usageRequests().length, 2, 'do not start a second request while the old request is pending');

  // main.js discards the old account's result and replies with the current snapshot.
  await driver.respondUsage(oldRequest, { ok: false, error: 'account-changed', usage: null, detail: null }, switched);
  assert.equal(elements.usageBars.children.length, 0);
  assert.doesNotMatch(elements.usageStatus.textContent, /KIRO PRO/);
  assert.equal(driver.usageRequests().length, 3, 'account B is queried automatically');
  const bQuota = quota('KIRO FREE', 8, 20);
  await driver.respondUsage(driver.usageRequests().at(-1), bQuota, quotaSnapshot(accountB, bQuota));
  assertRenderedQuota(elements, 'KIRO FREE', '8 / 20 credits left (40%)', '40%');
});

test('settings.js clears displayed quota on transport timeout, not showing the previous balance as cached', async () => {
  const driver = await loadSettings({ manualUsage: true });
  const { elements } = driver;
  const aQuota = quota('KIRO PRO', 75, 100);
  await driver.respondUsage(driver.usageRequests()[0], aQuota, quotaSnapshot(AVAILABLE, aQuota));
  assertRenderedQuota(elements, 'KIRO PRO', '75 / 100 credits left (75%)', '75%');

  elements.usageRefresh.click();
  const timedOut = driver.usageRequests().at(-1);
  assert.equal(elements.usageRefresh.disabled, true);
  await tick(5); // Ack received, but the worker never returns a result.
  await driver.expireUsageRequest();
  assert.equal(elements.usageRefresh.disabled, false);
  assert.equal(elements.usageBars.children.length, 0);
  assert.equal(elements.usageStatus.textContent, '');
  assert.equal(elements.usageNote.hidden, false);
  assert.equal(elements.usageNote.attrs['data-tone'], 'warning');
  assert.match(elements.usageNote.textContent, /Could not load Kiro credit balance.*Timed out waiting for the plugin worker/);
  assert.doesNotMatch(elements.usageNote.textContent, /cached balance/);

  // A late result for the expired request must not repopulate the UI.
  await driver.respondUsage(timedOut, aQuota, quotaSnapshot(AVAILABLE, aQuota));
  assert.equal(elements.usageBars.children.length, 0);
  assert.match(elements.usageNote.textContent, /Timed out/);
});

test('settings.js shows stale cached balance with a warning and clears it on a fresh result', async () => {
  const driver = await loadSettings({ manualUsage: true });
  const { elements } = driver;
  const stale = quota('KIRO PRO', 75, 100);
  stale.cached = true;
  stale.stale = true;
  await driver.respondUsage(driver.usageRequests()[0], stale, quotaSnapshot(AVAILABLE, stale));
  assert.equal(elements.usageSection.hidden, false);
  assert.equal(elements.usageBars.children.length, 1);
  assert.equal(elements.usageNote.hidden, false);
  assert.equal(elements.usageNote.attrs['data-tone'], 'warning');
  assert.match(elements.usageNote.textContent, /cached balance/i);

  const failedStale = { ...stale, ok: false, error: 'exec-failed', message: 'probe failed' };
  driver.channel.deliver({
    type: 'snapshot-updated',
    snapshot: quotaSnapshot(AVAILABLE, failedStale),
  });
  assert.equal(elements.usageBars.children.length, 1);
  assert.equal(elements.usageNote.hidden, false);
  assert.match(elements.usageNote.textContent, /KIRO PRO|cached balance/i);

  const fresh = quota('KIRO PRO', 60, 100);
  elements.usageRefresh.click();
  await tick(5);
  await driver.respondUsage(
    driver.usageRequests().at(-1),
    fresh,
    quotaSnapshot(AVAILABLE, fresh),
  );
  assert.equal(elements.usageBars.children.length, 1);
  assert.equal(elements.usageNote.hidden, true);
});

test('main.js runs sanitized diagnostics through the worker and returns the report', async () => {
  const report = {
    ok: true,
    generatedAt: 123456789,
    checks: [
      { id: 'cli', ok: true, summary: 'kiro-cli 3.8.2 (auto)' },
      { id: 'auth', ok: true, summary: 'state=signed-in' },
    ],
    summaryText: '[Kiro Harness Diagnostics · test]\n- OK [cli] kiro-cli 3.8.2 (auto)',
  };
  const driver = await loadMain({
    detect: AVAILABLE,
    listModels: Promise.resolve({ ok: true, result: { supported: true, modelOwner: 'owner', modelEpoch: 'epoch', models: [] } }),
    diagnostics: () => Promise.resolve({ ok: true, result: report }),
  });
  const response = await driver.diagnosticsRequest('req-diag');
  assert.deepEqual(response.diagnostics, report);
  const request = driver.nodeRequests.find((entry) => entry.method === 'diagnostics');
  assert.ok(request);
  assert.equal(request.timeoutMs, 20000);
  assert.equal(channelMessageType(driver.channel, 'diagnostics-ack', 'req-diag'), true);
});

function channelMessageType(channel, type, reqId) {
  return channel.posted.some((message) => message.type === type && message.reqId === reqId);
}

test('main.js gives slow /usage probes a longer timeout budget', async () => {
  let resolveUsage;
  const driver = await loadMain({
    detect: AVAILABLE,
    listModels: Promise.resolve({ ok: true, result: { supported: true, modelOwner: 'owner', modelEpoch: 'epoch', models: [] } }),
    usageDetail: () => new Promise((resolve) => { resolveUsage = resolve; }),
  });
  const pending = driver.usageRequest('req-slow-usage');
  await tick(10);
  const request = driver.nodeRequests.find((entry) => entry.method === 'usageDetail');
  assert.ok(request);
  assert.equal(request.timeoutMs, 55000);
  resolveUsage({ ok: true, result: { ok: true, usage: null, detail: null } });
  await pending;
});

test('settings.js renders the diagnostics report and copies the sanitized text', async () => {
  const report = {
    ok: true,
    generatedAt: 123456789,
    checks: [
      { id: 'cli', ok: true, summary: 'kiro-cli 3.8.2 (auto)' },
      { id: 'auth', ok: true, summary: 'state=signed-in' },
      { id: 'env', ok: true, summary: 'os=test' },
    ],
    summaryText: '[Kiro Harness Diagnostics · test]\n- OK [cli] kiro-cli 3.8.2 (auto)\n- OK [env] os=test',
  };
  const copied = [];
  const driver = await loadSettings({ diagnostics: report, clipboard: copied });
  const { elements } = driver;
  assert.equal(elements.diagTitle.textContent, 'Health diagnostics');
  assert.equal(elements.diagRun.textContent, 'Run diagnostics');

  elements.diagRun.click();
  await tick(20);
  assert.equal(driver.diagnosticsRequests.length, 1);
  assert.equal(elements.diagStatus.textContent, 'Diagnostics complete (3/3 checks passed).');
  assert.equal(elements.diagOutput.hidden, false);
  assert.equal(elements.diagOutput.textContent, report.summaryText);
  assert.equal(elements.diagCopyRow.hidden, false);
  assert.equal(elements.diagNote.hidden, true);

  elements.diagCopy.click();
  await tick(5);
  assert.deepEqual(copied, [report.summaryText]);
  assert.equal(elements.diagNote.hidden, false);
  assert.equal(elements.diagNote.textContent, 'Sanitized diagnostic report copied.');
  assert.equal(elements.diagNote.attrs['data-tone'], undefined);
});

test('settings.js shows diagnostic failures without pretending a report exists', async () => {
  const driver = await loadSettings({ diagnostics: { ok: false, error: 'worker-failed' } });
  const { elements } = driver;
  elements.diagRun.click();
  await tick(20);
  assert.equal(elements.diagOutput.hidden, true);
  assert.equal(elements.diagCopyRow.hidden, true);
  assert.equal(elements.diagNote.hidden, false);
  assert.equal(elements.diagNote.attrs['data-tone'], 'error');
  assert.match(elements.diagNote.textContent, /Diagnostics failed: worker-failed/);
});


test('main.js sanitizes the engine mode and persists changes through the worker', async () => {
  const driver = await loadMain({
    detect: { ...AVAILABLE, engineMode: 'v3' },
    listModels: Promise.resolve({ ok: true, result: { supported: true, modelOwner: 'owner', modelEpoch: 'epoch', models: [] } }),
    setEngineMode: (mode) => Promise.resolve({ ok: true, result: { ok: true, mode } }),
  });
  const initial = await driver.detectRequest('req-engine-init', false);
  assert.equal(initial.engineMode, 'v3');
  assert.equal(initial.result.engineMode, 'v3');

  const invalid = await driver.engineModeRequest('req-engine-invalid', 'v1');
  assert.equal(invalid.result.ok, false);
  assert.equal(invalid.result.error, 'invalid-mode');
  assert.equal(driver.nodeRequests.filter((entry) => entry.method === 'setEngineMode').length, 0);

  const changed = await driver.engineModeRequest('req-engine-v2', 'v2');
  assert.equal(changed.result.ok, true);
  assert.equal(changed.result.mode, 'v2');
  assert.equal(changed.snapshot.engineMode, 'v2');
  assert.equal(changed.snapshot.result.engineMode, 'v2');
  const request = driver.nodeRequests.find((entry) => entry.method === 'setEngineMode');
  assert.equal(request.params.mode, 'v2');
  assert.equal(request.timeoutMs, 10000);
});

test('main.js falls back to auto for invalid engine modes returned by the worker', async () => {
  const driver = await loadMain({
    detect: { ...AVAILABLE, engineMode: 'unsupported' },
    listModels: Promise.resolve({ ok: true, result: { supported: true, modelOwner: 'owner', modelEpoch: 'epoch', models: [] } }),
  });
  const snapshot = await driver.detectRequest('req-engine-fallback', false);
  assert.equal(snapshot.engineMode, 'auto');
  assert.equal(snapshot.result.engineMode, 'auto');
});

test('settings.js shows and saves the engine mode for new tasks without affecting running controls', async () => {
  const driver = await loadSettings();
  const { elements, channel } = driver;
  assert.equal(elements.engineTitle.textContent, 'Engine mode');
  assert.equal(elements.engineStatus.textContent, 'New tasks only');
  assert.equal(elements.engineOptionAuto.textContent, 'Auto (prefer v3)');
  assert.match(elements.engineHelp.textContent, /Remote workspaces require v3/);

  const initial = {
    ok: true,
    result: { ...AVAILABLE, engineMode: 'v3' },
    modelsCount: 1,
    modelsState: 'ready',
    engineMode: 'v3',
  };
  channel.deliver({ type: 'snapshot-updated', snapshot: initial });
  assert.equal(elements.engineSelect.value, 'v3');

  elements.engineSelect.value = 'v2';
  elements.engineSelect.trigger('change');
  await tick(5);
  assert.equal(driver.engineRequests().length, 1);
  assert.equal(driver.engineRequests()[0].mode, 'v2');
  assert.equal(elements.engineSelect.disabled, true);
  assert.equal(elements.engineStatus.textContent, 'Saving…');

  const saved = {
    ...initial,
    result: { ...AVAILABLE, engineMode: 'v2' },
    engineMode: 'v2',
  };
  await driver.respondEngineMode(driver.engineRequests()[0], { ok: true, mode: 'v2' }, saved);
  assert.equal(elements.engineSelect.disabled, false);
  assert.equal(elements.engineSelect.value, 'v2');
  assert.equal(elements.engineStatus.textContent, 'New tasks only');
  assert.equal(elements.engineFeedback.hidden, false);
  assert.equal(elements.engineFeedback.textContent, 'Saved. New tasks will use this mode.');
  assert.equal(elements.engineFeedback.attrs['data-tone'], undefined);

  elements.engineSelect.value = 'v3';
  elements.engineSelect.trigger('change');
  await tick(5);
  assert.equal(driver.engineRequests().length, 2);
  await driver.respondEngineMode(driver.engineRequests()[1], { ok: false, error: 'store-failed', detail: 'disk full' });
  assert.equal(elements.engineSelect.disabled, false);
  assert.equal(elements.engineSelect.value, 'v2', 'failed save restores the last confirmed mode');
  assert.equal(elements.engineFeedback.hidden, false);
  assert.equal(elements.engineFeedback.attrs['data-tone'], 'error');
  assert.match(elements.engineFeedback.textContent, /Could not save engine mode.*disk full/);
});

test('main.js rejects legacy KV, a mismatched worker, and late models from a previous epoch', async () => {
  let account = AVAILABLE;
  let finish;
  const old = new Promise(resolve => { finish = resolve; });
  const next = { ...AVAILABLE, modelEpoch: 'next', modelOwner: 'next-owner' };
  const driver = await loadMain({
    detect: () => account,
    kv: { models: [{ id: 'legacy', name: 'Legacy' }], modelsListedAt: Date.now(), modelSessionId: 'legacy' },
    listModels: request => {
      assert.equal(request.params.sessionId, undefined);
      if (account === AVAILABLE) return old;
      return Promise.resolve({ ok: true, result: {
        supported: true, modelEpoch: 'wrong', modelOwner: 'wrong', models: [{ id: 'wrong', name: 'Wrong' }],
      } });
    },
  });
  account = next;
  await driver.detectRequest('next', true);
  finish({ ok: true, result: {
    supported: true, modelEpoch: 'epoch', modelOwner: 'owner', models: [{ id: 'late', name: 'Late' }],
  } });
  await tick(20);
  assert.equal(driver.nodeRequests.filter(r=>r.method==='listModels').length,2);
  assert.ok(driver.publishes.every(p=>!p.harnesses[0].models));
  assert.ok(driver.fetchCalls.filter(c=>c.url==='/kv' && c.options).every(c=>!JSON.parse(c.options.body).models.length));
});

test('main.js queues replacement writes behind delayed KV and harness PUTs', async () => {
  let account = AVAILABLE;
  const releases = [];
  const writes = [];
  const driver = await loadMain({
    detect: () => account,
    listModels: () => Promise.resolve({ ok: true, result: {
      supported: true, modelOwner: account.modelOwner, modelEpoch: account.modelEpoch,
      models: [{ id: account.modelOwner, name: 'Model' }],
    } }),
    delayPut(url, body) {
      const id = (body.harnesses?.[0] || body).models?.[0]?.id;
      writes.push([url,id]);
      if (id === 'owner') return new Promise(resolve => releases.push(()=>resolve({ok:true})));
    },
  });
  assert.equal(releases.length,2);
  account = { ...AVAILABLE, modelEpoch:'next', modelOwner:'other' };
  const detect = driver.detectRequest('changed',true);
  await tick(20);
  assert.equal(writes.length,3);
  releases.forEach(release=>release());
  await detect;
  await tick(20);
  for (const url of ['/kv','/harnesses']) {
    assert.deepEqual(writes.filter(w=>w[0]===url).map(w=>w[1]).slice(-3),['owner',undefined,'other']);
  }
});

test('a scheduled retry cannot probe another epoch after the next account also fails', async () => {
  const timers = [];
  let account = AVAILABLE;
  const driver = await loadMain({
    timer(fn,ms) {
      if (ms === 4000) return timers.push(fn);
      return setTimeout(fn,ms);
    },
    detect: () => account,
    listModels: Promise.resolve({ok:false}),
  });
  account = {...AVAILABLE, modelEpoch:'next', modelOwner:'other'};
  await driver.detectRequest('after-switch',true);
  await tick(10);
  const probes = () => driver.nodeRequests.filter(r=>r.method==='listModels').length;
  assert.equal(timers.length,2);
  timers[0]();
  await tick(10);
  assert.equal(probes(),2);
  timers[1]();
  await tick(10);
  assert.equal(probes(),3);
});

const SIGNED_OUT = {
  ...AVAILABLE,
  available: false,
  reason: 'not-signed-in',
  auth: { state: 'signed-out' },
  message: 'Sign in with kiro-cli login.',
};

async function waitUntil(predicate, timeout = 1500) {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('condition timed out');
    await tick(10);
  }
}

function putBodies(driver, url) {
  return driver.fetchCalls
    .filter((call) => call.url === url && call.options && call.options.body)
    .map((call) => JSON.parse(call.options.body));
}

test('main.js publishes pooled isolated-account models when default is signed out and refreshes on notifications', async () => {
  let result = {
    supported: true,
    defaultSignedOut: true,
    models: [{ id: 'same', name: 'Same' }, { id: 'A', name: 'A' }],
    modes: ['default', 'plan'],
    defaultMode: 'default',
  };
  const listRequests = [];
  const driver = await loadMain({
    detect: SIGNED_OUT,
    listModels: (request) => {
      listRequests.push(request);
      return Promise.resolve({ ok: true, result });
    },
  });
  assert.equal(listRequests.length, 0, 'a signed-out default does not trigger a model probe by itself');
  driver.hostMessage({ type: 'event', name: 'node-notification', method: 'account-ready', params: {} });
  await waitUntil(() => listRequests.length === 1 && driver.publishes.at(-1).harnesses[0].models?.length === 2);
  assert.deepEqual({ ...listRequests[0].params }, { incremental: true });
  const published = driver.publishes.at(-1).harnesses[0];
  assert.equal(published.available, true);
  assert.deepEqual(published.models.map((model) => model.id), ['same', 'A']);
  assert.deepEqual(published.modes, ['default', 'plan']);
  assert.equal(published.defaultMode, 'default');
  assert.equal(putBodies(driver, '/kv').at(-1).poolModels, true);

  result = { supported: false, reason: 'not-signed-in' };
  driver.hostMessage({ type: 'event', name: 'node-notification', method: 'model-sources-changed', params: {} });
  await waitUntil(() => driver.publishes.at(-1).harnesses[0].models === undefined);
  const cleared = driver.publishes.at(-1).harnesses[0];
  assert.equal(cleared.available, true);
  assert.equal(cleared.reason, undefined);
  const saved = putBodies(driver, '/kv').at(-1);
  assert.equal(saved.poolModels, false);
  assert.deepEqual(saved.models, []);
});

test('main.js restores pooled models from KV while default is signed out', async () => {
  const listRequests = [];
  const driver = await loadMain({
    detect: SIGNED_OUT,
    kv: {
      models: [{ id: 'same', name: 'Same' }, { id: 'A', name: 'A' }],
      modes: ['default', 'plan'],
      defaultMode: 'default',
      modelsListedAt: Date.now(),
      poolModels: true,
    },
    listModels: (request) => {
      listRequests.push(request);
      return Promise.resolve({ ok: true, result: { supported: false, reason: 'not-signed-in' } });
    },
  });
  await tick(20);
  assert.equal(listRequests.length, 0);
  const published = driver.publishes.at(-1).harnesses[0];
  assert.equal(published.available, true);
  assert.deepEqual(published.models.map((model) => model.id), ['same', 'A']);
  assert.deepEqual(published.modes, ['default', 'plan']);
  const snapshot = await driver.detectRequest('restore', false);
  assert.equal(listRequests.length, 0);
  assert.equal(snapshot.modelsCount, 2);
  assert.equal(snapshot.modelsState, 'ready');
});

test('main.js re-detects and rebinds epoch after account-ready before refreshing models', async () => {
  let current = { ...AVAILABLE, modelEpoch: 'epoch-1' };
  const listRequests = [];
  const driver = await loadMain({
    detect: () => current,
    listModels: (request) => {
      listRequests.push(request);
      if (request.params && request.params.modelEpoch && request.params.modelEpoch !== current.modelEpoch) {
        return Promise.resolve({ ok: true, result: { supported: false, reason: 'account-changed' } });
      }
      return Promise.resolve({
        ok: true,
        result: {
          supported: true,
          modelOwner: 'owner',
          modelEpoch: current.modelEpoch,
          models: [{ id: 'kimi-k3', name: 'kimi-k3' }],
        },
      });
    },
  });
  await waitUntil(() => driver.snapshots().at(-1)?.modelsState === 'ready');
  const before = listRequests.length;
  current = { ...AVAILABLE, modelEpoch: 'epoch-2' };
  driver.hostMessage({ type: 'event', name: 'node-notification', method: 'account-ready', params: {} });
  await waitUntil(() => listRequests.length > before
    && listRequests.at(-1).params?.modelEpoch === 'epoch-2'
    && driver.snapshots().at(-1)?.modelsState === 'ready');
  assert.equal(driver.snapshots().at(-1).modelsCount, 1);
});

test('main.js refreshes pooled models when detection observes default sign-out', async () => {
  let detection = AVAILABLE;
  let result = {
    supported: true,
    modelOwner: 'owner',
    modelEpoch: 'epoch',
    models: [{ id: 'D', name: 'D' }],
  };
  const listRequests = [];
  const driver = await loadMain({
    detect: () => detection,
    listModels: (request) => {
      listRequests.push(request);
      return Promise.resolve({ ok: true, result });
    },
  });
  await waitUntil(() => driver.snapshots().at(-1)?.modelsState === 'ready'
    && driver.snapshots().at(-1)?.modelsCount === 1);
  assert.equal(listRequests.length, 1);
  detection = SIGNED_OUT;
  result = {
    supported: true,
    defaultSignedOut: true,
    models: [{ id: 'A', name: 'A' }],
    modes: ['default', 'plan'],
    defaultMode: 'default',
  };
  await driver.detectRequest('req-signout', false);
  await waitUntil(() => listRequests.length === 2
    && driver.publishes.at(-1).harnesses[0].models?.[0]?.id === 'A');
  const published = driver.publishes.at(-1).harnesses[0];
  assert.equal(published.available, true);
  assert.deepEqual(published.models.map((m) => m.id), ['A']);
  assert.equal(putBodies(driver, '/kv').at(-1).poolModels, true);
});

test('main.js retains models and retries when a global model response fails', async () => {
  const timers = [];
  let result = {
    ok: true,
    result: {
      supported: true,
      modelOwner: 'owner',
      modelEpoch: 'epoch',
      models: [{ id: 'D', name: 'D' }],
    },
  };
  const driver = await loadMain({
    timer(fn, ms) {
      if (ms === 4000) return timers.push(fn);
      return setTimeout(fn, ms);
    },
    detect: AVAILABLE,
    listModels: () => Promise.resolve(result),
  });
  await waitUntil(() => driver.snapshots().at(-1)?.modelsState === 'ready'
    && driver.snapshots().at(-1)?.modelsCount === 1);
  result = { ok: true, result: { supported: false, reason: 'probe-failed' } };
  await driver.detectRequest('req-probe-failed', true);
  await waitUntil(() => driver.snapshots().at(-1)?.modelsState === 'failed');
  assert.equal(driver.snapshots().at(-1).modelsCount, 1);
  assert.equal(timers.length, 1);
  result = {
    ok: true,
    result: {
      supported: true,
      modelOwner: 'owner',
      modelEpoch: 'epoch',
      models: [{ id: 'D', name: 'D' }, { id: 'A', name: 'A' }],
    },
  };
  timers[0]();
  await waitUntil(() => driver.snapshots().at(-1)?.modelsState === 'ready'
    && driver.snapshots().at(-1)?.modelsCount === 2);
});
