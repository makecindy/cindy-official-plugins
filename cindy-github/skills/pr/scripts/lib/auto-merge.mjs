/**
 * Explicit user-authorized zero-queue direct merge for pr-heartbeat-gate.mjs.
 *
 * Security & fail-closed invariants:
 * - Default OFF everywhere. Only a policy written by a real human click on the
 *   PR card (per-PR or strictly single-repo, bound to the verified GitHub actor)
 *   can authorize direct merging. Policy for one repo never carries to another.
 * - Executes inside preRunHook (before queueing into a busy target session),
 *   consuming zero model tokens and touching zero local worktrees.
 * - Re-verifies live GraphQL PR state, viewer login, repository permission,
 *   branch protection / rulesets, CLEAN merge state, and exact 40-char head SHA
 *   before issuing PUT /repos/{owner}/{repo}/pulls/{number}/merge with sha match.
 * - Strictly distinguishes not-executed / executed / unknown. Persists a pending
 *   marker BEFORE the external write and NEVER retries an unknown or rejected SHA.
 */

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import { ghGraphQL, ghJson, splitHttpResponse } from './gh.mjs';
import { codexHasUnresolvedFindings } from './follow-pacing.mjs';

const exec = promisify(execFile);

const POLICY_FILENAME = '.auto-merge-policy.json';
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_RE = /^[a-f0-9]{40}$/i;
const MERGE_METHODS = new Set(['MERGE', 'SQUASH', 'REBASE']);
const REJECTED_STATUS_RE = /^(400|401|403|404|405|409|422|429)$/;
const GRAPHQL_BEFORE_RUN_RE = /^(FORBIDDEN|NOT_FOUND|UNPROCESSABLE|INSUFFICIENT_SCOPES|VALIDATION|BAD_USER_INPUT|UNAUTHENTICATED)$/;
const PERSISTENT_INELIGIBLE_REASONS = new Set([
  'branch-rules-disallowed',
  'update-ruleset-blocked',
  'viewer-permission-denied',
  'actor-mismatch',
  'no-allowed-merge-method',
]);

const PR_MERGE_QUERY =
  'query($owner:String!,$name:String!,$number:Int!){viewer{id login} repository(owner:$owner,name:$name){' +
  'id viewerPermission viewerDefaultMergeMethod mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed ' +
  'pullRequest(number:$number){id state isDraft merged mergeable mergeStateStatus headRefOid mergeQueue{id} mergeQueueEntry{id state} ' +
  'baseRef{name branchProtectionRule{restrictsPushes lockBranch requiresLinearHistory} ' +
  'rules(first:100){pageInfo{hasNextPage} nodes{type repositoryRuleset{databaseId} parameters{... on PullRequestParameters{allowedMergeMethods}}}}}}}}';

const PR_MERGED_RECHECK_QUERY =
  'query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){' +
  'pullRequest(number:$number){state merged headRefOid mergeQueueEntry{id state}}}}';

const ENQUEUE_PR_MUTATION =
  'mutation($pullRequestId:ID!,$expectedHeadOid:GitObjectID!){' +
  'enqueuePullRequest(input:{pullRequestId:$pullRequestId,expectedHeadOid:$expectedHeadOid}){' +
  'mergeQueueEntry{id state position}}}';

export function isPersistentAutoMergeIneligible(reason) {
  return typeof reason === 'string' && PERSISTENT_INELIGIBLE_REASONS.has(reason);
}

export function autoMergePolicyPath(stateDir) {
  return path.join(stateDir, POLICY_FILENAME);
}

export function readAutoMergePolicy(stateDir) {
  if (!stateDir) return { version: 1, prs: {}, repos: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(autoMergePolicyPath(stateDir), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { version: 1, prs: {}, repos: {} };
    }
    const out = {
      version: 1,
      prs: parsed.prs && typeof parsed.prs === 'object' && !Array.isArray(parsed.prs) ? parsed.prs : {},
      repos: parsed.repos && typeof parsed.repos === 'object' && !Array.isArray(parsed.repos) ? parsed.repos : {},
    };
    if (
      parsed.global &&
      typeof parsed.global === 'object' &&
      !Array.isArray(parsed.global) &&
      (parsed.global.enabled === true || parsed.global.readyAction === 'silent')
    ) {
      out.global = parsed.global;
    }
    return out;
  } catch {
    return { version: 1, prs: {}, repos: {} };
  }
}

// Clear an exact grant after the gate has durably marked it for revocation.
// A newer human click is a different grant and must not be erased by this one.
export function revokePrAutoMergePolicy(stateDir, { repo, number, authorizedAt, base }) {
  const key = `${String(repo).toLowerCase()}#${number}`;
  const file = autoMergePolicyPath(stateDir);
  const latest = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!latest || typeof latest !== 'object' || !latest.prs || typeof latest.prs !== 'object') {
    throw new Error('Invalid auto-merge policy while revoking PR grant');
  }
  const current = latest.prs[key];
  if (!current || current.authorizedAt !== authorizedAt || current.base !== base) return false;
  delete latest.prs[key];
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(latest, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* rename already removed it */ }
  }
  return true;
}

function entryReadyAction(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  if (entry.readyAction === 'silent') return 'silent';
  if (entry.readyAction === 'notify') return 'notify';
  if (entry.enabled === false) return 'notify';
  if (entry.enabled === true) return 'merge';
  return null;
}

/**
 * Resolve the effective "when mergeable" action (`merge` | `notify` | `silent`)
 * with 3-tier cascading priority: PR (`prs`) > Repo (`repos`) > Global (`global`) > `notify`.
 * `merge` still requires matching verified GitHub viewer login (and base branch for per-PR);
 * an explicit `merge` grant that fails verification fails closed to `notify` rather than
 * falling back to an inherited `silent` policy.
 */
export function resolveReadyActionPolicy(policy, { repo, number, viewer, baseRefName }) {
  if (!policy || typeof policy !== 'object') return { action: 'notify', scope: 'default', entry: null };
  const repoKey = typeof repo === 'string' && REPO_RE.test(repo.trim()) ? repo.trim().toLowerCase() : '';
  const actorKey = typeof viewer === 'string' ? viewer.trim().toLowerCase() : '';
  const prNum = Number(number);
  const base = typeof baseRefName === 'string' ? baseRefName.trim() : '';
  if (!repoKey || !Number.isInteger(prNum) || prNum <= 0) {
    return { action: 'notify', scope: 'default', entry: null };
  }

  const prEntry = policy.prs && policy.prs[`${repoKey}#${prNum}`];
  const prAction = entryReadyAction(prEntry);
  if (prAction) {
    const samePr =
      (!prEntry.repo || String(prEntry.repo).toLowerCase() === repoKey) &&
      (prEntry.number === undefined || Number(prEntry.number) === prNum);
    if (samePr) {
      if (prAction === 'silent' || prAction === 'notify') {
        return { action: prAction, scope: 'pr', entry: prEntry };
      }
      if (prAction === 'merge') {
        const repoMatches =
          String(prEntry.repo || '').toLowerCase() === repoKey &&
          Number(prEntry.number) === prNum;
        const actorMatches = Boolean(actorKey && String(prEntry.actor || '').toLowerCase() === actorKey);
        const baseMatches = Boolean(base && String(prEntry.base || '') === base);
        if (repoMatches && actorMatches && baseMatches) {
          return { action: 'merge', scope: 'pr', entry: prEntry };
        }
        const fallbackReason = !repoMatches ? 'grant-invalid' : !actorMatches ? 'actor-mismatch' : 'base-mismatch';
        return { action: 'notify', scope: 'default', entry: null, fallbackReason };
      }
      return { action: 'notify', scope: 'default', entry: null };
    }
  }

  const repoEntry = policy.repos && policy.repos[repoKey];
  const repoAction = entryReadyAction(repoEntry);
  if (repoAction) {
    const sameRepo = !repoEntry.repo || String(repoEntry.repo).toLowerCase() === repoKey;
    if (sameRepo) {
      if (repoAction === 'silent' || repoAction === 'notify') {
        return { action: repoAction, scope: 'repo', entry: repoEntry };
      }
      if (repoAction === 'merge') {
        const repoMatches = String(repoEntry.repo || '').toLowerCase() === repoKey;
        const actorMatches = Boolean(actorKey && String(repoEntry.actor || '').toLowerCase() === actorKey);
        if (repoMatches && actorMatches) {
          return { action: 'merge', scope: 'repo', entry: repoEntry };
        }
        const fallbackReason = !repoMatches ? 'grant-invalid' : 'actor-mismatch';
        return { action: 'notify', scope: 'default', entry: null, fallbackReason };
      }
      return { action: 'notify', scope: 'default', entry: null };
    }
  }

  const globalEntry = policy.global;
  const globalAction = entryReadyAction(globalEntry);
  if (globalAction === 'silent') {
    return { action: 'silent', scope: 'global', entry: globalEntry };
  }
  if (globalAction === 'merge') {
    if (actorKey && String(globalEntry.actor || '').toLowerCase() === actorKey) {
      return { action: 'merge', scope: 'global', entry: globalEntry };
    }
    return { action: 'notify', scope: 'default', entry: null, fallbackReason: 'actor-mismatch' };
  }

  return { action: 'notify', scope: 'default', entry: null };
}

/**
 * Match an explicit user auto-merge policy with 3-tier cascading priority:
 *   PR (`prs`) > Repo (`repos`) > Global (`global`).
 * Explicit `enabled: false` (including `notify` and `silent`) at a more specific tier blocks inherited tiers immediately.
 * Requires matching verified GitHub viewer login; per-PR also binds the base branch.
 */
export function matchAutoMergePolicy(policy, { repo, number, viewer, baseRefName }) {
  if (!policy || typeof policy !== 'object') return null;
  const repoKey = typeof repo === 'string' && REPO_RE.test(repo.trim()) ? repo.trim().toLowerCase() : '';
  const actorKey = typeof viewer === 'string' ? viewer.trim().toLowerCase() : '';
  const prNum = Number(number);
  const base = typeof baseRefName === 'string' ? baseRefName.trim() : '';
  if (!repoKey || !actorKey || !Number.isInteger(prNum) || prNum <= 0 || !base) return null;

  const prEntry = policy.prs && policy.prs[`${repoKey}#${prNum}`];
  if (prEntry && typeof prEntry === 'object') {
    if (prEntry.enabled === false || prEntry.readyAction === 'silent' || prEntry.readyAction === 'notify') return null;
    if (
      prEntry.enabled === true &&
      String(prEntry.repo || '').toLowerCase() === repoKey &&
      Number(prEntry.number) === prNum &&
      String(prEntry.actor || '').toLowerCase() === actorKey &&
      String(prEntry.base || '') === base
    ) {
      return { scope: 'pr', entry: prEntry };
    }
  }

  const repoEntry = policy.repos && policy.repos[repoKey];
  if (repoEntry && typeof repoEntry === 'object') {
    if (repoEntry.enabled === false || repoEntry.readyAction === 'silent' || repoEntry.readyAction === 'notify') return null;
    if (
      repoEntry.enabled === true &&
      String(repoEntry.repo || '').toLowerCase() === repoKey &&
      String(repoEntry.actor || '').toLowerCase() === actorKey
    ) {
      return { scope: 'repo', entry: repoEntry };
    }
  }

  const globalEntry = policy.global;
  if (
    globalEntry &&
    typeof globalEntry === 'object' &&
    globalEntry.enabled === true &&
    globalEntry.readyAction !== 'silent' &&
    globalEntry.readyAction !== 'notify' &&
    String(globalEntry.actor || '').toLowerCase() === actorKey
  ) {
    return { scope: 'global', entry: globalEntry };
  }

  return null;
}

/** A later decisive vote supersedes an earlier one by the same reviewer on this head. */
export function hasCurrentChangeRequest(snap) {
  const latestVotes = new Map();
  for (const review of snap.reviews ?? []) {
    if (review?.commitOid !== snap.latestCommitOid) continue;
    const state = String(review.state ?? '').toUpperCase();
    if (state !== 'APPROVED' && state !== 'CHANGES_REQUESTED') continue;
    const author = String(review.author ?? '').toLowerCase();
    // Without an author we cannot establish that a later approval supersedes this vote.
    if (!author) {
      if (state === 'CHANGES_REQUESTED') return true;
      continue;
    }
    const submittedAt = Date.parse(review.submittedAt ?? '') || 0;
    const previous = latestVotes.get(author);
    if (!previous || submittedAt >= previous.submittedAt) {
      latestVotes.set(author, { state, submittedAt });
    }
  }
  return [...latestVotes.values()].some(({ state }) => state === 'CHANGES_REQUESTED');
}

/**
 * Strict fail-closed eligibility gate on the full PR snapshot + settle window.
 * Every check must pass, all review threads (active AND outdated) must be zero,
 * required-check rules must be readable, bot settling must be finished, and no
 * unhandled substantive review feedback may be pending.
 */
export function isSnapshotEligibleForAutoMerge(snap, settle, options = {}) {
  if (!snap || typeof snap !== 'object') return false;
  if (snap.state !== 'OPEN' || snap.merged === true || snap.closed === true || snap.isDraft === true) {
    return false;
  }
  if (options?.hasBlockingRemarks === true) {
    return false;
  }
  if (snap.verdict !== 'READY') return false;
  const settleBlocking = typeof settle?.autoMergeOpen === 'boolean'
    ? settle.autoMergeOpen
    : settle?.open === true;
  if (settleBlocking) return false;
  if (snap.gate?.truncated === true || snap.gate?.requiredChecksUnavailable === true) return false;
  const checks = snap.checksSummary;
  if (!checks || checks.unavailable === true || checks.truncated === true) return false;
  if ((Number(checks.pending) || 0) > 0 || (Number(checks.failed) || 0) > 0 || (Number(checks.actionRequired) || 0) > 0) {
    return false;
  }
  const threads = snap.reviewThreads;
  if (!threads || threads.truncated === true) return false;
  if ((Number(threads.activeUnresolvedCount) || 0) > 0 || (Number(threads.outdatedUnresolvedCount) || 0) > 0) {
    return false;
  }
  if (typeof threads.rawUnresolvedCount === 'number' && threads.rawUnresolvedCount > 0) return false;
  if (!SHA_RE.test(String(snap.latestCommitOid || ''))) return false;
  if ((snap.requestedReviewerBots ?? []).length > 0) return false;
  if (codexHasUnresolvedFindings(snap, snap.latestCommitOid)) return false;
  if (hasCurrentChangeRequest(snap)) return false;
  if (snap.mergeable !== true || snap.mergeStateStatus !== 'CLEAN') return false;
  if (!snap.mergeQueue || !['NONE', 'SUPERSEDED'].includes(snap.mergeQueue.status)) return false;
  if (Array.isArray(snap.blockers) && snap.blockers.length > 0) return false;
  return true;
}

/**
 * Whether an existing auto-merge attempt on this exact head SHA blocks another try.
 * Unknown, pending (crashed mid-write), rejected, enqueued, or merged attempts NEVER auto-retry.
 */
export function hasBlockedAutoMergeAttempt(previous, headSha) {
  const attempt = previous?.autoMergeAttempts?.[headSha] ?? previous?.autoMergeAttempt;
  if (!attempt || typeof attempt !== 'object' || !headSha) return false;
  if (attempt.sha !== headSha) return false;
  return ['pending', 'unknown', 'rejected', 'merged', 'enqueued'].includes(attempt.status);
}

/**
 * Whether probe-skipping should be bypassed so a newly enabled auto-merge policy
 * can evaluate an already-READY PR without waiting 30 minutes for a full reread.
 */
export function shouldBypassProbeForAutoMerge(previous, policy, { repo, number }) {
  if (!previous || previous.merged || previous.closed) return false;
  if (previous.verdict !== 'READY') return false;
  if (!previous.headOid || hasBlockedAutoMergeAttempt(previous, previous.headOid)) return false;
  const priorAttempt = previous.autoMergeAttempts?.[previous.headOid] ?? previous.autoMergeAttempt;
  if (priorAttempt && priorAttempt.sha === previous.headOid && priorAttempt.status === 'ineligible') {
    return false;
  }
  const repoKey = String(repo || '').toLowerCase();
  const prEntry = policy?.prs && policy.prs[`${repoKey}#${number}`];
  if (prEntry && typeof prEntry === 'object') {
    if (prEntry.enabled === false || prEntry.readyAction === 'silent' || prEntry.readyAction === 'notify') return false;
    return prEntry.enabled === true;
  }
  const repoEntry = policy?.repos && policy.repos[repoKey];
  if (repoEntry && typeof repoEntry === 'object') {
    if (repoEntry.enabled === false || repoEntry.readyAction === 'silent' || repoEntry.readyAction === 'notify') return false;
    return repoEntry.enabled === true;
  }
  return Boolean(
    policy?.global &&
    policy.global.enabled === true &&
    policy.global.readyAction !== 'silent' &&
    policy.global.readyAction !== 'notify',
  );
}

async function canBypassUpdateRulesets(owner, name, ruleNodes, runRestGet) {
  const ids = [];
  for (const rule of ruleNodes) {
    if (!rule || rule.type !== 'UPDATE') continue;
    const id = rule.repositoryRuleset?.databaseId;
    if (!Number.isInteger(id) || id <= 0) return false;
    if (!ids.includes(id)) ids.push(id);
  }
  for (const id of ids) {
    let data;
    try {
      data = await runRestGet(`repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/rulesets/${id}`);
    } catch {
      return false;
    }
    if (!data || !/^(always|pull_requests_only|exempt)$/.test(String(data.current_user_can_bypass || ''))) {
      return false;
    }
  }
  return true;
}

/**
 * Live pre-merge verification mirroring main.js fetchPrMergeInfo (#375).
 */
export async function verifyLivePrMergeTarget({
  repo,
  number,
  expectedSha,
  expectedBase,
  expectedViewer,
  preferredMethod,
  runGraphQL = (query, vars) => ghGraphQL(query, vars, { retries: 0 }),
  runRestGet = (apiPath) => ghJson(apiPath, { retries: 0, fatalExit: false }),
}) {
  const slash = String(repo || '').indexOf('/');
  if (slash <= 0 || !SHA_RE.test(String(expectedSha || ''))) {
    return { ok: false, reason: 'invalid-target' };
  }
  const owner = repo.slice(0, slash);
  const name = repo.slice(slash + 1);
  let res;
  try {
    res = await runGraphQL(PR_MERGE_QUERY, { owner, name, number });
  } catch (err) {
    return { ok: false, reason: `verify-query-failed:${String(err?.message || err).slice(0, 120)}` };
  }
  const data = res?.data;
  const viewer = data?.viewer;
  const repository = data?.repository;
  const pr = repository?.pullRequest;
  if (!viewer?.id || !viewer?.login || !repository?.id || !pr?.id) {
    return { ok: false, reason: 'verify-incomplete' };
  }
  if (String(viewer.login).toLowerCase() !== String(expectedViewer || '').toLowerCase()) {
    return { ok: false, reason: 'actor-mismatch' };
  }
  if (!/^(WRITE|MAINTAIN|ADMIN)$/.test(String(repository.viewerPermission || ''))) {
    return { ok: false, reason: 'viewer-permission-denied' };
  }
  if (pr.merged === true) {
    return { ok: false, reason: 'already-merged', alreadyMerged: true };
  }
  if (pr.mergeQueueEntry != null) {
    return { ok: false, reason: 'already-enqueued', alreadyEnqueued: true, entryId: pr.mergeQueueEntry.id ?? null };
  }
  if (pr.mergeQueue === undefined) {
    return { ok: false, reason: 'verify-incomplete' };
  }
  if (pr.mergeQueue !== null && !(typeof pr.mergeQueue.id === 'string' && pr.mergeQueue.id)) {
    return { ok: false, reason: 'branch-rules-disallowed' };
  }
  if (pr.state !== 'OPEN' || pr.isDraft !== false) {
    return { ok: false, reason: 'pr-state-changed' };
  }
  if (!pr.baseRef?.name || pr.baseRef.name !== expectedBase) {
    return { ok: false, reason: 'base-branch-changed' };
  }
  if (pr.headRefOid !== expectedSha) {
    return { ok: false, reason: 'head-sha-changed' };
  }
  if (pr.mergeable !== 'MERGEABLE' || pr.mergeStateStatus !== 'CLEAN') {
    return { ok: false, reason: `merge-state-${pr.mergeStateStatus || pr.mergeable || 'unknown'}` };
  }
  const protection = pr.baseRef.branchProtectionRule;
  const rules = pr.baseRef.rules;
  if (
    (protection !== null && (!protection || protection.restrictsPushes !== false || protection.lockBranch !== false)) ||
    !rules ||
    !rules.pageInfo ||
    rules.pageInfo.hasNextPage !== false ||
    !Array.isArray(rules.nodes) ||
    rules.nodes.some((rule) => !rule || !rule.type || /^(LOCK_BRANCH|MERGE_QUEUE_LOCKED_REF)$/.test(rule.type))
  ) {
    return { ok: false, reason: 'branch-rules-disallowed' };
  }
  if (!(await canBypassUpdateRulesets(owner, name, rules.nodes, runRestGet))) {
    return { ok: false, reason: 'update-ruleset-blocked' };
  }
  const hasMergeQueueRule = rules.nodes.some((rule) => rule.type === 'MERGE_QUEUE');
  const hasMergeQueue = Boolean(pr.mergeQueue && pr.mergeQueue.id);
  if (hasMergeQueueRule && !hasMergeQueue) {
    return { ok: false, reason: 'branch-rules-disallowed' };
  }
  if (hasMergeQueue) {
    return {
      ok: true,
      target: {
        prId: pr.id,
        sha: pr.headRefOid,
        base: pr.baseRef.name,
        method: 'merge_queue',
        mode: 'merge_queue',
        actor: viewer.login,
      },
    };
  }
  const methods = [
    repository.mergeCommitAllowed === true &&
      !(protection && protection.requiresLinearHistory) &&
      !rules.nodes.some((rule) => rule.type === 'REQUIRED_LINEAR_HISTORY')
      ? 'MERGE'
      : null,
    repository.squashMergeAllowed === true ? 'SQUASH' : null,
    repository.rebaseMergeAllowed === true ? 'REBASE' : null,
  ].filter((method) =>
    method &&
    rules.nodes.every((rule) => {
      const allowed = rule.type === 'PULL_REQUEST' && rule.parameters?.allowedMergeMethods;
      return !Array.isArray(allowed) || allowed.includes(method);
    }),
  );
  const preferredUpper = typeof preferredMethod === 'string' ? preferredMethod.toUpperCase() : '';
  const method = MERGE_METHODS.has(preferredUpper) && methods.includes(preferredUpper)
    ? preferredUpper
    : methods.includes(repository.viewerDefaultMergeMethod)
      ? repository.viewerDefaultMergeMethod
      : methods[0];
  if (!method) return { ok: false, reason: 'no-allowed-merge-method' };
  return {
    ok: true,
    target: {
      prId: pr.id,
      sha: pr.headRefOid,
      base: pr.baseRef.name,
      method: method.toLowerCase(),
      mode: 'direct',
      actor: viewer.login,
    },
  };
}

/**
 * Default production executor: PUT /repos/{owner}/{repo}/pulls/{number}/merge
 * via execFile('gh', ...) with --include and exact sha match.
 */
export async function defaultExecuteMerge({ repo, number, sha, method }) {
  const slash = repo.indexOf('/');
  const owner = encodeURIComponent(repo.slice(0, slash));
  const name = encodeURIComponent(repo.slice(slash + 1));
  const endpoint = `repos/${owner}/${name}/pulls/${number}/merge`;
  try {
    const { stdout } = await exec(
      'gh',
      ['api', '--include', '-X', 'PUT', endpoint, '-f', `sha=${sha}`, '-f', `merge_method=${method}`],
      { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
    );
    const { statusCode, body } = splitHttpResponse(stdout);
    let data = null;
    try { data = JSON.parse(body); } catch { data = null; }
    return { statusCode, data, error: null };
  } catch (err) {
    const { statusCode, body } = splitHttpResponse(String(err?.stdout ?? ''));
    let data = null;
    try { data = body ? JSON.parse(body) : null; } catch { data = null; }
    const statusFromStderr = /\bHTTP (\d{3})\b/.exec(String(err?.stderr ?? ''))?.[1];
    return {
      statusCode: statusCode ?? (statusFromStderr ? Number(statusFromStderr) : null),
      data,
      error: String(err?.stderr || err?.message || err).slice(0, 240),
    };
  }
}

export function parseEnqueueGraphQLResponse(statusCode, body, fallbackError) {
  let parsed = null;
  try { parsed = body ? JSON.parse(body) : null; } catch { parsed = null; }
  const data = parsed?.data ?? null;
  const errors = Array.isArray(parsed?.errors) ? parsed.errors : [];
  const entry = data?.enqueuePullRequest?.mergeQueueEntry ?? null;
  if (errors.length === 0 && entry?.id) {
    return {
      statusCode,
      entryId: entry.id,
      state: entry.state ?? null,
      position: entry.position ?? null,
      rejected: false,
      error: null,
    };
  }
  const statusStr = statusCode != null ? String(statusCode) : '';
  if (errors.length > 0) {
    const hasData = Boolean(
      data && typeof data === 'object' && Object.keys(data).some((k) => data[k] !== null),
    );
    const beforeRun = errors.every(
      (e) => e && typeof e === 'object' && GRAPHQL_BEFORE_RUN_RE.test(String(e.type || e.extensions?.code || '')),
    );
    const reason = errors.map((e) => e?.message || e?.type || 'GraphQL error').join('; ');
    return {
      statusCode,
      entryId: entry?.id ?? null,
      rejected: (!hasData && beforeRun) || REJECTED_STATUS_RE.test(statusStr),
      error: String(reason || fallbackError || `HTTP ${statusStr || 'error'}`).slice(0, 240),
    };
  }
  return {
    statusCode,
    entryId: null,
    rejected: REJECTED_STATUS_RE.test(statusStr),
    error: String(parsed?.message || fallbackError || `HTTP ${statusStr || 'unknown'}`).slice(0, 240),
  };
}

/**
 * Default production enqueue executor: GraphQL enqueuePullRequest with exact expectedHeadOid.
 */
export async function defaultExecuteEnqueue({ prId, sha }) {
  try {
    const { stdout } = await exec(
      'gh',
      [
        'api', '--include', 'graphql',
        '-f', `query=${ENQUEUE_PR_MUTATION}`,
        '-f', `pullRequestId=${prId}`,
        '-f', `expectedHeadOid=${sha}`,
      ],
      { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
    );
    const { statusCode, body } = splitHttpResponse(stdout);
    return parseEnqueueGraphQLResponse(statusCode, body, null);
  } catch (err) {
    const { statusCode, body } = splitHttpResponse(String(err?.stdout ?? ''));
    const statusFromStderr = /\bHTTP (\d{3})\b/.exec(String(err?.stderr ?? ''))?.[1];
    return parseEnqueueGraphQLResponse(
      statusCode ?? (statusFromStderr ? Number(statusFromStderr) : null),
      body,
      String(err?.stderr || err?.message || err).slice(0, 240),
    );
  }
}

async function defaultRecheckMerged({ repo, number, runGraphQL = (q, v) => ghGraphQL(q, v, { retries: 0 }) }) {
  const slash = repo.indexOf('/');
  const owner = repo.slice(0, slash);
  const name = repo.slice(slash + 1);
  try {
    const res = await runGraphQL(PR_MERGED_RECHECK_QUERY, { owner, name, number });
    const pr = res?.data?.repository?.pullRequest;
    return {
      known: Boolean(pr),
      merged: pr?.merged === true,
      enqueued: Boolean(pr?.mergeQueueEntry?.id),
      entryId: pr?.mergeQueueEntry?.id ?? null,
    };
  } catch {
    return { known: false, merged: false, enqueued: false, entryId: null };
  }
}

/**
 * Execute an explicitly authorized auto-merge (or merge-queue enqueue) with strict 3-state semantics:
 *   - 'not-eligible' (no write sent)
 *   - 'merged'       (confirmed merged on GitHub)
 *   - 'enqueued'     (confirmed added to GitHub Merge Queue)
 *   - 'rejected'     (explicit GitHub rejection / 4xx, not merged or enqueued)
 *   - 'unknown'      (write sent, outcome uncertain — fail closed, never retry SHA)
 */
export async function attemptAutoMerge({
  repo,
  number,
  snap,
  match,
  now,
  persistBeforeWrite,
  verifyTarget = verifyLivePrMergeTarget,
  executeMerge = defaultExecuteMerge,
  executeEnqueue = defaultExecuteEnqueue,
  recheckMerged = defaultRecheckMerged,
}) {
  const expectedSha = snap.latestCommitOid;
  const verified = await verifyTarget({
    repo,
    number,
    expectedSha,
    expectedBase: snap.baseRefName,
    expectedViewer: snap.viewer,
    preferredMethod: match.entry?.method,
  });
  if (!verified.ok) {
    if (verified.alreadyMerged) {
      return { outcome: 'merged', sha: expectedSha, method: match.entry?.method || 'merge', scope: match.scope, alreadyMerged: true };
    }
    if (verified.alreadyEnqueued) {
      return {
        outcome: 'enqueued',
        sha: expectedSha,
        method: 'merge_queue',
        scope: match.scope,
        entryId: verified.entryId ?? null,
        alreadyEnqueued: true,
      };
    }
    return { outcome: 'not-eligible', reason: verified.reason || 'verification-failed' };
  }

  const target = verified.target;
  const isMergeQueue = target.mode === 'merge_queue' || target.method === 'merge_queue';
  if (isMergeQueue && !target.prId) {
    return { outcome: 'not-eligible', reason: 'invalid-target' };
  }
  // Persist the pending write marker BEFORE touching GitHub so a crash mid-request
  // never leaves the next tick free to blindly retry an unknown external write.
  try {
    persistBeforeWrite({
      sha: target.sha,
      status: 'pending',
      method: target.method,
      scope: match.scope,
      actor: target.actor,
      at: now,
    });
  } catch (err) {
    return { outcome: 'not-eligible', reason: `state-persist-failed:${String(err?.message || err).slice(0, 120)}` };
  }

  if (isMergeQueue) {
    let res;
    try {
      res = await executeEnqueue({ repo, number, prId: target.prId, sha: target.sha });
    } catch (err) {
      res = { statusCode: null, entryId: null, rejected: false, error: String(err?.message || err).slice(0, 200) };
    }
    const entryId = res?.entryId ?? res?.data?.enqueuePullRequest?.mergeQueueEntry?.id ?? null;
    if (entryId && !res?.error && !res?.rejected) {
      return {
        outcome: 'enqueued',
        sha: target.sha,
        method: 'merge_queue',
        scope: match.scope,
        actor: target.actor,
        entryId,
      };
    }
    const statusStr = res?.statusCode != null ? String(res.statusCode) : '';
    if (res?.rejected === true || REJECTED_STATUS_RE.test(statusStr)) {
      return {
        outcome: 'rejected',
        sha: target.sha,
        method: 'merge_queue',
        scope: match.scope,
        statusCode: res?.statusCode ?? null,
        reason: String(res?.error || `HTTP ${statusStr || 'rejected'}`).slice(0, 200),
      };
    }
    const recheck = await recheckMerged({ repo, number }).catch(() => ({
      known: false, merged: false, enqueued: false, entryId: null,
    }));
    if (recheck.merged === true) {
      return {
        outcome: 'merged',
        sha: target.sha,
        method: 'merge_queue',
        scope: match.scope,
        actor: target.actor,
        confirmedByRecheck: true,
      };
    }
    if (recheck.enqueued === true) {
      return {
        outcome: 'enqueued',
        sha: target.sha,
        method: 'merge_queue',
        scope: match.scope,
        actor: target.actor,
        entryId: recheck.entryId ?? null,
        confirmedByRecheck: true,
      };
    }
    return {
      outcome: 'unknown',
      sha: target.sha,
      method: 'merge_queue',
      scope: match.scope,
      reason: String(res?.error || `ambiguous-status-${statusStr || 'none'}`).slice(0, 200),
    };
  }

  let res;
  try {
    res = await executeMerge({ repo, number, sha: target.sha, method: target.method });
  } catch (err) {
    res = { statusCode: null, data: null, error: String(err?.message || err).slice(0, 200) };
  }

  if (res?.data && res.data.merged === true) {
    return {
      outcome: 'merged', sha: target.sha, method: target.method, scope: match.scope, actor: target.actor,
      ...(typeof res.data.sha === 'string' ? { mergeCommit: res.data.sha } : {}),
    };
  }
  const statusStr = res?.statusCode != null ? String(res.statusCode) : '';
  if ((res?.data && res.data.merged === false) || REJECTED_STATUS_RE.test(statusStr)) {
    return {
      outcome: 'rejected',
      sha: target.sha,
      method: target.method,
      scope: match.scope,
      statusCode: res?.statusCode ?? null,
      reason: String(res?.data?.message || res?.error || `HTTP ${statusStr || 'rejected'}`).slice(0, 200),
    };
  }

  // Ambiguous result after request may have been sent: perform one read-only recheck.
  const recheck = await recheckMerged({ repo, number }).catch(() => ({ known: false, merged: false }));
  if (recheck.merged === true) {
    return {
      outcome: 'merged',
      sha: target.sha,
      method: target.method,
      scope: match.scope,
      actor: target.actor,
      confirmedByRecheck: true,
    };
  }
  return {
    outcome: 'unknown',
    sha: target.sha,
    method: target.method,
    scope: match.scope,
    reason: String(res?.error || `ambiguous-status-${statusStr || 'none'}`).slice(0, 200),
  };
}
