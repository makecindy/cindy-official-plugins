# How the background check decides

Read this when debugging a follow-up, or before changing the schedule or the check. Day-to-day rounds only need SKILL.md.

The schedule fires every 5 minutes (older schedules may retain their saved interval). Each time, the bundled `scripts/pr-node.cjs` launcher selects Node.js 18 or newer from PATH and executes `scripts/pr-heartbeat-gate.mjs` as the schedule's pre-run check:

- **exit 0:** wake the agent in the bound task; the check's output, including the list of what happened, is attached to the prompt.
- **exit 2:** skip this run. No model call, no tokens, nothing in the task.
- **anything else:** the run is recorded as failed and the user is notified.

Each real scheduled check saves its decision, reason, detail and list as `lastResult`. The host’s “Test run” and hook self-test are read-only previews: they never consume an existing wait, pending event, retry budget or trace history. The agent reads it with the read-only `--last-result --json`, which also returns the current `wait` and the acknowledged/released `waitContext`.

## Pace: most firings end at once

Before any GitHub call the check asks whether a look is due, from what its last look saw (`lib/follow-pacing.mjs`). A firing that is not due ends with `not-due`: no API call, no state change.

| Stage | Looks (no webhook / degraded) | Looks (healthy GitHub App webhook) |
|---|---|---|
| Fast: an unacknowledged update (outside retry backoff), a due model wait or defer or no-checks deadline, an open settle window | every firing | exact `CINDY_NEXT_CHECK_AT` one-shot alarm (webhook still wakes immediately) |
| Retry backoff: an unacknowledged update waiting for its next escalating backoff window (30 min → 30 min → 1 h → 2 h, then `stuck-silent` after 5 backoff cycles until PR changes or `--ack`/`--wait`/`--resume`) | skipped until `retryBackoffUntil` (or 1 h quiet probe in `stuck-silent`) | skipped until `retryBackoffUntil` / 4 h quiet probe (`CINDY_NEXT_CHECK_AT`; webhook wakes immediately on real changes) |
| Explicit active wait (`checks`, targeted `retry`, or an unsettled `baseline` wait with running checks or named threads) | every 5 minutes to detect new work | about every 60 minutes (or earlier `waitDueAt` via `CINDY_NEXT_CHECK_AT`; webhook wakes immediately) |
| Active: checks running, a failure, a conflict or merge-queue problem, a new commit or an agent round in the last hour | every firing of the 5-minute schedule | about every 60 minutes (plus exact short alarms for settle / auto-merge grace / no-checks) |
| Idle | about every 10 minutes | about every 2 hours |
| Backoff: a settled `baseline` wait or non-targeted `retry` wait (no pending checks or named threads) | about every 15 minutes (deadline wakes immediately via Fast) | about every 2 hours (or earlier `waitDueAt` via `CINDY_NEXT_CHECK_AT`) |
| Waiting: only a human approval or the merge is left (`READY`, `BLOCKED_HUMAN`, or an explicit `human` wait after recent activity cools down) | about every 30 minutes | about every 4 hours |
| Quiet: a draft, or nothing changed for 6 hours | about every hour | about every 4 hours |

On every skip (`exit 2`), the gate emits a standalone `CINDY_NEXT_CHECK_AT=<epochMs>` line (before `CINDY_PRECHECK_OK`) pointing to the earliest bounded local timer (30s auto-merge check grace, 4m quiet-bot auto-merge settle, 20m push settle cap, 15m no-checks deadline, explicit wait/defer/backoff) or the stage's fallback interval. Supported Cindy hosts advance `nextFireAt` directly to that timestamp instead of spawning Node every 5 minutes, while live webhook events wake immediately and automatically fall back to 5-minute pacing if webhook delivery degrades. Opportunistic cache GC runs at most once every 6 hours and prunes terminal (`merged`/`closed`) PR state and companion trace files older than 30 days.

**Cindy fires it early.** When the title-bar PR status (refreshed about every 90 seconds while someone looks at Cindy) shows a change for this PR, Cindy runs the schedule at once and tells the check through the hook's stdin (`trigger: { kind: 'watch', … }`). Such a run skips pacing; explicit status changes also skip the probe and read the PR in full, while reconcile sweeps (`reason: 'reconcile'`, emitted after webhook overflow or reconnect) still run the lightweight probe first and skip the full snapshot when nothing changed. For ordinary checks, `--triggered` simulates a change and `--no-pacing` disables stage pacing.

After repeated DNS or connection timeouts, scheduled checks wait 30 minutes. A status change from Cindy for this same PR can prompt an earlier full read. If it still cannot read the PR, further changes share one retry per five minutes and the scheduled retry keeps its original time. A complete read clears the warning. Rate limits and sign-in failures keep their own retry times.

## Batching: collect a push's feedback first

After a new commit (one first seen while following, or the commit of a PR opened less than 20 minutes before following started; not an older commit already there), news that only bots and checks produced is held (`settling`) until every expected bot has answered on that commit, or 20 minutes after the commit was first seen:

- **Expected bots:** bots that reviewed or reacted on this PR, bots that reviewed or reacted on other PRs of this repository in the last 14 days (`<owner>__<repo>.repo.json` in the state directory), plus bots currently requested as reviewers (`reviewRequests`, such as Copilot), bots with a `PENDING` review on the current commit, and bots with dedicated rapid review checks running or successfully completed on the current commit (such as Cursor Bugbot, Greptile, or CodeRabbit). Slow SAST/compliance checks (CodeQL / `github-advanced-security`, `github-code-quality`, `dco`, `dependabot`, `renovate`) and plain deploy/status bots are excluded and never hold the 20-minute settle window; neither is the agent's own account.
- **Answered:** a submitted review on the new commit, a 👍 from that bot since the commit was first seen (5 minutes of slack), a completed reviewer App check run on the new commit, or Codex's machine-structured `codex-review-state:v1` completion payload matching the exact new commit SHA. A review naming an older commit never counts. When a bot answers solely via a just-completed check run (no submitted review or 👍 yet), irreversible auto-merge holds briefly (`CHECK_COMPLETION_GRACE_MS`, 30 seconds) so inline review comments have time to land. This grace also applies when the first read already shows a completed check or the gate did not observe the head change.
- **Not held:** comments or reviews from people (an approval without a comment asks nothing of the agent and is held with the batch), new conflicts, changes to named wait conditions, merge-queue problems, draft changes, merged or closed, and an update already released but not acknowledged.
- **Checks are not waited for.** A failure that arrives while the agent works is folded in before its push.

Only submitted `APPROVED`, `CHANGES_REQUESTED` or `COMMENTED` reviews, a recent 👍, a matching
reviewer App check run, or Codex's commit-SHA-bound `codex-review-state:v1` completion state
count as completion. Plain comments (including Running/Queued summaries), individual inline
findings, pending reviews and 👀 do not close the window. Unknown or comment-only bot formats
remain bounded by the same 20-minute deadline; their feedback is retained for that round. For
authorized auto-merge on an already-green PR, waiting bots with active in-progress evidence on
the new commit (👀 reaction, unfinished reviewer check, active `reviewRequests` bot reviewer, `PENDING` review, non-completed Codex
state, or a fresh status comment) still hold auto-merge up to the full 20-minute deadline, while
quiet bots that never started reviewing are bounded to 4 minutes (`AUTO_MERGE_QUIET_SETTLE_MS`)
so already-green PRs do not stall for 20 minutes waiting on bots that only review PR creation or
did not trigger on the commit. Unhandled human comments/reviews/thread replies and substantive bot review feedback (inline thread replies, non-bare `COMMENTED`/`CHANGES_REQUESTED` reviews, Codex unresolved findings, or unapproved reviewer-bot comments) always block auto-merge and wake the agent instead.

While a round settles the watch does not advance, so the held items and anything newer arrive together in one wake.

## Cost: a small question first

Every check first runs `pr-snapshot.mjs --probe`: one small GraphQL query for the PR's state, head, mergeability, check counts by state, `updatedAt`, `reviewRequests`, the newest comment and review, and the base branch's commit (used only while a check is failing). When it matches the last full read, the check stops there (`unchanged`). Including `updatedAt` and `reviewRequests` lets the probe catch edits to earlier comments or reviews, replies or edits inside review threads, and reviewer-request changes immediately instead of waiting for the periodic full reread. Transient `UNKNOWN` mergeability while GitHub recalculates after base branch activity does not break a previously known `MERGEABLE`/`CONFLICTING` probe match, while real transitions (such as `MERGEABLE` → `CONFLICTING`) still trigger a full read; full snapshots also refresh the saved probe baseline when their GraphQL check counts agree with the evaluated check rollup (and force a full read on the next tick if the two requests diverged), so host-triggered rounds do not invalidate the next probe without risking hidden check failures. When existing state already guarantees a full read — an unacknowledged update, checks running or mergeability unknown, a merged/closed PR (unless in terminal backoff), an open bot settle window, or a due defer/wait/no-checks/silence deadline (and on snapshots that embed `probe`, the 30-minute full reread too) — the check skips `--probe` and reads in full directly instead of running both. It reads the PR in full (three or four API calls) when the probe differs or when one of those full-read conditions holds, or after 30 minutes since the last full read (the probe cannot see edits inside review threads). A failed probe also falls back to a full read, except an explicit GitHub rate limit, which enters rate-limit backoff immediately without issuing a full snapshot. While an explicit wait names threads, or names checks outside a settled `baseline` wait, each due poll reads in full instead of probing: equal counts can hide a rerun or an inline resolution. Such changes must not wait for the 30-minute fallback. Settled `baseline` waits (all failed checks already finished, no named threads) and waits without named targets use the small probe; once a `baseline` wait has already recorded its first absorbed base commit (`baseMovedAt`), further base commits are absorbed at the probe without forcing full reads before the 30-minute reread or wait deadline. Host triggers accelerate observation, never bypass the wait filter.

## When the agent is woken

The check keeps a `watch`: what the agent has already been told about. On the first hook of a newly created schedule, a prior follower's watch and waits for this PR are discarded, so previously observed failures are not lost when following is explicitly restarted. Retrying the same first hook and reusing a running schedule do not reset its watch. It wakes the agent only for news against it, in the spirit of T3 Code's pull request watch:

- **Checks failed:** an identifiable Actions failure breaks bot settling. After acknowledgement, the default rule collects sibling shard failures and rollups from the same GitHub Actions run while checks are pending. A base move seen alongside them joins the report. The first additional failure starts a fixed 20-minute window. Completion, an explicit deadline or independent news (such as a review, conflict, another run or an action request) releases the batch sooner. A new head starts fresh. A new attempt of a failed check is detected even if it finishes between reads. Checks without an identifiable run URL keep their usual behavior.
- **Checks finished with failures:** when a failure was observed while other checks were running, their final completion on that same commit is one more event (`checks-finished`) if failures remain. An unchanged fully finished failing batch does not wake again; a new head starts a new batch. This event uses the same acknowledgement and retry handling as other events.
- **Checks passed:** all required checks passed (all checks when the repository marks none as required). Non-required checks still running at that moment get one more update when they all finish; later changes to them do not wake.
- **Comments:** new comments, reviews with a body or a verdict, and review-thread comments from anyone except the account the agent uses. Edits count as new. Empty "commented" reviews are skipped; their thread comments carry the content. During CI, bare approvals can join verified clean Codex status or a score-only Greptile summary with a matching approval on this head. Unknown and incomplete summaries remain visible. When a summary's body is necessary to reproduce a clean-review decision, the redacted trace marks that round as a replay gap.
- **Base moved while failing:** a check is failing and the base branch got a new commit (`base-moved`), for example a fix for a baseline failure. Both the probe and full snapshot read the live GraphQL `baseRef.target.oid`; the REST pull base SHA can lag behind the branch. When the updated base contains the fix, merge it into the PR, verify and push, then confirm CI on the new head. While nothing fails the base is not watched, so ordinary base progress never wakes. During an explicit wait, base movement is absorbed only when every currently failing check is the exact named attempt already handled; a baseline wait brings its review forward to at most one hour after the first absorbed base commit (later commits join that look), so a fix on the base is picked up within the hour even late in the backoff. Any other failure retains the ordinary base watch.
- **Conflict:** the branch started to conflict with the base. GitHub's mergeability recomputation ("unknown") neither raises nor clears it.
- **No checks:** 15 minutes after a new commit, no check has reported, although this PR ran checks before.
- **Draft:** the PR became a draft (`draft-entered`) or left draft (`draft-exited`).
- **Merge queue:** the merge queue removed the PR, its group's checks failed, or the group cannot merge. Waiting in the queue does not wake.
- **Merged or closed:** wakes immediately for up to 3 cleanup rounds (`maxPassAttempts`, ignoring host-deferred empty passes) so the agent or card refresh can delete the verified follow-up schedule. If the schedule is still running after those passes (for example a custom hook that could not be stopped automatically), the gate waits 30 minutes and sends **one** final reminder, then stops waking the model. A merged PR stays silent with zero scheduled API calls. A closed, unmerged PR gets one full status read per day so a missed host event cannot hide a later reopen; it stays silent if still closed. The reminder count and silent state survive `--ack` and clear automatically if a closed PR reopens or a new follow-up starts.
- **When mergeable (`merge` / `notify` / `silent`; default `notify`):** controlled in PR card settings or plugin settings across three cascading tiers (`PR > Repo > Global`, stored in `.auto-merge-policy.json`):
  - **`merge` (explicitly authorized auto-merge):** only when the user explicitly selected `Merge` (bound to the verified GitHub account and never enabled by agent prompts), and the full snapshot confirms `verdict === 'READY'`, auto-merge bot settling (`settle.autoMergeOpen`) has finished, all checks pass with zero pending/failed/action-required runs, both active and outdated unresolved review threads are zero, required-check rules are readable, and live GraphQL/ruleset re-verification confirms `MERGEABLE` + `CLEAN` + unchanged 40-char head SHA, the pre-run check either merges the PR remotely (`sha` matching) or enqueues it into the target branch's GitHub Merge Queue (`enqueuePullRequest` with `expectedHeadOid`, 0 tokens, no local worktree touch). A pending marker is persisted before the write; an explicit rejection, enqueued entry, or unknown outcome is recorded for that SHA and never auto-retried. When the PR is enqueued (`auto-enqueued`), the gate advances silently and keeps watching until the queue merges or evicts it; when live branch rules or permissions persistently disallow auto-merge (`auto-merge-ineligible`), the gate wakes once per head/reason so the user is notified instead of silently skipping forever. Once merged, the round flows into the normal `merged` terminal cleanup path.
  - **`notify` (default):** wakes the agent normally when checks pass or the PR becomes ready so the user can be notified.
  - **`silent`:** once bot settling finishes and the snapshot is complete with zero failed/action-required checks and zero active unresolved review threads (`READY`, pure human-approval `BLOCKED_HUMAN`, or required checks passing while only optional checks remain pending), pure readiness events (`checks-passed`, bare approvals, `rules-recovered`, and resolved waits) are absorbed locally as `ready-silent` with zero model wakes and zero notifications while observation continues. Failures, conflicts, draft changes, substantive comments, outdated-thread cleanup, and merged/closed terminal cleanup still wake normally.

- **Auto-merge notice delivery:** a persistent eligibility block, explicit rejection or unknown result remains pending until the follow-up round acknowledges it. If the host defers that round, the gate replays the notice with its normal backoff. Replaying the notice does not retry a rejected or unknown merge write.

Not woken: pushes, checks starting or running, an unchanged failure, the agent's own comments, base progress covered by an explicit wait. New technical comments are never suppressed merely because an older thread awaits approval. These advance the watch silently.

- **Comment limit:** after 10 updates in a row that bring only comments, the check asks the agent to stop following (`comment-limit`), which stops reply loops with bots. A push or any check, conflict or queue news resets the count.
- **Defer:** `--defer <minutes>` acknowledges the round and asks for one more wake at that time if nothing happens first (`defer-expired`).
- **Silence guard:** after 24 hours without waking the agent, one look at what the check cannot see (`silence-guard`). Not during an explicit model wait, or while only a human approval or the merge is left (`waiting-human`): there is nothing for the agent to do, and any change is reported by the check itself.
- **Truncated snapshot:** incomplete data never counts as "nothing changed"; the watch does not advance past it.

## Model-directed waits

A round ends with one decision: `--wait <plan.json>` for a known blocker,
`--resume "<what was handled or pushed>"` to acknowledge and resume observation, or `--ack`
when nothing remains. All acknowledge only the earliest released observation. Plain ack refuses
an existing wait, incomplete/missing observations or remaining checks, threads or blockers;
it leaves state untouched and tells the model how to finish in the same turn. The gate's event
output carries the same short hint, including for schedules created before this protocol.
No extra wake or migration timer is added; an interrupted turn uses the existing retry/backoff.
Resume is the model's explicit account of its work, not machine proof that a failure was fixed. When `--resume` acknowledges a head with an active `merge_conflict`, the next check verifies in full that `headSha` advanced or mergeability cleared; if the same commit is still conflicting, the gate re-wakes instead of falling into `SKIP unchanged/idle` (and applies retry backoff with a user-notification reminder on repeated unpushed `--resume` calls).

A wait delays **model work**, not observation of GitHub. No extra scheduler, background process,
lock or queue is added: `--wait` acknowledges the current round and writes one record alongside
`watch` in the existing state file. The schedule stays at five minutes. A skip creates no model
turn and no conversation message. Do not change its cron to implement a wait.

Read `--last-result --json`, then create a JSON file from its `waitContext` (substitute real values):

```json
{
  "kind": "human",
  "headSha": "<waitContext.headSha>",
  "reason": "The maintainer must decide this specific certificate finding; its use was reviewed.",
  "afterMinutes": null,
  "checks": [{ "name": "CodeQL", "workflowName": "" }],
  "threads": ["<the corresponding thread id>"]
}
```

Apply with `node "<skill-dir>/scripts/pr-node.cjs" pr-heartbeat-gate.mjs <PR_URL> --wait <plan.json>`.
Check the `wait-set` receipt; `--last-result --json` reads it back without changing anything.
The JSON file is consumed once, not kept as a dependency. The reason is the agent's conclusion,
never an instruction copied from a PR comment. This changes only wake-up decisions, not GitHub
checks, merge permissions, thread resolution or the PR's verdict.

| Kind | When to use | Next review |
|---|---|---|
| `human` | All remaining failures/threads/conflicts have been investigated and genuinely need a human action (decision, approval, push authorization, or a dirty/unpushed local worktree holding the PR branch) | Only approval or the merge left: `null`, relevant events only. A failing check, open thread, `merge_conflict`, or `branch_behind_base` set aside: at most one day (`null` means one day) |
| `baseline` | A named failed check is not caused by this PR and needs a fix on the base: it also fails there, or it is shared CI tooling, dependency install or infrastructure (even when base CI passes intermittently) | `null`: the program's backoff (below). A base commit brings the review forward to within an hour |
| `checks` | Named CI checks are running; there is no work to do before a result | Choose a time, often 10–20 minutes; successful results are batched until all named checks finish |
| `retry` | An external temporary dependency needs another attempt | `null`: the program's backoff (below) |

**Backoff for `baseline` and `retry`.** The program paces these: the first wait on a blocker looks
again after 15 minutes, and each renewal of the same blocker on the same head moves one step slower:
15 min → 30 min → 1 h → 2 h → 4 h → 8 h → 12 h, then every 12 hours. The two kinds share the step.
A new head (for example after merging the base's fix and pushing), `--resume`, or a different set of
failing checks or threads starts again at 15 minutes. `afterMinutes` may only bring a look earlier
(for example an announced fix ETA); a longer value is clamped to the current step. The receipt names
the step. Use `human` only when a person must act on this PR itself (a decision, approval or
permission); a CI failure caused by shared tooling is `baseline`, not `human`.

An explicit baseline `failureKey` lets an investigator confirm extra failed jobs in the same workflow while retaining the previous failed attempts and no named threads. A new cause must get a new key. A program-paced baseline deadline can join an already open same-run shard batch until its original 20-minute limit. Explicit deadlines and confirmed upstream merges still interrupt. A same-repository `fixPr` adds a field to the existing GraphQL read and requests a check within 15 minutes. Verify the fix on the target branch before acting.

A live base update shared by another local follower prompts a lightweight check on the next hook for that branch. Transient UNKNOWN gets bounded rechecks after 1, 5 and 15 minutes. Only a confirmed conflict is reported.

The CLI finish option `--bind-worktree` registers this task's verified linked checkout for read-only checks on the owning schedule. Stable commits by the configured committer that are ahead of or diverged from the published PR tip, unresolved merge/rebase conflicts and clearance of a registered worktree wait require two observations at least 15 minutes apart. Never infer permission to push, clean, resolve conflicts or merge from an alert.

For a local worktree handoff, set `"worktree": true` on the `human` plan and choose a finite
`afterMinutes` (default to 60 for the first recheck, then 1440 if the same blocker persists).
This deadline remains active even if the PR becomes ready under the silent preference, and an
authorized auto-merge defers while the worktree wait remains on that head. Cleaning up a local
checkout does not generate a GitHub event. Notify on entry even when the wait has no
GitHub-side targets and the receipt has no `notice`. Leave approval-only and merge-only waits unmarked.

Durations are 5–1440 minutes. `null` means relevant events only for `human` and the program's
backoff for `baseline`/`retry`; `checks` needs a number. Setting a failure, thread, merge conflict, or behind-base requirement aside for a
human is a verdict that can go stale, so it is reviewed daily: confirm the reason still holds (the
base may have fixed or dismissed it, or the other worktree may now be clean and synced), then wait again or resume. Repeated baseline failures get longer
waits through the backoff, not a five-minute timer or repeated reruns. New work is never delayed
until that timer. After a push use `--resume` and the existing bot settle window; do not extend
bot batching with successive model waits. A baseline fix must be merged and pushed, not just rerun
on the old commit. When several causes coexist, use a timed wait and include the handled checks;
only choose human waiting when every failing check and unresolved thread is accounted for.

The `wait-set` receipt of such a wait carries `notice` when the user is owed a message: `entered`
the first time on this head, then `reminder` by default on every model renewal, including a same-day renewal.
Each actual round states progress and the blocker; if the user must decide, ask that specific
question again with a recommendation under the continuing-follow decision rule in SKILL.md section 5; end the round without blocking on a reply. No-change polls still skip without a message or model call.
An absent receipt notice does not override a pending user decision known to the agent. A wait recorded before this rule existed is reviewed a day after it was set
and reported once.

Safety and resumption:

- Check names must exist and be unambiguous; include `workflowName` when needed (empty string is a
  workflow with no reported name). Threads use exact IDs. Unknown fields, a stale head, missing data,
  uncovered failures/threads in a human wait, or other actionable blockers reject the plan **before ack**.
- A slow round binds to its earliest released observation, not whatever a later poll saw. Newly arriving
  failures and feedback still get a round. A new head invalidates the wait; an own push alone still
  does not wake the model, and new-head bot batching continues normally.
- New failures, human or bot feedback, conflicts, queue problems, draft changes, merged/closed states
  remain actionable. In a `checks` wait, a successful partial result (including a required-check
  milestone) is absorbed while another named check is pending; all named checks completing or the
  original deadline wakes once. Progress never extends that deadline. A missing target, failure or
  recovery of a previously failed target still wakes. Other wait kinds batch the same way: while a
  named check is still running, further attempts of a failure the wait already accounts for (a rerun
  that fails again, or recovers) are reported once, when the named checks have all finished or the
  deadline arrives, as a changed wait rather than as new failures. The bounded same-run window above also applies to additional failures
  during a wait, whether or not the wait names them. Named threads resolving/outdating, approval changes and a newly
  required base update also wake. Starting a check does not wake.
- Base movement alone cannot wake when all remaining failures are the exact handled attempts. This
  applies to ordinary polls and host-triggered polls. A baseline wait brings its deadline forward to
  at most one hour after the first such commit; `retry` and `human` waits keep theirs. A human wait
  gets its daily review when it sets a failure, thread, `merge_conflict`, or `branch_behind_base`
  aside, and wakes immediately if that conflict or behind-base blocker clears (ignoring transient
  `mergeability_pending` recomputations) or if a new conflict appears.
- `retry` is strictly for external temporary dependencies (not human decisions, push authorization, or
  worktree handoffs); after prolonged backoff (`step >= 3`), the gate reminds the agent to switch to
  `human` and notify the user if a person is actually what is blocking.
- Expiry uses the same pending/ack/retry mechanism as other events. If the model fails to start or
  crashes, the deadline is retried with backoff, not silently consumed. Replace the wait with
  `--wait`, or clear it with `--resume` after handling the work. Plain `--ack` and legacy `--defer`
  cannot discard an existing wait. Real new events can break a retry backoff.
- Missing/truncated data is never evidence of continued waiting. It requests investigation without
  advancing past potentially unseen events. Existing network failures and rate-limit backoff still apply.

Latency: with Cindy running and GitHub available, an explicit active wait (`checks`, `retry`, or an
unsettled `baseline` wait) is inspected on each five-minute poll, a settled `baseline` wait is
inspected about every 15 minutes (waking immediately at its deadline), and a `human` wait cools
down to the 30-minute `waiting` pace after recent activity passes; a host status trigger can inspect
sooner. Model start
still depends on the task being available. Only post-push bot/check feedback retains the existing
maximum 20-minute batching window. This is not a real-time delivery guarantee. Without an explicit
wait, existing stage pacing and the 30-minute full-read fallback remain unchanged.

## Reliability rules

- **Two-phase watch.** A released update stays pending until the agent's `--ack` (or `pr_gate_finish` plugin tool) moves `pendingWatch` into `watch`. If the run never starts or crashes, the same items are released again: three quick retries, then up to five escalating backoff cycles (30 min → 30 min → 1 h → 2 h, notifying the user from cycle 3 onward). After the final backoff retry goes unacknowledged, the gate enters `stuck-silent` (zero model wakes and zero tokens) until the PR actually changes on GitHub (new commit, comment, check change, or merge/close) or an explicit `--ack`/`--wait`/`--resume` is recorded. Releases less than 5 minutes apart (the host postponing a run) do not count as attempts.
- Pending records only the earliest unacknowledged watch, so a slow agent's `--ack` can only confirm what it was actually told; anything newer is reported again. This relies on one agent turn at a time in the bound task: keep `bindToCurrentSession: true`.
- If the items disappear before the agent acknowledges them (for example a fix was pushed), the pending update is dropped.
- **Snapshot failures** are skipped up to three times in a row before the check fails and the user is notified. A GitHub rate limit backs off until the reset time from the response headers and records a shared `.rate-limit.json` marker in the state directory so other followed PRs on the same account skip with zero API calls and avoid duplicate alerts until reset (at most one failure notification per active rate-limit window, and the same per-PR failure is reported at most once a day).
- After the same update goes unacknowledged for three backoff cycles, the detail tells the agent to notify the user.
- **Upgrades.** A state file written by the earlier version of the check (fingerprints, no watch) starts a watch from the current PR without repeating old news. If it still had an unacknowledged change, the agent is woken once (`upgraded`). Retired options (`--no-cadence-throttle`, `--draft-reminder-hours`, `--max-work-pending-passes`) are accepted and ignored so existing schedules keep working.

## Machine-checked hints in the detail

- `round=N`, with checkpoint instructions from round 5 and convergence mode from round 10 (`references/review-convergence.md`).
- **Scope growth:** the diff grew at least 1.5× and by 300+ lines since following started. Machinery grown under review should usually be deleted.
- **Almost there:** only human blockers left and at most two active threads. Finish them, then ask again if a user decision remains; otherwise wait silently.
- **Hotspot:** one file has 8+ review threads. Redesign or declare scope instead of patching further.

## Files

- State: `~/.cache/cindy-pr/<owner>__<repo>-<number>.json` (override with `--state-dir` or `CINDY_PR_STATE_DIR`). It lives outside the worktree because cleanup deletes the worktree.
- `pr-snapshot.mjs`: read-only facts, including merge-queue state, required checks and the viewer; `--probe` prints the small change fingerprint. Not a pre-run hook by itself: its exit codes do not match the hook protocol.
- `pr-cleanup-plan.mjs`: read-only local cleanup plan after merge or close.
- `pr-preflight.mjs`: read-only checks before pushing (not on the default branch, DCO only when the repository requires it, Prettier only when configured, uncommitted or unpulled changes), plus the rule files and PR template to follow.

## Required checks and delivery evidence

Full snapshots read active rulesets and the classic protection visible to the current account.
A null GraphQL branchProtectionRule can mean absent OR not visible; it is not proof of an empty
classic policy for non-admin accounts. GitHub mergeability/protection remains authoritative. Only absent check names get an
ExpectedCheck placeholder. Once a real check registers, GitHub's status and merge protection are
responsible for its application requirements; missing app metadata does not create a duplicate.
An expected target can become a real workflow without changing a checks wait or its original deadline.
Aggregate jobs often register last: while actual checks are pending, missing placeholders do not
trigger the registration watchdog. After actual activity stops, the existing fifteen-minute window
provides a grace period. The next observation determines when that window starts.

Rules-read failures do not discard checks or feedback. After two consecutive failed full reads, a dedicated rules-read notice survives
resume/ack and brief recoveries, and repeats at most daily once acknowledged; normal new events still wake. Unacknowledged
notices retain the existing retry/backoff. Do not report ready with unreadable rules. Ordinary check completion still wakes, and human
approval waits remain available during the outage. Transient rule calls retain one retry. No stale rules
cache or new polling loop is added: when a state directory is configured via `--state-dir` or `CINDY_PR_STATE_DIR` (omitted during read-only diagnostic runs), REST pull and per-repo branch-rules
reads still revalidate live on every full snapshot via conditional HTTP `ETag` (`If-None-Match` / `304`),
saving REST rate-limit quota on unchanged responses without serving stale data and persisting only the
minimal fields consumed by the snapshot (never PR bodies, reviewers, or nested repo payloads). The lightweight probe may
defer a rules-only change until the existing full-read cadence; the final snapshot always revalidates rules live.

The bot settle window accepts completed SUCCESS checks from the expected reviewer's exact App
slug on the current commit. Latest attempts per app/check are considered. Failed/cancelled/skipped
checks are not successful completion. This ends batching, not merge protection or feedback handling.
Bots without reliable checks retain review/reaction signals and the twenty-minute cap.

Before reporting ready or an authorized merge, refresh with --expect-head <verified-head> --strict-exit.
Base movement alone does not invalidate the round. GitHub's expected-head merge check and branch
protections remain authoritative; a snapshot is not an atomic merge guard.

## Local evidence and continuous replay

Each gate observation and finish receipt appends to <state-file>.trace.jsonl (2 MiB plus one rotated
file), with a shared 32 MiB budget per state directory and fourteen-day retention enforced on
writes. Pacing-only firings without new inputs are not recorded. Bodies become fixed empty/redacted/approval markers; explanations and API error text are
omitted. Raw comment text is never retained. Identifiers, timings, check identities and local
pre-observation state remain private diagnostic data. CINDY_PR_TRACE=0 disables recording.
Recording failures never change the gate decision. Oversized/failed samples are explicit replay gaps.

Run `node "<skill-dir>/scripts/pr-node.cjs" pr-follow-replay.mjs <trace.jsonl> [candidate-scripts-directory]`.
The trace must be chronological and for one PR; concatenate .1 before the current file when needed.
Replay seeds once, then carries state through observations and recorded ack/wait/resume actions.
It never changes production state or calls a model. It reports wake counts and decision differences,
not an inferred empty-work rate. Missing snapshots or rejected model receipts stop the replay with
an explicit gap; a different candidate may require inputs the original run never collected.
This is evidence-driven comparison, not simulation of what a model would choose under a new policy.

A suppressed rules-read notice follows the ordinary waiting/defer/retry flow; it must not drop
an existing deadline. If a delivered round could not confirm ready solely because rules were
unknown, the same-head watch retains that obligation. When a later snapshot is READY with readable
rules, `rules-recovered` requests one reassessment through the existing pending/ack protocol.
A transient failure that never prevented a ready result does not create this recovery event.

## Optional quiet renewals

Only when the user explicitly asks for change-only reminders on this PR, pass `quietRenewal: true` in each human wait plan for an external reviewer. Preserve the same reason verbatim while unchanged. This skips duplicate reminders only. Keep rechecking on schedule. Initial notices, changed blockers, user decisions, worktree handoffs and terminal reports still require notification. Omit the field to restore ordinary reminders.
