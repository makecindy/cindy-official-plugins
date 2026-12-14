'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const receiver = path.resolve(__dirname, '../../cindy-hooks/node/receive.cjs');
const observation = { v: 1, hook_event_name: 'HarnessEvent', session_id: 'B', kind: 'observation',
  seq: 8, hostEvent: 'did-turn-end', event: 'turn_end' };
const unknown = { state: 'unknown', turnId: null };
const freshSelection = { v: 1, hook_event_name: 'SelectedSessionChanged', kind: 'snapshot',
  session_id: 'B', selectionSeq: 9, revision: 6, turnId: 'turn-b', state: 'completed' };

// Snapshot fixtures are outputs of historical receivers for synthetic sessions A and B.
function loadFixture(t, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'receiver-history-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const original = fs.readFileSync(path.join(__dirname, 'fixtures/receiver-history', name + '.json'));
  fs.writeFileSync(file, original);
  return {
    original, bytes: () => fs.readFileSync(file), state: () => JSON.parse(fs.readFileSync(file)),
    backups: () => fs.readdirSync(dir).filter(n => n.startsWith('state.json.corrupt-'))
      .map(n => fs.readFileSync(path.join(dir, n))),
    send(event, expected) {
      const child = spawnSync(process.execPath, [receiver, file], {
        input: JSON.stringify(event), encoding: 'utf8', timeout: 15000, windowsHide: true,
      });
      assert.ifError(child.error);
      assert.equal(child.status, expected, child.stderr);
    },
  };
}

for (const [name, status] of [['init', 'unknown'], ['clear', 'cleared'], ['selected', 'stale'],
  ['upgraded-selected', 'stale']]) {
  test('0.1.0 on-disk migration: ' + name, t => {
    const f = loadFixture(t, name);
    const old = JSON.parse(f.original);
    f.send(observation, 0);
    const migrated = f.state();
    assert.deepEqual(migrated.sessions, old.sessions);
    assert.equal(migrated.selectionSeq, old.selectionSeq);
    assert.equal(migrated.selectionStatus, status);
    assert.equal(migrated.selectedSessionId, null);
    assert.deepEqual(migrated.view, status === 'cleared' ? null : unknown);
    assert.deepEqual(migrated.lastHarnessEvent, observation);
    assert.deepEqual(f.backups(), []);
  });
}

for (const name of ['init', 'clear']) {
  test('0.1.0 ' + name + ' read by 0.3.0: preserve original until snapshot recovery', t => {
    const f = loadFixture(t, 'upgraded-' + name);
    f.send(observation, 1);
    assert.deepEqual(f.bytes(), f.original);
    assert.deepEqual(f.backups(), []);
    f.send(freshSelection, 0);
    assert.deepEqual(f.backups(), [f.original]); // Includes the old A row and lastHarnessEvent.
    const recovered = f.state();
    assert.equal(recovered.selectionSeq, freshSelection.selectionSeq);
    assert.equal(recovered.selectionStatus, 'selected');
    assert.equal(recovered.selectedSessionId, 'B');
    assert.deepEqual(recovered.view, { revision: 6, state: 'completed', turnId: 'turn-b', needsSnapshot: false });
    assert.deepEqual(new Map(recovered.sessions).get('B'), recovered.view);
    f.send(observation, 0);
    assert.deepEqual(f.state().lastHarnessEvent, observation);
    assert.deepEqual(f.backups(), [f.original]);
  });
}
