'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { setImmediate: tick } = require('node:timers/promises');

const plugin = path.resolve(__dirname, '../../cindy-hooks');
const start = 100000;

async function openPage({ storage = new Map(), dispatch, configPath = '', runtime = {}, ids = ['A'] } = {}) {
  let nextSeq = 0, receive, panel;
  const packets = [], timers = new Map();
  const api = (name, args) => {
    if (name === 'list_history_devices') return { ok: true, devices: [{ deviceId: 'local', local: true, available: true }] };
    if (name === 'list_sessions') return { ok: true, sessions: ids.map(id => ({ id, status: 'active' })) };
    assert.equal(name, 'get_session_runtime');
    return { ok: true, session_id: args.session_id, source: 'live', phase: 'running', turn_generation: 4,
      started_at: new Date(start).toISOString(), ...runtime };
  };
  const ctx = vm.createContext({
    cindy: {
      onHostMessage(fn) { receive = fn; }, send() {},
      host: { async call(_, name, args) { return { content: [{ type: 'text', text: JSON.stringify(api(name, args)) }] }; } },
      node: { async request({method, params}) {
        if (method === 'config_status') return {ok: true, result: {ok: true, configPath}};
        packets.push(params.event);
        return {ok: true, result: dispatch ? dispatch(params) : {ok: true, delivered: 1}};
      } },
    },
    BroadcastChannel: class { constructor() { panel = this; } postMessage() {} },
    fetch: async () => ({ok: true, json: async () => ({configPath})}),
    localStorage: {getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v)},
    setTimeout(fn, ms) { const id = Symbol(); timers.set(id, {fn, ms}); return id; },
    clearTimeout(id) { timers.delete(id); },
    document: {createElement: () => ({}), head: {appendChild(script) {
      vm.runInContext(fs.readFileSync(path.join(plugin, path.basename(script.src)), 'utf8'), ctx);
      script.onload();
    }}},
  });
  vm.runInContext(fs.readFileSync(path.join(plugin, 'main.js'), 'utf8'), ctx);
  await receive({type: 'tool-call', tool: 'hooks_status'});
  await tick();
  async function push(name, data) {
    await receive({type: 'event', seq: ++nextSeq, name, data});
    await tick();
  }
  const task = () => packets.filter(p => p.hook_event_name === 'TaskStateChanged' && p.session_id === 'A');
  return {
    select: sessionId => push('did-session-switched', {sessionId}),
    notify: (phase, changedAtMs, fields = {}, sessionId = 'A') => push('did-task-state-changed', {sessionId,
      state: {changedAtMs, activity: {phase, startedAtMs: start, turnGeneration: 4, ...fields}}}),
    async sample(fields) { Object.assign(runtime, fields); await panel.onmessage({data: {type: 'refresh'}}); await tick(); },
    task, changes: () => task().filter(p => p.kind === 'change').map(p => p.change),
    stopPolling: () => vm.runInContext('poller.stop()', ctx),
    async retry() {
      const next = [...timers.entries()].sort((a, b) => a[1].ms - b[1].ms)[0];
      assert.ok(next, 'a repair is scheduled');
      timers.delete(next[0]); next[1].fn(); await tick();
    },
  };
}

for (const [interactionKind, wait] of [['permission', 'wait_authorization'], ['ask_user_question', 'wait_answer']]) {
  test('a confirmed ' + interactionKind + ' wait resumes within the same turn despite a changed start time', async () => {
    const page = await openPage();
    await page.select('A');
    const turn = page.task().at(-1).turnId;
    await page.notify('needs-interaction', start + 10, {interactionKind});
    if (interactionKind === 'ask_user_question') await page.sample({started_at: new Date(start + 30).toISOString()});
    await page.notify('running', start + 40, {startedAtMs: start + 30});
    await page.notify('needs-interaction', start + 42, {interactionKind});
    await page.notify('running', start + 46, {startedAtMs: start + 44});
    await page.notify('completed', start + 50);
    await page.notify('running', start + 60, {startedAtMs: start + 30});
    assert.deepEqual(page.changes(), [wait, 'resume', wait, 'resume', 'complete']);
    assert.ok(page.task().every(p => p.turnId === turn));
  });
}

test('a higher generation survives clock rollback, delayed notifications and stale runtime samples', async () => {
  const page = await openPage();
  await page.select('A');
  await page.notify('completed', start + 10);
  const next = {turnGeneration: 5, startedAtMs: start - 5000};
  await page.notify('running', start - 4900, next);
  await page.notify('error', start - 4800, next);
  await page.notify('completed', start + 10);
  await page.sample({phase: 'completed'});
  assert.deepEqual(page.changes(), ['complete', 'start', 'fail']);
  assert.equal(page.task().at(-1).turnId, '5');
  assert.equal(page.task().at(-1).state, 'failed');
});

for (const [initial, interactionKind, end, action] of [
  ['needs-interaction', 'permission', 'running', 'resume'],
  ['needs-interaction', 'ask_user_question', 'running', 'resume'],
  ['running', null, 'completed', 'complete'],
]) {
  test('restarting after ' + (interactionKind || initial) + ' cannot replay a confirmed action', async () => {
    const storage = new Map(), observed = [];
    const runtime = {phase: initial, interaction_kind: interactionKind};
    for (let boot = 0; boot < 3; boot++) {
      if (boot === 2) runtime.phase = end;
      const page = await openPage({storage, runtime});
      // The last restart sees only a late event with the same timestamp.
      if (boot !== 1) await page.notify(initial, start + 400, {interactionKind});
      if (boot !== 2) await page.notify(end, start + 400, {interactionKind});
      observed.push(...page.changes());
      if (boot === 2) assert.equal(page.task().at(-1).state, end);
    }
    assert.deepEqual(observed, [action]);
  });
}

test('a failed foreground switch holds split background commands until the switch is repaired', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-display-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  fs.writeFileSync(path.join(dir, 'display.cjs'), `
    const fs = require('node:fs');
    const p = JSON.parse(fs.readFileSync(0, 'utf8'));
    const selected = p.hook_event_name === 'SelectedSessionChanged';
    const foreground = selected ? p.session_id : JSON.parse(fs.readFileSync('current', 'utf8'));
    if (selected && foreground === 'B' && fs.existsSync('fail-once')) {
      fs.unlinkSync('fail-once'); process.exitCode = 1;
    } else {
      if (selected) fs.writeFileSync('current', JSON.stringify(foreground));
      fs.appendFileSync('trace', JSON.stringify({foreground, event:p.hook_event_name, id:p.session_id,
        state:p.state, change:p.change}) + '\\n');
    }
  `);
  fs.writeFileSync(path.join(dir, 'current'), 'null');
  fs.writeFileSync(path.join(dir, 'fail-once'), '');
  const routes = Object.fromEntries(['SelectedSessionChanged', 'TaskStateChanged'].map(name => [
    name, [{hooks: [{type: 'command', selectionWithdrawal: true, command: process.execPath, args: ['display.cjs', name]}]}],
  ]));
  const configPath = path.join(dir, 'hooks.json');
  fs.writeFileSync(configPath, JSON.stringify({hooks: routes}));
  const dispatch = params => JSON.parse(execFileSync(process.execPath, [path.join(plugin, 'node/worker.cjs')], {
    input: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'dispatch', params}) + '\n',
    encoding: 'utf8', timeout: 20000, windowsHide: true,
  })).result;
  const page = await openPage({configPath, dispatch, ids: ['A', 'B']});
  await page.select('A');
  page.stopPolling();
  await page.notify('needs-interaction', start + 1, {interactionKind: 'permission'}, 'B');
  const rows = () => fs.readFileSync(path.join(dir, 'trace'), 'utf8').trimEnd().split('\n').map(JSON.parse);
  const offset = rows().length;
  await page.select('B');
  assert.equal(fs.readFileSync(path.join(dir, 'current'), 'utf8'), '"A"');
  await page.notify('completed', start + 2);
  await page.retry();
  const trace = rows().slice(offset);
  assert.equal(fs.readFileSync(path.join(dir, 'current'), 'utf8'), '"B"');
  assert.ok(!trace.some(r => r.foreground === 'A' && r.id === 'A' && r.state === 'completed'));
  assert.deepEqual(trace.filter(r => r.id === 'A' && r.change === 'complete').map(r => r.foreground), ['B']);
});
