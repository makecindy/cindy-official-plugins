/**
 * Follow-up pacing and round batching (pure functions, no I/O).
 *
 * Pacing: the schedule fires often, but each check first asks "is a look due yet?" from what the
 * last check saw, so a PR that only waits for a human costs nothing between looks:
 *   - fast (every tick): a host trigger, an unacknowledged update, a due defer or no-checks deadline,
 *     or an open settle window;
 *   - active: checks running, something failing or conflicting, a new commit or an agent round
 *     in the last hour (every tick of the 5-minute schedule);
 *   - waiting: only a human approval or the merge is left;
 *   - quiet: a draft, or nothing changed for hours;
 *   - otherwise idle.
 *
 * Batching (the settle window): after a push, bot reviewers that review this repository usually
 * answer within minutes. Waking the agent on the first failed check or the first bot comment makes
 * it push again while the other reviewers are still on the old commit, which costs a whole extra
 * round. So for up to SETTLE_MAX_MS after a new commit is first seen, news that only bots or checks
 * produced is held until every expected bot has answered on the new commit (a submitted review or
 * a 👍 reaction for "no suggestions"). People's comments, merge-queue problems and
 * draft changes are never held. Checks are not waited for: the agent looks at them again before it
 * pushes, so a failure that lands while it works joins the same round.
 */
import { isPassiveRetryWait, isSettledBaselineWait, waitDueAt, waitIsDue } from './follow-wait.mjs';

export const TICK_MS = 5 * 60_000;
export const PACE_MS = {
  fast: 0,
  active: 5 * 60_000,
  idle: 10 * 60_000,
  backoff: 15 * 60_000,
  waiting: 30 * 60_000,
  quiet: 60 * 60_000,
};
/**
 * Ultra-long fallback polling intervals when the Cindy host reports a healthy live
 * GitHub App webhook subscription (`CINDY_PR_WEBHOOK_HEALTHY=1` / stdin `webhookHealthy: true`).
 * PR/CI/review events wake immediately via webhook, while bounded local timers (bot settling,
 * auto-merge grace, no-checks, explicit waits/defers) emit exact one-shot `CINDY_NEXT_CHECK_AT`
 * alarms so long fallback intervals never delay short windows.
 */
export const WEBHOOK_PACE_MS = {
  fast: 0,
  active: 60 * 60_000,
  idle: 2 * 60 * 60_000,
  backoff: 2 * 60 * 60_000,
  waiting: 4 * 60 * 60_000,
  quiet: 4 * 60 * 60_000,
};
const NO_CHECKS_DEADLINE_MS = 15 * 60_000;
/** The cron fires every TICK_MS but never exactly on time; a look this much early still counts as due. */
export const PACE_SLACK_MS = 60_000;
export const ACTIVE_WINDOW_MS = 60 * 60_000;
export const QUIET_AFTER_MS = 6 * 60 * 60_000;
/** A closed PR can reopen without a host watch event; check a stranded schedule once per day. */
export const CLOSED_REOPEN_CHECK_MS = 24 * 60 * 60_000;
export const SETTLE_MAX_MS = 20 * 60_000;
/** Check-run-backed reviewer Apps register a check run shortly after push when they intend to run; stop holding if absent after this window. */
export const CHECK_APP_NO_SHOW_MS = 5 * 60_000;
/**
 * Brief propagation grace after a reviewer App's check run completes before irreversible auto-merge
 * assumes no inline review/comments are still landing (e.g. Cursor Bugbot / Greptile / CodeRabbit
 * finishing a check run seconds before their review appears in GraphQL).
 */
export const CHECK_COMPLETION_GRACE_MS = 30_000;
/**
 * Auto-merge settle bound for quiet expected bots that have shown no sign of starting a review on
 * the new commit (no EYES reaction, no in-progress reviewer check, no PENDING review, no new
 * review status comment). Equals one 5-minute tick minus PACE_SLACK_MS so jittered cron ticks
 * unblock auto-merge on the first follow-up check instead of waiting an extra cycle. Any bot with
 * active in-progress evidence still holds auto-merge up to SETTLE_MAX_MS.
 */
export const AUTO_MERGE_QUIET_SETTLE_MS = TICK_MS - PACE_SLACK_MS;
/** Bot activity this long before the commit was first seen still counts (the check runs on a tick). */
export const SETTLE_SLACK_MS = 5 * 60_000;
/** A repository bot that has not reviewed anything for this long is no longer waited for. */
export const REPO_BOT_TTL_MS = 14 * 24 * 60 * 60_000;

const WAITING_VERDICTS = new Set(['READY', 'BLOCKED_HUMAN']);

/** `chatgpt-codex-connector[bot]` and `chatgpt-codex-connector` are the same account. */
export function botKey(login) {
  return String(login ?? '').trim().toLowerCase().replace(/\[bot\]$/, '');
}

const timeOf = (value) => {
  const at = Date.parse(value ?? '');
  return Number.isFinite(at) ? at : null;
};

const NON_REVIEW_STATES = new Set(['APPROVED', 'DISMISSED', 'PENDING']);

/**
 * Non-reviewer check/compliance Apps and slow SAST/quality scanners (such as CodeQL,
 * GitHub Code Quality, DCO, Dependabot, Renovate) are not rapid AI code reviewers and
 * must never be auto-enrolled into the 20-minute post-push settling wait.
 */
export const NON_REVIEWER_CHECK_APP_SLUGS = new Set([
  'github-actions',
  'github-advanced-security',
  'github-code-quality',
  'dco',
  'dependabot',
  'renovate',
]);

const REVIEW_CHECK_NAME_RE = /(?:review|bugbot|coderabbit|greptile|copilot|sourcery|qodo|ellipsis|cubic|bito|devin|claude|codex)/i;

function isReviewerCheckApp(check) {
  const slug = botKey(check?.appSlug);
  if (!slug || NON_REVIEWER_CHECK_APP_SLUGS.has(slug)) return false;
  if (!Number.isInteger(check?.appId) || check.appId <= 0) return false;
  return REVIEW_CHECK_NAME_RE.test(`${check?.name ?? ''} ${slug}`);
}

/**
 * Bots with concrete code-review activity on this snapshot (commented/requested-changes review,
 * inline thread comment, bot reaction, or a dedicated reviewer App check run). Used to decide
 * whether an APPROVED or DISMISSED review comes from a real reviewer bot rather than an
 * approval-only auto-merge gate bot (which never reviews ordinary PRs and must not hold settling).
 */
function corroboratedReviewerBots(snap) {
  const bots = new Set();
  for (const review of snap?.reviews ?? []) {
    if (!review?.authorIsBot || !review.author) continue;
    const state = String(review.state ?? '').toUpperCase();
    const key = botKey(review.author);
    if (!NON_REVIEW_STATES.has(state) && !NON_REVIEWER_CHECK_APP_SLUGS.has(key)) bots.add(key);
  }
  for (const thread of snap?.reviewThreads?.nodes ?? []) {
    for (const comment of thread?.comments ?? []) {
      const key = botKey(comment?.author);
      if (comment?.authorIsBot && key && !NON_REVIEWER_CHECK_APP_SLUGS.has(key)) bots.add(key);
    }
  }
  for (const reaction of snap?.reactions ?? []) {
    const key = botKey(reaction?.author);
    if (/\[bot\]$/i.test(String(reaction?.author ?? '')) && !NON_REVIEWER_CHECK_APP_SLUGS.has(key)) bots.add(key);
  }
  // A dedicated rapid reviewer GitHub App (e.g. Greptile, Cursor Bugbot) runs its own review check suite;
  // github-actions, DCO, and slow security/quality scanners (CodeQL / github-advanced-security) do not corroborate.
  for (const check of snap?.reviewerChecks ?? []) {
    if (isReviewerCheckApp(check)) {
      bots.add(botKey(check.appSlug));
    }
  }
  bots.delete('');
  return bots;
}

function isReviewerBotReview(review, corroborated) {
  if (!review?.authorIsBot || !review.author) return false;
  const key = botKey(review.author);
  if (NON_REVIEWER_CHECK_APP_SLUGS.has(key)) return false;
  const state = String(review.state ?? '').toUpperCase();
  if (state === 'PENDING') return false;
  if (state === 'APPROVED' || state === 'DISMISSED') return corroborated.has(key);
  return true;
}

/**
 * Bots that review this PR or this repository: bot authors of code reviews (not approval-only
 * auto-merge bots), and bot accounts that react on the PR (Codex answers a push with only a 👍
 * when it has no suggestions). Plain comment bots (deploy previews, CI summaries) neither review
 * nor react, and are never waited for.
 */
export function reviewerBotsOf(snap) {
  const bots = new Set();
  const corroborated = corroboratedReviewerBots(snap);
  for (const review of snap?.reviews ?? []) {
    if (isReviewerBotReview(review, corroborated)) bots.add(botKey(review.author));
  }
  for (const reaction of snap?.reactions ?? []) {
    if (/\[bot\]$/i.test(String(reaction?.author ?? ''))) bots.add(botKey(reaction.author));
  }
  return bots;
}

/** When each reviewer bot last reviewed or reacted on this PR (ms); bots with no usable time are left out. */
function reviewerBotActivity(snap) {
  const last = new Map();
  const corroborated = corroboratedReviewerBots(snap);
  const note = (login, value) => {
    const at = timeOf(value);
    if (at === null) return;
    const key = botKey(login);
    if (key && at > (last.get(key) ?? 0)) last.set(key, at);
  };
  for (const review of snap?.reviews ?? []) {
    if (isReviewerBotReview(review, corroborated)) note(review.author, review.submittedAt);
  }
  for (const reaction of snap?.reactions ?? []) {
    if (/\[bot\]$/i.test(String(reaction?.author ?? ''))) note(reaction.author, reaction.at);
  }
  return last;
}

/**
 * Merge this snapshot's reviewer bots into a repository record `{ <bot>: lastActivityAtMs }`, using the
 * time of the review or reaction itself (an old PR that still shows a retired bot's review must not keep
 * renewing it), and dropping bots idle for REPO_BOT_TTL_MS.
 */
export function updateRepoBots(record, snap, now) {
  const next = {};
  for (const [bot, at] of Object.entries(record && typeof record === 'object' ? record : {})) {
    const key = botKey(bot);
    if (!key || NON_REVIEWER_CHECK_APP_SLUGS.has(key)) continue;
    if (Number.isFinite(Number(at)) && now - Number(at) < REPO_BOT_TTL_MS) next[key] = Number(at);
  }
  for (const [bot, at] of reviewerBotActivity(snap)) {
    if (NON_REVIEWER_CHECK_APP_SLUGS.has(bot)) continue;
    if (now - at < REPO_BOT_TTL_MS && at > (next[bot] ?? 0)) next[bot] = at;
  }
  return next;
}

/** Reviewer GitHub Apps observed running dedicated review check suites on this snapshot (excludes github-actions, DCO, and slow security scanners). */
export function reviewerCheckAppBotsOf(snap) {
  const bots = new Set();
  for (const check of snap?.reviewerChecks ?? []) {
    if (isReviewerCheckApp(check)) {
      bots.add(botKey(check.appSlug));
    }
  }
  bots.delete('');
  return bots;
}

/** Merge this snapshot's dedicated reviewer check Apps into `{ <bot>: lastSeenAtMs }`, expiring after REPO_BOT_TTL_MS. */
export function updateRepoCheckAppBots(record, snap, now) {
  const next = {};
  for (const [bot, at] of Object.entries(record && typeof record === 'object' ? record : {})) {
    const key = botKey(bot);
    if (!key || NON_REVIEWER_CHECK_APP_SLUGS.has(key)) continue;
    if (Number.isFinite(Number(at)) && now - Number(at) < REPO_BOT_TTL_MS) next[key] = Number(at);
  }
  for (const check of snap?.reviewerChecks ?? []) {
    if (!isReviewerCheckApp(check)) continue;
    const slug = botKey(check.appSlug);
    const at = timeOf(check.completedAt) ?? timeOf(check.startedAt) ?? now;
    if (now - at < REPO_BOT_TTL_MS && at > (next[slug] ?? 0)) next[slug] = at;
  }
  return next;
}

/** Carry forward known check-run-backed reviewer Apps on this PR. */
export function resolvePrCheckAppBots(previous, snap) {
  const prevList = Array.isArray(previous?.reviewerCheckAppBots)
    ? previous.reviewerCheckAppBots.map(botKey).filter((b) => b && !NON_REVIEWER_CHECK_APP_SLUGS.has(b))
    : [];
  return [...new Set([...prevList, ...reviewerCheckAppBotsOf(snap)])].sort();
}

export const REVIEWER_BOTS_VERSION = 2;

const REVIEW_WINDOW_LIMIT = 50;
const REACTION_WINDOW_LIMIT = 30;

function hasCompleteBotHistory(snap) {
  if (!Array.isArray(snap?.reviews)) return false;
  if (snap.reviews.length >= REVIEW_WINDOW_LIMIT) return false;
  if ((snap.reactions ?? []).length >= REACTION_WINDOW_LIMIT) return false;
  if (snap.checksSummary?.unavailable || snap.checksSummary?.truncated) return false;
  if (snap.reviewThreads?.truncated || snap.gate?.truncated) return false;
  return true;
}

/**
 * Carry forward this PR's known reviewer bots onto `snap`.
 * - v2 state (`previous.reviewerBotsVersion === REVIEWER_BOTS_VERSION`) already contains only vetted
 *   reviewer bots, so they stay even before a new commit's checks register.
 * - Legacy state (pre-v2) may contain approval-only auto-merge bots recorded before filtering: when
 *   `snap` carries the PR's complete review, reaction, thread and check history, drop legacy bots
 *   only when distinguishable current-head evidence rules them out (an APPROVED/DISMISSED on
 *   `latestCommitOid` without a dedicated reviewer App check, or no reviews on `snap`). Legacy bots
 *   whose only review is an older-head APPROVED/DISMISSED stay retained at v1 across settle-window
 *   expiries and subsequent pushes until distinguishable current-head evidence arrives (no extra
 *   historical-commit GraphQL queries).
 */
export function resolvePrReviewerBots(previous, snap) {
  const current = reviewerBotsOf(snap);
  const prevList = Array.isArray(previous?.reviewerBots)
    ? previous.reviewerBots.map(botKey).filter((b) => b && !NON_REVIEWER_CHECK_APP_SLUGS.has(b))
    : [];
  if (previous?.reviewerBotsVersion === REVIEWER_BOTS_VERSION || prevList.length === 0) {
    return { bots: [...new Set([...prevList, ...current])].sort(), version: REVIEWER_BOTS_VERSION };
  }
  if (!hasCompleteBotHistory(snap)) {
    return { bots: [...new Set([...prevList, ...current])].sort(), version: previous?.reviewerBotsVersion ?? 1 };
  }
  const head = snap?.latestCommitOid ?? null;
  const unconfirmedLegacy = [];
  for (const bot of prevList) {
    if (current.has(bot)) continue;
    const botReviews = (snap.reviews ?? []).filter((r) => r?.authorIsBot && botKey(r.author) === bot);
    const hasCurrentHeadApproval = Boolean(head) && botReviews.some((r) => {
      const state = String(r.state ?? '').toUpperCase();
      return (state === 'APPROVED' || state === 'DISMISSED') && r.commitOid === head;
    });
    const hasOlderApproval = botReviews.some((r) => {
      const state = String(r.state ?? '').toUpperCase();
      return (state === 'APPROVED' || state === 'DISMISSED') && (!head || r.commitOid !== head);
    });
    if (!hasCurrentHeadApproval && hasOlderApproval) {
      unconfirmedLegacy.push(bot);
    }
  }
  return {
    bots: [...new Set([...current, ...unconfirmedLegacy])].sort(),
    version: unconfirmedLegacy.length === 0 ? REVIEWER_BOTS_VERSION : (previous?.reviewerBotsVersion ?? 1),
  };
}

function requestedReviewerBotsOf(snap) {
  const bots = new Set();
  for (const login of snap?.requestedReviewerBots ?? []) {
    const key = botKey(login);
    if (key) bots.add(key);
  }
  return bots;
}

function pendingReviewerBotsOf(snap, head) {
  const bots = new Set();
  for (const review of snap?.reviews ?? []) {
    if (!review?.authorIsBot || !review.author) continue;
    if (String(review.state ?? '').toUpperCase() !== 'PENDING') continue;
    if (head && review.commitOid && review.commitOid !== head) continue;
    const key = botKey(review.author);
    if (key) bots.add(key);
  }
  return bots;
}

function currentReviewCheckBotsOf(snap, head) {
  const bots = new Set();
  if (!head || snap?.checksSummary?.unavailable || snap?.checksSummary?.truncated) return bots;
  for (const check of snap?.reviewerChecks ?? []) {
    if (check?.headSha !== head) continue;
    // Keep successful review checks in the same round after they finish, including first reads.
    if (check.status === 'COMPLETED' && !['SUCCESS', 'NEUTRAL'].includes(check.conclusion)) continue;
    if (isReviewerCheckApp(check)) bots.add(botKey(check.appSlug));
  }
  return bots;
}

/** Bots to wait for on a new commit: this PR's reviewer bots plus the repository's recent ones. */
export function expectedBots({ snap, previous, repoBots, viewer }) {
  const head = snap?.latestCommitOid ?? null;
  const bots = new Set(resolvePrReviewerBots(previous, snap).bots);
  for (const bot of Object.keys(repoBots ?? {})) {
    const key = botKey(bot);
    if (key && !NON_REVIEWER_CHECK_APP_SLUGS.has(key)) bots.add(key);
  }
  for (const bot of requestedReviewerBotsOf(snap)) {
    if (!NON_REVIEWER_CHECK_APP_SLUGS.has(bot)) bots.add(bot);
  }
  for (const bot of pendingReviewerBotsOf(snap, head)) {
    if (!NON_REVIEWER_CHECK_APP_SLUGS.has(bot)) bots.add(bot);
  }
  for (const bot of currentReviewCheckBotsOf(snap, head)) bots.add(bot);
  if (viewer) bots.delete(botKey(viewer));
  bots.delete('');
  return [...bots].sort();
}

const CODEX_BOT_KEY = 'chatgpt-codex-connector';
const CODEX_STATE_RE = /<!--\s*codex-review-state:v1\s+(\{[\s\S]*?\})\s*-->/;
const PREV_REVIEW_COMMENT_SLACK_MS = 30_000;

/**
 * Parse Codex's machine-structured state comment (`<!-- codex-review-state:v1 {...} -->`).
 * Returns the parsed plain object, or null when absent/invalid.
 */
export function parseCodexReviewState(body) {
  if (typeof body !== 'string' || !body.includes('codex-review-state:v1')) return null;
  const match = CODEX_STATE_RE.exec(body);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isCodexBotComment(comment) {
  if (!comment || botKey(comment.author) !== CODEX_BOT_KEY) return false;
  return comment.authorIsBot === true || /\[bot\]$/i.test(String(comment.author ?? ''));
}

function codexTracksForHead(state, head) {
  if (!state || !head) return [];
  const tracks = [];
  for (const track of Object.values(state)) {
    if (!track || typeof track !== 'object' || Array.isArray(track)) continue;
    if (track.commit_sha === head) tracks.push(track);
  }
  return tracks;
}

function latestCodexReviewState(snap) {
  let best = null;
  let bestAt = -Infinity;
  for (const comment of snap?.comments ?? []) {
    if (!isCodexBotComment(comment)) continue;
    const state = parseCodexReviewState(comment.body);
    if (!state) continue;
    const at = timeOf(comment.updatedAt) ?? timeOf(comment.createdAt) ?? -Infinity;
    if (best === null || at >= bestAt) {
      best = state;
      bestAt = at;
    }
  }
  return best;
}

export function codexHasUnresolvedFindings(snap, head = snap?.latestCommitOid ?? null) {
  const tracks = codexTracksForHead(latestCodexReviewState(snap), head);
  return tracks.some((track) => track.has_unresolved_findings === true);
}

/** Direct (non-check-only) answers on `head` since `since` (submitted review, 👍 reaction, or Codex state). */
function botsAnsweredDirectly(snap, bots, head, since) {
  const answered = new Set();
  const after = (value) => {
    const at = timeOf(value);
    return at !== null && at >= since;
  };
  const wanted = new Set(bots);
  const mark = (login) => {
    const key = botKey(login);
    if (wanted.has(key)) answered.add(key);
  };
  for (const review of snap?.reviews ?? []) {
    if (!['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'].includes(review?.state)) continue;
    // A review that names its commit answers for that commit only; time decides just when it names none.
    if (review?.commitOid ? review.commitOid === head : after(review?.submittedAt)) mark(review?.author);
  }
  // Plain comments (including edited status summaries) and individual inline findings do not
  // prove the reviewer has finished. Unknown/comment-only bots retain the 20-minute bound.
  // Exception: Codex's machine-structured `codex-review-state:v1` payload binds completion to the
  // exact commit_sha (GitHub deduplicates reactions per user, so THUMBS_UP timestamps do not always
  // advance on later commits).
  if (wanted.has(CODEX_BOT_KEY)) {
    const codexState = latestCodexReviewState(snap);
    const tracks = codexTracksForHead(codexState, head);
    if (tracks.length > 0 && tracks.every((track) => String(track.status ?? '').toLowerCase() === 'completed')) {
      answered.add(CODEX_BOT_KEY);
    }
  }
  // EYES means started, not finished. Only a positive completion reaction closes the window.
  for (const reaction of snap?.reactions ?? []) {
    if (reaction?.content === 'THUMBS_UP' && after(reaction?.at)) mark(reaction?.author);
  }
  return answered;
}

/** Latest completed check timestamp per expected bot when every latest check run on `head` succeeded/was neutral. */
function checkRunCompletionTimes(snap, bots, head) {
  const completedAtByBot = new Map();
  if (snap?.checksSummary?.unavailable || snap?.checksSummary?.truncated) return completedAtByBot;
  for (const bot of new Set(bots)) {
    const latest = new Map();
    let unfinished = false;
    for (const c of snap?.reviewerChecks ?? []) {
      if (c.headSha !== head || botKey(c.appSlug) !== bot || !Number.isInteger(c.appId) || c.appId <= 0) continue;
      const at = timeOf(c.startedAt);
      if (!c.name) continue;
      // 排队或等待中、还没有开始时间的重跑:只要它没结束就不能凭旧的成功算「已答复」。
      if (at === null) {
        if (c.status !== 'COMPLETED') unfinished = true;
        continue;
      }
      const key = `${c.appId}:${c.name}`;
      const old = latest.get(key);
      if (!old || at > old.at) latest.set(key, { at, c });
      else if (at === old.at && (c.status !== old.c.status || c.conclusion !== old.c.conclusion)) {
        latest.set(key, { at, c: { ...c, status: 'UNKNOWN' } });
      }
    }
    if (!unfinished && latest.size && [...latest.values()].every(({ c }) => c.status === 'COMPLETED'
      && (c.conclusion === 'SUCCESS' || c.conclusion === 'NEUTRAL')
      && timeOf(c.completedAt) !== null)) {
      const latestCompleted = Math.max(...[...latest.values()].map(({ c }) => timeOf(c.completedAt)));
      completedAtByBot.set(bot, latestCompleted);
    }
  }
  return completedAtByBot;
}

/** Which expected bots have answered on `head` since `since` (ms). */
export function botsAnswered(snap, bots, head, since) {
  const answered = botsAnsweredDirectly(snap, bots, head, since);
  // Only an expected reviewer's own GitHub App can supply its completion signal.
  // Keep the latest attempt per app/check; a failed/cancelled/skipped run is not success.
  for (const bot of checkRunCompletionTimes(snap, bots, head).keys()) {
    answered.add(bot);
  }
  return [...answered].sort();
}

/**
 * Which expected bots show active in-progress evidence on `head` since `since` (ms):
 * an EYES reaction, an unfinished reviewer App check run on `head`, a PENDING review on `head`,
 * a Codex structured state with a non-completed track for `head`, or a recent bot status comment
 * that is not simply the summary of an earlier commit's submitted review.
 */
export function botsStarted(snap, bots, head, since) {
  const started = new Set();
  const after = (value) => {
    const at = timeOf(value);
    return at !== null && at >= since;
  };
  const wanted = new Set(bots);
  const mark = (login) => {
    const key = botKey(login);
    if (wanted.has(key)) started.add(key);
  };
  for (const reaction of snap?.reactions ?? []) {
    if (reaction?.content === 'EYES' && after(reaction?.at)) mark(reaction?.author);
  }
  for (const bot of requestedReviewerBotsOf(snap)) {
    if (wanted.has(bot)) started.add(bot);
  }
  if (!snap?.checksSummary?.unavailable && !snap?.checksSummary?.truncated) {
    for (const c of snap?.reviewerChecks ?? []) {
      if (c.headSha !== head || !Number.isInteger(c.appId) || c.appId <= 0 || !c.name) continue;
      const slug = botKey(c.appSlug);
      if (wanted.has(slug) && c.status !== 'COMPLETED') started.add(slug);
    }
  }
  const otherHeadReviewAt = new Map();
  for (const review of snap?.reviews ?? []) {
    const state = String(review?.state ?? '').toUpperCase();
    if (state === 'PENDING') {
      if (review?.authorIsBot === false) continue;
      if (review?.commitOid ? review.commitOid === head : (after(review?.updatedAt) || after(review?.submittedAt))) {
        mark(review?.author);
      }
      continue;
    }
    if (!review?.commitOid || review.commitOid === head) continue;
    const key = botKey(review?.author);
    if (!wanted.has(key)) continue;
    const at = timeOf(review?.submittedAt);
    if (at !== null && at > (otherHeadReviewAt.get(key) ?? -Infinity)) {
      otherHeadReviewAt.set(key, at);
    }
  }
  for (const comment of snap?.comments ?? []) {
    if (comment?.authorIsBot === false) continue;
    const key = botKey(comment?.author);
    if (!wanted.has(key)) continue;
    if (isCodexBotComment(comment)) {
      const codexState = parseCodexReviewState(comment.body);
      if (codexState) {
        const tracks = codexTracksForHead(codexState, head);
        if (tracks.some((track) => String(track.status ?? '').toLowerCase() !== 'completed')) {
          started.add(key);
        }
        continue;
      }
    }
    const at = timeOf(comment?.updatedAt) ?? timeOf(comment?.createdAt);
    if (at === null || at < since) continue;
    const prevReviewAt = otherHeadReviewAt.get(key);
    if (prevReviewAt !== undefined && prevReviewAt >= at - PREV_REVIEW_COMMENT_SLACK_MS) continue;
    started.add(key);
  }
  return [...started].sort();
}

const AUTO_APPROVAL_RE = /^(?:auto[- ]?approved(?:\s+(?:by|via|for)\b|\s*[:(—–-]|$)|automatically\s+approved(?:\s+(?:by|via|for)\b|\s*[:(—–-]|$))/i;
const ACTION_HINT_RE = /[?？]|\b(?:please|fix|rename|change|update|nit|todo|however|but)\b|请|修改|改成|注意|不过|但是/i;

function isBareApprovalBody(body) {
  // Classify metadata-only approvals without rewriting untrusted Markdown.
  // Metadata between two pieces of visible text is not a bare approval.
  const parts = String(body ?? '').split(/<!--[\s\S]*?-->/g).map(part => part.trim()).filter(Boolean);
  if (parts.length === 0) return true;
  if (parts.length !== 1) return false;
  const [text] = parts;
  if (text.length > 320 || /[\r\n]/.test(text)) return false;
  return AUTO_APPROVAL_RE.test(text) && !ACTION_HINT_RE.test(text);
}

/** An approval without actionable review feedback asks nothing of the agent; it joins the batch the bots complete. */
export const isBareApprovalRemark = (remark) => String(remark?.state ?? '').toUpperCase() === 'APPROVED'
  && isBareApprovalBody(remark?.body);
const bareApproval = isBareApprovalRemark;

/** Events that wake the agent at once even while a round is settling. */
export function breaksSettle(events) {
  return events.some((event) =>
    (event.kind === 'remarks' && (event.remarks ?? []).some((remark) => !remark.authorIsBot && !bareApproval(remark)))
    || event.kind === 'worktree'
    || event.kind === 'conflicting'
    || event.kind === 'wait-changed'
    || event.kind === 'merge-queue'
    || event.kind === 'draft-entered'
    || event.kind === 'draft-exited');
}

/** Whether `bot` has shown any activity on `head` since `since` (check run, review, reaction, comment, or active review request). */
function botStartedOnHead(snap, bot, head, since) {
  if (requestedReviewerBotsOf(snap).has(bot)) return true;
  const after = (value) => {
    const at = timeOf(value);
    return at !== null && at >= since;
  };
  for (const c of snap?.reviewerChecks ?? []) {
    if (c.headSha === head && botKey(c.appSlug) === bot && Number.isInteger(c.appId) && c.appId > 0) return true;
  }
  for (const r of snap?.reviews ?? []) {
    if (botKey(r?.author) !== bot) continue;
    if (r?.commitOid ? r.commitOid === head : after(r?.submittedAt)) return true;
  }
  for (const reaction of snap?.reactions ?? []) {
    if (botKey(reaction?.author) === bot && after(reaction?.at)) return true;
  }
  for (const comment of snap?.comments ?? []) {
    if (botKey(comment?.author) === bot && after(comment?.createdAt)) return true;
  }
  for (const thread of snap?.reviewThreads?.nodes ?? []) {
    for (const comment of thread?.comments ?? []) {
      if (botKey(comment?.author) === bot && after(comment?.createdAt)) return true;
    }
  }
  return false;
}

/**
 * Settle state for the current head:
 * - `open` stays true for up to `SETTLE_MAX_MS` while any expected bot has not answered (preserves
 *   general round-batching when waiting to wake the agent on CI/bot events). When `checkAppBots`
 *   names dedicated check-run-backed reviewer Apps (e.g. Greptile) and complete check data shows
 *   the App never registered a check run or any review/reaction/comment on `head` within
 *   CHECK_APP_NO_SHOW_MS, stop holding `open` for that non-running App.
 * - `autoMergeOpen` waits up to `SETTLE_MAX_MS` when any waiting bot shows active in-progress
 *   evidence on `head` (`activeWaiting`), but bounds quiet bots that never started reviewing
 *   (`quietWaiting`) to `AUTO_MERGE_QUIET_SETTLE_MS` so already-green auto-merge is not stalled
 *   for 20 minutes by bots that only review PR open or are inactive on this PR.
 */
export function settleState({ snap, headSeenAt, expected, now, checkAppBots = [] }) {
  const head = snap?.latestCommitOid ?? null;
  if (!head || expected.length === 0) {
    return {
      open: false,
      waiting: [],
      until: null,
      autoMergeOpen: false,
      autoMergeUntil: null,
      activeWaiting: [],
      quietWaiting: [],
    };
  }
  const hasWindow = Number.isFinite(headSeenAt);
  const since = (hasWindow ? headSeenAt : now) - SETTLE_SLACK_MS;
  const until = hasWindow ? headSeenAt + SETTLE_MAX_MS : null;
  const quietUntil = hasWindow ? headSeenAt + AUTO_MERGE_QUIET_SETTLE_MS : null;
  const directAnswered = botsAnsweredDirectly(snap, expected, head, since);
  const checkCompletedAt = checkRunCompletionTimes(snap, expected, head);
  const answered = new Set([...directAnswered, ...checkCompletedAt.keys()]);
  const checkApps = new Set([...(checkAppBots ?? [])].map(botKey).filter(Boolean));
  const checksComplete = !snap?.checksSummary?.unavailable && !snap?.checksSummary?.truncated;
  const noShowElapsed = hasWindow && checksComplete && now - headSeenAt >= CHECK_APP_NO_SHOW_MS;
  const waiting = hasWindow ? expected.filter((bot) => {
    if (answered.has(bot)) return false;
    if (noShowElapsed && checkApps.has(bot) && !botStartedOnHead(snap, bot, head, since)) return false;
    return true;
  }) : [];
  const started = waiting.length > 0 ? new Set(botsStarted(snap, waiting, head, since)) : new Set();
  const activeWaiting = waiting.filter((bot) => started.has(bot));
  const quietWaiting = waiting.filter((bot) => !started.has(bot));
  // Bots that answered solely via a just-completed check run (no submitted review or 👍 yet)
  // hold irreversible auto-merge briefly so inline review comments have time to land.
  let checkGraceUntil = null;
  for (const [bot, completedAt] of checkCompletedAt.entries()) {
    if (directAnswered.has(bot)) continue;
    const graceEnd = completedAt + CHECK_COMPLETION_GRACE_MS;
    if (now < graceEnd && (checkGraceUntil === null || graceEnd > checkGraceUntil)) {
      checkGraceUntil = graceEnd;
    }
  }
  const baseAutoMergeUntil = activeWaiting.length > 0 ? until : (quietWaiting.length > 0 ? quietUntil : null);
  const autoMergeUntil = checkGraceUntil !== null
    ? Math.max(baseAutoMergeUntil ?? 0, checkGraceUntil)
    : baseAutoMergeUntil;
  const autoMergeOpen = (activeWaiting.length > 0 && now < until)
    || (quietWaiting.length > 0 && now < quietUntil)
    || (checkGraceUntil !== null && now < checkGraceUntil);
  return {
    open: waiting.length > 0 && now < until,
    waiting,
    until,
    autoMergeOpen,
    autoMergeUntil,
    activeWaiting,
    quietWaiting,
  };
}

/**
 * A release too close to the previous one means the host deferred/dropped it (no real agent run),
 * ONLY when that prior release is still unacknowledged (`pendingWatch` is still set).
 * Once the agent completes a real round via `--ack` / `--wait` / `--resume` (clearing `pendingWatch`),
 * a subsequent genuine event arriving within `minPassSpacingMs` is NOT an empty pass.
 */
export function isEmptyPass(previous, now, minPassSpacingMs = TICK_MS) {
  if (!previous?.pendingWatch) return false;
  const lastPassAt = Number(previous?.lastPassAt) || 0;
  return minPassSpacingMs > 0 && lastPassAt > 0 && now - lastPassAt < minPassSpacingMs;
}

/**
 * An unacknowledged terminal-backoff reminder retried within the empty-pass spacing window
 * (e.g. host deferred due to user-active and retried ~90s later) must still pass pacing so
 * `decide()` can replay the unexecuted reminder instead of delaying it 2–12 hours.
 */
export function isPendingTerminalBackoffRetry(previous, now, minPassSpacingMs = TICK_MS) {
  return Boolean(previous?.pendingWatch)
    && previous?.lastDecisionReason === 'terminal-backoff-attempt'
    && isEmptyPass(previous, now, minPassSpacingMs);
}

/**
 * An unacknowledged final retry-backoff reminder retried within the empty-pass spacing window
 * (e.g. host deferred due to user-active and retried ~90s later) must still pass pacing so
 * `decide()` can replay the unexecuted final reminder before silencing.
 */
export function isPendingStuckBackoffRetry(previous, now, minPassSpacingMs = TICK_MS) {
  return Boolean(previous?.pendingWatch)
    && previous?.stuckSilenced === true
    && previous?.lastDecisionReason === 'retry-backoff-attempt'
    && isEmptyPass(previous, now, minPassSpacingMs);
}

function fixCheckAt(state) {
  if (!state?.wait?.fixPr) return null;
  return Math.max(state.wait.createdAt, state.lastProbeAt || 0, state.lastFullReadAt || 0) + PACE_MS.backoff;
}

/** Earliest bounded future local timer deadline (> now) that does not produce a GitHub webhook. */
export function earliestLocalDeadline(state, now, { settle = null, sharedRateLimitUntil = 0 } = {}) {
  const candidates = [];
  const add = (value) => {
    const n = Number(value);
    if (Number.isFinite(n) && n > now) candidates.push(n);
  };
  if (settle?.autoMergeOpen) add(settle.autoMergeUntil);
  if (settle?.open) add(settle.until);
  add(state?.settleUntil);
  add(state?.local?.due);
  add(state?.mergeRetry?.at);
  add(fixCheckAt(state));
  add(state?.watch?.failureBatchUntil);
  if (state?.wait) add(waitDueAt(state.wait));
  add(state?.nextAllowAt);
  add(state?.retryBackoffUntil);
  add(state?.terminalBackoffUntil);
  add(state?.resumedConflictBackoffUntil);
  add(state?.snapshotFailureBackoffUntil);
  add(sharedRateLimitUntil);
  const awaited = timeOf(state?.watch?.checksAwaitedSince);
  if (awaited !== null && !state?.watch?.passed) add(awaited + NO_CHECKS_DEADLINE_MS);
  return candidates.length > 0 ? Math.min(...candidates) : null;
}

/** Classify the steady-state pacing stage for `previous` at `now`. */
export function paceStageOf(previous, now) {
  const watch = previous?.watch;
  if (!watch) return 'active';
  const recent = (value) => Number.isFinite(Number(value)) && Number(value) > 0 && now - Number(value) < ACTIVE_WINDOW_MS;
  const humanWait = previous.wait?.kind === 'human';
  const settledBaseline = isSettledBaselineWait(previous);
  const passiveRetry = isPassiveRetryWait(previous);
  const parkedBackoffWait = settledBaseline || passiveRetry;
  const activeWait = Boolean(previous.wait) && !humanWait && !parkedBackoffWait;
  const unhandledFailedChecks = !humanWait && !parkedBackoffWait && (watch.failedChecks ?? []).length > 0;
  const activeConflict = !passiveRetry && watch.conflicting;
  if (activeWait || previous.inFlight || unhandledFailedChecks || activeConflict
    || (watch.queueProblems ?? []).length > 0
    || (!parkedBackoffWait && (recent(previous.headSeenAt) || recent(previous.lastPassAt)))) {
    return 'active';
  }
  if (parkedBackoffWait) return 'backoff';
  if (humanWait || previous.humanOnlyPending || WAITING_VERDICTS.has(previous.verdict)) return 'waiting';
  if (watch.isDraft || (Number(previous.lastChangeAt) > 0 && now - Number(previous.lastChangeAt) >= QUIET_AFTER_MS)) return 'quiet';
  return 'idle';
}

/**
 * Compute the next exact check timestamp (`CINDY_NEXT_CHECK_AT`) after a SKIP decision.
 * Returns null when no deterministic future wake should override the host schedule.
 */
export function computeNextCheckAt(state, now, {
  webhookHealthy = false,
  settle = null,
  sharedRateLimitUntil = 0,
  fallbackNextAt = null,
  reason = null,
} = {}) {
  const candidates = [];
  const add = (value) => {
    const n = Number(value);
    if (Number.isFinite(n) && n > now) candidates.push(n);
  };
  if (state?.merged && state?.terminalSilenced) {
    add(now + CLOSED_REOPEN_CHECK_MS);
    return Math.ceil(Math.min(...candidates));
  }
  if (state?.closed && !state?.merged && state?.terminalSilenced) {
    add((Number(state.lastFullReadAt) || now) + CLOSED_REOPEN_CHECK_MS);
    return candidates.length > 0 ? Math.ceil(Math.min(...candidates)) : null;
  }
  if (state?.stuckSilenced && state?.pendingWatch) {
    if (fallbackNextAt !== null) add(fallbackNextAt);
    else add(now + (webhookHealthy ? WEBHOOK_PACE_MS.quiet : PACE_MS.quiet));
    return candidates.length > 0 ? Math.ceil(Math.min(...candidates)) : null;
  }
  // A bound checkout can change without any webhook. This alarm alone never makes GitHub due.
  if (state?.local && !state.pendingWatch && !sharedRateLimitUntil && reason !== 'snapshot-failure-backoff') {
    add(now + PACE_MS.backoff);
  }
  const localDeadline = earliestLocalDeadline(state, now, { settle, sharedRateLimitUntil });
  if (localDeadline !== null) add(localDeadline);
  if (fallbackNextAt !== null) {
    add(fallbackNextAt);
  } else if (reason !== 'snapshot-failure-backoff' && reason !== 'retry-backoff' && reason !== 'terminal-backoff') {
    const paceTable = webhookHealthy ? WEBHOOK_PACE_MS : PACE_MS;
    const stage = paceStageOf(state, now);
    const interval = paceTable[stage];
    if (interval > 0) add(now + interval);
  }
  return candidates.length > 0 ? Math.ceil(Math.min(...candidates)) : null;
}

/**
 * Is a look due? Reads only the state written by the previous check, so a "not due" answer
 * costs no GitHub call.
 */
export function pacingDue(previous, now, { triggered = false, minPassSpacingMs = TICK_MS, webhookHealthy = false } = {}) {
  if (triggered) return { due: true, pace: 'fast', reason: 'host-trigger' };
  if (!previous?.watch) return { due: true, pace: 'fast', reason: 'first-check' };
  if (previous.closed && !previous.merged && previous.terminalSilenced
    && !isPendingTerminalBackoffRetry(previous, now, minPassSpacingMs)) {
    const nextAt = (Number(previous.lastFullReadAt) || 0) + CLOSED_REOPEN_CHECK_MS;
    return { due: now + PACE_SLACK_MS >= nextAt, pace: 'terminal-silent',
      reason: 'closed-reopen-check', nextAt };
  }
  if (previous.merged && previous.terminalSilenced
    && !isPendingTerminalBackoffRetry(previous, now, minPassSpacingMs)) {
    return { due: false, pace: 'terminal-silent', reason: 'terminal-silent', nextAt: null };
  }
  const terminalBackoffUntil = Number(previous.terminalBackoffUntil) || 0;
  if ((previous.merged || previous.closed) && terminalBackoffUntil > now
    && !isPendingTerminalBackoffRetry(previous, now, minPassSpacingMs)) {
    return { due: false, pace: 'terminal-backoff', reason: 'terminal-backoff', nextAt: terminalBackoffUntil };
  }
  const retryBackoffUntil = Number(previous.retryBackoffUntil) || 0;
  if (previous.pendingWatch && previous.stuckSilenced
    && !isPendingStuckBackoffRetry(previous, now, minPassSpacingMs)) {
    const lastLook = Math.max(
      Number(previous.lastFullReadAt) || 0,
      Number(previous.lastProbeAt) || 0,
      Number(previous.lastCheckedAt) || 0,
    );
    const interval = webhookHealthy ? WEBHOOK_PACE_MS.quiet : PACE_MS.quiet;
    const nextAt = lastLook + interval - PACE_SLACK_MS;
    return now >= nextAt
      ? { due: true, pace: 'stuck-silent', reason: 'stuck-silent-probe' }
      : { due: false, pace: 'stuck-silent', reason: 'stuck-silent', nextAt };
  }
  if (previous.pendingWatch && retryBackoffUntil > now) {
    return { due: false, pace: 'retry-backoff', reason: 'retry-backoff', nextAt: retryBackoffUntil };
  }
  const watch = previous.watch;
  const lastLook = Math.max(
    Number(previous.lastFullReadAt) || 0,
    Number(previous.lastProbeAt) || 0,
    Number(previous.lastCheckedAt) || 0,
  );
  const since = now - lastLook;
  const nextAllowAt = Number(previous.nextAllowAt) || 0;
  const awaited = timeOf(watch.checksAwaitedSince);
  const settleUntil = Number(previous.settleUntil) || 0;
  const fast = previous.pendingWatch
    || previous.mergeRetry?.at <= now
    || (previous.wait?.fixPr && fixCheckAt(previous) <= now)
    || (watch.failureBatchUntil > 0 && now >= watch.failureBatchUntil)
    || (previous.resumedConflictHead && (Number(previous.resumedConflictBackoffUntil) || 0) <= now)
    || (nextAllowAt > 0 && now >= nextAllowAt)
    || waitIsDue(previous.wait, now)
    || (awaited !== null && now - awaited >= NO_CHECKS_DEADLINE_MS)
    || (settleUntil > 0 && (!webhookHealthy || now >= settleUntil))
    || (retryBackoffUntil > 0 && now >= retryBackoffUntil)
    || (terminalBackoffUntil > 0 && now >= terminalBackoffUntil);
  if (fast) return { due: true, pace: 'fast', reason: 'fast' };
  const pace = paceStageOf(previous, now);
  const paceTable = webhookHealthy ? WEBHOOK_PACE_MS : PACE_MS;
  const interval = paceTable[pace];
  const intervalNextAt = lastLook + interval - PACE_SLACK_MS;
  const localDeadline = earliestLocalDeadline(previous, now);
  const nextAt = localDeadline !== null ? Math.min(intervalNextAt, localDeadline) : intervalNextAt;
  return since + PACE_SLACK_MS >= interval
    ? { due: true, pace, reason: pace }
    : { due: false, pace, reason: pace, nextAt };
}
