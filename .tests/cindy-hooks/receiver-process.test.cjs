'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, fork, spawnSync } = require('node:child_process');
const { once } = require('node:events');

const receiver = path.resolve(__dirname, '../../cindy-hooks/node/receive.cjs');
const options = { encoding: 'utf8', timeout: 10000, windowsHide: true };

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-receiver-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function snapshot(id, revision, state = 'running') {
  return { v: 1, hook_event_name: 'TaskStateChanged', kind: 'snapshot', session_id: id,
    revision, state, turnId: 'turn-' + id };
}

function selection(id, seq) {
  return { ...snapshot(id, 1), hook_event_name: 'SelectedSessionChanged', selectionSeq: seq };
}

function change(id, revision, state, event) {
  return { ...snapshot(id, revision, state), kind: 'change', change: event };
}

function send(file, packet) {
  return execFileSync(process.execPath, [receiver, file], { ...options, input: JSON.stringify(packet) });
}

function read(file) {
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { ...state, sessions: Object.fromEntries(state.sessions) };
}

async function sendTogether(file, packets, preload) {
  const children = packets.map(() => fork(receiver, [file], {
    silent: true, windowsHide: true, execArgv: ['--require', preload],
  }));
  const exits = children.map(child => once(child, 'close'));
  const errors = children.map(() => '');
  children.forEach((child, i) => child.stderr.setEncoding('utf8').on('data', chunk => { errors[i] += chunk; }));
  try {
    // Start each process and let it initialize Node before releasing its stdin.
    await Promise.all(children.map(child => once(child, 'message', { signal: AbortSignal.timeout(10000) })));
    children.forEach((child, i) => child.stdin.end(JSON.stringify(packets[i])));
    const results = await Promise.all(exits);
    results.forEach((result, i) => assert.deepEqual(result, [0, null], `receiver ${i}: ${errors[i]}`));
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await Promise.allSettled(exits);
  }
}

test('eight simultaneous receivers preserve independent sessions, revisions and foreground selection', async t => {
  const directory = temporaryDirectory(t);
  const ready = path.join(directory, 'ready.cjs');
  fs.writeFileSync(ready, "process.send('ready');");
  const distinct = Array.from({ length: 8 }, (_, i) => snapshot('s' + i, i + 1));
  const complete = change('A', 5, 'completed', 'complete');
  const reordered = [
    selection('B', 1), selection('A', 2), complete, snapshot('A', 5, 'completed'),
    change('A', 2, 'waiting_answer', 'wait_answer'), snapshot('A', 1),
    snapshot('B', 3), complete,
  ];
  for (const [name, packets] of [['distinct', distinct], ['reordered', reordered]]) {
    const serial = path.join(directory, name + '-serial.json');
    for (const packet of packets) send(serial, packet);
    const expected = read(serial);
    if (name === 'distinct') {
      assert.equal(Object.keys(expected.sessions).length, 8);
    } else {
      assert.equal(expected.selectedSessionId, 'A');
      assert.equal(expected.selectionSeq, 2);
      assert.equal(expected.view.state, 'completed');
      assert.equal(expected.sessions.A.revision, 5);
      assert.equal(expected.sessions.B.revision, 3);
    }
    for (let round = 0; round < 3; round++) {
      const file = path.join(directory, name + '-' + round + '.json');
      const offset = round * 3;
      await sendTogether(file, packets.slice(offset).concat(packets.slice(0, offset)), ready);
      assert.deepEqual(read(file), expected);
    }
  }
});

function startPausedWriter(directory, file) {
  // Pause the real writer after it has read state and staged its replacement.
  const preload = path.join(directory, 'pause-rename.cjs');
  fs.writeFileSync(preload, `
    const fs = require('node:fs/promises');
    const rename = fs.rename;
    fs.rename = (source, destination) => {
      if (destination !== process.argv[2]) return rename(source, destination);
      process.send('at-rename');
      setInterval(() => {}, 60000);
      return new Promise(() => {});
    };
  `);
  return fork(receiver, [file], { execArgv: ['--require', preload], silent: true, windowsHide: true });
}

async function waitForLock(owner) {
  const atRename = once(owner, 'message', { signal: AbortSignal.timeout(10000) });
  owner.stdin.end(JSON.stringify(snapshot('interrupted', 1)));
  assert.deepEqual(await atRename, ['at-rename', undefined]);
}

test('a live writer excludes peers and killing it releases the state for subsequent delivery', async t => {
  const directory = temporaryDirectory(t);
  const file = path.join(directory, 'state.json');
  send(file, snapshot('seed', 1));
  const owner = startPausedWriter(directory, file);
  const closed = once(owner, 'close');
  try {
    await waitForLock(owner);
    const blocked = spawnSync(process.execPath, [receiver, file], {
      ...options, input: JSON.stringify(snapshot('blocked', 1)),
    });
    assert.ifError(blocked.error);
    assert.equal(blocked.signal, null);
    assert.ok(Number.isInteger(blocked.status) && blocked.status > 0);
    assert.deepEqual(Object.keys(read(file).sessions), ['seed']);
  } finally {
    owner.kill('SIGKILL');
    await closed;
  }
  send(file, snapshot('after', 1));
  assert.deepEqual(Object.keys(read(file).sessions).sort(), ['after', 'seed']);
});

test('Linux can recover a dead writer before its parent reaps the process', { skip: process.platform !== 'linux' }, async t => {
  const directory = temporaryDirectory(t);
  const file = path.join(directory, 'state.json');
  send(file, snapshot('seed', 1));
  const owner = startPausedWriter(directory, file);
  const closed = once(owner, 'close');
  try {
    await waitForLock(owner);
    owner.kill('SIGKILL');
    // Keep this parent's event loop blocked so it cannot reap the child yet.
    const isZombie = () => /^State:\s+Z/m.test(fs.readFileSync(`/proc/${owner.pid}/status`, 'utf8'));
    const deadline = performance.now() + 3000;
    const word = new Int32Array(new SharedArrayBuffer(4));
    while (!isZombie() && performance.now() < deadline) Atomics.wait(word, 0, 0, 10);
    assert.ok(isZombie(), 'owner must be dead but still appear in the process table');
    send(file, snapshot('after', 1));
    assert.ok(isZombie());
    assert.deepEqual(Object.keys(read(file).sessions).sort(), ['after', 'seed']);
  } finally {
    if (!owner.killed) owner.kill('SIGKILL');
    await closed;
  }
});
