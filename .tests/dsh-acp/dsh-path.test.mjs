// Run: node --test .tests/dsh-acp/dsh-path.test.mjs
//
// Why: a user with dsh already installed saw "Not installed" because Cindy, started from the GUI,
// does not get the PATH their shell sets up (fnm, mise, asdf, a custom npm prefix…), and the only
// way out was installing a second, official copy. These tests cover the fix:
//   - a dsh path entered in the settings page is checked with `dsh --version`, saved, and then
//     used first by detection, the settings page and the task engine (dsh-acp.js);
//   - a chosen dsh that stops working is reported as such instead of being replaced silently;
//   - after choosing another dsh, Cindy only gets models read from that dsh;
//   - automatic search also looks where common Node.js version managers put npm's global bins;
//   - users who never choose a path keep exactly the dsh they had (official install first, then
//     the original search order).
// Every test uses its own temp HOME and PATH with fake dsh scripts; nothing is left behind.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dsh-acp');
const require = createRequire(import.meta.url);
const resolver = require(path.join(root, 'resolve-dsh.js'));
const isWin = process.platform === 'win32';
const SYSTEM_DIRS = isWin ? [] : ['/usr/local/bin', '/opt/homebrew/bin'];

const FAKE_DSH_SOURCE = `'use strict';
const fs = require('node:fs');
const args = process.argv.slice(2);
const version = process.env.FAKE_DSH_VERSION || '0.2.2';
if (args.length === 1 && args[0] === '--version') {
  if (process.env.FAKE_DSH_BROKEN === '1') {
    process.stderr.write('dsh requires Node.js ^24.22.3 or >=26.13.1\\n');
    process.exit(1);
  }
  process.stdout.write('dsh ' + version + '\\n');
  process.exit(0);
}
if (process.env.FAKE_DSH_LAUNCHFILE) fs.writeFileSync(process.env.FAKE_DSH_LAUNCHFILE, JSON.stringify({ version, args }));
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
`;

/** Real installs in fixed system directories would make "not installed" untestable. */
function systemHasDsh() {
  return SYSTEM_DIRS.some((dir) => fs.existsSync(path.join(dir, 'dsh')));
}

function samePath(a, b) {
  return isWin ? String(a).toLowerCase() === String(b).toLowerCase() : a === b;
}

/** A temp HOME with an empty PATH directory; `env` is everything the plugin process gets. */
function makeHome(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-path-test-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  const script = path.join(dir, 'fake-dsh.js');
  fs.writeFileSync(script, FAKE_DSH_SOURCE, 'utf8');
  const env = isWin
    ? {
        SystemRoot: process.env.SystemRoot || 'C:\\Windows',
        PATH: [bin, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')].join(';'),
        USERPROFILE: home,
        APPDATA: path.join(home, 'AppData', 'Roaming'),
        LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
        TEMP: os.tmpdir(),
        TMP: os.tmpdir(),
      }
    : { PATH: [bin, '/usr/bin', '/bin'].join(':'), HOME: home, TMPDIR: os.tmpdir() };
  return { dir, home, bin, script, env };
}

/** A fake dsh executable in `dir` that reports `version` (and fails `--version` when broken). */
function addDsh(fixture, dir, { version = '0.2.2', broken = false, mode = 0o755 } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const vars = `FAKE_DSH_VERSION=${version}${broken ? ' FAKE_DSH_BROKEN=1' : ''}`;
  if (isWin) {
    const file = path.join(dir, 'dsh.cmd');
    const sets = vars.split(' ').map((pair) => `@set "${pair}"\r\n`).join('');
    fs.writeFileSync(file, `${sets}@"${process.execPath}" "${fixture.script}" %*\r\n`);
    return file;
  }
  const file = path.join(dir, 'dsh');
  fs.writeFileSync(file, `#!/bin/sh\n${vars} exec "${process.execPath}" "${fixture.script}" "$@"\n`);
  fs.chmodSync(file, mode);
  return file;
}

/** The copy the settings page installs from the official source (see cli-installer.cjs). */
function addManagedDsh(fixture, version = '0.5.0') {
  const cli = resolver.managedDshRoot({ env: fixture.env });
  const id = randomUUID();
  const entry = path.join(cli, id, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
  fs.mkdirSync(path.dirname(entry), { recursive: true });
  fs.writeFileSync(entry, `process.env.FAKE_DSH_VERSION = ${JSON.stringify(version)};\nrequire(${JSON.stringify(fixture.script)});\n`);
  fs.writeFileSync(path.join(cli, 'current.json'), JSON.stringify({ id, node: process.execPath }));
  return entry;
}

/** Kills `child` when the test ends, so a failed assertion cannot leave the run hanging. */
function reap(t, child) {
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  return child;
}

function startWorker(t, env) {
  const child = reap(t, spawn(process.execPath, [path.join(root, 'worker.js')], { env, cwd: os.tmpdir(), stdio: 'pipe' }));
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  const waiting = new Map();
  let nextId = 0;
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    const resolve = waiting.get(message.id);
    if (resolve) {
      waiting.delete(message.id);
      resolve(message);
    }
  });
  const call = (method, params) => new Promise((resolve) => {
    const id = ++nextId;
    waiting.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) + '\n');
  });
  return {
    /** The worker's result, failing the test on a JSON-RPC error. */
    async result(method, params) {
      const response = await call(method, params);
      assert.equal(response.error, undefined, `${method} failed (stderr: ${stderr})`);
      return response.result;
    },
    call,
    async close() {
      child.stdin.end();
      assert.equal(await closed, 0, `worker exit code (stderr: ${stderr})`);
    },
  };
}

function startBridge(t, env) {
  const child = reap(t, spawn(process.execPath, [path.join(root, 'dsh-acp.js')], { env, cwd: os.tmpdir(), stdio: 'pipe' }));
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  return {
    child,
    stderr: () => stderr,
    closed: new Promise((resolve) => child.on('close', (code) => resolve(code))),
  };
}

async function waitFor(predicate, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Starts the task engine, waits until dsh is running, and reports which dsh it launched. */
async function launchedVersion(t, fixture) {
  const launchFile = path.join(fixture.dir, `launch-${randomUUID()}.json`);
  const bridge = startBridge(t, { ...fixture.env, FAKE_DSH_LAUNCHFILE: launchFile });
  await waitFor(() => fs.existsSync(launchFile) && fs.statSync(launchFile).size > 0, 8_000, 'dsh launch');
  bridge.child.stdin.end();
  assert.equal(await bridge.closed, 0, bridge.stderr());
  return JSON.parse(fs.readFileSync(launchFile, 'utf8'));
}

describe('dsh location chosen in the settings page', { concurrency: true, timeout: 30_000 }, () => {
  test('a chosen dsh comes before the official install and the search, and clearing restores them', async (t) => {
    const fixture = makeHome(t);
    addDsh(fixture, fixture.bin, { version: '0.2.2' });
    addManagedDsh(fixture, '0.5.0');
    const chosen = addDsh(fixture, path.join(fixture.home, 'tools', 'dsh-dev', 'bin'), { version: '0.9.0' });
    const worker = startWorker(t, fixture.env);

    const before = await worker.result('detect', { locale: 'en' });
    assert.equal(before.version, '0.5.0', 'the official install is used while nothing is chosen');
    assert.equal(before.source, 'managed');

    const saved = await worker.result('setDshPath', { path: chosen });
    assert.equal(saved.ok, true);
    assert.equal(saved.version, '0.9.0');
    assert.ok(samePath(saved.path, chosen));
    const stored = JSON.parse(fs.readFileSync(resolver.chosenDshFile({ env: fixture.env }), 'utf8'));
    assert.ok(samePath(stored.path, chosen));

    const after = await worker.result('detect', { locale: 'en' });
    assert.equal(after.available, true);
    assert.equal(after.version, '0.9.0');
    assert.equal(after.source, 'chosen');
    assert.ok(samePath(after.path, chosen));
    assert.equal((await launchedVersion(t, fixture)).version, '0.9.0', 'the task engine starts the chosen dsh');

    assert.deepEqual(await worker.result('clearDshPath'), { ok: true });
    assert.equal(fs.existsSync(resolver.chosenDshFile({ env: fixture.env })), false);
    const cleared = await worker.result('detect', { locale: 'en' });
    assert.equal(cleared.version, '0.5.0');
    assert.equal(cleared.source, 'managed');
    assert.equal((await launchedVersion(t, fixture)).version, '0.5.0');
    await worker.close();
  });

  test('a pasted folder, quotes and ~ lead to the dsh inside', async (t) => {
    const fixture = makeHome(t);
    const chosen = addDsh(fixture, path.join(fixture.home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'), { version: '0.7.1' });
    const worker = startWorker(t, fixture.env);
    const entry = isWin ? `"${path.dirname(chosen)}\\"` : `'~/.local/share/fnm/aliases/default/bin/'\n`;
    const saved = await worker.result('setDshPath', { path: entry });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.ok(samePath(saved.path, chosen));
    assert.equal(saved.version, '0.7.1');
    await worker.close();
  });

  test('entries that are not a working dsh are refused and the previous choice stays', async (t) => {
    const fixture = makeHome(t);
    const good = addDsh(fixture, path.join(fixture.home, 'good'), { version: '0.9.0' });
    const broken = addDsh(fixture, path.join(fixture.home, 'broken'), { broken: true });
    const other = path.join(fixture.home, 'other', isWin ? 'node.cmd' : 'node');
    fs.mkdirSync(path.dirname(other), { recursive: true });
    fs.writeFileSync(other, isWin ? '@exit /b 0\r\n' : '#!/bin/sh\nexit 0\n');
    if (!isWin) fs.chmodSync(other, 0o755);
    const worker = startWorker(t, fixture.env);
    assert.equal((await worker.result('setDshPath', { path: good })).ok, true);

    const refused = async (entry) => worker.result('setDshPath', { path: entry });
    assert.deepEqual(await refused('relative/dsh'), { ok: false, error: 'invalid-path' });
    assert.deepEqual(await refused('   '), { ok: false, error: 'invalid-path' });
    assert.deepEqual(await refused(`${good}\nrm -rf ~`), { ok: false, error: 'invalid-path' });
    assert.deepEqual(await refused(undefined), { ok: false, error: 'invalid-path' });
    assert.equal((await refused(path.join(fixture.home, 'missing', 'dsh'))).error, 'not-found');
    assert.equal((await refused(path.join(fixture.home, 'other'))).error, 'not-found', 'a folder without dsh');
    assert.equal((await refused(other)).error, 'not-dsh');
    const failed = await refused(broken);
    assert.equal(failed.error, 'not-runnable');
    assert.match(failed.detail, /exit code 1: dsh requires Node\.js \^24\.22\.3 or >=26\.13\.1/);
    if (!isWin) {
      const locked = addDsh(fixture, path.join(fixture.home, 'locked'), { mode: 0o644 });
      assert.equal((await refused(locked)).error, 'not-executable');
    }

    const still = await worker.result('detect', { locale: 'en' });
    assert.equal(still.source, 'chosen');
    assert.ok(samePath(still.path, good), 'a refused entry never replaces the saved choice');
    await worker.close();
  });

  test('a chosen dsh that disappears is reported, never swapped for another one', async (t) => {
    const fixture = makeHome(t);
    addDsh(fixture, fixture.bin, { version: '0.2.2' });
    const chosen = addDsh(fixture, path.join(fixture.home, 'dsh-dev'), { version: '0.9.0' });
    const worker = startWorker(t, fixture.env);
    assert.equal((await worker.result('setDshPath', { path: chosen })).ok, true);
    fs.rmSync(path.dirname(chosen), { recursive: true });

    const ja = await worker.result('detect', { locale: 'ja' });
    assert.equal(ja.available, false);
    assert.equal(ja.reason, 'not-runnable', 'not "not-installed": an official install would not be used anyway');
    assert.equal(ja.source, 'chosen');
    assert.ok(samePath(ja.path, chosen));
    assert.equal(ja.detail, 'the file no longer exists');
    assert.equal(ja.message, resolver.MESSAGES['chosen-unavailable'].ja);
    assert.deepEqual(Object.keys(ja.messages).sort(), ['en', 'ja', 'ko', 'zh-CN']);
    const zh = await worker.result('detect', { locale: 'zh-CN' });
    assert.match(zh.message, /你在插件设置里指定的 DeepSeek Harness/);

    const bridge = startBridge(t, { ...fixture.env, FAKE_DSH_LAUNCHFILE: path.join(fixture.dir, 'launch.json') });
    assert.equal(await bridge.closed, 127);
    assert.match(bridge.stderr(), /^\[dsh-acp\] The DeepSeek Harness \(dsh\) chosen in the plugin settings is no longer available at [^\n]+\n$/);
    assert.equal(fs.existsSync(path.join(fixture.dir, 'launch.json')), false, 'the dsh on PATH was not started instead');
    await worker.close();
  });

  test('without a chosen path, detection and the task engine keep the dsh they used before', async (t) => {
    const fixture = makeHome(t);
    const onPath = addDsh(fixture, fixture.bin, { version: '0.2.2' });
    // Also present in a directory only the new search looks at: it must not win over PATH.
    addDsh(fixture, path.join(fixture.home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'), { version: '0.8.0' });
    const worker = startWorker(t, fixture.env);
    const found = await worker.result('detect', { locale: 'en' });
    assert.equal(found.source, 'auto');
    assert.ok(samePath(found.path, onPath));
    assert.equal((await launchedVersion(t, fixture)).version, '0.2.2');

    const managed = addManagedDsh(fixture, '0.5.0');
    const official = await worker.result('detect', { locale: 'en' });
    assert.equal(official.source, 'managed', 'an official install keeps priority over any dsh found');
    assert.equal(official.path, managed);
    assert.equal((await launchedVersion(t, fixture)).version, '0.5.0');
    await worker.close();
  });

  test('the settings page chooses and clears dsh through main.js and Cindy follows the change', async (t) => {
    if (systemHasDsh()) {
      t.skip('a real dsh is installed in a fixed system directory on this machine');
      return;
    }
    const fixture = makeHome(t);
    const chosen = addDsh(fixture, path.join(fixture.home, 'custom', 'bin'), { version: '0.9.0' });
    const worker = startWorker(t, fixture.env);
    const channels = [];
    class TrackedChannel extends BroadcastChannel {
      // Its own namespace: tests in this process run at once and would otherwise hear each other.
      constructor(name) { super(`${name}:${t.name}`); channels.push(this); }
    }
    const timers = new Set();
    t.after(() => {
      channels.forEach((channel) => channel.close());
      timers.forEach((id) => clearInterval(id));
    });
    const published = [];
    const nodeCalls = [];
    vm.runInContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), vm.createContext({
      BroadcastChannel: TrackedChannel, setTimeout, clearTimeout,
      cindy: {
        request: async () => ({ ok: true, context: { locale: 'ja', uiLocale: 'ja' } }),
        node: {
          // The real worker answers; model listing and billing are out of scope here.
          request: async (request) => {
            const copy = JSON.parse(JSON.stringify(request));
            nodeCalls.push(copy);
            if (copy.method === 'listModels' || copy.method === 'usage') return { ok: false };
            const response = await worker.call(copy.method, copy.params);
            return response.error ? { ok: false, message: response.error.message } : { ok: true, result: response.result };
          },
        },
        onHostMessage: () => () => {},
      },
      fetch: async (url, init) => {
        if (url === '/harnesses') published.push(JSON.parse(init.body).harnesses[0]);
        return { ok: true, status: 204, json: async () => ({}) };
      },
    }), { filename: 'main.js' });

    // settings.js on a minimal DOM, in Japanese.
    const elements = new Map();
    const el = (id) => {
      if (!elements.has(id)) {
        const listeners = {};
        elements.set(id, {
          id, textContent: '', hidden: false, disabled: false, value: '', placeholder: '', attributes: {}, listeners,
          setAttribute(name, value) { this.attributes[name] = value; },
          addEventListener(type, listener) { listeners[type] = listener; },
        });
      }
      return elements.get(id);
    };
    const page = vm.createContext({
      BroadcastChannel: TrackedChannel, crypto: globalThis.crypto, setTimeout, clearTimeout,
      setInterval: (...args) => { const id = setInterval(...args); timers.add(id); return id; },
      clearInterval: (id) => { timers.delete(id); clearInterval(id); },
      document: { getElementById: el, documentElement: {}, addEventListener() {} },
      fetch: async (url) => ({
        ok: true,
        json: async () => (url === '/app-context' ? { ok: true, context: { locale: 'ja', uiLocale: 'ja' } } : { state: 'running' }),
      }),
    });
    page.window = page;
    let recheck;
    page.createCliMaintenance = (channel, refresh) => {
      recheck = refresh; // the page's own "check again"
      return () => {};
    };
    vm.runInContext(fs.readFileSync(path.join(root, 'settings.js'), 'utf8'), page, { filename: 'settings.js' });
    const submit = () => el('path-form').listeners.submit({ preventDefault() {} });

    await waitFor(() => el('badge').textContent === 'Not installed', 8_000, 'first detection');
    assert.equal(el('path-title').textContent, 'dsh の場所');
    assert.equal(el('path-mode').textContent, '自動検出');
    assert.equal(el('path-clear').hidden, true);
    assert.match(el('path-help').textContent, /which dsh/);

    el('path-input').value = `  ${chosen}  `;
    submit();
    assert.equal(el('path-use').textContent, '確認中…');
    assert.equal(el('path-input').disabled, true);
    await waitFor(() => el('path-note').textContent === 'この dsh に切り替えました。', 8_000, 'path saved');
    assert.equal(el('path-mode').textContent, '指定したパスを使用');
    assert.equal(el('badge').textContent, 'Ready');
    assert.equal(el('version').textContent, '0.9.0');
    assert.ok(samePath(el('path').textContent, chosen));
    assert.equal(el('path-input').value, '');
    assert.equal(el('path-clear').hidden, false);
    assert.equal(el('path-clear').textContent, '自動検出に戻す');
    assert.deepEqual(nodeCalls.find((call) => call.method === 'setDshPath'), { method: 'setDshPath', params: { path: chosen }, timeoutMs: 30_000 });
    await waitFor(() => published.at(-1)?.available === true, 3_000, 'engine republished');
    assert.equal(published.at(-1).version, '0.9.0');
    assert.equal(JSON.stringify(published).includes(chosen), false, 'the executable path never leaves the plugin');

    // The chosen dsh goes away: the next check says so instead of the earlier "now using".
    fs.rmSync(path.dirname(chosen), { recursive: true });
    recheck();
    await waitFor(() => el('path-note').attributes['data-tone'] === 'error', 8_000, 'broken choice shown');
    assert.equal(el('path-note').textContent, '指定した dsh を現在使用できません。パスを指定し直すか、自動検出に戻してください。');
    assert.equal(el('path-mode').attributes['data-tone'], 'error');
    assert.equal(el('badge').textContent, 'Can’t run');
    await waitFor(() => published.at(-1)?.available === false, 3_000, 'engine republished as not runnable');
    assert.equal(published.at(-1).reason, 'not-runnable');
    assert.equal(published.at(-1).message, resolver.MESSAGES['chosen-unavailable'].ja, 'the model picker explains it in Japanese');

    el('path-input').value = 'dsh';
    submit();
    await waitFor(() => el('path-note').attributes['data-tone'] === 'error', 8_000, 'refusal shown');
    assert.match(el('path-note').textContent, /^dsh のフルパスを入力してください/);
    assert.equal(el('path-mode').textContent, '指定したパスを使用', 'a refused entry keeps the current choice');

    el('path-clear').listeners.click();
    await waitFor(() => el('path-note').textContent === '自動検出に戻しました。', 8_000, 'path cleared');
    assert.equal(el('path-mode').textContent, '自動検出');
    assert.equal(el('badge').textContent, 'Not installed');
    await waitFor(() => published.at(-1)?.available === false, 3_000, 'engine republished as unavailable');
    assert.equal(published.at(-1).reason, 'not-installed');
    await worker.close();
  });

  test('choosing another dsh drops the previous one\'s models, also from a listing still running', async (t) => {
    if (systemHasDsh()) {
      t.skip('a real dsh is installed in a fixed system directory on this machine');
      return;
    }
    // Review finding on this PR: opening the settings page starts reading models from the dsh in
    // use; a dsh chosen meanwhile was published with the old list, so the picker offered models
    // the new dsh may not accept.
    const fixture = makeHome(t);
    addDsh(fixture, fixture.bin, { version: '0.2.2' });
    const chosen = addDsh(fixture, path.join(fixture.home, 'custom', 'bin'), { version: '0.9.0' });
    const worker = startWorker(t, fixture.env);
    const channels = [];
    class TrackedChannel extends BroadcastChannel {
      constructor(name) { super(`${name}:${t.name}`); channels.push(this); }
    }
    t.after(() => channels.forEach((channel) => channel.close()));
    const modelsOf = (version) => [{ id: `model-${version}`, name: `Model ${version}` }];
    const published = [];
    const saved = [];
    const listings = [];
    let running = 0;
    let overlapped = false;
    vm.runInContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), vm.createContext({
      BroadcastChannel: TrackedChannel, setTimeout, clearTimeout,
      cindy: {
        request: async () => ({ ok: true, context: { locale: 'en', uiLocale: 'en' } }),
        node: {
          request: async (request) => {
            const copy = JSON.parse(JSON.stringify(request));
            if (copy.method === 'usage') return { ok: false };
            if (copy.method === 'listModels') {
              // Like the worker, a listing asks the dsh in use when it starts; it answers when the test says so.
              running++;
              if (running > 1) overlapped = true;
              const { version } = (await worker.call('detect')).result;
              await new Promise((release) => listings.push({ version, release }));
              running--;
              return { ok: true, result: { supported: true, models: modelsOf(version) } };
            }
            const response = await worker.call(copy.method, copy.params);
            return response.error ? { ok: false, message: response.error.message } : { ok: true, result: response.result };
          },
        },
        onHostMessage: () => () => {},
      },
      fetch: async (url, init) => {
        if (url === '/harnesses') published.push(JSON.parse(init.body).harnesses[0]);
        if (url === '/kv' && init && init.method === 'PUT') saved.push(JSON.parse(init.body));
        // The previous run saved the old dsh's list long enough ago to be read again.
        const body = url === '/kv' && !init ? { models: modelsOf('0.2.2'), modelsListedAt: 0 } : {};
        return { ok: true, status: 200, json: async () => body };
      },
    }), { filename: 'main.js' });

    const page = new TrackedChannel('dsh-acp');
    const replies = [];
    page.onmessage = (event) => replies.push(event.data);
    await waitFor(() => published.length > 0, 8_000, 'start-up detection');
    assert.deepEqual(published.at(-1).models, modelsOf('0.2.2'));
    page.postMessage({ type: 'detect-request', reqId: 'settings-opened' });
    await waitFor(() => listings.length === 1, 8_000, 'models read when settings open');
    assert.equal(listings[0].version, '0.2.2');

    page.postMessage({ type: 'path-request', reqId: 'choose', op: 'set', path: chosen });
    await waitFor(() => replies.some((message) => message.type === 'path-result' && message.reqId === 'choose'), 8_000, 'path saved');
    const switchedAt = published.length;
    assert.equal(published.at(-1).version, '0.9.0');
    assert.equal(published.at(-1).models, undefined, 'the chosen dsh is not published with the previous dsh\'s models');

    listings[0].release(); // the old listing ends only after the switch
    await waitFor(() => listings.length === 2, 8_000, 'models read from the chosen dsh');
    assert.equal(listings[1].version, '0.9.0');
    assert.equal(overlapped, false, 'one dsh model listing at a time');
    listings[1].release();
    await waitFor(() => published.at(-1).models !== undefined, 8_000, 'new models published');
    assert.deepEqual(published.at(-1).models, modelsOf('0.9.0'));
    assert.equal(published.at(-1).version, '0.9.0');
    assert.equal(JSON.stringify(published.slice(switchedAt)).includes('model-0.2.2'), false, 'nothing after the switch carries old models');
    assert.equal(JSON.stringify(saved).includes('model-0.2.2'), false, 'a restart does not bring the old models back');
    assert.deepEqual(saved.at(-1).models, modelsOf('0.9.0'));
    await worker.close();
  });

  test('with a chosen dsh the settings page names newer official versions without offering to install them', async (t) => {
    const elements = new Map();
    const el = (id) => {
      if (!elements.has(id)) {
        const listeners = {};
        elements.set(id, {
          id, textContent: '', hidden: false, disabled: false, dataset: {}, attributes: {}, style: {}, listeners,
          setAttribute(name, value) { this.attributes[name] = value; },
          addEventListener(type, listener) { listeners[type] = listener; },
        });
      }
      return elements.get(id);
    };
    const channels = [];
    class TrackedChannel extends BroadcastChannel {
      // Its own namespace: tests in this process run at once and would otherwise hear each other.
      constructor(name) { super(`${name}:${t.name}`); channels.push(this); }
    }
    const timers = new Set();
    t.after(() => {
      channels.forEach((channel) => channel.close());
      timers.forEach((id) => clearInterval(id));
    });
    const context = vm.createContext({
      BroadcastChannel: TrackedChannel, crypto: globalThis.crypto, setTimeout, clearTimeout,
      setInterval: (...args) => { const id = setInterval(...args); timers.add(id); return id; },
      clearInterval: (id) => { timers.delete(id); clearInterval(id); },
      document: { getElementById: el, addEventListener() {}, visibilityState: 'visible' },
      fetch: async () => ({ ok: true, json: async () => ({}) }),
    });
    context.window = context;
    vm.runInContext(fs.readFileSync(path.join(root, 'cli-settings.js'), 'utf8'), context, { filename: 'cli-settings.js' });
    const render = context.createCliMaintenance(new TrackedChannel('dsh-acp'), () => {}, 'recheck');
    // Stands in for main.js: every state request and version check finds 0.3.0 officially.
    const host = new TrackedChannel('dsh-acp');
    const checks = [];
    host.onmessage = ({ data }) => {
      if (data?.type === 'cli-maintenance') checks.push(data.action);
      if (data?.type !== 'cli-state-request' && data?.type !== 'cli-maintenance') return;
      host.postMessage({ type: 'cli-state', reqId: data.reqId || 'state', action: 'check', result: { state: 'newer', version: '0.3.0' } });
    };

    render({ available: true, version: '0.2.2', source: 'auto' }, 'zh-CN', false);
    await waitFor(() => checks.length === 1 && !el('cli-action').hidden, 3_000, 'update offered for a found dsh');
    assert.equal(el('cli-action').textContent, '更新到 0.3.0（npm latest）');

    render({ available: true, version: '0.2.2', source: 'chosen' }, 'zh-CN', false);
    assert.equal(el('cli-action').hidden, true, 'no install that the chosen dsh would hide anyway');
    assert.equal(el('cli-status').textContent, 'npm latest 提供新版本 0.3.0');
    assert.deepEqual(checks, ['check']);
  });

  test('automatic search finds dsh where Node.js version managers and npm prefixes put it', async (t) => {
    if (isWin || systemHasDsh()) {
      t.skip('POSIX layouts (Windows directories are covered by the search-order test), and no system-wide dsh');
      return;
    }
    // Each case: [layout, extra environment] in a fresh HOME with nothing else installed.
    const layouts = (h, d) => [
      ['fnm (XDG default)', `${h}/.local/share/fnm/node-versions/v24.9.0/installation/bin`],
      ['fnm default alias', `${h}/.local/share/fnm/aliases/default/bin`],
      ['fnm (macOS, older releases)', `${h}/Library/Application Support/fnm/node-versions/v24.9.0/installation/bin`],
      ['fnm (~/.fnm)', `${h}/.fnm/node-versions/v24.9.0/installation/bin`],
      ['fnm (FNM_DIR)', `${d}/fnm-custom/node-versions/v24.9.0/installation/bin`, { FNM_DIR: `${d}/fnm-custom` }],
      ['fnm (XDG_DATA_HOME)', `${d}/xdg/fnm/aliases/default/bin`, { XDG_DATA_HOME: `${d}/xdg` }],
      ['mise', `${h}/.local/share/mise/installs/node/24.9.0/bin`],
      ['mise global link', `${h}/.local/share/mise/installs/node/global/bin`],
      ['mise (MISE_DATA_DIR)', `${d}/mise-data/installs/node/24.9.0/bin`, { MISE_DATA_DIR: `${d}/mise-data` }],
      ['mise (MISE_INSTALLS_DIR)', `${d}/mise-installs/node/24.9.0/bin`, { MISE_INSTALLS_DIR: `${d}/mise-installs` }],
      ['mise (XDG_DATA_HOME)', `${d}/xdg/mise/installs/node/24.9.0/bin`, { XDG_DATA_HOME: `${d}/xdg` }],
      ['asdf', `${h}/.asdf/installs/nodejs/24.9.0/bin`],
      ['asdf (ASDF_DATA_DIR)', `${d}/asdf-data/installs/nodejs/24.9.0/bin`, { ASDF_DATA_DIR: `${d}/asdf-data` }],
      ['n (n-install)', `${h}/n/bin`],
      ['n (N_PREFIX)', `${d}/n-prefix/bin`, { N_PREFIX: `${d}/n-prefix` }],
      ['NPM_CONFIG_PREFIX', `${d}/npm-prefix/bin`, { NPM_CONFIG_PREFIX: `${d}/npm-prefix` }],
      ['npm_config_prefix', `${d}/npm-lower/bin`, { npm_config_prefix: `${d}/npm-lower` }],
      ['VOLTA_HOME', `${d}/volta/bin`, { VOLTA_HOME: `${d}/volta` }],
      ['PNPM_HOME (pnpm 10)', `${d}/pnpm-home`, { PNPM_HOME: `${d}/pnpm-home` }],
      ['PNPM_HOME (pnpm 11+)', `${d}/pnpm-home/bin`, { PNPM_HOME: `${d}/pnpm-home` }],
      ['pnpm 11+ default home', `${h}/.local/share/pnpm/bin`],
      ['BUN_INSTALL', `${d}/bun/bin`, { BUN_INSTALL: `${d}/bun` }],
      ['BUN_INSTALL_BIN', `${d}/bun-bin`, { BUN_INSTALL_BIN: `${d}/bun-bin` }],
    ];
    const count = layouts('', '').length;
    for (let i = 0; i < count; i += 1) {
      const fixture = makeHome(t);
      const [name, dir, extra] = layouts(fixture.home, fixture.dir)[i];
      const dsh = addDsh(fixture, dir);
      const env = { ...fixture.env, ...extra };
      assert.equal(resolver.resolveDsh({ env }), dsh, name);
      assert.equal(resolver.readChosenDsh({ env }), null);
    }
  });

  test('the newest Node.js version with dsh wins inside a version manager', async (t) => {
    if (isWin || systemHasDsh()) {
      t.skip('POSIX layouts only, and no system-wide dsh');
      return;
    }
    const fixture = makeHome(t);
    const versions = path.join(fixture.home, '.local', 'share', 'mise', 'installs', 'node');
    addDsh(fixture, path.join(versions, '24.9.0', 'bin'));
    const newest = addDsh(fixture, path.join(versions, '24.10.0', 'bin'));
    fs.mkdirSync(path.join(versions, '25.0.0', 'bin'), { recursive: true }); // no dsh here
    fs.symlinkSync(path.join(versions, '24.9.0'), path.join(versions, '24')); // mise's partial-version link
    assert.equal(resolver.resolveDsh({ env: fixture.env }), newest);
  });

  test('earlier search locations keep priority; new ones are only added after them', async (t) => {
    const fixture = makeHome(t);
    const extra = isWin
      ? { FNM_DIR: path.join(fixture.dir, 'fnm'), NPM_CONFIG_PREFIX: path.join(fixture.dir, 'npm') }
      : { FNM_DIR: path.join(fixture.dir, 'fnm'), NPM_CONFIG_PREFIX: path.join(fixture.dir, 'npm'), XDG_DATA_HOME: path.join(fixture.dir, 'xdg') };
    const env = { ...fixture.env, ...extra };
    const h = fixture.home;
    // The search order of the previous release, verbatim.
    const before = isWin
      ? [...fixture.env.PATH.split(';'), path.join(env.APPDATA, 'npm'), path.join(env.LOCALAPPDATA, 'Volta', 'bin'), path.join(env.LOCALAPPDATA, 'pnpm')]
      : [fixture.bin, '/usr/bin', '/bin', `${h}/.npm-global/bin`, `${h}/.local/bin`, `${h}/.volta/bin`, '/usr/local/bin', '/opt/homebrew/bin',
          `${h}/Library/pnpm`, `${h}/.local/share/pnpm`, `${h}/.bun/bin`];
    const dirs = resolver.candidateDirs({ env });
    assert.deepEqual(dirs.slice(0, before.length), before);
    const added = dirs.slice(before.length);
    assert.ok(added.includes(isWin ? path.join(extra.NPM_CONFIG_PREFIX) : path.join(extra.NPM_CONFIG_PREFIX, 'bin')));
    assert.ok(added.includes(isWin ? path.join(extra.FNM_DIR, 'aliases', 'default') : path.join(extra.FNM_DIR, 'aliases', 'default', 'bin')));

    if (!isWin && !systemHasDsh()) {
      const old = addDsh(fixture, path.join(h, '.local', 'bin'));
      addDsh(fixture, path.join(extra.FNM_DIR, 'aliases', 'default', 'bin'));
      assert.equal(resolver.resolveDsh({ env }), old, 'a dsh found before is still the one used');
    }
  });

  test('dsh from a custom npm prefix finds the Node.js of a version manager', async (t) => {
    if (isWin) {
      t.skip('npm shims on Windows locate node themselves');
      return;
    }
    const fixture = makeHome(t);
    const nodeDir = path.join(fixture.home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin');
    fs.mkdirSync(nodeDir, { recursive: true });
    fs.symlinkSync(process.execPath, path.join(nodeDir, 'node'));
    const dsh = addDsh(fixture, path.join(fixture.dir, 'npm-prefix', 'bin'));
    const entries = resolver.childEnv(dsh, { env: fixture.env }).PATH.split(':');
    assert.equal(entries[0], path.dirname(dsh));
    assert.deepEqual(entries.slice(1, 4), [fixture.bin, '/usr/bin', '/bin'], 'the inherited PATH still comes next');
    assert.ok(entries.includes(nodeDir), entries.join(':'));
  });

  test('an unreadable or foreign dsh-path.json is ignored instead of breaking detection', async (t) => {
    const fixture = makeHome(t);
    const onPath = addDsh(fixture, fixture.bin);
    const file = resolver.chosenDshFile({ env: fixture.env });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (const content of ['{not json', JSON.stringify({ path: 'relative/dsh' }), JSON.stringify({ path: 42 })]) {
      fs.writeFileSync(file, content);
      assert.equal(resolver.readChosenDsh({ env: fixture.env }), null, content);
      assert.ok(samePath(resolver.resolveDsh({ env: fixture.env }), onPath));
    }
  });
});
