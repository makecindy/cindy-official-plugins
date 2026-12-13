const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');

const STALE_MS = 10_000; // Desktop's advisory lock timeout.
const BUSY = new Set(['EEXIST', 'EBUSY', 'EPERM', 'EACCES']);
const NO_LINK = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM']);
const pendingRelease = new Map();

function missing(error) {
  return error.code === 'ENOENT' || error.code === 'ENOTDIR';
}

function readRecord(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 4096) return null;
  const raw = fs.readFileSync(file, 'utf8');
  let owner;
  try { owner = JSON.parse(raw); } catch { /* Allow reclaiming an interrupted publication. */ }
  return { stat, raw, owner };
}

function ownerIsDead(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
}

function staleRecord(file) {
  const record = readRecord(file);
  if (!record || Date.now() - record.stat.mtimeMs <= STALE_MS) return null;
  return Number.isInteger(record.owner?.pid) && record.owner.pid > 0 && !ownerIsDead(record.owner.pid)
    ? null : record;
}

function activeGate(file) {
  try {
    const record = readRecord(file);
    if (!record) return true;
    if (record.owner?.state === 'released') return false;
    if (record.owner?.nonce) {
      try {
        const marker = readRecord(file + '.released')?.owner;
        if (marker?.gateFile === path.basename(file) && marker.nonce === record.owner.nonce) return false;
      } catch (error) {
        if (!missing(error)) throw error;
      }
    }
    return Date.now() - record.stat.mtimeMs <= STALE_MS
      || (Number.isInteger(record.owner?.pid) && record.owner.pid > 0 && !ownerIsDead(record.owner.pid));
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

function reclaimInProgress(lockPath, ownGate) {
  try {
    // Honor legacy Desktop reclaimers, including records we cannot inspect.
    fs.lstatSync(lockPath + '.reclaim');
    return true;
  } catch (error) {
    if (!missing(error)) throw error;
  }
  const dir = lockPath + '.reclaim.d';
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
  return entries.some((entry) => entry.startsWith('gate-') && entry.endsWith('.json')
    && path.join(dir, entry) !== ownGate && activeGate(path.join(dir, entry)));
}

function unlinkBestEffort(file) {
  try { fs.unlinkSync(file); } catch { /* An isolated file cannot block another writer. */ }
}

function release(file, raw) {
  try {
    if (readRecord(file)?.raw === raw) fs.unlinkSync(file);
    pendingRelease.delete(file);
  } catch (error) {
    if (missing(error)) pendingRelease.delete(file);
    else pendingRelease.set(file, raw);
  }
}

function publish(candidate, file, raw) {
  try {
    fs.linkSync(candidate, file);
    return;
  } catch (error) {
    if (!NO_LINK.has(error.code)) throw error;
  }
  // Match Desktop's exclusive file creation on filesystems without hard links.
  const fd = fs.openSync(file, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, raw);
  } catch (error) {
    unlinkBestEffort(file);
    throw error;
  } finally {
    fs.closeSync(fd);
  }
}

function sameFile(left, right) {
  return left && right && left.raw === right.raw && left.stat.dev === right.stat.dev
    && left.stat.ino === right.stat.ino && left.stat.mtimeMs === right.stat.mtimeMs;
}

function reclaimStaleLock(lockPath) {
  const expected = staleRecord(lockPath);
  if (!expected) return false;
  const nonce = randomUUID();
  const dir = lockPath + '.reclaim.d';
  const gate = path.join(dir, 'gate-' + process.pid + '-' + nonce + '.json');
  const isolated = lockPath + '.stale-' + nonce;
  const startedAt = Date.now();
  const raw = JSON.stringify({
    pid: process.pid,
    startedAt,
    nonce,
    processStartIdentity: 'start-ms:' + Math.round(startedAt - process.uptime() * 1000),
    state: 'held',
  });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(gate, raw, { flag: 'wx', mode: 0o600 });
  try {
    // Normal acquirers check the same gate directory before and after publishing.
    if (reclaimInProgress(lockPath, gate) || !sameFile(staleRecord(lockPath), expected)) return false;
    fs.renameSync(lockPath, isolated);
    if (sameFile(readRecord(isolated), expected)) {
      unlinkBestEffort(isolated);
      return true;
    }
    // A competing recovery may have isolated our original candidate first.
    // Preserve any unexpected owner without replacing anybody now at lockPath.
    fs.linkSync(isolated, lockPath);
    unlinkBestEffort(isolated);
    return false;
  } finally {
    release(gate, raw);
    try { fs.rmdirSync(dir); } catch { /* Contenders can still be using this directory. */ }
  }
}

// Match Desktop's advisory lock and hold it around the synchronous read,
// merge and atomic write. Contention has a bounded, process-local fallback.
async function withRateLimitWriteLock(stateFile, update) {
  const lockPath = stateFile + '.lock';
  const nonce = randomUUID();
  const record = JSON.stringify({ pid: process.pid, startedAt: Date.now(), nonce });
  const candidate = lockPath + '.' + nonce + '.tmp';
  const deadline = performance.now() + 500;
  fs.mkdirSync(path.dirname(stateFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(candidate, record, { flag: 'wx', mode: 0o600 });
  try {
    do {
      for (const [file, raw] of pendingRelease) release(file, raw);
      let acquired = false;
      try {
        if (!reclaimInProgress(lockPath)) {
          publish(candidate, lockPath, record);
          acquired = true;
          if (!reclaimInProgress(lockPath)) return update();
        }
      } catch (error) {
        if (acquired || !BUSY.has(error.code)) throw error;
        if (error.code === 'EEXIST') {
          try {
            if (reclaimStaleLock(lockPath)) continue;
          } catch (reclaimError) {
            if (!missing(reclaimError) && !BUSY.has(reclaimError.code)) throw reclaimError;
          }
        }
      } finally {
        if (acquired) release(lockPath, record);
      }
      const left = deadline - performance.now();
      if (left <= 0) break;
      await delay(Math.min(40, left));
    } while (performance.now() < deadline);
  } finally {
    unlinkBestEffort(candidate);
  }
  return null;
}

module.exports = { withRateLimitWriteLock };
