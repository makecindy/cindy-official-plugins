import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, test } from 'node:test';

const require = createRequire(import.meta.url);
const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../cindy-antigravity-acp');
const {
  HOST_PROXY_CONTEXT_WINDOW_ENV,
  HOST_PROXY_MAX_OUTPUT_TOKENS_ENV,
  HOST_PROXY_MODEL_ENV,
  HOST_PROXY_PROTOCOL_ENV,
  HOST_PROXY_TOKEN_ENV,
  HOST_PROXY_URL_ENV,
  HOST_ROUTED_APP_DATA_DIR_NAME,
  HOST_ROUTING_EXIT_CODE,
  createHostRoutingRelay,
  parseHostModelRouteEnv,
  projectConfigOptionsForHostModel,
  selectAgyTemplateModel,
} = require(path.join(pluginRoot, 'agy-host-routing.js'));
const {
  HOST_ROUTED_SESSION_SETTINGS,
  acpArgsFor,
  childEnv,
} = require(path.join(pluginRoot, 'resolve-agy.js'));
const { accountErrorRelay } = require(path.join(pluginRoot, 'agy-account-errors.js'));

function makeFakeAgy(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-agy-host-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  const homeDir = path.join(dir, 'home');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  const recordFile = path.join(dir, 'launch.json');
  const scriptPath = path.join(binDir, 'agy');
  const jsBody = `
const fs = require('node:fs');
const recordFile = process.env.FAKE_AGY_RECORD;
const record = {
  argv: process.argv.slice(2),
  env: {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GOOGLE_GEMINI_BASE_URL: process.env.GOOGLE_GEMINI_BASE_URL,
    CINDY_HOST_MODEL_PROXY_URL: process.env.CINDY_HOST_MODEL_PROXY_URL,
    CINDY_HOST_MODEL_PROXY_TOKEN: process.env.CINDY_HOST_MODEL_PROXY_TOKEN,
    CINDY_HOST_MODEL_PROTOCOL: process.env.CINDY_HOST_MODEL_PROTOCOL,
    CINDY_HOST_MODEL_ID: process.env.CINDY_HOST_MODEL_ID,
  },
  requests: [],
};
let currentModel = 'gemini-3.1-pro';
let authenticated = false;
const logIdx = process.argv.indexOf('--log-file');
const logFile = logIdx >= 0 ? process.argv[logIdx + 1] : null;
if (process.env.AGY_LLM_GATEWAY_URL && process.env.AGY_LLM_GATEWAY_API_KEY && logFile) {
  authenticated = true;
  currentModel = process.env.AGY_LLM_GATEWAY_MODELS;
  fs.appendFileSync(logFile, 'I1214 13:01:00.123456 197 auth.go:187] ChainedAuth: authenticated via gateway (effective: gateway)\\n');
  if (process.env.FAKE_GATEWAY_FALLBACK) {
    fs.appendFileSync(logFile, 'I1214 13:01:01.312649 197 model_discovery.go:176] [ModelConfig] Resolving models from Tier 4 (Built-in default catalog fallback)\\n');
  }
}
const modelsOption = () => ({
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: currentModel,
  options: [
    { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
    { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
    { value: 'gemini-3.1-pro', name: 'Gemini 3.1 Pro' },
  ],
});
const thoughtOption = () => ({
  id: 'thought_level',
  name: 'Thinking Level',
  category: 'thought_level',
  type: 'select',
  currentValue: 'low',
  options: currentModel === 'gemini-4-neon'
    ? [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'xhigh', name: 'Extra' },
      ]
    : [
        { value: 'low', name: 'Low' },
        { value: 'high', name: 'High' },
      ],
});
function save() {
  if (recordFile) fs.writeFileSync(recordFile, JSON.stringify(record, null, 2));
}
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}
let buf = '';
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8');
  let idx;
  while ((idx = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    record.requests.push(msg);
    save();
    if (msg.method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.27' },
          agentCapabilities: { mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } },
          authMethods: [{ id: 'oauth-personal' }, { id: 'gemini-api-key' }],
        },
      });
    } else if (msg.method === 'authenticate') {
      if (process.env.FAKE_AUTH_FAIL === '1') {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'bad api key' } });
      } else {
        authenticated = msg.params?.methodId === 'gemini-api-key';
        send({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
    } else if (msg.method === 'session/new') {
      if (!authenticated) {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' } });
      } else {
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { sessionId: 'sess-1', configOptions: [modelsOption(), thoughtOption()] },
        });
      }
    } else if (msg.method === 'session/resume') {
      if (!authenticated) {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: 'Authentication required' } });
      } else {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: msg.params.sessionId,
            update: { sessionUpdate: 'config_option_update', configOptions: [modelsOption(), thoughtOption()] },
          },
        });
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { sessionId: msg.params.sessionId },
        });
      }
    } else if (msg.method === 'session/set_config_option') {
      if (process.env.FAKE_MODEL_SET_ERROR === '1' && msg.params?.configId === 'model') {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32001, message: 'model template rejected' } });
        continue;
      }
      if (msg.params?.configId === 'model') {
        currentModel = msg.params.value;
      }
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: { configOptions: [modelsOption(), thoughtOption()] },
      });
    } else if (msg.method === 'session/prompt') {
      if (process.env.FAKE_PROMPT_API_ERROR === '1') {
        if (logFile) {
          fs.appendFileSync(logFile, 'E1210 14:00:00.000000 1 executor.go:1] agent executor error: UNAUTHENTICATED: API key not valid\\n');
        }
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: msg.params.sessionId,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\\n⚠ UNAUTHENTICATED: API key not valid\\n' } },
          },
        });
      } else {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: msg.params.sessionId,
            update: { sessionUpdate: 'config_option_update', configOptions: [modelsOption(), thoughtOption()] },
          },
        });
      }
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }
  }
});
`;
  if (process.platform === 'win32') {
    fs.writeFileSync(scriptPath + '.cjs', jsBody);
    fs.writeFileSync(scriptPath + '.cmd', `@echo off\r\n"${process.execPath}" "%~dp0agy.cjs" %*\r\n`);
  } else fs.writeFileSync(scriptPath, `#!/usr/bin/env node\n${jsBody}`, { mode: 0o755 });
  return { dir, binDir, homeDir, recordFile };
}

function startEntry(env, extraArgs = []) {
  const child = spawn(process.execPath, [path.join(pluginRoot, 'agy-acp.js'), ...extraArgs], {
    env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, USERPROFILE: env.HOME, ...env } : env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
  const pending = new Map();
  const notifications = [];
  let buf = '';
  child.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      } else {
        notifications.push(msg);
      }
    }
  });
  let nextId = 1;
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout waiting for ${method} (stderr: ${stderr})`));
    }, 5_000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const close = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve({ code: child.exitCode, stderr });
    child.once('close', (code) => resolve({ code, stderr }));
    child.stdin.end();
  });
  return { child, rpc, notifications, close, getStderr: () => stderr };
}

describe('cindy-antigravity-acp host model routing', () => {
  test('parseHostModelRouteEnv validates loopback proxy env and rejects malformed inputs', () => {
    assert.deepEqual(parseHostModelRouteEnv({}), { active: false });
    assert.deepEqual(
      parseHostModelRouteEnv({
        [HOST_PROXY_URL_ENV]: 'http://127.0.0.1:43210/',
        [HOST_PROXY_TOKEN_ENV]: 'tok-123',
        [HOST_PROXY_PROTOCOL_ENV]: 'google-generative-ai',
        [HOST_PROXY_MODEL_ENV]: 'gemini-4-neon',
      }),
      {
        active: true,
        ok: true,
        proxyUrl: 'http://127.0.0.1:43210',
        proxyToken: 'tok-123',
        protocol: 'google-generative-ai',
        modelId: 'gemini-4-neon',
      },
    );
    assert.equal(parseHostModelRouteEnv({ [HOST_PROXY_URL_ENV]: 'http://127.0.0.1:43210' }).ok, false);
    assert.equal(
      parseHostModelRouteEnv({
        [HOST_PROXY_URL_ENV]: 'https://remote.example',
        [HOST_PROXY_TOKEN_ENV]: 'tok',
      }).ok,
      false,
    );
    assert.equal(
      parseHostModelRouteEnv({
        [HOST_PROXY_URL_ENV]: 'http://127.0.0.1:43210',
        [HOST_PROXY_TOKEN_ENV]: 'tok',
        [HOST_PROXY_PROTOCOL_ENV]: 'openai-responses',
      }).ok,
      false,
    );
  });

  test('selectAgyTemplateModel pairs Gemini generations with compatible built-in agy templates', () => {
    const models = ['gemini-pro-orchestrator', 'gemini-4-neon', 'gemini-4-carbon', 'gemini-3.8-flash', 'gemini-3.1-pro'];
    assert.equal(selectAgyTemplateModel('gemini-4-neon', models), 'gemini-4-neon');
    assert.equal(selectAgyTemplateModel('google/gemini-3.1-pro-preview', models), 'gemini-3.1-pro');
    assert.equal(selectAgyTemplateModel('models/gemini-3.8-flash-latest', models), 'gemini-3.8-flash');
    assert.equal(selectAgyTemplateModel('gemini-2.5-pro', models), 'gemini-3.1-pro');
    assert.equal(selectAgyTemplateModel('gemini-pro-preview', models), 'gemini-3.1-pro');
    assert.equal(selectAgyTemplateModel('gemini-4-custom-ultra', models), 'gemini-4-neon');
    assert.equal(selectAgyTemplateModel('gemini-3.9-flash-preview', models), 'gemini-3.8-flash');

    const projected = projectConfigOptionsForHostModel(
      [{ id: 'model', category: 'model', type: 'select', currentValue: 'gemini-3.1-pro', options: [{ value: 'gemini-3.1-pro', name: 'Pro' }] }],
      'gemini-2.5-pro',
    );
    assert.deepEqual(projected[0], {
      id: 'model',
      category: 'model',
      type: 'select',
      currentValue: 'gemini-2.5-pro',
      options: [{ value: 'gemini-2.5-pro', name: 'gemini-2.5-pro' }],
    });
  });

  test('resolve-agy builds host-routed session args and strips host proxy env vars from child env', () => {
    const hostModelRoute = {
      proxyUrl: 'http://127.0.0.1:51111',
      proxyToken: 'ephemeral-secret',
      protocol: 'google-generative-ai',
      modelId: 'gemini-4-neon',
    };
    const args = acpArgsFor({ hostModelRoute });
    assert.deepEqual(args, [
      '--settings',
      HOST_ROUTED_SESSION_SETTINGS,
      'acp',
      '--disable-telemetry',
      '--app-data-dir',
      HOST_ROUTED_APP_DATA_DIR_NAME,
    ]);
    const env = childEnv('/usr/local/bin/agy', {
      platform: 'darwin',
      hostModelRoute,
      env: {
        PATH: '/usr/bin',
        HOME: '/tmp/home',
        GEMINI_API_KEY: 'old-user-key',
        GOOGLE_GEMINI_BASE_URL: 'https://old.example',
        [HOST_PROXY_URL_ENV]: hostModelRoute.proxyUrl,
        [HOST_PROXY_TOKEN_ENV]: hostModelRoute.proxyToken,
        [HOST_PROXY_PROTOCOL_ENV]: hostModelRoute.protocol,
        [HOST_PROXY_MODEL_ENV]: hostModelRoute.modelId,
        [HOST_PROXY_CONTEXT_WINDOW_ENV]: '1048576',
        [HOST_PROXY_MAX_OUTPUT_TOKENS_ENV]: '65536',
      },
    });
    assert.equal(env.GEMINI_API_KEY, 'ephemeral-secret');
    assert.equal(env.GOOGLE_GEMINI_BASE_URL, 'http://127.0.0.1:51111');
    assert.equal(env[HOST_PROXY_URL_ENV], undefined);
    assert.equal(env[HOST_PROXY_TOKEN_ENV], undefined);
    assert.equal(env[HOST_PROXY_PROTOCOL_ENV], undefined);
    assert.equal(env[HOST_PROXY_MODEL_ENV], undefined);
    assert.equal(env[HOST_PROXY_CONTEXT_WINDOW_ENV], undefined);
    assert.equal(env[HOST_PROXY_MAX_OUTPUT_TOKENS_ENV], undefined);
  });

  test('agy-acp authenticates with gemini-api-key, aligns template model for efforts, and projects host model id', async (t) => {
    const fx = makeFakeAgy(t);
    const proc = startEntry({
      PATH: `${fx.binDir}${path.delimiter}${process.env.PATH}`,
      HOME: fx.homeDir,
      FAKE_AGY_RECORD: fx.recordFile,
      [HOST_PROXY_URL_ENV]: 'http://127.0.0.1:43210',
      [HOST_PROXY_TOKEN_ENV]: 'ephemeral-tok',
      [HOST_PROXY_PROTOCOL_ENV]: 'google-generative-ai',
      [HOST_PROXY_MODEL_ENV]: 'gemini-4-custom',
    });

    const init = await proc.rpc('initialize', { protocolVersion: 1, clientCapabilities: {} });
    assert.equal(init.result.agentInfo.name, 'Antigravity ACP Server');

    const sess = await proc.rpc('session/new', { cwd: fx.dir, mcpServers: [] });
    assert.equal(sess.result.sessionId, 'sess-1');
    const modelOpt = sess.result.configOptions.find((opt) => opt.id === 'model');
    const thoughtOpt = sess.result.configOptions.find((opt) => opt.id === 'thought_level');
    assert.equal(modelOpt.currentValue, 'gemini-4-custom');
    assert.deepEqual(modelOpt.options, [{ value: 'gemini-4-custom', name: 'gemini-4-custom' }]);
    assert.deepEqual(thoughtOpt.options.map((opt) => opt.value), ['low', 'medium', 'high', 'xhigh']);

    const setSame = await proc.rpc('session/set_config_option', {
      sessionId: 'sess-1',
      configId: 'model',
      value: 'gemini-4-custom',
    });
    assert.equal(setSame.result.configOptions.find((opt) => opt.id === 'model').currentValue, 'gemini-4-custom');

    const setThought = await proc.rpc('session/set_config_option', {
      sessionId: 'sess-1',
      configId: 'thought_level',
      value: 'xhigh',
    });
    assert.equal(setThought.result.configOptions.find((opt) => opt.id === 'model').currentValue, 'gemini-4-custom');

    const prompt = await proc.rpc('session/prompt', {
      sessionId: 'sess-1',
      prompt: [{ type: 'text', text: 'hello' }],
    });
    assert.equal(prompt.result.stopReason, 'end_turn');
    const cfgUpdate = proc.notifications.find((n) => n.params?.update?.sessionUpdate === 'config_option_update');
    assert.equal(cfgUpdate.params.update.configOptions.find((opt) => opt.id === 'model').currentValue, 'gemini-4-custom');

    const exited = await proc.close();
    assert.equal(exited.code, 0);

    const launch = JSON.parse(fs.readFileSync(fx.recordFile, 'utf8'));
    assert.equal(launch.env.GEMINI_API_KEY, 'ephemeral-tok');
    assert.equal(launch.env.GOOGLE_GEMINI_BASE_URL, 'http://127.0.0.1:43210');
    assert.equal(launch.env.CINDY_HOST_MODEL_PROXY_TOKEN, undefined);
    assert.ok(launch.argv.includes(HOST_ROUTED_SESSION_SETTINGS));
    assert.ok(launch.argv.includes(HOST_ROUTED_APP_DATA_DIR_NAME));
    assert.deepEqual(
      launch.requests.map((req) => req.method),
      ['initialize', 'authenticate', 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/prompt'],
    );
    assert.deepEqual(launch.requests[1].params, { methodId: 'gemini-api-key' });
    assert.equal(launch.requests[3].params.configId, 'model');
    assert.equal(launch.requests[3].params.value, 'gemini-4-neon');
    assert.equal(launch.requests[4].params.configId, 'thought_level');
    assert.equal(launch.requests[4].params.value, 'xhigh');
  });

  test('agy-acp returns template model alignment errors for the original session request', async (t) => {
    const fx = makeFakeAgy(t);
    const proc = startEntry({
      PATH: fx.binDir + path.delimiter + process.env.PATH,
      HOME: fx.homeDir,
      FAKE_AGY_RECORD: fx.recordFile,
      FAKE_MODEL_SET_ERROR: '1',
      [HOST_PROXY_URL_ENV]: 'http://127.0.0.1:43210',
      [HOST_PROXY_TOKEN_ENV]: 'ephemeral-tok',
      [HOST_PROXY_PROTOCOL_ENV]: 'google-generative-ai',
      [HOST_PROXY_MODEL_ENV]: 'gemini-4-custom',
    });

    await proc.rpc('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const session = await proc.rpc('session/new', { cwd: fx.dir, mcpServers: [] });
    assert.deepEqual(session, {
      jsonrpc: '2.0',
      id: 2,
      error: { code: -32001, message: 'model template rejected' },
    });

    const exited = await proc.close();
    assert.equal(exited.code, 0);
  });

  test('agy-acp surfaces host-routed API key errors as plain -32603 without OAuth auth-required metadata', async (t) => {
    const fx = makeFakeAgy(t);
    const proc = startEntry({
      PATH: `${fx.binDir}${path.delimiter}${process.env.PATH}`,
      HOME: fx.homeDir,
      FAKE_AGY_RECORD: fx.recordFile,
      FAKE_PROMPT_API_ERROR: '1',
      [HOST_PROXY_URL_ENV]: 'http://127.0.0.1:43210',
      [HOST_PROXY_TOKEN_ENV]: 'ephemeral-tok',
      [HOST_PROXY_PROTOCOL_ENV]: 'google-generative-ai',
      [HOST_PROXY_MODEL_ENV]: 'gemini-3.1-pro-preview',
    });

    await proc.rpc('initialize', { protocolVersion: 1, clientCapabilities: {} });
    await proc.rpc('session/new', { cwd: fx.dir, mcpServers: [] });
    const prompt = await proc.rpc('session/prompt', {
      sessionId: 'sess-1',
      prompt: [{ type: 'text', text: 'hello' }],
    });
    assert.equal(prompt.error.code, -32603);
    assert.match(prompt.error.message, /API key not valid/);
    assert.equal(prompt.error.data, undefined);

    await proc.close();

    const relay = accountErrorRelay(() => 1000, { hostRouted: true });
    relay.request({ jsonrpc: '2.0', id: 9, method: 'session/prompt', params: { sessionId: 's1' } });
    const resp = relay.response({
      jsonrpc: '2.0',
      id: 9,
      error: { code: -32603, message: 'QUOTA_EXHAUSTED: Gemini API quota exceeded' },
    });
    assert.equal(resp.error.code, -32603);
    assert.equal(resp.error.data, undefined);

    relay.request({ jsonrpc: '2.0', id: 10, method: 'session/prompt', params: { sessionId: 's1' } });
    const rawAuthCodeResp = relay.response({
      jsonrpc: '2.0',
      id: 10,
      error: { code: -32000, message: 'API key rejected by upstream gateway' },
    });
    assert.equal(rawAuthCodeResp.error.code, -32603);
    assert.equal(rawAuthCodeResp.error.message, 'API key rejected by upstream gateway');
    assert.equal(rawAuthCodeResp.error.data, undefined);

    const authFailProc = startEntry({
      PATH: `${fx.binDir}${path.delimiter}${process.env.PATH}`,
      HOME: fx.homeDir,
      FAKE_AGY_RECORD: fx.recordFile,
      FAKE_AUTH_FAIL: '1',
      [HOST_PROXY_URL_ENV]: 'http://127.0.0.1:43210',
      [HOST_PROXY_TOKEN_ENV]: 'ephemeral-tok',
      [HOST_PROXY_PROTOCOL_ENV]: 'google-generative-ai',
      [HOST_PROXY_MODEL_ENV]: 'gemini-4-neon',
    });
    const initErr = await authFailProc.rpc('initialize', { protocolVersion: 1, clientCapabilities: {} });
    assert.equal(initErr.error.code, -32603);
    assert.match(initErr.error.message, /gemini-api-key authentication failed/);
    await authFailProc.close();
  });

  test('agy-acp aligns template model on session/resume even when result omits configOptions', async (t) => {
    const fx = makeFakeAgy(t);
    const proc = startEntry({
      PATH: `${fx.binDir}${path.delimiter}${process.env.PATH}`,
      HOME: fx.homeDir,
      FAKE_AGY_RECORD: fx.recordFile,
      [HOST_PROXY_URL_ENV]: 'http://127.0.0.1:43210',
      [HOST_PROXY_TOKEN_ENV]: 'ephemeral-tok',
      [HOST_PROXY_PROTOCOL_ENV]: 'google-generative-ai',
      [HOST_PROXY_MODEL_ENV]: 'gemini-4-custom',
    });

    await proc.rpc('initialize', { protocolVersion: 1, clientCapabilities: {} });
    const resumed = await proc.rpc('session/resume', { sessionId: 'sess-resumed', cwd: fx.dir, mcpServers: [] });
    assert.equal(resumed.result.sessionId, 'sess-resumed');
    const modelOpt = resumed.result.configOptions.find((opt) => opt.id === 'model');
    assert.equal(modelOpt.currentValue, 'gemini-4-custom');

    const exited = await proc.close();
    assert.equal(exited.code, 0);
    const launch = JSON.parse(fs.readFileSync(fx.recordFile, 'utf8'));
    assert.deepEqual(
      launch.requests.map((req) => req.method),
      ['initialize', 'authenticate', 'session/resume', 'session/set_config_option'],
    );
    assert.equal(launch.requests[3].params.configId, 'model');
    assert.equal(launch.requests[3].params.value, 'gemini-4-neon');
  });

  test('agy-acp fails closed when host model routing is invalid or combined with accountDir/remoteWorkspace', async (t) => {
    const fx = makeFakeAgy(t);
    const baseEnv = {
      PATH: `${fx.binDir}${path.delimiter}${process.env.PATH}`,
      HOME: fx.homeDir,
      [HOST_PROXY_URL_ENV]: 'http://127.0.0.1:43210',
      [HOST_PROXY_TOKEN_ENV]: 'ephemeral-tok',
      [HOST_PROXY_PROTOCOL_ENV]: 'google-generative-ai',
    };
    const cases = [
      [{ ...baseEnv, [HOST_PROXY_PROTOCOL_ENV]: 'openai-responses' }, []],
      [baseEnv, ['--cindy-account-dir', fx.dir]],
      [baseEnv, ['--cindy-remote-workspace']],
    ];
    for (const [env, args] of cases) {
      const proc = startEntry(env, args);
      const exited = await proc.close();
      assert.equal(exited.code, HOST_ROUTING_EXIT_CODE);
    }
  });
});

test('Host-routed Gateway launches keep per-connection temporary keys and models isolated', () => {
  const base = {
    PATH: '/usr/bin', HOME: '/tmp/test-home', GOOGLE_GEMINI_BASE_URL: 'https://old.example.test',
    GEMINI_API_KEY: 'stale', AGY_LLM_GATEWAY_HEADERS: 'stale', agy_llm_gateway_api_key: 'stale',
    [HOST_PROXY_TOKEN_ENV]: 'stale',
  };
  for (const id of ['a', 'b']) {
    const hostModelRoute = { gateway: true, proxyUrl: 'http://127.0.0.1:5000/' + id, proxyToken: 'temporary-' + id, modelId: 'gemini-' + id };
    const userEnv = {
      HTTP_PROXY: 'http://proxy.example.test:8080', AGY_LLM_GATEWAY_URL: 'http://other.example.test',
      AGY_LLM_GATEWAY_API_KEY: 'ignored', AGY_LLM_GATEWAY_MODELS: 'other', GEMINI_API_KEY: 'ignored',
    };
    const env = childEnv('/usr/bin/agy', { platform: 'linux', env: base, hostModelRoute, userEnv });
    assert.equal(env.HTTP_PROXY, userEnv.HTTP_PROXY);
    assert.equal(env.NO_PROXY, 'localhost,127.0.0.1,::1');
    assert.equal(env.AGY_LLM_GATEWAY_URL, hostModelRoute.proxyUrl);
    assert.equal(env.AGY_LLM_GATEWAY_API_KEY, hostModelRoute.proxyToken);
    assert.equal(env.AGY_LLM_GATEWAY_MODELS, hostModelRoute.modelId);
    assert.equal(env.AGY_LLM_GATEWAY_WIRE_PROTOCOL, 'genai');
    for (const key of ['GOOGLE_GEMINI_BASE_URL', 'GEMINI_API_KEY', 'agy_llm_gateway_api_key', 'AGY_LLM_GATEWAY_HEADERS', HOST_PROXY_TOKEN_ENV]) {
      assert.equal(env[key], undefined);
    }
    const args = acpArgsFor({ hostModelRoute });
    assert.ok(args.includes('antigravity-cli-cindy-gateway'));
    assert.equal(args.join(' ').includes(hostModelRoute.proxyToken), false);
  }
  assert.equal(base.GEMINI_API_KEY, 'stale');
});

test('Gateway requires confirmed authentication, exact model and session before a prompt', () => {
  const modelId = 'gemini-4-neon';
  const config = currentValue => [{ type: 'select', id: 'model', currentValue, options: [{ value: currentValue }] }];
  const open = model => ({ id: 1, result: { sessionId: 'one', configOptions: config(model) } });
  const prompt = { id: 2, method: 'session/prompt', params: { sessionId: 'one' } };
  const gateway = auth => createHostRoutingRelay({ gateway: true, modelId }, () => auth);
  assert.ok(gateway(false).handleSessionOpenResponse(open(modelId)).message.error);
  let confirmed = true;
  const relay = createHostRoutingRelay({ gateway: true, modelId }, () => confirmed);
  assert.ok(relay.handleSessionOpenResponse(open('gemini-3.1-pro-preview')).message.error);
  assert.ok(relay.handleClientRequest(prompt).toClient.error);
  assert.ok(relay.handleSessionOpenResponse(open(modelId)).message.result);
  assert.equal(relay.handleClientRequest(prompt), null);
  confirmed = false;
  assert.ok(relay.handleClientRequest(prompt).toClient.error);
  confirmed = true;
  assert.ok(relay.handleClientRequest(prompt).toClient.error);
  assert.ok(relay.handleSessionOpenResponse(open(modelId)).message.result);
  assert.ok(relay.handleClientRequest({ id: 3, method: 'session/set_config_option', params: { configId: 'model', value: 'other' } }).toClient.error);
  relay.handleNotification({ params: { sessionId: 'one', update: { sessionUpdate: 'config_option_update', configOptions: config('other') } } });
  assert.ok(relay.handleClientRequest(prompt).toClient.error);
});

test('Gateway accepts only the current load or resume notification for the same session', () => {
  const modelId = 'gemini-4-neon';
  const config = value => [{ type: 'select', id: 'model', currentValue: value, options: [{ value }] }];
  for (const method of ['session/load', 'session/resume']) {
    let auth = true;
    const relay = createHostRoutingRelay({ gateway: true, modelId }, () => auth);
    const request = (id, op = method) => relay.handleClientRequest({ id, method: op, params: { sessionId: 'one' } });
    const update = (sessionId, value) => relay.handleNotification({
      method: 'session/update', params: { sessionId, update: { sessionUpdate: 'config_option_update', configOptions: config(value) } },
    });
    const finish = (id, result = {}) => relay.handleSessionOpenResponse({ id, result }, 'one').message;
    request(1);
    assert.ok(request(99).toClient.error);
    update('one', modelId);
    assert.ok(request(2, 'session/prompt').toClient.error);
    assert.ok(finish(1).result);
    assert.equal(request(3, 'session/prompt'), null);
    request(4);
    assert.ok(request(5, 'session/prompt').toClient.error);
    update('two', modelId);
    assert.ok(finish(4).error);
    request(6);
    update('one', modelId);
    update('one', 'other');
    assert.ok(finish(6).error);
    request(7);
    update('one', modelId);
    assert.ok(finish(7, { configOptions: [] }).error);
    request(8);
    update('one', modelId);
    auth = false;
    assert.ok(finish(8).error);
    auth = true;
    request(9);
    update('one', modelId);
    request(10, 'session/close');
    request(11);
    assert.ok(finish(9).error);
    assert.ok(finish(11).error);
    request(12);
    update('one', modelId);
    assert.ok(finish(12, { sessionId: 'two' }).error);
  }
});

test('Gateway catalog timeout cannot silently replace a requested model with a built-in default', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-gateway-catalog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const taskLog = path.join(dir, 'task.log');
  const fallback = 'I1214 13:01:01.312649 197 model_discovery.go:176] [ModelConfig] Resolving models from Tier 4 (Built-in default catalog fallback)\n';
  const failed = 'W1214 13:01:01.312312 197 model_discovery.go:161] [ModelConfig] Tier 3 gateway discovery failed: deadline exceeded\n';
  const configOptions = [{ category: 'model', id: 'model', type: 'select', currentValue: 'default-model', options: [{ value: 'default-model', name: 'Default' }] }];
  for (const method of ['session/new', 'session/load', 'session/resume']) {
    for (const [log, blocked] of [[failed + fallback, true], [fallback, false], [failed, false], ['untrusted ' + failed + fallback, false]]) {
      fs.writeFileSync(taskLog, log);
      const relay = accountErrorRelay(Date.now, { taskLog });
      relay.request({ jsonrpc: '2.0', id: 10, method, params: {} });
      const reply = relay.response({ jsonrpc: '2.0', id: 10, result: { sessionId: 'one', configOptions } });
      if (blocked) assert.equal(reply.error?.data?._meta?.cindy?.kind, 'network-error');
      else assert.ok(reply.result);
    }
  }
});

test('authentication mode is per plugin instance and cannot change a saved address or key', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-gateway-mode-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  const { gatewayMode, saveGatewayMode } = require(path.join(pluginRoot, 'gateway-mode.js'));
  const env = { HOME: dir, XDG_CONFIG_HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir, CINDY_GHOST_ID: 'test-a' };
  const other = { ...env, CINDY_GHOST_ID: 'test-b' };
  assert.equal(gatewayMode(env), 'api');
  assert.equal(saveGatewayMode('gateway', env).ok, true);
  assert.equal(gatewayMode(env), 'gateway');
  assert.equal(gatewayMode(other), 'gateway');
  assert.equal(gatewayMode(other, 'separate-installation'), 'api');
  assert.equal(saveGatewayMode('unsupported', env).ok, false);
  assert.equal(gatewayMode(env), 'gateway');
  assert.equal(saveGatewayMode('api', env).ok, true);
  assert.equal(gatewayMode(env), 'api');
});

test('Managed Gateway blocks failed discovery and allows a fresh catalog on retry', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-gateway-retry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const taskLog = path.join(dir, 'task.log');
  const gatewayUrl = 'http://127.0.0.1:4321';
  const auth = 'I1214 13:01:00.123456 197 auth.go:187] ChainedAuth: authenticated via gateway (effective: gateway)\r\n';
  const prefix = '1214 13:01:01.312649 197 model_discovery.go:155] [ModelConfig] ';
  const discovery = 'I' + prefix + 'Resolving models from Tier 3 (Gateway discovery at ' + gatewayUrl + ', wireProtocol: genai)\r\n';
  const failed = 'W' + prefix + 'Tier 3 gateway discovery failed: deadline exceeded\r\n';
  const fallback = 'I' + prefix + 'Resolving models from Tier 4 (Built-in default catalog fallback)\r\n';
  const open = log => {
    fs.writeFileSync(taskLog, log);
    const relay = accountErrorRelay(Date.now, { taskLog });
    relay.request({ jsonrpc: '2.0', id: 1, method: 'session/new', params: {} });
    return relay.response({ jsonrpc: '2.0', id: 1, result: { sessionId: 'one' } });
  };
  assert.ok(open(auth + discovery).result);
  assert.ok(open(auth + fallback).error);
  assert.ok(open(auth + discovery + 'x'.repeat(300000) + '\n' + auth + fallback).error);
  assert.ok(open(auth + discovery + failed).error);
  assert.ok(open(auth + discovery + fallback).error);
  assert.ok(open(auth + discovery + failed + fallback + discovery).result);
});

test('Gateway revokes the selected model on missing options and checks nonstandard model option IDs', () => {
  const modelId = 'gemini-4-neon';
  const relay = createHostRoutingRelay({ gateway: true, modelId }, () => true);
  const sessionId = 'one';
  const configOptions = [{ category: 'model', type: 'select', id: 'choice', currentValue: modelId, options: [{ value: modelId }] }];
  assert.ok(relay.handleSessionOpenResponse({ id: 1, result: { sessionId, configOptions } }).message.result);
  const change = { method: 'session/set_config_option', params: { sessionId, configId: 'choice', value: 'other' } };
  assert.ok(relay.handleClientRequest(change)?.toClient.error);
  relay.handleNotification({ params: { sessionId, update: { sessionUpdate: 'config_option_update', configOptions: [] } } });
  assert.ok(relay.handleClientRequest({ method: 'session/prompt', params: { sessionId } })?.toClient.error);
});

test('Gateway entry sends prompts only after host authentication and never after a same-ID catalog fallback', async t => {
  const { saveGatewayMode } = require(path.join(pluginRoot, 'gateway-mode.js'));
  for (const fallback of [false, true]) {
    const fx = makeFakeAgy(t);
    const env = {
      PATH: fx.binDir + path.delimiter + process.env.PATH,
      HOME: fx.homeDir, XDG_CONFIG_HOME: fx.dir, LOCALAPPDATA: fx.dir, ProgramData: fx.dir,
      FAKE_AGY_RECORD: fx.recordFile,
      FAKE_GATEWAY_FALLBACK: fallback ? '1' : '',
      [HOST_PROXY_URL_ENV]: 'http://127.0.0.1:43210',
      [HOST_PROXY_TOKEN_ENV]: 'ephemeral-test-token',
      [HOST_PROXY_PROTOCOL_ENV]: 'google-generative-ai',
      [HOST_PROXY_MODEL_ENV]: 'gemini-4-neon',
    };
    assert.equal(saveGatewayMode('gateway', env).ok, true);
    const proc = startEntry(env);
    try {
      assert.ok((await proc.rpc('initialize', { protocolVersion: 1, clientCapabilities: {} })).result);
      const opened = await proc.rpc('session/new', { cwd: fx.dir, mcpServers: [] });
      assert.equal(Boolean(opened.error), fallback);
      const resumed = await proc.rpc('session/resume', { sessionId: 'sess-1', cwd: fx.dir, mcpServers: [] });
      assert.equal(Boolean(resumed.error), fallback);
      const answer = await proc.rpc('session/prompt', { sessionId: 'sess-1', prompt: [{ type: 'text', text: 'test' }] });
      if (fallback) assert.ok(answer.error);
      else assert.equal(answer.result.stopReason, 'end_turn');
      const sent = JSON.parse(fs.readFileSync(fx.recordFile, 'utf8')).requests;
      assert.equal(sent.filter(r => r.method === 'session/prompt').length, fallback ? 0 : 1);
    } finally {
      await proc.close();
    }
  }
});

test('Gateway mode survives relocation and stays separate across owners and namespaces', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mode-scope-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { gatewayMode, saveGatewayMode } = require(path.join(pluginRoot, 'gateway-mode.js'));
  const env = { HOME: dir, XDG_CONFIG_HOME: dir, LOCALAPPDATA: dir };
  const install = (base, owner, ns) => path.join(dir, base, 'owners', owner, 'cindy-brain', '_ns', ns, 'cindy-antigravity-acp');
  const before = install('before', 'alice', 'local');
  const after = install('after', 'alice', 'local');
  assert.equal(saveGatewayMode('gateway', env, before).ok, true);
  assert.equal(gatewayMode(env, after), 'gateway');
  assert.equal(gatewayMode(env, path.join(after, '0.9.1')), 'gateway');
  assert.equal(gatewayMode(env, install('after', 'bob', 'local')), 'api');
  assert.equal(gatewayMode(env, install('after', 'alice', '_root')), 'api');
  assert.equal(gatewayMode(env, install('after', 'alice', 'team')), 'api');
  assert.equal(saveGatewayMode('api', env, after).ok, true);
  assert.equal(gatewayMode(env, before), 'api');
});

test('Gateway mode migrates the matching legacy file only and fails closed on corruption', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-mode-legacy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { gatewayMode, saveGatewayMode } = require(path.join(pluginRoot, 'gateway-mode.js'));
  const env = { HOME: dir, XDG_CONFIG_HOME: dir, LOCALAPPDATA: dir };
  const config = path.dirname(require(path.join(pluginRoot, 'resolve-agy.js')).configFilePath({ env }));
  fs.mkdirSync(config, { recursive: true });
  const install = path.join(dir, 'owners', 'alice', 'cindy-brain', '_ns', '_root', 'cindy-antigravity-acp');
  const legacy = path.join(config, 'auth-mode-' + createHash('sha256').update(install).digest('hex').slice(0, 24));
  fs.writeFileSync(legacy, 'broken');
  assert.equal(gatewayMode(env, install), 'invalid');
  fs.writeFileSync(legacy, 'gateway');
  assert.equal(gatewayMode(env, install), 'gateway');
  assert.equal(fs.existsSync(legacy), false);
  assert.equal(gatewayMode(env, path.join(dir, 'moved', path.relative(dir, install))), 'gateway');
  assert.equal(saveGatewayMode('api', env, install).ok, true);
  fs.writeFileSync(legacy, 'gateway');
  assert.equal(gatewayMode(env, install), 'api');
});
