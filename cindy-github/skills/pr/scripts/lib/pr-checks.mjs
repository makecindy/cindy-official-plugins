// Shared by the PR snapshot and the on-demand contribution brief. No CLI or cache access.
const PASS_CONCLUSIONS = new Set(['SUCCESS', 'SKIPPED', 'NEUTRAL']);
const FAIL_CONCLUSIONS = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'STALE', 'STARTUP_FAILURE']);
const ACTION_REQUIRED_CONCLUSIONS = new Set(['ACTION_REQUIRED']);
const PENDING_STATES = new Set(['QUEUED', 'IN_PROGRESS', 'PENDING', 'REQUESTED', 'WAITING', 'EXPECTED']);

function isCheckPending(c) {
  if (!c) return false;
  if (c.type === 'CheckRun') return c.status && c.status !== 'COMPLETED';
  if (c.type === 'StatusContext') return PENDING_STATES.has(c.status);
  return PENDING_STATES.has(c.status);
}

function isCheckActionRequired(c) {
  return ACTION_REQUIRED_CONCLUSIONS.has(c?.conclusion);
}

function isCheckFailure(c) {
  if (!c) return false;
  if (c.type === 'StatusContext') return FAIL_CONCLUSIONS.has(c.status);
  if (!c.conclusion) return false;
  return !PASS_CONCLUSIONS.has(c.conclusion) && !isCheckActionRequired(c);
}

/** pending / failed / passed, as the gate's events read it (action-required counts as failed). */
export function checkOutcome(c) {
  if (isCheckPending(c)) return 'pending';
  if (isCheckFailure(c) || isCheckActionRequired(c)) return 'failed';
  return 'passed';
}

/**
 * Keep only the latest run of each check. A re-run adds a new run under the same name and the
 * rollup keeps the old one, so a cancelled or failed attempt that a later run replaced would
 * otherwise count as failing forever (a follow-up woke 91 times on one such leftover).
 */
export function latestChecks(checks, identity = c => `${c.workflowName ?? ''}\u0000${c.name ?? ''}`) {
  const latest = new Map();
  for (const c of checks) {
    const key = identity(c);
    const at = Date.parse(c.startedAt ?? c.completedAt ?? '') || 0;
    const kept = latest.get(key);
    // Queued reruns can have no timestamp yet. The brief supplies GitHub
    // check-run IDs as a tie breaker. Existing PR snapshots use time only.
    const compareIds = kept && (!at || !kept.at || at === kept.at) &&
      Number.isSafeInteger(c.checkRunId) && Number.isSafeInteger(kept.check.checkRunId);
    if (!kept || (compareIds ? c.checkRunId > kept.check.checkRunId : at >= kept.at)) {
      latest.set(key, { at, check: c });
    }
  }
  return [...latest.values()].map((entry) => entry.check);
}

export function summarizeChecks(checks, unavailable, truncated, totalCount) {
  const pendingRuns = checks.filter(isCheckPending);
  const failingRuns = checks.filter(isCheckFailure);
  const actionRequiredRuns = checks.filter(isCheckActionRequired);
  return {
    total: checks.length,
    totalCount,
    pending: pendingRuns.length,
    failed: failingRuns.length,
    actionRequired: actionRequiredRuns.length,
    unavailable,
    truncated,
    pendingRuns,
    failingRuns,
    actionRequiredRuns,
  };
}

export function normalizeCheckRun(x) {
  if (!x || typeof x !== 'object') return null;
  return {
    type: x.__typename || null,
    name: x.name || x.context || null,
    status: x.status || x.state || null,
    conclusion: x.conclusion || null,
    detailsUrl: x.detailsUrl || x.targetUrl || null,
    startedAt: x.startedAt || x.createdAt || null,
    completedAt: x.completedAt || null,
    workflowName: x.workflowName || x.checkSuite?.workflowRun?.workflow?.name || null,
  };
}
