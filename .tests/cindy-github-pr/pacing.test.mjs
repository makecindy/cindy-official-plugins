import assert from 'node:assert/strict';
import test from 'node:test';

import { AUTO_MERGE_QUIET_SETTLE_MS, CHECK_APP_NO_SHOW_MS, CHECK_COMPLETION_GRACE_MS, REVIEWER_BOTS_VERSION, WEBHOOK_PACE_MS, botKey, botsAnswered, botsStarted, breaksSettle, codexHasUnresolvedFindings, computeNextCheckAt, expectedBots, isBareApprovalRemark, isEmptyPass, pacingDue, parseCodexReviewState, resolvePrCheckAppBots, resolvePrReviewerBots, reviewerBotsOf, settleState, updateRepoBots, updateRepoCheckAppBots } from '../../cindy-github/skills/pr/scripts/lib/follow-pacing.mjs';

const T0 = Date.parse('2026-11-06T00:00:00Z');
const MIN = 60_000;
const watch = (extra = {}) => ({ failedChecks: [], conflicting: false, isDraft: false, queueProblems: [], ...extra });
const looked = (extra = {}) => ({ watch: watch(extra.watch), lastFullReadAt: T0, ...extra, ...(extra.watch ? { watch: watch(extra.watch) } : {}) });

test('pacing: each stage looks at its own interval; fast reasons look every tick', () => {
  const at = (previous, minutes) => pacingDue(previous, T0 + minutes * MIN);
  assert.equal(at(null, 0).due, true, 'first check');
  assert.equal(pacingDue(looked(), T0 + MIN, { triggered: true }).reason, 'host-trigger');
  // idle: every 10 minutes
  // (a firing may come up to a minute early: the schedule never fires exactly on time)
  assert.equal(at(looked(), 8).due, false);
  assert.equal(at(looked(), 9).due, true);
  // active: checks running, failing, conflicting, a recent push or agent round
  for (const extra of [{ inFlight: true }, { watch: { failedChecks: ['build'] } }, { watch: { conflicting: true } }, { headSeenAt: T0 - 10 * MIN }, { lastPassAt: T0 - 10 * MIN }]) {
    assert.equal(at(looked(extra), 3).due, false, JSON.stringify(extra));
    assert.equal(at(looked(extra), 5).pace, 'active', JSON.stringify(extra));
    assert.equal(at(looked(extra), 5).due, true, JSON.stringify(extra));
  }
  // Review (Greptile P2 on #287): consecutive 5-minute firings, even a few seconds early, must each look
  // while a PR is active; an interval longer than the schedule would silently halve the frequency.
  for (const jitter of [0, 20_000, 55_000]) {
    for (let tick = 1; tick <= 4; tick += 1) {
      const previous = looked({ inFlight: true });
      assert.equal(pacingDue({ ...previous, lastFullReadAt: T0 + (tick - 1) * 5 * MIN }, T0 + tick * 5 * MIN - jitter).due, true, `tick ${tick} jitter ${jitter}`);
    }
  }
  // waiting for a human: every 30 minutes
  assert.equal(at(looked({ verdict: 'READY' }), 28).due, false);
  assert.equal(at(looked({ verdict: 'BLOCKED_HUMAN' }), 29).due, true);
  assert.equal(at(looked({ humanOnlyPending: true }), 28).pace, 'waiting');
  // Explicit human waits (plain merge/approval wait or set-aside failure) cool down to waiting (30m),
  // checks/retry waits stay active (5m), settled baseline waits slow to backoff (15m), and due waits wake immediately.
  const humanWait = { kind: 'human', headSha: 'aaa', reason: 'waiting for merge', createdAt: T0 - 2 * 60 * MIN, until: null, checks: [], threads: [] };
  assert.equal(at(looked({ verdict: 'READY', wait: humanWait }), 28).due, false);
  assert.equal(at(looked({ verdict: 'READY', wait: humanWait }), 28).pace, 'waiting');
  assert.equal(at(looked({ verdict: 'READY', wait: humanWait }), 29).due, true);
  const setAsideHumanWait = { ...humanWait, until: T0 + 20 * 60 * MIN, checks: [{ name: 'CodeQL', workflowName: '', outcome: 'failed' }] };
  assert.equal(at(looked({ verdict: 'NEEDS_WORK', watch: { failedChecks: ['CodeQL'] }, wait: setAsideHumanWait }), 28).pace, 'waiting');
  assert.equal(at(looked({ verdict: 'NEEDS_WORK', watch: { failedChecks: ['CodeQL'] }, wait: { ...setAsideHumanWait, until: T0 } }), 1).pace, 'fast');
  for (const kind of ['checks', 'retry']) {
    const techWait = { kind, headSha: 'aaa', reason: 'waiting', createdAt: T0 - 2 * 60 * MIN, until: T0 + 60 * MIN, checks: [], threads: [] };
    assert.equal(at(looked({ verdict: 'READY', wait: techWait }), 5).pace, 'active', kind);
  }
  const failedCheck = { name: 'build', workflowName: '', outcome: 'failed', attempt: '["u","t0","t1"]' };
  const baselineWatch = {
    headSha: 'aaa',
    failedChecks: ['build'],
    waitFacts: { headSha: 'aaa', complete: true, checks: [failedCheck], threads: [], reviewDecision: null, blockers: ['ci_failing'] },
  };
  const settledBaselineWait = {
    kind: 'baseline', headSha: 'aaa', reason: 'waiting on main fix',
    createdAt: T0, until: T0 + 60 * MIN, checks: [failedCheck], threads: [],
  };
  const settledBaselineState = looked({
    verdict: 'NEEDS_WORK', headSeenAt: T0 - 10 * MIN, lastPassAt: T0,
    watch: baselineWatch, wait: settledBaselineWait,
  });
  assert.equal(at(settledBaselineState, 5).due, false, 'settled baseline skips 5m tick even right after round');
  assert.equal(at(settledBaselineState, 5).pace, 'backoff');
  assert.equal(at(settledBaselineState, 10).due, false);
  assert.equal(at(settledBaselineState, 14).due, true, 'settled baseline due at 15m with 1m slack');
  assert.equal(at(settledBaselineState, 14).pace, 'backoff');
  assert.equal(at({ ...settledBaselineState, wait: { ...settledBaselineWait, until: T0 + 5 * MIN } }, 5).pace, 'fast', 'due baseline wait wakes immediately');
  assert.equal(pacingDue(settledBaselineState, T0 + 2 * MIN, { triggered: true }).reason, 'host-trigger');
  // Unsettled baseline waits stay active (5m): running checks, named threads, unlisted failures, conflicts, or incomplete facts.
  for (const [label, patch] of [
    ['inFlight', { inFlight: true }],
    ['pending check', { wait: { ...settledBaselineWait, checks: [{ ...failedCheck, outcome: 'pending' }] } }],
    ['named thread', { wait: { ...settledBaselineWait, threads: [{ id: 't1', resolved: false, outdated: false }] } }],
    ['unlisted failure', { watch: { ...baselineWatch, failedChecks: ['build', 'lint'], waitFacts: { ...baselineWatch.waitFacts, checks: [failedCheck, { name: 'lint', workflowName: '', outcome: 'failed', attempt: '["u2","",""]' }] } } }],
    ['conflicting', { watch: { ...baselineWatch, conflicting: true } }],
    ['queue problem', { watch: { ...baselineWatch, queueProblems: ['merge_queue_removed'] } }],
    ['incomplete facts', { watch: { ...baselineWatch, waitFacts: { ...baselineWatch.waitFacts, complete: false } } }],
  ]) {
    assert.equal(at(looked({ ...settledBaselineState, ...patch }), 5).pace, 'active', `unsettled baseline (${label})`);
  }
  // quiet: drafts, or nothing changed for six hours
  assert.equal(at(looked({ watch: { isDraft: true } }), 58).due, false);
  assert.equal(at(looked({ lastChangeAt: T0 - 7 * 60 * MIN }), 59).due, true);
  // fast: unacknowledged update, defer due, no-checks deadline due, settle window open
  for (const extra of [{ pendingWatch: {} }, { nextAllowAt: T0 }, { watch: { checksAwaitedSince: new Date(T0 - 20 * MIN).toISOString() } }, { settleUntil: T0 + 10 * MIN }, { settleUntil: T0 - MIN }]) {
    assert.equal(at(looked({ verdict: 'READY', ...extra }), 1).due, true, JSON.stringify(extra));
  }
  // terminal-backoff: skip API calls until terminalBackoffUntil, EXCEPT an unacknowledged
  // host-deferred retry of terminal-backoff-attempt within minPassSpacingMs.
  const terminalAttempt = looked({
    merged: true,
    pendingWatch: watch(),
    lastDecisionReason: 'terminal-backoff-attempt',
    lastPassAt: T0,
    terminalPassCount: 4,
    terminalBackoffUntil: T0 + 120 * MIN,
  });
  assert.equal(pacingDue(terminalAttempt, T0 + 1.5 * MIN).due, true, '宿主 90s 顺延重试必须放行进入 decide()');
  assert.equal(pacingDue(terminalAttempt, T0 + 1.5 * MIN, { minPassSpacingMs: 0 }).due, false, '关闭空放行间隔时保持退避');
  assert.equal(pacingDue(terminalAttempt, T0 + 5 * MIN).due, false, '超过空放行窗口后恢复退避');
  assert.equal(pacingDue({ ...terminalAttempt, pendingWatch: undefined }, T0 + 1.5 * MIN).due, false, '已 --ack 确认后即使在 5 分钟内也不再重复放行');
  assert.equal(pacingDue({ ...terminalAttempt, lastDecisionReason: 'terminal-backoff' }, T0 + 1.5 * MIN).due, false, '普通退避跳过态保持零调用');

  // terminal-silent: stays silent forever on scheduled ticks, while host triggers still break in to detect reopen,
  // and an unacknowledged host-deferred retry within minPassSpacingMs still passes.
  const terminalSilent = looked({
    merged: true,
    pendingWatch: watch(),
    lastDecisionReason: 'terminal-backoff-attempt',
    lastPassAt: T0,
    terminalPassCount: 4,
    terminalSilenced: true,
  });
  assert.equal(pacingDue(terminalSilent, T0 + 1.5 * MIN).due, true, '最终提醒被宿主顺延后 90s 内仍放行');
  assert.deepEqual(pacingDue({ ...terminalSilent, pendingWatch: undefined }, T0 + 1.5 * MIN), {
    due: false,
    pace: 'terminal-silent',
    reason: 'terminal-silent',
    nextAt: null,
  });
  assert.deepEqual(pacingDue(terminalSilent, T0 + 24 * 60 * MIN), {
    due: false,
    pace: 'terminal-silent',
    reason: 'terminal-silent',
    nextAt: null,
  });
  assert.equal(pacingDue({ ...terminalSilent, pendingWatch: undefined }, T0 + 24 * 60 * MIN, { triggered: true }).due, true, '宿主事件触发仍可穿透以检测重开');
  const closedSilent = { ...terminalSilent, merged: false, closed: true, pendingWatch: undefined };
  assert.equal(pacingDue(closedSilent, T0 + 24 * 60 * MIN - 2 * MIN).due, false);
  assert.equal(pacingDue(closedSilent, T0 + 24 * 60 * MIN).due, true, '关闭后每日检查重开，不依赖宿主事件');
  assert.equal(pacingDue({ ...closedSilent, lastFullReadAt: T0 + 24 * 60 * MIN }, T0 + 24 * 60 * MIN).due, false, '已检查仍关闭时重新计时');

  // retry-backoff: unacknowledged updates waiting for their next retry window skip with zero API calls,
  // while host triggers still break in immediately and expiry resumes at fast pace.
  const retryBackedOff = looked({
    pendingWatch: watch(),
    retryBackoffUntil: T0 + 30 * MIN,
  });
  assert.deepEqual(pacingDue(retryBackedOff, T0 + 5 * MIN), {
    due: false,
    pace: 'retry-backoff',
    reason: 'retry-backoff',
    nextAt: T0 + 30 * MIN,
  });
  assert.equal(pacingDue(retryBackedOff, T0 + 5 * MIN, { triggered: true }).due, true, '宿主事件触发仍可穿透 retry-backoff');
  assert.equal(pacingDue(retryBackedOff, T0 + 30 * MIN).due, true, '到达 retryBackoffUntil 后恢复 fast 立即重试');
  assert.equal(pacingDue(retryBackedOff, T0 + 30 * MIN).pace, 'fast');
});

test('settle: expected bots answer by a submitted review on the head or a thumbs-up reaction', () => {
  assert.equal(botKey('chatgpt-codex-connector[bot]'), 'chatgpt-codex-connector');
  const repoBots = updateRepoBots({ stale: T0 - 30 * 24 * 60 * MIN }, { reviews: [{ author: 'greptile-apps', authorIsBot: true, submittedAt: new Date(T0 - 60 * MIN).toISOString() }] }, T0);
  assert.deepEqual(Object.keys(repoBots), ['greptile-apps'], 'bots unseen for 14 days drop out');
  assert.equal(repoBots['greptile-apps'], T0 - 60 * MIN, 'recorded at the review time, not at the read time');
  // Review (Greptile P2 on #287): an old PR that still shows a retired bot's review must not renew it.
  const retired = { reviews: [{ author: 'old-bot', authorIsBot: true, submittedAt: new Date(T0 - 20 * 24 * 60 * MIN).toISOString() }] };
  assert.deepEqual(updateRepoBots({}, retired, T0), {});
  assert.deepEqual(updateRepoBots({ 'old-bot': T0 - 13 * 24 * 60 * MIN }, retired, T0), { 'old-bot': T0 - 13 * 24 * 60 * MIN }, 'the record keeps its own newer time');
  const expected = expectedBots({ snap: { reactions: [{ author: 'chatgpt-codex-connector[bot]' }] }, previous: { reviewerBots: ['coderabbitai'] }, repoBots, viewer: 'coderabbitai' });
  assert.deepEqual(expected, ['chatgpt-codex-connector', 'greptile-apps'], 'the viewer is never waited for');

  const head = 'bbb';
  const seen = T0;
  const base = { latestCommitOid: head };
  assert.deepEqual(settleState({ snap: base, headSeenAt: seen, expected, now: T0 + MIN }).waiting, expected);
  const answered = {
    ...base,
    reviews: [{ author: 'greptile-apps', state: 'COMMENTED', commitOid: head, submittedAt: new Date(T0 - 60 * MIN).toISOString() }],
    reactions: [{ author: 'chatgpt-codex-connector[bot]', content: 'THUMBS_UP', at: new Date(T0 + 2 * MIN).toISOString() }],
  };
  assert.deepEqual(botsAnswered(answered, expected, head, seen), expected);
  assert.equal(settleState({ snap: answered, headSeenAt: seen, expected, now: T0 + 3 * MIN }).open, false);
  // Review (Codex P2, Greptile P1 on #287): a review that names an older commit answers for that commit
  // only, however recently it was submitted.
  const stale = { ...base, reviews: [{ author: 'greptile-apps', state: 'COMMENTED', commitOid: 'aaa', submittedAt: new Date(T0 + MIN).toISOString() }] };
  assert.deepEqual(botsAnswered(stale, expected, head, seen - 5 * MIN), []);
  assert.deepEqual(botsAnswered({ ...base, reviews: [{ author: 'greptile-apps', state: 'COMMENTED', submittedAt: new Date(T0 + MIN).toISOString() }] }, expected, head, seen), ['greptile-apps'], 'no commit named: the time decides');
  // An old reaction from the previous round does not count.
  const old = { ...base, reactions: [{ author: 'chatgpt-codex-connector[bot]', content: 'THUMBS_UP', at: new Date(T0 - 30 * MIN).toISOString() }] };
  assert.deepEqual(botsAnswered(old, expected, head, seen - 5 * MIN), []);
  // The window closes after 20 minutes even if bots never answer.
  assert.equal(settleState({ snap: base, headSeenAt: seen, expected, now: T0 + 20 * MIN }).open, false);
  assert.equal(settleState({ snap: base, headSeenAt: seen, expected: [], now: T0 + MIN }).open, false, 'nothing to wait for');
});

test('settle: only people, the merge queue and draft changes break the wait', () => {
  assert.equal(breaksSettle([{ kind: 'checks-failed' }, { kind: 'remarks', remarks: [{ authorIsBot: true }] }]), false);
  assert.equal(breaksSettle([{ kind: 'remarks', remarks: [{ authorIsBot: false }] }]), true);
  assert.equal(breaksSettle([{ kind: 'remarks', remarks: [{ authorIsBot: false, state: 'APPROVED', body: '' }] }]), false);
  assert.equal(breaksSettle([{ kind: 'remarks', remarks: [{ authorIsBot: false, state: 'APPROVED', body: 'rename this' }] }]), true);
  for (const kind of ['merge-queue', 'draft-entered', 'draft-exited']) assert.equal(breaksSettle([{ kind }]), true, kind);
});

test('settle: pending reviews, status comments, inline findings and EYES are not completion evidence', () => {
  const head = 'new-head';
  const at = new Date(T0 + MIN).toISOString();
  const bot = 'review-bot';
  const snap = {
    latestCommitOid: head,
    reviews: [{ author: bot, state: 'PENDING', commitOid: head, submittedAt: at }],
    comments: [{ author: bot, createdAt: at, body: 'Running' }],
    reviewThreads: { nodes: [{ comments: [{ author: bot, createdAt: at, body: 'Partial finding' }] }] },
    reactions: [{ author: bot, at, content: 'EYES' }],
  };
  assert.deepEqual(botsAnswered(snap, [bot], head, T0), []);
  assert.equal(settleState({ snap, headSeenAt: T0, expected: [bot], now: T0 + 19 * MIN }).open, true);
  assert.equal(settleState({ snap, headSeenAt: T0, expected: [bot], now: T0 + 20 * MIN }).open, false);
  snap.comments[0].body = 'Unknown bot final summary';
  assert.deepEqual(botsAnswered(snap, [bot], head, T0), [], 'unstructured content cannot prove completion');
  for (const state of ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED']) {
    snap.reviews[0].state = state;
    assert.deepEqual(botsAnswered(snap, [bot], head, T0), [bot]);
  }
});

test('bot check completion uses app identity, current head and latest successful attempt', () => {
  const c = { name: 'Review', appSlug: 'review-bot', appId: 42, headSha: 'head', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: new Date(T0).toISOString(), completedAt: new Date(T0 + MIN).toISOString() };
  const answered = checks => botsAnswered({ reviewerChecks: checks }, ['review-bot'], 'head', T0);
  assert.deepEqual(answered([c]), ['review-bot']);
  for (const patch of [{headSha:'old'}, {appSlug:'other'}, {appId:null}, {status:'IN_PROGRESS'}, {conclusion:'FAILURE'}, {conclusion:'CANCELLED'}, {conclusion:'SKIPPED'}, {completedAt:null}]) {
    assert.deepEqual(answered([{...c,...patch}]), [], JSON.stringify(patch));
  }
  const newer = {...c, startedAt:new Date(T0+2*MIN).toISOString(), status:'IN_PROGRESS', conclusion:null};
  assert.deepEqual(answered([c,newer]), []);
  assert.deepEqual(answered([{...c,conclusion:'FAILURE'}, {...newer,status:'COMPLETED',conclusion:'SUCCESS',completedAt:new Date(T0+3*MIN).toISOString()}]), ['review-bot']);
  assert.deepEqual(botsAnswered({reviewerChecks:[c],checksSummary:{unavailable:true}}, ['review-bot'], 'head', T0), []);
});

test('a queued bot rerun without a start time keeps the earlier success from counting', () => {
  const c = { name: 'Review', appSlug: 'review-bot', appId: 42, headSha: 'head', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: new Date(T0).toISOString(), completedAt: new Date(T0 + MIN).toISOString() };
  const answered = checks => botsAnswered({ reviewerChecks: checks }, ['review-bot'], 'head', T0);
  for (const status of ['QUEUED', 'PENDING', 'WAITING']) {
    assert.deepEqual(answered([c, { ...c, status, conclusion: null, startedAt: null, completedAt: null }]), [], status);
  }
  assert.deepEqual(answered([c, { ...c, name: 'Other', status: 'QUEUED', conclusion: null, startedAt: null, completedAt: null }]), [], 'another queued check of the same app also blocks');
  assert.deepEqual(answered([c, { ...c, status: 'COMPLETED', conclusion: 'CANCELLED', startedAt: null, completedAt: null }]), ['review-bot'], 'a finished run that never started is not pending');
});

test('approval-only and auto-merge bots are not recorded as expected reviewer bots', () => {
  const at = new Date(T0 - 10 * MIN).toISOString();
  const autoMergeSnap = {
    reviews: [
      { author: 'cindy-auto-merge-bot', authorIsBot: true, state: 'APPROVED', body: 'Catalog checks verified.', submittedAt: at },
      { author: 'stale-approver', authorIsBot: true, state: 'DISMISSED', body: '', submittedAt: at },
      { author: 'draft-bot', authorIsBot: true, state: 'PENDING', body: '', submittedAt: at },
      { author: 'github-actions', authorIsBot: true, state: 'APPROVED', body: 'Auto-approved', submittedAt: at },
    ],
    reviewerChecks: [
      { name: 'CI', appSlug: 'github-actions', appId: 15368, headSha: 'h1', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: at, completedAt: at },
    ],
  };
  assert.deepEqual([...reviewerBotsOf(autoMergeSnap)], []);
  assert.deepEqual(updateRepoBots({}, autoMergeSnap, T0), {});
  // Legacy repo cache entry is not renewed by uncorroborated APPROVED reviews.
  const oldAt = T0 - 13 * 24 * 60 * MIN;
  assert.deepEqual(updateRepoBots({ 'cindy-auto-merge-bot': oldAt }, autoMergeSnap, T0), { 'cindy-auto-merge-bot': oldAt });

  // Corroborated reviewer bots submitting APPROVED still count:
  // 1) dedicated reviewer GitHub App check run (e.g. Greptile approving a clean PR)
  const cleanGreptile = {
    reviews: [{ author: 'greptile-apps', authorIsBot: true, state: 'APPROVED', body: 'LGTM', submittedAt: at }],
    reviewerChecks: [{ name: 'Greptile Review', appSlug: 'greptile-apps', appId: 99, headSha: 'h1', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: at, completedAt: at }],
  };
  assert.deepEqual([...reviewerBotsOf(cleanGreptile)], ['greptile-apps']);
  assert.deepEqual(updateRepoBots({}, cleanGreptile, T0), { 'greptile-apps': T0 - 10 * MIN });

  // 2) inline review thread comment alongside APPROVED
  const inlineApprover = {
    reviews: [{ author: 'code-bot', authorIsBot: true, state: 'APPROVED', body: 'Minor nit', submittedAt: at }],
    reviewThreads: { nodes: [{ comments: [{ author: 'code-bot', authorIsBot: true, body: 'nit' }] }] },
  };
  assert.deepEqual([...reviewerBotsOf(inlineApprover)], ['code-bot']);
  assert.deepEqual(updateRepoBots({}, inlineApprover, T0), { 'code-bot': T0 - 10 * MIN });

  // 3) COMMENTED / CHANGES_REQUESTED reviews count directly; botsAnswered still accepts APPROVED for expected bots.
  const activeReviewers = {
    latestCommitOid: 'h2',
    reviews: [
      { author: 'reviewer-a', authorIsBot: true, state: 'COMMENTED', submittedAt: at },
      { author: 'reviewer-b', authorIsBot: true, state: 'CHANGES_REQUESTED', submittedAt: at },
      { author: 'greptile-apps', authorIsBot: true, state: 'APPROVED', commitOid: 'h2', submittedAt: new Date(T0 + MIN).toISOString() },
    ],
  };
  assert.deepEqual([...reviewerBotsOf(activeReviewers)].sort(), ['reviewer-a', 'reviewer-b']);
  assert.deepEqual(botsAnswered(activeReviewers, ['greptile-apps'], 'h2', T0), ['greptile-apps']);
});

test('legacy per-PR reviewerBots decouples settle expiry from migration and waits for distinguishable current-head evidence', () => {
  const oldAt = new Date(T0 - 20 * 24 * 60 * MIN).toISOString();
  const autoCurrentHeadSnap = {
    latestCommitOid: 'bbb2222',
    reviews: [{ author: 'cindy-auto-merge-bot', authorIsBot: true, state: 'APPROVED', body: 'ok', commitOid: 'bbb2222', submittedAt: oldAt }],
    reviewerChecks: [],
  };
  const repoBots = updateRepoBots({}, autoCurrentHeadSnap, T0);
  assert.deepEqual(repoBots, {});

  // 1) Distinguishable current-head evidence: APPROVED on latestCommitOid without own App check drops immediately to v2.
  const legacyOnly = { reviewerBots: ['cindy-auto-merge-bot'] };
  const expectedCurrent = expectedBots({ snap: autoCurrentHeadSnap, previous: legacyOnly, repoBots });
  assert.deepEqual(expectedCurrent, []);
  assert.equal(settleState({ snap: autoCurrentHeadSnap, headSeenAt: T0, expected: expectedCurrent, now: T0 + MIN }).open, false);
  assert.deepEqual(resolvePrReviewerBots(legacyOnly, autoCurrentHeadSnap), { bots: [], version: REVIEWER_BOTS_VERSION });

  // 2) Older-head clean approval with no current-head evidence: settle window expires normally at T0 + 20m,
  //    but legacy identity stays unconfirmed at v1 across pushes until distinguishable current-head evidence arrives.
  const push1NoChecks = {
    latestCommitOid: 'bbb2222',
    reviews: [{ author: 'greptile-apps', authorIsBot: true, state: 'APPROVED', body: 'LGTM', commitOid: 'aaa1111', submittedAt: oldAt }],
    reviewerChecks: [],
  };
  const legacyGreptile = { reviewerBots: ['greptile-apps'] };
  const push1Expected = expectedBots({ snap: push1NoChecks, previous: legacyGreptile, repoBots: {} });
  assert.deepEqual(push1Expected, ['greptile-apps']);
  assert.equal(settleState({ snap: push1NoChecks, headSeenAt: T0, expected: push1Expected, now: T0 + MIN }).open, true);
  assert.equal(settleState({ snap: push1NoChecks, headSeenAt: T0, expected: push1Expected, now: T0 + 20 * MIN }).open, false);
  const afterPush1Expiry = resolvePrReviewerBots(legacyGreptile, push1NoChecks);
  assert.deepEqual(afterPush1Expiry, { bots: ['greptile-apps'], version: 1 });

  // Second push (ccc3333) still has no App check yet: because push 1 did not evict it, push 2 still holds settling.
  const push2NoChecks = { ...push1NoChecks, latestCommitOid: 'ccc3333' };
  const push2Prev = { reviewerBots: afterPush1Expiry.bots, reviewerBotsVersion: afterPush1Expiry.version };
  const push2Expected = expectedBots({ snap: push2NoChecks, previous: push2Prev, repoBots: {} });
  assert.deepEqual(push2Expected, ['greptile-apps']);
  assert.equal(settleState({ snap: push2NoChecks, headSeenAt: T0 + 30 * MIN, expected: push2Expected, now: T0 + 31 * MIN }).open, true);

  // 3) Once distinguishable current-head evidence arrives (Greptile App check + auto-merge uncorroborated APPROVED on ccc3333),
  //    Greptile is kept, auto-merge is dropped, and state migrates to v2.
  const push2Evidence = {
    latestCommitOid: 'ccc3333',
    reviews: [
      { author: 'greptile-apps', authorIsBot: true, state: 'APPROVED', body: 'LGTM', commitOid: 'aaa1111', submittedAt: oldAt },
      { author: 'cindy-auto-merge-bot', authorIsBot: true, state: 'APPROVED', body: 'ok', commitOid: 'ccc3333', submittedAt: new Date(T0 + 32 * MIN).toISOString() },
    ],
    reviewerChecks: [
      { name: 'Greptile Review', appSlug: 'greptile-apps', appId: 99, headSha: 'ccc3333', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: new Date(T0 + 31 * MIN).toISOString(), completedAt: new Date(T0 + 32 * MIN).toISOString() },
      { name: 'CI', appSlug: 'github-actions', appId: 15368, headSha: 'ccc3333', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: new Date(T0 + 31 * MIN).toISOString(), completedAt: new Date(T0 + 32 * MIN).toISOString() },
    ],
  };
  assert.deepEqual(
    resolvePrReviewerBots({ reviewerBots: ['cindy-auto-merge-bot', 'greptile-apps'] }, push2Evidence),
    { bots: ['greptile-apps'], version: REVIEWER_BOTS_VERSION },
  );

  // 4) Incomplete/truncated snapshot: preserves legacy list and leaves migration pending at v1.
  for (const incomplete of [
    { ...autoCurrentHeadSnap, checksSummary: { unavailable: true } },
    { ...autoCurrentHeadSnap, checksSummary: { truncated: true } },
    { ...autoCurrentHeadSnap, reviewThreads: { truncated: true, nodes: [] } },
    { ...autoCurrentHeadSnap, gate: { truncated: true } },
    { ...autoCurrentHeadSnap, reviews: Array.from({ length: 50 }, (_, i) => ({ author: 'cindy-auto-merge-bot', authorIsBot: true, state: 'APPROVED', commitOid: `sha${i}`, submittedAt: oldAt })) },
  ]) {
    assert.deepEqual(resolvePrReviewerBots(legacyOnly, incomplete), { bots: ['cindy-auto-merge-bot'], version: 1 });
  }

  // 5) Vetted v2 state: keeps previously verified reviewer bot even before checks register on a new head.
  const v2Prev = { reviewerBots: ['greptile-apps'], reviewerBotsVersion: REVIEWER_BOTS_VERSION };
  const newHeadNoChecks = { latestCommitOid: 'ddd4444', reviews: [], reviewerChecks: [] };
  assert.deepEqual(expectedBots({ snap: newHeadNoChecks, previous: v2Prev, repoBots: {} }), ['greptile-apps']);
  assert.deepEqual(resolvePrReviewerBots(v2Prev, newHeadNoChecks), { bots: ['greptile-apps'], version: REVIEWER_BOTS_VERSION });
});

test('settle: NEUTRAL reviewer check completes settling, auto-approval boilerplate joins batch, and non-running check Apps expire after CHECK_APP_NO_SHOW_MS', () => {
  // 1) CodeQL / github-advanced-security finishing with COMPLETED / NEUTRAL counts as answered, while SKIPPED/FAILURE remain unanswered.
  const neutralCheck = {
    name: 'CodeQL',
    appSlug: 'github-advanced-security',
    appId: 57789,
    headSha: 'h1',
    status: 'COMPLETED',
    conclusion: 'NEUTRAL',
    startedAt: new Date(T0).toISOString(),
    completedAt: new Date(T0 + 2 * MIN).toISOString(),
  };
  assert.deepEqual(botsAnswered({ reviewerChecks: [neutralCheck] }, ['github-advanced-security'], 'h1', T0), ['github-advanced-security']);
  assert.equal(settleState({ snap: { latestCommitOid: 'h1', reviewerChecks: [neutralCheck] }, headSeenAt: T0, expected: ['github-advanced-security'], now: T0 + 2 * MIN }).open, false);

  // 2) Single-line automated approval boilerplate joins the bot batch; actionable approvals still break settle immediately.
  assert.equal(breaksSettle([{ kind: 'remarks', remarks: [{ authorIsBot: false, state: 'APPROVED', body: "Auto-approved by Chris's trusted-author rule (author: alice)." }] }]), false);
  assert.equal(breaksSettle([{ kind: 'remarks', remarks: [{ authorIsBot: false, state: 'APPROVED', body: 'Auto-approved, please rename the flag.' }] }]), true);
  assert.equal(breaksSettle([{ kind: 'remarks', remarks: [{ authorIsBot: false, state: 'APPROVED', body: 'Auto-approved — did you check edge cases?' }] }]), true);
  assert.equal(breaksSettle([{ kind: 'remarks', remarks: [{ authorIsBot: false, state: 'APPROVED', body: 'Auto-approved by rule.\nPlease fix line 42.' }] }]), true);

  // 3) Check-run-backed reviewer App (e.g. Greptile) drops out after CHECK_APP_NO_SHOW_MS when absent on the new head,
  //    but keeps waiting up to 20m if it started (queued/in_progress check or EYES/review) or if checks are unavailable/truncated.
  const repoApps = updateRepoCheckAppBots({}, {
    reviewerChecks: [{ name: 'Greptile Review', appSlug: 'greptile-apps', appId: 99, headSha: 'h0', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: new Date(T0 - 10 * MIN).toISOString(), completedAt: new Date(T0 - 9 * MIN).toISOString() }],
  }, T0);
  assert.deepEqual(Object.keys(repoApps), ['greptile-apps']);
  assert.deepEqual(resolvePrCheckAppBots({ reviewerCheckAppBots: ['greptile-apps'] }, { reviewerChecks: [] }), ['greptile-apps']);

  const quietHead = { latestCommitOid: 'h2', reviewerChecks: [], reviews: [], reactions: [], comments: [], reviewThreads: { nodes: [] } };
  assert.equal(settleState({ snap: quietHead, headSeenAt: T0, expected: ['greptile-apps'], now: T0 + CHECK_APP_NO_SHOW_MS - 1000, checkAppBots: ['greptile-apps'] }).open, true);
  assert.equal(settleState({ snap: quietHead, headSeenAt: T0, expected: ['greptile-apps'], now: T0 + CHECK_APP_NO_SHOW_MS, checkAppBots: ['greptile-apps'] }).open, false);

  // Non-check-app bot (Codex) still keeps full 20m window even after CHECK_APP_NO_SHOW_MS.
  const mixed = settleState({ snap: quietHead, headSeenAt: T0, expected: ['chatgpt-codex-connector', 'greptile-apps'], now: T0 + CHECK_APP_NO_SHOW_MS, checkAppBots: ['greptile-apps'] });
  assert.equal(mixed.open, true);
  assert.deepEqual(mixed.waiting, ['chatgpt-codex-connector']);

  // If Greptile DID start a check run on h2, keep waiting past CHECK_APP_NO_SHOW_MS.
  const startedHead = { ...quietHead, reviewerChecks: [{ name: 'Greptile Review', appSlug: 'greptile-apps', appId: 99, headSha: 'h2', status: 'IN_PROGRESS', conclusion: null, startedAt: new Date(T0 + MIN).toISOString(), completedAt: null }] };
  assert.equal(settleState({ snap: startedHead, headSeenAt: T0, expected: ['greptile-apps'], now: T0 + 10 * MIN, checkAppBots: ['greptile-apps'] }).open, true);

  // If checks are unavailable/truncated, fail safe and keep holding.
  assert.equal(settleState({ snap: { ...quietHead, checksSummary: { truncated: true } }, headSeenAt: T0, expected: ['greptile-apps'], now: T0 + 10 * MIN, checkAppBots: ['greptile-apps'] }).open, true);
});

test('botsAnswered recognizes Codex structured codex-review-state:v1 completion bound to exact head SHA', () => {
  const head = '53a544a42882c8b023482491aa9a07b29ef24f27';
  const oldHead = '1111111111111111111111111111111111111111';
  const codex = 'chatgpt-codex-connector';
  const stateBody = (payload) => `### Codex Review\n<!-- codex-review-state:v1 ${JSON.stringify(payload)} -->`;
  const completedPayload = {
    code_review: { commit_sha: head, has_any_findings: false, has_unresolved_findings: false, status: 'completed' },
    security_review: { commit_sha: null, has_any_findings: null, has_unresolved_findings: null, status: null },
  };

  assert.deepEqual(parseCodexReviewState(stateBody(completedPayload)), completedPayload);
  assert.equal(parseCodexReviewState('<!-- codex-review-state:v1 {broken -->'), null);
  assert.equal(parseCodexReviewState('plain comment'), null);

  // Completed for exact head (even if THUMBS_UP reaction timestamp is from an older commit).
  const completedSnap = {
    latestCommitOid: head,
    reactions: [{ author: `${codex}[bot]`, content: 'THUMBS_UP', at: new Date(T0 - 60 * MIN).toISOString() }],
    comments: [{ author: codex, authorIsBot: true, body: stateBody(completedPayload), updatedAt: new Date(T0 + 2 * MIN).toISOString() }],
  };
  assert.deepEqual(botsAnswered(completedSnap, [codex], head, T0), [codex]);

  // Stale commit_sha does not count as answered for the new head.
  const staleSnap = {
    latestCommitOid: head,
    comments: [{
      author: codex,
      authorIsBot: true,
      body: stateBody({ ...completedPayload, code_review: { ...completedPayload.code_review, commit_sha: oldHead } }),
      updatedAt: new Date(T0 + MIN).toISOString(),
    }],
  };
  assert.deepEqual(botsAnswered(staleSnap, [codex], head, T0), []);

  // Partial completion (code_review completed, security_review still in_progress on head) does not count.
  const partialSnap = {
    latestCommitOid: head,
    comments: [{
      author: codex,
      authorIsBot: true,
      body: stateBody({
        code_review: { commit_sha: head, status: 'completed' },
        security_review: { commit_sha: head, status: 'in_progress' },
      }),
      updatedAt: new Date(T0 + MIN).toISOString(),
    }],
  };
  assert.deepEqual(botsAnswered(partialSnap, [codex], head, T0), []);
  assert.deepEqual(botsStarted(partialSnap, [codex], head, T0), [codex]);

  // Spoofed comment from a human or another bot is ignored.
  const spoofHuman = {
    latestCommitOid: head,
    comments: [{ author: codex, authorIsBot: false, body: stateBody(completedPayload), updatedAt: new Date(T0 + MIN).toISOString() }],
  };
  const spoofOtherBot = {
    latestCommitOid: head,
    comments: [{ author: 'greptile-apps', authorIsBot: true, body: stateBody(completedPayload), updatedAt: new Date(T0 + MIN).toISOString() }],
  };
  assert.deepEqual(botsAnswered(spoofHuman, [codex], head, T0), []);
  assert.deepEqual(botsAnswered(spoofOtherBot, [codex, 'greptile-apps'], head, T0), []);
});

test('settleState bounds quiet bots to AUTO_MERGE_QUIET_SETTLE_MS while active bots hold autoMergeOpen up to 20m', () => {
  const head = 'b'.repeat(40);
  const oldHead = 'a'.repeat(40);
  const quietSnap = {
    latestCommitOid: head,
    reviews: [{ author: 'greptile-apps', authorIsBot: true, state: 'COMMENTED', commitOid: oldHead, submittedAt: new Date(T0 - 2 * MIN).toISOString() }],
    // Summary comment posted alongside the previous commit's review does not count as starting on `head`.
    comments: [
      { author: 'greptile-apps', authorIsBot: true, body: 'Greptile summary for commit a', updatedAt: new Date(T0 - 2 * MIN).toISOString() },
      {
        author: 'chatgpt-codex-connector',
        authorIsBot: true,
        body: `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${oldHead}","status":"completed"}} -->`,
        updatedAt: new Date(T0 - MIN).toISOString(),
      },
    ],
    reactions: [],
    reviewerChecks: [],
  };
  const expected = ['chatgpt-codex-connector', 'greptile-apps'];
  const beforeQuiet = settleState({ snap: quietSnap, headSeenAt: T0, expected, now: T0 + AUTO_MERGE_QUIET_SETTLE_MS - 1000 });
  assert.equal(beforeQuiet.open, true);
  assert.equal(beforeQuiet.autoMergeOpen, true);
  assert.deepEqual(beforeQuiet.activeWaiting, []);
  assert.deepEqual(beforeQuiet.quietWaiting, expected);

  const atQuiet = settleState({ snap: quietSnap, headSeenAt: T0, expected, now: T0 + AUTO_MERGE_QUIET_SETTLE_MS });
  assert.equal(atQuiet.open, true, 'general agent-wake settle window stays 20m');
  assert.equal(atQuiet.autoMergeOpen, false, 'auto-merge settle unblocks quiet bots after AUTO_MERGE_QUIET_SETTLE_MS');

  // Active signals keep autoMergeOpen true up to 20m: EYES, unfinished reviewer check, PENDING review, or fresh status comment.
  const activeCases = [
    ['EYES reaction', { ...quietSnap, reactions: [{ author: 'chatgpt-codex-connector[bot]', content: 'EYES', at: new Date(T0 + 20_000).toISOString() }] }, ['chatgpt-codex-connector']],
    ['in-progress reviewer check', { ...quietSnap, reviewerChecks: [{ name: 'Greptile Review', appSlug: 'greptile-apps', appId: 99, headSha: head, status: 'IN_PROGRESS', conclusion: null }] }, ['greptile-apps']],
    ['PENDING review on head', { ...quietSnap, reviews: [...quietSnap.reviews, { author: 'greptile-apps', authorIsBot: true, state: 'PENDING', commitOid: head, updatedAt: new Date(T0 + 30_000).toISOString() }] }, ['greptile-apps']],
    ['fresh bot status comment', { ...quietSnap, comments: [...quietSnap.comments, { author: 'greptile-apps', authorIsBot: true, body: 'Reviewing new commit...', updatedAt: new Date(T0 + 30_000).toISOString() }] }, ['greptile-apps']],
  ];
  for (const [label, snapCase, expectedActive] of activeCases) {
    const mid = settleState({ snap: snapCase, headSeenAt: T0, expected, now: T0 + 10 * MIN });
    assert.deepEqual(mid.activeWaiting, expectedActive, label);
    assert.equal(mid.autoMergeOpen, true, `${label} holds auto-merge past quiet window`);
    const expired = settleState({ snap: snapCase, headSeenAt: T0, expected, now: T0 + 20 * MIN });
    assert.equal(expired.autoMergeOpen, false, `${label} expires at 20m`);
  }
});

test('generalized bot settle covers requested bots (Copilot), pending bot reviews, in-progress review checks (Bugbot), and check-to-review grace', () => {
  const head = 'c'.repeat(40);
  // 1) First-time PR with no repoBots cache yet: requested Copilot, PENDING review bot, and IN_PROGRESS Cursor Bugbot check
  //    are all discovered in expectedBots and held as activeWaiting (while non-review CI/deploy checks are NOT).
  const firstPrSnap = {
    latestCommitOid: head,
    requestedReviewerBots: ['copilot-pull-request-reviewer'],
    reviews: [{ author: 'coderabbitai', authorIsBot: true, state: 'PENDING', commitOid: head, updatedAt: new Date(T0 + 10_000).toISOString() }],
    reviewerChecks: [
      { name: 'Cursor Bugbot', appSlug: 'Cursor', appId: 1210556, headSha: head, status: 'IN_PROGRESS', conclusion: null, startedAt: new Date(T0 + 10_000).toISOString() },
      { name: 'Vercel', appSlug: 'vercel', appId: 8329, headSha: head, status: 'IN_PROGRESS', conclusion: null, startedAt: new Date(T0 + 10_000).toISOString() },
    ],
    reactions: [],
    comments: [],
    reviewThreads: { nodes: [] },
  };
  const exp = expectedBots({ snap: firstPrSnap, previous: null, repoBots: {} });
  assert.deepEqual(exp, ['coderabbitai', 'copilot-pull-request-reviewer', 'cursor']);
  // Requested/pending/in-progress bots do not pollute repoBots until they actually submit a review or reaction.
  assert.deepEqual(updateRepoBots({}, firstPrSnap, T0 + MIN), {});
  const activeSettle = settleState({ snap: firstPrSnap, headSeenAt: T0, expected: exp, now: T0 + 10 * MIN });
  assert.equal(activeSettle.open, true);
  assert.equal(activeSettle.autoMergeOpen, true);
  assert.deepEqual(activeSettle.activeWaiting, ['coderabbitai', 'copilot-pull-request-reviewer', 'cursor']);

  // 2) Case-insensitive appSlug + check-only completion grace for auto-merge:
  //    When Cursor Bugbot check finishes NEUTRAL (e.g. found issues) seconds before inline review comments propagate,
  //    autoMergeOpen holds for CHECK_COMPLETION_GRACE_MS (30s) unless a direct review already landed.
  const completedAt = T0 + 2 * MIN;
  const checkOnlySnap = {
    latestCommitOid: head,
    reviewerChecks: [{
      name: 'Cursor Bugbot',
      appSlug: 'Cursor',
      appId: 1210556,
      headSha: head,
      status: 'COMPLETED',
      conclusion: 'NEUTRAL',
      startedAt: new Date(T0).toISOString(),
      completedAt: new Date(completedAt).toISOString(),
    }],
    reviews: [],
    reactions: [],
    comments: [],
  };
  assert.deepEqual(botsAnswered(checkOnlySnap, ['cursor'], head, T0), ['cursor']);
  const rightAfterCheck = settleState({ snap: checkOnlySnap, headSeenAt: T0, expected: ['cursor'], now: completedAt + 5_000 });
  assert.equal(rightAfterCheck.open, false);
  assert.equal(rightAfterCheck.autoMergeOpen, true, 'holds auto-merge during propagation grace after check-only completion');
  const afterGrace = settleState({ snap: checkOnlySnap, headSeenAt: T0, expected: ['cursor'], now: completedAt + CHECK_COMPLETION_GRACE_MS });
  assert.equal(afterGrace.autoMergeOpen, false, 'releases auto-merge once propagation grace elapses');
  // Once a direct review lands, no grace delay is needed.
  const withReview = {
    ...checkOnlySnap,
    reviews: [{ author: 'cursor', authorIsBot: true, state: 'COMMENTED', body: 'Found 2 issues', commitOid: head, submittedAt: new Date(completedAt + 2_000).toISOString() }],
  };
  assert.equal(settleState({ snap: withReview, headSeenAt: T0, expected: ['cursor'], now: completedAt + 5_000 }).autoMergeOpen, false);

  // 3) HTML-comment-only approval bodies (e.g. Greptile auto-approve) count as bare approvals; Codex unresolved findings helper works.
  assert.equal(isBareApprovalRemark({ state: 'APPROVED', body: '<!-- greptile-auto-approve {"codeReviewId":"1"} -->' }), true);
  assert.equal(isBareApprovalRemark({ state: 'APPROVED', body: '<!-- meta --> Please also check edge case.' }), false);
  assert.equal(isBareApprovalRemark({ state: 'APPROVED', body: '<!-- metadata --> Auto-approved by rule.' }), true);
  assert.equal(isBareApprovalRemark({ state: 'APPROVED', body: 'Auto-approved by rule. fi<!-- metadata -->x the edge case.' }), false);
  assert.equal(codexHasUnresolvedFindings({
    latestCommitOid: head,
    comments: [{
      author: 'chatgpt-codex-connector',
      authorIsBot: true,
      body: `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${head}","has_any_findings":true,"has_unresolved_findings":true,"status":"completed"}} -->`,
      updatedAt: new Date(T0 + MIN).toISOString(),
    }],
  }), true);
});

test('slow security/compliance scanners (CodeQL, Code Quality, DCO) are excluded from reviewer bot discovery and scrubbed from cached state', () => {
  const head = 'head-sast-1';
  const at = new Date(T0 - 5 * MIN).toISOString();
  const snap = {
    latestCommitOid: head,
    reviews: [
      { author: 'greptile-apps', authorIsBot: true, state: 'COMMENTED', body: 'ok', commitOid: head, submittedAt: at },
    ],
    reviewerChecks: [
      { name: 'Analyze (javascript-typescript)', appSlug: 'github-advanced-security', appId: 57789, headSha: head, status: 'IN_PROGRESS', conclusion: null, startedAt: at, completedAt: null },
      { name: 'Code Quality', appSlug: 'github-code-quality', appId: 57790, headSha: head, status: 'IN_PROGRESS', conclusion: null, startedAt: at, completedAt: null },
      { name: 'DCO', appSlug: 'dco', appId: 1861, headSha: head, status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: at, completedAt: at },
      { name: 'Greptile Review', appSlug: 'greptile-apps', appId: 99, headSha: head, status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: at, completedAt: at },
    ],
  };
  const pollutedRepoBots = { 'github-advanced-security': T0 - MIN, 'github-code-quality': T0 - MIN, 'greptile-apps': T0 - MIN };
  const pollutedRepoApps = { 'github-advanced-security': T0 - MIN, dco: T0 - MIN, 'greptile-apps': T0 - MIN };
  const pollutedPrev = {
    reviewerBots: ['github-advanced-security', 'github-code-quality', 'greptile-apps'],
    reviewerBotsVersion: REVIEWER_BOTS_VERSION,
    reviewerCheckAppBots: ['github-advanced-security', 'dco', 'greptile-apps'],
  };
  assert.deepEqual(Object.keys(updateRepoBots(pollutedRepoBots, snap, T0)), ['greptile-apps']);
  assert.deepEqual(Object.keys(updateRepoCheckAppBots(pollutedRepoApps, snap, T0)), ['greptile-apps']);
  assert.deepEqual(resolvePrReviewerBots(pollutedPrev, snap), { bots: ['greptile-apps'], version: REVIEWER_BOTS_VERSION });
  assert.deepEqual(resolvePrCheckAppBots(pollutedPrev, snap), ['greptile-apps']);
  assert.deepEqual(expectedBots({ snap, previous: pollutedPrev, repoBots: pollutedRepoBots }), ['greptile-apps']);
});

test('isEmptyPass only treats rapid re-pass as empty while previous pendingWatch is still unacknowledged', () => {
  assert.equal(isEmptyPass({ lastPassAt: T0 - 90_000, pendingWatch: null }, T0), false);
  assert.equal(isEmptyPass({ lastPassAt: T0 - 90_000 }, T0), false);
  assert.equal(isEmptyPass({ lastPassAt: T0 - 90_000, pendingWatch: { headSha: 'a' } }, T0), true);
  assert.equal(isEmptyPass({ lastPassAt: T0 - 6 * MIN, pendingWatch: { headSha: 'a' } }, T0), false);
});

test('non-targeted retry wait paces at backoff and webhookHealthy stretches fallback intervals while preserving exact local short alarms', () => {
  const retryWaitState = {
    watch: { headSha: 'aaa', conflicting: true, failedChecks: [], queueProblems: [] },
    verdict: 'NEEDS_WORK',
    lastFullReadAt: T0,
    lastPassAt: T0,
    wait: {
      kind: 'retry',
      step: 2,
      headSha: 'aaa',
      reason: 'original worktree still holds branch',
      createdAt: T0,
      until: T0 + 4 * 60 * MIN,
      checks: [],
      threads: [{ id: 'T1', resolved: false, outdated: false }],
    },
  };
  // Without webhook: non-targeted retry wait paces at backoff (15m), not active (5m)
  const noHook5m = pacingDue(retryWaitState, T0 + 5 * MIN, { webhookHealthy: false });
  assert.equal(noHook5m.due, false);
  assert.equal(noHook5m.pace, 'backoff');
  assert.equal(pacingDue(retryWaitState, T0 + 15 * MIN, { webhookHealthy: false }).due, true);

  // With healthy webhook: backoff stretches to 2h, active to 60m, waiting to 4h
  assert.equal(pacingDue(retryWaitState, T0 + 30 * MIN, { webhookHealthy: true }).due, false);
  assert.equal(pacingDue(retryWaitState, T0 + 2 * 60 * MIN, { webhookHealthy: true }).due, true);

  const readyState = {
    watch: { headSha: 'aaa', failedChecks: [], queueProblems: [], passed: true },
    verdict: 'READY',
    lastFullReadAt: T0,
  };
  assert.equal(pacingDue(readyState, T0 + 60 * MIN, { webhookHealthy: true }).due, false);
  assert.equal(pacingDue(readyState, T0 + 4 * 60 * MIN, { webhookHealthy: true }).due, true);
  assert.equal(computeNextCheckAt(readyState, T0, { webhookHealthy: true }), T0 + WEBHOOK_PACE_MS.waiting);

  // Bounded local short alarm (30s auto-merge grace) overrides 4h webhook fallback!
  const graceEnd = T0 + CHECK_COMPLETION_GRACE_MS;
  assert.equal(
    computeNextCheckAt(readyState, T0, {
      webhookHealthy: true,
      settle: { open: false, until: null, autoMergeOpen: true, autoMergeUntil: graceEnd },
    }),
    graceEnd,
  );
});

test('stuckSilenced pending updates pace at quiet interval instead of fast 5-minute polling', () => {
  const stuckState = {
    watch: { headSha: 'aaa', failedChecks: [], queueProblems: [] },
    pendingWatch: { headSha: 'aaa', failedChecks: ['build'], queueProblems: [] },
    pendingKey: 'checks-failed',
    pendingPassCount: 8,
    stuckSilenced: true,
    lastFullReadAt: T0,
    lastPassAt: T0 - 10 * MIN,
    lastDecisionReason: 'stuck-silent',
  };
  const noHook10m = pacingDue(stuckState, T0 + 10 * MIN, { webhookHealthy: false });
  assert.equal(noHook10m.due, false);
  assert.equal(noHook10m.pace, 'stuck-silent');
  assert.equal(pacingDue(stuckState, T0 + 60 * MIN, { webhookHealthy: false }).due, true);

  const hook1h = pacingDue(stuckState, T0 + 60 * MIN, { webhookHealthy: true });
  assert.equal(hook1h.due, false);
  assert.equal(hook1h.pace, 'stuck-silent');
  assert.equal(pacingDue(stuckState, T0 + 4 * 60 * MIN, { webhookHealthy: true }).due, true);
  assert.equal(computeNextCheckAt(stuckState, T0, { webhookHealthy: true }), T0 + WEBHOOK_PACE_MS.quiet);

  // Host watch triggers still bypass stuck-silent pacing immediately.
  assert.equal(pacingDue(stuckState, T0 + 5 * MIN, { triggered: true, webhookHealthy: true }).due, true);
});
