import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../model-probe/main.js', import.meta.url), 'utf8');

function createHarness({
  locale = 'zh-CN',
  models = [],
  taskCaps = { hiddenTasks: true, remoteRoutes: true },
  runStatuses = ['completed'],
  runError = null,
} = {}) {
  let hostHandler = null;
  const sent = [];
  const storage = new Map();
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
    localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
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

  const receive = hostHandler;
  hostHandler = msg => receive(msg.tool === 'test_model_connection'
    ? { ...msg, args: { requestId: 'panel-request-id-' + msg.callId, ...msg.args } }
    : msg);

  async function invoke(tool, args = {}) {
    sent.length = 0;
    await hostHandler({ type: 'tool-call', callId: 'call-1', tool, args });
    assert.equal(sent.length, 1);
    return sent[0];
  }

  return { invoke, cindy, taskCalls, tasks: cindy.tasks, hostHandler, sent, context };
}

test('list_models filters visible models by query and providerId', async () => {
  const harness = createHarness({
    models: [
      { id: 'minimax-m2.7', name: 'MiniMax M2.7', providerId: 'api-tr', providerName: 'Token Rhythm', logoKind: 'tokenrhythm', icon: 'minimax', agent: 'pi', visible: true },
      { id: 'kimi-k2.6', name: 'Kimi K2.6', providerId: 'api-tr', providerName: 'Token Rhythm', agent: 'pi', visible: false },
      { id: 'gpt-5.4', name: 'GPT-5.4', providerId: 'openai', providerName: 'OpenAI', agent: 'codex', visible: true },
    ],
  });

  const visibleOnly = await harness.invoke('list_models', { providerId: 'api-tr' });
  assert.equal(visibleOnly.ok, true);
  assert.deepEqual(visibleOnly.result.models.map((m) => m.modelId), ['minimax-m2.7']);

  assert.equal(visibleOnly.result.models[0].logoKind, 'tokenrhythm');
  assert.equal(visibleOnly.result.models[0].brand, 'minimax');

  const withHidden = await harness.invoke('list_models', { providerId: 'api-tr', includeHidden: true, query: 'kimi' });
  assert.equal(withHidden.ok, true);
  assert.deepEqual(withHidden.result.models.map((m) => m.modelId), ['kimi-k2.6']);
});

test('all providers use a single isolated hidden turn without inheriting the chat', async () => {
  const harness = createHarness({
    locale: 'en',
    runStatuses: ['running', 'completed'],
  });

  const reply = await harness.invoke('test_model_connection', {
    providerId: 'openai', modelId: 'gpt-5.4', agent: 'codex', effort: 'high',
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.result.status, 'ok');
  assert.equal(reply.result.method, 'hidden-task');
  assert.equal(harness.taskCalls.create.length, 1);
  assert.equal(harness.taskCalls.create[0].hidden, true);
  assert.equal(harness.taskCalls.create[0].callId, undefined);
  assert.equal(harness.taskCalls.send[0].text, 'Reply with OK only.');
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
    providerId: 'anthropic', modelId: 'claude-opus-4', agent: 'claude-code', agentDeviceId: 'dev-mac-1',
  });
  assert.equal(reply.ok, true);
  assert.equal(reply.result.status, 'unsupported');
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

test('translates recognized task errors without disclosing provider output', async () => {
  const h = createHarness({ runStatuses: ['failed'], runError: { code: 'AUTH_INVALID', message: 'private.invalid' } });
  const reply = await h.invoke(tool, remote);
  assert.equal(reply.result.status, 'error');
  assert.match(reply.result.detail, /鉴权/);
  assert.doesNotMatch(JSON.stringify(reply), /private\.invalid/);
  assert.equal(h.taskCalls.send.length, 1);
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

test('allows retrying the same model immediately after cancellation while the previous task is still archiving', async () => {
  const h = createHarness({ locale: 'en' });
  let createCount = 0;
  let releaseOldArchive;
  let oldArchiveStarted;
  const oldArchiveReady = new Promise(resolve => { oldArchiveStarted = resolve; });
  const oldArchiveGate = new Promise(resolve => { releaseOldArchive = resolve; });
  const routes = new Map();
  h.tasks.create = async args => {
    h.taskCalls.create.push(args);
    const taskId = 'task-' + (++createCount);
    routes.set(taskId, args.route);
    return { taskId, revision: 1, hidden: true, resolvedConfig: args.route };
  };
  h.tasks.send = async args => {
    h.taskCalls.send.push(args);
    return { runId: 'run-' + args.taskId, taskId: args.taskId, acceptedConfig: routes.get(args.taskId) };
  };
  h.tasks.getRun = async args => {
    h.taskCalls.getRun.push(args);
    const taskId = args.runId.replace('run-', '');
    if (taskId === 'task-1') return new Promise(() => {});
    return { runId: args.runId, taskId, acceptedConfig: routes.get(taskId), status: 'completed' };
  };
  h.tasks.archive = async args => {
    h.taskCalls.archive.push(args);
    if (args.taskId === 'task-1') {
      oldArchiveStarted();
      await oldArchiveGate;
    }
  };

  const first = h.hostHandler({ type: 'tool-call', callId: 'first', tool, args: remote });
  await new Promise(resolve => setTimeout(resolve, 10));
  await h.hostHandler({ type: 'tool-cancel', callId: 'first' });
  await oldArchiveReady;

  const second = h.hostHandler({ type: 'tool-call', callId: 'second', tool, args: remote });
  await second;
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].callId, 'second');
  assert.equal(h.sent[0].ok, true);
  assert.equal(h.sent[0].result.status, 'ok');

  releaseOldArchive();
  await first;
  assert.equal(h.sent.length, 1);
  assert.deepEqual(h.taskCalls.archive.map(call => call.taskId).sort(), ['task-1', 'task-2']);
});

test('allows concurrent probes for distinct effort or fast variants while blocking exact duplicates', async () => {
  let releaseFirst;
  let firstStarted;
  const firstReady = new Promise(resolve => { firstStarted = resolve; });
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  let calls = 0;
  const h = createHarness({ locale: 'en' });
  const create = h.tasks.create;
  h.tasks.create = async args => {
    if (++calls === 1) {
      firstStarted();
      await firstGate;
    }
    return create(args);
  };
  const base = { providerId: 'custom-1', modelId: 'gpt-5', agent: 'codex', effort: 'low', fast: false };
  const variant = { ...base, effort: 'high' };

  const p1 = h.hostHandler({ type: 'tool-call', callId: 'c1', tool, args: base });
  await firstReady;
  await h.hostHandler({ type: 'tool-call', callId: 'c-dup', tool, args: base });
  await h.hostHandler({ type: 'tool-call', callId: 'c2', tool, args: variant });
  releaseFirst();
  await p1;

  const byCall = new Map(h.sent.map(item => [item.callId, item.result.status]));
  assert.equal(byCall.get('c1'), 'ok');
  assert.equal(byCall.get('c2'), 'ok');
  assert.equal(byCall.get('c-dup'), 'error');
});

test('popover exposes only read-only discovery to the model', () => {
  const manifest = JSON.parse(readFileSync(new URL('../model-probe/ghost.json', import.meta.url)));
  const { host, ui } = manifest.mcpApps;
  assert.equal(host.contributions.length, 1);
  const [entry] = host.contributions;
  assert.equal(entry.position, 'statusbar.trailing');
  assert.equal(entry.presentation, 'popover');
  assert.equal(host.views.find(view => view.id === entry.view).resourceUri, ui.resources[0].uri);
  assert.deepEqual(ui.tools.list_models.visibility, ['model', 'app']);
  for (const name of [tool, 'cancel_model_connection']) assert.deepEqual(ui.tools[name].visibility, ['app']);
  assert.deepEqual(manifest.agent, { tasks: true, hiddenTasks: true });
  assert.doesNotMatch(source, /runtime\.host|directProbe|model-picker\.row-action/);
});

test('the panel can stop its own run without a host cancellation event', async () => {
  const h = createHarness();
  const polling = Promise.withResolvers();
  h.tasks.getRun = () => { polling.resolve(); return new Promise(() => {}); };
  const send = (callId, tool, args) => h.hostHandler({ type:'tool-call', callId, tool, args });
  const pending = send('one', tool, remote);
  await polling.promise;
  await send('other', 'cancel_model_connection', { requestId: 'panel-request-id-other' });
  assert.equal(h.sent[0].result.cancelled, false);
  await send('stop', 'cancel_model_connection', { requestId: 'panel-request-id-one' });
  await pending;
  assert.equal(h.sent.at(-1).result.status, 'cancelled');
  assert.equal(h.taskCalls.cancel.length, 1);
  assert.equal(h.taskCalls.archive.length, 1);
});

test('a remote catalogue remembers only the same source, provider, engine and model', async () => {
  const h = createHarness();
  const urls = [];
  h.context.fetch = async url => {
    urls.push(url);
    return { ok: true, json: async () => ({
      ok: true, agentDeviceId: url.includes('?') ? 'device-1' : null,
      models: [{ id: 'sample', providerId: 'anthropic', agent: 'claude-code' }],
    }) };
  };
  await h.invoke(tool, remote);
  assert.equal((await h.invoke('list_models')).result.models[0].recent, undefined);
  const result = (await h.invoke('list_models', { agentDeviceId:'device-1' })).result;
  assert.equal(result.models[0].recent, true);
  assert.equal(result.models[0].agentDeviceId, 'device-1');
  assert.equal(urls.at(-1), '/agent-models?agent_device_id=device-1');
  assert.equal(h.taskCalls.send.length, 1);
});

test('invalid request and blank remote identifiers cannot fall back to local', async () => {
  const h = createHarness();
  for (const override of [{requestId:''}, {agentDeviceId:'  '}, {agent:'unknown'}]) {
    assert.equal((await h.invoke(tool, {...remote, ...override})).result.status, 'error');
  }
  assert.equal(h.taskCalls.create.length, 0);
});

test('toolbar title follows the UI locale without reading the catalogue or sending anything', async () => {
  const h = createHarness();
  const labels = [];
  h.cindy.ui = {
    hasConsumers: () => true,
    async updateContribution(id, build) { labels.push([id, build().title]); },
  };
  await h.hostHandler({ type:'ui-consumers' });
  assert.deepEqual(labels, [['test-model-connection', '测试连接']]);
  assert.equal(h.taskCalls.create.length, 0);
});

test('never cancels a foreign run on a mismatched send receipt', async () => {
  const h = createHarness();
  h.tasks.send = async () => ({ runId:'other-run', taskId:'other-task' });
  h.tasks.listRuns = async () => ({ items:[{runId:'own-run', status:'running'}] });
  assert.equal((await h.invoke(tool, remote)).result.status, 'error');
  assert.equal(h.taskCalls.cancel[0].runId, 'own-run');
  assert.equal(h.taskCalls.archive[0].taskId, 'task-1');
});

// Run the production page module with only the SDK and DOM boundary replaced.
async function openPanel(catalog, options = {}) {
  const html = readFileSync(new URL('../model-probe/ui.html', import.meta.url), 'utf8');
  const script = html.split('<script type="module">')[1].split('</script>')[0];
  const calls = [];
  const elements = new Map();
  class Element {
    children = [];
    value = '';
    style = {};
    attributes = {};
    setAttribute(key, value) { this.attributes[key] = String(value); }
    append(...items) { this.children.push(...items); }
    prepend(item) { this.children.unshift(item); }
    replaceChildren(...items) { this.children = items; }
    querySelector() { return null; }
    contains(node) { return node === this || this.children.some(child => child?.contains?.(node)); }
    showModal() { this.open = true; }
    close() { this.open = false; }
  }
  const get = id => {
    if (id.startsWith('logo-') && !html.includes('id="' + id + '"')) return null;
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const models = catalog ?? ['A','B','C'].map(modelId => ({
    providerId:'p', modelId, agent:'pi', brand:'sample', modelName:modelId,
  }));
  let dispatch = () => ({ status:'ok', latencyMs:10 });
  const sdk = {
    async connect() {},
    getHostContext: () => ({ locale:'en' }),
    async callServerTool({ name, arguments:args }) {
      calls.push({ name, args });
      const result = name === 'list_models'
        ? (options.onList ? options.onList(args) : { ok:true, models })
        : await dispatch(name,args);
      return { content:[{type:'text', text:JSON.stringify(result)}] };
    }
  };
  const listeners = new Map();
  const page = vm.createContext({
    App: class { constructor() { return sdk; } },
    document: { documentElement:get('root'), getElementById:get, createElement:()=>new Element(), createElementNS:()=>new Element() },
    window: { addEventListener(type, fn) { listeners.set(type, [...(listeners.get(type) || []), fn]); } },
    crypto:globalThis.crypto, AbortController, Uint8Array,
  });
  await vm.runInContext('(async () => {' + script.replace(/^import .*$/m,'') + '})()', page);
  return { get, sdk, calls, listeners, respond: fn => { dispatch = fn; } };
}

test('panel only tests the confirmed filter and stops the queue on an ambiguous receipt', async () => {
  const {get, calls, respond} = await openPanel();
  assert.deepEqual(calls.map(c => c.name), ['list_models']);
  get('query').value = 'B';
  get('query').oninput();
  get('batch').onclick();
  assert.equal(get('question').textContent, 'Test 1 model?');
  get('back').onclick();
  assert.equal(calls.length, 1);
  get('batch').onclick();
  get('start').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].args.modelId, 'B');
  get('query').value = '';
  get('query').oninput();
  respond(() => { throw Error('transport lost'); });
  get('batch').onclick();
  get('start').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.slice(2).map(c => c.name), [tool, 'cancel_model_connection']);
});

test('panel queues sequentially and sends cancellation for the same request when hidden', async () => {
  const {get, calls, respond, sdk} = await openPanel();
  const run = Promise.withResolvers();
  respond((name) => {
    if (name === tool) return run.promise;
    run.resolve({status:'cancelled'});
    return {cancelled:true};
  });
  get('batch').onclick();
  get('start').onclick();
  assert.equal(calls.length, 2);
  sdk.getHostContext = () => ({locale:'zh-CN', cindy:{window:{visible:false}}});
  sdk.onhostcontextchanged();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(c => c.name), ['list_models',tool,'cancel_model_connection']);
  assert.equal(calls[1].args.requestId, calls[2].args.requestId);
});

test('picker uses the connection mark independently of model filters and preserves the exact target', async () => {
  const common = { providerId:'api-tr', providerName:'Token Rhythm', logoKind:'tokenrhythm', agent:'pi', effort:'high' };
  const {get, calls} = await openPanel([
    { ...common, modelId:'kimi-k2.6', modelName:'Kimi K2.6', brand:'moonshot' },
    { ...common, modelId:'glm-5.2', modelName:'GLM 5.2', brand:'zai' },
  ]);
  get('providers').children[1].onclick();
  assert.equal(get('providers').children[1].children[0].attributes['data-logo'], 'tokenrhythm');
  assert.equal(get('brands').children[2].children[0].attributes['data-logo'], 'zai');
  get('brands').children[2].onclick();
  const [row] = get('list').children;
  assert.equal(get('list').children.length, 1);
  assert.equal(row.children[0].attributes['data-logo'], 'tokenrhythm');
  assert.equal(row.children[1].children[1].textContent, 'glm-5.2');
  assert.match(row.children[1].title, /pi.*high/);
  assert.equal(calls.length, 1);
  await row.children.at(-1).onclick();
  assert.equal(calls[1].args.providerId, 'api-tr');
  assert.equal(calls[1].args.effort, 'high');
  assert.equal(calls[1].args.modelId, 'glm-5.2');
});

test('ambiguous model routes retain visible engine labels and unknown marks fall back safely', async () => {
  const model = { providerId:'custom', providerName:'Custom', modelId:'demo', brand:'constructor' };
  const {get} = await openPanel([{ ...model, agent:'pi' }, { ...model, agent:'codex' }]);
  get('providers').children[1].onclick();
  const [a,b] = get('list').children;
  assert.equal(a.children[0].textContent, 'C');
  assert.match(a.children[1].children[1].textContent, /pi/);
  assert.match(b.children[1].children[1].textContent, /codex/);
});

test('equivalent brand aliases share one filter without merging model targets', async () => {
  const {get, calls} = await openPanel([
    {providerId:'a', modelId:'gpt-6.3-astra', agent:'codex', brand:'gpt'},
    {providerId:'b', modelId:'custom-model', agent:'pi', brand:'mark-openai'},
    {providerId:'c', modelId:'another-model', agent:'pi', brand:'moonshot'},
  ]);
  assert.equal(get('brands').children.length, 3);
  get('brands').children[1].onclick();
  const rows = get('list').children;
  assert.equal(rows.length, 2);
  await rows[1].children.at(-1).onclick();
  assert.equal(calls[1].args.providerId, 'b');
  assert.equal(calls[1].args.modelId, 'custom-model');
});

test('connection logos resolve hashed IDs, custom groups, and spectrum marks without leaking bucket brands', async () => {
  const {get} = await openPanel([
    { providerId:'token-rhythm', providerName:'Token Rhythm', modelId:'seed-2.1-pro', agent:'pi', brand:'custom:tokenrhythm' },
    { providerId:'coding-plan', providerName:'Coding Plan', modelId:'qwen3.7-plus', agent:'pi', brand:'china' },
    { providerId:'coding-plan', providerName:'Coding Plan', modelId:'kimi-k2.5', agent:'pi', brand:'custom:aliyun-bailian-coding' },
    { providerId:'mimo-api', providerName:'MiMo API', modelId:'mimo-v2.6-pro', agent:'pi', brand:'china' },
    { providerId:'moonshot-kimi-code-1cdfdfcd', providerName:'Kimi Code', modelId:'k3.1-pro', agent:'pi', brand:'china' },
    { providerId:'iflytek-astron-maas', providerName:'iFLYTEK', modelId:'spark-x2.6', agent:'pi', brand:'custom:iflytek-maas' },
    { providerId:'byok-3250dde4', providerName:'OpenAI-Codex', logoKind:'openai-spectrum', modelId:'byok-openai-codex/gpt-6-luna', agent:'codex', brand:'openai-spectrum' },
    { providerId:'xd', providerName:'Cindy AI', logoKind:'xd', modelId:'tencent/hy4', agent:'codex', brand:'xd' },
    { providerId:'xd', providerName:'Cindy AI', logoKind:'xd', modelId:'meta/muse-ember-1.1', agent:'codex', brand:'xd' },
    { providerId:'xd', providerName:'Cindy AI', logoKind:'xd', modelId:'auto', agent:'codex', brand:'xd' },
  ]);
  const railLogos = get('providers').children.slice(1).map(btn => btn.children[0].attributes['data-logo']);
  assert.deepEqual(railLogos, ['tokenrhythm', 'alibaba', 'xiaomimimo', 'moonshot', 'iflytek-maas', 'openai-spectrum', 'xd']);
  const brandLogos = get('brands').children.slice(1).map(btn => btn.children[0].attributes['data-logo']);
  assert.deepEqual(brandLogos, ['volcengine', 'alibaba', 'moonshot', 'xiaomimimo', 'iflytek-maas', 'openai', 'tencentcloud', 'meta']);
});

test('custom device switcher opens themed menu, switches device, and closes cleanly', async () => {
  const {get, calls, listeners} = await openPanel(null, {
    onList: args => args.agentDeviceId
      ? { ok:true, models:[{ providerId:'openai', providerName:'OpenAI', modelId:'gpt-6', modelName:'GPT-6', agent:'codex', agentDeviceId:args.agentDeviceId, brand:'gpt' }] }
      : {
          ok:true,
          supportsRemoteRoutes:true,
          locations:[{ agentDeviceId:'dev-remote', name:'MacBook Pro' }],
          models:[{ providerId:'openai', providerName:'OpenAI', modelId:'gpt-6', modelName:'GPT-6', agent:'codex', brand:'gpt' }],
        },
  });
  assert.equal(get('deviceWrap').hidden, false);
  assert.equal(get('locationMenu').hidden, true);
  get('locationBtn').onclick();
  assert.equal(get('locationMenu').hidden, false);
  assert.equal(get('locationMenu').children.length, 2);
  get('locationMenu').children[1].onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(get('locationMenu').hidden, true);
  assert.equal(calls.at(-1).args.agentDeviceId, 'dev-remote');
  assert.equal(get('deviceName').textContent, 'MacBook Pro');
  get('locationBtn').onclick();
  assert.equal(get('locationMenu').hidden, false);
  listeners.get('keydown')[0]({ key:'Escape' });
  assert.equal(get('locationMenu').hidden, true);
});

test('group shared sources separately and keep the exact target across selection and testing', async () => {
  const { get, calls } = await openPanel([], {
    onList: ({ agentDeviceId }) => ({
      ok: true, supportsRemoteRoutes: true,
      locations: [{ name: 'Same', agentDeviceId: 'share:1' }, { name: 'Same', agentDeviceId: 'remote' }],
      models: [{ providerId: 'sample', modelId: 'model', agent: 'pi', agentDeviceId }],
    }),
  });
  get('locationBtn').onclick();
  const [devices, shared] = get('locationMenu').children;
  assert.equal(devices.children[0].textContent, 'Devices');
  assert.equal(devices.children.length, 3);
  assert.equal(shared.children[0].textContent, 'Shared sources');
  assert.equal(shared.children.length, 2);
  assert.equal(devices.children[2].children[0].attributes.class, 'screen');
  assert.equal(shared.children[1].children[0].attributes.class, 'shared');
  shared.children[1].onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.at(-1).name, 'list_models');
  assert.equal(calls.at(-1).args.agentDeviceId, 'share:1');
  assert.equal(get('sourceIcon').children[0].attributes.class, 'shared');
  get('list').children[0].children.at(-1).onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.at(-1).name, tool);
  assert.equal(calls.at(-1).args.agentDeviceId, 'share:1');
  get('locationBtn').onclick();
  get('locationMenu').children[0].children[1].onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.at(-1).args.agentDeviceId, undefined);
  assert.equal(get('sourceIcon').children[0].attributes.class, 'screen');
});
