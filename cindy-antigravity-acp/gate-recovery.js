'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { permissionHookTemplate } = require('./permission-gate.js');

const supported = process.platform === 'darwin' || process.platform === 'linux';
const templates = [
  { kind: 'curl', command: 'curl' },
  { kind: 'curl', command: '/usr/bin/curl' },
  { kind: 'node', bin: process.execPath },
].map(runner => Buffer.from(permissionHookTemplate(runner)));

function stat(file, type, mode) {
  const s = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!s || !s[type]() || s.uid !== BigInt(process.getuid()) ||
      (mode !== undefined && (s.mode & 0o7777n) !== mode) ||
      (type !== 'isDirectory' && s.nlink !== 1n)) return null;
  return s;
}

const identity = s => [s.dev, s.ino, s.birthtimeNs].join('-');

function layout(dir) {
  const gate = stat(dir, 'isDirectory', 0o700n);
  const agents = path.join(dir, '.agents');
  const folder = gate && stat(agents, 'isDirectory', 0o700n);
  const file = path.join(agents, 'hooks.json');
  const hook = folder && stat(file, 'isFile', 0o600n);
  if (!hook || !templates.some(t => BigInt(t.length) === hook.size)) return null;
  return { file, hook, key: [gate, folder, hook].map(identity).join('_') };
}

// The relay and agy can outlive each other. Publish only after both exist.
// An empty exclusive marker binds both PIDs to these particular inodes.
function recordGateOwners(dir, childPid) {
  if (!supported) return;
  try {
    const files = layout(dir);
    const socket = files && stat(path.join(dir, 'gate.sock'), 'isSocket');
    if (!socket) return;
    const name = `.owner-${process.pid}-${childPid}_${files.key}_${identity(socket)}`;
    fs.writeFileSync(path.join(dir, name), '', { mode: 0o600, flag: 'wx' });
  } catch {
    process.stderr.write('[agy-acp] Gate ownership unavailable. Automatic recovery disabled for this launch.\n');
  }
}

function exited(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}

function inspect(dir) {
  const files = layout(dir);
  if (!files) return null;
  const entries = fs.readdirSync(dir).sort();
  const marker = entries[1];
  if (entries[0] !== '.agents' || !marker || !(entries.length === 2 ||
      (entries.length === 3 && entries[2] === 'gate.sock'))) return null;
  const match = /^\.owner-(\d+)-(\d+)_([\d_-]+)_([\d-]+)$/.exec(marker);
  if (!match || match[3] !== files.key || !exited(Number(match[1])) || !exited(Number(match[2]))) return null;
  const owner = stat(path.join(dir, marker), 'isFile', 0o600n);
  if (owner?.size !== 0n || fs.readdirSync(path.dirname(files.file)).join('/') !== 'hooks.json') return null;
  const socket = path.join(dir, 'gate.sock');
  const present = entries.length === 3;
  if (present) {
    const s = stat(socket, 'isSocket');
    if (!s || identity(s) !== match[4]) return null;
  }
  const fd = fs.openSync(files.file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const data = Buffer.alloc(Number(files.hook.size) + 1);
    if (identity(fs.fstatSync(fd, { bigint: true })) !== identity(files.hook)) return null;
    const bytes = fs.readSync(fd, data);
    if (!templates.some(t => t.equals(data.subarray(0, bytes)))) return null;
  } finally {
    fs.closeSync(fd);
  }
  return { socket, present, file: files.file, key: marker + ':' + identity(owner) + ':' + present };
}

function disconnected({ socket, present }, timeout) {
  if (Buffer.byteLength(socket) >= 104) return false;
  return new Promise(resolve => {
    const client = net.createConnection(socket);
    const timer = setTimeout(() => finish(false), timeout);
    function finish(result) {
      clearTimeout(timer);
      client.destroy();
      resolve(result);
    }
    client.once('connect', () => finish(false));
    client.once('error', error => finish(error.code === (present ? 'ECONNREFUSED' : 'ENOENT')));
  });
}

// No legacy marker means no proof of exit, even after repeated connection failures.
// Never run a hook from disk, unlink a socket, or recursively remove a previous launch.
async function recoverGates(root) {
  if (!supported) return;
  const deadline = performance.now() + 200;
  let directory;
  try {
    const base = fs.realpathSync(root);
    directory = fs.opendirSync(base);
    while (performance.now() < deadline) {
      const entry = directory.readSync();
      if (!entry) break;
      if (!entry.isDirectory() || !/^cindy-agy-gate-[A-Za-z0-9]{6}$/.test(entry.name)) continue;
      const dir = path.join(base, entry.name);
      try {
        const old = inspect(dir);
        const remaining = deadline - performance.now();
        if (!old || remaining <= 0 || !await disconnected(old, Math.min(50, remaining))) continue;
        if (inspect(dir)?.key !== old.key) continue;
        // Only one recovering process can reserve this name. Keep the original for rollback.
        const backup = path.join(dir, '.retired');
        fs.mkdirSync(backup, { mode: 0o700 });
        fs.renameSync(old.file, path.join(backup, 'hooks.json'));
      } catch (error) {
        if (!['ENOENT', 'EEXIST'].includes(error.code)) {
          process.stderr.write('[agy-acp] Skipped inaccessible gate during recovery.\n');
        }
      }
    }
  } catch {
    process.stderr.write('[agy-acp] Gate recovery scan unavailable.\n');
  } finally {
    directory?.closeSync();
  }
}

module.exports = { recordGateOwners, recoverGates };
