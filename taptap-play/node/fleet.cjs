'use strict';
const { randomBytes, createHash } = require('node:crypto');
const ORIGIN = 'https://ops.play.taptap.com';
const actions = ['status', 'claim', 'takeover', 'drain', 'restart', 'resume', 'rollback', 'resolve'];
const roles = ['dual-a', 'dual-b'];
const idPattern = /^[a-f0-9]{64}$/;
// No inbound host, shell command, OAuth credential or execution flag.
// A result is available only to the originating conversation and worker.
function createFleet(fetchImpl = fetch, now = Date.now) {
  const records = new Map();
  async function post(path, body) {
    const r = await fetchImpl(ORIGIN + path, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!r.ok) throw Error();
    return r.json();
  }
  return async function request({ sessionId, action, role, request_id }) {
    if (typeof sessionId !== 'string' || !sessionId)
      return { ok: false, error: 'missing_session', execution: 'not_executed' };
    for (const [id, rec] of records) if (rec.until <= now()) records.delete(id);
    if (action === 'result') {
      const rec = records.get(request_id);
      if (!rec || rec.sessionId !== sessionId)
        return { ok: false, error: 'check_status_and_audit', execution: 'unknown' };
      try {
        const result = await post('/result', { id: request_id, key: rec.key });
        if (
          !['pending', 'running', 'read', 'executed', 'unknown', 'cancelled', 'not_executed'].includes(
            result.execution,
          )
        )
          throw Error();
        // Select only the documented aggregate fields. Never forward arbitrary remote diagnostics.
        const number = (n) => (Number.isFinite(n) && n >= 0 ? n : null);
        const out = {
          ok: !['unknown', 'not_executed'].includes(result.execution),
          execution: result.execution,
        };
        if (['read', 'executed'].includes(result.execution)) {
          if (!Array.isArray(result.nodes) || result.nodes.length !== 2) throw Error();
          out.ageSeconds = number(result.ageSeconds);
          out.nodes = result.nodes.map((n, i) => {
            if (roles[i] !== n.role || !['unknown', 'paused', 'degraded', 'healthy'].includes(n.state))
              throw Error();
            return {
              role: n.role,
              state: n.state,
              commit: /^[0-9a-f]{12}$/.test(n.commit) ? n.commit : null,
              slots: number(n.slots),
              concurrency: number(n.concurrency),
              diskPercent: number(n.diskPercent),
              claimAgeSeconds: number(n.claimAgeSeconds),
              redline: number(n.redline),
              review: number(n.review),
              completed: { redline: number(n.completed?.redline), review: number(n.completed?.review) },
              owner: ['you', 'another', 'none'].includes(n.owner) ? n.owner : null,
            };
          });
          const q = result.queue;
          out.queue = q
            ? {
                ageSeconds: number(q.ageSeconds),
                waiting: number(q.waiting),
                oldestSeconds: number(q.oldestSeconds),
                reviewQueued: number(q.reviewQueued),
              }
            : null;
        }
        if (!out.ok) out.error = out.execution === 'unknown' ? 'check_status_and_audit' : 'not_executed';
        return out;
      } catch {
        return { ok: false, error: 'check_status_and_audit', execution: 'unknown' };
      }
    }
    if (
      !actions.includes(action) ||
      (action === 'status' ? role !== undefined : !roles.includes(role)) ||
      request_id !== undefined
    )
      return { ok: false, error: 'invalid_action_or_target', execution: 'not_executed' };
    if (records.size >= 128)
      return { ok: false, error: 'too_many_pending_requests', execution: 'not_executed' };
    const key = randomBytes(32).toString('hex');
    try {
      const proof = createHash('sha256').update(key).digest('hex');
      const { id, authorization } = await post('/requests', { proof, action, role: role || 'both' });
      if (typeof id !== 'string' || !idPattern.test(id) || records.has(id)) throw Error();
      if (authorization !== undefined) {
        if (authorization !== 'github-actions' || action !== 'status') throw Error();
        records.set(id, { key, sessionId, until: now() + 300000 });
        // The server selects the protocol only. The repository, ref and workflow are fixed here.
        return {
          ok: true, execution: 'pending', request_id: id, expires_in: 300,
          github_status: {
            owner: 'xindong', repo: 'xd-games', ref: 'main',
            workflow: 'fleet-status.yml', inputs: { request_id: id },
          },
        };
      }
      records.set(id, { key, sessionId, until: now() + 40 * 60000 });
      return {
        ok: true,
        execution: 'pending',
        request_id: id,
        check_code: id.slice(0, 8),
        review_url: ORIGIN + '/review?id=' + id,
        expires_in: 300,
      };
    } catch {
      return { ok: false, error: 'maintenance_service_unavailable', execution: 'not_executed' };
    }
  };
}
module.exports = { createFleet, request: createFleet() };
