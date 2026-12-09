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

test('a failing task command leaves the next registered command eligible for the same packet', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-isolation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'hooks.json');
  const command = script => ({ type: 'command', command: process.execPath, args: ['-e', script] });
  fs.writeFileSync(configPath, JSON.stringify({ hooks: { TaskStateChanged: [{ hooks: [
    command('process.exitCode = 1'),
    command("const fs = require('node:fs'); fs.writeFileSync('received', fs.readFileSync(0))"),
  ] }] } }));
  const event = { v: 1, hook_event_name: 'TaskStateChanged', kind: 'snapshot',
    session_id: 'peer::work', turnId: '1', state: 'running', revision: 1 };
  const request = { jsonrpc: '2.0', id: 1, method: 'dispatch', params: { configPath, event } };
  const response = execFileSync(process.execPath, [path.join(plugin, 'node/worker.cjs')], {
    input: JSON.stringify(request) + '\n', encoding: 'utf8', windowsHide: true, timeout: 20000,
  });
  const { result } = JSON.parse(response);
  assert.equal(result.code, 'HOOK_FAILED');
  assert.equal(result.delivered, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'received'), 'utf8')), event);
});

async function startPage(dispatch, hostCall) {
  let inbox, status, channel;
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
        return { ok: true, result: await dispatch(params.event) };
      } },
    },
    HookPoller: class { start() {} invalidate() {} refresh() {} },
    BroadcastChannel: class {
      constructor() { channel = this; }
      postMessage() {}
    },
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    setTimeout: () => 1, clearTimeout() {},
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
  return { read, push, storage, refresh };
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
