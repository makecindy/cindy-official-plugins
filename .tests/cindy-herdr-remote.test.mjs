import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRemoteCli } from '../cindy-herdr/node/remote-cli.cjs';

const plugin = fileURLToPath(new URL('../cindy-herdr/', import.meta.url));
const tools = JSON.parse(readFileSync(path.join(plugin, 'ghost.json'))).tools;
const profiles = [
  { id: 'one', label: 'Build box', session: 'day', enabled: true, target: 'private.example.test' },
  { id: 'two', label: 'Other', session: 'night', enabled: true, target: 'private.example.test' },
  { id: 'disabled', label: 'Hidden', session: 'old', enabled: false }
];
const options = { skip: process.platform === 'win32' && 'POSIX executable fixtures', timeout: 15000 };

// Runs as the herdr executable on an isolated PATH. All I/O is local to the fixture.
function fakeHerdr() {
  const fs = require('node:fs');
  const args = process.argv.slice(2);
  fs.appendFileSync(__dirname + '/calls', JSON.stringify(args) + '\n');
  const cfg = JSON.parse(fs.readFileSync(__dirname + '/config'));
  if (args.join(' ') === 'machine list --json') return console.log(JSON.stringify(cfg.profiles));
  const [prefix, id, area, action, target] = args;
  if (prefix !== '--machine') throw Error('unexpected local CLI call');
  if (cfg.error) {
    console.error(cfg.error);
    process.exitCode = 1;
    return;
  }
  if (action === 'read') {
    if (!['agent', 'pane'].includes(area)) throw Error('unexpected read');
    const text = cfg.long ? '中🔔\n"'.repeat(100000) : '';
    return process.stdout.write(text + id + ':' + target + '\n');
  }
  if (area !== 'api' || action !== 'snapshot') throw Error('unexpected command');
  if (cfg.invalid) return console.log('invalid');
  if (cfg.rebind) {
    cfg.profiles[0].session = 'replaced';
    fs.writeFileSync(__dirname + '/config', JSON.stringify(cfg));
  }
  const workspaces = [{ workspace_id: 'w1' }, { workspace_id: 'w2' }];
  const panes = Array.from({ length: cfg.large ? 1000 : 2 }, (_, i) => {
    const workspace_id = i === 1 ? 'w2' : 'w1';
    return {
      workspace_id, pane_id: workspace_id + ':p' + (i + 1), terminal_id: 'terminal-' + i,
      agent_status: id === 'one' ? 'blocked' : 'working',
      cwd: cfg.large ? '多'.repeat(600) : '/repo', private_field: 'never return'
    };
  });
  const snapshot = { workspaces, tabs: [], panes, agents: [panes[0]], layouts: ['never return'] };
  setTimeout(() => console.log(JSON.stringify({ result: { snapshot } })), cfg.delay?.[id] || 0);
}

function fixture(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'herdr-read-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = '#!' + process.execPath + '\n';
  writeFileSync(path.join(dir, 'herdr'), script + '(' + fakeHerdr + ')()', { mode: 0o700 });
  writeFileSync(path.join(dir, 'tmux'), script + 'console.log("tmux 3.4")', { mode: 0o700 });
  const configure = data => writeFileSync(path.join(dir, 'config'), JSON.stringify({ profiles, ...data }));
  configure({});
  const calls = () => readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').map(JSON.parse);
  return { dir, configure, calls };
}

// Exercise the actual main.js -> worker.cjs -> CLI boundary, including JSON-RPC errors.
async function start(t) {
  const env = fixture(t);
  let localConnections = 0;
  const endpoint = path.join(env.dir, 'local.sock');
  const server = net.createServer(socket => {
    localConnections++;
    socket.once('data', data => {
      const { id } = JSON.parse(data);
      socket.end(JSON.stringify({ id, result: { snapshot: { workspaces: [{ workspace_id: 'local' }] } } }) + '\n');
    });
  });
  await new Promise(resolve => server.listen(endpoint, resolve));
  const worker = spawn(process.execPath, [path.join(plugin, 'node/worker.cjs')], {
    env: { PATH: env.dir, HOME: env.dir, HERDR_SOCKET_PATH: endpoint }, stdio: ['pipe', 'pipe', 'inherit']
  });
  t.after(() => { worker.kill(); server.close(); });
  const pending = new Map();
  const sizes = [];
  let serial = 0;
  createInterface({ input: worker.stdout }).on('line', line => {
    sizes.push(Buffer.byteLength(line));
    const { id, result, error } = JSON.parse(line);
    pending.get(id)({ ok: !error, result, message: error?.message });
    pending.delete(id);
  });
  function request({ method, params }) {
    return new Promise(resolve => {
      const id = ++serial;
      pending.set(id, resolve);
      worker.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }
  const listeners = [];
  const replies = new Map();
  const sandbox = {
    BroadcastChannel: class { addEventListener() {} postMessage() {} },
    fetch: async () => ({ ok: true, json: async () => ({ herdrSubscribed: false }) }),
    cindy: {
      onHostMessage: listener => listeners.push(listener),
      request: async () => ({ context: { locale: 'en' } }),
      send: async msg => replies.set(msg.callId, msg),
      node: { request }
    }
  };
  vm.runInNewContext(readFileSync(path.join(plugin, 'main.js'), 'utf8'), sandbox);
  async function tool(tool, args = {}) {
    const callId = 'test-' + ++serial;
    for (const listener of listeners) await listener({ type: 'tool-call', tool, callId, args });
    return replies.get(callId);
  }
  return { ...env, tool, request, sizes, connections: () => localConnections };
}

test('discovery only returns enabled profiles, resolves unique labels to IDs and invalidates stale status', options, async t => {
  const app = await start(t);
  const list = async () => (await app.tool('herdr_machines')).result.machines;
  assert.deepEqual(await list(), [
    { id: 'one', label: 'Build box', session: 'day', status: 'unknown' },
    { id: 'two', label: 'Other', session: 'night', status: 'unknown' }
  ]);
  assert.deepEqual(app.calls(), [['machine', 'list', '--json']]);
  const state = (await app.tool('herdr_state', { machine: 'Build box' })).result;
  assert.equal(state.machine, 'one');
  assert.equal(state.session, 'day');
  assert.deepEqual(app.calls().filter(args => args[0] === '--machine').at(-1), ['--machine', 'one', 'api', 'snapshot']);
  assert.equal((await list())[0].status, 'online');
  app.configure({ profiles: [{ ...profiles[0], session: 'replacement' }, { ...profiles[1], label: 'Build box' }] });
  assert.equal((await list())[0].status, 'unknown');
  assert.equal((await app.tool('herdr_state', { machine: 'Build box' })).errorCode, 'MACHINE_AMBIGUOUS');
  assert.equal((await app.tool('herdr_state', { machine: 'two' })).result.session, 'night');
  app.configure({ rebind: true });
  assert.equal((await app.tool('herdr_state', { machine: 'one' })).errorCode, 'MACHINE_NOT_FOUND');
  assert.equal((await list())[0].status, 'unknown');
  app.configure({ profiles: [] });
  assert.equal((await app.tool('herdr_state', { machine: 'two' })).errorCode, 'MACHINE_NOT_FOUND');
  assert.equal(app.connections(), 0);
});

test('concurrent workspace filters share one snapshot per profile and isolate identical pane and terminal IDs', options, async t => {
  const app = await start(t);
  app.configure({ delay: { one: 350 } });
  const state = async (machine, workspace_id) => (await app.tool('herdr_state', { machine, workspace_id })).result;
  const [a, b, c] = await Promise.all([state('one', 'w1'), state('Build box', 'w2'), state('two', 'w1')]);
  assert.equal(app.calls().filter(args => args[1] === 'one' && args[3] === 'snapshot').length, 1);
  assert.equal(b.panes.length, 1);
  assert.equal(b.panes[0].workspace_id, 'w2');
  assert.equal(b.agents.length, 0);
  assert.equal(a.panes[0].pane_id, c.panes[0].pane_id);
  assert.equal(a.agents[0].terminal_id, c.agents[0].terminal_id);
  assert.equal(a.agents[0].agent_status, 'blocked');
  assert.equal(c.agents[0].agent_status, 'working');
  assert.equal(c.machine, 'two');
  assert.equal(a.truncated, false);
  assert.equal(app.connections(), 0);
});

test('read preserves plain text, target boundaries and real Herdr CLI source/format spelling', options, async t => {
  const app = await start(t);
  for (const machine of ['one', 'two']) {
    const { result } = await app.tool('herdr_read', { machine, pane_id: 'w1:p1' });
    assert.equal(result.text, machine + ':w1:p1\n');
    assert.equal(result.truncated, null);
    assert.equal(result.machine, machine);
    assert.deepEqual(app.calls().filter(args => args[0] === '--machine').at(-1), ['--machine', machine, 'pane', 'read', 'w1:p1', '--source', 'visible']);
  }
  const target = 'review agent';
  const { result } = await app.tool('herdr_read', {
    machine: 'Build box', target, source: 'recent_unwrapped', lines: 40, strip_ansi: false
  });
  assert.equal(result.target, target);
  assert.deepEqual(app.calls().filter(args => args[0] === '--machine').at(-1), ['--machine', 'one', 'agent', 'read', target,
    '--source', 'recent-unwrapped', '--lines', '40', '--format', 'ansi']);
  assert.equal(app.connections(), 0);
});

test('remote failures, writes, arbitrary RPC and tmux do not fall through to local dispatch', options, async t => {
  const app = await start(t);
  for (const { name } of tools) {
    if (['herdr_state', 'herdr_read'].includes(name)) continue;
    const reply = await app.tool(name, { machine: 'one', pane_id: 'w1:p1', text: 'test' });
    assert.equal(reply.errorCode, 'MACHINE_NOT_SUPPORTED', name);
  }
  for (const machine of ['', null, ' ', false, 'disabled', 'missing', '--help']) {
    assert.equal((await app.tool('herdr_state', { machine })).ok, false);
  }
  for (const args of [{}, { pane_id: 'x', target: 'y' }, { target: '--help' }, { target: 'x', lines: -1 },
    { target: 'x', source: 'send' }, { pane_id: '' }]) {
    assert.equal((await app.tool('herdr_read', { ...args, machine: 'one' })).errorCode, 'MACHINE_TARGET_INVALID');
  }
  const params = { machine: 'one', pane_id: 'w1:p1', text: 'test' };
  for (const method of ['herdr/request', 'herdr/compose_send', 'tmux/send', 'herdr/snapshot']) {
    assert.equal((await app.request({ method, params })).message, 'MACHINE_NOT_SUPPORTED');
  }
  assert.equal((await app.request({ method: 'herdr/request', params: { method: 'pane.send_text', params } })).ok, false);
  assert.equal((await app.tool('herdr_call', { method: 'pane.send_text', params })).ok, false);
  assert.equal(app.connections(), 0);
  assert.ok(app.calls().every(args => args[0] === 'machine'));
  for (const args of [{}, { machine: 'local' }]) {
    assert.equal((await app.tool('herdr_state', args)).result.workspaces[0].workspace_id, 'local');
  }
  assert.equal(app.connections(), 2);
});

test('SSH and API errors are classified, redacted and never automatically retried', options, async t => {
  const app = await start(t);
  for (const [message, status] of [
    ['Permission denied (publickey).', 'auth_required'],
    ['Host key verification failed.', 'host_key'],
    [JSON.stringify({ error: { code: 'protocol_mismatch', message: 'incompatible' } }), 'incompatible'],
    ['connect: Connection refused', 'offline']
  ]) {
    app.configure({ error: message });
    const reply = await app.tool('herdr_state', { machine: 'one' });
    assert.equal(reply.errorCode, 'MACHINE_' + status.toUpperCase());
    assert.ok(!reply.message.includes(message));
    assert.equal((await app.tool('herdr_machines')).result.machines[0].status, status);
  }
  assert.equal(app.calls().filter(args => args[0] === '--machine').length, 4);
  app.configure({ invalid: true });
  assert.equal((await app.tool('herdr_state', { machine: 'two' })).errorCode, 'MACHINE_INVALID_RESPONSE');
  assert.equal(app.connections(), 0);
});

test('1000 panes and escaped multibyte output fit the worker line budget with explicit truncation', options, async t => {
  const app = await start(t);
  app.configure({ large: true, long: true });
  const snapshot = (await app.tool('herdr_state', { machine: 'one' })).result;
  assert.equal(snapshot.truncated, true);
  assert.ok(snapshot.panes.length > 0 && snapshot.panes.length < 1000);
  assert.ok(!JSON.stringify(snapshot).includes('never return'));
  const filtered = (await app.tool('herdr_state', { machine: 'one', workspace_id: 'w2' })).result;
  assert.equal(filtered.truncated, false);
  assert.equal(filtered.panes.length, 1);
  const { result } = await app.tool('herdr_read', { machine: 'one', target: 'agent' });
  assert.equal(result.truncated, true);
  assert.ok(result.text.endsWith('one:agent\n'));
  assert.ok(result.text.isWellFormed() && !result.text.includes('\uFFFD'));
  assert.ok(Math.max(...app.sizes) < 1024 * 1024);
});

test('no Herdr CLI still allows tmux and the local Herdr socket', options, async t => {
  const app = await start(t);
  rmSync(path.join(app.dir, 'herdr'));
  assert.equal((await app.tool('herdr_machines')).errorCode, 'MACHINE_CLI_MISSING');
  assert.equal((await app.tool('herdr_state', { machine: 'one' })).errorCode, 'MACHINE_CLI_MISSING');
  assert.equal(app.connections(), 0);
  assert.equal((await app.request({ method: 'tmux/available' })).result.available, true);
  assert.equal((await app.tool('herdr_state')).ok, true);
});

test('a timeout releases the snapshot slot without blocking another profile', options, async t => {
  const env = fixture(t);
  const previous = process.env.PATH;
  t.after(() => { process.env.PATH = previous; });
  process.env.PATH = env.dir;
  const cli = createRemoteCli(1000);
  env.configure({ delay: { one: 6000 } });
  const slow = assert.rejects(cli.snapshot({ machine: 'one' }), { code: 'MACHINE_TIMEOUT' });
  assert.equal((await cli.snapshot({ machine: 'two' })).machine, 'two');
  await slow;
  assert.equal((await cli.machines()).machines[0].status, 'timeout');
  env.configure({});
  assert.equal((await cli.snapshot({ machine: 'one' })).truncated, false);
});
