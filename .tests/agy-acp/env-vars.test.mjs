// Requirement: users configure extra environment variables (KEY=VALUE text) in the plugin
// settings, and every agy process the plugin starts gets them, without breaking the values the
// plugin must control itself. Run: node --test .tests/agy-acp/env-vars.test.mjs
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'cindy-antigravity-acp');
const envVars = require(path.join(root, 'agy-env-vars.js'));
const resolveAgy = require(path.join(root, 'resolve-agy.js'));
const { HOST_PROXY_URL_ENV } = require(path.join(root, 'agy-host-routing.js'));

function tempConfigHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-env-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function baseEnv(configHome, extra) {
  return { PATH: '/usr/bin:/bin', HOME: configHome, XDG_CONFIG_HOME: configHome, ...extra };
}

function configFileIn(configHome) {
  return path.join(configHome, 'cindy-antigravity-acp', 'config.json');
}

describe('parseEnvText', () => {
  test('reads KEY=VALUE lines, skipping blanks and comments', () => {
    const parsed = envVars.parseEnvText('# proxy\nHTTPS_PROXY=http://127.0.0.1:7890\n\n  NO_PROXY = localhost,127.0.0.1  \n');
    assert.deepEqual(parsed, { ok: true, env: { HTTPS_PROXY: 'http://127.0.0.1:7890', NO_PROXY: 'localhost,127.0.0.1' } });
  });

  test('accepts shell-style export prefixes, quotes, "=" inside values and empty values', () => {
    const parsed = envVars.parseEnvText('export A="x y"\nB=\'q\'\nC=a=b=c\nD=\r\nE=""');
    assert.deepEqual(parsed, { ok: true, env: { A: 'x y', B: 'q', C: 'a=b=c', D: '', E: '' } });
  });

  test('a later duplicate wins, like in a shell', () => {
    assert.deepEqual(envVars.parseEnvText('A=1\nA=2').env, { A: '2' });
  });

  test('empty text means no variables', () => {
    assert.deepEqual(envVars.parseEnvText(''), { ok: true, env: {} });
    assert.deepEqual(envVars.parseEnvText('\n# only a comment\n'), { ok: true, env: {} });
  });

  test('reports the first bad line with a reason', () => {
    const cases = [
      ['A=1\nnot a pair', 'missing-equals', 2],
      ['=value', 'missing-equals', 1],
      ['1ABC=x', 'invalid-name', 1],
      ['A-B=x', 'invalid-name', 1],
      ['A B=x', 'invalid-name', 1],
      ['PATH=/tmp', 'reserved-name', 1],
      ['path=/tmp', 'reserved-name', 1],
      ['CINDY_HOST_MODEL_PROXY_URL=http://x', 'reserved-name', 1],
      ['cindy_ghost_id=x', 'reserved-name', 1],
      ['A=tab\there', 'invalid-value', 1],
      ['A=' + 'x'.repeat(4097), 'invalid-value', 1],
      ['N'.repeat(129) + '=x', 'invalid-name', 1],
    ];
    for (const [text, error, line] of cases) {
      assert.deepEqual(envVars.parseEnvText(text), { ok: false, error, line }, text.slice(0, 40));
    }
  });

  test('allows up to 64 variables and rejects the 65th', () => {
    const lines = Array.from({ length: 65 }, (_, i) => `V${i}=x`);
    assert.equal(envVars.parseEnvText(lines.slice(0, 64).join('\n')).ok, true);
    assert.deepEqual(envVars.parseEnvText(lines.join('\n')), { ok: false, error: 'too-many', line: 65 });
  });

  test('rejects non-text input', () => {
    assert.equal(envVars.parseEnvText(undefined).ok, false);
    assert.equal(envVars.parseEnvText({ A: 1 }).ok, false);
  });
});

describe('saving and reading the variables', () => {
  test('round-trips through env.json next to the plugin config, readable only by the user', (t) => {
    const home = tempConfigHome(t);
    const configFile = configFileIn(home);
    const saved = envVars.writeEnvText(configFile, 'HTTPS_PROXY=http://127.0.0.1:7890\nFOO=bar');
    assert.deepEqual(saved, { ok: true, env: { HTTPS_PROXY: 'http://127.0.0.1:7890', FOO: 'bar' } });
    const file = path.join(home, 'cindy-antigravity-acp', 'env.json');
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }
    assert.deepEqual(envVars.readEnvConfig(configFile), { kind: 'configured', env: saved.env });
    assert.equal(envVars.formatEnvText(envVars.readUserEnv(configFile)), 'HTTPS_PROXY=http://127.0.0.1:7890\nFOO=bar');
    assert.ok(!fs.existsSync(configFile), 'the custom-path config is left alone');
  });

  test('saving empty text removes the file', (t) => {
    const configFile = configFileIn(tempConfigHome(t));
    envVars.writeEnvText(configFile, 'A=1');
    assert.deepEqual(envVars.writeEnvText(configFile, '  \n# none\n'), { ok: true, env: {} });
    assert.deepEqual(envVars.readEnvConfig(configFile), { kind: 'none' });
  });

  test('invalid text is not saved and keeps the previous variables', (t) => {
    const configFile = configFileIn(tempConfigHome(t));
    envVars.writeEnvText(configFile, 'A=1');
    assert.deepEqual(envVars.writeEnvText(configFile, 'PATH=/evil'), { ok: false, error: 'reserved-name', line: 1 });
    assert.deepEqual(envVars.readUserEnv(configFile), { A: '1' });
  });

  test('a corrupt or hand-edited file is not used', (t) => {
    const home = tempConfigHome(t);
    const configFile = configFileIn(home);
    const file = path.join(home, 'cindy-antigravity-acp', 'env.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (const body of ['{oops', '[]', '{"env":[]}', '{"env":{"PATH":"/evil"}}', '{"env":{"A":1}}', '{"env":{"A":"line\\nbreak"}}']) {
      fs.writeFileSync(file, body);
      assert.deepEqual(envVars.readEnvConfig(configFile), { kind: 'invalid' }, body);
      assert.deepEqual(envVars.readUserEnv(configFile), {}, body);
    }
    fs.writeFileSync(file, 'x'.repeat(64 * 1024 + 1));
    assert.deepEqual(envVars.readEnvConfig(configFile), { kind: 'invalid' });
  });

  test('without a config location nothing is read and saving fails cleanly', () => {
    assert.deepEqual(envVars.readEnvConfig(null), { kind: 'none' });
    assert.deepEqual(envVars.writeEnvText(null, 'A=1'), { ok: false, error: 'write-failed' });
  });

  test('a write failure is reported and leaves no temp file', (t) => {
    const home = tempConfigHome(t);
    const blocker = path.join(home, 'cindy-antigravity-acp');
    fs.writeFileSync(blocker, 'not a directory');
    assert.deepEqual(envVars.writeEnvText(path.join(blocker, 'config.json'), 'A=1'), { ok: false, error: 'write-failed' });
    assert.deepEqual(fs.readdirSync(home), ['cindy-antigravity-acp']);
  });

  test('values with surrounding whitespace or quotes survive being shown and saved again', (t) => {
    const configFile = configFileIn(tempConfigHome(t));
    const env = { A: ' x ', B: '"quoted"', C: "'single'", D: '"', E: 'plain "inner" quotes', F: '' };
    const first = envVars.writeEnvText(configFile, envVars.formatEnvText(env));
    assert.deepEqual(first, { ok: true, env });
    const shown = envVars.formatEnvText(envVars.readUserEnv(configFile));
    assert.deepEqual(envVars.writeEnvText(configFile, shown + '\nG=added'), { ok: true, env: { ...env, G: 'added' } });
    assert.equal(envVars.formatEnvText({ HTTPS_PROXY: 'http://127.0.0.1:7890' }), 'HTTPS_PROXY=http://127.0.0.1:7890');
  });

  test('content whose saved file would be too large to read back is rejected and keeps the previous variables', (t) => {
    const configFile = configFileIn(tempConfigHome(t));
    envVars.writeEnvText(configFile, 'A=1');
    const text = Array.from({ length: 8 }, (_, i) => `V${i}=${'环'.repeat(3000)}`).join('\n');
    assert.ok(text.length < 64 * 1024, 'passes the character limits on its own');
    assert.deepEqual(envVars.writeEnvText(configFile, text), { ok: false, error: 'too-large' });
    assert.deepEqual(envVars.readUserEnv(configFile), { A: '1' });
  });
});

describe('childEnv merges the variables into every agy environment', () => {
  const agyPath = '/opt/agy/bin/agy';

  test('adds saved variables and overrides inherited ones of the same name', (t) => {
    const home = tempConfigHome(t);
    envVars.writeEnvText(configFileIn(home), 'HTTPS_PROXY=http://127.0.0.1:7890\nLANG=C');
    const env = resolveAgy.childEnv(agyPath, { env: baseEnv(home, { LANG: 'en_US.UTF-8' }), platform: 'darwin' });
    assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:7890');
    assert.equal(env.LANG, 'C');
    assert.equal(env.PATH.split(':')[0], '/opt/agy/bin', 'PATH is still computed by the plugin');
  });

  test('without saved variables the environment is unchanged', (t) => {
    const home = tempConfigHome(t);
    const env = resolveAgy.childEnv(agyPath, { env: baseEnv(home, { FOO: 'inherited' }), platform: 'darwin' });
    assert.equal(env.FOO, 'inherited');
    assert.equal(env.HTTPS_PROXY, undefined);
    assert.equal(env.NO_PROXY, undefined);
  });

  test('replaces the lowercase proxy bridge Cindy injects, writing proxy settings in both cases', () => {
    const env = resolveAgy.childEnv(agyPath, {
      env: {
        PATH: '/usr/bin',
        HTTPS_PROXY: 'http://127.0.0.1:50001',
        https_proxy: 'http://127.0.0.1:50001',
        NO_PROXY: 'localhost,127.0.0.1,::1',
        no_proxy: 'localhost,127.0.0.1,::1',
      },
      platform: 'darwin',
      userEnv: { HTTPS_PROXY: 'http://127.0.0.1:7897', all_proxy: 'socks5://127.0.0.1:7897' },
    });
    assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:7897');
    assert.equal(env.https_proxy, 'http://127.0.0.1:7897');
    assert.equal(env.ALL_PROXY, 'socks5://127.0.0.1:7897');
    assert.equal(env.all_proxy, 'socks5://127.0.0.1:7897');
    assert.equal(env.NO_PROXY, 'localhost,127.0.0.1,::1');
    assert.equal(env.no_proxy, 'localhost,127.0.0.1,::1');
  });

  test('keeps loopback hosts in NO_PROXY when setting a proxy or custom NO_PROXY', () => {
    const withProxyOnly = resolveAgy.childEnv(agyPath, {
      env: { PATH: '/usr/bin' },
      platform: 'darwin',
      userEnv: { HTTPS_PROXY: 'http://127.0.0.1:7897' },
    });
    assert.equal(withProxyOnly.NO_PROXY, 'localhost,127.0.0.1,::1');
    assert.equal(withProxyOnly.no_proxy, 'localhost,127.0.0.1,::1');

    const withCustomNoProxy = resolveAgy.childEnv(agyPath, {
      env: { PATH: '/usr/bin', NO_PROXY: 'localhost,127.0.0.1,::1' },
      platform: 'darwin',
      userEnv: { HTTPS_PROXY: 'http://127.0.0.1:7897', NO_PROXY: 'corp.example.test' },
    });
    assert.equal(withCustomNoProxy.NO_PROXY, 'corp.example.test,localhost,127.0.0.1,::1');
    assert.equal(withCustomNoProxy.no_proxy, 'corp.example.test,localhost,127.0.0.1,::1');

    const withWildcard = resolveAgy.childEnv(agyPath, {
      env: { PATH: '/usr/bin' },
      platform: 'darwin',
      userEnv: { NO_PROXY: '*' },
    });
    assert.equal(withWildcard.NO_PROXY, '*');
    assert.equal(withWildcard.no_proxy, '*');
  });

  test('a non-proxy name replaces inherited variables that differ only in case', () => {
    const env = resolveAgy.childEnv(agyPath, { env: { PATH: '/usr/bin', Foo: 'old' }, platform: 'darwin', userEnv: { FOO: 'new' } });
    assert.deepEqual(Object.keys(env).filter((key) => key.toUpperCase() === 'FOO'), ['FOO']);
    assert.equal(env.FOO, 'new');
  });

  test('host model routing keeps its own key and base URL', () => {
    const env = resolveAgy.childEnv(agyPath, {
      env: { PATH: '/usr/bin', [HOST_PROXY_URL_ENV]: 'http://127.0.0.1:1' },
      platform: 'darwin',
      hostModelRoute: { proxyToken: 'route-token', proxyUrl: 'http://127.0.0.1:2' },
      userEnv: { GEMINI_API_KEY: 'user-key', GOOGLE_GEMINI_BASE_URL: 'http://user', HTTPS_PROXY: 'http://proxy:1' },
    });
    assert.equal(env.GEMINI_API_KEY, 'route-token');
    assert.equal(env.GOOGLE_GEMINI_BASE_URL, 'http://127.0.0.1:2');
    assert.equal(env.HTTPS_PROXY, 'http://proxy:1');
    assert.equal(env.NO_PROXY, 'localhost,127.0.0.1,::1');
    assert.equal(env[HOST_PROXY_URL_ENV], undefined);
  });

  test('isolated accounts keep their file token storage and home directory', () => {
    const env = resolveAgy.childEnv(agyPath, {
      env: { PATH: '/usr/bin', HOME: '/Users/me' },
      platform: 'darwin',
      accountDir: '/Users/me/acct',
      accountHome: true,
      userEnv: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '0', HOME: '/elsewhere', HTTP_PROXY: 'http://proxy:1' },
    });
    assert.equal(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, '1');
    assert.equal(env.HOME, '/Users/me/acct');
    assert.equal(env.HTTP_PROXY, 'http://proxy:1');
  });

  test('on Windows a name replaces inherited variables regardless of case', () => {
    const env = resolveAgy.childEnv('C:\\agy\\agy.exe', {
      env: { Path: 'C:\\Windows', Https_Proxy: 'http://old:1', USERPROFILE: 'C:\\Users\\me', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' },
      platform: 'win32',
      userEnv: { HTTPS_PROXY: 'http://new:2' },
    });
    const proxies = Object.keys(env).filter((key) => key.toUpperCase() === 'HTTPS_PROXY');
    assert.deepEqual(proxies, ['HTTPS_PROXY']);
    assert.equal(env.HTTPS_PROXY, 'http://new:2');
    assert.equal(env.NO_PROXY, 'localhost,127.0.0.1,::1');
  });

  test('reserved names smuggled into a userEnv object are ignored', () => {
    const env = resolveAgy.childEnv(agyPath, {
      env: { PATH: '/usr/bin' },
      platform: 'darwin',
      userEnv: { PATH: '/evil', CINDY_HOST_MODEL_PROXY_TOKEN: 'x', OK_NAME: 'y' },
    });
    assert.ok(!env.PATH.includes('/evil'));
    assert.equal(env.CINDY_HOST_MODEL_PROXY_TOKEN, undefined);
    assert.equal(env.OK_NAME, 'y');
  });
});

describe('end to end', { skip: process.platform === 'win32' && 'uses a POSIX shell script as a fake agy' }, () => {
  function fakeAgy(dir) {
    const file = path.join(dir, 'agy');
    fs.writeFileSync(file, '#!/bin/sh\nprintf "%s|%s|%s" "$HTTPS_PROXY" "$AGY_ENV_TEST" "$https_proxy"\n', { mode: 0o755 });
    return file;
  }

  function collect(child) {
    return new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.on('error', reject);
      child.on('close', () => resolve(out));
    });
  }

  test('a started agy process receives the saved variables', async (t) => {
    const home = tempConfigHome(t);
    envVars.writeEnvText(configFileIn(home), 'HTTPS_PROXY=http://127.0.0.1:7890\nAGY_ENV_TEST="hello world"');
    const agy = fakeAgy(home);
    const child = resolveAgy.spawnAgy(agy, ['--version'], { env: baseEnv(home, { https_proxy: 'http://127.0.0.1:50001' }), stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(await collect(child), 'http://127.0.0.1:7890|hello world|http://127.0.0.1:7890');
  });

  function startWorker(env) {
    const child = spawn(process.execPath, [path.join(root, 'worker.js')], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    const pending = new Map();
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const message = JSON.parse(line);
      if (message.id !== undefined && pending.has(message.id)) {
        pending.get(message.id)(message);
        pending.delete(message.id);
      }
    });
    let nextId = 1;
    return {
      request({ method, params }) {
        const id = nextId++;
        return new Promise((resolve) => {
          pending.set(id, resolve);
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        }).then((message) => (message.error ? { ok: false } : { ok: true, result: message.result }));
      },
      close() { child.stdin.end(); child.kill(); },
    };
  }

  test('the worker saves, reads back and rejects variables', async (t) => {
    const home = tempConfigHome(t);
    const worker = startWorker(baseEnv(home));
    t.after(() => worker.close());
    assert.deepEqual((await worker.request({ method: 'getEnv' })).result, { text: '' });
    assert.deepEqual((await worker.request({ method: 'setEnv', params: { text: 'export A=1\n# c\nB=2' } })).result, { ok: true, text: 'A=1\nB=2' });
    assert.deepEqual((await worker.request({ method: 'getEnv' })).result, { text: 'A=1\nB=2' });
    assert.deepEqual((await worker.request({ method: 'setEnv', params: { text: 'A=1\nPATH=x' } })).result, { ok: false, error: 'reserved-name', line: 2 });
    assert.deepEqual((await worker.request({ method: 'setEnv', params: {} })).result, { ok: false, error: 'invalid' });
    fs.writeFileSync(path.join(home, 'cindy-antigravity-acp', 'env.json'), '{broken');
    assert.deepEqual((await worker.request({ method: 'getEnv' })).result, { text: '', invalid: true });
  });

  class Channel {
    static all = [];
    constructor(name) { this.name = name; this.onmessage = null; this.listeners = []; Channel.all.push(this); }
    addEventListener(type, listener) { if (type === 'message') this.listeners.push(listener); }
    postMessage(data) {
      const copy = JSON.parse(JSON.stringify(data));
      for (const other of Channel.all) {
        if (other === this || other.name !== this.name) continue;
        setTimeout(() => {
          if (other.onmessage) other.onmessage({ data: copy });
          for (const listener of other.listeners) listener({ data: copy });
        }, 0);
      }
    }
  }

  function element() {
    return { textContent: '', value: '', placeholder: '', disabled: false, hidden: false, dataset: {}, listeners: {},
      addEventListener(type, fn) { this.listeners[type] = fn; } };
  }

  async function waitFor(check, label) {
    const end = Date.now() + 5_000;
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out waiting for ' + label);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  test('the settings page saves through main.js and the worker, and the next agy gets the variables', async (t) => {
    const home = tempConfigHome(t);
    const worker = startWorker(baseEnv(home));
    t.after(() => worker.close());
    Channel.all = [];
    const mainContext = vm.createContext({
      console, setTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Date, Math, Object,
      BroadcastChannel: Channel,
      cindy: {
        request: async () => ({ ok: true, context: { locale: 'zh-CN', uiLocale: 'zh-CN' } }),
        node: {
          request: (request) => (['getEnv', 'setEnv'].includes(request.method)
            ? worker.request(request)
            : Promise.resolve(request.method === 'detect' ? { ok: true, result: { available: false, reason: 'not-installed' } } : { ok: false })),
        },
        onHostMessage: () => () => {},
      },
      fetch: async (url, init) => (url === '/kv' && !init ? { ok: true, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({}) }),
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), mainContext, { filename: 'main.js' });

    const elements = {};
    for (const id of ['label-env', 'env-input', 'env-save', 'env-hint', 'env-note']) elements[id] = element();
    const pageContext = vm.createContext({
      setTimeout, clearTimeout, setInterval, clearInterval, Promise, JSON, Date, Math, Object,
      BroadcastChannel: Channel,
      document: { getElementById: (id) => elements[id], addEventListener() {}, visibilityState: 'visible' },
      fetch: async (url) => ({
        ok: true,
        json: async () => (url === '/app-context' ? { context: { uiLocale: 'zh-CN' } } : { state: 'running' }),
      }),
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'env-settings.js'), 'utf8'), pageContext, { filename: 'env-settings.js' });

    await waitFor(() => elements['label-env'].textContent === '环境变量', 'Chinese labels');
    assert.equal(elements['env-save'].disabled, true, 'nothing to save before editing');

    elements['env-input'].value = 'PATH=/x';
    elements['env-input'].listeners.input();
    elements['env-save'].listeners.click();
    await waitFor(() => !elements['env-note'].hidden, 'error note');
    assert.equal(elements['env-note'].dataset.tone, 'error');
    assert.match(elements['env-note'].textContent, /^第 1 行：PATH/);

    elements['env-input'].value = 'HTTPS_PROXY=http://127.0.0.1:7890\nAGY_ENV_TEST=via-settings';
    elements['env-input'].listeners.input();
    elements['env-save'].listeners.click();
    await waitFor(() => elements['env-note'].textContent.startsWith('已保存'), 'saved note');
    assert.equal(elements['env-save'].disabled, true);

    const child = resolveAgy.spawnAgy(fakeAgy(home), ['--version'], { env: baseEnv(home), stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(await collect(child), 'http://127.0.0.1:7890|via-settings|http://127.0.0.1:7890');
  });
});
