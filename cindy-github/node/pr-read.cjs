const fs = require('node:fs');

async function readFollowSnapshot({ repo, number, scheduleId, runId }, stateDir, fetch) {
  if (typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some(part => /^\.{1,2}$/.test(part))
    || !Number.isSafeInteger(number) || number <= 0) throw new Error('Invalid PR');
  const [owner, name] = repo.split('/');
  const { buildSnapshot } = await import('../skills/pr/scripts/pr-snapshot.mjs');
  const { publishSnapshot } = await import('../skills/pr/scripts/lib/plugin-snapshot.mjs');
  // Send scheduled outcomes through the same single-use channel. Only the
  // gate writes retry/report state, even when the transport fails.
  function handoff(outcome) {
    publishSnapshot(stateDir, { repo, number, fetchedAt: new Date().toISOString(), ...outcome }, scheduleId, runId);
    return { gatePending: true };
  }
  let fixPr = 0;
  if (scheduleId) {
    const { stateFilePath, readSharedRateLimit } = await import('../skills/pr/scripts/pr-heartbeat-gate.mjs');
    let previous;
    try { previous = JSON.parse(fs.readFileSync(stateFilePath(stateDir, repo, number), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    fixPr = previous?.wait?.fixPr || 0;
    const now = Date.now();
    const deferredUntil = Math.max(Number(previous?.snapshotFailureBackoffUntil) || 0,
      readSharedRateLimit(stateDir, now)?.until || 0, readSharedRateLimit(stateDir, now, 'rest')?.until || 0);
    if (deferredUntil > now) return handoff({ deferredUntil });
  }
  const deadline = Date.now() + 22000;
  async function request(endpoint, body) {
    const timeoutMs = deadline - Date.now();
    if (timeoutMs < 1000) throw new Error('PR check timed out');
    const response = await fetch({
      url: 'https://api.github.com/' + endpoint,
      method: body ? 'POST' : 'GET', as: 'text', timeoutMs,
      headers: { Accept: 'application/vnd.github+json', ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
    });
    const headers = response?.headers || {};
    if (response?.status === 429 || (response?.status === 403 &&
        (String(headers['x-ratelimit-remaining']) === '0' || /rate limit/i.test(response.body)))) {
      const retryAt = Number(headers['x-ratelimit-reset']) * 1000 || Date.now() + (Number(headers['retry-after']) || 1800) * 1000;
      throw new Error('[gh-rate-limit] retryAt=' + retryAt + ' bucket=' + (body ? 'graphql' : 'rest'));
    }
    if (response?.status === 401) throw new Error('HTTP 401');
    if (!response?.ok || response.truncated || response.status !== 200) throw new Error('GitHub read failed');
    const value = JSON.parse(response.body);
    if (body && value?.errors?.some(e => e.type === 'RATE_LIMITED' || /rate limit/i.test(e.message))) throw new Error('GraphQL rate limit');
    return value;
  }
  let snapshot;
  try {
    snapshot = await buildSnapshot({ owner, name, repo, number, fixPr }, {
      rest: endpoint => request(endpoint),
      graphql: (query, variables) => request('graphql', { query, variables }),
    });
    if (!snapshot.viewer || snapshot.url?.toLowerCase() !== 'https://github.com/' + repo.toLowerCase() + '/pull/' + number) {
      throw new Error('GitHub viewer or PR not verified');
    }
  } catch (error) {
    if (!scheduleId) throw error;
    // Never forward response bodies, credentials or arbitrary transport errors.
    const safe = /^(?:HTTP 401|GraphQL rate limit|PR check timed out|\[gh-rate-limit\] retryAt=\d+ bucket=(?:rest|graphql))$/;
    return handoff({ pluginFailure: safe.test(error.message) ? error.message : 'GitHub plugin snapshot failed' });
  }
  if (scheduleId || runId) publishSnapshot(stateDir, snapshot, scheduleId, runId);
  else fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.accessSync(stateDir, fs.constants.W_OK);
  return { login: snapshot.viewer };
}

module.exports = { readFollowSnapshot };
