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
  const taskCalls = { create: [], send: [], getRun: [], cancel: [], archive: [] };
  let pollIndex = 0;
  let route;

  const json = (value) => ({ ok: true, status: 200, json: async () => structuredClone(value) });
  const cindy = {
    onHostMessage(fn) {
      hostHandler = fn;
    },
    async send(msg) {
      sent.push(msg);
    },
    fetch() { throw new Error('Use the page fetch for app routes'); },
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
        route = args.route;
        return { taskId: 'task-1', revision: 1, hidden: true, resolvedConfig: route };
      },
      async send(args) {
        taskCalls.send.push(args);
        return { runId: 'run-1', taskId: args.taskId, acceptedConfig: route };
      },
      async getRun(args) {
        taskCalls.getRun.push(args);
        const status = runStatuses[Math.min(pollIndex++, runStatuses.length - 1)];
        return { runId: args.runId, taskId: 'task-1', acceptedConfig: route, status, ...(runError ? { error: runError } : {}) };
      },
      async archive(args) {
        taskCalls.archive.push(args);
      },
      async listRuns() { return { items: [] }; },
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
    AbortController, AbortSignal, clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, ms === 45000 ? ms : 1),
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

  return { invoke, hostCalls, taskCalls, tasks: cindy.tasks, hostHandler, sent, context };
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
  assert.equal(harness.taskCalls.create[0].callId, 'call-1');
  assert.equal(harness.taskCalls.create[0].isolatedWorkspace, true);
  assert.deepEqual({ ...harness.taskCalls.create[0].route }, {
    providerId: 'openai',
    model: 'gpt-5.4',
    agentKind: 'codex',
    fastMode: false,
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

const remote = { providerId: 'anthropic', agent: 'claude-code', modelId: 'sample', agentDeviceId: 'device-1' };
const tool = 'test_model_connection';

test('hidden capability is mandatory and a remote catalogue cannot silently become local', async () => {
  for (const taskCaps of [{ remoteRoutes: true }, null]) {
    const h = createHarness({ taskCaps });
    assert.equal((await h.invoke(tool, remote)).result.status, 'unsupported');
    assert.equal(h.taskCalls.create.length, 0);
    assert.equal((await h.invoke('list_models', remote)).result.ok, false);
  }
});

test('never repeats a rejected, ambiguous or malformed direct request as a task', async () => {
  for (const directProbe of [
    () => ({ isError: true, errorCode: 'PERMISSION_DENIED' }),
    () => ({ ok: true }), () => null, () => { throw new Error('private.invalid'); },
    () => ({ ok: false, supported: true, latencyMs: 3, detail: 'private.invalid' }),
  ]) {
    const h = createHarness({ directProbe });
    const reply = await h.invoke(tool, { ...remote, agentDeviceId: undefined });
    assert.equal(reply.result.status, 'error');
    assert.doesNotMatch(JSON.stringify(reply), /private\.invalid/);
    assert.equal(h.taskCalls.create.length, 0);
  }
});

test('does not send after cancellation during create, and archives the late task', async () => {
  const h = createHarness();
  const create = h.tasks.create;
  h.tasks.create = async args => {
    await h.hostHandler({ type: 'tool-cancel', callId: 'late' });
    return create(args);
  };
  await h.hostHandler({ type: 'tool-call', callId: 'late', args: remote, tool });
  assert.equal(h.sent.length, 0);
  assert.equal(h.taskCalls.send.length, 0);
  assert.equal(h.taskCalls.archive.length, 1);
});

test('cancels a late send receipt and waits for the task to become idle', async () => {
  const h = createHarness();
  const send = h.tasks.send;
  h.tasks.send = async args => {
    await h.hostHandler({ type: 'tool-cancel', callId: 'late' });
    return send(args);
  };
  let attempts = 0;
  const archive = h.tasks.archive;
  h.tasks.archive = async args => {
    if (++attempts === 1) throw Object.assign(new Error(), { code: 'TASK_BUSY' });
    return archive(args);
  };
  await h.hostHandler({ type: 'tool-call', callId: 'late', args: remote, tool });
  assert.equal(h.taskCalls.cancel[0].runId, 'run-1');
  assert.equal(attempts, 2);
  assert.equal(h.taskCalls.archive[0].taskId, 'task-1');
  assert.equal(h.sent.length, 0);
});

test('recovers an uncertain send by listing runs without dispatching again', async () => {
  const h = createHarness();
  h.tasks.send = async () => { throw new Error('private.invalid'); };
  h.tasks.listRuns = async () => ({ items: [{ status: 'running', runId: 'lost' }] });
  const reply = await h.invoke(tool, remote);
  assert.equal(reply.result.status, 'error');
  assert.doesNotMatch(JSON.stringify(reply), /private\.invalid/);
  assert.equal(h.taskCalls.cancel[0].runId, 'lost');
  assert.equal(h.taskCalls.archive.length, 1);
});

test('deadline interrupts stalled polling and cleans up, including when getRun throws', async () => {
  for (const timeout of [true, false]) {
    const h = createHarness();
    h.context.setTimeout = fn => setTimeout(fn, 5);
    h.tasks.getRun = async () => {
      if (timeout) return new Promise(() => {});
      throw new Error('private.invalid');
    };
    const reply = await h.invoke(tool, remote);
    assert.equal(reply.result.status, 'error');
    if (timeout) assert.equal(reply.result.code, 'TIMEOUT');
    assert.doesNotMatch(JSON.stringify(reply), /private\.invalid/);
    assert.equal(h.taskCalls.cancel.length, 1);
    assert.equal(h.taskCalls.archive.length, 1);
  }
});

test('refuses routing drift or visible create receipts before sending', async () => {
  for (const overrides of [{ hidden: false }, { resolvedConfig: { ...remote, model: 'different' } }]) {
    const h = createHarness();
    const create = h.tasks.create;
    h.tasks.create = async args => ({ ...await create(args), ...overrides });
    assert.equal((await h.invoke(tool, remote)).result.status, 'error');
    assert.equal(h.taskCalls.send.length, 0);
    assert.equal(h.taskCalls.archive.length, 1);
  }
});

test('reports archive failure separately from the completed connection check', async () => {
  const h = createHarness({ locale: 'en' });
  h.tasks.archive = async () => { throw new Error('private.invalid'); };
  const reply = await h.invoke(tool, remote);
  assert.equal(reply.result.status, 'ok');
  assert.equal(reply.result.method, 'hidden-task');
  assert.ok(Number.isFinite(reply.result.latencyMs));
  assert.match(reply.result.detail, /could not be archived/);
  assert.doesNotMatch(JSON.stringify(reply), /private[.]invalid/);
  assert.equal(h.taskCalls.send.length, 1);
});

test('preserves the model timeout even if archiving fails', async () => {
  const h = createHarness({ locale: 'en' });
  h.context.setTimeout = fn => setTimeout(fn, 5);
  h.tasks.getRun = async () => new Promise(() => {});
  h.tasks.archive = async () => { throw new Error('private.invalid'); };
  const reply = await h.invoke(tool, remote);
  assert.equal(reply.result.status, 'error');
  assert.equal(reply.result.code, 'TIMEOUT');
  assert.match(reply.result.detail, /Timed out.*could not be archived/s);
  assert.doesNotMatch(JSON.stringify(reply), /private[.]invalid/);
  assert.equal(h.taskCalls.cancel.length, 1);
});
