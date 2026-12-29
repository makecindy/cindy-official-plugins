'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { setImmediate: nextTurn } = require('node:timers/promises');
const plugin = path.resolve(__dirname, '../../cindy-hooks');

function invokeWorker(dir, method, params) {
  const stdout = execFileSync(process.execPath, [path.join(plugin, 'node/worker.cjs')], {
    input: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}) + '\n',
    env: { ...process.env, HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir, XDG_STATE_HOME: dir },
    encoding: 'utf8', windowsHide: true, timeout: 20000,
  });
  return JSON.parse(stdout).result;
}

test('reopening the worker resumes independent counters and prevents dispatch by a superseded producer', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-counts-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const { stateFilename } = require('../../cindy-hooks/node/paths.cjs');
  const file = await stateFilename(true, {home: dir, env: {LOCALAPPDATA: dir, XDG_STATE_HOME: dir}});
  const row = {revision: 75, state: 'completed', turnId: 'turn-a', needsSnapshot: false};
  fs.writeFileSync(file, JSON.stringify({
    selectionSeq: 33, selectionStatus: 'selected', selectedSessionId: 'A', view: row, sessions: [['A', row]],
  }));
  const configPath = path.join(dir, 'hooks.json');
  const hook = {type: 'command', command: process.execPath, args: ['-e',
    "require('node:fs').writeFileSync('received', require('node:fs').readFileSync(0))"]};
  fs.writeFileSync(configPath, JSON.stringify({hooks: {SelectedSessionChanged: [{hooks: [hook]}]}}));
  const open = (revisionHigh, selectionSeq) => invokeWorker(dir, 'counter_open', {configPath, revisionHigh, selectionSeq});
  const first = open(4, 55);
  assert.deepEqual([first.ok, first.revisionHigh, first.selectionSeq], [true, 75, 55]);
  const damagedReceiver = Buffer.from('{"sessions":');
  fs.writeFileSync(file, damagedReceiver);
  const next = open(null, null);
  assert.deepEqual([next.ok, next.revisionHigh, next.selectionSeq], [true, 75, 55]);
  assert.notEqual(first.producerId, next.producerId);
  const event = {v: 1, kind: 'snapshot', hook_event_name: 'SelectedSessionChanged', session_id: 'B',
    turnId: 'turn-b', state: 'running', revision: 76, selectionSeq: 56};
  const send = producerId => invokeWorker(dir, 'dispatch', {producerId, event, configPath});
  assert.equal(send(first.producerId).code, 'COUNTER_PRODUCER_STALE');
  assert.equal(fs.existsSync(path.join(dir, 'received')), false);
  assert.deepEqual(send(next.producerId), {ok: true, delivered: 1});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'received'))), event);
  const last = open(null, null);
  assert.deepEqual([last.ok, last.revisionHigh, last.selectionSeq], [true, 76, 56]);
  assert.deepEqual(fs.readFileSync(file), damagedReceiver, 'independent commands leave built-in state for snapshot repair');
  const ledger = path.join(path.dirname(file), 'producer-counters.json');
  const damaged = '{"selectionSeq":';
  fs.writeFileSync(ledger, damaged);
  assert.equal(open(null, null).code, 'COUNTER_CORRUPT');
  assert.equal(fs.readFileSync(ledger, 'utf8'), damaged);
  fs.unlinkSync(ledger);
  assert.equal(open(null, null).code, 'COUNTER_RECEIVER_CORRUPT');
  assert.equal(fs.existsSync(ledger), false);
  assert.deepEqual(fs.readFileSync(file), damagedReceiver);
});

test('omitted and null command arguments both dispatch without arguments', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-empty-args-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'hooks.json');
  const event = { v: 1, hook_event_name: 'TaskStateChanged', kind: 'snapshot',
    session_id: 'task', revision: 1, turnId: '1', state: 'running' };
  for (const optional of [{}, { args: null }]) {
    // sort consumes stdin before exiting on both Windows and POSIX.
    const hook = { type: 'command', command: 'sort', ...optional };
    fs.writeFileSync(configPath, JSON.stringify({ hooks: { TaskStateChanged: [{ hooks: [hook] }] } }));
    const open = invokeWorker(dir, 'counter_open', {configPath, revisionHigh: null, selectionSeq: null});
    assert.equal(open.ok, true, open.code);
    const result = invokeWorker(dir, 'dispatch', {configPath, event, producerId: open.producerId});
    assert.deepEqual(result, { ok: true, delivered: 1 });
  }
});

test('a failing task command leaves the next registered command eligible for the same packet', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-isolation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'hooks.json');
  const command = script => ({ type: 'command', command: process.execPath, args: ['-e', script] });
  const registrations = [{ hooks: [
    command('process.exitCode = 1'),
    command("const fs = require('node:fs'); fs.writeFileSync('received', fs.readFileSync(0))"),
  ] }];
  fs.writeFileSync(configPath, JSON.stringify({ hooks: {
    TaskStateChanged: registrations, SelectedSessionChanged: registrations,
  } }));
  const event = { v: 1, hook_event_name: 'TaskStateChanged', kind: 'snapshot',
    session_id: 'peer::work', turnId: '1', state: 'running', revision: 1 };
  const counters = invokeWorker(dir, 'counter_open', {configPath, revisionHigh: null, selectionSeq: null});
  assert.equal(counters.ok, true, counters.code);
  const params = {configPath, event, producerId: counters.producerId};
  const result = invokeWorker(dir, 'dispatch', params);
  assert.equal(result.code, 'HOOK_FAILED');
  assert.equal(result.delivered, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'received'), 'utf8')), event);
  const selected = { ...event, hook_event_name: 'SelectedSessionChanged', selectionSeq: 1 };
  const { failedSelections, selectionCommands, ...selectionReceipt } =
    invokeWorker(dir, 'dispatch', { ...params, event: selected });
  assert.equal(failedSelections.length, 1);
  assert.equal(selectionCommands.length, 2);
  assert.ok(selectionCommands.includes(failedSelections[0]));
  assert.match(failedSelections[0], /^[a-f0-9]{64}$/);
  assert.deepEqual(selectionReceipt, {
    ok: false, code: 'HOOK_FAILED', failed: 1, delivered: 1, legacySelectionUncertain: true,
  });
});

async function startPage(dispatch, hostCall) {
  let inbox, status, channel, sample;
  const timers = new Set();
  const storage = new Map();
  const ctx = vm.createContext({
    cindy: {
      onHostMessage(fn) { inbox = fn; },
      send(msg) { status = msg.result; },
      host: { async call(_server, name, args) {
        return { content: [{ type: 'text', text: JSON.stringify(hostCall(name, args)) }] };
      } },
      node: { async request({ method, params }) {
        if (method === 'config_status') return { ok: true, result: { ok: true } };
        if (method === 'counter_open') return { ok: true, result: {
          ok: true, producerId: 'unit', revisionHigh: 0, selectionSeq: 0, receiverSessions: [], source: 'new',
        } };
        return { ok: true, result: await dispatch(params.event, params.audience) };
      } },
    },
    HookPoller: class { constructor(options) { sample = options.onSample; } start() {} invalidate() {} refresh() {} },
    BroadcastChannel: class {
      constructor() { channel = this; }
      postMessage() {}
    },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
    document: { createElement: () => ({}), head: { appendChild(script) {
      if (script.src !== '/poller.js' || hostCall) {
        vm.runInContext(fs.readFileSync(path.join(plugin, script.src.slice(1)), 'utf8'), ctx);
      }
      script.onload();
    } } },
  });
  vm.runInContext(fs.readFileSync(path.join(plugin, 'main.js'), 'utf8'), ctx);
  const read = async () => { await inbox({ type: 'tool-call', tool: 'hooks_status' }); return status; };
  const push = (seq, name, data) => inbox({ type: 'event', seq, name, data: { sessionId: 'A', ...data } });
  await read();
  const refresh = () => channel.onmessage({ data: { type: 'refresh' } });
  return { read, push, storage, refresh, sample, fireTimer() {
    const [fn] = timers;
    if (fn) { timers.delete(fn); fn(); }
  } };
}

test('repeated command failures preserve pending engine events and later task changes', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const seen = [];
  const { read, push } = await startPage(async packet => {
    seen.push(packet);
    if (packet.hook_event_name === 'TaskStateChanged') {
      await gate;
      return { ok: false, code: 'HOOK_FAILED', failed: 1, delivered: packet.revision === 1 ? 0 : 1 };
    }
    return { ok: true, delivered: packet.kind === 'observation' ? 1 : 0 };
  });
  const phase = (seq, value) => push(seq, 'did-task-state-changed', {
    state: { changedAtMs: seq, activity: { phase: value, turnGeneration: 1 } },
  });
  await phase(1, 'running');
  await push(2, 'did-thinking-start', { blockId: 'b' });
  await phase(3, 'completed');
  await push(4, 'did-thinking-end', { blockId: 'b' });
  release();
  await nextTurn();
  const status = await read();
  assert.deepEqual(seen.filter(p => p.kind === 'observation').map(p => p.seq), [1, 2, 3, 4]);
  assert.deepEqual(seen.filter(p => p.hook_event_name === 'TaskStateChanged').map(p => p.state), ['running', 'completed']);
  assert.equal(status.pending, 0);
  assert.equal(status.droppedObservations, 0);
  assert.equal(status.delivered, 5);
});

test('a failing selection command does not retain obsolete foreground IDs on every switch', async () => {
  const { push, storage } = await startPage(packet =>
    packet.hook_event_name === 'SelectedSessionChanged' && packet.session_id
      ? { ok: false, code: 'HOOK_FAILED', failed: 1, delivered: 1 }
      : { ok: true, delivered: 0 });
  for (let seq = 1; seq <= 3; seq++) {
    await push(seq, 'did-session-switched', { sessionId: 'task-' + seq });
  }
  await nextTurn();
  assert.deepEqual(JSON.parse(storage.get('v1-foreground:')).map(([id]) => id), ['task-3']);
});

test('partial command failures reconcile both subscribers from current snapshots', async () => {
  const selection = [null, null], taskA = [null, null], actions = [[], []];
  let broken = false;
  const page = await startPage(packet => {
    const isSwitch = packet.hook_event_name === 'SelectedSessionChanged';
    const isTask = packet.hook_event_name === 'TaskStateChanged' && packet.session_id === 'A';
    const failed = broken && ((isSwitch && packet.session_id === 'B') || (isTask && packet.change === 'complete'));
    for (let i = 0; i < (failed ? 1 : 2); i++) {
      if (isSwitch) selection[i] = packet.session_id;
      if (isTask) taskA[i] = packet.state;
      if (packet.kind === 'change') actions[i].push(packet.change);
    }
    return failed ? { ok: false, code: 'HOOK_FAILED', delivered: 1, failed: 1 } : { ok: true, delivered: 2 };
  });
  const phase = (seq, value) => page.push(seq, 'did-task-state-changed', {
    state: { changedAtMs: seq, activity: { phase: value, turnGeneration: 1 } },
  });
  await page.push(1, 'did-session-switched', { sessionId: 'A' });
  await phase(2, 'running');
  await nextTurn();
  broken = true;
  await page.push(3, 'did-session-switched', { sessionId: 'B' });
  await phase(4, 'completed');
  await nextTurn();
  assert.deepEqual(selection, ['B', 'A']);
  assert.deepEqual(taskA, ['completed', 'running']);
  broken = false;
  page.sample('A', { state: 'completed' }, { generation: 1 });
  await nextTurn();
  assert.deepEqual(selection, ['B', 'B']);
  assert.deepEqual(taskA, ['completed', 'completed']);
  assert.deepEqual(actions, [['complete'], []]);
});

test('lost action receipt repairs only the latest selection and task snapshots', async () => {
  const packets = [];
  const page = await startPage(packet => {
    packets.push(packet);
    if (packet.change === 'complete') throw Error('LOST_RECEIPT');
    return { ok: true, delivered: 1 };
  });
  const phase = (seq, value) => page.push(seq, 'did-task-state-changed', {
    state: { changedAtMs: seq, activity: { phase: value, turnGeneration: 1 } },
  });
  await phase(1, 'running');
  await page.push(2, 'did-session-switched', { sessionId: 'A' });
  await phase(3, 'completed');
  await nextTurn();
  const count = packets.length;
  await page.push(4, 'did-session-switched', { sessionId: 'B' });
  await page.push(5, 'did-session-switched', { sessionId: 'C' });
  page.fireTimer();
  await nextTurn();
  const recovery = packets.slice(count);
  assert.deepEqual(recovery.filter(p => p.hook_event_name === 'SelectedSessionChanged').map(p => p.session_id), ['C']);
  assert.ok(recovery.some(p => p.session_id === 'A' && p.state === 'completed'));
  assert.ok(recovery.every(p => p.kind === 'snapshot'));
  assert.equal(packets.filter(p => p.change === 'complete').length, 1);
});

test('a native gap following a partially accepted legacy switch withdraws both possible foregrounds', async () => {
  const retracted = [];
  const page = await startPage((packet, audience) => {
    if (packet.hook_event_name === 'SelectedSessionChanged' && packet.session_id === 'B') {
      return { ok: false, code: 'HOOK_FAILED', delivered: 1, failed: 1, legacySelectionUncertain: true };
    }
    if (audience === 'legacy-foreground') retracted.push([packet.session_id, packet.state]);
    return { ok: true, delivered: 1 };
  });
  await page.push(1, 'did-session-switched', { sessionId: 'A' });
  await page.push(2, 'did-session-switched', { sessionId: 'B' });
  await nextTurn();
  await page.push(4, 'did-thinking-start', {});
  await nextTurn();
  assert.deepEqual(retracted, [['A', 'unknown'], ['B', 'unknown']]);
});

async function startSelectedTurn() {
  const start = Date.UTC(2020, 0, 1);
  const runtime = { ok: true, session_id: 'A', phase: 'running', source: 'live',
    started_at: new Date(start).toISOString(), turn_generation: 1 };
  const packets = [];
  const page = await startPage(packet => {
    packets.push(packet);
    return { ok: true, delivered: 1 };
  }, name => {
    if (name === 'list_history_devices') return { ok: true, devices: [
      { deviceId: 'local', local: true, available: true },
    ] };
    if (name === 'list_sessions') return { ok: true, sessions: [{ id: 'A', status: 'active' }] };
    assert.equal(name, 'get_session_runtime');
    return runtime;
  });
  let seq = 1;
  await nextTurn();
  await page.push(seq, 'did-session-switched', {});
  await nextTurn();
  const selected = packets.find(p => p.hook_event_name === 'SelectedSessionChanged' && p.session_id === 'A');
  assert.equal(selected.state, 'running');
  const task = () => packets.filter(p => p.hook_event_name === 'TaskStateChanged' && p.session_id === 'A');
  const changes = () => task().filter(p => p.kind === 'change').map(p => p.change);
  async function sample(fields) {
    Object.assign(runtime, fields);
    const before = task().length;
    await page.refresh();
    await nextTurn();
    assert.ok(task().slice(before).every(p => p.kind === 'snapshot'));
  }
  async function notify(phase, fields = {}, changedAtMs = start + seq) {
    await page.push(++seq, 'did-task-state-changed', {
      state: { changedAtMs, activity: { phase, startedAtMs: start, ...fields } },
    });
    await nextTurn();
  }
  return { start, initialId: selected.turnId, task, changes, sample, notify };
}

for (const sampleFirst of [false, true]) {
  test(`same-turn waits and resumes dispatch once when ${sampleFirst ? 'the sample' : 'the notification'} arrives first`, async () => {
    const { initialId, task, changes, sample, notify } = await startSelectedTurn();
    for (const [phase, interactionKind, expectedState] of [
      ['needs-interaction', 'ask_user_question', 'waiting_answer'], ['running', null, 'running'],
      ['needs-interaction', 'permission', 'waiting_authorization'], ['running', null, 'running'],
    ]) {
      const fields = { phase, interaction_kind: interactionKind };
      if (sampleFirst) await sample(fields);
      await notify(phase, { interactionKind });
      const count = task().length;
      await sample(fields);
      await notify(phase, { interactionKind });
      assert.equal(task().length, count);
      assert.equal(task().at(-1).state, expectedState);
    }
    assert.deepEqual(changes(), ['wait_answer', 'resume', 'wait_authorization', 'resume']);
    assert.ok(task().every(p => p.turnId === initialId));
    const revisions = task().map(p => p.revision);
    assert.ok(revisions.slice(1).every((r, i) => r === revisions[i] + 1));
  });
}

test('a sampled new turn during a wait dispatches start and ignores the previous turn ending late', async () => {
  const { start, initialId, task, changes, sample, notify } = await startSelectedTurn();
  await notify('needs-interaction', { interactionKind: 'ask_user_question' });
  const nextStart = start + 1000;
  await sample({ turn_generation: 2, started_at: new Date(nextStart).toISOString() });
  const newId = task().at(-1).turnId;
  assert.notEqual(newId, initialId);
  const count = task().length;
  await notify('completed', { startedAtMs: start, turnGeneration: 1 }, nextStart + 1);
  assert.equal(task().length, count);
  await notify('running', { startedAtMs: nextStart }, nextStart + 2);
  await notify('running', { startedAtMs: nextStart }, nextStart + 3);
  assert.equal(task().at(-1).turnId, newId);
  assert.deepEqual(changes(), ['wait_answer', 'start']);
});

test('a host generation reset and subsequent growth keep every turn ID distinct', async () => {
  const { start, initialId, task, changes, sample, notify } = await startSelectedTurn();
  const ids = [initialId];
  for (const generation of [2, 1, 2, 3]) {
    const startedAtMs = start + ids.length * 1000;
    await sample({ turn_generation: generation, started_at: new Date(startedAtMs).toISOString() });
    const sampledId = task().at(-1).turnId;
    assert.ok(!ids.includes(sampledId), 'reused ID at host generation ' + generation);
    await notify('running', { startedAtMs }, startedAtMs + 1);
    assert.equal(task().at(-1).turnId, sampledId);
    await notify('completed', { startedAtMs }, startedAtMs + 2);
    assert.equal(task().at(-1).turnId, sampledId);
    ids.push(sampledId);
  }
  assert.deepEqual(changes(), Array(4).fill(['start', 'complete']).flat());
});

test('builtin receiver updates state in-process without host childSpawn', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-builtin-inproc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manifest = JSON.parse(fs.readFileSync(path.join(plugin, 'ghost.json'), 'utf8'));
  assert.equal(manifest.node.childSpawn, undefined);
  assert.equal(manifest.node.entries, undefined);

  const open = invokeWorker(dir, 'counter_open', { configPath: '', revisionHigh: null, selectionSeq: null });
  assert.equal(open.ok, true, open.code);

  const selected = {
    v: 1, hook_event_name: 'SelectedSessionChanged', kind: 'snapshot',
    session_id: 's1', revision: 1, turnId: '1', state: 'running', selectionSeq: 1,
  };
  const updated = {
    v: 1, hook_event_name: 'TaskStateChanged', kind: 'change', change: 'complete',
    session_id: 's1', revision: 2, turnId: '1', state: 'completed',
  };
  const toolEvent = {
    v: 1, hook_event_name: 'HarnessEvent', kind: 'observation',
    session_id: 's1', seq: 42, hostEvent: 'did-tool-execution', event: 'tool_use',
    metadata: { toolName: 'Bash', toolUseId: 'tu-1' },
  };
  for (const event of [selected, updated, toolEvent]) {
    const res = invokeWorker(dir, 'dispatch', { configPath: '', producerId: open.producerId, event });
    assert.deepEqual(res, { ok: true, delivered: 1 });
  }

  const { stateFilename } = require('../../cindy-hooks/node/paths.cjs');
  const file = await stateFilename(true, { home: dir, env: { LOCALAPPDATA: dir, XDG_STATE_HOME: dir } });
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(state.selectedSessionId, 's1');
  assert.equal(state.selectionSeq, 1);
  assert.equal(state.view.state, 'completed');
  assert.equal(state.view.revision, 2);
  assert.deepEqual(state.lastHarnessEvent, toolEvent);

  fs.chmodSync(file, 0o400);
  try {
    const failed = invokeWorker(dir, 'dispatch', { configPath: '', producerId: open.producerId, event: toolEvent });
    assert.deepEqual(failed, { ok: false, code: 'HOOK_FAILED', failed: 1, delivered: 0 });
  } finally {
    fs.chmodSync(file, 0o600);
  }
});
