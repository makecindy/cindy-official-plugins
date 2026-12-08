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

async function startPage(dispatch) {
  let inbox, status;
  const storage = new Map();
  const ctx = vm.createContext({
    cindy: {
      onHostMessage(fn) { inbox = fn; },
      send(msg) { status = msg.result; },
      node: { async request({ method, params }) {
        if (method === 'config_status') return { ok: true, result: { ok: true } };
        return { ok: true, result: await dispatch(params.event) };
      } },
    },
    HookPoller: class { start() {} invalidate() {} refresh() {} },
    BroadcastChannel: class {},
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    setTimeout: () => 1, clearTimeout() {},
    document: { createElement: () => ({}), head: { appendChild(script) {
      if (script.src !== '/poller.js') vm.runInContext(fs.readFileSync(path.join(plugin, script.src.slice(1)), 'utf8'), ctx);
      script.onload();
    } } },
  });
  vm.runInContext(fs.readFileSync(path.join(plugin, 'main.js'), 'utf8'), ctx);
  const read = async () => { await inbox({ type: 'tool-call', tool: 'hooks_status' }); return status; };
  const push = (seq, name, data) => inbox({ type: 'event', seq, name, data: { sessionId: 'A', ...data } });
  await read();
  return { read, push, storage };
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
