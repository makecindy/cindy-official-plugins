import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  attemptAutoMerge,
  hasBlockedAutoMergeAttempt,
  isPersistentAutoMergeIneligible,
  isSnapshotEligibleForAutoMerge,
  matchAutoMergePolicy,
  parseEnqueueGraphQLResponse,
  readAutoMergePolicy,
  resolveReadyActionPolicy,
  revokePrAutoMergePolicy,
  shouldBypassProbeForAutoMerge,
  verifyLivePrMergeTarget,
} from '../../cindy-github/skills/pr/scripts/lib/auto-merge.mjs';
import { AUTO_MERGE_QUIET_SETTLE_MS, CHECK_COMPLETION_GRACE_MS } from '../../cindy-github/skills/pr/scripts/lib/follow-pacing.mjs';
import { runGate, stateFilePath } from '../../cindy-github/skills/pr/scripts/pr-heartbeat-gate.mjs';

const require = createRequire(import.meta.url);
const followNode = require('../../cindy-github/node/follow.cjs');

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

function makeTempDir(prefix = 'cindy-pr-automerge-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeReadySnapshot(overrides = {}) {
  return {
    repo: 'octo/repo',
    number: 122,
    url: 'https://github.com/octo/repo/pull/122',
    state: 'OPEN',
    closed: false,
    merged: false,
    isDraft: false,
    viewer: 'dash',
    baseRefName: 'main',
    headRefName: 'feat/fix',
    latestCommitOid: SHA_A,
    updatedAt: '2026-11-28T00:00:00Z',
    createdAt: '2026-11-27T20:00:00Z',
    mergeable: true,
    mergeStateStatus: 'CLEAN',
    mergeQueue: { status: 'NONE', blockers: [] },
    verdict: 'READY',
    blockers: [],
    gate: { truncated: false, requiredChecksUnavailable: false },
    checksSummary: {
      total: 2,
      totalCount: 2,
      passed: 2,
      pending: 0,
      failed: 0,
      actionRequired: 0,
      unavailable: false,
      truncated: false,
      pendingRuns: [],
      failingRuns: [],
      actionRequiredRuns: [],
    },
    checks: [
      { name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', required: true },
      { name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', required: true },
    ],
    reviewThreads: {
      totalCount: 0,
      activeUnresolvedCount: 0,
      outdatedUnresolvedCount: 0,
      rawUnresolvedCount: 0,
      truncated: false,
      nodes: [],
    },
    reviews: [],
    comments: [],
    ...overrides,
  };
}

test('node/follow.cjs policy store validates inputs, scopes per-PR and single-repo, and clears cleanly', () => {
  const dir = makeTempDir();
  try {
    assert.deepEqual(followNode.readAutoMergePolicy(dir), { version: 1, prs: {}, repos: {} });

    followNode.updateAutoMergePolicyFile(
      { op: 'set-pr', repo: 'Octo/Repo', number: 122, actor: 'Dash', base: 'main', method: 'squash', authorizedAt: 1000 },
      dir,
    );
    followNode.updateAutoMergePolicyFile(
      { op: 'set-repo', repo: 'Octo/Repo-A', actor: 'Dash', authorizedAt: 2000 },
      dir,
    );

    const policy = readAutoMergePolicy(dir);
    assert.equal(policy.prs['octo/repo#122'].actor, 'dash');
    assert.equal(policy.prs['octo/repo#122'].method, 'squash');
    assert.equal(policy.repos['octo/repo-a'].actor, 'dash');

    // Exact match vs cross-repo / actor / base isolation.
    assert.equal(matchAutoMergePolicy(policy, { repo: 'octo/repo', number: 122, viewer: 'dash', baseRefName: 'main' })?.scope, 'pr');
    assert.equal(matchAutoMergePolicy(policy, { repo: 'octo/repo', number: 122, viewer: 'other-user', baseRefName: 'main' }), null);
    assert.equal(matchAutoMergePolicy(policy, { repo: 'octo/repo', number: 122, viewer: 'dash', baseRefName: 'release' }), null);
    assert.equal(matchAutoMergePolicy(policy, { repo: 'octo/repo-a', number: 5, viewer: 'dash', baseRefName: 'main' })?.scope, 'repo');
    assert.equal(matchAutoMergePolicy(policy, { repo: 'octo/repo-b', number: 5, viewer: 'dash', baseRefName: 'main' }), null);

    // Invalid inputs fail closed.
    assert.throws(() => followNode.updateAutoMergePolicyFile({ op: 'set-repo', repo: 'not a repo', actor: 'dash' }, dir));
    assert.throws(() => followNode.updateAutoMergePolicyFile({ op: 'set-pr', repo: 'octo/repo', number: -1, actor: 'dash', base: 'main' }, dir));
    assert.throws(() => followNode.updateAutoMergePolicyFile({ op: 'set-repo', repo: 'octo/repo', actor: 'bad actor!' }, dir));

    followNode.updateAutoMergePolicyFile({ op: 'clear-pr', repo: 'octo/repo', number: 122 }, dir);
    followNode.updateAutoMergePolicyFile({ op: 'clear-repo', repo: 'octo/repo-a' }, dir);
    assert.deepEqual(readAutoMergePolicy(dir), { version: 1, prs: {}, repos: {} });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('node/follow.cjs shared rate-limit store isolates graphql/rest buckets and stays v1-compatible', async () => {
  const dir = makeTempDir('cindy-pr-rl-');
  try {
    // Legacy v1 file maps top-level until into graphql bucket.
    const rlFile = followNode.rateLimitStatePath(dir);
    const futureGql = Date.now() + 600_000;
    const futureRest = Date.now() + 900_000;
    fs.writeFileSync(rlFile, JSON.stringify({ until: futureGql, reportedBy: 'legacy', summary: 'old limit' }), 'utf8');
    const legacy = followNode.readRateLimitState(dir);
    assert.equal(legacy.version, 2);
    assert.equal(legacy.until, futureGql);
    assert.equal(legacy.buckets.graphql.until, futureGql);
    assert.equal(legacy.buckets.rest.until, 0);

    // Recording rest bucket does not clobber graphql bucket or top-level graphql until.
    const afterRest = await followNode.recordRateLimitState(
      { bucket: 'rest', until: futureRest, remaining: 0, limit: 5000, resetAt: futureRest, reportedBy: 'cindy-github' },
      dir,
    );
    assert.equal(afterRest.buckets.graphql.until, futureGql);
    assert.equal(afterRest.buckets.rest.until, futureRest);
    assert.equal(afterRest.buckets.rest.remaining, 0);
    assert.equal(afterRest.until, futureGql);

    fs.writeFileSync(rlFile, JSON.stringify({ bucket: 'rest', until: futureRest }), 'utf8');
    await followNode.recordRateLimitState({ bucket: 'graphql', remaining: 40, resetAt: futureGql }, dir);
    const restOnly = followNode.readRateLimitState(dir);
    assert.equal(restOnly.until, 0);
    assert.equal(restOnly.buckets.graphql.until, 0);
    assert.equal(restOnly.buckets.rest.until, futureRest);

    // Invalid bucket fails closed.
    await assert.rejects(() => followNode.recordRateLimitState({ bucket: 'search', until: futureRest }, dir));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('plugin rate-limit write merges a Desktop update published while waiting for the lock', async (t) => {
  const dir = makeTempDir('cindy-pr-rl-lock-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = followNode.rateLimitStatePath(dir);
  const lock = file + '.lock';
  const now = Date.now();
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: now, nonce: 'desktop' }), { flag: 'wx' });

  const pending = followNode.recordRateLimitState({ bucket: 'rest', remaining: 42 }, dir, now);
  try {
    assert.equal(fs.existsSync(file), false, 'the plugin must wait for Desktop to finish its update');
    fs.writeFileSync(file, JSON.stringify({ buckets: { graphql: { until: now + 60_000 } } }));
  } finally {
    fs.unlinkSync(lock);
    await pending;
  }
  const updated = followNode.readRateLimitState(dir, now);
  assert.equal(updated.buckets.graphql.until, now + 60_000);
  assert.equal(updated.buckets.rest.remaining, 42);
  assert.equal(updated.until, now + 60_000);
  assert.equal(fs.existsSync(lock), false);
});


test('plugin rate-limit write recovers a dead Desktop-style owner without hard links', async (t) => {
  const dir = makeTempDir('cindy-pr-rl-reclaim-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = followNode.rateLimitStatePath(dir);
  const lock = file + '.lock';
  const now = Date.now();
  const knownDeadPid = 123456789;
  const kill = process.kill;
  t.mock.method(process, 'kill', (pid, signal) => {
    if (pid === knownDeadPid && signal === 0) throw Object.assign(new Error('No process'), { code: 'ESRCH' });
    return kill(pid, signal);
  });
  t.mock.method(fs, 'linkSync', () => {
    throw Object.assign(new Error('No hard link support'), { code: 'ENOTSUP' });
  });
  fs.writeFileSync(lock, JSON.stringify({ pid: knownDeadPid, startedAt: now - 20_000, nonce: 'desktop' }), { flag: 'wx' });
  fs.utimesSync(lock, (now - 20_000) / 1000, (now - 20_000) / 1000);
  const updated = await followNode.recordRateLimitState({ bucket: 'rest', until: now + 60_000 }, dir, now);
  assert.equal(updated.buckets.rest.until, now + 60_000);
  assert.deepEqual(fs.readdirSync(dir), ['.rate-limit.json']);
});

test('plugin rate-limit write recovers its lock after a transient release error', async (t) => {
  const dir = makeTempDir('cindy-pr-rl-release-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lock = followNode.rateLimitStatePath(dir) + '.lock';
  const unlink = fs.unlinkSync;
  let intercepted = false;
  t.mock.method(fs, 'unlinkSync', (file) => {
    if (file === lock && !intercepted) {
      intercepted = true;
      throw Object.assign(new Error('Temporary file contention'), { code: 'EPERM' });
    }
    return unlink(file);
  });
  const now = Date.now();
  await followNode.recordRateLimitState({ bucket: 'rest', remaining: 42 }, dir, now);
  const result = await followNode.recordRateLimitState({ bucket: 'graphql', until: now + 60_000 }, dir, now);
  assert.ok(intercepted);
  assert.equal(result.buckets.rest.remaining, 42);
  assert.equal(result.buckets.graphql.until, now + 60_000);
  assert.equal(fs.existsSync(lock), false);
});

test('isSnapshotEligibleForAutoMerge fails closed on every incomplete or unready condition', () => {
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot(), { open: false }), true);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot(), { open: true }), false);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot({ isDraft: true }), { open: false }), false);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot({ verdict: 'NEEDS_WORK' }), { open: false }), false);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot({ gate: { truncated: false, requiredChecksUnavailable: true } }), { open: false }), false);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot({ checksSummary: { ...makeReadySnapshot().checksSummary, pending: 1 } }), { open: false }), false);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot({ reviewThreads: { ...makeReadySnapshot().reviewThreads, outdatedUnresolvedCount: 1 } }), { open: false }), false);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot({ mergeStateStatus: 'BLOCKED' }), { open: false }), false);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot({ mergeable: null }), { open: false }), false);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot({ mergeQueue: null }), { open: false }), false);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot({ mergeQueue: { id: 'mq-1' } }), { open: false }), false);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot({ mergeQueue: { status: 'ENQUEUED', blockers: [] } }), { open: false }), false);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot({ mergeQueue: { status: 'REMOVED', blockers: ['merge_queue_removed'] } }), { open: false }), false);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot({ mergeQueue: { status: 'SUPERSEDED', blockers: [] } }), { open: false }), true);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot(), { open: true, autoMergeOpen: false }), true);
  assert.equal(isSnapshotEligibleForAutoMerge(makeReadySnapshot(), { open: true, autoMergeOpen: true }), false);
});

test('verifyLivePrMergeTarget checks actor, permissions, head SHA, base branch, and rulesets', async () => {
  const validGraphQL = async () => ({
    data: {
      viewer: { id: 'V1', login: 'dash' },
      repository: {
        id: 'R1',
        viewerPermission: 'WRITE',
        viewerDefaultMergeMethod: 'SQUASH',
        mergeCommitAllowed: true,
        squashMergeAllowed: true,
        rebaseMergeAllowed: false,
        pullRequest: {
          id: 'PR1',
          state: 'OPEN',
          isDraft: false,
          merged: false,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          headRefOid: SHA_A,
          mergeQueue: null,
          baseRef: {
            name: 'main',
            branchProtectionRule: null,
            rules: { pageInfo: { hasNextPage: false }, nodes: [] },
          },
        },
      },
    },
  });

  const ok = await verifyLivePrMergeTarget({
    repo: 'octo/repo',
    number: 122,
    expectedSha: SHA_A,
    expectedBase: 'main',
    expectedViewer: 'dash',
    runGraphQL: validGraphQL,
    runRestGet: async () => null,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.target.method, 'squash');
  assert.equal(ok.target.sha, SHA_A);

  const wrongSha = await verifyLivePrMergeTarget({
    repo: 'octo/repo',
    number: 122,
    expectedSha: SHA_B,
    expectedBase: 'main',
    expectedViewer: 'dash',
    runGraphQL: validGraphQL,
    runRestGet: async () => null,
  });
  assert.equal(wrongSha.ok, false);
  assert.equal(wrongSha.reason, 'head-sha-changed');

  const wrongActor = await verifyLivePrMergeTarget({
    repo: 'octo/repo',
    number: 122,
    expectedSha: SHA_A,
    expectedBase: 'main',
    expectedViewer: 'someone-else',
    runGraphQL: validGraphQL,
    runRestGet: async () => null,
  });
  assert.equal(wrongActor.ok, false);
  assert.equal(wrongActor.reason, 'actor-mismatch');
});

test('attemptAutoMerge persists pending before write and separates merged / rejected / unknown', async () => {
  const events = [];
  const snap = makeReadySnapshot();
  const match = { scope: 'pr', entry: { method: 'squash' } };
  const verifyTarget = async () => ({
    ok: true,
    target: { sha: SHA_A, base: 'main', method: 'squash', actor: 'dash' },
  });

  // 1. Merged: persistBeforeWrite MUST run before executeMerge.
  const merged = await attemptAutoMerge({
    repo: 'octo/repo',
    number: 122,
    snap,
    match,
    now: 5000,
    verifyTarget,
    persistBeforeWrite: (marker) => { events.push(['persist', marker.status]); },
    executeMerge: async () => { events.push(['merge']); return { statusCode: 200, data: { merged: true }, error: null }; },
  });
  assert.equal(merged.outcome, 'merged');
  assert.deepEqual(events, [['persist', 'pending'], ['merge']]);

  // 2. Rejected (409 head mismatch): explicit rejection, no recheck.
  const rejected = await attemptAutoMerge({
    repo: 'octo/repo',
    number: 122,
    snap,
    match,
    now: 6000,
    verifyTarget,
    persistBeforeWrite: () => {},
    executeMerge: async () => ({ statusCode: 409, data: { message: 'Head branch was modified' }, error: 'HTTP 409' }),
    recheckMerged: async () => { throw new Error('must not recheck explicit 409'); },
  });
  assert.equal(rejected.outcome, 'rejected');

  // 3. Network drop / unknown: recheck confirms still unmerged -> unknown (fail closed).
  const unknown = await attemptAutoMerge({
    repo: 'octo/repo',
    number: 122,
    snap,
    match,
    now: 7000,
    verifyTarget,
    persistBeforeWrite: () => {},
    executeMerge: async () => ({ statusCode: null, data: null, error: 'ETIMEDOUT' }),
    recheckMerged: async () => ({ known: true, merged: false }),
  });
  assert.equal(unknown.outcome, 'unknown');
  assert.equal(hasBlockedAutoMergeAttempt({ autoMergeAttempt: { sha: SHA_A, status: 'unknown' } }, SHA_A), true);
  assert.equal(hasBlockedAutoMergeAttempt({ autoMergeAttempt: { sha: SHA_A, status: 'unknown' } }, SHA_B), false);
});

test('runGate defers authorized auto-merge until local worktree follow-up resumes', async (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const snap = makeReadySnapshot();
  const snapshotPath = path.join(dir, 'fake-snap.mjs');
  fs.writeFileSync(snapshotPath, '');
  const planPath = path.join(dir, 'wait.json');
  fs.writeFileSync(planPath, JSON.stringify({
    kind: 'human', headSha: SHA_A, reason: 'Recheck the local worktree.',
    afterMinutes: 60, checks: [], threads: [], worktree: true,
  }));
  let mergeCalls = 0;
  const run = (now, ...args) => runGate([snap.url, '--snapshot', snapshotPath, '--state-dir', dir, '--no-pacing', ...args], {
    now: () => now,
    runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snap), stderr: '' }),
    readTrigger: async () => null,
    runAutoMerge: async () => { mergeCalls++; return { outcome: 'merged', sha: SHA_A, method: 'squash', scope: 'pr' }; },
    out: () => {},
    err: () => {},
  });

  assert.equal(await run(10_000), 0);
  assert.equal(await run(10_100, '--wait', planPath), 0);
  followNode.updateAutoMergePolicyFile(
    { op: 'set-pr', repo: snap.repo, number: snap.number, actor: snap.viewer, base: 'main', method: 'squash', authorizedAt: 10_200 }, dir,
  );
  assert.equal(await run(10_300), 2);
  assert.equal(mergeCalls, 0);
  assert.equal(await run(10_400, '--resume', 'Local follow-up completed'), 0);
  assert.equal(await run(10_500), 0);
  assert.equal(mergeCalls, 1);
});

test('runGate executes zero-queue auto-merge only when explicitly authorized, never in diagnostic or unknown retry', async () => {
  const dir = makeTempDir();
  const fakeSnapPath = path.join(dir, 'fake-snap.mjs');
  fs.writeFileSync(fakeSnapPath, '// placeholder\n', 'utf8');
  try {
    const snap = makeReadySnapshot();
    const runSnapshot = async () => ({ code: 0, stdout: JSON.stringify(snap), stderr: '' });
    const runProbe = async () => ({ code: 0, stdout: JSON.stringify({ status: 'ok' }), stderr: '' });

    // 1. Default OFF: no policy -> never invokes runAutoMerge (first look wakes on already-READY PR; after --ack, next tick skips).
    let mergeCalls = 0;
    let out1 = '';
    const code1 = await runGate(['https://github.com/octo/repo/pull/122', '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
      now: () => 10_000,
      runSnapshot,
      runProbe,
      readTrigger: async () => null,
      runAutoMerge: async () => { mergeCalls++; return { outcome: 'merged', sha: SHA_A, method: 'squash', scope: 'pr' }; },
      out: (s) => { out1 += s; },
      err: () => {},
    });
    assert.equal(mergeCalls, 0);
    assert.equal(code1, 0);
    await runGate(['https://github.com/octo/repo/pull/122', '--ack', '--snapshot', fakeSnapPath, '--state-dir', dir], {
      now: () => 10_200,
      runSnapshot,
      runProbe,
      readTrigger: async () => null,
      out: () => {},
      err: () => {},
    });
    const code1b = await runGate(['https://github.com/octo/repo/pull/122', '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
      now: () => 10_500,
      runSnapshot,
      runProbe,
      readTrigger: async () => null,
      runAutoMerge: async () => { mergeCalls++; return { outcome: 'merged', sha: SHA_A, method: 'squash', scope: 'pr' }; },
      out: () => {},
      err: () => {},
    });
    assert.equal(mergeCalls, 0);
    assert.equal(code1b, 2);

    // 2. Enable explicit per-PR policy; diagnostic preview still MUST NOT merge.
    followNode.updateAutoMergePolicyFile(
      { op: 'set-pr', repo: 'octo/repo', number: 122, actor: 'dash', base: 'main', method: 'squash', authorizedAt: 11_000 },
      dir,
    );
    await runGate(['https://github.com/octo/repo/pull/122', '--snapshot', fakeSnapPath, '--state-dir', dir], {
      now: () => 12_000,
      runSnapshot,
      runProbe,
      readTrigger: async () => ({ kind: 'diagnostic' }),
      runAutoMerge: async () => { mergeCalls++; return { outcome: 'merged', sha: SHA_A, method: 'squash', scope: 'pr' }; },
      out: () => {},
      err: () => {},
    });
    assert.equal(mergeCalls, 0);

    // 3. Real tick with pacing enabled STILL bypasses waiting-stage pacing & probe and executes direct merge.
    let out3 = '';
    const code3 = await runGate(['https://github.com/octo/repo/pull/122', '--snapshot', fakeSnapPath, '--state-dir', dir], {
      now: () => 13_000,
      runSnapshot,
      runProbe: async () => { throw new Error('probe should be bypassed for untried auto-merge on READY PR'); },
      readTrigger: async () => null,
      runAutoMerge: async ({ persistBeforeWrite }) => {
        mergeCalls++;
        persistBeforeWrite({ sha: SHA_A, status: 'pending', method: 'squash', scope: 'pr', at: 13_000 });
        return { outcome: 'merged', sha: SHA_A, method: 'squash', scope: 'pr' };
      },
      out: (s) => { out3 += s; },
      err: () => {},
    });
    assert.equal(mergeCalls, 1);
    assert.equal(code3, 0);
    assert.match(out3, /reason=terminal \(merged/);
    assert.match(out3, /auto-merged \(pr policy, method=squash/);

    // 4. Unknown outcome on another PR persists unknown and NEVER retries even across a new schedule (newFollow).
    followNode.updateAutoMergePolicyFile(
      { op: 'set-repo', repo: 'octo/repo-u', actor: 'dash', authorizedAt: 20_000 },
      dir,
    );
    const snapU = makeReadySnapshot({ repo: 'octo/repo-u', number: 7, url: 'https://github.com/octo/repo-u/pull/7' });
    let unknownCalls = 0;
    let outU = '';
    const codeU1 = await runGate(['https://github.com/octo/repo-u/pull/7', '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
      now: () => 21_000,
      runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snapU), stderr: '' }),
      runProbe,
      readTrigger: async () => null,
      runAutoMerge: async ({ persistBeforeWrite }) => {
        unknownCalls++;
        persistBeforeWrite({ sha: SHA_A, status: 'pending', method: 'merge', scope: 'repo', at: 21_000 });
        return { outcome: 'unknown', sha: SHA_A, method: 'merge', scope: 'repo', reason: 'ETIMEDOUT' };
      },
      out: (s) => { outU += s; },
      err: () => {},
    });
    assert.equal(unknownCalls, 1);
    assert.equal(codeU1, 0);
    assert.match(outU, /auto-merge outcome unknown/);

    outU = '';
    const unknownReplay = await runGate(['https://github.com/octo/repo-u/pull/7', '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
      now: () => 24_000,
      runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snapU), stderr: '' }),
      runProbe,
      readTrigger: async () => null,
      runAutoMerge: async () => assert.fail('replaying the notice must not retry the write'),
      out: (s) => { outU += s; },
      err: () => {},
    });
    assert.equal(unknownReplay, 0);
    assert.match(outU, /auto-merge outcome unknown/);

    // Even a brand new schedule firstScheduleId MUST NOT retry SHA_A.
    await runGate(['https://github.com/octo/repo-u/pull/7', '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
      now: () => 25_000,
      runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snapU), stderr: '' }),
      runProbe,
      readTrigger: async () => ({ firstScheduleId: 'sched-new-2' }),
      runAutoMerge: async () => { unknownCalls++; return { outcome: 'merged', sha: SHA_A, method: 'merge', scope: 'repo' }; },
      out: () => {},
      err: () => {},
    });
    assert.equal(unknownCalls, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a ready PR with a merge grant for another GitHub account wakes with a notify receipt', async () => {
  const dir = makeTempDir();
  const snapshotPath = path.join(dir, 'fake-snap.mjs');
  fs.writeFileSync(snapshotPath, '');
  try {
    const snapshot = makeReadySnapshot({ viewer: 'other' });
    followNode.updateAutoMergePolicyFile({ op: 'silent-global', authorizedAt: 1000 }, dir);
    followNode.updateAutoMergePolicyFile({
      op: 'set-pr', repo: snapshot.repo, number: snapshot.number, actor: 'dash', base: 'main', authorizedAt: 2000,
    }, dir);
    const args = [snapshot.url, '--snapshot', snapshotPath, '--state-dir', dir];
    const context = {
      now: () => Date.UTC(2026, 10, 29),
      runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snapshot), stderr: '' }),
      runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      readTrigger: async () => null,
      runAutoMerge: async () => assert.fail('an account mismatch must not attempt a merge'),
      out: () => {},
      err: () => {},
    };
    assert.equal(await runGate([...args, '--no-pacing'], context), 0);
    let output = '';
    assert.equal(await runGate([...args, '--last-result', '--json'], {
      ...context,
      out: (chunk) => { output += chunk; },
    }), 0);
    const { lastResult } = JSON.parse(output);
    assert.equal(lastResult.verdict, 'READY');
    assert.equal(lastResult.headSha, snapshot.latestCommitOid);
    assert.equal(lastResult.baseRefName, snapshot.baseRefName);
    assert.equal(lastResult.readyAction, 'notify');
    assert.equal(lastResult.readyActionFallback, 'actor-mismatch');
    assert.match(lastResult.detail, /when_ready=notify/);
    assert.match(lastResult.detail, /actor-mismatch/);
    assert.doesNotMatch(lastResult.reason, /auto-merge/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('draft revocation survives a failed clear and blocks an old grant after PR becomes ready again', async () => {
  const dir = makeTempDir();
  const snapshotPath = path.join(dir, 'fake-snap.mjs');
  fs.writeFileSync(snapshotPath, '// placeholder\n');
  try {
    followNode.updateAutoMergePolicyFile(
      { op: 'set-pr', repo: 'octo/repo', number: 122, actor: 'dash', base: 'main', authorizedAt: 1 }, dir,
    );
    let snap = makeReadySnapshot({ isDraft: true, verdict: 'DRAFT' });
    let mergeCalls = 0;
    const args = ['https://github.com/octo/repo/pull/122', '--snapshot', snapshotPath, '--state-dir', dir, '--no-pacing'];
    const run = (revokePrPolicy) => runGate(args, {
      now: () => 10_000,
      runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snap), stderr: '' }),
      runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      readTrigger: async () => null,
      revokePrPolicy,
      runAutoMerge: async () => { mergeCalls++; return { outcome: 'merged', sha: SHA_A, method: 'merge', scope: 'pr' }; },
      out: () => {}, err: () => {},
    });
    assert.equal(await run(() => { throw new Error('disk full'); }), 1);
    const state = JSON.parse(fs.readFileSync(stateFilePath(dir, 'octo/repo', 122), 'utf8'));
    assert.equal(state.autoMergeRevokePending.authorizedAt, 1);
    assert.ok(readAutoMergePolicy(dir).prs['octo/repo#122']);

    snap = makeReadySnapshot();
    assert.equal(await run(() => { throw new Error('still full'); }), 1);
    assert.equal(mergeCalls, 0);
    await run(revokePrAutoMergePolicy);
    assert.equal(mergeCalls, 0);
    assert.equal(readAutoMergePolicy(dir).prs['octo/repo#122'], undefined);

    for (const invalid of [
      makeReadySnapshot({ baseRefName: 'release' }),
      makeReadySnapshot({ state: 'CLOSED', closed: true, verdict: 'CLOSED' }),
    ]) {
      followNode.updateAutoMergePolicyFile(
        { op: 'set-pr', repo: 'octo/repo', number: 122, actor: 'dash', base: 'main', authorizedAt: Date.now() }, dir,
      );
      snap = invalid;
      await run(revokePrAutoMergePolicy);
      assert.equal(readAutoMergePolicy(dir).prs['octo/repo#122'], undefined);
    }
    assert.equal(mergeCalls, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('unknown auto-merge attempt stays blocked when head moves A to B and back to A', async () => {
  const dir = makeTempDir();
  const snapshotPath = path.join(dir, 'fake-snap.mjs');
  fs.writeFileSync(snapshotPath, '// placeholder\n');
  try {
    followNode.updateAutoMergePolicyFile(
      { op: 'set-repo', repo: 'octo/repo', actor: 'dash', authorizedAt: 1 }, dir,
    );
    let snap = makeReadySnapshot();
    let calls = 0;
    const args = ['https://github.com/octo/repo/pull/122', '--snapshot', snapshotPath, '--state-dir', dir, '--no-pacing'];
    const run = () => runGate(args, {
      now: () => 10_000 + calls * 1000,
      runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snap), stderr: '' }),
      runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      readTrigger: async () => null,
      runAutoMerge: async ({ persistBeforeWrite }) => {
        calls++;
        persistBeforeWrite({ sha: snap.latestCommitOid, status: 'pending', at: 10_000 });
        return { outcome: 'unknown', sha: snap.latestCommitOid, method: 'merge', scope: 'repo', reason: 'timeout' };
      },
      out: () => {}, err: () => {},
    });
    await run();
    snap = makeReadySnapshot({ latestCommitOid: SHA_B });
    await run();
    snap = makeReadySnapshot();
    await run();
    assert.equal(calls, 2);
    const state = JSON.parse(fs.readFileSync(stateFilePath(dir, 'octo/repo', 122), 'utf8'));
    assert.equal(state.autoMergeAttempts[SHA_A].status, 'unknown');
    assert.equal(state.autoMergeAttempts[SHA_B].status, 'unknown');
    await runGate(args, {
      now: () => 30_000,
      runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snap), stderr: '' }),
      runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      readTrigger: async () => ({ firstScheduleId: 'new-schedule' }),
      runAutoMerge: async () => { calls++; },
      out: () => {}, err: () => {},
    });
    assert.equal(calls, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('3-tier auto-merge policy resolves pr > repo > global with explicit deny-pr and deny-repo opt-outs', () => {
  const dir = makeTempDir();
  const readyPrev = { merged: false, closed: false, verdict: 'READY', headOid: SHA_A };
  try {
    followNode.updateAutoMergePolicyFile({ op: 'set-global', actor: 'Dash', authorizedAt: 1000 }, dir);
    let policy = readAutoMergePolicy(dir);
    assert.equal(policy.global?.enabled, true);
    assert.equal(policy.global?.actor, 'dash');
    assert.equal(matchAutoMergePolicy(policy, { repo: 'octo/any', number: 1, viewer: 'dash', baseRefName: 'main' })?.scope, 'global');
    assert.equal(matchAutoMergePolicy(policy, { repo: 'octo/any', number: 1, viewer: 'other', baseRefName: 'main' }), null);
    assert.equal(shouldBypassProbeForAutoMerge(readyPrev, policy, { repo: 'octo/any', number: 1 }), true);

    // Explicit repo deny overrides global allow.
    followNode.updateAutoMergePolicyFile({ op: 'deny-repo', repo: 'octo/blocked', authorizedAt: 2000 }, dir);
    policy = readAutoMergePolicy(dir);
    assert.equal(matchAutoMergePolicy(policy, { repo: 'octo/blocked', number: 2, viewer: 'dash', baseRefName: 'main' }), null);
    assert.equal(shouldBypassProbeForAutoMerge(readyPrev, policy, { repo: 'octo/blocked', number: 2 }), false);
    assert.equal(matchAutoMergePolicy(policy, { repo: 'octo/other', number: 2, viewer: 'dash', baseRefName: 'main' })?.scope, 'global');

    // Explicit PR allow overrides repo deny.
    followNode.updateAutoMergePolicyFile({ op: 'set-pr', repo: 'octo/blocked', number: 2, actor: 'dash', base: 'main', authorizedAt: 3000 }, dir);
    policy = readAutoMergePolicy(dir);
    assert.equal(matchAutoMergePolicy(policy, { repo: 'octo/blocked', number: 2, viewer: 'dash', baseRefName: 'main' })?.scope, 'pr');
    assert.equal(shouldBypassProbeForAutoMerge(readyPrev, policy, { repo: 'octo/blocked', number: 2 }), true);

    // Explicit PR deny overrides repo allow and global allow.
    followNode.updateAutoMergePolicyFile({ op: 'deny-pr', repo: 'octo/other', number: 9, authorizedAt: 4000 }, dir);
    policy = readAutoMergePolicy(dir);
    assert.equal(matchAutoMergePolicy(policy, { repo: 'octo/other', number: 9, viewer: 'dash', baseRefName: 'main' }), null);
    assert.equal(shouldBypassProbeForAutoMerge(readyPrev, policy, { repo: 'octo/other', number: 9 }), false);

    // Clearing all entries returns the canonical empty policy shape.
    followNode.updateAutoMergePolicyFile({ op: 'clear-pr', repo: 'octo/blocked', number: 2 }, dir);
    followNode.updateAutoMergePolicyFile({ op: 'clear-pr', repo: 'octo/other', number: 9 }, dir);
    followNode.updateAutoMergePolicyFile({ op: 'clear-repo', repo: 'octo/blocked' }, dir);
    followNode.updateAutoMergePolicyFile({ op: 'clear-global' }, dir);
    assert.deepEqual(readAutoMergePolicy(dir), { version: 1, prs: {}, repos: {} });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyLivePrMergeTarget supports Merge Queue and fails closed on ineligible or already-enqueued PRs', async () => {
  const makeResponse = (prOverrides = {}, repoOverrides = {}) => ({
    data: {
      viewer: { id: 'V1', login: 'dash' },
      repository: {
        id: 'R1',
        viewerPermission: 'WRITE',
        viewerDefaultMergeMethod: 'SQUASH',
        mergeCommitAllowed: false,
        squashMergeAllowed: false,
        rebaseMergeAllowed: false,
        ...repoOverrides,
        pullRequest: {
          id: 'PR1',
          state: 'OPEN',
          isDraft: false,
          merged: false,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          headRefOid: SHA_A,
          mergeQueue: { id: 'MQ_1' },
          mergeQueueEntry: null,
          baseRef: {
            name: 'main',
            branchProtectionRule: null,
            rules: { pageInfo: { hasNextPage: false }, nodes: [{ type: 'MERGE_QUEUE' }] },
          },
          ...prOverrides,
        },
      },
    },
  });

  // Merge Queue enabled: succeeds even when direct repo merge methods are all disabled.
  const mqOk = await verifyLivePrMergeTarget({
    repo: 'octo/repo',
    number: 122,
    expectedSha: SHA_A,
    expectedBase: 'main',
    expectedViewer: 'dash',
    runGraphQL: async () => makeResponse(),
    runRestGet: async () => null,
  });
  assert.equal(mqOk.ok, true);
  assert.deepEqual(mqOk.target, {
    prId: 'PR1',
    sha: SHA_A,
    base: 'main',
    method: 'merge_queue',
    mode: 'merge_queue',
    actor: 'dash',
  });

  // Already enqueued returns alreadyEnqueued without attempting a duplicate write.
  const already = await verifyLivePrMergeTarget({
    repo: 'octo/repo',
    number: 122,
    expectedSha: SHA_A,
    expectedBase: 'main',
    expectedViewer: 'dash',
    runGraphQL: async () => makeResponse({ mergeQueueEntry: { id: 'MQE_1', state: 'AWAITING_CHECKS' } }),
    runRestGet: async () => null,
  });
  assert.equal(already.ok, false);
  assert.equal(already.alreadyEnqueued, true);
  assert.equal(already.entryId, 'MQE_1');

  // MERGE_QUEUE rule without pr.mergeQueue fails closed.
  const noQueueObj = await verifyLivePrMergeTarget({
    repo: 'octo/repo',
    number: 122,
    expectedSha: SHA_A,
    expectedBase: 'main',
    expectedViewer: 'dash',
    runGraphQL: async () => makeResponse({ mergeQueue: null }),
    runRestGet: async () => null,
  });
  assert.equal(noQueueObj.ok, false);
  assert.equal(noQueueObj.reason, 'branch-rules-disallowed');
  assert.equal(isPersistentAutoMergeIneligible(noQueueObj.reason), true);

  // MERGE_QUEUE_LOCKED_REF and malformed mergeQueue fail closed.
  const lockedRef = await verifyLivePrMergeTarget({
    repo: 'octo/repo',
    number: 122,
    expectedSha: SHA_A,
    expectedBase: 'main',
    expectedViewer: 'dash',
    runGraphQL: async () => makeResponse({
      baseRef: { name: 'main', branchProtectionRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [{ type: 'MERGE_QUEUE_LOCKED_REF' }] } },
    }),
    runRestGet: async () => null,
  });
  assert.equal(lockedRef.ok, false);
  assert.equal(lockedRef.reason, 'branch-rules-disallowed');

  const missingQueueField = await verifyLivePrMergeTarget({
    repo: 'octo/repo',
    number: 122,
    expectedSha: SHA_A,
    expectedBase: 'main',
    expectedViewer: 'dash',
    runGraphQL: async () => makeResponse({ mergeQueue: undefined }),
    runRestGet: async () => null,
  });
  assert.equal(missingQueueField.ok, false);
  assert.equal(missingQueueField.reason, 'verify-incomplete');
  assert.equal(isPersistentAutoMergeIneligible(missingQueueField.reason), false);
});

test('attemptAutoMerge handles Merge Queue enqueue, explicit rejection, and unknown recheck', async () => {
  const snap = makeReadySnapshot();
  const match = { scope: 'repo', entry: {} };
  const verifyTarget = async () => ({
    ok: true,
    target: { prId: 'PR1', sha: SHA_A, base: 'main', method: 'merge_queue', mode: 'merge_queue', actor: 'dash' },
  });

  // 1. Enqueued: persistBeforeWrite runs before executeEnqueue.
  const order = [];
  const enqueued = await attemptAutoMerge({
    repo: 'octo/repo',
    number: 122,
    snap,
    match,
    now: 5000,
    verifyTarget,
    persistBeforeWrite: (marker) => { order.push(['persist', marker.status, marker.method]); },
    executeEnqueue: async ({ prId, sha }) => {
      order.push(['enqueue', prId, sha]);
      return { entryId: 'MQE_9', statusCode: 200, rejected: false, error: null };
    },
    executeMerge: async () => { throw new Error('must not call direct REST merge for merge_queue'); },
  });
  assert.equal(enqueued.outcome, 'enqueued');
  assert.equal(enqueued.entryId, 'MQE_9');
  assert.deepEqual(order, [['persist', 'pending', 'merge_queue'], ['enqueue', 'PR1', SHA_A]]);
  assert.equal(hasBlockedAutoMergeAttempt({ autoMergeAttempt: { sha: SHA_A, status: 'enqueued' } }, SHA_A), true);
  assert.equal(hasBlockedAutoMergeAttempt({ autoMergeAttempt: { sha: SHA_A, status: 'enqueued' } }, SHA_B), false);

  // 2. Already enqueued during live verification does not write again.
  let persistCalls = 0;
  const already = await attemptAutoMerge({
    repo: 'octo/repo',
    number: 122,
    snap,
    match,
    now: 5500,
    verifyTarget: async () => ({ ok: false, reason: 'already-enqueued', alreadyEnqueued: true, entryId: 'MQE_OLD' }),
    persistBeforeWrite: () => { persistCalls++; },
    executeEnqueue: async () => { throw new Error('must not enqueue when already enqueued'); },
  });
  assert.equal(already.outcome, 'enqueued');
  assert.equal(already.alreadyEnqueued, true);
  assert.equal(already.entryId, 'MQE_OLD');
  assert.equal(persistCalls, 0);

  // 3. Explicit pre-execution GraphQL rejection returns rejected without recheck.
  const rejected = await attemptAutoMerge({
    repo: 'octo/repo',
    number: 122,
    snap,
    match,
    now: 6000,
    verifyTarget,
    persistBeforeWrite: () => {},
    executeEnqueue: async () => ({ enqueued: false, rejected: true, statusCode: 200, error: 'UNPROCESSABLE: expectedHeadOid mismatch' }),
    recheckMerged: async () => { throw new Error('must not recheck explicit rejection'); },
  });
  assert.equal(rejected.outcome, 'rejected');

  // 4. Ambiguous failure: recheck confirming enqueued resolves to enqueued; neither stays unknown.
  const recovered = await attemptAutoMerge({
    repo: 'octo/repo',
    number: 122,
    snap,
    match,
    now: 7000,
    verifyTarget,
    persistBeforeWrite: () => {},
    executeEnqueue: async () => ({ enqueued: false, rejected: false, statusCode: null, error: 'ETIMEDOUT' }),
    recheckMerged: async () => ({ known: true, merged: false, enqueued: true, entryId: 'MQE_REC' }),
  });
  assert.equal(recovered.outcome, 'enqueued');
  assert.equal(recovered.entryId, 'MQE_REC');

  const stillUnknown = await attemptAutoMerge({
    repo: 'octo/repo',
    number: 122,
    snap,
    match,
    now: 8000,
    verifyTarget,
    persistBeforeWrite: () => {},
    executeEnqueue: async () => ({ entryId: null, rejected: false, statusCode: null, error: 'ETIMEDOUT' }),
    recheckMerged: async () => ({ known: true, merged: false, enqueued: false }),
  });
  assert.equal(stillUnknown.outcome, 'unknown');

  // 5. parseEnqueueGraphQLResponse enforces strict 3-state semantics on GraphQL responses.
  const gqlOk = parseEnqueueGraphQLResponse(
    200,
    JSON.stringify({ data: { enqueuePullRequest: { mergeQueueEntry: { id: 'MQE_7', state: 'AWAITING_CHECKS', position: 1 } } } }),
    null,
  );
  assert.equal(gqlOk.entryId, 'MQE_7');
  assert.equal(gqlOk.rejected, false);
  assert.equal(gqlOk.error, null);

  const gqlRejected = parseEnqueueGraphQLResponse(
    200,
    JSON.stringify({ data: { enqueuePullRequest: null }, errors: [{ type: 'UNPROCESSABLE', message: 'Head changed' }] }),
    null,
  );
  assert.equal(gqlRejected.rejected, true);

  const gqlPartial = parseEnqueueGraphQLResponse(
    200,
    JSON.stringify({ data: { enqueuePullRequest: { mergeQueueEntry: { id: 'MQE_7' } } }, errors: [{ type: 'INTERNAL', message: 'timeout' }] }),
    null,
  );
  assert.equal(gqlPartial.rejected, false);
  assert.ok(gqlPartial.error);

  const gqlServerErr = parseEnqueueGraphQLResponse(502, '', 'HTTP 502');
  assert.equal(gqlServerErr.rejected, false);
  assert.equal(gqlServerErr.entryId, null);
});

test('runGate handles zero-token auto-enqueued, persistent auto-merge-ineligible, and quiet-bot auto-merge settle', async () => {
  const dir = makeTempDir();
  const fakeSnapPath = path.join(dir, 'fake-snap.mjs');
  fs.writeFileSync(fakeSnapPath, '// placeholder\n', 'utf8');
  try {
    // 1. Merge Queue auto-enqueue: zero-token skip on checks-passed, no retry on next tick,
    //    and human comments in the same round still wake the agent.
    followNode.updateAutoMergePolicyFile(
      { op: 'set-repo', repo: 'octo/mq-repo', actor: 'dash', authorizedAt: 1000 },
      dir,
    );
    const prUrl = 'https://github.com/octo/mq-repo/pull/9';
    const pendingSnap = makeReadySnapshot({
      repo: 'octo/mq-repo',
      number: 9,
      url: prUrl,
      verdict: 'WAITING_CI',
      mergeStateStatus: 'BLOCKED',
      checksSummary: {
        total: 2, totalCount: 2, passed: 1, pending: 1, failed: 0, actionRequired: 0,
        unavailable: false, truncated: false, pendingRuns: ['test'], failingRuns: [], actionRequiredRuns: [],
      },
      checks: [
        { name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', required: true },
        { name: 'test', status: 'IN_PROGRESS', conclusion: null, required: true },
      ],
    });
    const readySnap = makeReadySnapshot({ repo: 'octo/mq-repo', number: 9, url: prUrl });
    let currentSnap = pendingSnap;
    let calls = 0;
    const baseArgs = [prUrl, '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'];
    const run = (nowMs, runAutoMerge) => {
      let stdout = '';
      return runGate(baseArgs, {
        now: () => nowMs,
        runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(currentSnap), stderr: '' }),
        runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
        readTrigger: async () => null,
        runAutoMerge,
        out: (s) => { stdout += s; },
        err: () => {},
      }).then((code) => ({ code, stdout }));
    };

    // Baseline check while CI is running (skip).
    const r0 = await run(10_000, async () => { calls++; return { outcome: 'enqueued' }; });
    assert.equal(r0.code, 2);
    assert.equal(calls, 0);

    // CI finishes -> auto-enqueues silently (exit 2, reason=auto-enqueued) without waking model.
    currentSnap = readySnap;
    const r1 = await run(20_000, async ({ persistBeforeWrite }) => {
      calls++;
      persistBeforeWrite({ sha: SHA_A, status: 'pending', method: 'merge_queue', scope: 'repo', at: 20_000 });
      return { outcome: 'enqueued', sha: SHA_A, method: 'merge_queue', scope: 'repo', entryId: 'MQE_1' };
    });
    assert.equal(calls, 1);
    assert.equal(r1.code, 2);
    assert.match(r1.stdout, /reason=auto-enqueued/);
    const mqState = JSON.parse(fs.readFileSync(stateFilePath(dir, 'octo/mq-repo', 9), 'utf8'));
    assert.equal(mqState.autoMergeAttempts[SHA_A].status, 'enqueued');
    assert.equal(mqState.inFlight, true);
    assert.equal(mqState.probe, undefined);

    // Next tick on same head does NOT retry enqueue.
    currentSnap = makeReadySnapshot({
      repo: 'octo/mq-repo',
      number: 9,
      url: prUrl,
      verdict: 'WAITING_CI',
      mergeQueue: { status: 'ENQUEUED', blockers: ['merge_queue_pending'], entryState: 'AWAITING_CHECKS' },
    });
    const r2 = await run(30_000, async () => { calls++; return { outcome: 'enqueued' }; });
    assert.equal(calls, 1);
    assert.equal(r2.code, 2);

    // 2. Persistent auto-merge ineligibility wakes ONCE per head+reason and stops probe bypass.
    followNode.updateAutoMergePolicyFile(
      { op: 'set-repo', repo: 'octo/blocked-repo', actor: 'dash', authorizedAt: 1000 },
      dir,
    );
    const blockedUrl = 'https://github.com/octo/blocked-repo/pull/3';
    const blockedSnap = makeReadySnapshot({ repo: 'octo/blocked-repo', number: 3, url: blockedUrl });
    let blockedCalls = 0;
    const runBlocked = (nowMs) => {
      let stdout = '';
      return runGate([blockedUrl, '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
        now: () => nowMs,
        runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(blockedSnap), stderr: '' }),
        runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
        readTrigger: async () => null,
        runAutoMerge: async () => {
          blockedCalls++;
          return { outcome: 'not-eligible', reason: 'update-ruleset-blocked' };
        },
        out: (s) => { stdout += s; },
        err: () => {},
      }).then((code) => ({ code, stdout }));
    };

    // First look on already-READY PR wakes and reports auto-merge unavailable.
    const b1 = await runBlocked(40_000);
    assert.equal(b1.code, 0);
    assert.equal(blockedCalls, 1);
    assert.match(b1.stdout, /auto-merge unavailable \(update-ruleset-blocked\)/);
    const bState = JSON.parse(fs.readFileSync(stateFilePath(dir, 'octo/blocked-repo', 3), 'utf8'));
    assert.equal(bState.autoMergeAttempts[SHA_A].status, 'ineligible');
    assert.equal(bState.autoMergeAttempts[SHA_A].reason, 'update-ruleset-blocked');
    assert.equal(bState.watch.autoMergeNoticeKey, undefined);
    assert.ok(bState.pendingWatch.autoMergeNoticeKey);
    assert.equal(
      shouldBypassProbeForAutoMerge(bState, readAutoMergePolicy(dir), { repo: 'octo/blocked-repo', number: 3 }),
      false,
    );
    const replay = await runBlocked(45_000);
    assert.equal(replay.code, 0, 'a deferred run does not acknowledge the notice');
    assert.match(replay.stdout, /auto-merge unavailable \(update-ruleset-blocked\)/);
    await runGate([blockedUrl, '--ack', '--snapshot', fakeSnapPath, '--state-dir', dir], {
      now: () => 45_500,
      runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(blockedSnap), stderr: '' }),
      runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      readTrigger: async () => null,
      out: () => {},
      err: () => {},
    });
    const b2 = await runBlocked(50_000);
    assert.equal(b2.code, 2, 'already-notified persistent ineligibility does not re-wake every tick');
    const b3 = await runBlocked(55_000);
    assert.equal(b3.code, 2, 'a quiet observation retains the acknowledged notice');

    // 3. Quiet bot settle: an expected bot that never starts reviewing unblocks auto-merge after
    //    AUTO_MERGE_QUIET_SETTLE_MS instead of holding 20 minutes.
    followNode.updateAutoMergePolicyFile(
      { op: 'set-repo', repo: 'octo/settle-repo', actor: 'dash', authorizedAt: 1000 },
      dir,
    );
    const settleUrl = 'https://github.com/octo/settle-repo/pull/5';
    const T0 = Date.UTC(2026, 10, 28, 12, 0, 0);
    const oldReviewAt = new Date(T0 - 60 * 60_000).toISOString();
    // Seed PR state with an older head reviewed by greptile-apps and codex.
    const oldHeadSnap = makeReadySnapshot({
      repo: 'octo/settle-repo',
      number: 5,
      url: settleUrl,
      latestCommitOid: SHA_A,
      verdict: 'WAITING_CI',
      mergeStateStatus: 'BLOCKED',
      checksSummary: {
        total: 2, totalCount: 2, passed: 1, pending: 1, failed: 0, actionRequired: 0,
        unavailable: false, truncated: false, pendingRuns: ['test'], failingRuns: [], actionRequiredRuns: [],
      },
      checks: [
        { name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', required: true },
        { name: 'test', status: 'IN_PROGRESS', conclusion: null, required: true },
      ],
      reviews: [
        { id: 'rev-g', author: 'greptile-apps', authorIsBot: true, state: 'COMMENTED', body: 'ok', commitOid: SHA_A, submittedAt: oldReviewAt },
        { id: 'rev-c', author: 'chatgpt-codex-connector', authorIsBot: true, state: 'COMMENTED', body: 'ok', commitOid: SHA_A, submittedAt: oldReviewAt },
      ],
    });
    const newHeadSnap = makeReadySnapshot({
      repo: 'octo/settle-repo',
      number: 5,
      url: settleUrl,
      latestCommitOid: SHA_B,
      reviews: oldHeadSnap.reviews,
      comments: [
        {
          id: 'c-codex',
          author: 'chatgpt-codex-connector',
          authorIsBot: true,
          createdAt: new Date(T0 + 60_000).toISOString(),
          updatedAt: new Date(T0 + 60_000).toISOString(),
          body: `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${SHA_B}","has_any_findings":false,"has_unresolved_findings":false,"status":"completed"},"security_review":{"commit_sha":null,"has_any_findings":null,"has_unresolved_findings":null,"status":null}} -->`,
        },
      ],
    });
    let settleSnap = oldHeadSnap;
    let settleMergeCalls = 0;
    const runSettle = (nowMs) => {
      let stdout = '';
      return runGate([settleUrl, '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
        now: () => nowMs,
        runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(settleSnap), stderr: '' }),
        runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
        readTrigger: async () => null,
        runAutoMerge: async () => {
          settleMergeCalls++;
          return { outcome: 'merged', sha: SHA_B, method: 'squash', scope: 'repo' };
        },
        out: (s) => { stdout += s; },
        err: () => {},
      }).then((code) => ({ code, stdout }));
    };

    // Seed old head with both bots known.
    await runSettle(T0 - 10 * 60_000);
    // New head arrives at T0: Codex finished via codex-review-state:v1, greptile-apps is quiet.
    settleSnap = newHeadSnap;
    const s1 = await runSettle(T0);
    assert.equal(settleMergeCalls, 0, 'waits during the quiet settle grace window');
    assert.equal(s1.code, 2);
    assert.match(s1.stdout, /reason=settling/);

    // At T0 + AUTO_MERGE_QUIET_SETTLE_MS (4m): greptile-apps never started -> auto-merge fires!
    const s2 = await runSettle(T0 + AUTO_MERGE_QUIET_SETTLE_MS);
    assert.equal(settleMergeCalls, 1, 'auto-merges once quiet settle window elapses without waiting 20m');
    assert.equal(s2.code, 0);
    assert.match(s2.stdout, /auto-merged/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('3-way readyAction policy cascades pr > repo > global, stays fail-closed for merge, and persists silent ops', () => {
  const dir = makeTempDir('cindy-pr-ready-policy-');
  try {
    const readyPrev = { verdict: 'READY', headOid: SHA_A };
    const target = { repo: 'octo/repo', number: 12, viewer: 'dash', baseRefName: 'main' };

    // Default when empty is notify.
    assert.deepEqual(
      resolveReadyActionPolicy(readAutoMergePolicy(dir), target),
      { action: 'notify', scope: 'default', entry: null },
    );

    // silent-global persists with enabled=false so older readers fail closed and never auto-merge.
    followNode.updateAutoMergePolicyFile({ op: 'silent-global', authorizedAt: 1000 }, dir);
    let policy = readAutoMergePolicy(dir);
    assert.equal(policy.global.enabled, false);
    assert.equal(policy.global.readyAction, 'silent');
    assert.equal(resolveReadyActionPolicy(policy, target).action, 'silent');
    assert.equal(resolveReadyActionPolicy(policy, target).scope, 'global');
    assert.equal(matchAutoMergePolicy(policy, target), null);
    assert.equal(shouldBypassProbeForAutoMerge(readyPrev, policy, { repo: 'octo/repo', number: 12 }), false);

    // Repo notify (deny-repo) overrides global silent.
    followNode.updateAutoMergePolicyFile({ op: 'deny-repo', repo: 'octo/repo', authorizedAt: 2000 }, dir);
    policy = readAutoMergePolicy(dir);
    assert.equal(resolveReadyActionPolicy(policy, target).action, 'notify');
    assert.equal(resolveReadyActionPolicy(policy, target).scope, 'repo');
    assert.equal(resolveReadyActionPolicy(policy, { ...target, repo: 'octo/other' }).action, 'silent');

    // Per-PR silent (silent-pr) overrides repo notify.
    followNode.updateAutoMergePolicyFile({ op: 'silent-pr', repo: 'octo/repo', number: 12, authorizedAt: 3000 }, dir);
    policy = readAutoMergePolicy(dir);
    assert.equal(resolveReadyActionPolicy(policy, target).action, 'silent');
    assert.equal(resolveReadyActionPolicy(policy, target).scope, 'pr');
    assert.equal(resolveReadyActionPolicy(policy, { ...target, number: 13 }).action, 'notify');

    // Explicit per-PR merge that fails actor or base check fails closed to notify (never falls through to inherited silent).
    followNode.updateAutoMergePolicyFile({ op: 'silent-repo', repo: 'octo/repo', authorizedAt: 3500 }, dir);
    followNode.updateAutoMergePolicyFile(
      { op: 'set-pr', repo: 'octo/repo', number: 12, actor: 'dash', base: 'main', authorizedAt: 4000 },
      dir,
    );
    policy = readAutoMergePolicy(dir);
    assert.equal(resolveReadyActionPolicy(policy, target).action, 'merge');
    assert.equal(shouldBypassProbeForAutoMerge(readyPrev, policy, { repo: 'octo/repo', number: 12 }), true);
    assert.equal(shouldBypassProbeForAutoMerge(readyPrev, policy, { repo: 'octo/repo', number: 13 }), false);
    assert.deepEqual(resolveReadyActionPolicy(policy, { ...target, viewer: 'other' }), {
      action: 'notify', scope: 'default', entry: null, fallbackReason: 'actor-mismatch',
    });
    assert.deepEqual(resolveReadyActionPolicy(policy, { ...target, baseRefName: 'release' }), {
      action: 'notify', scope: 'default', entry: null, fallbackReason: 'base-mismatch',
    });
    assert.equal(resolveReadyActionPolicy(policy, { ...target, number: 13 }).action, 'silent');

    // Malformed entries missing explicit enabled: true must fail closed in matchAutoMergePolicy & shouldBypassProbeForAutoMerge.
    const malformedPolicy = {
      version: 1,
      prs: { 'octo/repo#12': { repo: 'octo/repo', number: 12, actor: 'dash', base: 'main' } },
      repos: { 'octo/repo': { repo: 'octo/repo', actor: 'dash' } },
    };
    assert.equal(matchAutoMergePolicy(malformedPolicy, target), null);
    assert.equal(shouldBypassProbeForAutoMerge(readyPrev, malformedPolicy, { repo: 'octo/repo', number: 12 }), false);

    // Legacy policy entries without readyAction still resolve cleanly.
    const legacyPolicy = {
      version: 1,
      global: { enabled: true, actor: 'dash', authorizedAt: 1 },
      repos: { 'octo/optout': { repo: 'octo/optout', enabled: false } },
      prs: { 'octo/repo#99': { repo: 'octo/repo', number: 99, enabled: false } },
    };
    assert.equal(resolveReadyActionPolicy(legacyPolicy, { ...target, number: 1 }).action, 'merge');
    assert.equal(resolveReadyActionPolicy(legacyPolicy, { ...target, repo: 'octo/optout' }).action, 'notify');
    assert.equal(resolveReadyActionPolicy(legacyPolicy, { ...target, number: 99 }).action, 'notify');

    // Clearing all silent entries returns canonical empty shape.
    followNode.updateAutoMergePolicyFile({ op: 'clear-pr', repo: 'octo/repo', number: 12 }, dir);
    followNode.updateAutoMergePolicyFile({ op: 'clear-repo', repo: 'octo/repo' }, dir);
    followNode.updateAutoMergePolicyFile({ op: 'clear-global' }, dir);
    assert.deepEqual(readAutoMergePolicy(dir), { version: 1, prs: {}, repos: {} });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('auto-merge blocks on unhandled human comments/replies, bot review bodies, Codex findings, and requested reviewer bots', async () => {
  const dir = makeTempDir();
  const fakeSnapPath = path.join(dir, 'fake-snap.mjs');
  fs.writeFileSync(fakeSnapPath, '// placeholder\n', 'utf8');
  try {
    // 1) Unit eligibility checks: requestedReviewerBots, Codex unresolved findings, CHANGES_REQUESTED on head, hasBlockingRemarks.
    const clean = makeReadySnapshot();
    assert.equal(isSnapshotEligibleForAutoMerge(clean, { open: false, autoMergeOpen: false }), true);
    assert.equal(isSnapshotEligibleForAutoMerge({ ...clean, requestedReviewerBots: ['copilot-pull-request-reviewer'] }, { open: false, autoMergeOpen: false }), false);
    assert.equal(isSnapshotEligibleForAutoMerge({
      ...clean,
      reviews: [{ id: 'R1', author: 'alice', authorIsBot: false, state: 'CHANGES_REQUESTED', body: 'fix', commitOid: SHA_A, submittedAt: '2026-11-28T00:01:00Z' }],
    }, { open: false, autoMergeOpen: false }), false);
    assert.equal(isSnapshotEligibleForAutoMerge({
      ...clean,
      comments: [{
        id: 'C1',
        author: 'chatgpt-codex-connector',
        authorIsBot: true,
        createdAt: '2026-11-28T00:01:00Z',
        updatedAt: '2026-11-28T00:01:00Z',
        body: `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${SHA_A}","has_any_findings":true,"has_unresolved_findings":true,"status":"completed"}} -->`,
      }],
    }, { open: false, autoMergeOpen: false }), false);
    assert.equal(isSnapshotEligibleForAutoMerge(clean, { open: false, autoMergeOpen: false }, { hasBlockingRemarks: true }), false);

    // 2) Integration in runGate: human top-level comment, human reply in resolved thread, and bot COMMENTED review body
    //    must all block auto-merge and wake the agent even when verdict === READY and open threads === 0.
    followNode.updateAutoMergePolicyFile(
      { op: 'set-repo', repo: 'octo/review-guard', actor: 'dash', authorizedAt: 1000 },
      dir,
    );
    const T0 = Date.UTC(2026, 10, 28, 12, 0, 0);
    const cases = [
      ['human top-level comment', 1, {
        comments: [{ id: 'HC1', author: 'teammate', authorIsBot: false, body: 'Hold on, please also guard the timeout path.', createdAt: new Date(T0 + 10_000).toISOString(), updatedAt: new Date(T0 + 10_000).toISOString(), url: 'https://gh/HC1' }],
      }],
      ['human reply inside already-resolved thread', 2, {
        reviewThreads: {
          totalCount: 1, activeUnresolvedCount: 0, outdatedUnresolvedCount: 0, rawUnresolvedCount: 0, truncated: false,
          nodes: [{
            id: 'T-res', isResolved: true, isOutdated: false, path: 'src/a.js',
            comments: [{ id: 'HTC1', author: 'teammate', authorIsBot: false, body: 'Wait, this still reproduces on Windows!', createdAt: new Date(T0 + 10_000).toISOString(), updatedAt: new Date(T0 + 10_000).toISOString(), url: 'https://gh/HTC1' }],
          }],
        },
      }],
      ['bot COMMENTED review body without inline threads', 3, {
        reviews: [{ id: 'BR1', author: 'coderabbitai', authorIsBot: true, state: 'COMMENTED', body: 'Potential null dereference in worker.js', commitOid: SHA_A, submittedAt: new Date(T0 + 10_000).toISOString(), updatedAt: new Date(T0 + 10_000).toISOString(), url: 'https://gh/BR1' }],
      }],
    ];
    for (const [label, num, patch] of cases) {
      const prUrl = `https://github.com/octo/review-guard/pull/${num}`;
      let mergeCalls = 0;
      let stdout = '';
      const snap = makeReadySnapshot({ repo: 'octo/review-guard', number: num, url: prUrl, ...patch });
      const code = await runGate([prUrl, '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
        now: () => T0 + 20_000,
        runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snap), stderr: '' }),
        runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
        readTrigger: async () => null,
        runAutoMerge: async () => { mergeCalls++; return { outcome: 'merged', sha: SHA_A, method: 'squash', scope: 'repo' }; },
        out: (s) => { stdout += s; },
        err: () => {},
      });
      assert.equal(mergeCalls, 0, `${label} must block auto-merge`);
      assert.equal(code, 0, `${label} must wake the agent`);
      assert.match(stdout, /events=\[.*remarks/, `${label} must report remarks`);
    }

    // 3) Clean Greptile APPROVED + greptile_summary comment on READY PR still auto-merges cleanly!
    const cleanUrl = 'https://github.com/octo/review-guard/pull/4';
    let cleanMergeCalls = 0;
    const cleanGreptileSnap = makeReadySnapshot({
      repo: 'octo/review-guard',
      number: 4,
      url: cleanUrl,
      reviews: [{
        id: 'GR1', author: 'greptile-apps', authorIsBot: true, state: 'APPROVED',
        body: '<!-- greptile-auto-approve {"codeReviewId":"1"} -->',
        commitOid: SHA_A, submittedAt: new Date(T0 + 10_000).toISOString(), updatedAt: new Date(T0 + 10_000).toISOString(),
      }],
      comments: [{
        id: 'GC1', author: 'greptile-apps', authorIsBot: true,
        body: '<!-- greptile_summary -->\nConfidence Score: 5/5',
        createdAt: new Date(T0 + 9_000).toISOString(), updatedAt: new Date(T0 + 9_000).toISOString(),
      }],
    });
    const cleanCode = await runGate([cleanUrl, '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
      now: () => T0 + 20_000,
      runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(cleanGreptileSnap), stderr: '' }),
      runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      readTrigger: async () => null,
      runAutoMerge: async () => { cleanMergeCalls++; return { outcome: 'merged', sha: SHA_A, method: 'squash', scope: 'repo' }; },
      out: () => {},
      err: () => {},
    });
    assert.equal(cleanMergeCalls, 1, 'clean Greptile APPROVED + summary still auto-merges');
    assert.equal(cleanCode, 0);

    // An author reply is delivered by author_replies, so it must not create
    // the hidden filtered-feedback marker.
    const deliveredUrl = 'https://github.com/octo/review-guard/pull/6';
    const deliveredSnap = makeReadySnapshot({
      repo: 'octo/review-guard',
      number: 6,
      url: deliveredUrl,
      author: 'pr-author',
      viewer: 'dash',
      comments: [{
        id: 'DELIVERED-AUTHOR',
        author: 'pr-author',
        authorIsBot: false,
        body: 'I addressed the feedback.',
        createdAt: new Date(T0 + 10_000).toISOString(),
        updatedAt: new Date(T0 + 10_000).toISOString(),
        url: 'https://gh/DELIVERED-AUTHOR',
      }],
    });
    const deliveredStateDir = dir;
    await runGate([
      deliveredUrl, '--rule', 'author_replies', '--snapshot', fakeSnapPath,
      '--state-dir', deliveredStateDir, '--no-pacing',
    ], {
      now: () => T0 + 30_000,
      runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(deliveredSnap), stderr: '' }),
      runProbe: async () => ({ code: 1, stdout: '', stderr: '' }),
      readTrigger: async () => null,
      runAutoMerge: async () => ({ outcome: 'not-eligible', reason: 'fixture-only' }),
      out: () => {},
      err: () => {},
    });
    const deliveredState = JSON.parse(fs.readFileSync(stateFilePath(deliveredStateDir, 'octo/review-guard', 6), 'utf8'));
    assert.equal(deliveredState.watch.autoMergeBlockedByFilteredRemarks, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('wake rules preserve auto-merge safety notices and confirm only the released feedback', async (t) => {
  const T0 = Date.UTC(2026, 10, 28, 12, 0, 0);
  function fixture(st, rule) {
    const dir = makeTempDir();
    st.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const fake = path.join(dir, 'snapshot.mjs');
    fs.writeFileSync(fake, '// fixture');
    const clean = makeReadySnapshot({ author: 'pr-author' });
    const stateFile = stateFilePath(dir, clean.repo, clean.number);
    followNode.updateAutoMergePolicyFile({ op: 'set-repo', repo: clean.repo, actor: 'dash', authorizedAt: 1000 }, dir);
    let now = T0, attempts = 0;
    let outcome = { outcome: 'rejected', sha: SHA_A, method: 'squash', scope: 'repo', reason: 'fixture-rejected' };
    const run = async (snap, ...args) => {
      let stdout = '', stderr = '';
      now += 60_000;
      const code = await runGate([
        clean.url, '--rule', rule, '--snapshot', fake, '--state-dir', dir, '--no-pacing', '--json', ...args,
      ], {
        now: () => now,
        runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snap), stderr: '' }),
        runProbe: async () => ({ code: 1, stdout: '', stderr: '' }),
        readTrigger: async () => null,
        runAutoMerge: async () => { attempts++; return outcome; },
        out: (value) => { stdout += value; },
        err: (value) => { stderr += value; },
      });
      assert.equal(stderr, '');
      return { code, ...JSON.parse(stdout) };
    };
    return { clean, run, attempts: () => attempts, state: () => JSON.parse(fs.readFileSync(stateFile, 'utf8')),
      setOutcome: (value) => { outcome = value; } };
  }
  const remark = (id, body, offset = 1000) => ({
    id, body, author: 'other-reviewer', authorIsBot: false, url: 'https://example.test/' + id,
    createdAt: new Date(T0 + offset).toISOString(), updatedAt: new Date(T0 + offset).toISOString(),
  });

  for (const rule of ['final', 'author_replies']) await t.test(rule + ' delivers filtered feedback exactly once after confirmation', async st => {
    const fx = fixture(st, rule);
    const first = remark('first', 'Please hold the merge.');
    const snap = { ...fx.clean, comments: [first] };
    assert.equal((await fx.run(snap)).reason, 'rule-filtered');
    assert.equal((await fx.run(snap, '--resume', 'Unrelated previous work')).reason, 'resumed');
    assert.deepEqual(fx.state().watch.autoMergeBlockedByFilteredRemarks, ['first']);

    const sent = await fx.run(snap);
    assert.equal(sent.code, 0);
    assert.equal(sent.reason, 'auto-merge-filtered-remarks');
    assert.match(sent.report, /Please hold the merge[.]/);
    assert.match(sent.report, /https:\/\/example[.]test\/first/);
    assert.equal(fx.attempts(), 0);
    assert.deepEqual(fx.state().pendingWatch.filteredNoticeIds, ['first']);
    assert.deepEqual(fx.state().watch.autoMergeBlockedByFilteredRemarks, ['first']);

    const later = { ...snap, comments: [first, remark('later', 'One more concern.', 180_000)] };
    const retry = await fx.run(later);
    assert.match(retry.report, /Please hold the merge[.]/);
    assert.doesNotMatch(retry.report, /One more concern/);
    assert.deepEqual(fx.state().pendingWatch.filteredNoticeIds, ['first']);
    assert.equal((await fx.run(later, ...(rule === 'final' ? ['--resume', 'Reviewed first'] : ['--ack']))).code, 0);
    assert.equal(fx.state().watch.autoMergeBlockedByFilteredRemarks, undefined);
    assert.equal((await fx.run(later)).reason, 'rule-filtered');
    assert.equal(fx.attempts(), 0);

    const second = await fx.run(later);
    assert.equal(second.reason, 'auto-merge-filtered-remarks');
    assert.match(second.report, /One more concern[.]/);
    assert.doesNotMatch(second.report, /Please hold the merge/);
    assert.equal((await fx.run(later, '--ack')).reason, 'acked');
    fx.setOutcome({ outcome: 'merged', sha: SHA_A, method: 'squash', scope: 'repo' });
    assert.equal((await fx.run(later)).reason, 'terminal');
    assert.equal(fx.attempts(), 1);
  });

  for (const rule of ['final', 'author_replies', 'custom', 'default']) await t.test(rule + ' delivers gate-owned rejection', async st => {
    const fx = fixture(st, rule);
    const first = await fx.run(fx.clean);
    assert.equal(first.code, 0);
    assert.equal(first.reason, 'auto-merge-rejected');
    assert.match(first.report, /fixture-rejected/);
    assert.equal(fx.attempts(), 1);
    const finish = rule === 'custom' ? ['--resume', 'Reviewed rejection'] : ['--ack'];
    assert.equal((await fx.run(fx.clean, ...finish)).code, 0);
    assert.equal((await fx.run(fx.clean)).code, 2);
    assert.equal(fx.attempts(), 1, 'the rejection is neither replayed nor retried after confirmation');
  });
});

test('runGate when_ready=silent absorbs pure readiness/approvals with zero model wakes while waking on failures, comments, cleanup, and terminal states', async () => {
  const dir = makeTempDir('cindy-pr-ready-silent-');
  const fakeSnapPath = path.join(dir, 'snap.mjs');
  fs.writeFileSync(fakeSnapPath, '// dummy\n', 'utf8');
  try {
    followNode.updateAutoMergePolicyFile({ op: 'silent-repo', repo: 'octo/silent-repo', authorizedAt: 1000 }, dir);
    const prUrl = 'https://github.com/octo/silent-repo/pull/7';
    const T0 = Date.UTC(2026, 10, 28, 12, 0, 0);
    let currentSnap = makeReadySnapshot({
      repo: 'octo/silent-repo',
      number: 7,
      url: prUrl,
      createdAt: new Date(T0 - 60 * 60_000).toISOString(),
    });
    let mergeCalls = 0;
    const invoke = (nowMs, extraArgs = []) => {
      let stdout = '';
      return runGate([prUrl, '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing', ...extraArgs], {
        now: () => nowMs,
        runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(currentSnap), stderr: '' }),
        runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
        readTrigger: async () => null,
        runAutoMerge: async () => {
          mergeCalls++;
          return { outcome: 'merged', sha: SHA_A, method: 'squash', scope: 'repo' };
        },
        out: (s) => { stdout += s; },
        err: () => {},
      }).then((code) => ({ code, stdout }));
    };

    // 1. Initial READY PR with checks-passed is absorbed silently (exit 2, reason=ready-silent, zero auto-merge calls).
    const r1 = await invoke(T0);
    assert.equal(r1.code, 2);
    assert.equal(mergeCalls, 0);
    assert.match(r1.stdout, /reason=ready-silent/);
    let st = JSON.parse(fs.readFileSync(stateFilePath(dir, 'octo/silent-repo', 7), 'utf8'));
    assert.equal(st.watch.passed, true);
    assert.equal(st.lastResult.readyAction, 'silent');

    // 2. Bare approval review is absorbed silently and does not consume comment wake limit.
    currentSnap = makeReadySnapshot({
      ...currentSnap,
      reviews: [
        { id: 'rev-ok', author: 'alice', authorIsBot: false, state: 'APPROVED', body: '', commitOid: SHA_A, submittedAt: new Date(T0 + 60_000).toISOString() },
      ],
    });
    const r2 = await invoke(T0 + 120_000);
    assert.equal(r2.code, 2);
    assert.match(r2.stdout, /reason=ready-silent/);
    st = JSON.parse(fs.readFileSync(stateFilePath(dir, 'octo/silent-repo', 7), 'utf8'));
    assert.equal(st.watch.wakes, 0);

    // 3. Outdated unresolved review thread cleanup still wakes once (and carries when_ready=silent guidance).
    currentSnap = makeReadySnapshot({
      ...currentSnap,
      reviewThreads: {
        ...currentSnap.reviewThreads,
        outdatedUnresolvedCount: 1,
        rawUnresolvedCount: 1,
      },
      cleanup: {
        outdatedUnresolvedThreads: [{ id: 'TH_OLD_1', path: 'src/a.js', lastAuthor: 'bot', url: 'https://github.com/octo/silent-repo/pull/7#discussion_r1' }],
      },
    });
    const rCleanup = await invoke(T0 + 180_000);
    assert.equal(rCleanup.code, 0);
    assert.match(rCleanup.stdout, /reason=outdated-thread-cleanup/);
    assert.match(rCleanup.stdout, /when_ready=silent/);

    // 4. Substantive human comment wakes normally and carries when_ready=silent.
    currentSnap = makeReadySnapshot({
      ...currentSnap,
      cleanup: { outdatedUnresolvedThreads: [] },
      comments: [
        { id: 'c-1', author: 'bob', authorIsBot: false, body: 'Please rename this variable before merging.', createdAt: new Date(T0 + 240_000).toISOString(), updatedAt: new Date(T0 + 240_000).toISOString() },
      ],
    });
    const rComment = await invoke(T0 + 300_000);
    assert.equal(rComment.code, 0);
    assert.match(rComment.stdout, /events=\[remarks\]/);
    assert.match(rComment.stdout, /when_ready=silent/);
    await invoke(T0 + 305_000, ['--ack']);

    // 5. Check failure on a new head wakes normally; --resume followed by recovery back to READY absorbs silently.
    currentSnap = makeReadySnapshot({
      repo: 'octo/silent-repo',
      number: 7,
      url: prUrl,
      latestCommitOid: SHA_B,
      verdict: 'NEEDS_WORK',
      blockers: ['ci_failing'],
      checksSummary: {
        total: 2, totalCount: 2, passed: 1, pending: 0, failed: 1, actionRequired: 0,
        unavailable: false, truncated: false, pendingRuns: [], failingRuns: ['test'], actionRequiredRuns: [],
      },
      checks: [
        { name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', required: true },
        { name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', required: true },
      ],
    });
    const rFail = await invoke(T0 + 360_000);
    assert.equal(rFail.code, 0);
    assert.match(rFail.stdout, /events=\[checks-failed\]/);
    const rResume = await invoke(T0 + 365_000, ['--resume', 'reran flaky CI']);
    assert.equal(rResume.code, 0);

    // Back to green READY on SHA_B -> absorbed silently!
    currentSnap = makeReadySnapshot({
      repo: 'octo/silent-repo',
      number: 7,
      url: prUrl,
      latestCommitOid: SHA_B,
    });
    const rRecovered = await invoke(T0 + 420_000);
    assert.equal(rRecovered.code, 2);
    assert.match(rRecovered.stdout, /reason=ready-silent/);

    // 5b. Merge conflict and draft conversion still wake under readyAction=silent.
    currentSnap = makeReadySnapshot({
      ...currentSnap,
      mergeable: false,
      mergeStateStatus: 'DIRTY',
      verdict: 'NEEDS_WORK',
      blockers: ['merge_conflict'],
    });
    const rConflict = await invoke(T0 + 440_000);
    assert.equal(rConflict.code, 0);
    assert.match(rConflict.stdout, /events=\[conflicting\]/);
    assert.match(rConflict.stdout, /when_ready=silent/);
    await invoke(T0 + 445_000, ['--resume', 'resolved conflict']);
    currentSnap = makeReadySnapshot({ ...currentSnap, mergeable: true, mergeStateStatus: 'CLEAN', verdict: 'READY', blockers: [] });
    await invoke(T0 + 450_000);

    currentSnap = makeReadySnapshot({ ...currentSnap, isDraft: true, verdict: 'DRAFT', blockers: ['draft'] });
    const rDraft = await invoke(T0 + 460_000);
    assert.equal(rDraft.code, 0);
    assert.match(rDraft.stdout, /reason=draft-entered/);
    await invoke(T0 + 465_000, ['--ack']);

    // 6. Merged terminal state STILL wakes for cleanup (without non-terminal when_ready=silent hint).
    currentSnap = makeReadySnapshot({
      ...currentSnap,
      isDraft: false,
      state: 'MERGED',
      merged: true,
      closed: true,
      verdict: 'MERGED',
      blockers: [],
    });
    const rMerged = await invoke(T0 + 480_000);
    assert.equal(rMerged.code, 0);
    assert.match(rMerged.stdout, /reason=terminal \(merged/);
    assert.doesNotMatch(rMerged.stdout, /when_ready=silent/);

    // 6b. rules-recovered on READY and due wait on READY are absorbed as ready-silent (wait cleared).
    const pr10Url = 'https://github.com/octo/silent-repo/pull/10';
    let snap10 = makeReadySnapshot({
      repo: 'octo/silent-repo',
      number: 10,
      url: pr10Url,
      verdict: 'NOT_READY',
      blockers: ['required_checks_unavailable'],
      gate: { truncated: false, requiredChecksUnavailable: true },
    });
    const run10 = (nowMs, extra = []) => {
      let stdout = '';
      return runGate([pr10Url, '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing', ...extra], {
        now: () => nowMs,
        runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snap10), stderr: '' }),
        runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
        readTrigger: async () => null,
        out: (s) => { stdout += s; },
        err: () => {},
      }).then((code) => ({ code, stdout }));
    };
    const rOutage = await run10(T0 + 490_000);
    assert.equal(rOutage.code, 0);
    // Rules recover and PR is READY -> rules-recovered absorbed silently!
    snap10 = makeReadySnapshot({ repo: 'octo/silent-repo', number: 10, url: pr10Url });
    const rRulesBack = await run10(T0 + 495_000);
    assert.equal(rRulesBack.code, 2);
    assert.match(rRulesBack.stdout, /reason=ready-silent/);

    // Due wait on a READY PR under silent is absorbed and cleared.
    const st10Path = stateFilePath(dir, 'octo/silent-repo', 10);
    const st10 = JSON.parse(fs.readFileSync(st10Path, 'utf8'));
    st10.wait = {
      kind: 'human',
      reason: 'awaiting approval',
      headSha: SHA_A,
      createdAt: T0 + 495_000,
      until: T0 + 496_000,
      checks: [],
      threads: [],
      reviewDecision: null,
      blockers: [],
      threadStates: [],
    };
    fs.writeFileSync(st10Path, JSON.stringify(st10), 'utf8');
    const rDueWait = await run10(T0 + 497_000);
    assert.equal(rDueWait.code, 2);
    assert.match(rDueWait.stdout, /reason=ready-silent/);
    const st10After = JSON.parse(fs.readFileSync(st10Path, 'utf8'));
    assert.equal(st10After.wait ?? null, null);

    // 7. Per-PR notify override (deny-pr) breaks out of repo silent and wakes on checks-passed.
    followNode.updateAutoMergePolicyFile({ op: 'deny-pr', repo: 'octo/silent-repo', number: 8, authorizedAt: 2000 }, dir);
    const pr8Url = 'https://github.com/octo/silent-repo/pull/8';
    const snap8 = makeReadySnapshot({ repo: 'octo/silent-repo', number: 8, url: pr8Url });
    let out8 = '';
    const code8 = await runGate([pr8Url, '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
      now: () => T0 + 500_000,
      runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snap8), stderr: '' }),
      runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      readTrigger: async () => null,
      out: (s) => { out8 += s; },
      err: () => {},
    });
    assert.equal(code8, 0);
    assert.match(out8, /events=\[checks-passed\]/);
    assert.doesNotMatch(out8, /when_ready=silent/);

    // 8. Bot settling runs BEFORE ready-silent absorption on a new commit, then absorbs silently once bots finish.
    const pr9Url = 'https://github.com/octo/silent-repo/pull/9';
    const oldRevAt = new Date(T0 - 60 * 60_000).toISOString();
    let snap9 = makeReadySnapshot({
      repo: 'octo/silent-repo',
      number: 9,
      url: pr9Url,
      latestCommitOid: SHA_A,
      verdict: 'WAITING_CI',
      blockers: ['pending_checks'],
      checksSummary: {
        total: 2, totalCount: 2, passed: 1, pending: 1, failed: 0, actionRequired: 0,
        unavailable: false, truncated: false, pendingRuns: ['test'], failingRuns: [], actionRequiredRuns: [],
      },
      checks: [
        { name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', required: true },
        { name: 'test', status: 'IN_PROGRESS', conclusion: null, required: true },
      ],
      reviews: [
        { id: 'rev-bot', author: 'greptile-apps', authorIsBot: true, state: 'COMMENTED', body: 'ok', commitOid: SHA_A, submittedAt: oldRevAt },
      ],
    });
    const run9 = (nowMs) => {
      let stdout = '';
      return runGate([pr9Url, '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
        now: () => nowMs,
        runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snap9), stderr: '' }),
        runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
        readTrigger: async () => null,
        out: (s) => { stdout += s; },
        err: () => {},
      }).then((code) => ({ code, stdout }));
    };
    await run9(T0 - 10 * 60_000);
    snap9 = makeReadySnapshot({
      repo: 'octo/silent-repo',
      number: 9,
      url: pr9Url,
      latestCommitOid: SHA_B,
      reviews: snap9.reviews,
    });
    const s9Wait = await run9(T0);
    assert.equal(s9Wait.code, 2);
    assert.match(s9Wait.stdout, /reason=settling/, 'bot settle window must hold before ready-silent absorbs');
    // Once the bot answers with a bare approval on SHA_B, ready-silent absorbs it cleanly.
    snap9 = makeReadySnapshot({
      ...snap9,
      reviews: [
        ...snap9.reviews,
        { id: 'rev-bot-b', author: 'greptile-apps', authorIsBot: true, state: 'APPROVED', body: '', commitOid: SHA_B, submittedAt: new Date(T0 + 60_000).toISOString() },
      ],
    });
    const s9Silent = await run9(T0 + 120_000);
    assert.equal(s9Silent.code, 2);
    assert.match(s9Silent.stdout, /reason=ready-silent/);

    // 9. WAITING_CI with mixed pending_checks + approval_required absorbs required checks-passed as ready-silent,
    //    and a new commit resets prior comment wakes cleanly.
    followNode.updateAutoMergePolicyFile({ op: 'silent-repo', repo: 'octo/silent-mixed-repo', authorizedAt: 2000 }, dir);
    const pr11Url = 'https://github.com/octo/silent-mixed-repo/pull/11';
    const snap11 = makeReadySnapshot({
      repo: 'octo/silent-mixed-repo',
      number: 11,
      url: pr11Url,
      latestCommitOid: SHA_B,
      verdict: 'WAITING_CI',
      blockers: ['pending_checks', 'approval_required'],
      checksSummary: {
        total: 2, totalCount: 2, passed: 1, pending: 1, failed: 0, actionRequired: 0,
        unavailable: false, truncated: false, pendingRuns: ['optional-scan'], failingRuns: [], actionRequiredRuns: [],
      },
      checks: [
        { name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS', required: true },
        { name: 'optional-scan', status: 'IN_PROGRESS', conclusion: null, required: false },
      ],
    });
    const st11Path = stateFilePath(dir, 'octo/silent-mixed-repo', 11);
    fs.writeFileSync(st11Path, JSON.stringify({
      version: 2,
      headOid: SHA_A,
      verdict: 'READY',
      watch: {
        headSha: SHA_A,
        failedChecks: [],
        passed: true,
        passedChecks: ['build'],
        owedChecks: [],
        remarksThrough: new Date(T0).toISOString(),
        remarkIds: [],
        conflicting: false,
        isDraft: false,
        queueProblems: [],
        wakes: 5,
        checksAwaitedSince: null,
        noChecksReminded: false,
        everHadChecks: true,
        baseSha: null,
        inventoryRecoveryOwed: false,
      },
    }), 'utf8');
    let out11 = '';
    const code11 = await runGate([pr11Url, '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
      now: () => T0 + 600_000,
      runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snap11), stderr: '' }),
      runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
      readTrigger: async () => null,
      out: (s) => { out11 += s; },
      err: () => {},
    });
    assert.equal(code11, 2);
    assert.match(out11, /reason=ready-silent/);
    const st11After = JSON.parse(fs.readFileSync(st11Path, 'utf8'));
    assert.equal(st11After.watch.wakes, 0, 'new commit resets prior wakes even when absorbed as ready-silent');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('later approval clears only the same reviewer’s change request on the same head', () => {
  const review = (author, state, second, commitOid = SHA_A) => ({
    author, state, commitOid, submittedAt: new Date(Date.UTC(2026, 11, 6, 0, 0, second)).toISOString(),
  });
  const request = review('alice', 'CHANGES_REQUESTED', 1);
  const approve = review('ALICE', 'APPROVED', 2);
  const eligible = (reviews) => isSnapshotEligibleForAutoMerge(makeReadySnapshot({ reviews }), null);
  assert.equal(eligible([request, approve]), true);
  assert.equal(eligible([approve, request]), true, 'submission time, not array order');
  assert.equal(eligible([request, review('alice', 'COMMENTED', 2)]), false);
  assert.equal(eligible([request, review('bob', 'APPROVED', 2)]), false);
  assert.equal(eligible([request, review('alice', 'APPROVED', 2, SHA_B)]), false);
  assert.equal(eligible([request, approve, review('alice', 'CHANGES_REQUESTED', 3)]), false);
});

test('a first-time check-only reviewer holds auto-merge when its check just finished', async (t) => {
  for (const observedRunning of [true, false]) {
    await t.test(observedRunning ? 'running to completed' : 'first read already completed', async (t) => {
      const dir = makeTempDir();
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const fakeSnapPath = path.join(dir, 'fake-snap.mjs');
      fs.writeFileSync(fakeSnapPath, '// placeholder\n');
      followNode.updateAutoMergePolicyFile(
        { op: 'set-repo', repo: 'octo/repo', actor: 'dash', authorizedAt: 1000 },
        dir,
      );
      const completedAt = Date.UTC(2026, 10, 28, 12, 0, 0);
      const iso = (ms) => new Date(ms).toISOString();
      const check = {
        name: 'Cursor Bugbot', appSlug: 'Cursor', appId: 123,
        headSha: SHA_A, startedAt: iso(completedAt - 60_000),
      };
      let calls = 0;
      const run = (snap, now) => runGate([
        'https://github.com/octo/repo/pull/122', '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing',
      ], {
        now: () => now,
        runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snap), stderr: '' }),
        readTrigger: async () => null,
        runAutoMerge: async () => {
          calls++;
          return { outcome: 'merged', sha: SHA_A, method: 'squash', scope: 'repo' };
        },
        out: () => {}, err: () => {},
      });
      const base = { createdAt: iso(completedAt - (observedRunning ? 120_000 : 3_600_000)) };
      if (observedRunning) {
        const ready = makeReadySnapshot();
        await run(makeReadySnapshot({
          ...base, verdict: 'WAITING_CI',
          checksSummary: { ...ready.checksSummary, pending: 1 },
          reviewerChecks: [{ ...check, status: 'IN_PROGRESS' }],
        }), completedAt - 20_000);
        assert.equal(calls, 0);
      }
      const finished = makeReadySnapshot({
        ...base, reviewerChecks: [{ ...check, status: 'COMPLETED', conclusion: 'NEUTRAL', completedAt: iso(completedAt) }],
      });
      await run(finished, completedAt + 5_000);
      assert.equal(calls, 0, 'green check does not release merge before its comments can land');
      await run(finished, completedAt + CHECK_COMPLETION_GRACE_MS);
      assert.equal(calls, 1, 'clean check-only review can merge after the grace period');
    });
  }
});

test('when_ready=silent does not absorb checks-passed when Codex has unresolved findings or a reviewer requested changes on the current head', async () => {
  const dir = makeTempDir('cindy-pr-silent-guard-');
  const fakeSnapPath = path.join(dir, 'snap.mjs');
  fs.writeFileSync(fakeSnapPath, '// dummy\n', 'utf8');
  try {
    followNode.updateAutoMergePolicyFile({ op: 'silent-repo', repo: 'octo/silent-guard', authorizedAt: 1000 }, dir);
    const T0 = Date.UTC(2026, 10, 28, 12, 0, 0);
    const cases = [
      ['codex unresolved findings', 1, {
        comments: [{
          id: 'CX1',
          author: 'chatgpt-codex-connector',
          authorIsBot: true,
          createdAt: new Date(T0 - 60_000).toISOString(),
          updatedAt: new Date(T0 - 60_000).toISOString(),
          body: `<!-- codex-review-state:v1 {"code_review":{"commit_sha":"${SHA_A}","has_any_findings":true,"has_unresolved_findings":true,"status":"completed"}} -->`,
        }],
      }],
      ['current-head CHANGES_REQUESTED', 2, {
        reviews: [{
          id: 'CR1',
          author: 'alice',
          authorIsBot: false,
          state: 'CHANGES_REQUESTED',
          body: 'Please handle null case',
          commitOid: SHA_A,
          submittedAt: new Date(T0 - 60_000).toISOString(),
          updatedAt: new Date(T0 - 60_000).toISOString(),
        }],
      }],
    ];
    for (const [label, num, patch] of cases) {
      const prUrl = `https://github.com/octo/silent-guard/pull/${num}`;
      const snap = makeReadySnapshot({
        repo: 'octo/silent-guard',
        number: num,
        url: prUrl,
        ...patch,
      });
      let out = '';
      const code = await runGate([prUrl, '--snapshot', fakeSnapPath, '--state-dir', dir, '--no-pacing'], {
        now: () => T0 + 10_000,
        runSnapshot: async () => ({ code: 0, stdout: JSON.stringify(snap), stderr: '' }),
        runProbe: async () => ({ code: 0, stdout: '{}', stderr: '' }),
        readTrigger: async () => null,
        out: (s) => { out += s; },
        err: () => {},
      });
      assert.equal(code, 0, `${label} must wake the agent instead of absorbing silently`);
      assert.doesNotMatch(out, /reason=ready-silent/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
