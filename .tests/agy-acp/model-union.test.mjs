// Multi-account model catalog union, per-account status isolation, incremental cache,
// bounded concurrency, and main.js pool refresh tests (#495).
// Run: node --test .tests/agy-acp/model-union.test.mjs

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'cindy-antigravity-acp');
const isWin = process.platform === 'win32';
const { mergeModelCatalogs } = require(path.join(root, 'agy-models.js'));

const tokenFileOf = (accountDir) => path.join(accountDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');

const UNION_FAKE_AGY = `'use strict';
const fs = require('node:fs');
const path = require('node:path');

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--version') {
  process.stdout.write('agy 1.6.4\\n');
  process.exit(0);
}

const forceFile = process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === '1';
const geminiIdx = args.indexOf('--gemini-dir');
const geminiDir = geminiIdx !== -1 ? args[geminiIdx + 1] : null;
const appDataIdx = args.indexOf('--app-data-dir');
const appDataName = appDataIdx !== -1 ? args[appDataIdx + 1] : 'antigravity-cli';
const logIdx = args.indexOf('--log-file');
const logFile = logIdx !== -1 ? args[logIdx + 1] : null;
const activeDir = process.env.FAKE_ACTIVE_DIR || null;
const delayMs = Number(process.env.FAKE_DELAY_MS || '0');

function tokenPath() {
  if (forceFile) {
    const gemRoot = geminiDir || path.join(process.env.HOME || process.env.USERPROFILE || '', '.gemini');
    return path.join(gemRoot, appDataName, 'antigravity-oauth-token');
  }
  return process.env.FAKE_DEFAULT_TOKEN_FILE;
}

function readToken() {
  const file = tokenPath();
  if (!file || !fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

function logEmail(tok) {
  if (!logFile || !tok || !tok.id_token_email) return;
  fs.appendFileSync(logFile, 'I1229 12:00:00.000001 1 server_oauth.go:221] applyAuthResult: email=' + tok.id_token_email + ', authMethod=consumer, quotaProject=\\n');
}

function recordLaunch(kind) {
  if (!process.env.FAKE_LAUNCH_LOG) return;
  fs.appendFileSync(process.env.FAKE_LAUNCH_LOG, JSON.stringify({ kind, geminiDir, forceFile, args }) + '\\n');
}

function configOptionsFor(tok, currentModelId) {
  const specs = Array.isArray(tok.models) ? tok.models : [];
  const options = specs.map((item) => (
    typeof item === 'string'
      ? { value: item, name: item }
      : { value: item.id, name: item.name || item.id, ...(item.description ? { description: item.description } : {}), ...(item.group ? { group: item.group } : {}) }
  ));
  const selectedId = currentModelId || (options[0] ? options[0].value : '');
  const selectedSpec = specs.find((item) => (typeof item === 'string' ? item : item.id) === selectedId);
  const efforts = selectedSpec && typeof selectedSpec === 'object' && Array.isArray(selectedSpec.efforts)
    ? selectedSpec.efforts
    : null;
  const out = [
    { id: 'model', category: 'model', type: 'select', currentValue: selectedId, options },
    { id: 'mode', category: 'mode', type: 'select', currentValue: tok.defaultMode || 'default',
      options: (tok.modes || ['default', 'plan']).map((m) => ({ value: m, name: m })) },
  ];
  if (efforts && efforts.length) {
    out.push({
      id: 'thought_level',
      category: 'thought_level',
      type: 'select',
      currentValue: selectedSpec.defaultEffort || efforts[0],
      options: efforts.map((level) => ({ value: level, name: level })),
    });
  }
  return out;
}

if (args.length === 1 && args[0] === 'login') {
  const spec = JSON.parse(fs.readFileSync(process.env.FAKE_NEXT_LOGIN_FILE, 'utf8'));
  const file = tokenPath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({
    id_token_email: spec.email,
    tier_display_name: spec.tier || 'Google AI Pro',
    models: spec.models || [],
    ...(spec.modes ? { modes: spec.modes } : {}),
    ...(spec.defaultMode ? { defaultMode: spec.defaultMode } : {}),
  }), { mode: 0o600 });
  recordLaunch('login');
  process.exit(0);
}

const send = (msg) => process.stdout.write(JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg)) + '\\n');
let lines = '';
let activeMarker = null;

function enterActive() {
  if (!activeDir) return;
  fs.mkdirSync(activeDir, { recursive: true });
  activeMarker = path.join(activeDir, String(process.pid) + '-' + Date.now() + '-' + Math.random().toString(16).slice(2));
  fs.writeFileSync(activeMarker, '');
  const activeCount = fs.readdirSync(activeDir).filter((f) => !f.startsWith('max')).length;
  const maxFile = path.join(activeDir, 'max.txt');
  const prev = fs.existsSync(maxFile) ? Number(fs.readFileSync(maxFile, 'utf8')) || 0 : 0;
  if (activeCount > prev) fs.writeFileSync(maxFile, String(activeCount));
}

function leaveActive() {
  if (!activeMarker) return;
  try { fs.rmSync(activeMarker, { force: true }); } catch {}
  activeMarker = null;
}

process.on('exit', leaveActive);

process.stdin.on('data', (chunk) => {
  lines += chunk.toString('utf8');
  let idx;
  while ((idx = lines.indexOf('\\n')) !== -1) {
    const line = lines.slice(0, idx).trim();
    lines = lines.slice(idx + 1);
    if (!line) continue;
    const { id, method, params } = JSON.parse(line);
    if (method === 'initialize') {
      send({
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' },
          authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }],
          agentCapabilities: { auth: { logout: {} }, sessionCapabilities: { list: {}, resume: {}, close: {} } },
        },
      });
    } else if (method === 'session/list') {
      const tok = readToken();
      if (!tok) {
        send({ id, error: { code: -32000, message: 'Authentication required' } });
      } else {
        logEmail(tok);
        recordLaunch('session/list');
        send({ id, result: { sessions: [] } });
      }
    } else if (method === 'session/new' || method === 'session/resume') {
      const tok = readToken();
      if (!tok) {
        send({ id, error: { code: -32000, message: 'Authentication required' } });
        continue;
      }
      if (tok.validationInterrupted) {
        if (logFile) fs.appendFileSync(logFile, 'E1229 12:00:00.000001 1 server_oauth.go:244] Validation failed: Post "https://example.test/token": EOF\\n');
        send({ id, error: { code: -32000, message: 'Authentication required' } });
        continue;
      }
      if (tok.listingUnavailable) {
        send({ id, error: { code: -32603, message: 'Service unavailable' } });
        continue;
      }
      if (tok.listingHangs) continue;
      logEmail(tok);
      recordLaunch(method);
      enterActive();
      const respond = () => {
        leaveActive();
        const tag = geminiDir ? path.basename(path.dirname(geminiDir)) : 'default';
        const sessionId = method === 'session/resume' && params?.sessionId ? params.sessionId : 'sess-' + tag;
        send({
          id,
          result: {
            sessionId,
            _meta: tok.tier_display_name ? { antigravity: { tier: { name: tok.tier_display_name } } } : {},
            configOptions: configOptionsFor(tok),
          },
        });
      };
      const tokenDelayMs = Number.isFinite(Number(tok.listingDelayMs)) ? Number(tok.listingDelayMs) : delayMs;
      if (tokenDelayMs > 0) setTimeout(respond, tokenDelayMs);
      else respond();
    } else if (method === 'session/set_config_option') {
      const tok = readToken();
      send({ id, result: { configOptions: configOptionsFor(tok || { models: [] }, params?.value) } });
    } else if (method === 'session/close') {
      send({ id, result: {} });
    } else {
      send({ id, error: { code: -32601, message: 'Method not found' } });
    }
  }
});
`;

function makeFixture(t, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-agy-495-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const homeDir = path.join(dir, 'home');
  const configDir = path.join(dir, 'config');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });

  const scriptPath = path.join(binDir, 'fake-agy.js');
  fs.writeFileSync(scriptPath, UNION_FAKE_AGY, { mode: 0o755 });
  let executable;
  if (isWin) {
    executable = path.join(binDir, 'agy.cmd');
    fs.writeFileSync(executable, `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`);
  } else {
    executable = path.join(binDir, 'agy');
    fs.writeFileSync(executable, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, { mode: 0o755 });
  }

  const launchLog = path.join(dir, 'launches.jsonl');
  const defaultTokenFile = path.join(dir, 'default-token.json');
  const nextLoginFile = path.join(dir, 'next-login.json');
  const env = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: configDir,
    APPDATA: configDir,
    PATH: binDir + path.delimiter + (process.env.PATH || ''),
    FAKE_LAUNCH_LOG: launchLog,
    FAKE_DEFAULT_TOKEN_FILE: defaultTokenFile,
    FAKE_NEXT_LOGIN_FILE: nextLoginFile,
    ...extraEnv,
  };
  return { dir, homeDir, configDir, executable, launchLog, defaultTokenFile, nextLoginFile, env };
}

function startWorker(env) {
  const child = spawn(process.execPath, [path.join(root, 'worker.js')], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let nextId = 1;
  const pending = new Map();
  const notifications = [];
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && msg.id !== null) {
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        entry.resolve(msg);
      }
    } else if (msg.method) {
      notifications.push(msg);
    }
  });
  return {
    notifications,
    call(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    async close() {
      child.stdin.end();
      await new Promise((resolve) => child.once('exit', resolve));
      rl.close();
    },
  };
}

async function waitFor(predicate, timeoutMs = 4_000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function readLaunches(launchLog) {
  if (!fs.existsSync(launchLog)) return [];
  const text = fs.readFileSync(launchLog, 'utf8').trim();
  if (!text) return [];
  return text.split('\n').map((line) => JSON.parse(line));
}

describe('multi-account model union (#495)', () => {
  test('mergeModelCatalogs merges disjoint models, unions efforts canonically, and never mutates source entries', () => {
    const acctA = {
      models: [
        { id: 'gemini-helium', name: 'Helium', efforts: ['low', 'high'], defaultEffort: 'high' },
        { id: 'agy-orchestrator', name: 'Orchestrator' },
      ],
      modes: ['default'],
      defaultMode: 'default',
    };
    const acctB = {
      models: [
        { id: 'gemini-4-neon', name: 'Neon', group: 'Ultra', efforts: ['high', 'xhigh'], defaultEffort: 'high' },
        { id: 'gemini-helium', name: 'Helium', description: 'Fast model', group: 'Base', efforts: ['low', 'medium', 'xhigh'], defaultEffort: 'medium' },
        { id: 'gemini-4-carbon', name: 'Carbon' },
      ],
      modes: ['default', 'plan'],
      defaultMode: 'plan',
    };
    const snapshotA = JSON.stringify(acctA);
    const snapshotB = JSON.stringify(acctB);

    const merged = mergeModelCatalogs([
      { key: '/acct-a', catalog: acctA },
      { key: '/acct-b', catalog: acctB },
    ]);

    assert.deepEqual(
      merged.models.map((m) => m.id),
      ['gemini-4-neon', 'gemini-helium', 'gemini-4-carbon', 'agy-orchestrator'],
    );
    const helium = merged.models.find((m) => m.id === 'gemini-helium');
    assert.deepEqual(helium.efforts, ['low', 'medium', 'high', 'xhigh']);
    assert.equal(helium.defaultEffort, 'medium', 'richer catalog defaultEffort is preserved');
    assert.equal(helium.description, 'Fast model');
    assert.equal(helium.group, 'Base');
    assert.deepEqual(merged.modes, ['default', 'plan']);
    assert.equal(merged.defaultMode, 'plan');
    assert.equal(JSON.stringify(acctA), snapshotA, 'acctA source was not mutated');
    assert.equal(JSON.stringify(acctB), snapshotB, 'acctB source was not mutated');
  });

  test('default low-tier login does not hide higher-tier isolated account models, and each accountStatus stays isolated', async (t) => {
    const fx = makeFixture(t);
    const ultraDir = path.join(fx.dir, 'acct-ultra');
    fs.mkdirSync(ultraDir, { recursive: true });
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({
      id_token_email: 'free@example.test',
      tier_display_name: 'Google AI Free',
      models: [
        { id: 'gemini-helium', name: 'Helium', efforts: ['low', 'medium'] },
        { id: 'gemini-4-hydrogen', name: 'Hydrogen' },
      ],
    }));

    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({
      email: 'ultra@example.test',
      tier: 'Google AI Ultra',
      models: [
        { id: 'gemini-4-neon', name: 'Neon', efforts: ['medium', 'high', 'xhigh'], defaultEffort: 'high' },
        { id: 'gemini-4-carbon', name: 'Carbon', efforts: ['high'] },
        { id: 'gemini-helium', name: 'Helium', efforts: ['low', 'high'] },
        { id: 'gemini-4-hydrogen', name: 'Hydrogen' },
      ],
    }));
    assert.deepEqual((await worker.call('accountLogin', {
      harnessId: 'agy', accountDir: ultraDir, methodId: 'oauth-personal',
    })).result, { ok: true });

    const catalog = (await worker.call('listModels', {})).result;
    assert.equal(catalog.supported, true);
    assert.equal(catalog.defaultSignedOut, undefined);
    assert.equal(catalog.sessionId, 'sess-default', 'keeps default sessionId without leaking isolated sessionId');
    assert.deepEqual(
      catalog.models.map((m) => m.id),
      ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen'],
    );
    assert.deepEqual(catalog.models.find((m) => m.id === 'gemini-helium').efforts, ['low', 'medium', 'high']);

    // Both default and isolated accounts now have their own saved model-list sessions and report ONLY their own models.
    const defaultStatus = (await worker.call('accountStatus', { harnessId: 'agy' })).result;
    const ultraStatus = (await worker.call('accountStatus', { harnessId: 'agy', accountDir: ultraDir })).result;
    assert.deepEqual(defaultStatus.models, ['gemini-helium', 'gemini-4-hydrogen']);
    assert.deepEqual(ultraStatus.models, ['gemini-4-neon', 'gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen']);
  });

  test('disjoint isolated accounts publish union, reuse cache on incremental refresh, and shrink immediately on sign-out or plan change', async (t) => {
    const fx = makeFixture(t);
    const acctA = path.join(fx.dir, 'acct-a');
    const acctB = path.join(fx.dir, 'acct-b');
    fs.mkdirSync(acctA, { recursive: true });
    fs.mkdirSync(acctB, { recursive: true });

    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({
      email: 'a@example.test', tier: 'Plan A', models: ['model-shared', 'model-a-only'],
    }));
    assert.equal((await worker.call('accountLogin', { harnessId: 'agy', accountDir: acctA, methodId: 'oauth-personal' })).result.ok, true);

    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({
      email: 'b@example.test', tier: 'Plan B', models: ['model-shared', 'model-b-only'],
    }));
    assert.equal((await worker.call('accountLogin', { harnessId: 'agy', accountDir: acctB, methodId: 'oauth-personal' })).result.ok, true);

    const first = (await worker.call('listModels', { incremental: true })).result;
    assert.equal(first.supported, true);
    assert.equal(first.defaultSignedOut, true);
    assert.equal(first.sessionId, undefined);
    assert.deepEqual(first.models.map((m) => m.id), ['model-shared', 'model-a-only', 'model-b-only']);

    // Each account status remains strictly isolated.
    assert.deepEqual((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acctA })).result.models, ['model-shared', 'model-a-only']);
    assert.deepEqual((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acctB })).result.models, ['model-shared', 'model-b-only']);

    // Repeat incremental listing hits per-account caches without launching agy again.
    const launchesBeforeCacheHit = readLaunches(fx.launchLog).length;
    const cached = (await worker.call('listModels', { incremental: true })).result;
    assert.deepEqual(cached.models.map((m) => m.id), ['model-shared', 'model-a-only', 'model-b-only']);
    assert.equal(readLaunches(fx.launchLog).length, launchesBeforeCacheHit, 'incremental refresh reused fresh per-account caches');

    // Plan upgrade on acctA observed by accountStatus invalidates acctA's cache and notifies main.js.
    const tokA = JSON.parse(fs.readFileSync(tokenFileOf(acctA), 'utf8'));
    tokA.models = ['model-shared', 'model-a-only', 'model-a-upgraded'];
    fs.writeFileSync(tokenFileOf(acctA), JSON.stringify(tokA));
    const notifyCountBeforeUpgrade = worker.notifications.filter((n) => n.method === 'model-sources-changed').length;
    const upgradedStatus = (await worker.call('accountStatus', { harnessId: 'agy', accountDir: acctA })).result;
    assert.deepEqual(upgradedStatus.models, ['model-shared', 'model-a-only', 'model-a-upgraded']);
    assert.equal(
      worker.notifications.filter((n) => n.method === 'model-sources-changed').length,
      notifyCountBeforeUpgrade + 1,
      'plan model change emits model-sources-changed',
    );
    const afterUpgrade = (await worker.call('listModels', { incremental: true })).result;
    assert.deepEqual(afterUpgrade.models.map((m) => m.id), ['model-shared', 'model-a-only', 'model-a-upgraded', 'model-b-only']);

    // Sign out acctB: accountStatus emits model-sources-changed and incremental listModels shrinks with 0 new probes.
    fs.rmSync(tokenFileOf(acctB), { force: true });
    const notifyCountBeforeSignOut = worker.notifications.filter((n) => n.method === 'model-sources-changed').length;
    assert.deepEqual((await worker.call('accountStatus', { harnessId: 'agy', accountDir: acctB })).result, { state: 'signed-out' });
    assert.equal(
      worker.notifications.filter((n) => n.method === 'model-sources-changed').length,
      notifyCountBeforeSignOut + 1,
      'isolated sign-out emits model-sources-changed',
    );
    const launchesBeforeShrink = readLaunches(fx.launchLog).length;
    const shrunk = (await worker.call('listModels', { incremental: true })).result;
    assert.deepEqual(shrunk.models.map((m) => m.id), ['model-shared', 'model-a-only', 'model-a-upgraded']);
    assert.equal(readLaunches(fx.launchLog).length, launchesBeforeShrink, 'shrunk union recomputed from cached acctA without re-spawning');
  });

  test('temporary model probe failures preserve each account catalog and recover on a later listing', async (t) => {
    const fx = makeFixture(t);
    const accountDir = path.join(fx.dir, 'acct');
    fs.mkdirSync(accountDir);
    const defaultToken = { id_token_email: 'default@example.test', models: ['default-only'] };
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify(defaultToken));
    const worker = startWorker(fx.env);
    t.after(() => worker.close());
    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'one@example.test', models: ['isolated-only'] }));
    assert.equal((await worker.call('accountLogin', { harnessId: 'agy', accountDir, methodId: 'oauth-personal' })).result.ok, true);
    const list = async () => (await worker.call('listModels', {})).result;
    const expected = ['default-only', 'isolated-only'];
    const first = await list();
    assert.deepEqual(first.models.map(m => m.id).sort(), expected);

    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ ...defaultToken, listingUnavailable: true }));
    const defaultFailure = await list();
    assert.equal(defaultFailure.error, undefined);
    assert.deepEqual(defaultFailure.models.map(m => m.id).sort(), expected);

    const pathToToken = tokenFileOf(accountDir);
    const before = fs.readFileSync(pathToToken, 'utf8');
    fs.writeFileSync(pathToToken, JSON.stringify({ ...JSON.parse(before), listingUnavailable: true }));
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify(defaultToken));
    const isolatedFailure = await list();
    assert.equal(isolatedFailure.error, undefined);
    assert.deepEqual(isolatedFailure.models.map(m => m.id).sort(), expected);

    fs.writeFileSync(pathToToken, before);
    assert.deepEqual((await list()).models.map(m => m.id).sort(), expected);
    assert.equal(readLaunches(fx.launchLog).at(-1).kind, 'session/resume');
  });

  test('a failed account without a prior catalog prevents publishing an incomplete union', async (t) => {
    const fx = makeFixture(t);
    const accountDir = path.join(fx.dir, 'acct');
    fs.mkdirSync(accountDir);
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ id_token_email: 'default@example.test', models: ['default-only'] }));
    const worker = startWorker(fx.env);
    t.after(() => worker.close());
    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'one@example.test', models: ['isolated-only'] }));
    assert.equal((await worker.call('accountLogin', { harnessId: 'agy', accountDir, methodId: 'oauth-personal' })).result.ok, true);
    const isolatedPath = tokenFileOf(accountDir);
    const isolatedToken = JSON.parse(fs.readFileSync(isolatedPath, 'utf8'));
    fs.writeFileSync(isolatedPath, JSON.stringify({ ...isolatedToken, listingUnavailable: true }));

    const unavailable = (await worker.call('listModels', {})).result;
    assert.equal(unavailable.error, 'list-failed');
    assert.equal(unavailable.models, undefined, 'does not publish only the default account models');

    fs.writeFileSync(isolatedPath, JSON.stringify(isolatedToken));
    const recovered = (await worker.call('listModels', {})).result;
    assert.deepEqual(recovered.models.map(m => m.id).sort(), ['default-only', 'isolated-only']);
  });

  test('a slow account cannot hold the full refresh past its deadline or drop the previous union', async (t) => {
    const fx = makeFixture(t);
    const accountDir = path.join(fx.dir, 'acct');
    fs.mkdirSync(accountDir);
    const timerShim = path.join(fx.dir, 'short-worker-timers.cjs');
    fs.writeFileSync(timerShim, `'use strict';
const originalSetTimeout = global.setTimeout.bind(global);
global.setTimeout = (callback, delay, ...args) => originalSetTimeout(
  callback,
  delay === 45_000 ? 4_000 : delay === 75_000 ? 2_000 : delay,
  ...args,
);
`);
    const preloadPath = timerShim.replace(/\\/g, '/');
    fx.env.NODE_OPTIONS = `${fx.env.NODE_OPTIONS ? `${fx.env.NODE_OPTIONS} ` : ''}--require=${JSON.stringify(preloadPath)}`;
    const defaultToken = { id_token_email: 'default@example.test', models: ['default-only'] };
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify(defaultToken));
    const worker = startWorker(fx.env);
    t.after(() => worker.close());
    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({ email: 'one@example.test', models: ['isolated-only'] }));
    assert.equal((await worker.call('accountLogin', { harnessId: 'agy', accountDir, methodId: 'oauth-personal' })).result.ok, true);
    const list = async () => (await worker.call('listModels', {})).result;
    const expected = ['default-only', 'isolated-only'];
    const first = await list();
    assert.deepEqual(first.models.map(m => m.id).sort(), expected);

    const isolatedPath = tokenFileOf(accountDir);
    const isolatedToken = JSON.parse(fs.readFileSync(isolatedPath, 'utf8'));
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ ...defaultToken, listingDelayMs: 80 }));
    fs.writeFileSync(isolatedPath, JSON.stringify({ ...isolatedToken, listingHangs: true }));
    const startedAt = Date.now();
    const timed = await list();
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed < 3_500, `full refresh should stop before the mapped 75-second deadline, took ${elapsed} ms`);
    assert.equal(timed.error, undefined);
    assert.deepEqual(timed.models.map(m => m.id).sort(), expected);
    assert.equal(timed.sessionId, first.sessionId, 'deadline fallback keeps the default account probe session');

    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify(defaultToken));
    fs.writeFileSync(isolatedPath, JSON.stringify(isolatedToken));
    assert.deepEqual((await list()).models.map(m => m.id).sort(), expected);
  });

  test('OAuth validation interrupted by a network error does not withdraw the default catalog', async (t) => {
    const fx = makeFixture(t);
    const token = { id_token_email: 'one@example.test', models: ['model-a'] };
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify(token));
    const worker = startWorker(fx.env);
    t.after(() => worker.close());
    const list = async (params = {}) => (await worker.call('listModels', params)).result;
    const first = await list();
    assert.deepEqual(first.models.map(m => m.id), ['model-a']);
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({ ...token, validationInterrupted: true }));
    const unavailable = await list({ sessionId: first.sessionId });
    assert.equal(unavailable.error, undefined);
    assert.deepEqual(unavailable.models.map(m => m.id), ['model-a']);
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify(token));
    const recovered = await list({ incremental: true, sessionId: first.sessionId });
    assert.deepEqual(recovered.models.map(m => m.id), ['model-a']);
  });

  test('last sign-out withdraws published and persisted models and modes across restart while keeping sign-in available', async (t) => {
    const fx = makeFixture(t);
    const accountDir = path.join(fx.dir, 'acct');
    fs.mkdirSync(accountDir);
    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({
      email: 'one@example.test', models: ['model-a'], modes: ['default', 'plan'], defaultMode: 'plan',
    }));
    let worker = startWorker(fx.env);
    t.after(() => worker.close());
    const login = () => worker.call('accountLogin', { harnessId: 'agy', accountDir, methodId: 'oauth-personal' });
    assert.equal((await login()).result.ok, true);
    const puts = [];
    let saved = {};
    let handle;
    let listings = 0;
    const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
    function startMain() {
      vm.runInNewContext(source, {
        setTimeout, clearTimeout,
        cindy: {
          request: async () => ({ ok: true, context: { locale: 'en' } }),
          onHostMessage(listener) { handle = listener; },
          node: {
            async request({ method, params }) {
              if (method === 'detect') return { ok: true, result: { available: true, version: '1.6.4' } };
              const reply = await worker.call(method, params);
              if (method === 'listModels') listings += 1;
              return { ok: true, result: reply.result };
            },
          },
        },
        fetch: async (url, init) => {
          if (url === '/kv' && !init) return { ok: true, json: async () => saved };
          if (url === '/kv') saved = JSON.parse(init.body);
          if (url === '/harnesses') puts.push(JSON.parse(init.body).harnesses[0]);
          return { ok: true, status: 204 };
        },
      }, { filename: 'main.js' });
    }
    function deliver(method) {
      const notification = worker.notifications.at(-1);
      assert.equal(notification.method, method);
      handle({ ...notification, type: 'event', name: 'node-notification' });
    }
    startMain();
    await waitFor(() => puts.at(-1)?.models?.length === 1, 5_000, 'initial catalog');
    assert.equal(saved.defaultMode, 'plan');
    assert.deepEqual(saved.models.map(m => m.id), ['model-a']);
    await worker.close();
    worker = startWorker(fx.env);
    fs.rmSync(tokenFileOf(accountDir));
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir })).result.state, 'signed-out');
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy', accountDir, force: true })).result.state, 'signed-out');
    assert.equal(worker.notifications.filter(n => n.method === 'model-sources-changed').length, 1);
    deliver('model-sources-changed');
    await waitFor(() => listings === 2, 5_000, 'listing after final sign-out');
    assert.deepEqual(saved.models, []);
    assert.deepEqual(saved.modes, []);
    assert.equal(saved.defaultMode, undefined);
    assert.equal(saved.modelsListedAt, 0);
    assert.equal(puts.at(-1).available, true);
    assert.equal(puts.at(-1).accounts.methods[0].id, 'oauth-personal');
    assert.equal(puts.at(-1).models, undefined);
    assert.equal(puts.at(-1).modes, undefined);
    assert.equal(puts.at(-1).defaultMode, undefined);
    const beforeRestart = puts.length;
    startMain();
    await waitFor(() => puts.length > beforeRestart, 5_000, 'publication after restart');
    assert.ok(puts.slice(beforeRestart).every(entry => !entry.models && !entry.modes));
    assert.equal((await login()).result.ok, true);
    deliver('account-ready');
    await waitFor(() => puts.at(-1)?.models?.[0]?.id === 'model-a', 5_000, 'catalog after signing back in');
    assert.equal(saved.defaultMode, 'plan');
  });

  test('multi-account listModels bounds concurrent agy probes to <= 2 across 5 accounts', async (t) => {
    const activeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-agy-495-conc-'));
    t.after(() => fs.rmSync(activeDir, { recursive: true, force: true }));
    const fx = makeFixture(t, { FAKE_ACTIVE_DIR: activeDir, FAKE_DELAY_MS: '120' });
    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    const dirs = [];
    for (let i = 0; i < 5; i += 1) {
      const acct = path.join(fx.dir, `acct-${i}`);
      fs.mkdirSync(acct, { recursive: true });
      dirs.push(acct);
      fs.writeFileSync(fx.nextLoginFile, JSON.stringify({
        email: `u${i}@example.test`, tier: `Plan ${i}`, models: ['shared-model', `unique-${i}`],
      }));
      assert.equal((await worker.call('accountLogin', { harnessId: 'agy', accountDir: acct, methodId: 'oauth-personal' })).result.ok, true);
    }

    const catalog = (await worker.call('listModels', {})).result;
    assert.equal(catalog.supported, true);
    assert.equal(catalog.defaultSignedOut, true);
    assert.deepEqual(
      catalog.models.map((m) => m.id),
      ['shared-model', 'unique-0', 'unique-1', 'unique-2', 'unique-3', 'unique-4'],
    );
    const maxConcurrent = Number(fs.readFileSync(path.join(activeDir, 'max.txt'), 'utf8'));
    assert.ok(maxConcurrent >= 1 && maxConcurrent <= 2, `expected concurrency <= 2, got ${maxConcurrent}`);
  });

  test('main.js drains account-ready arriving before detect, coalesces in-flight pool changes, and shrinks on model-sources-changed', async () => {
    class Channel { constructor() { this.onmessage = null; } postMessage() {} }
    const puts = [];
    const hostListeners = [];
    const listCalls = [];
    let releaseDetect;
    let releaseFirstList;
    let listPhase = 0;
    const context = vm.createContext({
      BroadcastChannel: Channel,
      setTimeout,
      clearTimeout,
      cindy: {
        request: async () => ({ ok: true, context: { locale: 'en', uiLocale: 'en' } }),
        node: {
          request: async (request) => {
            if (request.method === 'detect') {
              await new Promise((resolve) => { releaseDetect = resolve; });
              return { ok: true, result: { available: true, version: '1.6.4' } };
            }
            if (request.method === 'listModels') {
              listCalls.push(JSON.parse(JSON.stringify(request.params)));
              listPhase += 1;
              if (listPhase === 1) {
                await new Promise((resolve) => { releaseFirstList = resolve; });
                return {
                  ok: true,
                  result: {
                    supported: true,
                    models: [{ id: 'gemini-helium', name: 'Helium' }, { id: 'gemini-4-neon', name: 'Neon' }],
                    modes: ['default'],
                  },
                };
              }
              if (listPhase === 2) {
                return {
                  ok: true,
                  result: {
                    supported: true,
                    models: [{ id: 'gemini-helium', name: 'Helium' }, { id: 'gemini-4-neon', name: 'Neon' }, { id: 'gemini-4-carbon', name: 'Carbon' }],
                    modes: ['default'],
                  },
                };
              }
              return {
                ok: true,
                result: {
                  supported: true,
                  models: [{ id: 'gemini-helium', name: 'Helium' }],
                  modes: ['default'],
                },
              };
            }
            return { ok: true, result: { ok: true } };
          },
        },
        onHostMessage: (listener) => { hostListeners.push(listener); return () => {}; },
      },
      fetch: async (url, init) => {
        if (url === '/kv' && !init) {
          return {
            ok: true,
            json: async () => ({ models: [{ id: 'gemini-helium', name: 'Helium' }], modes: ['default'], modelsListedAt: Date.now() }),
          };
        }
        if (url === '/harnesses') puts.push(JSON.parse(init.body).harnesses[0]);
        return { ok: true, status: 200 };
      },
    });

    vm.runInContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), context, { filename: 'main.js' });
    await waitFor(() => typeof releaseDetect === 'function' && hostListeners.length > 0, 3_000, 'detect started');

    // account-ready arrives BEFORE detect() completes while /kv already had stale models.
    hostListeners[0]({ type: 'event', name: 'node-notification', method: 'account-ready', params: {} });
    releaseDetect();

    await waitFor(() => typeof releaseFirstList === 'function', 3_000, 'first incremental listModels started');
    assert.deepEqual(listCalls[0], { incremental: true });

    // Burst of notifications during an in-flight refresh coalesces into a single follow-up refresh.
    hostListeners[0]({ type: 'event', name: 'node-notification', method: 'account-ready', params: {} });
    hostListeners[0]({ type: 'event', name: 'node-notification', method: 'account-ready', params: {} });
    hostListeners[0]({ type: 'event', name: 'node-notification', method: 'model-sources-changed', params: {} });
    releaseFirstList();

    await waitFor(() => puts.some((entry) => entry.models?.length === 3), 3_000, 'coalesced union published');
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(listCalls.length, 2, 'three overlapping notifications coalesced into one follow-up refresh');

    // Sign-out notification shrinks published models back down.
    hostListeners[0]({ type: 'event', name: 'node-notification', method: 'model-sources-changed', params: {} });
    await waitFor(() => puts.at(-1)?.models?.length === 1 && puts.at(-1).models[0].id === 'gemini-helium', 3_000, 'shrunk catalog published');
    assert.equal(listCalls.length, 3);
    assert.deepEqual(listCalls[2], { incremental: true });
  });

  test('empty default listing still yields usable isolated account models and default sign-out emits model-sources-changed', async (t) => {
    const fx = makeFixture(t);
    const isolated = path.join(fx.dir, 'acct-isolated');
    fs.mkdirSync(isolated, { recursive: true });
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({
      id_token_email: 'default@example.test',
      tier_display_name: 'Google AI Free',
      models: [],
    }));
    const worker = startWorker(fx.env);
    t.after(() => worker.close());

    fs.writeFileSync(fx.nextLoginFile, JSON.stringify({
      email: 'pro@example.test', tier: 'Google AI Pro', models: ['gemini-4-neon'],
    }));
    assert.equal((await worker.call('accountLogin', { harnessId: 'agy', accountDir: isolated, methodId: 'oauth-personal' })).result.ok, true);

    const catalog = (await worker.call('listModels', {})).result;
    assert.equal(catalog.supported, true);
    assert.equal(catalog.error, undefined);
    assert.equal(catalog.sessionId, undefined, 'does not attach default sessionId when default listed no models');
    assert.deepEqual(catalog.models.map((m) => m.id), ['gemini-4-neon']);

    // Default observes signed-in then signed-out -> notifies main.js to recompute pool catalog.
    fs.writeFileSync(fx.defaultTokenFile, JSON.stringify({
      id_token_email: 'default@example.test',
      tier_display_name: 'Google AI Free',
      models: ['gemini-helium'],
    }));
    assert.equal((await worker.call('accountStatus', { harnessId: 'agy' })).result.state, 'signed-in');
    const union = (await worker.call('listModels', { incremental: true })).result;
    assert.deepEqual(union.models.map((m) => m.id), ['gemini-helium', 'gemini-4-neon']);

    const changesBefore = worker.notifications.filter((n) => n.method === 'model-sources-changed').length;
    fs.rmSync(fx.defaultTokenFile, { force: true });
    assert.deepEqual((await worker.call('accountStatus', { harnessId: 'agy' })).result, { state: 'signed-out' });
    assert.equal(worker.notifications.filter((n) => n.method === 'model-sources-changed').length, changesBefore + 1);
    const afterDefaultOut = (await worker.call('listModels', { incremental: true })).result;
    assert.equal(afterDefaultOut.defaultSignedOut, true);
    assert.deepEqual(afterDefaultOut.models.map((m) => m.id), ['gemini-4-neon']);
  });
});
