import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const plugin = fileURLToPath(new URL('../cindy-herdr/', import.meta.url));
const opts = { skip: process.platform === 'win32' && 'POSIX-only fixture executable', timeout: 15000 };

// The worker's PATH contains only this fixture. There is no real SSH, Herdr,
// tmux, user home, host environment or local Herdr socket in these scenarios.
function isolatedCLI() {
  const fs = require('node:fs');
  const argv = process.argv.slice(2);
  const cfg = JSON.parse(fs.readFileSync(__dirname + '/fixture.json'));
  fs.appendFileSync(__dirname + '/calls.jsonl', JSON.stringify(argv) + '\n');
  if (argv.join(' ') === 'machine list --json') return console.log(JSON.stringify(cfg.profiles));
  const [flag, id, area, action, pane] = argv;
  if (flag !== '--machine' || !['east', 'west'].includes(id)) throw Error('unexpected route');
  if (area === 'pane' && action === 'read' && pane === 'w1:p1') return console.log('fixture-screen:' + id);
  if (area !== 'api' || action !== 'snapshot') throw Error('unexpected action');
  const row = {
    workspace_id: 'w1', tab_id: 'w1:t1', pane_id: 'w1:p1', terminal_id: 't-shared',
    name: 'Agent-' + id, agent: 'test-agent', agent_status: cfg.status[id], state_change_seq: cfg.seq[id],
    completion_seq: 0, terminal_title: 'fixture-title', cwd: '/fixture/private'
  };
  const snapshot = { workspaces: [{ workspace_id: 'w1', label: 'Workspace-' + id }],
    tabs: [{ workspace_id: 'w1', tab_id: 'w1:t1' }], agents: [row], panes: [row] };
  const respond = () => console.log(JSON.stringify({ result: { snapshot } }));
  if (cfg.hold === id) {
    fs.writeFileSync(__dirname + '/started', '1');
    const timer = setInterval(() => {
      if (fs.existsSync(__dirname + '/release')) { clearInterval(timer); respond(); }
    }, 5);
  } else respond();
}

// This preload is passed only to a child of this test. Synthetic identity and
// a stand-in local Node child make both stop paths testable on CI with no SSH
// client, user home, account data or network. Never delegate an SSH command.
function fakeBridgeBoundary() {
  const cp = require('node:child_process'), fs = require('node:fs'), os = require('node:os');
  const spawn = cp.spawn, access = fs.accessSync;
  os.userInfo = () => ({ homedir: __dirname });
  fs.accessSync = (file, ...args) => file === '/usr/bin/ssh' ? undefined : access(file, ...args);
  cp.spawn = (name, argv, options) => {
    if (name === 'herdr') return spawn(name, argv, options);
    if (name !== '/usr/bin/ssh') throw Error('unexpected executable in bridge test');
    fs.appendFileSync(__dirname + '/bridge-calls', argv.at(-1).endsWith(' --check') ? 'check\n' : 'stream\n');
    const cfg = JSON.parse(fs.readFileSync(__dirname + '/fixture.json'));
    return spawn(process.execPath, ['-e', 'process.stderr.write(process.argv[1]); process.exitCode = 1;',
      cfg.bridgeError || 'Host key verification failed'], { ...options, env: {}, cwd: __dirname });
  };
}

async function harness(t, { fakeBridge = false } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cindy-multiple-fixture-'));
  const file = key => path.join(dir, key);
  const config = {
    profiles: ['east', 'west', 'off'].map(id => ({
      id, session: 'dev', label: 'Box ' + id, enabled: id !== 'off', target: id + '.example.invalid'
    })),
    status: { east: 'working', west: 'working' }, seq: { east: 1, west: 1 }
  };
  const save = () => writeFileSync(file('fixture.json'), JSON.stringify(config));
  save();
  writeFileSync(file('herdr'), '#!' + process.execPath + '\n(' + isolatedCLI + ')()', { mode: 0o700 });
  const calls = () => existsSync(file('calls.jsonl'))
    ? readFileSync(file('calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  const nodeArgs = [];
  if (fakeBridge) {
    const preload = file('fake-bridge.cjs');
    writeFileSync(preload, '(' + fakeBridgeBoundary + ')()');
    nodeArgs.push('--require', preload);
  }
  const bridgeCalls = () => existsSync(file('bridge-calls')) ? readFileSync(file('bridge-calls'), 'utf8').trim().split('\n') : [];
  const worker = spawn(process.execPath, [...nodeArgs, path.join(plugin, 'node/worker.cjs')], {
    stdio: ['pipe', 'pipe', 'ignore'],
    env: { PATH: dir, HOME: dir, HERDR_SOCKET_PATH: file('not-a-socket') }
  });
  const exited = once(worker, 'exit');
  const pending = new Map(), replies = new Map(), listeners = [], panelListeners = [], nodeCalls = [], hostCalls = [];
  let serial = 0, kv = { herdrSubscribed: false };
  let alive = true;
  worker.once('exit', () => {
    alive = false;
    for (const p of pending.values()) p.reject(new Error('Fixture worker exited'));
    pending.clear();
  });
  t.after(async () => {
    try { if (alive) worker.kill(); await exited; } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  const host = async msg => { for (const fn of listeners) await fn(msg); };
  createInterface({ input: worker.stdout }).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.id === undefined) {
      if (msg.method) void host({ type: 'event', name: 'node-notification', method: msg.method, params: msg.params });
      return;
    }
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      p.resolve({ ok: !msg.error, result: msg.result, message: msg.error?.message });
    }
  });
  function request({ method, params }) {
    if (!alive) return Promise.reject(Error('Fixture worker not running'));
    nodeCalls.push(method);
    const id = ++serial;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      worker.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  const sandbox = {
    setTimeout, clearTimeout,
    BroadcastChannel: class {
      addEventListener(type, fn) { if (type === 'message') panelListeners.push(fn); }
      postMessage(msg) { if (msg.type === 'panel-response') replies.set(msg.reqId, msg); }
    },
    fetch: async (_url, options) => {
      if (options?.method === 'PUT') kv = JSON.parse(options.body);
      return { ok: true, json: async () => structuredClone(kv) };
    },
    cindy: {
      request: async () => ({ context: { locale: 'en' } }),
      send: async msg => { hostCalls.push(msg); if (msg.callId) replies.set(msg.callId, msg); },
      onHostMessage: fn => listeners.push(fn), node: { request }
    }
  };
  vm.runInNewContext(readFileSync(path.join(plugin, 'main.js'), 'utf8'), sandbox);
  const panel = async (action, fields = {}) => {
    const reqId = 'p' + ++serial;
    for (const fn of panelListeners) await fn({ data: { type: 'panel-request', reqId, action, ...fields } });
    assert.ok(replies.has(reqId), 'sandbox replied to panel');
    return replies.get(reqId);
  };
  const tool = async (tool, args = {}) => {
    const callId = 't' + ++serial;
    await host({ type: 'tool-call', tool, args, callId });
    assert.ok(replies.has(callId), 'sandbox replied to tool call');
    return replies.get(callId);
  };
  const awaitStart = async () => {
    const end = Date.now() + 3000;
    while (!existsSync(file('started')) && Date.now() < end) await new Promise(r => setTimeout(r, 5));
    assert.ok(existsSync(file('started')), 'fixture started its held snapshot');
  };
  const release = () => writeFileSync(file('release'), '1');
  return { config, save, calls, panel, tool, request, nodeCalls, hostCalls, awaitStart, release, bridgeCalls };
}

const identity = row => ({ machineId: row.id, sessionId: row.session, binding: row.binding });
const remoteCalls = app => app.calls().filter(argv => argv[0] === '--machine');
const ok = result => { assert.equal(result.ok, true, result.message); return result.data; };

test('catalog is local-only; matched pane IDs read different screens and a rebound profile fails closed', opts, async t => {
  const app = await harness(t);
  const { machines } = ok(await app.panel('machineProfiles'));
  assert.deepEqual(Array.from(machines, m => m.id).sort(), ['east', 'west']);
  for (const row of machines) {
    assert.equal(row.watch.enabled, false);
    assert.equal(typeof row.binding, 'string');
    assert.ok(row.binding);
    assert.ok(!JSON.stringify(row).includes('.example.invalid'), 'raw target is private');
  }
  ok(await app.panel('machineProfiles'));
  assert.equal(remoteCalls(app).length, 0, 'discovering/rendering known profiles cannot query remote servers');
  if (process.env.CINDY_HERDR_FIXTURE_BENCH === '1') {
    const key = identity(machines[0]);
    const latencies = [], bytes = [];
    let cold;
    for (let i = 0; i < 21; i++) {
      const started = performance.now();
      const data = ok(await app.panel('machineRefresh', key));
      const elapsed = Math.round(performance.now() - started);
      if (i === 0) cold = elapsed;
      else { latencies.push(elapsed); bytes.push(Buffer.byteLength(JSON.stringify(data))); }
    }
    latencies.sort((a, b) => a - b);
    t.diagnostic('Synthetic main/worker/local CLI only (not SSH): ' + JSON.stringify({
      cold_ms: cold, warm_samples: 20, p50_ms: latencies[9], p95_ms: latencies[18],
      max_result_bytes: Math.max(...bytes), failures: 0
    }));
  }
  const results = await Promise.all(machines.map(async row => {
    const key = identity(row);
    const state = ok(await app.panel('machineRefresh', key));
    assert.equal(state.machine, row.id);
    assert.equal(state.session, row.session);
    assert.equal(state.binding, row.binding);
    const screen = ok(await app.panel('machineReadPane', { ...key, paneId: 'w1:p1', terminalId: 't-shared' }));
    assert.equal(screen.terminal_id, 't-shared');
    assert.equal(screen.machine, row.id);
    return screen.text.trim();
  }));
  assert.deepEqual(results.sort(), ['fixture-screen:east', 'fixture-screen:west']);
  const east = machines.find(row => row.id === 'east');
  const key = identity(east);
  app.config.profiles[0].target = 'replacement.example.invalid';
  app.save();
  const n = remoteCalls(app).length;
  const stale = await app.panel('machineReadPane', { ...key, paneId: 'w1:p1', terminalId: 't-shared' });
  assert.equal(stale.ok, false);
  assert.equal(remoteCalls(app).length, n, 'stale binding did not dispatch a read');
  assert.ok(!JSON.stringify(stale).includes('fixture-screen'));
  assert.equal(ok(await app.panel('machineProfiles')).machines.find(row => row.id === 'east').watch.enabled, false);
});

test('a remote selection cannot activate any local pane/tmux panel write or authorize a schedule', opts, async t => {
  const app = await harness(t);
  const row = ok(await app.panel('machineProfiles')).machines[0];
  const key = identity(row);
  const before = app.nodeCalls.length;
  for (const action of ['send', 'submit', 'focus', 'close', 'tmux_send', 'tmux_submit']) {
    const result = await app.panel(action, { ...key, pane_id: 'w1:p1', text: 'fixture', target: '%1' });
    assert.equal(result.ok, false, action);
  }
  assert.equal(app.nodeCalls.length, before, 'remote write must be rejected by sandbox before worker dispatch');
  assert.equal(remoteCalls(app).length, 0);
  const tool = await app.tool('herdr_remote_changes');
  assert.deepEqual(Array.from(tool.result.changes), []);
  assert.ok(!app.hostCalls.some(msg => JSON.stringify(msg).includes('schedule.create')));
});

test('opt-in polling produces one authorized summary; unsubscribe erases it without polling the other profile', opts, async t => {
  const app = await harness(t);
  const row = ok(await app.panel('machineProfiles')).machines.find(m => m.id === 'east');
  const key = identity(row);
  const changes = async () => (await app.tool('herdr_remote_changes')).result.changes;
  const grant = ok(await app.panel('machineWatchSet', { ...key, enabled: true, revision: row.watch.revision }));
  ok(await app.panel('machineRefresh', key)); // finish establishing the first observed baseline
  assert.equal((await changes()).length, 0);
  app.config.status.east = 'blocked';
  app.config.seq.east = 2;
  app.save();
  ok(await app.panel('machineRefresh', key));
  ok(await app.panel('machineRefresh', key));
  const records = await changes();
  assert.equal(records.length, 1, 'duplicate observations are silent');
  const entry = records[0];
  assert.equal(entry.machine, 'east');
  assert.equal(entry.session, 'dev');
  assert.equal(entry.terminal_id, 't-shared');
  assert.equal(entry.kind, 'blocked');
  assert.doesNotMatch(JSON.stringify(records), /fixture-screen|fixture-title|fixture\/private|example\.invalid/);
  assert.ok(!app.hostCalls.some(msg => /schedule\.(create|run)/.test(JSON.stringify(msg))),
    'per-machine watch did not opt in to automation or create a task');
  ok(await app.panel('machineWatchSet', { ...key, enabled: false, revision: grant.revision }));
  assert.equal((await changes()).length, 0);
  assert.ok(remoteCalls(app).every(argv => argv[1] === 'east'), 'disabled/unsubscribed peers stayed untouched');
});

test('revoking authorization while a worker snapshot is outstanding emits no later summary', opts, async t => {
  const app = await harness(t);
  const row = ok(await app.panel('machineProfiles')).machines.find(m => m.id === 'east');
  const key = identity(row);
  const grant = ok(await app.panel('machineWatchSet', { ...key, enabled: true, revision: row.watch.revision }));
  ok(await app.panel('machineRefresh', key));
  app.config.status.east = 'blocked';
  app.config.seq.east = 2;
  app.config.hold = 'east';
  app.save();
  const late = app.panel('machineRefresh', key);
  try {
    await app.awaitStart();
    ok(await app.panel('machineWatchSet', { ...key, enabled: false, revision: grant.revision }));
  } finally {
    app.release();
    await late;
  }
  assert.equal((await app.tool('herdr_remote_changes')).result.changes.length, 0);
  assert.equal(ok(await app.panel('machineProfiles')).machines.find(m => m.id === 'east').watch.enabled, false);
});

test('bridge authentication and host-key errors independently stop automatic snapshot and bridge retries', opts, async t => {
  const app = await harness(t, { fakeBridge: true });
  const rows = ok(await app.panel('machineProfiles')).machines;
  assert.ok(rows.every(row => row.bridgeAvailable), 'local test transport can be selected');
  for (const [machine, diagnostic, state, code] of [
    ['east', 'Host key verification failed', 'host_key', 'MACHINE_HOST_KEY'],
    ['west', 'Permission denied (publickey)', 'auth_required', 'MACHINE_AUTH_REQUIRED']
  ]) {
    const key = identity(rows.find(row => row.id === machine));
    app.config.bridgeError = diagnostic;
    app.save();
    const before = app.bridgeCalls().length;
    const start = ok(await app.panel('machineWatchSet', { ...key, enabled: true, revision: rows.find(r=>r.id===machine).watch.revision }));
    const grant = ok(await app.panel('machineWatchSet', { ...key, realtime: true, revision: start.revision }));
    await app.panel('machineRefresh', { ...key, watchedOnly:true });
    const until = Date.now() + 4000;
    let watch;
    do {
      watch = ok(await app.panel('machineProfiles')).machines.find(row => row.id === machine).watch;
      if (watch.state === state) break;
      await new Promise(r => setTimeout(r, 10));
    } while (Date.now() < until);
    assert.equal(watch.state, state);
    assert.equal(watch.transportCode, code);
    assert.equal(watch.nextPollAt, null);
    assert.deepEqual(app.bridgeCalls().slice(before), ['check'], 'no stream opened after failed handshake');
    const count = remoteCalls(app).length;
    const backgroundRefresh = await app.panel('machineRefresh', { ...key, watchedOnly: true });
    assert.equal(backgroundRefresh.ok, false);
    assert.equal(remoteCalls(app).length, count, 'global/watch refresh cannot reattempt authentication');
    assert.deepEqual(app.bridgeCalls().slice(before), ['check']);
    ok(await app.panel('machineWatchSet', { ...key, enabled: false, revision: grant.revision }));
  }
});

test('old panel cannot recreate a grant, including after a new start on the same profile', opts, async t => {
  const app = await harness(t);
  const row = ok(await app.panel('machineProfiles')).machines[0];
  const change = (prev, patch) => app.panel('machineWatchSet', { ...identity(row), revision:prev.revision, ...patch });
  const grant = ok(await change(row.watch, {enabled:true}));
  const old = ok(await change(grant, {automation:true}));
  assert.equal((await change(grant,{automation:false})).ok,false);
  const off = ok(await change(old, {enabled:false}));
  for (const patch of [{automation:false},{realtime:false},{enabled:true,automation:false,realtime:true}]) {
    assert.equal((await change(old,patch)).ok,false);
  }
  assert.equal((await change(row.watch,{enabled:true})).ok,false);
  assert.equal(ok(await app.panel('machineProfiles')).machines[0].watch.enabled,false);
  const next = ok(await change(off,{enabled:true}));
  assert.equal(next.automation,false);
  assert.equal(next.realtime,false);
  assert.equal((await change(old,{automation:true})).ok,false);
  assert.equal(ok(await change(next,{enabled:false})).enabled,false);
});

test('offline revoke and stop-all work without a catalog, including multiple visible panels',opts,async t=>{
  const app = await harness(t);
  const list = params=>app.panel('machineProfiles',params);
  const rows = ok(await list({panelId:'a',visible:true})).machines;
  const start = row=>app.panel('machineWatchSet',{...identity(row),enabled:true,revision:row.watch.revision});
  const east=ok(await start(rows[0]));
  assert.equal(east.foreground,true);
  await app.panel('machinePresence',{panelId:'b',visible:true});
  await app.panel('machinePresence',{panelId:'a',visible:false});
  assert.equal(ok(await list()).machines[0].watch.foreground,true);
  await app.panel('machinePresence',{panelId:'b',visible:false});
  assert.equal(ok(await list()).machines[0].watch.foreground,false);
  ok(await start(rows[1]));
  const original=app.config.profiles;
  app.config.profiles=null;app.save();
  assert.equal((await list()).ok,false);
  const off=ok(await app.panel('machineWatchSet',{...identity(rows[0]),enabled:false,revision:east.revision}));
  assert.equal(off.enabled,false);
  assert.ok(ok(await app.panel('machineStopAll')).stopped);
  app.config.profiles=original;app.save();
  assert.ok(ok(await list()).machines.every(m=>!m.watch.enabled));
});
