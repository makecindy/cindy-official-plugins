'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { setImmediate: tick } = require('node:timers/promises');

const plugin = path.resolve(__dirname, '../../cindy-hooks');
const remote = 'peer::task';

async function fixture() {
  const host = { now: 0, authorized: true, online: true, rows: [], runtime: {}, probes: [] };
  const packets = [];
  const storage = new Map();
  let receive, panel, seq = 0;
  function rpc(name, args) {
    if (name === 'list_history_devices') return { ok: true, devices: host.authorized ?
      [{ deviceId: 'peer', available: host.online }] : [] };
    if (name === 'list_sessions') return { ok: true, groups: [{ ok: true, deviceId: 'peer',
      sessions: host.rows.map(id => ({ id, status: 'active' })) }] };
    assert.equal(name, 'get_session_runtime');
    host.probes.push(args.session_id);
    return { ok: true, session_id: args.session_id, ...host.runtime };
  }
  const ctx = vm.createContext({
    Date: class extends Date { static now() { return host.now; } },
    BroadcastChannel: class { constructor() { panel = this; } postMessage() {} },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    setTimeout() {}, clearTimeout() {},
    document: { createElement: () => ({}), head: { appendChild(script) {
      vm.runInContext(fs.readFileSync(path.join(plugin, path.basename(script.src)), 'utf8'), ctx);
      script.onload();
    } } },
    cindy: { onHostMessage: handler => { receive = handler; }, send() {},
      host: { call: async (_, name, args) => ({ content: [{ type: 'text', text: JSON.stringify(rpc(name, args)) }] }) },
      node: { request: async ({ method, params }) => {
        if (method === 'counter_open') return { ok: true, result: {
          ok: true, producerId: 'unit', revisionHigh: 0, selectionSeq: 0, receiverSessions: [], source: 'new',
        } };
        if (method === 'dispatch') packets.push(params.event);
        return { ok: true, result: { ok: true, delivered: 1 } };
      } } },
  });
  vm.runInContext(fs.readFileSync(path.join(plugin, 'main.js'), 'utf8'), ctx);
  await receive({ type: 'tool-call', tool: 'hooks_status' });
  await tick();
  const select = async id => {
    await receive({ type: 'event', name: 'did-session-switched', seq: ++seq, data: { sessionId: id } });
    await tick();
  };
  const refresh = async () => { await panel.onmessage({ data: { type: 'refresh' } }); await tick(); };
  const history = () => packets.filter(p => p.hook_event_name === 'TaskStateChanged' && p.session_id === remote);
  return { host, packets, select, refresh, history };
}

test('A remote terminal survives stale samples', async () => {
  const { host, refresh, history } = await fixture();
  host.rows = [remote];
  async function sample(phase, generation, time) {
    host.runtime = { phase, turn_generation: generation, started_at: new Date(time).toISOString() };
    await refresh();
    return history().at(-1);
  }
  const completed = await sample('completed', 2, 20000);
  for (const [generation, time] of [[1, 10000], [2, 10000], [2, 20000]]) {
    assert.equal((await sample('running', generation, time)).revision, completed.revision);
  }
  assert.ok(history().every(p => p.kind === 'snapshot' && p.change === undefined));
});

test('A reused remote generation with a newer start gets a distinct snapshot ID', async () => {
  const { host, refresh, history } = await fixture();
  host.rows = [remote];
  host.runtime = { phase: 'completed', turn_generation: 2, started_at: new Date(20000).toISOString() };
  await refresh();
  const previous = history().at(-1);
  host.runtime = { ...host.runtime, phase: 'running', started_at: new Date(30000).toISOString() };
  await refresh();
  assert.equal(history().at(-1).state, 'running');
  assert.notEqual(history().at(-1).turnId, previous.turnId);
  assert.ok(history().every(p => p.kind === 'snapshot' && p.change === undefined));
});

for (const disconnect of ['online', 'authorized']) {
  test('A remote foreground sample outside the directory is withdrawn when the peer loses ' + disconnect, async () => {
    const { host, packets, select, refresh, history } = await fixture();
    // The directory can first list a peer during the selected task's sampling
    // cycle, or omit its row throughout the disconnection.
    if (disconnect === 'authorized') host.rows = [remote];
    host.runtime = disconnect === 'online' ? { phase: 'completed', turn_generation: 4 }
      : { phase: 'needs-interaction', interaction_kind: 'permission', turn_generation: 4 };
    await select(remote);
    assert.equal(history().at(-1).state, disconnect === 'online' ? 'completed' : 'waiting_authorization');
    host[disconnect] = false;
    host.now += 61000;
    const count = host.probes.length;
    await select('local');
    await refresh();
    assert.equal(history().at(-1).state, 'unknown');
    await select(remote);
    assert.equal(packets.filter(p => p.hook_event_name === 'SelectedSessionChanged').at(-1).state, 'unknown');
    assert.equal(host.probes.length, count);
  });
}

test('Reselecting an offline peer while its withdrawal is queued never publishes a stale selection', async () => {
  const { host, packets, select, refresh } = await fixture();
  host.runtime = { phase: 'completed', turn_generation: 3 };
  for (let i = 0; i < 7; i++) await select('peer::' + i);
  await select('local');
  host.online = false;
  host.now += 61000;
  await refresh();
  await select('peer::6');
  const last = packets.filter(p => p.hook_event_name === 'SelectedSessionChanged').at(-1);
  assert.equal(last.session_id, 'peer::6');
  assert.equal(last.state, 'unknown');
});

for (const readyOnReconnect of [true, false]) {
  const outcome = readyOnReconnect ? 'ready' : 'still failing';
  test('A selected peer with five runtime failures gets a fresh retry window on reconnect: ' + outcome, async () => {
    const { host, select, refresh, history } = await fixture();
    host.runtime = { phase: 'running', turn_generation: 4 };
    await select(remote);
    assert.equal(history().at(-1).state, 'running');
    const failure = { ok: false, errorCode: 'REMOTE_UNAVAILABLE' };
    const latest = { phase: 'completed', turn_generation: 4 };
    host.runtime = failure;
    for (const now of [0, 15000, 45000, 105000, 225000]) {
      host.now = now;
      await refresh();
    }
    assert.equal(host.probes.length, 6);
    assert.equal(history().at(-1).state, 'unknown');

    host.now = 285000;
    await refresh(); // New online inventory, same failed connection.
    assert.equal(host.probes.length, 6);
    host.online = false;
    host.now = 345000;
    await refresh();
    assert.equal(host.probes.length, 6);

    host.online = true;
    host.runtime = readyOnReconnect ? latest : failure;
    host.now = 405000; // The old connection's backoff would last until 465000.
    await refresh();
    assert.equal(host.probes.length, 7);
    if (!readyOnReconnect) {
      assert.equal(history().at(-1).state, 'unknown');
      host.runtime = latest;
      host.now += 14999;
      await refresh();
      assert.equal(host.probes.length, 7);
      host.now++;
      await refresh();
      assert.equal(host.probes.length, 8);
    }
    assert.equal(history().at(-1).state, 'completed');
    assert.ok(history().every(p => p.kind === 'snapshot' && p.change === undefined));
  });
}
