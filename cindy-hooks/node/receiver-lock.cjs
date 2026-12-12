'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');

// Windows can briefly deny a new lookup while deletion of the previous
// directory is pending. Retry shared-directory inspection within the deadline.
const deleting = error => process.platform === 'win32' && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code);

// The shared directory is published with a unique owner marker already inside.
// A nonempty directory cannot be replaced by another contender's rename.
async function removeEmpty(dir) {
  try { await fs.rmdir(dir); }
  catch (error) {
    // Another contender may already have removed or acquired the directory.
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code) && !deleting(error)) throw error;
  }
}

async function release(dir, marker) {
  try { await fs.unlink(path.join(dir, marker)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await removeEmpty(dir);
}

async function linuxProcess(pid) {
  try {
    const stat = await fs.readFile('/proc/' + pid + '/stat', 'utf8');
    // The parenthesized command can contain spaces and right parentheses.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { status: fields[0], startTicks: fields[19] };
  } catch { return null; } // A restricted procfs leaves the PID check in force.
}

async function checkOwner(dir) {
  try {
    if (!(await fs.lstat(dir)).isDirectory()) throw new Error('Invalid receiver lock directory');
    const entries = await fs.readdir(dir);
    if (!entries.length) return removeEmpty(dir);
    const match = /^([1-9]\d*)-(\d+|na)-[a-f0-9-]{36}$/.exec(entries[0]);
    if (entries.length !== 1 || !match) throw new Error('Invalid receiver lock owner');
    try { process.kill(Number(match[1]), 0); }
    catch (error) {
      if (error.code === 'ESRCH') return await release(dir, entries[0]);
      else if (error.code !== 'EPERM') throw error;
    }
    if (process.platform === 'linux' && match[2] !== 'na') {
      const owner = await linuxProcess(match[1]);
      if (owner && (owner.startTicks !== match[2] || ['Z', 'X'].includes(owner.status))) {
        await release(dir, entries[0]);
      }
    }
  } catch (error) {
    if (error.code !== 'ENOENT' && !deleting(error)) throw error;
  }
}

async function withStateLock(filename, update, waitMs = 2500) {
  const dir = filename + '.lock';
  const identity = process.platform === 'linux' ? await linuxProcess(process.pid) : null;
  const marker = [process.pid, identity?.startTicks ?? 'na', randomUUID()].join('-');
  const staging = dir + '.' + marker;
  await fs.mkdir(staging, { mode: 0o700 });
  let owned = false;
  try {
    await fs.writeFile(path.join(staging, marker), '', { flag: 'wx', mode: 0o600 });
    // Leave room for the write within the worker's four-second delivery limit.
    const deadline = performance.now() + waitMs;
    while (!owned) {
      try {
        await fs.rename(staging, dir);
        owned = true;
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EACCES'].includes(error.code) && !deleting(error)) throw error;
        if (performance.now() >= deadline) throw new Error('Receiver state lock unavailable', { cause: error });
        await checkOwner(dir);
        await sleep(10 + Math.random() * 20);
      }
    }
    return await update();
  } finally {
    // Never recursively remove a shared path. A late cleaner can unlink only
    // the observed owner's unique marker, never the next owner's marker.
    await release(owned ? dir : staging, marker);
  }
}

module.exports = { withStateLock };
