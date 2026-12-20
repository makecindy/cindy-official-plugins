import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const pluginRoot = path.join(repoRoot, 'cindy-opencode-acp');
const require = createRequire(import.meta.url);

const resolver = require(path.join(pluginRoot, 'node/resolve-opencode.cjs'));
const modelsMod = require(path.join(pluginRoot, 'node/opencode-models.cjs'));
const acpEntry = require(path.join(pluginRoot, 'node/opencode-acp-relay.cjs'));

const isWin = process.platform === 'win32';

const FAKE_OPENCODE_SOURCE = `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const version = process.env.FAKE_OC_VERSION || '2.4.5';

if (args.length === 1 && args[0] === '--version') {
  if (process.env.FAKE_OC_BROKEN === '1') {
    process.stderr.write('opencode crashed\\n');
    process.exit(1);
  }
  process.stdout.write('opencode v' + version + '\\n');
  process.exit(0);
}

if (args.length === 2 && args[0] === 'debug' && args[1] === 'config') {
  if (process.env.FAKE_OC_CONFIG_FAIL === '1') {
    process.exit(1);
  }
  process.stdout.write(process.env.FAKE_OC_DEBUG_CONFIG || JSON.stringify([{
    type: 'document',
    info: {
      providers: {
        'alpha': {
          name: 'Alpha Provider',
          models: {
            'fast-1': { capabilities: { reasoning: { effort: ['low', 'high', 'invalid_level'] } } },
            'smart-2': { capabilities: { reasoning: { effort: ['minimal', 'medium', 'max'], defaultEffort: 'medium' } } },
          },
        },
        'beta': {
          name: 'Beta Provider',
          models: {
            'thinker': { variants: { low: {}, high: {}, xhigh: {}, off: {} } },
          },
        },
      },
    },
  }]));
  process.exit(0);
}

if (args.length === 1 && args[0] === 'models') {
  if (process.env.FAKE_OC_MODELS_FAIL === '1') {
    process.exit(1);
  }
  process.stdout.write(process.env.FAKE_OC_CLI_MODELS || 'alpha/fast-1\\nalpha/smart-2\\nbeta/thinker\\ngamma/extra-1\\n');
  process.exit(0);
}

if (args.length === 1 && args[0] === 'acp') {
  const logFile = process.env.FAKE_OC_RPC_LOG;
  const log = (entry) => {
    if (logFile) fs.appendFileSync(logFile, JSON.stringify(entry) + '\\n');
  };
  let buf = '';
  process.stdin.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      log({ method: msg.method, params: msg.params });
      if (msg.method === 'initialize') {
        const res = JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: {
              loadSession: true,
              sessionCapabilities: { delete: {}, close: {}, resume: {} },
            },
            _meta: { steering: { supported: true } },
            agentInfo: { name: 'OpenCode', version },
          },
        }) + '\\n';
        // Split across multi-byte / chunk boundary to test line framing
        const half = Math.floor(res.length / 2);
        process.stdout.write(res.slice(0, half));
        setTimeout(() => process.stdout.write(res.slice(half)), 15);
      } else if (msg.method === 'session/new') {
        const modelOptions = process.env.FAKE_OC_ACP_MODELS
          ? JSON.parse(process.env.FAKE_OC_ACP_MODELS)
          : [
              { value: 'alpha/fast-1', name: 'Alpha Provider / Fast 1 ✓' },
              { value: 'alpha/smart-2', name: 'Alpha Provider / Smart 2' },
              { value: 'beta/thinker', name: 'Beta Provider / Thinker' },
            ];
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: 'ses_fake_1',
            configOptions: [
              { id: 'model', category: 'model', type: 'select', currentValue: modelOptions[0]?.value || '', options: modelOptions },
              { id: 'effort', category: 'thought_level', type: 'select', currentValue: 'default', options: [{ value: 'high', name: 'High' }, { value: 'default', name: 'Default' }] },
              { id: 'mode', category: 'mode', type: 'select', currentValue: 'build', options: [{ value: 'build', name: 'Build' }, { value: 'plan', name: 'Plan' }] },
            ],
          },
        }) + '\\n');
      } else if (msg.method === 'session/set_config_option') {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            echoConfigId: msg.params.configId,
            echoValue: msg.params.value,
            configOptions: [
              { id: 'mode', category: 'mode', type: 'select', currentValue: msg.params.value, options: [{ value: 'build', name: 'Build' }, { value: 'plan', name: 'Plan' }] },
            ],
          },
        }) + '\\n');
      } else if (msg.method === 'session/delete' || msg.method === 'session/close') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
      } else if (msg.id !== undefined) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\\n');
      }
    }
  });
  process.stdin.on('end', () => {
    if (process.env.FAKE_OC_IGNORE_EOF === '1') {
      setInterval(() => {}, 1000);
      return;
    }
    process.stdout.write('', () => process.exit(0));
  });
  return;
}

process.stderr.write('unexpected args: ' + JSON.stringify(args) + '\\n');
process.exit(2);
`;

function makeFixture(t, { withBin = true, inDotOpencode = false, extraEnv = {} } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-oc-test-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, 'home');
  const bin = inDotOpencode ? path.join(home, '.opencode', 'bin') : path.join(dir, 'bin');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  const script = path.join(dir, 'fake-opencode.js');
  fs.writeFileSync(script, FAKE_OPENCODE_SOURCE, 'utf8');

  let ocPath = null;
  if (withBin) {
    if (isWin) {
      ocPath = path.join(bin, 'opencode.cmd');
      fs.writeFileSync(ocPath, `@"${process.execPath}" "${script}" %*\r\n`);
    } else {
      ocPath = path.join(bin, 'opencode');
      fs.writeFileSync(ocPath, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
      fs.chmodSync(ocPath, 0o755);
    }
  }

  const env = isWin
    ? {
        SystemRoot: process.env.SystemRoot || 'C:\\Windows',
        PATH: [inDotOpencode ? path.join(dir, 'empty-path') : bin, path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')].join(';'),
        USERPROFILE: home,
        APPDATA: path.join(home, 'AppData', 'Roaming'),
        LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
        TEMP: os.tmpdir(),
        TMP: os.tmpdir(),
        ...extraEnv,
      }
    : {
        PATH: [inDotOpencode ? path.join(dir, 'empty-path') : bin, '/usr/bin', '/bin'].join(':'),
        HOME: home,
        TMPDIR: os.tmpdir(),
        ...extraEnv,
      };
  return { dir, home, bin, script, ocPath, env };
}

function reap(t, child) {
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  return child;
}

describe('resolve-opencode.cjs', () => {
  test('finds ~/.opencode/bin/opencode when not on PATH', async (t) => {
    const fx = makeFixture(t, { withBin: true, inDotOpencode: true });
    const choice = resolver.resolveOpencodeChoice({ env: fx.env });
    assert.equal(choice.path, fx.ocPath);
    assert.equal(choice.source, 'auto');
    const detected = await resolver.detectOpencode({ env: fx.env, locale: 'zh-CN' });
    assert.equal(detected.available, true);
    assert.equal(detected.version, '2.4.5');
    assert.equal(detected.path, fx.ocPath);
  });

  test('honors CINDY_OPENCODE_PATH and fails explicitly when invalid', async (t) => {
    const fx = makeFixture(t, { withBin: true });
    const customDir = path.join(fx.dir, 'custom');
    fs.mkdirSync(customDir);
    const customBin = path.join(customDir, isWin ? 'opencode.cmd' : 'opencode');
    if (isWin) {
      fs.writeFileSync(customBin, `@set "FAKE_OC_VERSION=9.9.9"\r\n@"${process.execPath}" "${fx.script}" %*\r\n`);
    } else {
      fs.writeFileSync(customBin, `#!/bin/sh\nFAKE_OC_VERSION=9.9.9 exec "${process.execPath}" "${fx.script}" "$@"\n`);
      fs.chmodSync(customBin, 0o755);
    }

    const ok = await resolver.detectOpencode({
      env: { ...fx.env, CINDY_OPENCODE_PATH: customBin },
    });
    assert.equal(ok.available, true);
    assert.equal(ok.source, 'env');
    assert.equal(ok.version, '9.9.9');

    const bad = await resolver.detectOpencode({
      env: { ...fx.env, CINDY_OPENCODE_PATH: path.join(fx.dir, 'does-not-exist') },
      locale: 'zh-CN',
    });
    assert.equal(bad.available, false);
    assert.equal(bad.reason, 'not-runnable');
    assert.equal(bad.source, 'env');
    assert.match(bad.message, /CINDY_OPENCODE_PATH/);
  });

  test('includes Windows APPDATA/npm and prioritizes .exe over .cmd', () => {
    const winEnv = {
      PATH: 'C:\\Windows\\System32',
      USERPROFILE: 'C:\\Users\\demo',
      APPDATA: 'C:\\Users\\demo\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
      PATHEXT: '.CMD;.EXE',
    };
    const dirs = resolver.candidateDirs({ env: winEnv, platform: 'win32' });
    assert.ok(dirs.includes('C:\\Users\\demo\\AppData\\Roaming\\npm'));
    assert.ok(dirs.includes('C:\\Users\\demo\\.opencode\\bin'));
    assert.deepEqual(
      resolver.opencodeNames({ env: winEnv, platform: 'win32' }),
      ['opencode.exe', 'opencode.cmd', 'opencode.bat'],
    );
  });

  test('resolves Windows npm .cmd shim target to local node.exe + js entry when present', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-oc-shim-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const npmDir = path.join(dir, 'npm');
    const targetScript = path.join(npmDir, 'node_modules', 'opencode-ai', 'bin', 'opencode.js');
    fs.mkdirSync(path.dirname(targetScript), { recursive: true });
    fs.writeFileSync(targetScript, '// js entry\n');
    fs.writeFileSync(path.join(npmDir, 'node.exe'), 'MZ');
    const cmdPath = path.join(npmDir, 'opencode.cmd');
    fs.writeFileSync(cmdPath, '@ECHO off\r\n"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.js" %*\r\n');
    const target = resolver.resolveWindowsNpmCmdTarget(cmdPath, { p: path.posix });
    assert.deepEqual(target, {
      node: path.join(npmDir, 'node.exe'),
      script: targetScript,
    });
  });

  test('reports not-installed with localized messages when missing', async (t) => {
    const fx = makeFixture(t, { withBin: false });
    // Filter out real system dirs only if host has no opencode in /usr/local/bin or /opt/homebrew/bin
    const hasGlobal = ['/usr/local/bin/opencode', '/opt/homebrew/bin/opencode'].some((p) => fs.existsSync(p));
    if (!hasGlobal) {
      const missing = await resolver.detectOpencode({ env: fx.env, locale: 'ja' });
      assert.equal(missing.available, false);
      assert.equal(missing.reason, 'not-installed');
      assert.ok(missing.messages['zh-CN'] && missing.messages.en && missing.messages.ja && missing.messages.ko);
    }
  });
});

describe('opencode-models.cjs', () => {
  test('extracts models, efforts, modes, and cleans up session without set_config_option loops', async (t) => {
    const rpcLog = path.join(os.tmpdir(), `cindy-oc-rpc-${Date.now()}-${Math.random().toString(16).slice(2)}.jsonl`);
    t.after(() => fs.rmSync(rpcLog, { force: true }));
    const fx = makeFixture(t, { withBin: true, extraEnv: { FAKE_OC_RPC_LOG: rpcLog } });

    const res = await modelsMod.listModels({ env: fx.env });
    assert.equal(res.supported, true);
    assert.equal(res.error, undefined);
    assert.equal(res.version, '2.4.5');
    assert.deepEqual(res.modes, ['default', 'plan']);
    assert.equal(res.defaultMode, 'default');

    // Verify no session/set_config_option or session/prompt calls were issued!
    const calls = fs.readFileSync(rpcLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l).method);
    assert.deepEqual(calls, ['initialize', 'session/new', 'session/delete']);
    assert.equal(calls.includes('session/set_config_option'), false);
    assert.equal(calls.includes('session/prompt'), false);

    // Check models & efforts merged from debug config + models CLI (prefixed & clustered)
    assert.equal(res.models.length, 4);
    const fast = res.models.find((m) => m.id === 'alpha/fast-1');
    assert.equal(fast.name, 'Alpha Provider / Fast 1 ✓');
    assert.equal(fast.group, 'Alpha Provider');
    assert.equal(fast.providerId, 'alpha');
    assert.deepEqual(fast.efforts, ['low', 'high']);

    const smart = res.models.find((m) => m.id === 'alpha/smart-2');
    assert.equal(smart.name, 'Alpha Provider / Smart 2');
    assert.deepEqual(smart.efforts, ['minimal', 'medium', 'max']);
    assert.equal(smart.defaultEffort, 'medium');

    const thinker = res.models.find((m) => m.id === 'beta/thinker');
    assert.equal(thinker.name, 'Beta Provider / Thinker');
    assert.deepEqual(thinker.efforts, ['low', 'high', 'xhigh']);

    const extra = res.models.find((m) => m.id === 'gamma/extra-1');
    assert.ok(extra);
    assert.equal(extra.providerId, 'gamma');
    assert.equal(extra.name, 'gamma / extra-1');

    assert.deepEqual(res.providers, [
      { id: 'alpha', name: 'Alpha Provider', modelCount: 2 },
      { id: 'beta', name: 'Beta Provider', modelCount: 1 },
      { id: 'gamma', name: 'gamma', modelCount: 1 },
    ]);
  });

  test('preserves provider prefix without duplication and clusters out-of-order CLI models by provider', () => {
    const combined = modelsMod.combineProbeResults({
      acpResult: {
        rawModels: [
          { id: 'github-copilot/claude-fable-5', rawName: 'GitHub Copilot / Claude Fable 5' },
          { id: 'github-copilot/gpt-5', rawName: 'GPT-5' },
          { id: 'opencode-go/qwen4-max', rawName: 'OpenCode Go / Qwen4 Max' },
        ],
        currentModelId: 'github-copilot/claude-fable-5',
        currentEfforts: {},
      },
      debugConfigResult: {
        providerNames: new Map([['opencode-go', 'OpenCode Go']]),
        modelMeta: new Map(),
      },
      cliModelsResult: [
        'github-copilot/auto',
        'opencode-go/deepseek-v4',
      ],
    });

    // All github-copilot models must be contiguous and sorted, followed by all opencode-go models
    assert.deepEqual(
      combined.models.map((m) => ({ id: m.id, name: m.name, group: m.group })),
      [
        { id: 'github-copilot/auto', name: 'GitHub Copilot / auto', group: 'GitHub Copilot' },
        { id: 'github-copilot/claude-fable-5', name: 'GitHub Copilot / Claude Fable 5', group: 'GitHub Copilot' },
        { id: 'github-copilot/gpt-5', name: 'GitHub Copilot / GPT-5', group: 'GitHub Copilot' },
        { id: 'opencode-go/deepseek-v4', name: 'OpenCode Go / deepseek-v4', group: 'OpenCode Go' },
        { id: 'opencode-go/qwen4-max', name: 'OpenCode Go / Qwen4 Max', group: 'OpenCode Go' },
      ],
    );
    assert.deepEqual(combined.providers, [
      { id: 'github-copilot', name: 'GitHub Copilot', modelCount: 3 },
      { id: 'opencode-go', name: 'OpenCode Go', modelCount: 2 },
    ]);
  });

  test('returns probe-failed when both ACP and models CLI fail', async (t) => {
    const fx = makeFixture(t, {
      withBin: true,
      extraEnv: { FAKE_OC_MODELS_FAIL: '1', FAKE_OC_CONFIG_FAIL: '1' },
    });
    // Replace script to fail acp as well
    fs.writeFileSync(fx.script, 'process.exit(1);\n');
    const res = await modelsMod.listModels({ env: fx.env });
    assert.equal(res.supported, true);
    assert.equal(res.error, 'probe-failed');
  });
});

describe('opencode-acp.cjs', () => {
  test('transformFromAgent & transformToAgent map build <-> default only in mode options', () => {
    const state = acpEntry.createRelayState();

    // initialize _meta.steering is preserved
    const init = acpEntry.transformFromAgent({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: 1,
        _meta: { steering: { supported: true } },
      },
    }, state);
    assert.deepEqual(init.result._meta, { steering: { supported: true } });

    // session/new maps mode build -> default, keeps thought_level "default" intact
    const sess = acpEntry.transformFromAgent({
      jsonrpc: '2.0',
      id: 2,
      result: {
        sessionId: 's1',
        configOptions: [
          { id: 'effort', category: 'thought_level', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }] },
          { id: 'mode', category: 'mode', type: 'select', currentValue: 'build', options: [{ value: 'build', name: 'Build' }, { value: 'plan', name: 'Plan' }] },
        ],
      },
    }, state);
    assert.equal(sess.result.configOptions[0].currentValue, 'default');
    assert.equal(sess.result.configOptions[0].options[0].value, 'default');
    assert.equal(sess.result.configOptions[1].currentValue, 'default');
    assert.equal(sess.result.configOptions[1].options[0].value, 'default');
    assert.equal(sess.result.configOptions[1].options[1].value, 'plan');

    // Outgoing session/set_config_option maps mode default -> build, but NOT effort default!
    const outMode = acpEntry.transformToAgent({
      jsonrpc: '2.0',
      id: 3,
      method: 'session/set_config_option',
      params: { sessionId: 's1', configId: 'mode', value: 'default' },
    }, state);
    assert.equal(outMode.params.value, 'build');

    const outEffort = acpEntry.transformToAgent({
      jsonrpc: '2.0',
      id: 4,
      method: 'session/set_config_option',
      params: { sessionId: 's1', configId: 'effort', value: 'default' },
    }, state);
    assert.equal(outEffort.params.value, 'default');

    // Incoming config_option_update & current_mode_update map build -> default
    const upd1 = acpEntry.transformFromAgent({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: {
          sessionUpdate: 'config_option_update',
          configOptions: [
            { id: 'mode', category: 'mode', type: 'select', currentValue: 'build', options: [{ value: 'build', name: 'Build' }] },
          ],
        },
      },
    }, state);
    assert.equal(upd1.params.update.configOptions[0].currentValue, 'default');

    const upd2 = acpEntry.transformFromAgent({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: { sessionUpdate: 'current_mode_update', currentModeId: 'build' },
      },
    }, state);
    assert.equal(upd2.params.update.currentModeId, 'default');
  });

  test('relays stdio frames with split chunks and bidirectional mode mapping', async (t) => {
    const fx = makeFixture(t, { withBin: true });
    const child = reap(t, spawn(process.execPath, [path.join(pluginRoot, 'node/opencode-acp.cjs')], {
      env: fx.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    }));
    const waiting = new Map();
    const closed = new Promise((resolve) => child.on('close', (code) => resolve(code)));
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiting.has(msg.id)) {
        waiting.get(msg.id)(msg);
        waiting.delete(msg.id);
      }
    });
    const call = (id, method, params) => new Promise((resolve) => {
      waiting.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

    const init = await call(1, 'initialize', { protocolVersion: 1 });
    assert.deepEqual(init.result._meta, { steering: { supported: true } });

    const sess = await call(2, 'session/new', { cwd: fx.dir, mcpServers: [] });
    const modeOpt = sess.result.configOptions.find((o) => o.id === 'mode');
    assert.equal(modeOpt.currentValue, 'default');
    assert.equal(modeOpt.options[0].value, 'default');
    assert.equal(sess.result.configOptions.find((o) => o.id === 'effort').currentValue, 'default');

    const switched = await call(3, 'session/set_config_option', { sessionId: 'ses_fake_1', configId: 'mode', value: 'default' });
    assert.equal(switched.result.echoValue, 'build');
    assert.equal(switched.result.configOptions[0].currentValue, 'default');

    child.stdin.end();
    const code = await closed;
    assert.equal(code, 0);
  });

  test('exits 127 with clear stderr message when opencode is missing', async (t) => {
    const fx = makeFixture(t, { withBin: false });
    const hasGlobal = ['/usr/local/bin/opencode', '/opt/homebrew/bin/opencode'].some((p) => fs.existsSync(p));
    if (hasGlobal) return;
    const child = reap(t, spawn(process.execPath, [path.join(pluginRoot, 'node/opencode-acp.cjs')], {
      env: fx.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    }));
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    const code = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(code, 127);
    assert.match(stderr, /OpenCode CLI/);
  });

  test('starts and relays when loaded via Cindy childMode createRequire(entry)(entry) with PassThrough stdin', async (t) => {
    const fx = makeFixture(t, { withBin: true });
    const entryPath = path.join(pluginRoot, 'node/opencode-acp.cjs');
    const hostLoader = path.join(fx.dir, 'mock-cindy-worker.cjs');
    fs.writeFileSync(hostLoader, `'use strict';
const os = require('node:os');
const { PassThrough } = require('node:stream');
const { createRequire } = require('node:module');
const entryPath = process.env.TEST_ENTRY_PATH;
const origStdin = process.stdin;
const virtualStdin = new PassThrough();
Object.defineProperty(process, 'stdin', { value: virtualStdin, configurable: true });
process.chdir(os.tmpdir());
process.argv = [process.execPath, entryPath];
// require.main is mock-cindy-worker.cjs (NOT opencode-acp.cjs), matching Cindy childMode
if (require.main && require.main.filename === entryPath) {
  throw new Error('require.main must not equal entryPath in childMode test');
}
createRequire(__filename)(entryPath);
origStdin.pipe(virtualStdin);
`);
    const child = reap(t, spawn(process.execPath, [hostLoader], {
      env: { ...fx.env, TEST_ENTRY_PATH: entryPath },
      stdio: ['pipe', 'pipe', 'pipe'],
    }));
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    const waiting = new Map();
    const closed = new Promise((resolve) => child.on('close', (code) => {
      for (const { reject } of waiting.values()) {
        reject(new Error(`child closed early (code=${code}, stderr=${stderr})`));
      }
      waiting.clear();
      resolve(code);
    }));
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiting.has(msg.id)) {
        waiting.get(msg.id).resolve(msg);
        waiting.delete(msg.id);
      }
    });
    const call = (id, method, params) => new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

    const init = await call(1, 'initialize', { protocolVersion: 1 });
    assert.deepEqual(init.result._meta, { steering: { supported: true } });

    const sess = await call(2, 'session/new', { cwd: fx.dir, mcpServers: [] });
    assert.equal(sess.result.configOptions.find((o) => o.id === 'mode').currentValue, 'default');

    child.stdin.end();
    const code = await closed;
    assert.equal(code, 0);
  });
});

describe('main.js & settings.js provider filtering and 200-model limit', () => {
  function runMainVm(t, { detectResult, listModelsResult, initialKv = {} }) {
    let kvStore = { ...initialKv };
    const published = [];
    let hostMessageHandler = null;
    const posted = [];

    class FakeBroadcastChannel {
      constructor(name) { this.name = name; }
      postMessage(msg) { posted.push(msg); }
    }

    const sandbox = {
      console,
      Date,
      Math,
      JSON,
      Promise,
      Set,
      Map,
      Array,
      Object,
      Number,
      String,
      Boolean,
      setTimeout,
      clearTimeout,
      BroadcastChannel: FakeBroadcastChannel,
      fetch: async (url, init) => {
        if (url === '/kv' && (!init || init.method !== 'PUT')) {
          return { ok: true, status: 200, json: async () => kvStore };
        }
        if (url === '/kv' && init && init.method === 'PUT') {
          kvStore = JSON.parse(init.body);
          return { ok: true, status: 204 };
        }
        if (url === '/harnesses' && init && init.method === 'PUT') {
          published.push(JSON.parse(init.body));
          return { ok: true, status: 204 };
        }
        return { ok: false, status: 404 };
      },
      cindy: {
        request: async (req) => {
          if (req.kind === 'app-context') return { ok: true, context: { uiLocale: 'zh-CN' } };
          return { ok: false };
        },
        node: {
          request: async (req) => {
            if (req.method === 'detect') return { ok: true, result: detectResult };
            if (req.method === 'listModels') return { ok: true, result: await listModelsResult() };
            return { ok: false, message: 'unknown' };
          },
        },
        onHostMessage: (fn) => { hostMessageHandler = fn; },
      },
    };

    const code = fs.readFileSync(path.join(pluginRoot, 'main.js'), 'utf8');
    vm.runInNewContext(code, sandbox);
    return {
      getKv: () => kvStore,
      published,
      posted,
      emitChannel: (data) => {
        const ch = sandbox.BroadcastChannel;
        // find instance via channel.onmessage if exposed? Wait: sandbox creates a new instance inside closure.
        // We can capture instances via FakeBroadcastChannel!
        return ch;
      },
      hostMessage: (msg) => hostMessageHandler && hostMessageHandler(msg),
    };
  }

  function makeManyModels(counts) {
    const models = [];
    const providers = [];
    for (const [pid, name, count] of counts) {
      providers.push({ id: pid, name, modelCount: count });
      for (let i = 0; i < count; i++) {
        const padded = String(i).padStart(3, '0');
        models.push({ id: `${pid}/model-${padded}`, name: `${name} / Model ${padded}`, group: name, providerId: pid });
      }
    }
    return { models, providers };
  }

  test('defaults to first 5 models per provider within 200 cap, supports model-level selection, and preserves cache on probe failure', async () => {
    const { models, providers } = makeManyModels([
      ['p1', 'Provider 1', 80],
      ['p2', 'Provider 2', 90],
      ['p3', 'Provider 3', 50],
      ['p4', 'Provider 4', 3],
    ]); // auto takes min(count, 5) per provider -> 5 + 5 + 5 + 3 = 18!
    let probeShouldFail = false;

    const channels = [];
    let kvStore = {};
    const published = [];
    let hostHandler = null;

    class CapturingChannel {
      constructor(name) { this.name = name; this.onmessage = null; channels.push(this); }
      postMessage(msg) { this.lastPosted = msg; this.posted = this.posted || []; this.posted.push(msg); }
    }

    const sandbox = {
      console, Date, Math, JSON, Promise, Set, Map, Array, Object, Number, String, Boolean, setTimeout, clearTimeout,
      BroadcastChannel: CapturingChannel,
      fetch: async (url, init) => {
        if (url === '/kv' && (!init || init.method !== 'PUT')) return { ok: true, status: 200, json: async () => kvStore };
        if (url === '/kv' && init?.method === 'PUT') { kvStore = JSON.parse(init.body); return { ok: true, status: 204 }; }
        if (url === '/harnesses' && init?.method === 'PUT') { published.push(JSON.parse(init.body)); return { ok: true, status: 204 }; }
        return { ok: false, status: 404 };
      },
      cindy: {
        request: async () => ({ ok: true, context: { uiLocale: 'zh-CN' } }),
        node: {
          request: async (req) => {
            if (req.method === 'detect') return { ok: true, result: { available: true, path: '/bin/opencode', version: '2.4.5', source: 'auto' } };
            if (req.method === 'listModels') {
              if (probeShouldFail) return { ok: true, result: { supported: true, error: 'probe-failed', detail: 'boom' } };
              return { ok: true, result: { supported: true, version: '2.4.5', modes: ['default', 'plan'], defaultMode: 'default', models, providers } };
            }
            return { ok: false };
          },
        },
        onHostMessage: (fn) => { hostHandler = fn; },
      },
    };

    vm.runInNewContext(fs.readFileSync(path.join(pluginRoot, 'main.js'), 'utf8'), sandbox);
    await new Promise((r) => setTimeout(r, 50));

    // Default auto-selection keeps 5 per provider (5 + 5 + 5 + 3 = 18), representing ALL 4 providers
    const lastPub = published.at(-1).harnesses[0];
    assert.equal(lastPub.available, true);
    assert.deepEqual(lastPub.modes, ['default', 'plan']);
    assert.equal(lastPub.defaultMode, 'default');
    assert.equal(lastPub.models.length, 18);
    assert.equal(Object.hasOwn(lastPub.models[0], 'providerId'), false);
    assert.equal(lastPub.models.filter((m) => m.id.startsWith('p1/')).length, 5);
    assert.equal(lastPub.models.filter((m) => m.id.startsWith('p2/')).length, 5);
    assert.equal(lastPub.models.filter((m) => m.id.startsWith('p3/')).length, 5);
    assert.equal(lastPub.models.filter((m) => m.id.startsWith('p4/')).length, 3);

    // Reject manual selection > 200
    const ch = channels[0];
    const over200Ids = models.slice(0, 210).map((m) => m.id);
    ch.onmessage({ data: { type: 'save-providers-request', reqId: 's1', selectionMode: 'manual', selectedModelIds: over200Ids } });
    await new Promise((r) => setTimeout(r, 30));
    const saveErr = ch.posted.find((m) => m.type === 'save-providers-result' && m.reqId === 's1');
    assert.equal(saveErr.result.ok, false);
    assert.equal(saveErr.result.error, 'over-limit');
    assert.equal(saveErr.result.count, 210);

    // Accept model-level manual selection <= 200 with perProviderLimit preset (e.g. 2 specific models + preset 3)
    const pickedIds = ['p1/model-007', 'p3/model-012', 'p4/model-001'];
    ch.onmessage({ data: { type: 'save-providers-request', reqId: 's2', selectionMode: 'manual', perProviderLimit: null, selectedModelIds: pickedIds } });
    await new Promise((r) => setTimeout(r, 30));
    const saveOk = ch.posted.find((m) => m.type === 'save-providers-result' && m.reqId === 's2');
    assert.equal(saveOk.result.ok, true);
    assert.deepEqual(published.at(-1).harnesses[0].models.map((m) => m.id), pickedIds);
    assert.deepEqual(kvStore.selectedModelIds, pickedIds);
    assert.deepEqual(kvStore.selectedProviders, ['p1', 'p3', 'p4']);

    // Probe failure via refresh-request must NOT overwrite published models with []
    probeShouldFail = true;
    const pubCountBefore = published.length;
    ch.onmessage({ data: { type: 'refresh-request', reqId: 'r1' } });
    await new Promise((r) => setTimeout(r, 30));
    const refRes = ch.posted.find((m) => m.type === 'refresh-result' && m.reqId === 'r1');
    assert.equal(refRes.snapshot.probeError, 'boom');
    assert.equal(refRes.snapshot.selectedModelCount, 3);
    assert.equal(published.at(-1).harnesses[0].models.length, 3);
    assert.ok(published.length >= pubCountBefore);

    // Host harnesses-refresh-requested triggers refresh cleanly
    assert.equal(typeof hostHandler, 'function');
    hostHandler({ type: 'harnesses-refresh-requested' });
    await new Promise((r) => setTimeout(r, 20));
  });

  test('caps auto 5-per-provider total at 200 even when >40 providers exist', async () => {
    const counts = Array.from({ length: 45 }, (_, idx) => [`prov-${String(idx).padStart(2, '0')}`, `Prov ${idx}`, 10]);
    const { models, providers } = makeManyModels(counts); // 45 * 5 = 225 -> capped at 200
    const published = [];
    class FakeChannel { constructor() { this.onmessage = null; } postMessage() {} }
    const sandbox = {
      console, Date, Math, JSON, Promise, Set, Map, Array, Object, Number, String, Boolean, setTimeout, clearTimeout,
      BroadcastChannel: FakeChannel,
      fetch: async (url, init) => {
        if (url === '/kv' && (!init || init.method !== 'PUT')) return { ok: true, status: 200, json: async () => ({}) };
        if (url === '/kv') return { ok: true, status: 204 };
        if (url === '/harnesses' && init?.method === 'PUT') { published.push(JSON.parse(init.body)); return { ok: true, status: 204 }; }
        return { ok: false, status: 404 };
      },
      cindy: {
        request: async () => ({ ok: true, context: { uiLocale: 'en' } }),
        node: {
          request: async (req) => req.method === 'detect'
            ? { ok: true, result: { available: true, path: '/bin/opencode', version: '2.4.5', source: 'auto' } }
            : { ok: true, result: { supported: true, version: '2.4.5', models, providers } },
        },
        onHostMessage: () => {},
      },
    };
    vm.runInNewContext(fs.readFileSync(path.join(pluginRoot, 'main.js'), 'utf8'), sandbox);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(published.at(-1).harnesses[0].models.length, 200);
  });

  test('upgrades legacy 0.1.2 /kv cache (auto mode -> top 5 per provider; manual mode -> preserves legacy providers)', async () => {
    const { models, providers } = makeManyModels([
      ['github-copilot', 'GitHub Copilot', 8],
      ['opencode-go', 'OpenCode Go', 7],
    ]);

    // Case 1: 0.1.2 auto mode -> forces fresh probe, upgrades cacheVersion to 3, publishes top 5 per provider (5+5=10)
    let kvAuto = {
      cacheVersion: 2,
      selectionMode: 'auto',
      selectedProviders: [],
      modelsListedAt: Date.now(),
      cachedProviders: providers,
      cachedModels: models,
    };
    const publishedAuto = [];
    let listCallsAuto = 0;
    class FakeChannel { constructor() { this.onmessage = null; } postMessage() {} }
    vm.runInNewContext(fs.readFileSync(path.join(pluginRoot, 'main.js'), 'utf8'), {
      console, Date, Math, JSON, Promise, Set, Map, Array, Object, Number, String, Boolean, setTimeout, clearTimeout,
      BroadcastChannel: FakeChannel,
      fetch: async (url, init) => {
        if (url === '/kv' && (!init || init.method !== 'PUT')) return { ok: true, status: 200, json: async () => kvAuto };
        if (url === '/kv' && init?.method === 'PUT') { kvAuto = JSON.parse(init.body); return { ok: true, status: 204 }; }
        if (url === '/harnesses' && init?.method === 'PUT') { publishedAuto.push(JSON.parse(init.body)); return { ok: true, status: 204 }; }
        return { ok: false, status: 404 };
      },
      cindy: {
        request: async () => ({ ok: true, context: { uiLocale: 'zh-CN' } }),
        node: {
          request: async (req) => {
            if (req.method === 'detect') return { ok: true, result: { available: true, path: '/bin/opencode', version: '2.4.5', source: 'auto' } };
            if (req.method === 'listModels') {
              listCallsAuto += 1;
              return { ok: true, result: { supported: true, version: '2.4.5', modes: ['default', 'plan'], defaultMode: 'default', providers, models } };
            }
            return { ok: false };
          },
        },
        onHostMessage: () => {},
      },
    });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(listCallsAuto, 1);
    assert.equal(kvAuto.cacheVersion, 3);
    assert.equal(publishedAuto.at(-1).harnesses[0].models.length, 10);
    assert.equal(publishedAuto.at(-1).harnesses[0].models.filter((m) => m.id.startsWith('opencode-go/')).length, 5);

    // Case 2: 0.1.2 manual mode (selectedProviders: ['opencode-go']) -> preserves manual selection (all 7 opencode-go models)
    let kvManual = {
      cacheVersion: 2,
      selectionMode: 'manual',
      selectedProviders: ['opencode-go'],
      modelsListedAt: Date.now(),
      cachedProviders: providers,
      cachedModels: models,
    };
    const publishedManual = [];
    vm.runInNewContext(fs.readFileSync(path.join(pluginRoot, 'main.js'), 'utf8'), {
      console, Date, Math, JSON, Promise, Set, Map, Array, Object, Number, String, Boolean, setTimeout, clearTimeout,
      BroadcastChannel: FakeChannel,
      fetch: async (url, init) => {
        if (url === '/kv' && (!init || init.method !== 'PUT')) return { ok: true, status: 200, json: async () => kvManual };
        if (url === '/kv' && init?.method === 'PUT') { kvManual = JSON.parse(init.body); return { ok: true, status: 204 }; }
        if (url === '/harnesses' && init?.method === 'PUT') { publishedManual.push(JSON.parse(init.body)); return { ok: true, status: 204 }; }
        return { ok: false, status: 404 };
      },
      cindy: {
        request: async () => ({ ok: true, context: { uiLocale: 'zh-CN' } }),
        node: {
          request: async (req) => req.method === 'detect'
            ? { ok: true, result: { available: true, path: '/bin/opencode', version: '2.4.5', source: 'auto' } }
            : { ok: true, result: { supported: true, version: '2.4.5', providers, models } },
        },
        onHostMessage: () => {},
      },
    });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(kvManual.cacheVersion, 3);
    assert.equal(kvManual.selectionMode, 'manual');
    assert.equal(kvManual.selectedModelIds.length, 7);
    assert.equal(publishedManual.at(-1).harnesses[0].models.length, 7);
    assert.ok(publishedManual.at(-1).harnesses[0].models.every((m) => m.id.startsWith('opencode-go/')));
  });

  test('main.js persists and restores UI expand/collapse state and searchQuery across /kv reloads', async () => {
    const { models, providers } = makeManyModels([['p1', 'Provider One', 6], ['p2', 'Provider Two', 4]]);
    let kvStore = null;

    function bootMain() {
      const channels = [];
      class FakeChannel {
        constructor() { this.onmessage = null; this.posted = []; channels.push(this); }
        postMessage(msg) { this.posted.push(msg); }
      }
      vm.runInNewContext(fs.readFileSync(path.join(pluginRoot, 'main.js'), 'utf8'), {
        console, Date, Math, JSON, Promise, Set, Map, Array, Object, Number, String, Boolean, setTimeout, clearTimeout,
        BroadcastChannel: FakeChannel,
        fetch: async (url, init) => {
          if (url === '/kv' && (!init || init.method !== 'PUT')) {
            return kvStore ? { ok: true, status: 200, json: async () => kvStore } : { ok: false, status: 404 };
          }
          if (url === '/kv' && init?.method === 'PUT') {
            kvStore = JSON.parse(init.body);
            return { ok: true, status: 204 };
          }
          if (url === '/harnesses' && init?.method === 'PUT') {
            return { ok: true, status: 204 };
          }
          return { ok: false, status: 404 };
        },
        cindy: {
          request: async () => ({ ok: true, context: { uiLocale: 'zh-CN' } }),
          node: {
            request: async (req) => req.method === 'detect'
              ? { ok: true, result: { available: true, path: '/bin/opencode', version: '2.4.5', source: 'auto' } }
              : { ok: true, result: { supported: true, version: '2.4.5', providers, models } },
          },
          onHostMessage: () => {},
        },
      });
      return channels[0];
    }

    const ch1 = bootMain();
    await new Promise((r) => setTimeout(r, 40));

    ch1.onmessage({
      data: {
        type: 'ui-state-update',
        reqId: 'u-1',
        uiState: {
          expandedProviders: { p1: true, ignoredFalse: false },
          searchCollapsedProviders: { p2: true },
          searchQuery: '  copilot   claude ',
        },
      },
    });
    await new Promise((r) => setTimeout(r, 30));

    assert.ok(ch1.posted.some((m) => m.type === 'ui-state-ack' && m.reqId === 'u-1'));
    assert.deepEqual(JSON.parse(JSON.stringify(kvStore.uiState)), {
      expandedProviders: { p1: true },
      searchCollapsedProviders: { p2: true },
      searchQuery: '  copilot   claude ',
    });

    // Restart main.js with persisted kvStore and request snapshot
    const ch2 = bootMain();
    await new Promise((r) => setTimeout(r, 40));
    ch2.onmessage({ data: { type: 'detect-request', reqId: 'd-restore' } });
    await new Promise((r) => setTimeout(r, 30));

    const resMsg = ch2.posted.find((m) => m.type === 'detect-result' && m.reqId === 'd-restore');
    assert.ok(resMsg);
    assert.deepEqual(JSON.parse(JSON.stringify(resMsg.snapshot.uiState)), {
      expandedProviders: { p1: true },
      searchCollapsedProviders: { p2: true },
      searchQuery: '  copilot   claude ',
    });
  });

  test('settings.js renders collapsed provider groups with clickable toggle headers, multi-term search filtering & batch actions, presets, and 4 locales', async () => {
    const ids = [
      'title', 'subtitle', 'badge', 'label-version', 'version', 'refresh-btn',
      'label-path', 'path-wrap', 'path', 'source-tag', 'detail', 'note',
      'providers-section', 'providers-title', 'model-counter', 'providers-banner',
      'preset-label', 'preset-3', 'preset-5', 'preset-10', 'preset-all', 'toggle-all-btn', 'search-input',
      'search-actions', 'search-summary', 'select-matches-btn', 'only-matches-btn', 'deselect-matches-btn', 'clear-search-btn',
      'provider-list', 'save-btn', 'auto-btn', 'probe-btn', 'save-note', 'foot',
    ];
    function makeEl(tag) {
      return {
        tagName: tag.toUpperCase(),
        hidden: false,
        disabled: false,
        checked: false,
        indeterminate: false,
        type: '',
        value: '',
        placeholder: '',
        className: '',
        _text: '',
        get textContent() { return this._text; },
        set textContent(v) { this._text = String(v); if (this._text === '') this.children = []; },
        attrs: {},
        children: [],
        listeners: {},
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k]; },
        appendChild(c) { this.children.push(c); },
        addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
        dispatch(ev, payload = {}) {
          for (const fn of this.listeners[ev] || []) fn(payload);
        },
      };
    }
    const elements = new Map(ids.map((id) => [id, makeEl('div')]));
    const doc = {
      documentElement: { lang: 'en' },
      getElementById: (id) => elements.get(id) || null,
      createElement: (tag) => makeEl(tag),
    };
    const channels = [];
    class FakeChannel {
      constructor() { this.onmessage = null; this.posted = []; channels.push(this); }
      postMessage(msg) { this.posted.push(msg); }
    }
    let currentLocale = 'zh-CN';
    const sandbox = {
      console, Date, Math, JSON, Promise, Set, Map, Array, Object, Number, String, Boolean,
      crypto: globalThis.crypto,
      setTimeout, clearTimeout, setInterval, clearInterval,
      document: doc,
      BroadcastChannel: FakeChannel,
      fetch: async (url) => {
        if (url === '/app-context') return { ok: true, json: async () => ({ context: { uiLocale: currentLocale } }) };
        if (url === '/wake') return { ok: true, json: async () => ({ state: 'running' }) };
        return { ok: false, status: 404 };
      },
    };
    vm.runInNewContext(fs.readFileSync(path.join(pluginRoot, 'settings.js'), 'utf8'), sandbox);
    await new Promise((r) => setTimeout(r, 30));

    const { models: mockModels, providers: mockProviders } = makeManyModels([
      ['p1', 'Provider One', 8],
      ['p2', 'Provider Two', 4],
    ]);
    const ch = channels[0];
    const req = ch.posted.find((m) => m.type === 'detect-request');
    assert.ok(req);
    ch.onmessage({ data: { type: 'detect-ack', reqId: req.reqId } });
    ch.onmessage({
      data: {
        type: 'detect-result',
        reqId: req.reqId,
        snapshot: {
          ok: true,
          result: { available: true, version: '2.4.5', path: '/home/u/.opencode/bin/opencode', source: 'auto' },
          publish: { status: 'published' },
          selectionMode: 'auto',
          perProviderLimit: 5,
          defaultPerProviderLimit: 5,
          selectedProviders: ['p1', 'p2'],
          selectedModelIds: [
            ...mockModels.slice(0, 5).map((m) => m.id),
            ...mockModels.slice(8, 12).map((m) => m.id),
          ],
          providers: mockProviders,
          models: mockModels,
          selectedModelCount: 9,
          totalModelCount: 12,
          limit: 200,
          autoTruncated: true,
        },
      },
    });

    assert.equal(elements.get('badge').textContent, '可以使用');
    assert.equal(elements.get('title').textContent, 'OpenCode (自研)');
    assert.match(elements.get('model-counter').textContent, /9 \/ 200/);

    // Groups are collapsed by default: sublists hidden and search-actions hidden
    let groups = elements.get('provider-list').children;
    assert.equal(groups.length, 2);
    assert.equal(groups[0].children[1].hidden, true);
    assert.equal(groups[1].children[1].hidden, true);
    assert.equal(elements.get('search-actions').hidden, true);
    assert.equal(elements.get('save-btn').disabled, true);

    // Click clickable group toggle header on first provider group -> expands to 8 models
    let expandBtn = groups[0].children[0].children[1];
    assert.equal(expandBtn.tagName, 'BUTTON');
    assert.equal(expandBtn.getAttribute('aria-expanded'), 'false');
    expandBtn.dispatch('click');
    groups = elements.get('provider-list').children;
    assert.equal(groups[0].children[1].hidden, false);
    assert.equal(groups[0].children[1].children.length, 8);
    assert.equal(groups[0].children[0].children[1].getAttribute('aria-expanded'), 'true');
    assert.equal(groups[1].children[1].hidden, true);

    // Clicking header again collapses that group cleanly
    groups[0].children[0].children[1].dispatch('click');
    groups = elements.get('provider-list').children;
    assert.equal(groups[0].children[1].hidden, true);

    // Re-expand and toggle 6th model inside Provider One -> draft becomes dirty, count becomes 10
    groups[0].children[0].children[1].dispatch('click');
    groups = elements.get('provider-list').children;
    const sixthCheckbox = groups[0].children[1].children[5].children[0].children[0];
    sixthCheckbox.checked = true;
    sixthCheckbox.dispatch('change');
    assert.match(elements.get('model-counter').textContent, /10 \/ 200/);
    assert.equal(elements.get('save-btn').disabled, false);

    // Apply preset "top 3 per group" -> 3 + 3 = 6 models
    elements.get('preset-3').dispatch('click');
    assert.match(elements.get('model-counter').textContent, /6 \/ 200/);
    assert.equal(elements.get('preset-3').getAttribute('data-active'), 'true');

    // Multi-term search filter narrows models across providers & opens search-actions bar
    elements.get('search-input').dispatch('input', { target: { value: 'Provider Two 001' } });
    groups = elements.get('provider-list').children;
    assert.equal(groups.length, 1);
    assert.equal(groups[0].getAttribute('data-provider-id'), 'p2');
    assert.equal(groups[0].children[1].hidden, false);
    assert.equal(groups[0].children[1].children.length, 1);
    assert.equal(elements.get('search-actions').hidden, false);
    assert.match(elements.get('search-summary').textContent, /1/);

    // Mid-search group header click collapses matching group
    groups[0].children[0].children[1].dispatch('click');
    groups = elements.get('provider-list').children;
    assert.equal(groups[0].children[1].hidden, true);

    // Search unselected models in p1 and test "select matches", "deselect matches", "only matches", "clear"
    elements.get('search-input').dispatch('input', { target: { value: 'p1 model-006' } });
    assert.equal(elements.get('select-matches-btn').disabled, false);
    elements.get('select-matches-btn').dispatch('click');
    assert.match(elements.get('model-counter').textContent, /7 \/ 200/);
    assert.equal(elements.get('select-matches-btn').disabled, true);
    assert.equal(elements.get('deselect-matches-btn').disabled, false);
    elements.get('only-matches-btn').dispatch('click');
    assert.match(elements.get('model-counter').textContent, /1 \/ 200/);
    elements.get('deselect-matches-btn').dispatch('click');
    assert.match(elements.get('model-counter').textContent, /0 \/ 200/);
    elements.get('clear-search-btn').dispatch('click');
    assert.equal(elements.get('search-actions').hidden, true);
    assert.equal(elements.get('provider-list').children.length, 2);

    // Reset preset-5 and verify 200-cap disables select-matches when adding matches would exceed limit
    elements.get('preset-5').dispatch('click');
    assert.match(elements.get('model-counter').textContent, /9 \/ 200/);
    const { models: hugeModels, providers: hugeProviders } = makeManyModels([['huge', 'Huge Provider', 205]]);
    ch.onmessage({
      data: {
        type: 'models-updated',
        snapshot: {
          ok: true,
          result: { available: true, version: '2.4.5', path: '/home/u/.opencode/bin/opencode', source: 'auto' },
          publish: { status: 'published' },
          selectionMode: 'auto',
          perProviderLimit: 5,
          defaultPerProviderLimit: 5,
          selectedProviders: ['huge'],
          selectedModelIds: hugeModels.slice(0, 5).map((m) => m.id),
          providers: hugeProviders,
          models: hugeModels,
          selectedModelCount: 5,
          totalModelCount: 205,
          limit: 200,
          autoTruncated: true,
        },
      },
    });
    elements.get('search-input').dispatch('input', { target: { value: 'huge' } });
    assert.equal(elements.get('select-matches-btn').disabled, true);
    assert.equal(elements.get('only-matches-btn').disabled, true);
    assert.equal(elements.get('search-summary').getAttribute('data-tone'), 'warning');
    elements.get('clear-search-btn').dispatch('click');

    // Switch locale to ja, ko, en
    for (const [loc, expectedBadge] of [['ja', '利用可能'], ['ko', '사용 가능'], ['en', 'Ready']]) {
      currentLocale = loc;
      ch.onmessage({ data: { type: 'locale-changed' } });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(doc.documentElement.lang, loc);
      assert.equal(elements.get('badge').textContent, expectedBadge);
    }
  });

  test('settings.js restores persisted uiState from snapshot, persists toggles/search updates, and flushes pending search on pagehide', async () => {
    const ids = [
      'title', 'subtitle', 'badge', 'label-version', 'version', 'refresh-btn',
      'label-path', 'path-wrap', 'path', 'source-tag', 'detail', 'note',
      'providers-section', 'providers-title', 'model-counter', 'providers-banner',
      'preset-label', 'preset-3', 'preset-5', 'preset-10', 'preset-all', 'toggle-all-btn', 'search-input',
      'search-actions', 'search-summary', 'select-matches-btn', 'only-matches-btn', 'deselect-matches-btn', 'clear-search-btn',
      'provider-list', 'save-btn', 'auto-btn', 'probe-btn', 'save-note', 'foot',
    ];
    function makeEl(tag) {
      return {
        tagName: tag.toUpperCase(),
        hidden: false,
        disabled: false,
        checked: false,
        indeterminate: false,
        type: '',
        value: '',
        placeholder: '',
        className: '',
        _text: '',
        get textContent() { return this._text; },
        set textContent(v) { this._text = String(v); if (this._text === '') this.children = []; },
        attrs: {},
        children: [],
        listeners: {},
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k]; },
        appendChild(c) { this.children.push(c); },
        addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
        dispatch(ev, payload = {}) {
          for (const fn of this.listeners[ev] || []) fn(payload);
        },
      };
    }
    const elements = new Map(ids.map((id) => [id, makeEl('div')]));
    const docListeners = {};
    const winListeners = {};
    const doc = {
      documentElement: { lang: 'en' },
      visibilityState: 'visible',
      getElementById: (id) => elements.get(id) || null,
      createElement: (tag) => makeEl(tag),
      addEventListener: (ev, fn) => { (docListeners[ev] = docListeners[ev] || []).push(fn); },
    };
    const fakeWin = {
      addEventListener: (ev, fn) => { (winListeners[ev] = winListeners[ev] || []).push(fn); },
    };
    const channels = [];
    class FakeChannel {
      constructor() { this.onmessage = null; this.posted = []; channels.push(this); }
      postMessage(msg) { this.posted.push(msg); }
    }
    vm.runInNewContext(fs.readFileSync(path.join(pluginRoot, 'settings.js'), 'utf8'), {
      console, Date, Math, JSON, Promise, Set, Map, Array, Object, Number, String, Boolean,
      crypto: globalThis.crypto,
      setTimeout, clearTimeout, setInterval, clearInterval,
      document: doc,
      window: fakeWin,
      BroadcastChannel: FakeChannel,
      fetch: async (url) => {
        if (url === '/app-context') return { ok: true, json: async () => ({ context: { uiLocale: 'zh-CN' } }) };
        if (url === '/wake') return { ok: true, json: async () => ({ state: 'running' }) };
        return { ok: false, status: 404 };
      },
    });
    await new Promise((r) => setTimeout(r, 30));

    const { models: mockModels, providers: mockProviders } = makeManyModels([
      ['p1', 'Provider One', 6],
      ['p2', 'Provider Two', 4],
    ]);
    const ch = channels[0];
    const req = ch.posted.find((m) => m.type === 'detect-request');
    ch.onmessage({ data: { type: 'detect-ack', reqId: req.reqId } });
    ch.onmessage({
      data: {
        type: 'detect-result',
        reqId: req.reqId,
        snapshot: {
          ok: true,
          result: { available: true, version: '2.4.5', path: '/bin/opencode', source: 'auto' },
          publish: { status: 'published' },
          selectionMode: 'auto',
          perProviderLimit: 5,
          defaultPerProviderLimit: 5,
          selectedProviders: ['p1', 'p2'],
          selectedModelIds: mockModels.slice(0, 5).map((m) => m.id),
          providers: mockProviders,
          models: mockModels,
          selectedModelCount: 5,
          totalModelCount: 10,
          limit: 200,
          autoTruncated: true,
          uiState: {
            expandedProviders: { p1: true },
            searchCollapsedProviders: {},
            searchQuery: 'Provider One 002',
          },
        },
      },
    });

    // Restores persisted searchQuery & renders filtered match immediately
    assert.equal(elements.get('search-input').value, 'Provider One 002');
    assert.equal(elements.get('search-actions').hidden, false);
    assert.equal(elements.get('provider-list').children.length, 1);

    // Clearing search restores non-search expand state (p1 expanded from snapshot!)
    elements.get('clear-search-btn').dispatch('click');
    let groups = elements.get('provider-list').children;
    assert.equal(groups.length, 2);
    assert.equal(groups[0].children[1].hidden, false);
    assert.equal(groups[1].children[1].hidden, true);
    let uiMsgs = ch.posted.filter((m) => m.type === 'ui-state-update');
    assert.deepEqual(JSON.parse(JSON.stringify(uiMsgs.at(-1).uiState)), {
      expandedProviders: { p1: true },
      searchCollapsedProviders: {},
      searchQuery: '',
    });

    // Typing a new search query debounces, and pagehide flushes immediately without waiting 180ms
    elements.get('search-input').dispatch('input', { target: { value: 'p2/model-001' } });
    assert.equal(ch.posted.filter((m) => m.type === 'ui-state-update').length, uiMsgs.length);
    for (const fn of winListeners.pagehide || []) fn();
    uiMsgs = ch.posted.filter((m) => m.type === 'ui-state-update');
    assert.equal(uiMsgs.at(-1).uiState.searchQuery, 'p2/model-001');
  });

  test('main.js distinguishes local save from PUT /harnesses publish failure', async () => {
    const { models, providers } = makeManyModels([
      ['p1', 'Provider One', 3],
    ]);
    let kvStore = {};
    let harnessPutStatus = 204;
    const channels = [];
    class FakeChannel {
      constructor() { this.onmessage = null; this.posted = []; channels.push(this); }
      postMessage(msg) { this.posted.push(msg); }
    }
    vm.runInNewContext(fs.readFileSync(path.join(pluginRoot, 'main.js'), 'utf8'), {
      console, Date, Math, JSON, Promise, Set, Map, Array, Object, Number, String, Boolean, setTimeout, clearTimeout,
      BroadcastChannel: FakeChannel,
      fetch: async (url, init) => {
        if (url === '/kv' && (!init || init.method !== 'PUT')) return { ok: true, status: 200, json: async () => kvStore };
        if (url === '/kv' && init?.method === 'PUT') { kvStore = JSON.parse(init.body); return { ok: true, status: 204 }; }
        if (url === '/harnesses' && init?.method === 'PUT') {
          if (harnessPutStatus >= 400) return { ok: false, status: harnessPutStatus, text: async () => 'publish error' };
          return { ok: true, status: 204 };
        }
        return { ok: false, status: 404 };
      },
      cindy: {
        request: async () => ({ ok: true, context: { uiLocale: 'zh-CN' } }),
        node: {
          request: async (req) => {
            if (req.method === 'detect') return { ok: true, result: { available: true, path: '/bin/opencode', version: '2.4.5', source: 'auto' } };
            if (req.method === 'listModels') return { ok: true, result: { supported: true, version: '2.4.5', providers, models } };
            return { ok: false };
          },
        },
        onHostMessage: () => {},
      },
    });
    await new Promise((r) => setTimeout(r, 50));

    harnessPutStatus = 500;
    const ch = channels[0];
    ch.onmessage({
      data: {
        type: 'save-providers-request',
        reqId: 'save-fail-1',
        selectionMode: 'manual',
        selectedModelIds: ['p1/model-000'],
      },
    });
    await new Promise((r) => setTimeout(r, 40));

    const res = ch.posted.find((m) => m.type === 'save-providers-result' && m.reqId === 'save-fail-1');
    assert.equal(res.result.ok, false);
    assert.equal(res.result.savedLocally, true);
    assert.equal(res.result.error, 'publish-failed');
    assert.equal(res.result.publish.status, 'failed');
    assert.deepEqual(kvStore.selectedModelIds, ['p1/model-000']);
  });

  test('settings.js settleSave succeeds without ReferenceError and keeps draftDirty when publish fails across 4 locales', async () => {
    const ids = [
      'title', 'subtitle', 'badge', 'label-version', 'version', 'refresh-btn',
      'label-path', 'path-wrap', 'path', 'source-tag', 'detail', 'note',
      'providers-section', 'providers-title', 'model-counter', 'providers-banner',
      'preset-label', 'preset-3', 'preset-5', 'preset-10', 'preset-all', 'toggle-all-btn', 'search-input',
      'search-actions', 'search-summary', 'select-matches-btn', 'only-matches-btn', 'deselect-matches-btn', 'clear-search-btn',
      'provider-list', 'save-btn', 'auto-btn', 'probe-btn', 'save-note',
      'foot',
    ];
    function makeEl(tag) {
      return {
        tagName: tag.toUpperCase(),
        hidden: false,
        disabled: false,
        checked: false,
        indeterminate: false,
        type: '',
        value: '',
        placeholder: '',
        className: '',
        _text: '',
        get textContent() { return this._text; },
        set textContent(v) { this._text = String(v); if (this._text === '') this.children = []; },
        attrs: {},
        children: [],
        listeners: {},
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k]; },
        appendChild(c) { this.children.push(c); },
        addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
        dispatch(ev, payload = {}) {
          for (const fn of this.listeners[ev] || []) fn(payload);
        },
      };
    }
    const elements = new Map(ids.map((id) => [id, makeEl('div')]));
    const doc = {
      documentElement: { lang: 'en' },
      getElementById: (id) => elements.get(id) || null,
      createElement: (tag) => makeEl(tag),
    };
    const channels = [];
    class FakeChannel {
      constructor() { this.onmessage = null; this.posted = []; channels.push(this); }
      postMessage(msg) { this.posted.push(msg); }
    }
    let currentLocale = 'zh-CN';
    vm.runInNewContext(fs.readFileSync(path.join(pluginRoot, 'settings.js'), 'utf8'), {
      console, Date, Math, JSON, Promise, Set, Map, Array, Object, Number, String, Boolean,
      crypto: globalThis.crypto,
      setTimeout, clearTimeout, setInterval, clearInterval,
      document: doc,
      BroadcastChannel: FakeChannel,
      fetch: async (url) => {
        if (url === '/app-context') return { ok: true, json: async () => ({ context: { uiLocale: currentLocale } }) };
        if (url === '/wake') return { ok: true, json: async () => ({ state: 'running' }) };
        return { ok: false, status: 404 };
      },
    });
    await new Promise((r) => setTimeout(r, 30));

    const { models: mockModels, providers: mockProviders } = makeManyModels([['p1', 'Provider One', 6]]);
    const ch = channels[0];
    const dReq = ch.posted.find((m) => m.type === 'detect-request');
    ch.onmessage({ data: { type: 'detect-ack', reqId: dReq.reqId } });
    ch.onmessage({
      data: {
        type: 'detect-result',
        reqId: dReq.reqId,
        snapshot: {
          ok: true,
          result: { available: true, version: '2.4.5', path: '/bin/opencode', source: 'auto' },
          publish: { status: 'published' },
          selectionMode: 'auto',
          perProviderLimit: 5,
          defaultPerProviderLimit: 5,
          selectedProviders: ['p1'],
          selectedModelIds: mockModels.slice(0, 5).map((m) => m.id),
          providers: mockProviders,
          models: mockModels,
          selectedModelCount: 5,
          totalModelCount: 6,
          limit: 200,
          autoTruncated: false,
        },
      },
    });

    // Trigger save via preset-3 and simulate publish-failed: draftDirty stays true (save-btn enabled)
    elements.get('preset-3').dispatch('click');
    elements.get('save-btn').dispatch('click');
    await new Promise((r) => setTimeout(r, 20));
    const sReq1 = ch.posted.find((m) => m.type === 'save-providers-request');
    assert.ok(sReq1);
    ch.onmessage({
      data: {
        type: 'save-providers-result',
        reqId: sReq1.reqId,
        result: {
          ok: false,
          savedLocally: true,
          error: 'publish-failed',
          publish: { status: 'failed', statusCode: 500, detail: 'HTTP 500' },
          snapshot: {
            ok: true,
            result: { available: true, version: '2.4.5', path: '/bin/opencode', source: 'auto' },
            publish: { status: 'failed', statusCode: 500, detail: 'HTTP 500' },
            selectionMode: 'manual',
            perProviderLimit: 3,
            defaultPerProviderLimit: 5,
            selectedProviders: ['p1'],
            selectedModelIds: mockModels.slice(0, 3).map((m) => m.id),
            providers: mockProviders,
            models: mockModels,
            selectedModelCount: 3,
            totalModelCount: 6,
            limit: 200,
          },
        },
      },
    });
    assert.equal(elements.get('save-btn').disabled, false);
    assert.match(elements.get('save-note').textContent, /已在本地保存/);

    // Trigger another save and succeed: draftDirty clears cleanly with no ReferenceError
    elements.get('save-btn').dispatch('click');
    await new Promise((r) => setTimeout(r, 20));
    const sReq2 = ch.posted.filter((m) => m.type === 'save-providers-request').at(-1);
    assert.ok(sReq2);
    ch.onmessage({
      data: {
        type: 'save-providers-result',
        reqId: sReq2.reqId,
        result: {
          ok: true,
          snapshot: {
            ok: true,
            result: { available: true, version: '2.4.5', path: '/bin/opencode', source: 'auto' },
            publish: { status: 'published' },
            selectionMode: 'manual',
            perProviderLimit: 3,
            defaultPerProviderLimit: 5,
            selectedProviders: ['p1'],
            selectedModelIds: mockModels.slice(0, 3).map((m) => m.id),
            providers: mockProviders,
            models: mockModels,
            selectedModelCount: 3,
            totalModelCount: 6,
            limit: 200,
          },
        },
      },
    });
    assert.equal(elements.get('save-btn').disabled, true);
    assert.match(elements.get('save-note').textContent, /Cindy/);

    for (const [loc, expectedBtn] of [['en', 'Save filter'], ['ja', '絞り込みを保存'], ['ko', '필터 저장']]) {
      currentLocale = loc;
      ch.onmessage({ data: { type: 'locale-changed' } });
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(elements.get('save-btn').textContent, expectedBtn);
    }
  });
});

describe('real local opencode read-only smoke test', () => {
  const realBin = '/home/michael/.opencode/bin/opencode';
  const liveEnabled = process.env.CINDY_OPENCODE_LIVE_TEST === '1';
  const hasReal = liveEnabled && fs.existsSync(realBin);

  test('worker.cjs detect & listModels against real opencode', { skip: !hasReal }, async (t) => {
    const child = reap(t, spawn(process.execPath, [path.join(pluginRoot, 'node/worker.cjs')], {
      env: process.env,
      cwd: os.tmpdir(),
      stdio: 'pipe',
    }));
    const waiting = new Map();
    let nextId = 1;
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.id && waiting.has(msg.id)) {
        waiting.get(msg.id)(msg);
        waiting.delete(msg.id);
      }
    });
    const call = (method, params) => new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

    const det = await call('detect', { locale: 'zh-CN' });
    assert.equal(det.result.available, true);
    assert.ok(det.result.version);

    const t0 = Date.now();
    const list = await call('listModels', {});
    const elapsed = Date.now() - t0;
    assert.equal(list.result.supported, true);
    assert.equal(list.result.error, undefined);
    assert.ok(list.result.models.length > 0);
    assert.ok(list.result.providers.length > 0);
    assert.deepEqual(list.result.modes, ['default', 'plan']);
    assert.equal(list.result.defaultMode, 'default');
    assert.ok(elapsed < 15000, `probe took too long: ${elapsed}ms`);

    child.stdin.end();
  });

  test('opencode-acp.cjs handshake & build<->default mode mapping against real opencode', { skip: !hasReal }, async (t) => {
    const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-oc-real-acp-'));
    t.after(() => fs.rmSync(probeDir, { recursive: true, force: true }));

    const child = reap(t, spawn(process.execPath, [path.join(pluginRoot, 'node/opencode-acp.cjs')], {
      env: process.env,
      cwd: probeDir,
      stdio: 'pipe',
    }));
    const waiting = new Map();
    let nextId = 1;
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiting.has(msg.id)) {
        waiting.get(msg.id)(msg);
        waiting.delete(msg.id);
      }
    });
    const call = (method, params) => new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

    const init = await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'cindy-test', version: '0.1.0' },
    });
    assert.equal(init.result._meta.steering.supported, true);
    assert.equal(init.result.agentInfo.name, 'OpenCode');

    const sess = await call('session/new', { cwd: probeDir, mcpServers: [] });
    const sid = sess.result.sessionId;
    assert.ok(sid);
    const modeOpt = sess.result.configOptions.find((o) => o.category === 'mode');
    assert.equal(modeOpt.currentValue, 'default');
    assert.ok(modeOpt.options.some((o) => o.value === 'default'));
    assert.ok(modeOpt.options.some((o) => o.value === 'plan'));
    const effortOpt = sess.result.configOptions.find((o) => o.category === 'thought_level');
    assert.ok(effortOpt.options.some((o) => o.value === 'default'));

    const switched = await call('session/set_config_option', { sessionId: sid, configId: 'mode', value: 'default' });
    assert.equal(switched.result.configOptions.find((o) => o.category === 'mode').currentValue, 'default');

    await call('session/delete', { sessionId: sid });
    child.stdin.end();
  });

  test('childMode createRequire + PassThrough stdin works against real opencode', { skip: !hasReal }, async (t) => {
    const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-oc-real-childmode-'));
    t.after(() => fs.rmSync(probeDir, { recursive: true, force: true }));
    const entryPath = path.join(pluginRoot, 'node/opencode-acp.cjs');
    const hostLoader = path.join(probeDir, 'mock-cindy-worker.cjs');
    fs.writeFileSync(hostLoader, `'use strict';
const os = require('node:os');
const { PassThrough } = require('node:stream');
const { createRequire } = require('node:module');
const entryPath = process.env.TEST_ENTRY_PATH;
const origStdin = process.stdin;
const virtualStdin = new PassThrough();
Object.defineProperty(process, 'stdin', { value: virtualStdin, configurable: true });
process.chdir(os.tmpdir());
process.argv = [process.execPath, entryPath];
createRequire(__filename)(entryPath);
origStdin.pipe(virtualStdin);
`);
    const child = reap(t, spawn(process.execPath, [hostLoader], {
      env: { ...process.env, TEST_ENTRY_PATH: entryPath },
      stdio: ['pipe', 'pipe', 'pipe'],
    }));
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    const waiting = new Map();
    let nextId = 1;
    child.on('close', (code) => {
      for (const { reject } of waiting.values()) {
        reject(new Error(`child closed early (code=${code}, stderr=${stderr})`));
      }
      waiting.clear();
    });
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.id !== undefined && waiting.has(msg.id)) {
        waiting.get(msg.id).resolve(msg);
        waiting.delete(msg.id);
      }
    });
    const call = (method, params) => new Promise((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });

    const init = await call('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'cindy-childmode-test', version: '0.1.2' },
    });
    assert.equal(init.result._meta.steering.supported, true);
    assert.equal(init.result.agentInfo.name, 'OpenCode');

    const sess = await call('session/new', { cwd: probeDir, mcpServers: [] });
    const sid = sess.result.sessionId;
    assert.ok(sid);
    assert.equal(sess.result.configOptions.find((o) => o.category === 'mode').currentValue, 'default');

    await call('session/delete', { sessionId: sid });
    child.stdin.end();
  });
});
