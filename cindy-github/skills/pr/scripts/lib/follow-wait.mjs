/** A model's scoped wait, stored in the existing PR gate state. No timers or I/O here. */
export function checkOutcome(check) {
  if (check?.outcome) return check.outcome;
  const status = String(check?.status ?? '').toUpperCase();
  const conclusion = String(check?.conclusion ?? '').toUpperCase();
  if (check?.type === 'StatusContext') {
    if (['PENDING', 'EXPECTED'].includes(status)) return 'pending';
    return ['FAILURE', 'ERROR'].includes(status) ? 'failed' : 'passed';
  }
  if (status && status !== 'COMPLETED') return 'pending';
  if (!conclusion) return 'pending';
  return ['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(conclusion) ? 'passed' : 'failed';
}

export const checkAttempt = (c) => JSON.stringify([c.detailsUrl ?? '', c.startedAt ?? '', c.completedAt ?? '']);
export const checkKey = (check) => JSON.stringify([check.workflowName || '', check.name]);

/** Only observations, never an inferred instruction from a PR comment. Keep these on each watch
 * so acknowledging a slow round cannot silence events that arrived after that round was released. */
export function waitFacts(snap) {
  return {
    headSha: snap.latestCommitOid ?? null,
    complete: !snap.gate?.truncated && !snap.checksSummary?.unavailable && !snap.checksSummary?.truncated
      && !snap.reviewThreads?.truncated,
    checks: (snap.checks ?? []).filter((c) => c.name).map((c) => ({
      name: c.name, workflowName: c.workflowName || '', outcome: checkOutcome(c),
      ...(c.required === true ? { required: true } : c.required === false ? { required: false } : {}),
      ...(c.expected ? { expected: true } : {}),
      attempt: checkAttempt(c),
    })),
    threads: (snap.reviewThreads?.nodes ?? []).map((t) => ({
      id: t.id, resolved: Boolean(t.isResolved), outdated: Boolean(t.isOutdated),
    })),
    reviewDecision: snap.reviewDecision ?? null,
    blockers: snap.blockers ?? [],
  };
}

const KINDS = new Set(['human', 'baseline', 'checks', 'retry']);
/** Waits for something outside the PR to change: the program paces them, starting often and
 * slowing down while the same blocker stays put. The model may ask for an earlier look, never a later one. */
export const BACKOFF_KINDS = new Set(['baseline', 'retry']);
export const BACKOFF_STEPS_MIN = [15, 30, 60, 120, 240, 480, 720];
/** A baseline wait looks at the base this soon after it moves, batching further base commits. */
export const BASE_RECHECK_MS = 60 * 60_000;

/** The blocker a wait is about: its failing checks and open threads, independent of attempts. */
const blockerKey = (wait) => JSON.stringify([
  wait.checks.filter((c) => c.outcome === 'failed').map(checkKey).sort(),
  wait.threads.filter((t) => !t.resolved).map((t) => t.id).sort(),
]);

// Only the investigator can confirm a shared cause. A matching workflow alone is insufficient.
function confirmedExpansion(wait, prior) {
  if (!wait.failureKey || wait.threads.length || prior.threads.length) return false;
  const old = prior.checks.filter(c => c.outcome === 'failed');
  const current = wait.checks.filter(c => c.outcome === 'failed');
  return old.length < current.length && old.every(c => current.some(n => checkKey(n) === checkKey(c)
    && n.attempt === c.attempt)) && current.every(c => old.some(o => o.workflowName === c.workflowName));
}

/** Next backoff step: renewing the same blocker on the same head moves one step slower. */
function backoffStep(wait, prior) {
  const continued = prior && BACKOFF_KINDS.has(prior.kind) && prior.headSha === wait.headSha
    && Number.isInteger(prior.step) && prior.failureKey === wait.failureKey && prior.fixPr === wait.fixPr
    && (blockerKey(prior) === blockerKey(wait) || confirmedExpansion(wait, prior));
  return continued ? Math.min(prior.step + 1, BACKOFF_STEPS_MIN.length - 1) : 0;
}

/** An absorbed base commit brings a baseline wait's review forward, at most BASE_RECHECK_MS away. */
export function baseMovedWait(wait, now) {
  if (!wait || wait.kind !== 'baseline' || wait.until === null || wait.until === undefined) return wait;
  const until = Math.min(wait.until, now + BASE_RECHECK_MS);
  return { ...wait, until, baseMovedAt: wait.baseMovedAt ?? now };
}
/** A verdict about a failure, conflict, behind-base requirement, or open thread goes stale; a plain pending approval does not. */
export const HUMAN_REVIEW_MS = 24 * 3_600_000;
const HUMAN_SET_ASIDE_BLOCKERS = new Set(['merge_conflict', 'branch_behind_base']);
export const setsAside = (wait) => wait.kind === 'human'
  && (wait.checks.some((c) => c.outcome === 'failed')
    || wait.threads.some((t) => !t.resolved)
    || (wait.blockers ?? []).some((b) => HUMAN_SET_ASIDE_BLOCKERS.has(b)));

/** When the model must look again; null = relevant events only (a plain approval or merge wait).
 * Waits recorded before the daily review stored `until: null` for set-aside failures too. */
export function waitDueAt(wait) {
  if (wait.until !== null && wait.until !== undefined) return wait.until;
  return setsAside(wait) ? wait.createdAt + HUMAN_REVIEW_MS : null;
}

/** A failing check this wait already accounts for: its further attempts are the wait's news. */
export function handledFailure(wait, check) {
  const key = checkKey({ name: check.name, workflowName: check.workflowName || '' });
  return Boolean(wait) && wait.checks.some((old) => old.outcome === 'failed' && checkKey(old) === key);
}

export function waitIsDue(wait, now) {
  const at = wait ? waitDueAt(wait) : null;
  return at !== null && now >= at;
}

/** Currently failing checks on `facts` that are not accounted for by `checks`. */
export function uncoveredFailedChecks(checks, facts) {
  if (!facts?.complete) return [];
  const listed = new Set((checks ?? []).filter((c) => c?.outcome === 'failed').map(checkKey));
  return (facts.checks ?? []).filter((c) => c.outcome === 'failed' && !listed.has(checkKey(c)));
}

const formatWaitCheckLabel = (c) => (c.workflowName ? `${c.workflowName} / ${c.name}` : c.name);

/** Whether `wait` accounts for every currently failing check on the same head in `watch`. */
export function waitCoversFailedChecks(wait, watch) {
  if (!wait || !watch || !wait.headSha || wait.headSha !== watch.headSha) return false;
  const facts = watch.waitFacts;
  if (!facts?.complete || facts.headSha !== wait.headSha) return false;
  const failed = (facts.checks ?? []).filter((c) => c.outcome === 'failed');
  return failed.every((c) => (wait.checks ?? []).some((old) =>
    checkKey(old) === checkKey(c) && old.attempt === c.attempt && old.outcome === 'failed'));
}

/**
 * A baseline wait whose named checks have already finished failing, with no named review threads
 * and no unhandled failures/conflicts/queue problems. It waits on a base-branch fix rather than
 * running CI on the old head, so scheduled polls can slow down to `backoff` (15m) and use the
 * lightweight probe between 30-minute full reads.
 */
export function isSettledBaselineWait(previous) {
  const wait = previous?.wait;
  const watch = previous?.watch;
  if (!wait || wait.kind !== 'baseline' || !watch) return false;
  if (previous.inFlight || watch.conflicting || (watch.queueProblems ?? []).length > 0) return false;
  if (watch.failureCompletionOwed || watch.inventoryRecoveryOwed) return false;
  if ((wait.threads ?? []).length > 0) return false;
  if ((wait.checks ?? []).some((c) => c.outcome === 'pending' || c.expected)) return false;
  return waitCoversFailedChecks(wait, watch);
}

/**
 * A backed-off retry wait (`step >= 1`, i.e., 30m–12h exponential backoff) with no running/pending
 * checks or merge-queue problems (for example, waiting hours on a local worktree lock or external
 * dependency) slows scheduled polling to `backoff` and allows lightweight `--probe` checks between
 * full rereads; webhook events and the explicit `wait.until` deadline still wake immediately.
 */
export function isPassiveRetryWait(previous) {
  const wait = previous?.wait;
  const watch = previous?.watch;
  if (!wait || wait.kind !== 'retry' || !watch) return false;
  if (!Number.isInteger(wait.step) || wait.step < 1) return false;
  if (previous.inFlight || (watch.queueProblems ?? []).length > 0) return false;
  if (watch.failureCompletionOwed || watch.inventoryRecoveryOwed) return false;
  if ((wait.checks ?? []).some((c) => c.outcome === 'pending' || c.expected)) return false;
  if ((wait.checks ?? []).length > 0) return waitCoversFailedChecks(wait, watch);
  return (watch.failedChecks ?? []).length === 0;
}

/**
 * Optional slow-check extension interval (60m -> 120m) when a timed `checks` wait expires
 * while every awaited check is explicitly non-required (`required === false`) and still running,
 * and all required checks have already passed with zero actionable failures/threads/conflicts.
 */
export const OPTIONAL_CHECKS_WAIT_EXTEND_STEPS_MS = [60 * 60_000, 120 * 60_000];

export function isOptionalPendingChecksWait(wait, snap) {
  if (!wait || wait.kind !== 'checks' || !Array.isArray(wait.checks) || wait.checks.length === 0) return false;
  if (!snap || snap.merged || snap.closed || snap.isDraft) return false;
  if (snap.gate?.truncated || snap.gate?.requiredChecksUnavailable) return false;
  if (snap.checksSummary?.unavailable || snap.checksSummary?.truncated) return false;
  if (snap.reviewThreads?.truncated) return false;
  if ((Number(snap.checksSummary?.failed) || 0) > 0) return false;
  if ((Number(snap.checksSummary?.actionRequired) || 0) > 0) return false;
  const activeThreads = Number(snap.reviewThreads?.activeUnresolvedCount ?? snap.reviewThreads?.unresolvedCount) || 0;
  if (activeThreads > 0) return false;
  if (snap.mergeable === false || snap.mergeable === 'CONFLICTING' || snap.mergeStateStatus === 'DIRTY') return false;
  const liveChecks = snap.checks ?? [];
  if (liveChecks.some((c) => c.required === true && checkOutcome(c) !== 'passed')) return false;
  return wait.checks.every((old) => {
    const matches = liveChecks.filter((c) => checkKey({ name: c.name, workflowName: c.workflowName || '' }) === checkKey(old));
    return matches.length > 0 && matches.every((c) => c.required === false && checkOutcome(c) === 'pending');
  });
}

export function extendOptionalChecksWait(wait, now) {
  const step = Math.min(Number(wait.optionalExtendStep) || 0, OPTIONAL_CHECKS_WAIT_EXTEND_STEPS_MS.length - 1);
  const extendMs = OPTIONAL_CHECKS_WAIT_EXTEND_STEPS_MS[step];
  return {
    ...wait,
    until: now + extendMs,
    optionalExtendStep: Math.min(step + 1, OPTIONAL_CHECKS_WAIT_EXTEND_STEPS_MS.length - 1),
  };
}

/**
 * Whether a base-branch commit alone would be absorbed as a no-op under the current wait.
 * A baseline wait still lets the first base commit through so `baseMovedAt` is recorded and the
 * review deadline is pulled within an hour; subsequent base commits on that wait are absorbed.
 */
export function waitAbsorbsBase(previous) {
  const wait = previous?.wait;
  if (!wait || !waitCoversFailedChecks(wait, previous?.watch)) return false;
  if (wait.kind === 'baseline') return Boolean(wait.baseMovedAt);
  return true;
}

/** What recording this wait owes the user: a message on entry and by default on every model renewal. */
export function waitNotice(wait, now) {
  if (!wait || wait.toldAt !== now) return null;
  return wait.told === 1 ? 'entered' : 'reminder';
}
const HUMAN_BLOCKERS = new Set(['required_checks_unavailable', 'ci_failing', 'unresolved_review_threads', 'merge_conflict', 'branch_behind_base', 'branch_protection_blocked', 'approval_required', 'check_action_required', 'changes_requested_waiting_re_review', 'merge_state_unstable']);

/** Validate before ack or any state write. Missing/ambiguous targets fail rather than widening scope. */
export function makeWait(input, facts, now, prior = null) {
  const schemaHint = 'allowed keys: kind ("human"|"baseline"|"checks"|"retry"), headSha, reason, afterMinutes (5..1440 or null), checks ([{name, workflowName?}]), threads ([threadId]), quietRenewal (boolean, human only), worktree (true for a timed human wait), failureKey and fixPr (baseline only)';
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error(`--wait expects a JSON object (${schemaHint})`);
  const fields = new Set(['kind', 'headSha', 'reason', 'afterMinutes', 'checks', 'threads', 'worktree', 'failureKey', 'fixPr', 'quietRenewal']);
  for (const key of Object.keys(input)) if (!fields.has(key)) throw new Error(`unknown wait field: ${key} (${schemaHint})`);
  if (!KINDS.has(input.kind)) throw new Error(`wait kind must be human, baseline, checks or retry (${schemaHint})`);
  if (!facts?.complete || !facts.headSha) throw new Error('wait needs a complete gate observation; run the gate and read --last-result first');
  if (input.headSha !== facts.headSha) throw new Error(`wait headSha must match the acknowledged observation (${facts.headSha})`);
  if (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 2000) throw new Error('wait reason must be 1–2000 characters');
  if ('quietRenewal' in input && (typeof input.quietRenewal !== 'boolean' || input.kind !== 'human')) {
    throw new Error('quietRenewal requires a boolean on a human wait');
  }
  const minutes = input.afterMinutes;
  if (!(minutes === null && (input.kind === 'human' || BACKOFF_KINDS.has(input.kind)))
    && !(typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 5 && minutes <= 1440)) {
    throw new Error('afterMinutes must be 5–1440; null means events only for a human wait and the program pace for baseline/retry');
  }
  if (input.failureKey !== undefined && (input.kind !== 'baseline' || typeof input.failureKey !== 'string'
      || !/^[\w.-]{1,100}$/.test(input.failureKey))) throw new Error('expected a short baseline failureKey');
  if (input.fixPr !== undefined && (input.kind !== 'baseline' || !Number.isInteger(input.fixPr)
      || input.fixPr < 1 || input.fixPr > 2147483647)) throw new Error('expected a same-repository baseline fixPr number');
  if (input.worktree !== undefined && (input.worktree !== true || input.kind !== 'human' || minutes === null)) {
    throw new Error('worktree: true requires a timed human wait');
  }
  if (!Array.isArray(input.checks) || !Array.isArray(input.threads)) throw new Error('wait checks and threads must be arrays (use [] when empty)');
  const checks = input.checks.map((target) => {
    if (!target || typeof target.name !== 'string' || Object.keys(target).some((k) => !['name', 'workflowName'].includes(k))) {
      throw new Error('each wait check must have name and optionally workflowName (e.g. {"name":"CI","workflowName":"build"})');
    }
    const matches = facts.checks.filter((c) => c.name === target.name
      && (target.workflowName === undefined || c.workflowName === target.workflowName));
    if (matches.length !== 1) {
      const available = facts.checks.slice(0, 8).map((c) => `${c.workflowName ? `${c.workflowName} / ` : ''}${c.name}`).join(', ');
      throw new Error(`unknown or ambiguous wait check: ${target.name}; use its exact workflowName${available ? ` (available: ${available})` : ''}`);
    }
    return matches[0];
  });
  const threads = input.threads.map((id) => {
    const thread = facts.threads.find((t) => t.id === id);
    if (!thread) throw new Error(`unknown wait thread: ${id}`);
    return thread;
  });
  if (input.kind === 'baseline') {
    if (!checks.some((c) => c.outcome === 'failed')) throw new Error('a baseline wait must name a failing check');
    const missing = uncoveredFailedChecks(checks, facts);
    if (missing.length > 0) {
      if (minutes === null) {
        throw new Error(
          `a program-paced baseline wait (afterMinutes: null) must cover every failing check on this head (missing: ${missing.map(formatWaitCheckLabel).join(', ')})`,
        );
      }
      const listedWorkflows = new Set(checks.filter((c) => c.outcome === 'failed' && c.workflowName).map((c) => c.workflowName));
      const sameWorkflowMissing = missing.filter((c) => c.workflowName && listedWorkflows.has(c.workflowName));
      if (sameWorkflowMissing.length > 0) {
        throw new Error(
          `a baseline wait must include dependent failing check(s) in the same workflow (missing: ${sameWorkflowMissing.map(formatWaitCheckLabel).join(', ')})`,
        );
      }
    }
  }
  if (input.kind === 'checks' && checks.length === 0) throw new Error('a checks wait must name the checks being awaited');
  if (input.kind === 'human') {
    if (facts.blockers.some((b) => !HUMAN_BLOCKERS.has(b))) throw new Error('cannot wait only for a human while other blockers remain');
    if (facts.checks.some((c) => c.outcome === 'pending')) throw new Error('checks are still running; use a timed checks wait');
    if (facts.checks.some((c) => c.outcome === 'failed' && !checks.some((t) => checkKey(t) === checkKey(c)))
      || facts.threads.some((t) => !t.resolved && !threads.some((s) => s.id === t.id))) {
      throw new Error('a human wait must account for every failing check and unresolved thread');
    }
  }
  const wait = {
    kind: input.kind, headSha: facts.headSha, reason: input.reason.trim(),
    createdAt: now, until: minutes === null ? null : now + minutes * 60_000,
    checks, threads, reviewDecision: facts.reviewDecision, blockers: facts.blockers,
    ...(input.worktree === true ? { worktree: true } : {}),
    // Every thread as first seen, so a resolved one that is reopened later still wakes the loop.
    threadStates: facts.threads,
  };
  if (BACKOFF_KINDS.has(wait.kind)) {
    if (input.failureKey) wait.failureKey = input.failureKey;
    if (input.fixPr) wait.fixPr = input.fixPr;
    if (minutes === null && input.kind === 'baseline') wait.programPaced = true;
    wait.step = backoffStep(wait, prior);
    const paced = BACKOFF_STEPS_MIN[wait.step];
    wait.until = now + Math.min(minutes ?? paced, paced) * 60_000;
    return wait;
  }
  if (!setsAside(wait)) return wait;
  // Setting a failure or thread aside for a human is the model's verdict: recheck it at least daily,
  // and keep the user informed while the same head keeps waiting.
  wait.until = Math.min(wait.until ?? Infinity, now + HUMAN_REVIEW_MS);
  const continued = prior && prior.headSha === wait.headSha && setsAside(prior);
  wait.since = continued ? prior.since ?? prior.createdAt : now;
  const told = continued ? Number(prior.told) || 0 : 0;
  if (input.quietRenewal && continued && told > 0 && !prior.worktree && !wait.worktree
    && ['reason', 'checks', 'threads', 'threadStates', 'reviewDecision', 'blockers']
      .every((key) => JSON.stringify(wait[key]) === JSON.stringify(prior[key]))) {
    wait.told = told;
    return wait;
  }
  wait.told = told + 1;
  wait.toldAt = now;
  return wait;
}

function waitCheck(old, checks) {
  if (old.expected || old.workflowName?.startsWith('required-app:')) {
    const matches = checks.filter(c => c.name === old.name);
    // An expected requirement can expand into several workflow attempts. Keep waiting for all.
    if (matches.length) return { ...matches[0], outcome: matches.some(c => c.outcome === 'failed') ? 'failed'
      : matches.some(c => c.outcome === 'pending') ? 'pending' : 'passed',
      attempt: JSON.stringify(matches.map(c => c.attempt).sort()) };
  }
  return checks.find(c => checkKey(c) === checkKey(old));
}

/** Tri-state conflict evidence shared by delivery, retry and explicit waits. */
export function conflictSignal(snap) {
  const state = snap?.mergeStateStatus;
  const mergeable = snap?.mergeable;
  if (state === 'DIRTY' || mergeable === false || mergeable === 'CONFLICTING') return true;
  if (state && state !== 'UNKNOWN') return false;
  if (snap?.blockers?.includes('mergeability_pending')) return null;
  if (mergeable === true || mergeable === 'MERGEABLE') return false;
  return null;
}

/** An explicit wait never hides new failures/comments/conflicts. It can only absorb base movement
 * for the exact failed checks already handled, plus the ordinary silence guard. */
export function inspectWait(wait, snap) {
  if (!wait || wait.headSha !== snap.latestCommitOid) return { wait: null, changed: [], ignoreBase: false };
  const current = waitFacts(snap);
  const changed = [];
  const newlyFailedTargets = [];
  if (wait.fixPr && snap.mergedFix === wait.fixPr) changed.push('upstream fix #' + wait.fixPr + ' merged');
  if (!current.complete) return { wait, changed, ignoreBase: false };
  // The named checks are one batch: while any of them is still running, successful partial
  // progress and further attempts of a failure the model already handled wait for the rest.
  const checksPending = wait.checks.some((old) => waitCheck(old, current.checks)?.outcome === 'pending');
  for (const old of wait.checks) {
    const check = waitCheck(old, current.checks);
    // Never hide a missing target or a new failure. In a CI wait a failed target was the thing
    // awaited, so its recovery is reported at once.
    if (checksPending && check?.outcome === 'passed' && old.outcome !== 'failed') continue;
    if (checksPending && check && check.outcome !== 'pending' && old.outcome === 'failed' && wait.kind !== 'checks') continue;
    // Running is not actionable. Completion of a different attempt is, even with the same verdict.
    if (!check || (check.outcome !== 'pending' && (check.outcome !== old.outcome || check.attempt !== old.attempt))) {
      changed.push(`check ${old.name}`);
      if (old.outcome === 'pending' && check?.outcome === 'failed') newlyFailedTargets.push(checkKey(check));
    }
  }
  for (const old of wait.threads) {
    const thread = current.threads.find((t) => t.id === old.id);
    if (!thread || thread.resolved !== old.resolved || thread.outdated !== old.outdated) changed.push(`thread ${old.id}`);
  }
  // A thread now unresolved that was resolved (or absent) when the wait was made is new work.
  const reopened = [];
  for (const thread of current.threads) {
    if (thread.resolved || wait.threads.some((t) => t.id === thread.id)) continue;
    const old = (wait.threadStates ?? []).find((t) => t.id === thread.id);
    if (!old || old.resolved) {
      changed.push(`thread ${thread.id}`);
      reopened.push(thread);
    }
  }
  const mergeabilityKnown = (snap.mergeStateStatus && snap.mergeStateStatus !== 'UNKNOWN')
    || !current.blockers.includes('mergeability_pending');
  const waitHadBehind = (wait.blockers ?? []).includes('branch_behind_base');
  const waitHadConflict = (wait.blockers ?? []).includes('merge_conflict');
  const currentBehind = current.blockers.includes('branch_behind_base') || (!mergeabilityKnown && waitHadBehind);
  const currentConflict = current.blockers.includes('merge_conflict') || (conflictSignal(snap) ?? waitHadConflict);
  if (currentBehind && !waitHadBehind) changed.push('branch requires an updated base');
  else if (!currentBehind && waitHadBehind) changed.push('branch no longer behind base');
  if (currentConflict && !waitHadConflict) changed.push('merge conflict');
  else if (!currentConflict && waitHadConflict) changed.push('merge conflict cleared');
  if (current.reviewDecision !== wait.reviewDecision) changed.push('review decision');
  const ignoreBase = current.checks.filter((c) => c.outcome === 'failed').every((c) =>
    wait.checks.some((old) => checkKey(old) === checkKey(c) && old.attempt === c.attempt && old.outcome === c.outcome));
  const signature = JSON.stringify([
    wait.checks.map((old) => waitCheck(old, current.checks) ?? null),
    wait.threads.map((old) => current.threads.find((t) => t.id === old.id) ?? null),
    reopened, snap.mergedFix, current.reviewDecision, currentBehind, currentConflict,
  ]);
  return { wait, changed, ignoreBase, signature, checksPending, newlyFailedTargets };
}
