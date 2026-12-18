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
  let nextSeq = 0, receive, panel, status;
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
      onHostMessage(fn) { receive = fn; }, send(msg) { status = msg.result; },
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
  assert.ok(vm.runInContext('poller', ctx), 'poller did not start: ' + vm.runInContext('counterStatus.error', ctx));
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
    packets,
    async status() {
      await receive({type: 'tool-call', tool: 'hooks_status'});
      return status;
    },
    async fireTimers() {
      for (const [id, timer] of [...timers]) {
        if (timers.delete(id)) await timer.fn();
      }
      await settled();
    },
    select: sessionId => push('did-session-switched', {sessionId}),
    notify: (phase, changedAtMs, fields = {}, sessionId = 'A') => push('did-task-state-changed', {sessionId,
      state: {changedAtMs, activity: {phase, startedAtMs: start, turnGeneration: 4, ...fields}}}),
    async sample(fields) { Object.assign(runtime, fields); await panel.onmessage({data: {type: 'refresh'}}); await settled(); },
    async configure(target) {
      await panel.onmessage({data: {type: 'configure', interval: 15, configPath: target}});
      await settled();
    },
    async reload(fields = {}) { await panel.onmessage({data: {type: 'reload', ...fields}}); await settled(); },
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
function openWorker(t, dir, {hostExecutable, searchPath, systemAlias} = {}) {
  const bridge = path.join(dir, 'worker-bridge.cjs');
  fs.writeFileSync(bridge, `
    const {spawn} = require('node:child_process');
    const path = require('node:path');
    const node = process.execPath;
    if (process.env.TEST_UTILITY_EXECUTABLE) {
      Object.defineProperty(process, 'execPath', {value: process.env.TEST_UTILITY_EXECUTABLE});
      Object.defineProperty(process.versions, 'electron', {value: '37.0.0'});
      const cp = require('node:child_process');
      const fs = require('node:fs');
      cp.spawn = (file, args, options) => {
        if (args[0] === './example/receiver.mjs')
          fs.appendFileSync(path.join(process.env.HOME, 'receiver-launches'), JSON.stringify(file) + '\\n');
        return spawn(file, args, options);
      };
      if (process.env.TEST_SYSTEM_NODE_ALIAS) {
        const realpath = fs.promises.realpath.bind(fs.promises);
        fs.promises.realpath = (file, ...args) =>
          realpath(file === process.env.TEST_SYSTEM_NODE_ALIAS ? node : file, ...args);
      }
    }
    global.__CINDY_NODE__ = {spawnEntry(entry, args) {
      return spawn(node, [path.join(process.env.PLUGIN_UNDER_TEST, entry), ...args], {windowsHide: true});
    }};
  `);
  const worker = spawn(process.execPath, ['--require', bridge, path.join(plugin, 'node/worker.cjs')], {
    windowsHide: true, env: { ...process.env, USERPROFILE: dir, HOME: dir, LOCALAPPDATA: dir, XDG_STATE_HOME: dir,
      ...(searchPath === undefined ? {} : {PATH: searchPath}),
      TEST_UTILITY_EXECUTABLE: hostExecutable ?? '', TEST_SYSTEM_NODE_ALIAS: systemAlias ?? '',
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

for (const restore of ['state', 'ledger']) {
  test('a first upgrade with a damaged receiver observes until trusted ' + restore + ' is restored', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-first-upgrade-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    const { stateFilename } = require('../../cindy-hooks/node/paths.cjs');
    const file = await stateFilename(true, {home: dir, env: {LOCALAPPDATA: dir, XDG_STATE_HOME: dir}});
    const ledger = path.join(path.dirname(file), 'producer-counters.json');
    const oldTurn = new Date(start).toISOString();
    const row = {revision: 87, turnId: oldTurn, state: 'completed', needsSnapshot: false};
    const original = Buffer.from(JSON.stringify({
      selectionSeq: 91, selectedSessionId: 'A', selectionStatus: 'selected',
      view: row, sessions: [['A', row]],
    }));
    fs.writeFileSync(file, original);
    const worker = openWorker(t, dir);
    let savedLedger;
    if (restore === 'ledger') {
      const valid = await worker.request('counter_open', {configPath: '', revisionHigh: null, selectionSeq: null});
      assert.deepEqual([valid.ok, valid.revisionHigh, valid.selectionSeq], [true, 87, 91]);
      savedLedger = fs.readFileSync(ledger);
      fs.unlinkSync(ledger);
    }
    const damaged = Buffer.from('{"sessions":[["A",');
    fs.writeFileSync(file, damaged);
    const storage = new Map(restore === 'ledger' ? [['revision-high', '2'], ['selection-seq', '1']] : []);
    const ordering = () => ['revision-high', 'selection-seq', 'local-turn-cursors-v1'].map(k => storage.get(k));
    const initialOrdering = ordering();
    const configPath = path.join(dir, 'hooks.json'), trace = path.join(dir, 'events.jsonl');
    const registration = [{hooks: [{type: 'command', command: process.execPath, args: ['-e',
      "const f=require('node:fs'); f.appendFileSync('events.jsonl', f.readFileSync(0,'utf8')+'\\n')"]}]}];
    fs.writeFileSync(configPath, JSON.stringify({hooks: Object.fromEntries(
      ['TaskStateChanged', 'SelectedSessionChanged', 'HarnessEvent'].map(name => [name, registration])
    )}));
    const runtime = {phase: 'completed'};
    const boot = worker => openPage({configPath, runtime, storage, request: worker.request});
    let page = await boot(worker);
    await page.select('A');
    await page.notify('completed', start + 10);
    await page.sample({});
    const status = await page.status();
    assert.deepEqual([status.taskCount, status.selected, status.state], [1, 'A', 'completed']);
    assert.equal(status.counterStatus.source, 'observation-only');
    assert.equal(status.counterStatus.error, 'COUNTER_RECEIVER_CORRUPT');
    assert.ok(status.observed > 0);
    assert.equal(page.packets.length, 0);
    assert.equal(fs.existsSync(trace), false);
    assert.equal(fs.existsSync(ledger), false);
    assert.deepEqual(fs.readFileSync(file), damaged);
    const marker = file + '.pre-ledger-corrupt';
    assert.deepEqual(fs.readFileSync(marker), damaged);
    assert.deepEqual(ordering(), initialOrdering);

    // Removing damaged state between boots must not reinitialize counters for old consumers.
    await worker.stop();
    fs.unlinkSync(file);
    page = await boot(openWorker(t, dir));
    await page.select('A');
    await page.notify('completed', start + 10);
    assert.equal((await page.status()).counterStatus.source, 'observation-only');
    assert.deepEqual(ordering(), initialOrdering);
    assert.equal(page.packets.length, 0);
    assert.equal(fs.existsSync(trace), false);
    assert.equal(fs.existsSync(ledger), false);
    assert.deepEqual(fs.readFileSync(marker), damaged);

    // Web seeds cannot fill in an ordering stream missing from the disk evidence.
    for (const [revision, selection] of [[0, 0], [87, 0], [0, 91]]) {
      const candidate = restore === 'ledger'
        ? { ...JSON.parse(savedLedger), revisionHigh: revision, selectionSeq: selection }
        : { selectionSeq: selection, selectedSessionId: null, selectionStatus: 'unknown',
          view: { state: 'unknown', turnId: null }, sessions: revision ? [['A', row]] : [] };
      const target = restore === 'ledger' ? ledger : file;
      const bytes = JSON.stringify(candidate);
      fs.writeFileSync(target, bytes);
      await page.reload({confirmRestoredState: true});
      assert.equal((await page.status()).counterStatus.source, 'observation-only', String([revision, selection]));
      assert.deepEqual(ordering(), initialOrdering);
      assert.equal(page.packets.length, 0);
      assert.equal(fs.existsSync(trace), false);
      assert.equal(fs.readFileSync(target, 'utf8'), bytes);
      assert.deepEqual(fs.readFileSync(marker), damaged);
    }

    if (restore === 'state') {
      fs.writeFileSync(file, original);
      await page.sample({});
      await page.reload(); // A generic Reload request has no recovery confirmation.
      assert.equal((await page.status()).counterStatus.source, 'observation-only');
      assert.equal(page.packets.length, 0);
      assert.equal(fs.existsSync(trace), false);
      assert.equal(fs.existsSync(ledger), false);
      await page.reload({confirmRestoredState: true});
    } else {
      fs.writeFileSync(ledger, savedLedger);
      await page.fireTimers(); // No user interaction for automatic recovery.
    }
    const deadline = Date.now() + 15000;
    while (!page.task().some(p => p.state === 'completed') || !fs.existsSync(trace)) {
      assert.ok(Date.now() < deadline, 'recovery did not publish a fresh task snapshot');
      await delay(20);
    }
    await page.sample({});
    assert.ok(page.packets.every(p => p.kind === 'snapshot'), 'quarantined events must never reach dispatch');
    await page.notify('completed', start + 10);
    const receipts = () => fs.readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse);
    const recovered = receipts();
    assert.ok(recovered.some(p => p.hook_event_name === 'SelectedSessionChanged' && p.session_id === 'A'));
    assert.ok(recovered.filter(p => p.kind !== 'observation').every(p =>
      p.kind === 'snapshot' && (p.revision === undefined || p.revision > 87) &&
      (p.selectionSeq === undefined || p.selectionSeq > 91)));
    const later = {turnGeneration: 5, startedAtMs: start + 1000};
    await page.notify('running', start + 1001, later);
    await page.notify('running', start + 1001, later);
    assert.deepEqual(receipts().filter(p => p.kind === 'change').map(p => p.change), ['start']);
    assert.deepEqual(fs.readFileSync(marker), damaged);
  });
}

function installV1(dir) {
  fs.cpSync(path.join(__dirname, 'fixtures/published-v1'), path.join(dir, 'example'), {recursive: true});
  const command = {type: 'command', command: process.execPath, args: ['./example/receiver.mjs', '${stateFile}']};
  const configPath = path.join(dir, 'hooks.json');
  function register(task, selected) {
    fs.writeFileSync(configPath, JSON.stringify({hooks: {
      TaskStateChanged: [{hooks: task}], SelectedSessionChanged: [{hooks: selected}],
    }}));
  }
  register([command], [command]);
  return {command, configPath, register, receiver: path.join(dir, 'example/receiver.mjs')};
}

function traceV1(dir) {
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
  return () => fs.existsSync(traceFile) ? fs.readFileSync(traceFile, 'utf8').trim().split('\n').map(JSON.parse) : [];
}

function seedCompleted(receiver, file, turnId = new Date(start).toISOString()) {
  const seed = {v: 1, hook_event_name: 'SelectedSessionChanged', kind: 'snapshot',
    session_id: 'A', revision: 80, selectionSeq: 40, turnId, state: 'running'};
  const {selectionSeq, ...task} = seed;
  const complete = {...task, hook_event_name: 'TaskStateChanged', kind: 'change',
    revision: 81, state: 'completed', change: 'complete'};
  const send = packet => execFileSync(process.execPath, [receiver, file], {
    input: JSON.stringify(packet), encoding: 'utf8', windowsHide: true,
  });
  send(seed);
  return send(complete);
}

for (const mode of ['published v1', 'bundled receiver', 'published v1 with a damaged unused receiver']) {
  const scoped = mode === 'published v1 with a damaged unused receiver';
  const legacy = mode !== 'bundled receiver';
  for (const sampleFirst of [true, false]) {
    test(mode + ' resumes trusted counts and handles ' +
      (sampleFirst ? 'snapshot-first' : 'notification-first') + ' starts', async t => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-upgrade-'));
      t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
      const stateDir = process.platform === 'darwin' ? path.join(dir, 'Library', 'Application Support', 'Cindy-Hooks')
        : path.join(dir, process.platform === 'win32' ? 'Cindy-Hooks' : 'cindy-hooks');
      fs.mkdirSync(stateDir, {recursive: true});
      const stateFile = path.join(stateDir, legacy ? 'receiver-state.json' : 'state.json');
      let receiver = path.join(plugin, 'node/receive.cjs'), configPath = '';
      if (legacy) {
        ({receiver, configPath} = installV1(dir));
      }
      const receipts = traceV1(dir);
      const oldId = new Date(start).toISOString();
      const before = seedCompleted(receiver, stateFile);
      if (legacy) assert.equal(JSON.parse(before).action, 'complete');
      const builtin = path.join(stateDir, 'state.json');
      const damage = Buffer.from('{"sessions":');
      if (scoped) fs.writeFileSync(builtin, damage);
      const view = () => {
        const disk = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        const row = new Map(disk.sessions).get('A');
        return {revision: row.revision, selection: disk.selectionSeq, foreground: disk.selectedSessionId,
          state: legacy ? row.view.state : row.state, turn: legacy ? row.view.turnId : row.turnId};
      };
      const actions = [], opened = [];
      const runtime = {started_at: scoped ? oldId : undefined};
      const storage = new Map([['local-turn-cursors-v1', JSON.stringify([['A', {
        lastTurn: {id: '4', gen: 4, start: null}, confirmed: {id:'4', state:'running'}, highGen: 4,
      }]])]]);
      async function boot(web) {
        const worker = openWorker(t, dir);
        const page = await openPage({configPath, runtime, storage: web, request: async (method, params) => {
          const result = await worker.request(method, params);
          if (method === 'counter_open') opened.push(result);
          if (method === 'dispatch' && result.delivered && params.event.kind === 'change') actions.push(params.event.change);
          return result;
        }});
        return {worker, page};
      }
      let {worker, page} = await boot(scoped ? new Map() : storage);
      if (scoped) {
        assert.deepEqual([opened[0].ok, opened[0].revisionHigh, opened[0].selectionSeq], [true, 81, 40]);
        await page.reload({confirmRestoredState: true});
      }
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
        assert.deepEqual(receipts().map(r => r.action).filter(Boolean), sampleFirst ? [] : ['start']);
      }
      if (scoped) {
        assert.deepEqual(fs.readFileSync(builtin), damage);
        assert.deepEqual(fs.readFileSync(builtin + '.pre-ledger-corrupt'), damage);
      }
      await worker.stop();
    });
  }
}

async function damagedV1(t, turnId) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-v1-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const { stateFilename } = require('../../cindy-hooks/node/paths.cjs');
  const builtin = await stateFilename(true, {home: dir, env: {LOCALAPPDATA: dir, XDG_STATE_HOME: dir}});
  const v1 = installV1(dir);
  const file = path.join(path.dirname(builtin), 'receiver-state.json');
  assert.equal(JSON.parse(seedCompleted(v1.receiver, file, turnId)).action, 'complete');
  const damage = Buffer.from('{"sessions":');
  fs.writeFileSync(builtin, damage);
  const ledger = path.join(path.dirname(builtin), 'producer-counters.json');
  const customTrace = path.join(dir, 'custom.jsonl');
  const custom = {type: 'command', command: process.execPath, args: ['-e',
    "const f=require('node:fs'); f.appendFileSync('custom.jsonl', f.readFileSync(0))"]};
  return {...v1, dir, builtin, damage, file, ledger, customTrace, custom};
}

test('a damaged unused receiver cannot recover from incomplete v1 evidence or a partial registration', async t => {
  const f = await damagedV1(t);
  const complete = fs.readFileSync(f.file);
  const state = JSON.parse(complete);
  const gap = {revision: 81, needsSnapshot: true, view: {turnId: null, state: 'unknown'}};
  const web = new Map([['revision-high', '254'], ['selection-seq', '156']]);
  const worker = openWorker(t, f.dir);
  const otherNode = {...f.command, command: path.join(f.dir, process.platform === 'win32' ? 'node.exe' : 'node')};
  fs.writeFileSync(otherNode.command, '', {mode: 0o700});
  for (const [label, bytes, task, selected] of [
    ['missing', null, [f.command], [f.command]],
    ['invalid JSON', '{', [f.command], [f.command]],
    ['no task counter', JSON.stringify({...state, selectedSessionId: null, sessions: []}), [f.command], [f.command]],
    ['no selection counter', JSON.stringify({...state, selectedSessionId: null, selectionSeq: 0}), [f.command], [f.command]],
    ['missing turn evidence', JSON.stringify({...state, sessions: [['A', gap]]}), [f.command], [f.command]],
    ['mixed task', complete, [f.custom, f.command], [f.command]],
    ['mixed selection', complete, [f.command], [f.custom]],
    ['custom', complete, [f.custom], [f.custom]],
    ['different executable named node', complete, [otherNode], [otherNode]],
    ['modified script', complete, [f.command], [f.command]],
  ]) {
    if (bytes === null) fs.unlinkSync(f.file);
    else fs.writeFileSync(f.file, bytes);
    if (label === 'modified script') fs.appendFileSync(f.receiver, '\n// locally modified\n');
    f.register(task, selected);
    const page = await openPage({configPath: f.configPath, storage: web, request: worker.request});
    await page.select('A');
    await page.notify('completed', start + 10);
    await page.reload({confirmRestoredState: true});
    const status = await page.status();
    assert.deepEqual([status.counterStatus.source, status.taskCount, status.selected], ['observation-only', 1, 'A'], label);
    assert.equal(page.packets.length, 0, label);
    assert.equal(fs.existsSync(f.ledger), false, label);
    assert.equal(fs.existsSync(f.customTrace), false, label);
    assert.deepEqual(fs.readFileSync(f.builtin), f.damage, label);
    assert.deepEqual([...web].filter(([key]) => ['revision-high', 'selection-seq'].includes(key)),
      [['revision-high', '254'], ['selection-seq', '156']], label);
    page.stopPolling();
  }
});

test('a v1 counter baseline cannot authorize newly registered commands after reload or restart', async t => {
  const f = await damagedV1(t);
  const storage = new Map();
  const runtime = {phase: 'completed'};
  let worker = openWorker(t, f.dir);
  const boot = () => openPage({configPath: f.configPath, storage, request: worker.request, runtime});
  let page = await boot();
  await page.select('A');
  const before = JSON.parse(fs.readFileSync(f.ledger));
  assert.ok(before.revisionHigh > 81 && before.selectionSeq > 40);
  const v1Before = fs.readFileSync(f.file);
  f.register([f.command], [f.command, f.custom]);
  // Change the file between page initialization and a live dispatch, without a panel refresh.
  await page.select('B');
  assert.equal((await page.status()).counterStatus.source, 'observation-only');
  const highs = () => {
    const ledger = JSON.parse(fs.readFileSync(f.ledger));
    return [ledger.revisionHigh, ledger.selectionSeq];
  };
  for (const reopen of [false, true]) {
    if (reopen) {
      await worker.stop();
      worker = openWorker(t, f.dir);
      f.register([f.custom], [f.custom]);
      page = await boot();
    }
    const ordering = ['revision-high', 'selection-seq'].map(k => storage.get(k));
    await page.notify('needs-interaction', start + 15, {interactionKind: 'permission'});
    await page.select('A');
    await page.reload({confirmRestoredState: true});
    const status = await page.status();
    assert.deepEqual([status.counterStatus.source, status.selected], ['observation-only', 'A']);
    assert.deepEqual(['revision-high', 'selection-seq'].map(k => storage.get(k)), ordering);
    assert.deepEqual(highs(), [before.revisionHigh, before.selectionSeq]);
    assert.equal(fs.existsSync(f.customTrace), false);
    assert.deepEqual(fs.readFileSync(f.file), v1Before);
    assert.deepEqual(fs.readFileSync(f.builtin), f.damage);
  }

  // The current page can see the complete registration again under another
  // panel path. The paused permission prompt must never be replayed.
  const alternate = installV1(path.join(f.dir, 'alternate'));
  await page.configure(alternate.configPath);
  await page.reload();
  await page.select('A');
  await page.notify('completed', start + 16);
  const disk = JSON.parse(fs.readFileSync(f.file));
  const row = new Map(disk.sessions).get('A');
  assert.deepEqual([row.view.state, row.view.turnId], ['completed', new Date(start).toISOString()]);
  assert.ok(row.revision > before.revisionHigh && disk.selectionSeq > before.selectionSeq);
  assert.deepEqual(page.changes(), []);
  assert.equal(fs.existsSync(f.customTrace), false);
  assert.deepEqual(fs.readFileSync(f.builtin), f.damage);

  await page.configure(f.configPath); // The previous panel path now holds only a custom command.
  await page.reload({confirmRestoredState: true});
  assert.equal((await page.status()).counterStatus.source, 'observation-only');
  assert.equal(fs.existsSync(f.customTrace), false);
});


for (const turnId of [new Date(start).toISOString(), '4']) {
  test('a v1 recovery restart after a pre-sample withdrawal retains terminal turn ' + turnId, async t => {
    const f = await damagedV1(t, turnId);
    const firstWorker = openWorker(t, f.dir);
    // The directory has not returned the task yet, so the startup withdrawal
    // can reach the command before the host supplies any runtime evidence.
    const first = await openPage({configPath: f.configPath, request: firstWorker.request, ids: []});
    const view = () => new Map(JSON.parse(fs.readFileSync(f.file)).sessions).get('A');
    assert.equal(first.task().some(p => p.state === 'unknown'), true);
    assert.deepEqual(view().view, {turnId: null, state: 'unknown'});
    assert.ok(view().revision > 81);
    await firstWorker.stop();

    const runtime = {started_at: undefined};
    const next = await openPage({configPath: f.configPath, request: openWorker(t, f.dir).request, runtime});
    await next.select('A');
    assert.deepEqual(view().view, {turnId, state: 'completed'});
    await next.sample({started_at: new Date(start).toISOString()});
    await next.notify('completed', start + 10);
    assert.deepEqual(view().view, {turnId, state: 'completed'});
    assert.deepEqual(next.changes(), []);
    const later = {startedAtMs: start + 1000, turnGeneration: 5};
    await next.notify('running', start + 1001, later);
    await next.notify('running', start + 1001, later);
    assert.deepEqual(next.changes(), ['start']);
    assert.deepEqual(fs.readFileSync(f.builtin), f.damage);
  });
}


test('an opaque v1 turn cannot authorize replay after a first upgrade or restart', async t => {
  const f = await damagedV1(t, 'turn-73');
  const receipts = traceV1(f.dir);
  const original = fs.readFileSync(f.file);
  for (let boot = 0; boot < 2; boot++) {
    const worker = openWorker(t, f.dir);
    const storage = new Map();
    const page = await openPage({configPath: f.configPath, request: worker.request, storage,
      runtime: {started_at: undefined, turn_generation: 4}});
    await page.select('A');
    await page.notify('completed', start + 10);
    await page.notify('completed', start + 10);
    await page.reload({confirmRestoredState: true});
    assert.deepEqual(receipts().map(r => r.action).filter(Boolean), []);
    assert.deepEqual(page.changes(), []);
    const status = await page.status();
    assert.deepEqual([status.counterStatus.source, status.selected, status.taskCount], ['observation-only', 'A', 1]);
    assert.equal(page.packets.length, 0);
    assert.equal(storage.has('revision-high') || storage.has('selection-seq'), false);
    assert.equal(fs.existsSync(f.ledger), false);
    assert.deepEqual(fs.readFileSync(f.file), original);
    assert.deepEqual(fs.readFileSync(f.builtin), f.damage);
    assert.deepEqual(fs.readFileSync(f.builtin + '.pre-ledger-corrupt'), f.damage);
    await worker.stop();
  }
});

test('restarting rejects a rollback or a contradictory v1 checkpoint even when both counters are positive', async t => {
  const f = await damagedV1(t);
  const firstWorker = openWorker(t, f.dir);
  const first = await openPage({configPath: f.configPath, request: firstWorker.request, runtime: {phase: 'completed'}});
  await first.select('A');
  const state = JSON.parse(fs.readFileSync(f.file));
  const row = new Map(state.sessions).get('A');
  assert.deepEqual([state.selectedSessionId, row.view.state], ['A', 'completed']);
  assert.ok(row.revision > 81 && state.selectionSeq > 40);
  await firstWorker.stop();
  const saved = fs.readFileSync(f.ledger);
  const worker = openWorker(t, f.dir);
  for (const [label, candidate] of [
    ['last task revision rolled back', {...state, sessions: [['A', {...row, revision: row.revision - 1}]]}],
    ['selection sequence rolled back', {...state, selectionSeq: state.selectionSeq - 1}],
    ['same sequence, conflicting foreground', {...state, selectedSessionId: null}],
    ['same revision, conflicting turn', {...state, sessions: [['A', {...row, view: {...row.view, turnId: '5'}}]]}],
    ['same revision, conflicting state', {...state, sessions: [['A', {...row, view: {...row.view, state: 'running'}}]]}],
  ]) {
    const bytes = JSON.stringify(candidate);
    fs.writeFileSync(f.file, bytes);
    const page = await openPage({configPath: f.configPath, request: worker.request});
    await page.reload({confirmRestoredState: true});
    assert.equal((await page.status()).counterStatus.source, 'observation-only', label);
    assert.equal(page.packets.length, 0, label);
    assert.equal(fs.readFileSync(f.file, 'utf8'), bytes, label);
    assert.deepEqual(fs.readFileSync(f.ledger), saved, label);
    assert.deepEqual(fs.readFileSync(f.builtin), f.damage, label);
  }
});

test('a packaged Worker can recover and resume the genuine external Node receiver', async t => {
  const f = await damagedV1(t);
  // Model the Host's utility-process identity while executing the real hook in external Node.
  const hostExecutable = path.join(f.dir, process.platform === 'win32' ? 'Cindy.exe' : 'Cindy');
  fs.writeFileSync(hostExecutable, '');
  const actual = fs.realpathSync(process.execPath);
  let anchors;
  if (process.platform === 'win32') {
    const root = path.parse(process.env.SystemRoot || process.env.WINDIR || actual).root;
    anchors = ['Program Files', 'Program Files (x86)'].map(dir => path.join(root, dir, 'nodejs', 'node.exe'));
  } else {
    anchors = process.platform === 'darwin' ? ['/usr/local/bin/node', '/opt/homebrew/bin/node'] : ['/usr/bin/node', '/usr/local/bin/node'];
  }
  const installed = anchors.find(file => fs.existsSync(file) && fs.realpathSync(file) === actual);
  // Portable test runners may have no system-wide installation. Model only
  // that OS alias; binary verification and hook lookup/launch remain real.
  const systemAlias = installed ? undefined : anchors[0];
  t.diagnostic(installed ? 'Using the installed system Node' : 'Modeled the system Node alias for a portable runner');
  const nodeDir = path.dirname(installed ?? process.execPath);
  const shadow = path.join(f.dir, 'shadow');
  fs.mkdirSync(shadow);
  const shadowExe = path.join(shadow, process.platform === 'win32' ? 'node.exe' : 'node');
  const hook = {...f.command, command: 'node'};
  f.register([hook], [hook]);
  const boot = async () => {
    const worker = openWorker(t, f.dir, {hostExecutable, systemAlias, searchPath: [shadow, nodeDir].join(path.delimiter)});
    const replies = [];
    const request = async (method, params) => {
      const reply = await worker.request(method, params);
      if (method === 'counter_open') replies.push(reply);
      return reply;
    };
    const page = await openPage({configPath: f.configPath, request, runtime: {phase: 'completed'}});
    return {worker, page, opened: replies[0]};
  };
  let {worker, page, opened} = await boot();
  assert.deepEqual([opened.ok, opened.revisionHigh, opened.selectionSeq], [true, 81, 40]);
  await page.select('A');
  const durable = () => JSON.parse(fs.readFileSync(f.file));
  const first = durable();
  const launches = fs.readFileSync(path.join(f.dir, 'receiver-launches'), 'utf8').trimEnd().split('\n').map(JSON.parse);
  assert.ok(launches.length > 0);
  for (const file of launches) {
    assert.ok(path.isAbsolute(file));
    assert.equal(fs.realpathSync(file), actual);
  }
  assert.ok(first.selectionSeq > 40 && new Map(first.sessions).get('A').revision > 81);
  await worker.stop();

  ({worker, page} = await boot());
  await page.select('A');
  await page.notify('completed', start + 10);
  const next = durable();
  assert.ok(next.selectionSeq > first.selectionSeq);
  assert.deepEqual(new Map(next.sessions).get('A').view, {state: 'completed', turnId: new Date(start).toISOString()});
  assert.deepEqual(page.changes(), []);

  // The meaning of the bare name changes in this same Worker without an edit
  // to hooks.json. A placeholder executable cannot carry the Node receiver's history.
  const evidence = fs.readFileSync(f.file), ledger = fs.readFileSync(f.ledger);
  fs.writeFileSync(shadowExe, '', {mode: 0o700});
  await page.select('B');
  assert.equal((await page.status()).counterStatus.source, 'observation-only');
  await worker.stop();

  ({page} = await boot());
  await page.reload({confirmRestoredState: true});
  assert.equal((await page.status()).counterStatus.source, 'observation-only');
  assert.equal(page.packets.length, 0);
  assert.deepEqual(fs.readFileSync(f.file), evidence);
  assert.deepEqual(fs.readFileSync(f.ledger), ledger);
  assert.deepEqual(fs.readFileSync(f.builtin), f.damage);
});
