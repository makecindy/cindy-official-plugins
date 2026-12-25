const fs = require('node:fs');

async function readFollowSnapshot({ repo, number, scheduleId, runId }, stateDir, fetch) {
  if (typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.split('/').some(part => /^\.{1,2}$/.test(part))
    || !Number.isSafeInteger(number) || number <= 0) throw new Error('Invalid PR');
  const [owner, name] = repo.split('/');
  const { buildSnapshot } = await import('../skills/pr/scripts/pr-snapshot.mjs');
  const { publishSnapshot } = await import('../skills/pr/scripts/lib/plugin-snapshot.mjs');
  let fixPr = 0;
  if (scheduleId) {
    const { stateFilePath } = await import('../skills/pr/scripts/pr-heartbeat-gate.mjs');
    try { fixPr = JSON.parse(fs.readFileSync(stateFilePath(stateDir, repo, number), 'utf8')).wait?.fixPr || 0; } catch {}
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
    if (!response?.ok || response.truncated || response.status !== 200) throw new Error('GitHub read failed');
    return JSON.parse(response.body);
  }
  const snapshot = await buildSnapshot({ owner, name, repo, number, fixPr }, {
    rest: endpoint => request(endpoint),
    graphql: (query, variables) => request('graphql', { query, variables }),
  });
  if (!snapshot.viewer || snapshot.url?.toLowerCase() !== 'https://github.com/' + repo.toLowerCase() + '/pull/' + number) {
    throw new Error('GitHub viewer or PR not verified');
  }
  if (scheduleId || runId) publishSnapshot(stateDir, snapshot, scheduleId, runId);
  else fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.accessSync(stateDir, fs.constants.W_OK);
  return { login: snapshot.viewer };
}

module.exports = { readFollowSnapshot };
