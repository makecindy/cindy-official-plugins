import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ttl = 180_000;

function location(dir, repo, number, scheduleId, runId) {
  if (![scheduleId, runId].every(id => typeof id === 'string' && id.length && id.length <= 128)) {
    throw new Error('Missing PR schedule identity');
  }
  const key = createHash('sha256').update(JSON.stringify([repo.toLowerCase(), number, scheduleId, runId])).digest('hex');
  return path.join(dir, '.follow-' + key);
}

export function publishSnapshot(dir, snapshot, scheduleId, runId) {
  const file = location(dir, snapshot.repo, snapshot.number, scheduleId, runId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 });
  setTimeout(() => fs.unlink(file, () => {}), ttl).unref();
}

export function consumeSnapshot(dir, repo, number, trigger) {
  const file = location(dir, repo, number, trigger?.scheduleId, trigger?.runId);
  let fd;
  try { fd = fs.openSync(file, 'r'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    fs.unlinkSync(file);
    const snapshot = JSON.parse(fs.readFileSync(fd, 'utf8'));
    const age = Date.now() - Date.parse(snapshot.fetchedAt);
    if (!(age >= 0 && age < ttl) || snapshot.repo.toLowerCase() !== repo.toLowerCase() || snapshot.number !== number) {
      throw new Error('Stale or mismatched PR snapshot');
    }
    return snapshot;
  } finally {
    fs.closeSync(fd);
  }
}
