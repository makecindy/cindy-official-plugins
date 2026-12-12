'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const plugin = path.resolve(__dirname, '../../cindy-hooks');
const observation = { v: 1, hook_event_name: 'HarnessEvent', kind: 'observation',
  session_id: 'background', seq: 17, event: 'turn_end', hostEvent: 'did-turn-end' };
const selected = { v: 1, hook_event_name: 'SelectedSessionChanged', kind: 'snapshot',
  selectionSeq: 5, session_id: 'previous', revision: 3, turnId: 'turn-1', state: 'running' };
const snapshot = { ...selected, selectionSeq: 9, session_id: 'recovered', revision: 8,
  turnId: 'turn-2', state: 'completed' };
const withdrawn = status => ({ v: 1, hook_event_name: 'SelectedSessionChanged', kind: 'snapshot',
  selectionSeq: 5, session_id: null, selectionStatus: status });

function insideFixture(dir, filename) {
  const root = fs.realpathSync.native(dir);
  return fs.realpathSync.native(filename).startsWith(root + path.sep);
}

test('receipt path check accepts local aliases and rejects sibling and escaping paths', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'receiver-boundary-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'home'), sibling = path.join(base, 'home-other');
  for (const dir of [root, sibling]) {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'state.json'), '{}');
  }
  const alias = path.join(base, 'alias'), escape = path.join(root, 'escape');
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(root, alias, type);
  fs.symlinkSync(sibling, escape, type);
  assert.equal(insideFixture(alias, path.join(root, 'state.json')), true);
  assert.equal(insideFixture(root, path.join(sibling, 'state.json')), false);
  assert.equal(insideFixture(root, path.join(escape, 'state.json')), false);
});

// Only the desktop spawnEntry transport is substituted. Record the real receiver's exit
// code before the worker maps child failures to a public dispatch receipt.
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receiver-worker-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bridge = path.join(dir, 'bridge.cjs');
  const trace = path.join(dir, 'receipt.json');
  fs.writeFileSync(bridge, `
    const fs = require('node:fs'), path = require('node:path');
    global.__CINDY_NODE__ = { spawnEntry(entry, args) {
      if (entry !== 'node/receive.cjs') throw Error('unexpected entry');
      const child = require('node:child_process').spawn(process.execPath,
        [path.join(process.env.PLUGIN_DIR, entry), ...args], {windowsHide:true});
      child.once('close', exit => fs.writeFileSync(process.env.EXIT_TRACE,
        JSON.stringify({exit, file:args[0]})));
      return child;
    }};
  `);
  const env = { ...process.env, HOME: dir, USERPROFILE: dir, LOCALAPPDATA: dir,
    XDG_STATE_HOME: dir, PLUGIN_DIR: plugin, EXIT_TRACE: trace };
  let producerId;
  function open() {
    const opened = spawnSync(process.execPath, [path.join(plugin, 'node/worker.cjs')], {
      env, encoding: 'utf8', windowsHide: true, timeout: 15000,
      input: JSON.stringify({ id: 0, method: 'counter_open',
        params: { revisionHigh: null, selectionSeq: null, configPath: '' } }) + '\n',
    });
    assert.ifError(opened.error);
    assert.equal(opened.status, 0, opened.stderr);
    const counters = JSON.parse(opened.stdout).result;
    assert.equal(counters.ok, true, counters.code);
    producerId = counters.producerId;
    return counters;
  }
  function dispatch(event) {
    fs.rmSync(trace, {force:true});
    const child = spawnSync(process.execPath, ['-r', bridge, path.join(plugin, 'node/worker.cjs')], {
      env, encoding: 'utf8', windowsHide: true, timeout: 15000,
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'dispatch',
        params: { event, producerId } }) + '\n',
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    const receipt = JSON.parse(fs.readFileSync(trace));
    assert.ok(insideFixture(dir, receipt.file));
    return { ...receipt, result: JSON.parse(child.stdout).result };
  }
  open();
  return { open, dispatch };
}

function backupBytes(file) {
  const dir = path.dirname(file);
  return fs.readdirSync(dir).filter(n => n.startsWith(path.basename(file) + '.corrupt-'))
    .map(n => fs.readFileSync(path.join(dir, n)));
}

const ok = { ok: true, delivered: 1 };
for (const [label, initial, damage] of [
  ...['unknown', 'stale'].map(status => ['missing selectionStatus after ' + status,
    withdrawn(status), state => { delete state.selectionStatus; }]),
  ['negative view revision', selected, state => { state.view.revision = -1; }],
  ['non-boolean view needsSnapshot', selected, state => { state.view.needsSnapshot = 'false'; }],
]) {
  test('real worker preserves damaged state: ' + label, t => {
    const { open, dispatch } = fixture(t);
    const seed = dispatch(initial);
    assert.equal(seed.exit, 0);
    assert.deepEqual(seed.result, ok);
    const file = seed.file;
    const state = JSON.parse(fs.readFileSync(file));
    assert.equal(state.selectionStatus, initial.selectionStatus ?? 'selected');
    assert.equal(state.view.state, initial.state ?? 'unknown');
    damage(state);
    const before = Buffer.from(JSON.stringify(state));
    fs.writeFileSync(file, before);

    const resumed = open();
    assert.equal(resumed.selectionSeq, initial.selectionSeq);
    assert.equal(resumed.revisionHigh, initial.revision ?? 0);
    assert.deepEqual(resumed.receiverSessions, []);
    assert.deepEqual(fs.readFileSync(file), before);
    const observed = dispatch(observation);
    const after = fs.readFileSync(file);
    assert.equal(observed.exit, 1);
    assert.deepEqual(observed.result, { ok: false, code: 'HOOK_FAILED', failed: 1, delivered: 0 });
    assert.deepEqual(after, before);
    assert.deepEqual(backupBytes(file), []);

    const recovered = dispatch(snapshot);
    const repaired = fs.readFileSync(file);
    const saved = backupBytes(file);
    assert.equal(recovered.exit, 0);
    assert.deepEqual(recovered.result, ok);
    assert.deepEqual(saved, [before]);
    const next = JSON.parse(repaired);
    assert.equal(next.selectionStatus, 'selected');
    assert.equal(next.selectedSessionId, snapshot.session_id);
    assert.equal(next.selectionSeq, snapshot.selectionSeq);
    assert.deepEqual(next.view, { revision: snapshot.revision, turnId: snapshot.turnId,
      state: snapshot.state, needsSnapshot: false });
    assert.deepEqual(next.sessions, [[snapshot.session_id, next.view]]);
    const latest = open();
    assert.equal(latest.selectionSeq, snapshot.selectionSeq);
    assert.equal(latest.revisionHigh, snapshot.revision);
    const ordinary = dispatch(observation);
    assert.equal(ordinary.exit, 0);
    assert.deepEqual(ordinary.result, ok);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)).lastHarnessEvent, observation);
    assert.deepEqual(backupBytes(file), [before]);
  });
}
