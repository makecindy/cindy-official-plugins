// Offline macOS maintenance only. Old gates carry no owner PID or session ID.
// The operator must identify the exact gate and stop its users before confirming.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { permissionHookTemplate } from '../cindy-antigravity-acp/permission-gate.js';

const active = 'hooks.json';
const held = 'hooks.json.cindy-disabled';
const templates = [
  { kind: 'curl', command: 'curl' },
  { kind: 'curl', command: '/usr/bin/curl' },
  { kind: 'node', bin: process.execPath },
].map(permissionHookTemplate);

class Refusal extends Error {}
function check(condition, reason) {
  if (!condition) throw new Refusal(reason);
}

function stat(file, kind, mode) {
  const s = fs.lstatSync(file, { bigint: true });
  check(s.uid === BigInt(process.getuid()) && s[kind]() && (mode === undefined || (s.mode & 0o7777n) === mode),
    'Unexpected owner, type or permissions');
  return s;
}

function inspect(dir, name) {
  const agents = path.join(dir, '.agents');
  const file = path.join(agents, name);
  const gate = stat(dir, 'isDirectory', 0o700n);
  const folder = stat(agents, 'isDirectory', 0o700n);
  const entries = fs.readdirSync(dir).sort().join('/');
  check(entries === '.agents' || entries === '.agents/gate.sock', 'Unexpected gate contents');
  check(fs.readdirSync(agents).join('/') === name, 'Missing hook or conflicting file');
  const socket = entries === '.agents' ? null : stat(path.join(dir, 'gate.sock'), 'isSocket');
  check(!socket || socket.nlink === 1n, 'Linked socket');
  const hook = stat(file, 'isFile', 0o600n);
  check(hook.nlink === 1n && hook.size <= 16384n, 'Linked or oversized hook');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    check(opened.dev === hook.dev && opened.ino === hook.ino, 'Hook replaced');
    const data = Buffer.alloc(Number(hook.size) + 1);
    const count = fs.readSync(fd, data);
    check(count === Number(hook.size) && templates.some(t => Buffer.from(t).equals(data.subarray(0, count))),
      'Unknown hook template');
    const hash = createHash('sha256').update(dir).update(data);
    for (const s of [gate, folder, hook, socket]) {
      if (s) hash.update([s.dev, s.ino, s.birthtimeNs, s.mode].join(':') + '/');
    }
    return { id: hash.digest('hex'), folder, hook, socket };
  } finally {
    fs.closeSync(fd);
  }
}

function probe(dir, socket) {
  const address = path.join(dir, 'gate.sock');
  check(Buffer.byteLength(address) < 104, 'Socket path too long');
  return new Promise((resolve, reject) => {
    const client = net.createConnection(address);
    const timer = setTimeout(() => finish(false), 500);
    function finish(inactive) {
      clearTimeout(timer);
      client.destroy();
      if (inactive) resolve();
      else reject(new Refusal('Gate is live or its state is uncertain'));
    }
    client.once('connect', () => finish(false));
    client.once('error', error => finish(error.code === (socket ? 'ECONNREFUSED' : 'ENOENT')));
  });
}

// Node rename() replaces a destination. Use macOS RENAME_EXCL in the pinned
// working directory, checking the source again after the helper starts.
const rename = `
ObjC.import('Foundation');
ObjC.bindFunction('renamex_np', ['int', ['char *', 'char *', 'unsigned int']]);
function run(args) {
  function matches(file, dev, ino) {
    const attrs = $.NSFileManager.defaultManager.attributesOfItemAtPathError(file, null);
    return attrs.objectForKey($.NSFileSystemNumber).stringValue.js === dev &&
           attrs.objectForKey($.NSFileSystemFileNumber).stringValue.js === ino;
  }
  if (!matches('.', args[2], args[3]) || !matches(args[0], args[4], args[5]) ||
      $.renamex_np(args[0], args[1], 4) !== 0) throw Error('Rename refused');
}`;

async function main([action, dir, confirmation, id, ...extra]) {
  check(process.platform === 'darwin', 'Only macOS is supported');
  const preview = action === 'inspect';
  check(preview ? !confirmation : (['isolate', 'restore'].includes(action) &&
    confirmation === '--verified-owner-and-stopped' && id && !extra.length),
    'Use inspect DIR or isolate|restore DIR --verified-owner-and-stopped ID');
  check(dir && /^cindy-agy-gate-[a-zA-Z0-9]{6}$/.test(path.basename(dir)) &&
    path.dirname(dir) === fs.realpathSync(os.tmpdir()) && fs.realpathSync(dir) === dir,
    'Expected one canonical gate directly under the temporary root');
  const agents = path.join(dir, '.agents');
  const from = action === 'restore' ? held : active;
  const to = from === active ? held : active;
  const before = inspect(dir, from);
  await probe(dir, before.socket);
  if (preview) {
    console.log('Candidate ID:', before.id);
    console.log('Offline ownership cannot be inferred. Verify the task and stop all users before proceeding.');
    return;
  }
  check(id === before.id, 'Candidate identity changed');
  process.chdir(agents);
  await probe(dir, before.socket);
  const current = inspect(dir, from);
  check(current.id === id, 'Gate changed during inspection');
  const args = [current.folder, current.hook].flatMap(s => [String(s.dev), String(s.ino)]);
  const result = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', rename, from, to, ...args],
    { timeout: 3000, env: { PATH: '/usr/bin:/bin' } });
  check(result.status === 0, 'Exclusive rename not confirmed. Check both names before retrying');
  check(inspect(dir, to).id === id, 'Identity changed after rename. Stop and inspect');
  console.log(action === 'restore' ? 'Hook restored' : 'Hook isolated. Keep the candidate ID for restore.');
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Refusal ? error.message : 'Recovery stopped: ' + (error.code || 'unexpected failure'));
  process.exitCode = 1;
});
