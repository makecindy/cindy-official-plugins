import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pluginDir = path.resolve(import.meta.dirname, '../../grok-acp');
const resolveGrok = require(path.join(pluginDir, 'resolve-grok.js'));
const maintenance = require(path.join(pluginDir, 'cli-maintenance.cjs'));
const retention = require(path.join(pluginDir, 'cli-retention.cjs'));

function fakeScript(version) {
  return Buffer.from(`#!/bin/sh\necho "grok ${version} (test)"\n`, 'utf8');
}

function md5Base64(buf) {
  return createHash('md5').update(buf).digest('base64');
}

function loadInstaller(envOverrides, extraDeps = {}) {
  const customResolve = {
    ...resolveGrok,
    detectGrok: (opts) => resolveGrok.detectGrok({ ...opts, env: envOverrides, platform: 'darwin' }),
    managedGrokRoot: (opts) => resolveGrok.managedGrokRoot({ ...opts, env: envOverrides, platform: 'darwin' }),
    readChosenGrok: (opts) => resolveGrok.readChosenGrok({ ...opts, env: envOverrides, platform: 'darwin' }),
    probeVersion: (file, opts) => resolveGrok.probeVersion(file, { ...opts, env: envOverrides, platform: 'darwin' }),
  };
  const boot = '11111111-1111-4111-8111-111111111111';
  const customRetention = {
    ...retention,
    readBootId: async () => boot,
    pruneRetired: (root) => retention.pruneRetired(root, async () => boot),
  };
  const deps = {
    './resolve-grok.js': customResolve,
    './cli-maintenance.cjs': maintenance,
    './cli-retention.cjs': customRetention,
    ...extraDeps,
  };
  const mod = { exports: {} };
  const context = {
    module: mod,
    exports: mod.exports,
    process: { ...process, platform: 'darwin', arch: 'arm64', env: envOverrides },
    URL,
    Buffer,
    fetch: globalThis.fetch,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortSignal,
    require: (id) => deps[id] ?? require(id),
  };
  vm.runInNewContext(fs.readFileSync(path.join(pluginDir, 'cli-installer.cjs'), 'utf8'), context, {
    filename: 'cli-installer.cjs',
  });
  return mod.exports;
}

test('cli-installer downloads gzipped official Grok CLI, verifies x-goog-hash MD5, activates managed copy, and upgrades over older PATH binary', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-cli-install-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const oldBinDir = path.join(root, 'old-bin');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(oldBinDir, { recursive: true });

  const env = { HOME: home, PATH: oldBinDir };
  const payloadV1 = fakeScript('1.0.104');
  const gzV1 = gzipSync(payloadV1);
  const payloadV2 = fakeScript('1.0.105');
  const gzV2 = gzipSync(payloadV2);
  let activeVersion = '1.0.104';

  t.mock.method(globalThis, 'fetch', async (target) => {
    const href = String(target);
    if (href === 'https://x.ai/cli/stable') {
      return new Response(`${activeVersion}\n`, { status: 200 });
    }
    if (href === `https://x.ai/cli/grok-${activeVersion}-macos-aarch64.gz`) {
      const gz = activeVersion === '1.0.104' ? gzV1 : gzV2;
      return new Response(gz, {
        status: 200,
        headers: {
          'content-length': String(gz.length),
          'x-goog-hash': `crc32c=AAAA, md5=${md5Base64(gz)}`,
        },
      });
    }
    return new Response('not found', { status: 404 });
  });

  const maintain = loadInstaller(env);
  const events = [];
  const send = (method, params) => {
    if (method === 'cli-progress' && params && Array.isArray(params.events)) {
      events.push(...params.events);
    }
  };

  // Fresh machine: check reports missing, install downloads + verifies + activates managed copy.
  assert.deepEqual(await maintain({ action: 'check' }), { version: '1.0.104', state: 'missing' });
  const installed = await maintain({ action: 'install', op: 'op-1' }, send);
  assert.deepEqual(installed, { version: '1.0.104', state: 'installed' });
  assert.ok(events.some((e) => e.step === 'download'));
  assert.ok(events.some((e) => e.step === 'extract'));
  assert.ok(events.some((e) => e.step === 'probe'));
  assert.ok(events.some((e) => e.step === 'activate'));

  const detected = await resolveGrok.detectGrok({ env, platform: 'darwin' });
  assert.equal(detected.available, true);
  assert.equal(detected.source, 'managed');
  assert.equal(detected.version, '1.0.104');

  // Even when an older binary exists in PATH, managed install takes priority.
  fs.writeFileSync(path.join(oldBinDir, 'grok'), fakeScript('1.0.90'), { mode: 0o755 });
  assert.deepEqual(await maintain({ action: 'check' }), { version: '1.0.104', state: 'current' });

  // Newer upstream release: check reports newer, update installs 1.0.105 atomically.
  activeVersion = '1.0.105';
  assert.deepEqual(await maintain({ action: 'check' }), { version: '1.0.105', state: 'newer' });
  assert.deepEqual(await maintain({ action: 'update', version: '1.0.105', op: 'op-2' }, send), {
    version: '1.0.105',
    state: 'installed',
  });
  const upgraded = await resolveGrok.detectGrok({ env, platform: 'darwin' });
  assert.equal(upgraded.source, 'managed');
  assert.equal(upgraded.version, '1.0.105');

  // Retired UUID directory from 1.0.104 is pruned on a subsequent boot.
  const managedRoot = resolveGrok.managedGrokRoot({ env, platform: 'darwin' });
  assert.equal((await retention.installIds(managedRoot)).length, 2);
  await retention.pruneRetired(managedRoot, async () => '22222222-2222-4222-8222-222222222222');
  assert.equal((await retention.installIds(managedRoot)).length, 1);

  assert.deepEqual(await maintain({ action: 'install' }), { version: '1.0.105', state: 'current' });
  assert.deepEqual(await maintain({ action: 'reinstall' }), { version: '1.0.105', state: 'installed' });
  const reinstalled = await resolveGrok.detectGrok({ env, platform: 'darwin' });
  assert.equal(reinstalled.source, 'managed');
  assert.equal(reinstalled.version, '1.0.105');
  assert.notEqual(reinstalled.path, upgraded.path);
  activeVersion = '1.0.104';
  assert.deepEqual(await maintain({ action: 'reinstall' }), { version: '1.0.105', state: 'current' });
  assert.equal((await resolveGrok.detectGrok({ env, platform: 'darwin' })).path, reinstalled.path);
});

test('cli-installer falls back to GCS mirror, rejects tampered MD5 or untrusted redirect, and respects custom path', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'grok-cli-errors-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const customDir = path.join(root, 'custom');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(customDir, { recursive: true });
  const env = { HOME: home, PATH: '' };
  const payload = fakeScript('1.0.104');
  const gz = gzipSync(payload);

  // 1. Tampered MD5 fails integrity and leaves no managed install.
  let mode = 'bad-md5';
  t.mock.method(globalThis, 'fetch', async (target) => {
    const href = String(target);
    if (mode === 'fallback') {
      if (href.startsWith('https://x.ai/')) return new Response('edge error', { status: 503 });
      if (href === 'https://storage.googleapis.com/grok-build-public-artifacts/cli/stable') {
        return new Response('1.0.104\n', { status: 200 });
      }
      if (href === 'https://storage.googleapis.com/grok-build-public-artifacts/cli/grok-1.0.104-macos-aarch64.gz') {
        return new Response('not found', { status: 404 });
      }
      if (href === 'https://storage.googleapis.com/grok-build-public-artifacts/cli/grok-1.0.104-macos-aarch64') {
        return new Response(payload, {
          status: 200,
          headers: {
            'content-length': String(payload.length),
            'x-goog-hash': `md5=${md5Base64(payload)}`,
          },
        });
      }
    }
    if (mode === 'bad-redirect') {
      if (href === 'https://x.ai/cli/stable') {
        return new Response('', { status: 302, headers: { location: 'https://evil.example.test/stable' } });
      }
      return new Response('', { status: 503 });
    }
    if (href === 'https://x.ai/cli/stable') return new Response('1.0.104\n', { status: 200 });
    if (href === 'https://x.ai/cli/grok-1.0.104-macos-aarch64.gz') {
      return new Response(gz, {
        status: 200,
        headers: {
          'content-length': String(gz.length),
          'x-goog-hash': `md5=${md5Base64(Buffer.from('wrong-bytes'))}`,
        },
      });
    }
    return new Response('not found', { status: 404 });
  });

  const maintain = loadInstaller(env);
  assert.deepEqual(await maintain({ action: 'install' }), { error: 'integrity' });
  assert.equal(resolveGrok.readManagedGrok({ env, platform: 'darwin' }), null);

  // 2. Untrusted redirect origin fails with source.
  mode = 'bad-redirect';
  assert.deepEqual(await maintain({ action: 'check' }), { error: 'source' });

  // 3. Primary x.ai 503 + .gz 404 falls back cleanly to GCS uncompressed binary.
  mode = 'fallback';
  assert.deepEqual(await maintain({ action: 'install' }), { version: '1.0.104', state: 'installed' });
  assert.equal((await resolveGrok.detectGrok({ env, platform: 'darwin' })).source, 'managed');

  // 4. Configured custom path blocks official install/update with custom-path error.
  const customBin = path.join(customDir, 'grok');
  fs.writeFileSync(customBin, fakeScript('1.0.90'), { mode: 0o755 });
  assert.equal((await resolveGrok.chooseGrok(customBin, { env, platform: 'darwin' })).ok, true);
  assert.deepEqual(await maintain({ action: 'install' }), { error: 'custom-path' });
  assert.deepEqual(await maintain({ action: 'reinstall' }), { error: 'custom-path' });
});

test('main.js auto-installs once when Grok CLI is missing and streams live progress to cli-settings.js', async (t) => {
  const channels = [];
  class TrackedChannel extends BroadcastChannel {
    constructor(name) {
      super(name);
      channels.push(this);
    }
  }
  t.after(() => channels.forEach((c) => c.close()));

  const hostListeners = [];
  const published = [];
  const maintenanceCalls = [];
  let installed = false;
  let releaseInstall;
  const installGate = new Promise((resolve) => { releaseInstall = resolve; });

  const forward = (method, params) => {
    const message = { type: 'event', name: 'node-notification', method, ...(params ? { params } : {}) };
    for (const listener of hostListeners) listener(JSON.parse(JSON.stringify(message)));
  };

  const maintain = maintenance.createMaintenance({
    latest: async () => ({ version: '1.0.104' }),
    installed: async () => (installed
      ? { present: true, runnable: true, version: '1.0.104' }
      : { present: false, runnable: false }),
    plan: () => ['download', 'extract', 'probe', 'activate'],
    install: async (release, _current, report) => {
      report.step('download');
      report.bytes(40 * 1024 * 1024, 80 * 1024 * 1024);
      report.note('downloaded', { size: 80 * 1024 * 1024 });
      await installGate;
      report.step('probe');
      report.note('probe', { version: release.version });
      report.step('activate');
      installed = true;
    },
  });

  const mainContext = vm.createContext({
    BroadcastChannel: TrackedChannel,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    cindy: {
      request: async (req) => (req.kind === 'app-context'
        ? { ok: true, context: { uiLocale: 'zh-CN' } }
        : { ok: false }),
      node: {
        request: async (req) => {
          const copy = JSON.parse(JSON.stringify(req));
          if (copy.method === 'detect') {
            return {
              ok: true,
              result: installed
                ? { available: true, source: 'managed', path: '/managed/grok', version: '1.0.104' }
                : { available: false, source: 'auto', reason: 'not-installed', message: 'missing' },
            };
          }
          if (copy.method === 'cliMaintenance') {
            maintenanceCalls.push(copy.params);
            return { ok: true, result: await maintain(copy.params, forward) };
          }
          return { ok: false };
        },
      },
      onHostMessage: (listener) => { hostListeners.push(listener); return () => {}; },
    },
    fetch: async (url, init) => {
      if (url === '/harnesses' && init?.method === 'PUT') {
        published.push(JSON.parse(init.body));
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  });

  vm.runInContext(fs.readFileSync(path.join(pluginDir, 'main.js'), 'utf8'), mainContext, { filename: 'main.js' });

  const waitFor = async (predicate, what) => {
    const deadline = Date.now() + 5000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };

  await waitFor(() => maintenanceCalls.length === 1 && maintenanceCalls[0].action === 'install', 'auto-install start');

  // Open settings page mid-install: cli-settings.js immediately receives active progress state.
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) {
      const listeners = {};
      elements.set(id, {
        id,
        textContent: '',
        hidden: false,
        disabled: false,
        dataset: {},
        attributes: {},
        style: {},
        scrollTop: 0,
        scrollHeight: 0,
        clientHeight: 0,
        setAttribute(name, value) { this.attributes[name] = value; },
        addEventListener(type, fn) { listeners[type] = fn; },
        click() { listeners.click?.(); },
      });
    }
    return elements.get(id);
  };
  const timers = new Set();
  t.after(() => timers.forEach((id) => clearInterval(id)));
  const settingsContext = vm.createContext({
    BroadcastChannel: TrackedChannel,
    crypto: globalThis.crypto,
    setTimeout,
    clearTimeout,
    setInterval: (...args) => { const id = setInterval(...args); timers.add(id); return id; },
    clearInterval: (id) => { timers.delete(id); clearInterval(id); },
    document: { getElementById: element, addEventListener() {}, visibilityState: 'visible' },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
  });
  settingsContext.window = settingsContext;
  vm.runInContext(fs.readFileSync(path.join(pluginDir, 'cli-settings.js'), 'utf8'), settingsContext, { filename: 'cli-settings.js' });

  let refreshes = 0;
  const busyStates = [];
  const render = settingsContext.createCliMaintenance(
    new TrackedChannel('grok-acp'),
    () => { refreshes += 1; },
    'recheck',
    (busyNow) => busyStates.push(busyNow),
  );
  render({ available: false, source: 'auto', reason: 'not-installed' }, 'zh-CN', false);

  await waitFor(() => !element('cli-progress').hidden && element('cli-progress-percent').textContent === '50%', 'live progress meter');
  assert.equal(busyStates.at(-1), true);

  // Finish install: main.js re-detects and publishes available: true + hostModelRouting.
  releaseInstall();
  await waitFor(() => published.some((p) => p.harnesses?.[0]?.available === true), 'available harness publication');
  await waitFor(() => refreshes >= 1 && element('cli-progress').hidden, 'post-install refresh');
  // Simulate settings.js completing the triggered detect with the newly installed managed CLI.
  render({ available: true, source: 'managed', path: '/managed/grok', version: '1.0.104' }, 'zh-CN', false);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(element('cli-status').textContent, '已安装 1.0.104');
  assert.equal(busyStates.at(-1), false);
  const readyPub = published.find((p) => p.harnesses?.[0]?.available === true);
  assert.deepEqual(readyPub.harnesses[0].hostModelRouting, { protocols: ['openai-responses'] });
  assert.equal(maintenanceCalls.length, 1);

  const action = element('cli-action');
  assert.equal(action.hidden, false);
  assert.equal(action.textContent, '从官方重装');
  action.click();
  assert.equal(element('cli-status').textContent, '正在重装…');
  await waitFor(() => maintenanceCalls[1]?.action === 'reinstall' && refreshes === 2, 'same-version reinstall');
  assert.equal(element('cli-status').textContent, '已安装 1.0.104');
  render({ available: true, source: 'chosen', path: '/custom/grok', version: '1.0.104' }, 'zh-CN', false);
  assert.equal(action.hidden, true);
});
