'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const receiver = path.resolve(__dirname, '../../cindy-hooks/node/receive.cjs');
const snapshot = { v: 1, hook_event_name: 'TaskStateChanged', kind: 'snapshot', session_id: 'A',
  revision: 7, turnId: 'turn-1', state: 'completed' };
const change = { ...snapshot, kind: 'change', change: 'complete' };
const observation = { v: 1, hook_event_name: 'HarnessEvent', session_id: 'A', kind: 'observation',
  seq: 4, hostEvent: 'did-turn-end', event: 'turn_end' };
const unknown = { turnId: null, state: 'unknown' };
const row = { revision: 5, state: 'running', turnId: 'turn-1', needsSnapshot: false };
const base = { selectionSeq: 3, selectedSessionId: 'B', selectionStatus: 'selected',
  sessions: [['B', row]], view: row, lastHarnessEvent: observation };

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receiver-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  function send(event, success) {
    const child = spawnSync(process.execPath, [receiver, file], {
      input: JSON.stringify(event), encoding: 'utf8', windowsHide: true, timeout: 15000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, success ? 0 : 1, child.stderr);
    return child;
  }
  const backups = () => fs.readdirSync(dir).filter(name => name.startsWith('state.json.corrupt-'))
    .map(name => fs.readFileSync(path.join(dir, name)));
  return { file, send, backups, read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

for (const [name, original] of [
  ['array', '[]'], ['null', 'null'], ['truncated', '{"sessions":'],
  ['invalid UTF-8', Buffer.from([0x7b, 0xff])],
  ['selection counter', JSON.stringify({ ...base, selectionSeq: '3' })],
  ['selection status', JSON.stringify({ ...base, selectionStatus: 'cleared' })],
  ['clear without a selection event', JSON.stringify({ ...base, selectionSeq: 0,
    selectedSessionId: null, selectionStatus: 'cleared', view: null })],
  ['legacy clear has no view evidence', JSON.stringify({ selectionSeq: 3, selectedSessionId: null,
    sessions: [] })],
  ['selected session has no cache row', JSON.stringify({ ...base, sessions: [] })],
  ['view contradicts selected cache row', JSON.stringify({ ...base, view: { ...row, state: 'completed' } })],
  ['unknown placeholder has row metadata', JSON.stringify({ ...base, selectedSessionId: null,
    selectionStatus: 'unknown', view: { ...unknown, needsSnapshot: 'false' } })],
  ['session cache', JSON.stringify({ ...base, sessions: {} })],
  ['duplicate session ID', JSON.stringify({ ...base, sessions: [['B', row], ['B', row]] })],
  ['session revision', JSON.stringify({ ...base, sessions: [['B', { ...row, revision: -1 }]] })],
]) {
  test('damaged receiver file: ' + name, t => {
    const { file, send, read, backups } = fixture(t);
    const bytes = Buffer.from(original);
    fs.writeFileSync(file, bytes);
    send(change, false);
    assert.deepEqual(fs.readFileSync(file), bytes);
    send(snapshot, true);
    assert.deepEqual(backups(), [bytes]);
    const recovered = read();
    assert.equal(recovered.selectionStatus, 'unknown');
    assert.deepEqual(recovered.view, unknown);
    assert.equal(new Map(recovered.sessions).get('A').revision, 7);
    send(observation, true);
    assert.deepEqual(read().lastHarnessEvent, observation);
    assert.deepEqual(backups(), [bytes]);
  });
}

test('only a valid v1 snapshot can replace a corrupt file', t => {
  const { file, send, read, backups } = fixture(t);
  fs.writeFileSync(file, 'null');
  const selection = { v: 1, hook_event_name: 'SelectedSessionChanged', kind: 'snapshot',
    selectionSeq: 8, session_id: null, selectionStatus: 'stale' };
  for (const event of [observation, { ...snapshot, v: 2 }, { ...snapshot, change: 'complete' },
    { ...snapshot, revision: null }, { ...selection, selectionStatus: 'typo' }]) {
    send(event, false);
    assert.equal(fs.readFileSync(file, 'utf8'), 'null');
    assert.deepEqual(backups(), []);
  }
  send(selection, true);
  assert.equal(read().selectionStatus, 'stale');
  assert.deepEqual(read().view, unknown);
  assert.deepEqual(backups(), [Buffer.from('null')]);
});

test('current files preserve selection, observations and newer cached revisions', t => {
  const { file, send, read, backups } = fixture(t);
  fs.writeFileSync(file, JSON.stringify(base));
  send({ ...snapshot, session_id: 'B', revision: 4 }, true);
  assert.deepEqual(read(), base);
  send(snapshot, true);
  assert.deepEqual(new Map(read().sessions).get('B'), row);
  assert.deepEqual(read().view, row);
  assert.deepEqual(backups(), []);
});

test('historical files retain cache and counters while recomputing the foreground', t => {
  const { file, send, read, backups } = fixture(t);
  for (const [id, seq, status] of [['B', 4, 'stale'], [null, 0, 'unknown'], [null, 4, 'cleared']]) {
    fs.writeFileSync(file, JSON.stringify({ selectionSeq: seq, selectedSessionId: id, sessions: [['B', row]],
      view: id === null ? null : row }));
    send(snapshot, true);
    const migrated = read();
    assert.equal(migrated.selectionStatus, status);
    assert.equal(migrated.selectedSessionId, null);
    assert.equal(migrated.selectionSeq, seq);
    assert.deepEqual(new Map(migrated.sessions).get('B'), row);
    assert.deepEqual(migrated.view, status === 'cleared' ? null : unknown);
  }
  assert.deepEqual(backups(), []);
});

test('read-only state and a non-file destination fail without losing data', t => {
  const { file, send, backups } = fixture(t);
  for (const original of [JSON.stringify(base), '[]']) {
    fs.writeFileSync(file, original);
    fs.chmodSync(file, 0o444);
    try {
      send(snapshot, false);
      assert.equal(fs.readFileSync(file, 'utf8'), original);
      assert.deepEqual(backups(), []);
    } finally { fs.chmodSync(file, 0o600); }
  }
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  send(snapshot, false);
  assert.ok(fs.statSync(file).isDirectory());
  assert.deepEqual(backups(), []);
});
