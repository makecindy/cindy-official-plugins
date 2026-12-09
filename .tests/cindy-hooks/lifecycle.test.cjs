'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { execFileSync, spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { setImmediate: tick, setTimeout: delay } = require('node:timers/promises');

const plugin = path.resolve(__dirname, '../../cindy-hooks');
const start = 100000;

async function openPage({ storage = new Map(), request, configPath = '', runtime = {}, ids = ['A'] } = {}) {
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
        if (method === 'dispatch') packets.push(params.event);
        if (request) return {ok: true, result: await request(method, params)};
        if (method === 'config_status') return {ok: true, result: {ok: true, configPath}};
        if (method === 'counter_open') return {ok: true, result: {
          ok: true, producerId: 'unit', revisionHigh: Number(params.revisionHigh), selectionSeq: Number(params.selectionSeq),
          receiverSessions: [],
        }};
        return {ok: true, result: {ok: true, delivered: 1}};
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
  async function settled() {
    await tick();
    if (!request) return;
    const deadline = Date.now() + 30000;
    while (!vm.runInContext('poller && !poller.inFlight && !sending && !outbox.length', ctx)) {
      assert.ok(Date.now() < deadline, 'page did not finish polling and delivering');
      await delay(10);
    }
  }
  await settled();
  async function push(name, data) {
    await receive({type: 'event', seq: ++nextSeq, name, data});
    await settled();
  }
  const task = () => packets.filter(p => p.hook_event_name === 'TaskStateChanged' && p.session_id === 'A');
  return {
    select: sessionId => push('did-session-switched', {sessionId}),
    notify: (phase, changedAtMs, fields = {}, sessionId = 'A') => push('did-task-state-changed', {sessionId,
      state: {changedAtMs, activity: {phase, startedAtMs: start, turnGeneration: 4, ...fields}}}),
    async sample(fields) { Object.assign(runtime, fields); await panel.onmessage({data: {type: 'refresh'}}); await settled(); },
    task, changes: () => task().filter(p => p.kind === 'change').map(p => p.change),
    stopPolling: () => vm.runInContext('poller.stop()', ctx),
    async retry() {
      const next = [...timers.entries()].sort((a, b) => a[1].ms - b[1].ms)[0];
      assert.ok(next, 'a repair is scheduled');
      timers.delete(next[0]); next[1].fn(); await settled();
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
  const worker = openWorker(t, dir);
  const page = await openPage({configPath, request: worker.request, ids: ['A', 'B']});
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
function openWorker(t, dir) {
  const bridge = path.join(dir, 'worker-bridge.cjs');
  fs.writeFileSync(bridge, `
    const {spawn} = require('node:child_process');
    const path = require('node:path');
    global.__CINDY_NODE__ = {spawnEntry(entry, args) {
      return spawn(process.execPath, [path.join(process.env.PLUGIN_UNDER_TEST, entry), ...args], {windowsHide: true});
    }};
  `);
  const worker = spawn(process.execPath, ['--require', bridge, path.join(plugin, 'node/worker.cjs')], {
    windowsHide: true, env: { ...process.env, USERPROFILE: dir, HOME: dir, LOCALAPPDATA: dir, XDG_STATE_HOME: dir,
      PLUGIN_UNDER_TEST: plugin, NODE_OPTIONS: fs.existsSync(path.join(dir, 'trace.cjs'))
        ? '--require "' + path.join(dir, 'trace.cjs').replaceAll('\\', '/') + '"' : '' },
  });
  let id = 0;
  const pending = new Map();
  createInterface({input: worker.stdout}).on('line', line => {
    const response = JSON.parse(line);
    pending.get(response.id)?.resolve(response.result);
    pending.delete(response.id);
  });
  const closed = once(worker, 'close').then(() => {
    for (const {reject} of pending.values()) reject(new Error('worker exited before replying'));
    pending.clear();
  });
  function stop() { worker.stdin.end(); return closed; }
  t.after(stop);
  return {stop, request(method, params) {
    return new Promise((resolve, reject) => {
      pending.set(++id, {resolve, reject});
      worker.stdin.write(JSON.stringify({id, method, params}) + '\n');
    });
  }};
}

for (const legacy of [true, false]) {
  for (const sampleFirst of [true, false]) {
    test((legacy ? 'published v1' : 'bundled receiver') + ' resumes trusted counts and handles ' +
      (sampleFirst ? 'snapshot-first' : 'notification-first') + ' starts', async t => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-upgrade-'));
      t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
      const stateDir = process.platform === 'darwin' ? path.join(dir, 'Library', 'Application Support', 'Cindy-Hooks')
        : path.join(dir, process.platform === 'win32' ? 'Cindy-Hooks' : 'cindy-hooks');
      fs.mkdirSync(stateDir, {recursive: true});
      const stateFile = path.join(stateDir, legacy ? 'receiver-state.json' : 'state.json');
      let receiver = path.join(plugin, 'node/receive.cjs'), configPath = '';
      if (legacy) {
        fs.cpSync(path.join(__dirname, 'fixtures/published-v1'), path.join(dir, 'example'), {recursive: true});
        receiver = path.join(dir, 'example/receiver.mjs');
        const registration = [{hooks: [{type: 'command', command: process.execPath,
          args: ['./example/receiver.mjs', '${stateFile}']}]}];
        configPath = path.join(dir, 'hooks.json');
        fs.writeFileSync(configPath, JSON.stringify({hooks: {
          TaskStateChanged: registration, SelectedSessionChanged: registration,
        }}));
      }
      const traceFile = path.join(dir, 'receipts.jsonl');
      // Observe the v1 program's actual decision, including a deduplicated null action.
      fs.writeFileSync(path.join(dir, 'trace.cjs'), `
        if (require('node:path').basename(process.argv[1]) === 'receiver.mjs') {
          const log = console.log;
          console.log = line => {
            require('node:fs').appendFileSync(${JSON.stringify(traceFile)}, line + '\\n');
            log(line);
          };
        }
      `);
      const oldId = new Date(start).toISOString();
      const seed = {v: 1, hook_event_name: 'SelectedSessionChanged', kind: 'snapshot',
        session_id: 'A', revision: 80, selectionSeq: 40, turnId: oldId, state: 'running'};
      const deliver = packet => execFileSync(process.execPath, [receiver, stateFile], {
        input: JSON.stringify(packet), encoding: 'utf8', windowsHide: true,
      });
      deliver(seed);
      const complete = { ...seed, hook_event_name: 'TaskStateChanged', kind: 'change',
        revision: 81, state: 'completed', change: 'complete' };
      delete complete.selectionSeq;
      const before = deliver(complete);
      if (legacy) assert.equal(JSON.parse(before).action, 'complete');
      const view = () => {
        const disk = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        const row = new Map(disk.sessions).get('A');
        return {revision: row.revision, selection: disk.selectionSeq, foreground: disk.selectedSessionId,
          state: legacy ? row.view.state : row.state, turn: legacy ? row.view.turnId : row.turnId};
      };
      const actions = [];
      const runtime = {started_at: undefined}; // Only generation 4 is known at upgrade time.
      const storage = new Map([['local-turn-cursors-v1', JSON.stringify([['A', {
        lastTurn: {id: '4', gen: 4, start: null}, confirmed: {id:'4', state:'running'}, highGen: 4,
      }]])]]);
      async function boot(web) {
        const worker = openWorker(t, dir);
        const page = await openPage({configPath, runtime, storage: web, request: async (method, params) => {
          const result = await worker.request(method, params);
          if (method === 'dispatch' && result.delivered && params.event.kind === 'change') actions.push(params.event.change);
          return result;
        }});
        return {worker, page};
      }
      let {worker, page} = await boot(storage);
      await page.select('A');
      let current = view();
      assert.deepEqual([current.state, current.turn], ['completed', oldId]);
      assert.ok(current.revision > 81 && current.selection > 40);
      await worker.stop();
      ({worker, page} = await boot(new Map())); // New worker and empty WebView; only disk survives.
      await page.select('A');
      await page.sample({started_at: oldId});
      await page.notify('completed', start + 100);
      const restored = view();
      assert.deepEqual([restored.state, restored.turn], ['completed', oldId]);
      assert.ok(restored.revision > current.revision && restored.selection > current.selection);
      assert.deepEqual(actions, []);
      const newStart = start + 1000;
      const next = {started_at: new Date(newStart).toISOString(), turn_generation: 5};
      if (sampleFirst) await page.sample(next);
      await page.notify('running', newStart + 10, {turnGeneration: 5, startedAtMs: newStart});
      if (!sampleFirst) await page.sample(next);
      assert.deepEqual(actions, ['start']);
      assert.deepEqual([view().foreground, view().state], ['A', 'running']);
      if (legacy) {
        const receipts = fs.readFileSync(traceFile, 'utf8').trim().split('\n').map(JSON.parse);
        assert.deepEqual(receipts.map(r => r.action).filter(Boolean), sampleFirst ? [] : ['start']);
      }
      await worker.stop();
    });
  }
}
