import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRemoteBridges } from '../cindy-herdr/node/remote-bridge.cjs';

const marker = 'herdr-api-bridge-v1\n';
const ack = '{"id":"cindy:events","result":{"type":"subscription_started"}}\n';
const lost = '{"id":"cindy:events","error":{"code":"events_lost","message":"private"}}\n';
const paneChange = '{"event":"pane.agent_status_changed","data":{"title":"SECRET","agent_status":"done"}}\n';
async function until(f, msg) {
  for (let i = 0; i < 1000; i++) {
    if (f()) return;
    await sleep(5);
  }
  assert.fail(msg || 'condition not reached');
}
function fixture(t, configure = {}) {
  const children = [], states = [], hints = [], loads = [];
  const spawnChild = (cmd, argv, options) => {
    const c = new EventEmitter();
    Object.assign(c, { cmd, argv, options, stdout: new PassThrough(), stderr: new PassThrough(),
      stdin: new PassThrough(), input: '', stopped: false, end(code) {
        if (!c.stopped) { c.stopped = true; c.emit('close', code); }
      } });
    c.stdin.on('data', buf => { c.input += buf; });
    children.push(c);
    return c;
  };
  const m = createRemoteBridges({
    resolveProfile: async (id, session, binding) => {
      loads.push([id, session, binding]); return { id, session, enabled: true, target: 'user@fleet' };
    },
    onHint: (...args) => hints.push(args), onStatus: (...args) => states.push(args),
    spawnChild, killChild: c => c.end(null), handshakeMs: 3000, hintMs: 5, retryMs: 30,
    environment: () => ({ LC_ALL: 'C', SSH_ASKPASS_REQUIRE: 'never' }), ...configure
  });
  t.after(async () => { await m.close(); });
  const go = (ids = ['w1:p1']) => m.reconcile('rig', 'alpha', 'binding', ids);
  return { children, states, hints, loads, m, go, spawnChild };
}
async function start(f, expected = 0) {
  await until(() => f.children.length >= expected + 1);
  const check = f.children[expected];
  check.stdout.write(marker);
  check.end(0);
  await until(() => f.children.length >= expected + 2);
  f.children[expected + 1].stdout.write(ack);
  return f.children[expected + 1];
}

test('does nothing until an explicit reconcile; only an exact capability followed by fresh binding starts approved stream', async t => {
  const f = fixture(t);
  await sleep(10);
  assert.equal(f.children.length, 0);
  f.go(['w1:pA', 'w1:p1', 'w1:pA']);
  const c = await start(f);
  assert.deepEqual(f.loads, [['rig', 'alpha', 'binding'], ['rig', 'alpha', 'binding']]);
  const [check] = f.children;
  assert.equal(check.cmd, '/usr/bin/ssh');
  assert.deepEqual(check.argv.slice(-3), ['--', 'user@fleet',
    'exec "$HOME/.local/bin/herdr" --session alpha remote-api-bridge --check']);
  assert.equal(c.argv.at(-1), 'exec "$HOME/.local/bin/herdr" --session alpha remote-api-bridge');
  assert.equal(c.options.shell, false);
  assert.equal(c.options.cwd, '/');
  for (const opt of ['StrictHostKeyChecking=yes', 'BatchMode=yes', 'NumberOfPasswordPrompts=0',
    'ClearAllForwardings=yes', 'PermitLocalCommand=no', 'UpdateHostKeys=no']) assert.ok(c.argv.includes(opt));
  assert.deepEqual(JSON.parse(c.input), { id: 'cindy:events', method: 'events.subscribe',
    params: { subscriptions: [{ type: 'pane.created' }, { type: 'pane.closed' }, { type: 'pane.exited' },
      { type: 'pane.agent_status_changed', pane_id: 'w1:p1' }, { type: 'pane.agent_status_changed', pane_id: 'w1:pA' }] } });
  for (let i = 0; i < 20; i++) c.stdout.write(paneChange);
  await until(() => f.hints.length === 1);
  assert.deepEqual(f.hints, [['rig', 'alpha', 'binding']]); // ACK + batch, never leaks data
  assert.ok(f.states.some(args => args[3] === 'live'));
  f.go(['w1:p1', 'w1:pA']); assert.equal(f.children.length, 2);
  f.go(['w1:p2']);
  const next = await start(f, 2);
  assert.equal(c.stopped, true); assert.match(next.input, /w1:p2/); assert.doesNotMatch(next.input, /w1:pA/);
  await f.m.close(); assert.equal(next.stopped, true);
  // Closing abandons queued hints and prevents later use.
  c.stdout.write(paneChange); f.go(); await sleep(20);
  assert.equal(f.children.length, 4); assert.equal(f.hints.length, 1);
});

test('changed, absent, disabled, complex, unsupported platform and excessive topology never open a stream', async t => {
  for (const profile of [null, { id: 'other', enabled: true, target: 'one', session: 'alpha' },
    { id: 'rig', enabled: false, target: 'one', session: 'alpha' },
    { id: 'rig', enabled: true, target: 'one two', session: 'alpha' },
    { id: 'rig', enabled: true, target: 'ssh://example:22', session: 'alpha' },
    { id: 'rig', enabled: true, target: 'one', session: 'new' }]) {
    const f = fixture(t, { resolveProfile: async () => profile });
    f.go(); await until(() => f.states.some(v => v[3] === 'polling')); assert.equal(f.children.length, 0);
  }
  for (const opts of [{ environment: () => null }, {}]) {
    const f = fixture(t, opts);
    if (opts.environment) f.go();
    else f.m.reconcile('rig', 'invalid session', 'one', []);
    await until(() => f.states.some(v => v[3] === 'polling')); assert.equal(f.children.length, 0);
  }
  const f = fixture(t); f.go(Array(129).fill('w1:p1'));
  await until(() => f.states.at(-1)?.[3] === 'polling'); assert.equal(f.children.length, 0);
});
test('revocation, target change, or stale result during check cannot start a bridge', async t => {
  for (const operation of ['stop', 'change', 'revoke']) {
    let n = 0;
    const f = fixture(t, { resolveProfile: async (id, session) => {
      ++n;
      if (n === 2 && operation === 'revoke') return null;
      return { id, session, target: n > 1 ? 'different' : 'first', enabled: true };
    } });
    f.go();
    await until(() => f.children.length); const check = f.children[0];
    if (operation === 'stop') f.m.stop('rig');
    check.stdout.write(marker); check.end(0);
    await sleep(20); assert.equal(f.children.length, 1);
    if (operation !== 'stop') assert.equal(f.states.at(-1)[4], 'MACHINE_NOT_FOUND');
  }
  let release;
  const f = fixture(t, { resolveProfile: () => new Promise(r => { release = r; }) });
  f.go(); await until(() => typeof release === 'function');
  f.m.stop('rig');
  release({ id: 'rig', session: 'alpha', target: 'fleet', enabled: true });
  await f.m.close(); assert.equal(f.children.length, 0);
});
test('capability mismatch, unexpected stdout, and auth/host-key failures stop automatic retry', async t => {
  for (const [out, stderr, exit, want] of [[marker + '\n', '', 0, 'MACHINE_INCOMPATIBLE'],
    ['herdr-api-bridge-v2\n', '', 0, 'MACHINE_INCOMPATIBLE'], [marker, '', 127, 'MACHINE_INCOMPATIBLE'],
    ['', 'Host key verification failed. Private host detail', 255, 'MACHINE_HOST_KEY'],
    ['', 'Permission denied (publickey). Private target', 255, 'MACHINE_AUTH_REQUIRED']]) {
    const f = fixture(t, { retryMs: 5 });
    f.go(); await until(() => f.children.length); const c = f.children[0];
    c.stdout.write(out); c.stderr.write(stderr); c.end(exit);
    await until(() => f.states.at(-1)?.[4] === want);
    f.go(['w1:p2']); await sleep(20); assert.equal(f.children.length, 1);
    assert.doesNotMatch(JSON.stringify(f.states), /Private|publickey|target/);
  }
});
test('lost events and disconnect reconcile and reconnect; isolated second machine stays authorized', async t => {
  const f = fixture(t);
  f.go(); const c = await start(f);
  await until(() => f.hints.length); c.stdout.write(lost);
  f.m.reconcile('other', 'alpha', 'different', []);
  await until(() => f.children.length === 3);
  assert.equal(f.children[2].stopped, false);
  await until(() => f.children.length === 4);
  assert.ok(f.states.some(v => v[0] === 'rig' && v[4] === 'MACHINE_OFFLINE'));
  await until(() => f.hints.length >= 2);
  f.m.stop('rig'); assert.equal(f.children[3].stopped, true);
  assert.equal(f.children[2].stopped, false);
  await f.m.close(); assert.ok(f.children.every(child => child.stopped));
});
test('timeouts, bad ACKs, malformed or oversized streams free children and never leak data', async t => {
  for (const [frame, want] of [['no', 'MACHINE_INVALID_RESPONSE'],
    ['{"id":"not-ours","result":{"type":"subscription_started"}}', 'MACHINE_INCOMPATIBLE'],
    ['x'.repeat(65537), 'MACHINE_OUTPUT_LIMIT']]) {
    const f = fixture(t); f.go();
    await until(() => f.children.length); const check = f.children[0]; check.stdout.write(marker); check.end(0);
    await until(() => f.children.length === 2); f.children[1].stdout.write(frame + '\n');
    await until(() => f.states.at(-1)?.[4] === want); assert.ok(f.children[1].stopped);
  }
  const f = fixture(t, { handshakeMs: 10, retryMs: 160 }); f.go();
  await until(() => f.states.some(s => s[4] === 'MACHINE_TIMEOUT'));
  f.m.stop('rig'); await sleep(170); assert.equal(f.children.length, 1); assert.ok(f.children[0].stopped);
});
test('worker teardown kills and reaps actual process groups (local Node fixture, never SSH)', {
  skip: !['linux', 'darwin'].includes(process.platform)
}, async t => {
  const children = [];
  const f = fixture(t, { spawnChild: (_file, argv, opts) => {
    const program = argv.at(-1).endsWith('--check') ? 'process.stdout.write("herdr-api-bridge-v1\\n")' :
      "process.stdin.once('data', () => process.stdout.write(" + JSON.stringify(ack) + '));setInterval(()=>{},200)';
    const c = spawn(process.execPath, ['-e', program], opts);
    children.push(c); return c;
  }, killChild: undefined });
  f.go();
  await until(() => f.states.some(v => v[3] === 'live'));
  const child = children[1], stopped = once(child, 'close');
  await f.m.close(); const [code, signal] = await stopped;
  assert.equal(code, null); assert.equal(signal, 'SIGKILL');
});
