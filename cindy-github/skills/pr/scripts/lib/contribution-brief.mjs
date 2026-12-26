// Pure reduction of data read by the plugin. No gh invocation, gate, cache or scheduler.
import { createHash } from 'node:crypto';
import { checkOutcome, latestChecks, normalizeCheckRun } from './pr-checks.mjs';

const sameLogin = (a, b) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 20);

function checksForHead(nodes) {
  // Names collide between apps, workflows and legacy statuses. The PR skill
  // already handles replacement attempts within the same workflow/check.
  const checks = nodes.map(node => {
    const check = normalizeCheckRun(node);
    const run = node.checkSuite?.workflowRun;
    return {
      ...check,
      appId: node.checkSuite?.app?.databaseId,
      workflowId: run?.workflow?.databaseId,
      run: run?.databaseId && run.runAttempt ? [run.databaseId, run.runAttempt].join('/') : null,
      checkRunId: node.databaseId,
    };
  });
  const identity = c => JSON.stringify([c.type, c.appId, c.workflowId ?? c.workflowName, c.name]);
  const latest = latestChecks(checks, identity);
  const failed = latest.filter(c => checkOutcome(c) === 'failed' && !['CANCELLED', 'STALE', 'ACTION_REQUIRED'].includes(c.conclusion));
  const cancelled = latest.filter(c => c.conclusion === 'CANCELLED');
  const summary = {
    failed: failed.length,
    pending: latest.filter(c => checkOutcome(c) === 'pending').length,
    cancelled: cancelled.length,
    cancelled_with_failure: cancelled.filter(c => c.run && failed.some(f => f.run === c.run)).length,
    action_required: latest.filter(c => c.conclusion === 'ACTION_REQUIRED').length,
    stale: latest.filter(c => c.conclusion === 'STALE').length,
    total: latest.length,
  };
  const evidence = latest.map(c => JSON.stringify([identity(c), c.status, c.conclusion, c.checkRunId])).sort();
  return { summary, fingerprint: fingerprint(evidence) };
}

function pullFacts(item, pr, viewer) {
  const { summary: ci, fingerprint: checks } = checksForHead(pr.checks);
  const reviews = { human_approvals: 0, bot_approvals: 0, changes_requested: 0 };
  let unverifiedReviewHead = false;
  let botRequest = false;
  for (const review of pr.reviews) {
    const actor = review.author;
    if (sameLogin(actor?.login, viewer.login) || review.state === 'DISMISSED') continue;
    if (review.commit?.oid !== pr.headRefOid) {
      if (review.state === 'CHANGES_REQUESTED' || review.state === 'APPROVED') unverifiedReviewHead = true;
      continue;
    }
    const human = actor?.__typename === 'User' && actor.login && !/\[bot\]$/i.test(actor.login);
    if (review.state === 'APPROVED') {
      if (human) reviews.human_approvals++;
      else if (actor?.__typename === 'Bot' || /\[bot\]$/i.test(actor?.login)) reviews.bot_approvals++;
    }
    if (review.state === 'CHANGES_REQUESTED') {
      if (human) reviews.changes_requested++;
      else botRequest = true;
    }
  }

  const unresolved = pr.threads.filter(t => !t.isResolved);
  const active = unresolved.filter(t => !t.isOutdated);
  const answered = active.filter(t => sameLogin(t.comments?.nodes?.[0]?.author?.login, viewer.login));
  const threads = { active: active.length, answered: answered.length, outdated: unresolved.length - active.length };
  Object.assign(item, { head: pr.headRefOid, ci, reviews, threads });

  const needsMe = [], verify = [], waiting = [];
  if (pr.mergeable === 'CONFLICTING') needsMe.push('merge_conflict');
  if (reviews.changes_requested) needsMe.push('changes_requested');
  if (active.length > answered.length) verify.push('unresolved_threads');
  if (threads.outdated) verify.push('outdated_threads');
  if (botRequest) verify.push('automated_request');
  if (unverifiedReviewHead || (pr.reviewDecision === 'CHANGES_REQUESTED' && !reviews.changes_requested && !botRequest)) verify.push('check_review_head');
  if (ci.failed) verify.push('check_failure');
  if (ci.cancelled > ci.cancelled_with_failure) verify.push('cancelled');
  if (ci.stale) verify.push('stale_check');
  if (ci.action_required) verify.push('workflow_approval');
  if (pr.isDraft) verify.push('draft');
  if (ci.pending) waiting.push('ci_pending');
  if (answered.length) waiting.push('replied_to_thread');
  if (pr.mergeable === 'UNKNOWN') waiting.push('mergeability_pending');
  if (!needsMe.length && !verify.length && !waiting.length) waiting.push('awaiting_review_or_merge');
  item.reasons = [...needsMe, ...verify, ...waiting];
  // An approval (especially a bot's) never proves merge, readiness or branch policy.
  item.next = needsMe.length ? 'inspect_requested_changes' : verify.length ? 'verify_evidence' : 'wait';
  return {
    group: needsMe.length ? 'needs_me' : verify.length ? 'verify' : 'waiting',
    head: pr.headRefOid, checks,
    review: fingerprint([pr.reviewDecision, pr.mergeable, pr.isDraft, pr.reviews.map(r =>
      JSON.stringify([r.id, r.author?.__typename, r.state, r.commit?.oid])).sort()]),
    threads: fingerprint(unresolved.map(t => JSON.stringify([t.id, t.isOutdated, t.comments?.nodes?.[0]?.id])).sort()),
  };
}

function classify(item, source, viewer, warnings) {
  if (source.delegated) {
    item.author = source.author;
    item.reasons = ['explicit_reference'];
    item.next = 'see_original';
    return { group: 'delegated' };
  }
  if (item.state !== 'open') {
    item.reasons = [item.state];
    item.next = 'none';
    return { group: 'ended' };
  }
  if (item.kind === 'issue') {
    // The legacy singular assignee is not a complete list. Only an explicit
    // list can establish that an assignment to the viewer has been removed.
    if (typeof source.assigned !== 'boolean') {
      warnings.push({ where: item.key, code: 'assignees_unavailable' });
      item.reasons = ['assignees_unavailable'];
      item.next = 'verify_evidence';
      return { group: 'verify' };
    }
    item.reasons = [source.assigned ? 'assigned_to_me' : 'open_issue'];
    item.next = source.assigned ? 'check_assignment' : 'wait';
    return { group: source.assigned ? 'needs_me' : 'waiting' };
  }
  if (!source.pr) {
    item.reasons = [source.problem || 'details_unavailable'];
    item.next = 'verify_evidence';
    return { group: 'verify' };
  }
  return pullFacts(item, source.pr, viewer);
}

const scopeKey = scope => JSON.stringify([scope?.repos, scope?.closed_since, scope?.delegated]);

// Detect incomplete copies of the caller-carried snapshot. Never echo its
// content, use it as a list of targets, or infer a transition from a lost row.
function checksum({ viewer, scope, items }) {
  return fingerprint([viewer.id, viewer.login.toLowerCase(), scopeKey(scope),
    items.map(row => Object.keys(row).sort().map(key => [key, row[key]]))]);
}

function compare(previous, current, changes, delegated) {
  if (!current) return 'incomplete';
  if (previous == null) return 'no_baseline';
  if (previous.version !== 1 || previous.complete !== true || !Array.isArray(previous.items) ||
      previous.count !== previous.items.length || previous.items.some(row => !row || typeof row.key !== 'string')) return 'invalid_baseline';
  if (previous.viewer?.id !== current.viewer.id || !sameLogin(previous.viewer.login, current.viewer.login)) return 'different_account';
  if (scopeKey(previous.scope) !== scopeKey(current.scope)) return 'different_scope';
  if (previous.checksum !== checksum(previous)) return 'invalid_baseline';
  const before = new Map(previous.items.map(row => [row.key, row]));
  if (before.size !== previous.count) return 'invalid_baseline';
  // A disappeared row can be a visibility or search-index change. Never infer closure.
  const keys = new Set(current.items.map(row => row.key));
  if (previous.items.some(row => !keys.has(row.key))) return 'missing_items';
  for (const row of current.items) {
    const old = before.get(row.key);
    const fields = old ? Object.keys(row).filter(k => old[k] !== row[k]) : [];
    if (old && fields.length === 0) continue;
    const change = !old ? 'new' : row.state === old.state ? 'updated' : row.state === 'open' ? 'reopened' : row.state;
    if (row.group === 'delegated') {
      delegated.find(item => item.key === row.key).change = change;
    } else {
      const moved = old && row.group !== old.group ? { from: old.group, to: row.group } : {};
      changes.push({ key: row.key, change, fields, ...moved });
    }
  }
  return 'compared';
}

export function contributionBrief({ viewer, scope, items, warnings: readWarnings, previous }) {
  const warnings = [...readWarnings];
  const groups = { needs_me: [], verify: [], waiting: [], ended: [] };
  const delegated = [], rows = [];
  for (const source of items) {
    const { key, kind, title, state, updated_at, html_url } = source;
    const item = { key, kind, title, state, updated_at, html_url };
    const facts = classify(item, source, viewer, warnings);
    if (facts.group === 'delegated') delegated.push(item);
    else groups[facts.group].push(item);
    rows.push({ key, kind, state, updated_at, ...facts });
  }
  const complete = warnings.length === 0;
  const snapshot = complete ? { version: 1, complete, viewer, scope, count: rows.length, items: rows } : null;
  if (snapshot) snapshot.checksum = checksum(snapshot);
  const changes = [];
  const comparison = compare(previous, snapshot, changes, delegated);
  // Do not promote a transient search or visibility gap to the next baseline.
  // Otherwise the missing item would appear as a new contribution on its return.
  if (comparison === 'missing_items') {
    return { viewer, scope, complete: false, warnings: [{ where: 'scope', code: comparison }],
      comparison, changes: null, ...groups, delegated, snapshot: null };
  }
  return { viewer, scope, complete, warnings, comparison, changes: comparison === 'compared' ? changes : null, ...groups, delegated, snapshot };
}
