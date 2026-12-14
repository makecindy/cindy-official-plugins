import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../model-probe/main.js', import.meta.url), 'utf8');

function createHarness({
  locale = 'zh-CN',
  models = [],
  directProbe = null,
  taskCaps = { hiddenTasks: true, remoteRoutes: true },
  runStatuses = ['completed'],
  runError = null,
} = {}) {
  let hostHandler = null;
  const sent = [];
  const hostCalls = [];
  const taskCalls = { create: [], send: [], getRun: [], cancel: [] };
  let pollIndex = 0;

  const json = (value) => ({ ok: true, status: 200, json: async () => structuredClone(value) });
  const cindy = {
    onHostMessage(fn) {
      hostHandler = fn;
    },
    async send(msg) {
      sent.push(msg);
    },
    async request(req) {
      if (req?.kind === 'app-context') return { context: { locale } };
      return null;
    },
    host: {
      async call(server, tool, args) {
        hostCalls.push({ server, tool, args });
        if (typeof directProbe === 'function') return directProbe(server, tool, args);
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ ok: false, errorCode: 'HOST_NOT_READY' }) }],
        };
      },
    },
    tasks: {
      async capabilities() {
        return taskCaps;
      },
      async create(args) {
        taskCalls.create.push(args);
        return { taskId: 'task-1', revision: 1 };
      },
      async send(args) {
        taskCalls.send.push(args);
        return { runId: 'run-1' };
      },
      async getRun(args) {
        taskCalls.getRun.push(args);
        const status = runStatuses[Math.min(pollIndex++, runStatuses.length - 1)];
        return { runId: args.runId, status, ...(runError ? { error: runError } : {}) };
      },
      async cancel(args) {
        taskCalls.cancel.push(args);
        return { ok: true };
      },
    },
  };

  const context = vm.createContext({
    cindy,
    crypto: webcrypto,
    console,
    Date,
    Set,
    setTimeout: (fn) => {
      fn();
      return 1;
    },
    clearTimeout() {},
    fetch: async (url) => {
      if (url === '/app-context') return json({ context: { locale } });
      if (url.startsWith('/agent-models')) {
        return json({ ok: true, models, supportsRemoteRoutes: true });
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });

  vm.runInContext(source, context, { filename: 'model-probe/main.js' });

  async function invoke(tool, args = {}) {
    sent.length = 0;
    await hostHandler({ type: 'tool-call', callId: 'call-1', tool, args });
    assert.equal(sent.length, 1);
    return sent[0];
  }

  return { invoke, hostCalls, taskCalls };
}

test('list_models filters visible models by query and providerId', async () => {
  const harness = createHarness({
    models: [
      { id: 'minimax-m2.7', name: 'MiniMax M2.7', providerId: 'api-tr', providerName: 'Token Rhythm', agent: 'pi', visible: true },
      { id: 'kimi-k2.6', name: 'Kimi K2.6', providerId: 'api-tr', providerName: 'Token Rhythm', agent: 'pi', visible: false },
      { id: 'gpt-5.4', name: 'GPT-5.4', providerId: 'openai', providerName: 'OpenAI', agent: 'codex', visible: true },
    ],
  });

  const visibleOnly = await harness.invoke('list_models', { providerId: 'api-tr' });
  assert.equal(visibleOnly.ok, true);
  assert.deepEqual(visibleOnly.result.models.map((m) => m.modelId), ['minimax-m2.7']);

  const withHidden = await harness.invoke('list_models', { providerId: 'api-tr', includeHidden: true, query: 'kimi' });
  assert.equal(withHidden.ok, true);
  assert.deepEqual(withHidden.result.models.map((m) => m.modelId), ['kimi-k2.6']);
});

test('test_model_connection uses fast direct host probe for local custom API models', async () => {
  const harness = createHarness({
    locale: 'zh-CN',
    directProbe: () => ({
      content: [{ type: 'text', text: JSON.stringify({ ok: true, supported: true, latencyMs: 286 }) }],
    }),
  });

  const reply = await harness.invoke('test_model_connection', {
    model: { providerId: 'api-tr', modelId: 'minimax-m2.7', agent: 'pi', modelName: 'MiniMax M2.7' },
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.result.status, 'ok');
  assert.equal(reply.result.method, 'direct-probe');
  assert.equal(reply.result.latencyMs, 286);
  assert.match(reply.result.summary, /286 ms/);
  assert.equal(harness.hostCalls.length, 1);
  assert.equal(harness.taskCalls.create.length, 0);
});

test('test_model_connection surfaces localized error details from direct probe failures', async () => {
  const harness = createHarness({
    locale: 'zh-CN',
    directProbe: () => ({
      content: [{
        type: 'text',
        text: JSON.stringify({ ok: false, supported: true, latencyMs: 410, code: 'MODEL_NOT_FOUND', status: 404 }),
      }],
    }),
  });

  const reply = await harness.invoke('test_model_connection', {
    providerId: 'api-tr',
    modelId: 'kimi-k2.6',
    agent: 'pi',
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.result.status, 'error');
  assert.equal(reply.result.code, 'MODEL_NOT_FOUND');
  assert.match(reply.result.detail, /未开通|不存在/);
});

test('test_model_connection falls back to hidden short task for subscription and remote models', async () => {
  const harness = createHarness({
    locale: 'en',
    directProbe: () => ({
      content: [{ type: 'text', text: JSON.stringify({ ok: false, supported: false, latencyMs: 0, code: 'UNSUPPORTED_PROVIDER' }) }],
    }),
    runStatuses: ['running', 'completed'],
  });

  const reply = await harness.invoke('test_model_connection', {
    model: { providerId: 'openai', modelId: 'gpt-5.4', agent: 'codex', effort: 'high' },
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.result.status, 'ok');
  assert.equal(reply.result.method, 'hidden-task');
  assert.equal(harness.taskCalls.create.length, 1);
  assert.equal(harness.taskCalls.create[0].hidden, true);
  assert.equal(harness.taskCalls.create[0].isolatedWorkspace, true);
  assert.deepEqual({ ...harness.taskCalls.create[0].route }, {
    providerId: 'openai',
    model: 'gpt-5.4',
    agent: 'codex',
    effort: 'high',
  });
});

test('test_model_connection refuses remote model without dropping agentDeviceId when host lacks remoteRoutes', async () => {
  const harness = createHarness({
    locale: 'zh-CN',
    taskCaps: { hiddenTasks: true, remoteRoutes: false },
  });

  const reply = await harness.invoke('test_model_connection', {
    model: { providerId: 'anthropic', modelId: 'claude-opus-4', agent: 'claude-code', agentDeviceId: 'dev-mac-1' },
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.result.status, 'unsupported');
  assert.equal(harness.hostCalls.length, 0);
  assert.equal(harness.taskCalls.create.length, 0);
});
