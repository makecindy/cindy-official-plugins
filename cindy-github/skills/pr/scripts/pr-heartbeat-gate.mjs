#!/usr/bin/env node
/**
 * PR 心跳前置检查脚本(Cindy 自动化任务的 preRunHook gate)
 *
 * 只有 PR 上出现需要 AI 处理的新情况(事件)时才放行,并把「发生了什么」附在输出里;否则零
 * token 跳过本轮,绑定会话也不会被空转轮次污染。事件规则参考 T3 Code 的 PR watch:
 *   - 某个检查新失败了(同一个 head 上按名字只报一次);
 *   - 必需检查全部通过(没有必需检查时看全部),仍在跑的其它检查结束时再报一次;
 *   - 别人的新评论或 review(自己账号的不算);
 *   - 分支开始与 base 冲突;新 head 迟迟没有任何检查;
 *   - 草稿转换、合并队列出问题;合并或关闭(每轮放行,直到收口)。
 * 推送本身、检查在跑、失败一直没变,都不唤起。连续 10 次只有评论的唤起后要求停止跟进,
 * 防止与机器人来回回复。
 *
 * 退出码严格遵循宿主 preRunHook 协议:
 *   0  = 放行本轮(唤起 agent)
 *   2  = 跳过本轮(不建/不碰会话、不通知、照常重排下一次触发)
 *   其它 = fail-closed(阻止本轮并记 failed + 通知,让用户看见跟进坏了)
 *
 * 为什么必须包一层,不能直接把 pr-snapshot.mjs 填进 preRunHook.command:
 * pr-snapshot.mjs 查询失败时自己 exit 2,而 exit 2 在 preRunHook 协议里是「静默跳过」——
 * gh 掉线 / auth 过期 / rate limit 会被翻译成「本轮无事」,心跳就此无声死掉。本脚本把快照
 * 失败先容忍几轮瞬时抖动,连续失败到阈值才非零退出暴露出来。
 *
 * 状态文件刻意落在 worktree 之外(默认 ~/.cache/cindy-pr/):PR 心跳绑定的是被审查仓库的
 * worktree,收口时会被删掉。
 *
 * 状态是**两段式**的,这是正确性关键:`watch` 记 agent 已确认处理完的基线(由收尾命令
 * 提升;没有新事件时直接前进),`pendingWatch` 记已放行但还没被确认的那一份。事件一律拿已确认
 * 的 watch 算 —— 所以放行之后宿主建会话失败、agent 启动失败或中途崩掉时,同一批事件下一轮
 * 还在,会被重试。`pendingWatch` 只登记**最早一份**:慢 agent 随后的 --ack 只能把基线推进到
 * 它确实被告知过的状态,之后的新事件仍会再报。
 *
 * 前提假设(改动心跳配置前必读):无参数 --ack 的正确性依赖「同一绑定会话上不会有两个
 * agent turn 并发」。PR 心跳固定 bindToCurrentSession=true,宿主对 heartbeat 撞忙会顺延本轮,
 * 同一 session 的 turn 串行。若将来改成非绑定 / 每轮新建会话 / 允许并发,必须让 ack 携带
 * 本轮的标识再提升。
 *
 * 成本:调度每 5 分钟触发,宿主看到这个 PR 的标题栏状态变了还会提前触发一次。每次先按阶段判断
 * 这一轮该不该看(lib/follow-pacing.mjs,不该看就直接跳过,不调用 GitHub);该看时先跑一个很小的
 * 探测查询(pr-snapshot.mjs --probe),与上次完整读取一致就直接跳过;有变化、有未确认的放行、检查
 * 在跑或超过 2 小时没完整读过时,才做完整快照(三四个接口)。推送后的收齐也在这里(settling)。
 *
 * 用法:
 *   node pr-heartbeat-gate.mjs <PR_URL|PR号> [--repo owner/name] [选项]
 *   node pr-heartbeat-gate.mjs <PR_URL|PR号> --ack [--repo owner/name]
 *   node pr-heartbeat-gate.mjs <PR_URL|PR号> --defer <分钟> [--repo owner/name]
 *   node pr-heartbeat-gate.mjs <PR_URL|PR号> --last-result [--json]
 *
 * 选项:
 *   --repo owner/name          PR 号形式时必填;URL 形式会自动解析
 *   --ack                      无等待或阻塞时确认本轮；否则要求明确收尾决定。
 *   --resume <reason>          已处理或推送：确认本轮并清除等待，继续观察。
 *   --last-result              只读输出最近一轮普通 gate 的 run/skip/block、reason、detail 与
 *                              事件清单(零 API、不改状态)。
 *   --ci-retry-status          读取本机每 PR 总共两次、同一故障一次的 CI 重推额度(不授权 Git 操作)。
 *   --reserve-ci-retry <SHA>   在 Git 操作前消费额度；独立于 head/心跳状态，崩溃也不返还。
 *   --ci-retry-id <PR node ID> 两项额度操作必填；使用从当前 PR 读取的不可变 node_id。
 *   --ci-retry-failure <file>  两项额度操作必填；稳定诊断 JSON（workflow/job/step/cause）。
 *   --defer <分钟>             **隐含 --ack**,并约定到点再唤起一次(期间有新事件照常唤起)。
 *                              兼容旧计时器；不能替换已有的具体等待。
 *   --wait <path>              隐含 --ack；JSON 指定具体等待项与复查时间，见 references/follow-up.md。
 *   --rule <preset>           default | author_replies | final | custom
 *   --rule-file <path>         user-bound local CommonJS file for custom only
 *   --snapshot <path>          pr-snapshot.mjs 路径(默认见 DEFAULT_SNAPSHOT)
 *   --state-dir <dir>          状态目录(默认 ~/.cache/cindy-pr,或 CINDY_PR_STATE_DIR)
 *   --max-snapshot-failures N  连续快照失败容忍轮数,超过则 fail-closed(默认 3)
 *                              明确限流首轮提醒并按响应头退避;同类故障一天内不重复提醒
 *   --max-pass-attempts N      同一批未确认事件每轮快速重试的次数上限(含首轮,默认 3);
 *                              用尽后转入退避重试,不放弃也不再每轮唤起
 *   --retry-backoff-minutes N  退避重试间隔(默认 30)
 *   --min-pass-spacing-minutes N  两次放行之间的最小有效间隔(默认 5):比这更密的放行
 *                              不计入重试计数 —— 宿主顺延、spawn 失败等「放行了但 agent 根本
 *                              没跑」不该消耗额度
 *   --max-silence-hours N      保底巡检闸门(默认 24):连续这么久没真正放行过就强制唤起一次
 *   --json                     决策以 JSON 输出(便于排查;不影响退出码)
 *   --triggered                当作宿主触发的一轮:不看节奏,也不做探测,直接完整读取
 *                              (宿主也可经 stdin 的 trigger 字段告知,见 readHookTrigger)
 *   --no-pacing                不按阶段跳过,每次都检查(排查用)
 *   已退役、接受并忽略:--suggest(只读兼容输出)、--no-cadence-throttle、
 *   --draft-reminder-hours N、--max-work-pending-passes N
 */

import { PR_RULES, selectPrEvents } from './lib/pr-rule.mjs';
import { appendTrace, scrub } from './lib/follow-trace.mjs';
import { createHash } from 'node:crypto';
import rateLimitLock from './lib/rate-limit-lock.cjs';
import { bindWorktree, observeWorktree } from './lib/follow-worktree.mjs';
import { BACKOFF_STEPS_MIN, baseMovedWait, checkAttempt, checkKey, checkOutcome, conflictSignal, extendOptionalChecksWait, handledFailure, inspectWait, isOptionalPendingChecksWait, isPassiveRetryWait, isSettledBaselineWait, makeWait, setsAside, uncoveredFailedChecks, waitAbsorbsBase, waitDueAt, waitFacts, waitIsDue, waitNotice } from './lib/follow-wait.mjs';
import { mergeQueueFingerprint } from './lib/merge-queue.mjs';
import { killChild, releaseChild, trackChild } from './lib/gh.mjs';
import { SETTLE_MAX_MS, TICK_MS, botKey, breaksSettle, codexHasUnresolvedFindings, computeNextCheckAt, expectedBots, isBareApprovalRemark, isEmptyPass, isPendingStuckBackoffRetry, isPendingTerminalBackoffRetry, pacingDue, parseCodexReviewState, resolvePrCheckAppBots, resolvePrReviewerBots, reviewerBotsOf, settleState, updateRepoBots, updateRepoCheckAppBots } from './lib/follow-pacing.mjs';
import { attemptAutoMerge, hasBlockedAutoMergeAttempt, hasCurrentChangeRequest, isPersistentAutoMergeIneligible, isSnapshotEligibleForAutoMerge, matchAutoMergePolicy, readAutoMergePolicy, resolveReadyActionPolicy, revokePrAutoMergePolicy, shouldBypassProbeForAutoMerge } from './lib/auto-merge.mjs';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { createCiRetryReceiptIO } from './lib/ci-retry-receipts.mjs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** preRunHook 协议退出码。 */
const EXIT_PASS = 0;
const EXIT_BLOCK = 1;
const EXIT_SKIP = 2;

const MIN_NODE_MAJOR = 18;
function supportedNodeMajor(version = process.versions.node) {
  if (!/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(String(version || ''))) return null;
  const major = Number(String(version).split('.')[0]);
  return major >= MIN_NODE_MAJOR ? major : null;
}

/**
 * pr-snapshot.mjs 的默认位置:与本 gate 同目录的版本控制脚本(随 pr 技能一起
 * 演进,无需再维护仓外硬编码路径);需要时用 --snapshot 或 PR_SNAPSHOT_SCRIPT
 * 覆盖(测试即走这条)。
 */
const DEFAULT_SNAPSHOT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'pr-snapshot.mjs',
);

const DEFAULT_MAX_SNAPSHOT_FAILURES = 3;

/**
 * 同一个「已放行但未 --ack」的变化最多**每轮**快速重试几次(含首次)。用尽后不放弃、
 * 也不继续每轮唤起,而是转入退避重试(见下)。
 *
 * 为什么不到顶就收敛成「已确认」:gate 分不清「agent 连续启动失败」和「agent 每轮都
 * 跑成了但 prompt 没调 --ack」——前者收敛会永久漏掉那次变化,后者不收敛会每 10 分钟
 * 无限烧 agent。退避重试对两种情况都是安全解:事件永不丢,成本也有界。
 */
const DEFAULT_MAX_PASS_ATTEMPTS = 3;

/**
 * 快速重试用尽后的重试间隔(分钟):此后每这么久放行一次,直到被 --ack 确认。
 * 技术问题不能因为一次长会话没能 ack 就静默四小时;30 分钟仍能抑制高频空转,
 * 同时保证失败/崩溃的 PR 任务在下一小时内重新获得执行机会。
 */
const DEFAULT_RETRY_BACKOFF_MINUTES = 30;
/**
 * Wait interval (minutes) before issuing one final manual-action reminder after a merged/closed PR
 * exhausts its initial cleanup passes and the schedule is still alive (e.g. a custom hook or
 * non-owned schedule the agent cannot delete or pause). Once that single final reminder has run,
 * subsequent ticks do not wake the model. A closed, unmerged PR is read once daily to detect
 * reopening even if the host misses its watch event; a merged PR stays fully silent.
 */
const TERMINAL_REMINDER_DELAY_MINUTES = 30;

function terminalBackoffMs(_backoffIndex, retryBackoffMs) {
  const scaled = Math.round(retryBackoffMs * (TERMINAL_REMINDER_DELAY_MINUTES / DEFAULT_RETRY_BACKOFF_MINUTES));
  return Math.max(retryBackoffMs, scaled);
}

/**
 * 两次放行之间的最小有效间隔(分钟):比这更密的放行**不计入**任何重试/唤起计数。
 *
 * gate 的两个计数器(pendingPassCount / workPendingPassCount)都以「放行了一次 =
 * agent 跑了一轮」为前提。宿主并不保证这一点:Cindy 的 preRunHook 跑在「这一轮到底
 * 跑不跑」的判定**之前**(runner.ts 里 hook 在 409 行,deferFire 在 561 行),于是
 * user-active 礼让、撞忙排队、队列恢复等顺延路径每次都会先敲一遍门再反悔 —— 每 90 秒
 * 一次,agent 一次都没起来(2026-08-01 实测:一个 PR 建好心跳后连吃 4 次 user-active
 * 顺延,把 3 次快速重试额度烧光并 armed 30 分钟短退避,而 schedule_runs 里那条心跳
 * 一条真正的 run 都没有)。宿主重启、agent spawn 失败也是同一类空放行。
 *
 * 判据用时间而不是别的:一轮真实处理(拉快照 + 读 + 改 + 验证)
 * 也远不止几分钟,所以「上次放行才过了 90 秒又来敲门」只可能是空放行。空放行照样放行
 * (agent 确实还没跑,不能吞掉),但不消耗额度。
 */
const DEFAULT_MIN_PASS_SPACING_MINUTES = 5;

/**
 * 回合止损线(与 references/review-convergence.md 同一套数字):第 5 轮起每轮先做收敛盘点,
 * 第 10 轮起禁止再打补丁、必须换策略(重设计/划范围/拆 PR,自主执行,纯技术不上抛)。
 *
 * 为什么要在 gate 的 stdout 里喊出来:止损规则最初只写在 skill 文字里,靠 agent 自觉
 * 去读状态文件 —— 2026-08-01 实测一个 PR 一夜跑到 33 commits / 146 reviews / 25 轮,
 * 规则一次都没触发,因为 agent 每轮醒来根本不知道自己在第几轮。gate 本来就在数
 * (roundCount),把数字连同止损指令直接打进放行 detail,是唯一保证 agent 每轮必看到
 * 的通道(detail 会进 run 记录与 agent 的唤起上下文)。
 */
const ROUND_CHECKPOINT = 5;
const ROUND_HARD_STOP = 10;

/**
 * 无底洞信号:同一个文件累计这么多条 review thread,说明这片代码的 review 收益已经
 * 耗尽 —— 修一处 reviewer 就能在同一片里找出下一处(锁/并发/时钟类代码尤甚)。此时
 * 该划范围/转 issue,而不是让 agent 继续在里面逐条打补丁(那个 PR 的一个文件
 * 一个文件攒了 69 条 thread 中的大多数)。
 */
const HOTSPOT_THREAD_THRESHOLD = 8;

/**
 * 只有人类能推进的 blocker:agent 修再多代码也消不掉。gate 用它识别「临门
 * 一脚」状态 —— agent 可干的活将尽而人类动作还没发生时,该提醒 agent 去挂 🔴 请人,
 * 而不是为了「有活干」继续卷 bot 反馈(那次失控的直接机制)。
 */
const HUMAN_ONLY_BLOCKERS = new Set(['branch_protection_blocked', 'approval_required']);

/** 这些 blocker 在,说明 agent 手上还有硬活,「临门一脚」提示不该出现。 */
const HARD_AGENT_BLOCKERS = new Set([
  'ci_failing', 'merge_conflict', 'branch_behind_base',
  'merge_queue_removed', 'merge_queue_ci_failing', 'merge_queue_unavailable', 'merge_queue_unmergeable',
]);

/**
 * 只有人工批准才能推进的 review 语言。普通技术 review 即使同时出现
 * branch_protection_blocked，也不能靠这个判据静默；必须明确写出批准/放行要求。
 */
const HUMAN_APPROVAL_LANGUAGE =
  /人工批准|指定[^\n]{0,24}(?:批准|approve|同意)|明确[^\n]{0,24}(?:批准|approve|同意)|\b(?:approve|approval|codeowners?|maintainers?|required\s+reviewer)\b/i;

/**
 * 判断 NEEDS_WORK 中的 unresolved thread 是否已经退化为纯人工批准等待。
 *
 * 这个判据故意要求：
 * - 有 human-only blocker 且没有 CI/冲突/落后基线等 agent-owned blocker；
 * - active thread 数量很少且快照完整；
 * - 每条 active thread 的评论都出现明确批准语义。
 * 缺任一条件都继续按技术待办处理，避免把普通 review 误静默。
 */
export function isHumanOnlyReviewPending(snap) {
  const blockers = snap?.blockers ?? [];
  if (!blockers.some((b) => HUMAN_ONLY_BLOCKERS.has(b))) return false;
  if (blockers.some((b) => HARD_AGENT_BLOCKERS.has(b))) return false;

  const threads = snap?.reviewThreads ?? {};
  if (threads.truncated) return false;
  const activeCount = Number(threads.activeUnresolvedCount ?? threads.unresolvedCount);
  if (!Number.isFinite(activeCount) || activeCount < 1 || activeCount > 2) return false;

  const activeThreads = (threads.nodes ?? []).filter((t) => !t?.isResolved && !t?.isOutdated);
  if (activeThreads.length !== activeCount) return false;
  return activeThreads.every((thread) => {
    const body = (thread?.comments ?? [])
      .map((comment) => String(comment?.body ?? ''))
      .join('\n');
    return HUMAN_APPROVAL_LANGUAGE.test(body);
  });
}

/** Nothing for the agent to do: ready to merge, or only a human approval (branch protection) is left. */
export function waitingOnHumans(snap) {
  if (snap?.verdict === 'READY') return true;
  if (snap?.verdict !== 'BLOCKED_HUMAN') return false;
  const blockers = snap?.blockers ?? [];
  return blockers.length > 0 && blockers.every((b) => HUMAN_ONLY_BLOCKERS.has(b));
}

/**
 * Whether `snap` is complete, healthy, and has zero agent-actionable failures/threads/conflicts,
 * eligible for silent absorption under `readyAction === 'silent'`:
 * - `READY` (mergeable now)
 * - `BLOCKED_HUMAN` with only human-approval / branch-protection blockers (`waitingOnHumans`)
 * - `WAITING_CI` with only `pending_checks` (required checks passed while optional checks still run)
 */
function isSilentReadyState(snap) {
  if (!snap || typeof snap !== 'object') return false;
  if (snap.merged || snap.closed || snap.isDraft) return false;
  if (snap.gate?.truncated || snap.gate?.requiredChecksUnavailable) return false;
  if (snap.checksSummary?.unavailable || snap.checksSummary?.truncated) return false;
  if (snap.reviewThreads?.truncated) return false;
  if ((Number(snap.checksSummary?.failed) || 0) > 0) return false;
  if ((Number(snap.checksSummary?.actionRequired) || 0) > 0) return false;
  const activeThreads = Number(snap.reviewThreads?.activeUnresolvedCount ?? snap.reviewThreads?.unresolvedCount) || 0;
  if (activeThreads > 0) return false;
  if (codexHasUnresolvedFindings(snap, snap.latestCommitOid)) return false;
  if (hasCurrentChangeRequest(snap)) return false;
  if (snap.verdict === 'READY' || waitingOnHumans(snap)) return true;
  if (snap.verdict === 'WAITING_CI') {
    const blockers = snap.blockers ?? [];
    return blockers.length > 0 && blockers.every((b) => b === 'pending_checks' || HUMAN_ONLY_BLOCKERS.has(b));
  }
  return false;
}

/** Events that only signify readiness/approval (never substantive feedback or new work) under `readyAction === 'silent'`. */
function isSilentReadyEvent(event, snap) {
  if (!event || typeof event !== 'object') return false;
  if (event.kind === 'checks-passed') return true;
  if (event.kind === 'rules-recovered') return snap.verdict === 'READY';
  if (event.kind === 'wait-changed') return snap.verdict === 'READY' || waitingOnHumans(snap);
  if (event.kind === 'remarks') {
    const list = event.remarks ?? [];
    return list.length > 0 && list.every((remark) => isBareApprovalRemark(remark));
  }
  return false;
}

function humanOnlyReviewDetail(snap) {
  const blockers = (snap?.blockers ?? []).filter((b) => HUMAN_ONLY_BLOCKERS.has(b));
  const count = Number(snap?.reviewThreads?.activeUnresolvedCount ?? snap?.reviewThreads?.unresolvedCount);
  return `only ${Number.isFinite(count) ? count : 'a few'} review thread(s) left that explicitly require human approval, blocker=${blockers.join('/') || 'approval_required'}; not waking the agent again, waiting for the designated approver to Approve`;
}

/**
 * 范围膨胀判据:diff 相比建档基线**同时**满足「绝对增量 ≥300 行」与「≥1.5 倍」才提示。
 *
 * 防的是被 reviewer 带着造机制(2026-08-01 教训):一个「算不出报价就显示 token」
 * 的 UI 兜底,实现时顺手加了落盘缓存 → reviewer 指出缓存竞态 → 加文件锁 → reviewer 指出
 * 锁的时钟/回收 bug → 加原子回收与租约协议……25 轮后 diff 从约 +1100 涨到 +3644,最终
 * 整套锁子系统被扔掉、缩回 +1091 才合并。reviewer 的意见永远针对已写出的代码,不针对
 * 需求 —— 代码不存在,意见就不存在。两个阈值都要,避免小 PR 的正常补测试被误报。
 */
const SCOPE_GROWTH_MIN_LINES = 300;
const SCOPE_GROWTH_MIN_RATIO = 1.5;

/**
 * 连续退避周期无进展达到这个数,detail 里要求通知用户(2026-08-01 明确:
 * 反复解决不了、卡了很久的事必须能被他看见,静默重试不算处理)。按默认 30 分钟退避间隔,
 * 3 个周期 ≈ 卡了半天以上。
 */
const STUCK_NOTIFY_BACKOFF_CYCLES = 3;

/**
 * 同一批未确认事件在快速重试用尽后最多再走几轮递增退避重试，之后进入 `stuck-silent` 熔断：
 * 彻底停止唤醒模型（0 token），直到 PR 出现新变化（新提交/新评论/检查或终态变化）或收到
 * `--ack`/`--wait`/`--resume` 时自动解封。
 * 退避倍率（基于 retryBackoffMs，默认 30m）：cycle 1 → 30m, cycle 2 → 30m, cycle 3 → 60m,
 * cycle 4 → 120m, cycle 5 → 最终提醒并置位 stuckSilenced。
 */
const MAX_RETRY_BACKOFF_CYCLES = 5;
const RETRY_BACKOFF_MULTIPLIERS = [1, 1, 2, 4];

function retryBackoffDelayMs(stuckCycles, retryBackoffMs) {
  const index = Math.max(0, Math.min(stuckCycles - 1, RETRY_BACKOFF_MULTIPLIERS.length - 1));
  return retryBackoffMs * RETRY_BACKOFF_MULTIPLIERS[index];
}

/** 快照输出可含全部评论正文,给足缓冲(与 pr-snapshot 自身口径一致)。 */
const SNAPSHOT_MAX_BUFFER = 50 * 1024 * 1024;

/**
 * 保底巡检:连续这么久没有真正放行过,就强制唤起 agent 看一次(默认 24 小时)。
 *
 * 为什么需要 —— **指纹的覆盖面就是 gate 的视野上限**,而 AI 能看到 gate 看不到的东西:
 *   - pr-snapshot 不抓的信号(base 落后多少值得 rebase、CI 全绿但有 flaky 迹象、
 *     这个 PR 是不是已经该关掉 / 该催人了 / 该换策略);
 *   - gate 自身的未知故障(状态文件被写成一个永不变化的指纹、某个边界让它恒 skip)——
 *     这类静默失效没有任何报错,只有定期强制放行能兜住;
 *   - "长期停滞"本身就是个需要人判断的信号,而不是一个可以无限静默的稳态。
 */
const DEFAULT_MAX_SILENCE_HOURS = 24;

/**
 * 事件制唤醒(参考 T3 Code 的 PR watch):只有出现需要 agent 处理的新情况才唤起,同一件事只说一次。
 * 推送本身、检查从排队到运行、失败一直没变、我们自己的评论都不唤起 —— 实测(2026-09-26 至 10-31,
 * 本机 284 次唤起)41% 是同一个红灯被反复唤起,12% 是有变化但无事可做。
 */
/** 新 head 这么久还没有任何检查上报,告诉 agent 一次(仓库以前在这个 PR 上跑过检查时才算)。 */
const NO_CHECKS_MS = 15 * 60_000;
/** 连续只有评论的唤起达到这个数就停止跟进(防与机器人来回回复);检查、冲突或推送消息清零。 */
const COMMENT_WAKE_LIMIT = 10;
/** 新跟进的首次检查最多晚一个调度间隔,这段时间里别人的评论仍算新消息。 */
const FIRST_CHECK_LOOKBACK_MS = 10 * 60_000;
/** 低成本探测看不到 review thread 里的评论编辑,隔这么久无条件完整读一次(明显大于 30m waiting 节拍,避免每轮都跳过 --probe)。 */
export const FULL_REREAD_MS = 2 * 60 * 60_000;
const RULE_FULL_REREAD_MS = 30 * 60_000;
// Every non-default rule reads replies: final and author_replies also wake on @-mentions.
const filtersReplies = (rule) => rule === 'author_replies' || rule === 'final' || rule === 'custom';

// The probe cannot guarantee visibility into edits or existing threads.
// A due custom-rule retry also needs a fresh terminal check.
function ruleFullReadAt(state, rule, after = 0) {
  if (!state || state.merged || state.closed || !filtersReplies(rule)) return Infinity;
  const rereadAt = (Number(state.lastFullReadAt) || 0) + RULE_FULL_REREAD_MS;
  const retryAt = rule === 'custom' ? Number(state.ruleState?.retryAt) : 0;
  return Math.min(rereadAt > after ? rereadAt : Infinity, retryAt > after ? retryAt : Infinity);
}
const LISTED_ITEMS = 10;
const SNIPPET_LENGTH = 200;

/**
 * 保底巡检的计时起点:最近一次放行;从未放行过的跟进用首次检查时间(silenceSince)。
 * 不能回退到每次都会刷新的 lastCheckedAt,否则从不放行的跟进永远数不满静默时长。
 * lastCheckedAt 只兜旧版状态文件(没有 silenceSince)。
 */
function silenceAnchorOf(previous) {
  return Number(previous?.lastPassAt) || Number(previous?.silenceSince) || Number(previous?.lastCheckedAt) || 0;
}

function formatDuration(ms) {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 6) / 10;
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} d`;
}

function usage(err = (text) => process.stderr.write(text)) {
  err(
    'Usage: node pr-heartbeat-gate.mjs <PR_URL|number> [--repo owner/name] ' +
      '[--ack | --resume <reason> | --wait <plan.json>] [--bind-worktree] [--defer <minutes>] [--last-result] [--ci-retry-status | --reserve-ci-retry <SHA>] [--ci-retry-id <PR-node-ID>] [--ci-retry-failure <diagnosis.json>] [--snapshot <path>] [--state-dir <dir>] ' +
      '[--max-snapshot-failures <n>] [--max-pass-attempts <n>] ' +
      '[--retry-backoff-minutes <n>] [--max-silence-hours <n>] [--json]\n' +
      'CI retry commands require an explicit non-empty --state-dir <dir>; no environment/default fallback.\n',
  );
}

/** 参数解析。失败一律 throw,由 main 翻译成 fail-closed(确定性配置错误不该静默跳过)。 */
export function parseArgs(argv, env = process.env) {
  let spec;
  let repo;
  let deferMinutes;
  let waitFile;
  let resumeReason;
  let ack = false;
  let suggest = false;
  let lastResult = false;
  let ciRetryStatus = false;
  let reserveCiRetry;
  let ciRetryId;
  let ciRetryFailure;
  let snapshot = env.PR_SNAPSHOT_SCRIPT?.trim() || DEFAULT_SNAPSHOT;
  let stateDir = env.CINDY_PR_STATE_DIR?.trim() || '';
  let stateDirProvided = false;
  let maxSnapshotFailures = DEFAULT_MAX_SNAPSHOT_FAILURES;
  let maxPassAttempts = DEFAULT_MAX_PASS_ATTEMPTS;
  let retryBackoffMinutes = DEFAULT_RETRY_BACKOFF_MINUTES;
  let minPassSpacingMinutes = DEFAULT_MIN_PASS_SPACING_MINUTES;
  let maxSilenceHours = DEFAULT_MAX_SILENCE_HOURS;
  let json = false;
  let bindLocal = false;
  let triggered = false;
  let pacing = true;
  let rule;
  let ruleFile;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const nextIsOption = argv[i + 1]?.startsWith('-');
    if (arg === '--help' || arg === '-h') return { help: true };
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--ack') {
      ack = true;
      continue;
    }
    if (arg === '--resume') {
      resumeReason = argv[++i]?.trim();
      if (!resumeReason || resumeReason.startsWith('--') || resumeReason.length > 2000) {
        throw new Error('--resume expects a reason (1–2000 characters) describing what was handled or pushed');
      }
      continue;
    }
    if (arg === '--bind-worktree') {
      bindLocal = true;
      continue;
    }
    if (arg === '--triggered') {
      triggered = true;
      continue;
    }
    if (arg === '--no-pacing' || arg === '--pacing') {
      pacing = arg === '--pacing';
      continue;
    }
    // 已退役的选项:旧调度的 hook 可能还带着,接受并忽略,不让它们 fail-closed。
    if (arg === '--no-cadence-throttle') continue;
    if (arg === '--draft-reminder-hours' || arg === '--max-work-pending-passes') {
      i++;
      continue;
    }
    if (arg === '--suggest') {
      suggest = true;
      continue;
    }
    if (arg === '--last-result') {
      lastResult = true;
      continue;
    }
    if (arg === '--ci-retry-status') {
      ciRetryStatus = true;
      continue;
    }
    if (arg === '--ci-retry-id') {
      ciRetryId = nextIsOption ? '' : (argv[++i] ?? '');
      continue;
    }
    if (arg === '--reserve-ci-retry') {
      reserveCiRetry = nextIsOption ? '' : (argv[++i] ?? '');
      continue;
    }
    if (arg === '--ci-retry-failure') {
      ciRetryFailure = nextIsOption ? '' : (argv[++i] ?? '');
      continue;
    }
    if (arg === '--repo') {
      repo = argv[++i];
      continue;
    }
    if (arg === '--rule' || arg === '--rule-file') {
      const value = nextIsOption ? '' : (argv[++i] ?? '');
      if (!value || (arg === '--rule' ? rule !== undefined : ruleFile !== undefined))
        throw new Error(`Invalid or repeated ${arg}`);
      if (arg === '--rule') rule = value;
      else ruleFile = value;
      continue;
    }
    if (arg === '--snapshot') {
      snapshot = argv[++i];
      continue;
    }
    if (arg === '--state-dir') {
      stateDirProvided = true;
      stateDir = nextIsOption ? '' : (argv[++i] ?? '');
      continue;
    }
    if (arg === '--wait') {
      waitFile = argv[++i];
      if (!waitFile || waitFile.startsWith('--')) throw new Error('--wait expects a JSON file path');
      continue;
    }
    if (arg === '--defer') {
      const raw = argv[++i];
      deferMinutes = Number(raw);
      if (!Number.isFinite(deferMinutes) || deferMinutes <= 0) {
        throw new Error(`--defer expects a positive number of minutes, got: ${raw}`);
      }
      continue;
    }
    if (arg === '--max-snapshot-failures') {
      const raw = argv[++i];
      maxSnapshotFailures = Number(raw);
      if (!Number.isInteger(maxSnapshotFailures) || maxSnapshotFailures < 1) {
        throw new Error(`--max-snapshot-failures expects a positive integer, got: ${raw}`);
      }
      continue;
    }
    if (arg === '--max-pass-attempts') {
      const raw = argv[++i];
      maxPassAttempts = Number(raw);
      if (!Number.isInteger(maxPassAttempts) || maxPassAttempts < 1) {
        throw new Error(`--max-pass-attempts expects a positive integer, got: ${raw}`);
      }
      continue;
    }
    if (arg === '--max-silence-hours') {
      const raw = argv[++i];
      maxSilenceHours = Number(raw);
      if (!Number.isFinite(maxSilenceHours) || maxSilenceHours <= 0) {
        throw new Error(`--max-silence-hours expects a positive number, got: ${raw}`);
      }
      continue;
    }
    if (arg === '--retry-backoff-minutes') {
      const raw = argv[++i];
      retryBackoffMinutes = Number(raw);
      if (!Number.isFinite(retryBackoffMinutes) || retryBackoffMinutes <= 0) {
        throw new Error(`--retry-backoff-minutes expects a positive number, got: ${raw}`);
      }
      continue;
    }
    // 允许 0 = 关闭间隔判据(每次放行都计数,回到旧行为)
    if (arg === '--min-pass-spacing-minutes') {
      const raw = argv[++i];
      minPassSpacingMinutes = Number(raw);
      if (!Number.isFinite(minPassSpacingMinutes) || minPassSpacingMinutes < 0) {
        throw new Error(
          `--min-pass-spacing-minutes expects a non-negative number (0 disables), got: ${raw}`,
        );
      }
      continue;
    }
    if (arg.startsWith('-')) throw new Error(`unknown option: ${arg}`);
    if (spec === undefined) {
      spec = arg;
      continue;
    }
    throw new Error(`unexpected extra argument: ${arg}`);
  }

  rule ??= 'default';
  if (!PR_RULES.includes(rule) || (ruleFile && rule !== 'custom')) throw new Error('Invalid PR follow rule');
  if (!spec) throw new Error('missing PR url or number');
  const target = parseTarget(spec, repo);
  const ciRetryRequested = ciRetryStatus || reserveCiRetry !== undefined || ciRetryId !== undefined || ciRetryFailure !== undefined;
  // An unknown observation directory cannot identify the history to preserve.
  // Do not turn a broken custom-directory argument into fresh default quota.
  if (ciRetryRequested && (!stateDirProvided || !stateDir.trim())) {
    throw new Error('CI retry status/reservation requires an explicit non-empty --state-dir for the current follow-up; do not fall back to another cache');
  }
  return {
    help: false,
    spec,
    repo: target.repo,
    number: target.number,
    deferMinutes,
    waitFile,
    resumeReason,
    ack,
    suggest,
    lastResult,
    ciRetryRequested,
    ciRetryStatus,
    reserveCiRetry,
    ciRetryId,
    ciRetryFailure,
    ciRetryDir: ciRetryDataDir(env),
    snapshot,
    stateDir: stateDir || path.join(os.homedir(), '.cache', 'cindy-pr'),
    maxSnapshotFailures,
    maxPassAttempts,
    retryBackoffMs: Math.round(retryBackoffMinutes * 60_000),
    minPassSpacingMs: Math.round(minPassSpacingMinutes * 60_000),
    maxSilenceMs: Math.round(maxSilenceHours * 3_600_000),
    json,
    triggered,
    bindLocal, pacing, rule, ruleFile,
  };
}

// Validate the completed request only after raw legacy evidence is preserved.
// Rejected parsed budget requests cannot allocate slots or write follow-up state.
function validateArgs(args) {
  const { ciRetryRequested, ciRetryStatus, reserveCiRetry, ciRetryId, ciRetryFailure,
    ack, suggest, lastResult, waitFile, resumeReason, deferMinutes } = args;
  if (args.bindLocal && !(ack || waitFile || resumeReason)) throw new Error('--bind-worktree requires a finish action');
  if (ciRetryRequested && !ciRetryStatus && reserveCiRetry === undefined) {
    throw new Error('CI retry status/reservation requires exactly one mode: --ci-retry-status or --reserve-ci-retry');
  }
  if (ciRetryId !== undefined && !validCiRetryId(ciRetryId)) {
    throw new Error('--ci-retry-id expects the immutable node_id read from the current GitHub PR');
  }
  if (reserveCiRetry !== undefined && !/^[a-f0-9]{40}$/.test(reserveCiRetry)) {
    throw new Error('--reserve-ci-retry expects the verified 40-character remote head SHA');
  }
  if (ciRetryFailure !== undefined && (!ciRetryFailure || ciRetryFailure.startsWith('--'))) {
    throw new Error('--ci-retry-failure expects a diagnosis JSON file');
  }
  if (Boolean(ciRetryRequested) !== Boolean(ciRetryId)) {
    throw new Error('CI retry status/reservation requires --ci-retry-id from the verified GitHub PR; do not derive it from owner/repo or number');
  }
  if (Boolean(ciRetryRequested) !== Boolean(ciRetryFailure)) {
    throw new Error('CI retry status/reservation requires --ci-retry-failure with the stable verified diagnosis');
  }
  if (ciRetryRequested && ((ciRetryStatus && reserveCiRetry !== undefined) || ack || suggest || lastResult || waitFile || resumeReason || deferMinutes !== undefined)) {
    throw new Error('CI retry status/reservation must be a separate command');
  }
  // --suggest / --last-result 是互斥的只读查询,--ack / --defer 要写状态。混用会让
  // 其中一个被静默跳过(dispatch 顺序决定谁赢),而"以为 ack 了其实没 ack"会让
  // 同一变化继续重试。fail-closed 拒绝,不猜意图。
  if (suggest && lastResult) {
    throw new Error('--suggest and --last-result are separate read-only queries');
  }
  if ((suggest || lastResult) && (ack || deferMinutes !== undefined)) {
    throw new Error(
      '--suggest / --last-result are read-only and cannot be combined with --ack / --defer; run them as separate commands',
    );
  }
  if (waitFile && (suggest || lastResult || deferMinutes !== undefined)) {
    throw new Error('--wait cannot be combined with --last-result, --suggest or --defer');
  }
  if (resumeReason && (ack || waitFile || deferMinutes !== undefined || suggest || lastResult)) {
    throw new Error('--resume is a separate finish decision; do not combine it with --ack, --wait, --defer or read-only queries');
  }
}

/**
 * 解析出 repo + PR 号。刻意不从 cwd 的 git remote 推导:hook 的 cwd 是绑定会话的
 * 工作目录,对 PR 心跳来说未必是目标仓(也可能已被收口删掉),靠它推导会静默盯错
 * 仓库。所以要么给完整 URL,要么 PR 号 + --repo。
 */
export function parseTarget(spec, repoArg) {
  const url = /^https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(spec);
  if (url) {
    return { repo: `${url[1]}/${url[2]}`, number: Number(url[3]) };
  }
  if (/^\d+$/.test(spec)) {
    const repo = repoArg?.trim();
    if (!repo) {
      throw new Error(
        'a bare PR number needs --repo owner/name (cwd is not a reliable repo source for PR heartbeats)',
      );
    }
    if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) throw new Error(`invalid --repo value: ${repo}`);
    return { repo, number: Number(spec) };
  }
  throw new Error(`cannot parse PR target: ${spec}`);
}

/**
 * One state file per PR. `owner/repo` becomes `owner__repo` as before, which is unambiguous unless a name itself
 * contains `__` (acme__tools/app and acme/tools__app would share a file). Those names use a `~`-prefixed
 * percent-encoded form instead: GitHub names cannot contain `~`, so the two forms never meet.
 */
export function stateFilePath(stateDir, repo, number) {
  const plain = !repo.includes('__');
  return path.join(stateDir, `${plain ? repo.replace(/\//g, '__') : `~${encodeURIComponent(repo)}`}-${number}.json`);
}

/**
 * Repositories whose names contain `__` used to share the plain `owner__repo-N.json` name. When the new
 * file does not exist yet but the old one does, move it over so a followed PR keeps its history. Another
 * repository that mapped to the same old name could have written it (which is why the name changed), and
 * its newer comment baseline would hide comments here: adopt only a file whose recorded PR URL is this PR.
 */
/** 仓库级状态(近期见过的 bot reviewer),与各 PR 的状态文件放在同一目录。 */
export function repoStateFilePath(stateDir, repo) {
  return path.join(stateDir, `${repo.replace('/', '__')}.repo.json`);
}

/** 共享 GitHub 限流退避文件的最大可信跨度:主限流窗口为 1 小时,超过 2 小时视作异常时钟并截断。 */
const MAX_SHARED_RATE_LIMIT_MS = 2 * 60 * 60_000;

/** 账号级共享 GitHub 限流退避文件:同 stateDir 下所有 PR 心跳共用,避免限流时重复消耗配额与并发刷屏。 */
export function rateLimitFilePath(stateDir) {
  return path.join(stateDir, '.rate-limit.json');
}

export function readSharedRateLimit(stateDir, now = Date.now(), bucket = 'graphql') {
  return sharedRateLimitForBucket(readState(rateLimitFilePath(stateDir)), now, bucket);
}

function sharedRateLimitForBucket(parsed, now, bucket) {
  if (!parsed || typeof parsed !== 'object') return null;
  const bucketEntry = parsed.buckets && typeof parsed.buckets === 'object' ? parsed.buckets[bucket] : null;
  const topBucket = parsed.bucket || 'graphql';
  const topUntil = topBucket === bucket || topBucket === 'all' ? Number(parsed.until) || 0 : 0;
  const bucketUntil = Number(bucketEntry?.until) || 0;
  const until = Math.max(bucketUntil, topUntil);
  if (!Number.isFinite(until) || until <= now) return null;
  const entry = bucketUntil >= topUntil ? bucketEntry : parsed;
  return {
    until: Math.min(until, now + MAX_SHARED_RATE_LIMIT_MS),
    bucket,
    reportedAt: Number(entry?.reportedAt) || 0,
    reportedBy: typeof entry?.reportedBy === 'string' ? entry.reportedBy : null,
    summary: typeof entry?.summary === 'string' ? entry.summary : 'GitHub API rate limit reached',
  };
}

/** A single claimant announces a new shared bucket backoff window. */
async function claimSharedRateLimit(stateDir, { until, bucket = 'graphql', reportedBy, summary }, now) {
  const file = rateLimitFilePath(stateDir);
  const clampedUntil = Math.min(Math.max(Number(until) || 0, now + TICK_MS), now + MAX_SHARED_RATE_LIMIT_MS);
  const targetBucket = bucket === 'rest' ? 'rest' : 'graphql';
  const buildEntry = (previous, existing) => {
    const buckets = { ...previous?.buckets };
    for (const name of ['graphql', 'rest']) {
      const active = sharedRateLimitForBucket(previous, now, name);
      if (active) buckets[name] = { ...buckets[name], ...active };
    }
    buckets[targetBucket] = {
      ...buckets[targetBucket],
      until: clampedUntil,
      reportedAt: existing?.reportedAt || now,
      reportedBy: existing?.reportedBy || reportedBy,
      summary: existing?.summary || summary,
      updatedAt: now,
    };
    const graphql = buckets.graphql;
    const graphqlUntil = graphql?.until > now ? graphql.until : 0;
    return {
      version: 2,
      until: graphqlUntil,
      ...(graphqlUntil > 0 ? {
        bucket: 'graphql',
        reportedAt: graphql.reportedAt,
        reportedBy: graphql.reportedBy,
        summary: graphql.summary,
      } : {}),
      updatedAt: now,
      buckets,
    };
  };
  try {
    const result = await rateLimitLock.withRateLimitWriteLock(file, () => {
      const previous = readState(file);
      const existing = sharedRateLimitForBucket(previous, now, targetBucket);
      if (existing?.until >= clampedUntil) {
        return { claimed: false, until: existing.until, existing };
      }
      writeState(file, buildEntry(previous, existing), { mode: 0o600 });
      return { claimed: !existing, until: clampedUntil, existing };
    });
    if (result) return result;
    const existing = readSharedRateLimit(stateDir, now, targetBucket);
    if (existing?.until >= clampedUntil) {
      return { claimed: false, until: existing.until, existing };
    }
  } catch {
    // Keep the local backoff when shared persistence is unavailable.
  }
  return { claimed: true, until: clampedUntil, existing: null };
}

export function adoptLegacyStateFile(stateDir, repo, number, file) {
  if (!repo.includes('__')) return;
  const legacy = path.join(stateDir, `${repo.replace(/\//g, '__')}-${number}.json`);
  try {
    if (fs.existsSync(file) || !fs.existsSync(legacy)) return;
    const wanted = `https://github.com/${repo}/pull/${number}`.toLowerCase();
    const recorded = String(JSON.parse(fs.readFileSync(legacy, 'utf8'))?.url ?? '').toLowerCase().replace(/[?#].*$/, '').replace(/\/$/, '');
    if (recorded !== wanted) return;
    fs.renameSync(legacy, file);
  } catch {
    // Nothing to adopt, or the directory is not writable: start from a fresh baseline as before.
  }
}

function validCiRetryId(value) {
  // GitHub node IDs are opaque: legacy base64 and current prefixed IDs both
  // work. The Agent must verify that this exact value came from the PR.
  return typeof value === 'string' && /^[A-Za-z0-9_+/=-]{6,256}$/.test(value);
}

export function ciRetryFilePath(stateDir, prNodeId, failure) {
  const identity = failure === undefined ? prNodeId : JSON.stringify([prNodeId, failure]);
  return path.join(stateDir, `ci-retry-${createHash('sha256').update(identity).digest('hex')}.ci-retry`);
}

export function ciRetryDataDir(env = process.env) {
  const base = env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME
    : process.platform === 'win32'
    ? (env.LOCALAPPDATA && path.isAbsolute(env.LOCALAPPDATA) ? env.LOCALAPPDATA : path.join(os.homedir(), 'AppData', 'Local'))
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
      : path.join(os.homedir(), '.local', 'state');
  return path.join(base, 'Cindy', 'pr-recovery');
}

function refuseAlternateCiRetryRoot(retryDir) {
  // One namespace for every selected base, including an explicit default XDG
  // value. Earlier XDG writers used a different suffix; never grant fresh
  // quota over that possible history or move/delete it automatically.
  const alternate = path.join(path.dirname(path.dirname(retryDir)), 'cindy-pr', 'ci-retry');
  // ENOENT can hide an unavailable intermediate link. Walk the missing suffix
  // with lstat until a real directory confirms absence; never follow a visible
  // link (including a junction), create a directory or repair the old root.
  for (let current = alternate;;) {
    try {
      const stat = fs.lstatSync(current);
      if (current !== alternate && stat.isDirectory() && !stat.isSymbolicLink()) return;
      break;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new Error('Existing alternate CI retry root; reconcile its previous outcome before any budget operation. Keep both roots and receipts; do not delete, reset, switch roots or retry.');
}

function normalizeCiRetryFailure(value) {
  const keys = ['workflow', 'job', 'step', 'cause'];
  if (!value || Array.isArray(value) || Object.keys(value).length !== keys.length ||
      keys.some(key => typeof value[key] !== 'string' || !value[key].trim() || value[key].length > 1000)) {
    throw new Error('CI retry diagnosis requires only workflow, job, step and cause strings; exclude SHA/run/job IDs, attempts and timestamps');
  }
  return Object.fromEntries(keys.map(key => [key, value[key].trim().replace(/\s+/g, ' ').toLowerCase()]));
}

function readCiRetryFailure(file) {
  return normalizeCiRetryFailure(JSON.parse(fs.readFileSync(file, 'utf8')));
}

const CI_RETRY_PR_LIMIT = 2;
const ciRetryReceiptIO = createCiRetryReceiptIO();

function ciRetrySlots(retryDir, prNodeId) {
  const prefix = ciRetryFilePath(retryDir, prNodeId);
  return Array.from({ length: CI_RETRY_PR_LIMIT }, (_, i) => `${prefix}-${i + 1}.slot`);
}

function validateCiRetryReservation(value, prNodeId) {
  if (value?.prNodeId !== prNodeId || !/^[a-f0-9]{40}$/.test(value?.sourceHead ?? '') || !Number.isFinite(value?.reservedAt) ||
      JSON.stringify(normalizeCiRetryFailure(value.failure)) !== JSON.stringify(value.failure)) throw new Error('invalid CI retry reservation');
  return value;
}

function readCiRetrySlots(retryDir, prNodeId) {
  const slots = ciRetrySlots(retryDir, prNodeId).map(file => {
    const raw = ciRetryReceiptIO.read(file);
    return raw === null ? null : validateCiRetryReservation(JSON.parse(raw), prNodeId);
  });
  // A higher slot proves earlier consumption, even when its file was lost.
  // Never refill that hole via reservation or legacy adoption.
  const firstMissing = slots.indexOf(null);
  if (firstMissing !== -1 && slots.slice(firstMissing + 1).some(Boolean)) {
    throw new Error('Non-contiguous CI retry receipts; reconcile the missing earlier slot and previous outcomes. Keep all evidence; do not refill, refund, amend or push.');
  }
  return slots;
}

function claimCiRetrySlot(retryDir, reservation) {
  const files = ciRetrySlots(retryDir, reservation.prNodeId);
  // Every collision consumes an existing fixed slot; no lock, refund or unbounded retry.
  for (let attempt = 0; attempt <= CI_RETRY_PR_LIMIT; attempt++) {
    const slots = readCiRetrySlots(retryDir, reservation.prNodeId);
    const existing = slots.find(value => value && JSON.stringify(value.failure) === JSON.stringify(reservation.failure));
    if (existing) return { created: false, reservation: existing };
    const index = slots.indexOf(null);
    if (index < 0) throw new Error('CI repush PR total limit of 2 consumed; stop and report, do not amend or push again');
    if (ciRetryReceiptIO.writeExclusive(files[index], JSON.stringify(reservation))) {
      return { created: true, reservation };
    }
  }
  throw new Error('CI retry evidence changed concurrently; stop and verify, do not repeat the operation');
}

function legacyCiRetryFiles(dir) {
  let names;
  try { names = fs.readdirSync(dir); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  // Both historical writers: immutable-ID hashes and earliest URL state filenames.
  return names.filter(name => /^(?:ci-retry-[a-f0-9]{64}|.+\.json)\.ci-retry$/.test(name)).sort().map(name => path.join(dir, name));
}

function legacyCiRetryEvidence(dir, prNodeId) {
  // Earlier per-failure filenames hide the PR ID. Inspect all old receipts so a
  // different diagnosis cannot hide previous consumption; unreadable data stops.
  return legacyCiRetryFiles(dir).flatMap(file => {
    if (file.endsWith('.json.ci-retry')) throw new Error('Legacy URL CI retry evidence lacks an immutable PR ID and diagnosis; reconcile its previous outcome before any further CI rewrite, do not delete it');
    const value = JSON.parse(ciRetryReceiptIO.read(file));
    if (!validCiRetryId(value?.prNodeId)) throw new Error('invalid legacy CI retry identity');
    if (file !== ciRetryFilePath(dir, value.prNodeId, value.failure)) throw new Error('invalid legacy CI retry identity');
    // The Agent must exclude same-PR ID representation changes before invoking
    // this exact-key CLI; it cannot discover GitHub aliases from opaque bytes.
    if (value?.prNodeId !== prNodeId) return [];
    if (!value.failure) throw new Error('Legacy CI retry evidence has no diagnosis; reconcile its previous outcome before any further CI rewrite, do not delete it');
    validateCiRetryReservation(value, prNodeId);
    return [{ file, value }];
  });
}

function preserveCiRetryEvidence(stateDir, retryDir) {
  // Preserve raw earlier evidence before decoding or rejecting it. Otherwise
  // a cache cleanup can erase an unknown outcome and restore fresh slots.
  for (const file of legacyCiRetryFiles(stateDir)) {
    const target = path.join(retryDir, path.basename(file));
    ciRetryReceiptIO.copyExclusive(file, target);
  }
}

function adoptCiRetryEvidence(retryDir, prNodeId) {
  // Existing durable evidence wins over a stale cache copy. Migration uses the
  // same exclusive slots as new reservations, and never overwrites or deletes.
  for (const { value } of legacyCiRetryEvidence(retryDir, prNodeId)) claimCiRetrySlot(retryDir, value);
}

function readState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    // 不存在 / 被截断 / 手改坏了:一律当没有历史(退化成首轮放行,方向保守)
    return null;
  }
}

function writeState(file, state, { mode } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 临时文件 + rename:避免进程被 abort 树杀时留下半截 JSON
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf8', mode: state.local ? 0o600 : mode });
  fs.renameSync(tmp, file);
}

/**
 * 指纹只取语义稳定的标量与排序后的名字/id 列表。
 *
 * 绝不整块塞入 checks / threads 原始对象:`fetchedAt` 每轮都变,check run 的
 * `detailsUrl` / `startedAt` 每次重跑都变——任何抖动字段进了指纹,gate 就会永远
 * 判「有变化」,等于没装。反过来漏一个字段的后果只是「该唤起没唤起」,方向上
 * 宁可漏也不要抖。
 *
 * 注意 CI 状态变化不会更新 PR 的 updatedAt,review thread 的 resolve 也不一定会,
 * 所以 checks 与 threads 摘要必须各自进指纹,不能只靠 updatedAt。
 *
 * **合并态字段(mergeable / mergeStateStatus / mergeableState)与其推导物(verdict、
 * 合并态类 blockers)刻意不进指纹**:GitHub 在 base 移动等时机异步重算合并态,窗口内
 * 这些字段会瞬时变成 UNKNOWN/null 再变回来 —— 一次重算 = 成对的无谓唤起(2026-07-30
 * 实测:一个 PR 三连无变化唤起、另一个空转 21 轮,单轮 agent turn 可达数美元)。真正值得
 * 唤起的合并态信号只有「出现/解除真实冲突」,由 normalizeConflicting 归一提供:未知
 * 窗口沿用上次已知值(lastKnownConflicting,由状态文件跨轮携带),不抖。verdict 与
 * blockers 的其余信息量(checks、threads、reviewDecision、draft、state)都已各自
 * 独立进指纹,排除它们不丢真实信号。
 */

/** 由合并态推导、会随 GitHub 异步重算瞬时翻转的 blocker,不进指纹(见上方说明)。 */
const MERGE_STATE_BLOCKERS = new Set([
  'mergeability_pending',
  'merge_state_unstable',
  'merge_conflict',
  'branch_behind_base',
  'branch_protection_blocked',
]);

/**
 * 把合并态归一成稳定布尔「是否存在真实冲突」:
 * - 明确冲突(GraphQL CONFLICTING / REST mergeable=false / mergeStateStatus DIRTY)→ true
 * - 明确无冲突(MERGEABLE / true,或合并态已算出且非 DIRTY)→ false
 * - 未知窗口(GitHub 正在重算)→ 沿用 lastKnownConflicting;没有历史值时当 false
 *   (宁可漏一次冲突提醒 —— 下轮算出后会作为真实变化放行 —— 也不要抖)
 */
export function normalizeConflicting(snap, lastKnownConflicting = null) {
  return conflictSignal(snap) ?? Boolean(lastKnownConflicting);
}

/** 合并态是否已算出(供 main 决定本轮要不要刷新 lastKnownConflicting)。 */
export function mergeSignalKnown(snap) {
  return conflictSignal(snap) !== null;
}

export function fingerprintPayload(snap, lastKnownConflicting = null) {
  const checks = snap.checksSummary ?? {};
  const mergeQueue = mergeQueueFingerprint(snap.mergeQueue);
  const threads = snap.reviewThreads ?? {};
  const runNames = (runs) =>
    (runs ?? [])
      .map((r) => `${r?.name ?? ''}:${r?.status ?? ''}:${r?.conclusion ?? ''}`)
      .sort();

  return {
    updatedAt: snap.updatedAt ?? null,
    latestCommitOid: snap.latestCommitOid ?? null,
    // Queue position/time estimates are noise. No queue preserves the old fingerprint.
    ...(mergeQueue ? { mergeQueue } : {}),
    state: snap.state ?? null,
    closed: Boolean(snap.closed),
    merged: Boolean(snap.merged),
    isDraft: Boolean(snap.isDraft),
    reviewDecision: snap.reviewDecision ?? null,
    conflicting: normalizeConflicting(snap, lastKnownConflicting),
    blockers: [...(snap.blockers ?? [])].filter((b) => !MERGE_STATE_BLOCKERS.has(b)).sort(),
    checks: {
      total: checks.total ?? null,
      totalCount: checks.totalCount ?? null,
      pending: checks.pending ?? null,
      failed: checks.failed ?? null,
      actionRequired: checks.actionRequired ?? null,
      unavailable: Boolean(checks.unavailable),
      truncated: Boolean(checks.truncated),
      pendingRuns: runNames(checks.pendingRuns),
      failingRuns: runNames(checks.failingRuns),
      actionRequiredRuns: runNames(checks.actionRequiredRuns),
    },
    threads: {
      totalCount: threads.totalCount ?? null,
      activeUnresolvedCount: threads.activeUnresolvedCount ?? null,
      outdatedUnresolvedCount: threads.outdatedUnresolvedCount ?? null,
      rawUnresolvedCount: threads.rawUnresolvedCount ?? null,
      truncated: Boolean(threads.truncated),
      // 每条 thread:id + 解决态 + 评论数 + 最新评论时间,足够捕捉新回复与 resolve
      nodes: (threads.nodes ?? [])
        .map((t) => {
          const comments = t?.comments ?? [];
          const latest = comments
            .map((c) => c?.updatedAt ?? c?.createdAt ?? '')
            .sort()
            .at(-1);
          return [
            t?.id ?? '',
            t?.isResolved ? 1 : 0,
            t?.isOutdated ? 1 : 0,
            comments.length,
            latest ?? '',
          ].join('|');
        })
        .sort(),
    },
    reviews: (snap.reviews ?? [])
      .map((r) => `${r?.id ?? ''}:${r?.state ?? ''}:${r?.submittedAt ?? ''}:${r?.updatedAt ?? ''}`)
      .sort(),
    comments: (snap.comments ?? [])
      .map((c) => `${c?.id ?? ''}:${c?.updatedAt ?? c?.createdAt ?? ''}`)
      .sort(),
  };
}

export function fingerprint(snap, lastKnownConflicting = null) {
  return createHash('sha256')
    .update(JSON.stringify(fingerprintPayload(snap, lastKnownConflicting)))
    .digest('hex');
}

/**
 * 每个顶层指纹成分的短哈希。随状态文件逐轮保存,放行时与上一轮所见对比,把
 * 「这次到底是哪个字段变了」写进 detail —— 若再有抖动字段混进指纹,run 记录里
 * 一眼可见,不用再靠事后连抓两份快照推断(2026-07-30 的排障教训)。
 */
export function fingerprintFieldHashes(snap, lastKnownConflicting = null) {
  return Object.fromEntries(
    Object.entries(fingerprintPayload(snap, lastKnownConflicting)).map(([k, v]) => [
      k,
      createHash('sha256').update(JSON.stringify(v ?? null)).digest('hex').slice(0, 12),
    ]),
  );
}

/** 与上一轮所见的逐字段哈希对比;旧状态还没有 fieldHashes 时返回 null(不猜)。 */
function diffFingerprintFields(prevFields, currentFields) {
  if (!prevFields || typeof prevFields !== 'object') return null;
  const keys = new Set([...Object.keys(prevFields), ...Object.keys(currentFields)]);
  const changed = [...keys].filter((k) => prevFields[k] !== currentFields[k]).sort();
  return changed.length ? changed.join(',') : null;
}

/* ── 事件 ─────────────────────────────────────────────────────────────── */

const isoAt = (ms) => new Date(ms).toISOString();

/**
 * PR 上的全部留言:顶层评论、有内容或有结论的 review、review thread 里的评论。只有内容的
 * 「COMMENTED」空 review 不单列 —— 它的内容就是 thread 里的那几条评论。
 * - 人工编辑、行内 review thread 中任意作者的编辑、已提交 review 正文编辑都算新留言；
 * - 已知审查机器人改写顶层评审评论且可见正文发生变化时也算新留言（Codex 无发现状态更新除外）；
 * - 普通部署/覆盖率等非审查机器人改写顶层状态评论仍不唤起。
 */
const MAX_HISTORICAL_REMARKS = 500;
const CODEX_BOT_KEY = 'chatgpt-codex-connector';

function visibleBodyText(body) {
  // 去掉渲染时看不见的部分:HTML 注释与 Markdown 链接定义行(机器人常用它们藏元数据)
  return String(body ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/^\s*\[[^\]\n]+\]:[^\n]*$/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function visibleBodyDigest(body) {
  return createHash('sha256').update(visibleBodyText(body)).digest('hex').slice(0, 12);
}

// The published Codex status comment has fixed prose and a status row. Match
// the entire visible body so an appended review note cannot be silenced.
const CODEX_SUMMARY_START = '<details> <summary><strong>Codex Review Summary</strong>: ✅ Completed</summary>'
  + ' This comment shows the latest Codex review activity on this pull request.'
  + ' | Review | Status | Commit | Review trigger | | --- | --- | --- | --- | ';
const CODEX_SUMMARY_END = ' <details> <summary>ℹ️ About Codex in GitHub</summary> <br/>'
  + ' [Your team has set up Codex to review pull requests in this repo](https://chatgpt.com/codex/cloud/settings/general).'
  + ' Reviews are triggered when you - Open a pull request for review - Mark a draft as ready'
  + ' - Comment "@codex review" or "@codex security review".'
  + ' Codex reacts with 👀 while any review is running, comments if it has suggestions,'
  + ' and reacts with 👍 once all reviews finish with no findings. </details> </details>';

function isCodexStatusTable(body, head) {
  if (!body.startsWith(CODEX_SUMMARY_START) || !body.endsWith(CODEX_SUMMARY_END)) return false;
  const row = body.slice(CODEX_SUMMARY_START.length, -CODEX_SUMMARY_END.length);
  const match = /^\| 📝 \*\*Code Review\*\* \| ✅ \*\*Completed\*\* <relative-time datetime="([0-9TZ:.+-]+)">\1<\/relative-time> \| `([a-f0-9]{7,40})` \| PR opened \|$/.exec(row);
  return Boolean(match && head.startsWith(match[2]));
}

function isCleanCodexSummaryComment(comment, head) {
  if (!comment?.authorIsBot || botKey(comment?.author) !== CODEX_BOT_KEY) return false;
  const tracks = Object.values(parseCodexReviewState(comment.body) ?? {});
  const completed = t => t?.commit_sha === head && t.status === 'completed'
    && t.has_any_findings === false && t.has_unresolved_findings === false;
  const inactive = t => t?.commit_sha === null && t.status === null
    && t.has_any_findings === null && t.has_unresolved_findings === null;
  const body = visibleBodyText(comment.body);
  return Boolean(head) && tracks.some(completed) && tracks.every(t => completed(t) || inactive(t))
    && (comment.body.match(/codex-review-state:v1/g) ?? []).length === 1
    && (/^(?:### Codex Review\s*)?(?:No (?:findings|issues|suggestions)(?: found)?[.!]?)?$/i.test(body)
      || (comment.body.includes('<!-- codex-pull-request-review-summary -->') && isCodexStatusTable(body, head)));
}

function quietCiRemark(r, snap) {
  if (isBareApprovalRemark(r)) return true;
  if (r.source !== 'comment' || !r.authorIsBot || !snap.latestCommitOid) return false;
  if (isCleanCodexSummaryComment(r, snap.latestCommitOid)) return true;
  return botKey(r.author) === 'greptile-apps' && r.body.includes('<!-- greptile_summary -->')
    && /^Confidence Score: 5\/5$/i.test(visibleBodyText(r.body))
    && snap.reviews?.some(review => review.authorIsBot && botKey(review.author) === 'greptile-apps'
      && review.commitOid === snap.latestCommitOid && isBareApprovalRemark(review));
}

function effectiveReviewerBotSet(snap, reviewerBots) {
  const set = new Set(reviewerBotsOf(snap));
  for (const bot of reviewerBots ?? []) {
    const key = botKey(bot);
    if (key) set.add(key);
  }
  for (const bot of snap?.requestedReviewerBots ?? []) {
    const key = botKey(bot);
    if (key) set.add(key);
  }
  return set;
}

export function remarksOf(snap, { reviewerBots } = {}) {
  const out = [];
  const reviewerBotSet = effectiveReviewerBotSet(snap, reviewerBots);
  for (const c of snap?.comments ?? []) {
    const authorIsBot = Boolean(c?.authorIsBot);
    const isReviewerBot = authorIsBot && reviewerBotSet.has(botKey(c?.author));
    const codex = authorIsBot && botKey(c.author) === CODEX_BOT_KEY;
    const trackBotEdit = isReviewerBot || codex || (authorIsBot && botKey(c.author) === 'greptile-apps');
    const at = !authorIsBot || trackBotEdit
      ? (c?.updatedAt ?? c?.createdAt)
      : (c?.createdAt ?? c?.updatedAt);
    const body = c?.body ?? '';
    out.push({
      source: 'comment',
      id: c?.id,
      author: c?.author,
      authorIsBot,
      authorAssociation: c?.authorAssociation ?? null,
      at,
      body,
      bodyDigest: codex ? createHash('sha256').update(body).digest('hex').slice(0, 12) : visibleBodyDigest(body),
      editRequiresBodyChange: trackBotEdit,
      path: null,
      url: c?.url ?? null,
    });
  }
  for (const r of snap?.reviews ?? []) {
    const body = String(r?.body ?? '').trim();
    if (!body && ['COMMENTED', 'PENDING'].includes(r?.state)) continue;
    out.push({
      source: 'review',
      id: r?.id,
      author: r?.author,
      authorIsBot: Boolean(r?.authorIsBot),
      authorAssociation: r?.authorAssociation ?? null,
      at: r?.updatedAt ?? r?.submittedAt,
      body,
      bodyDigest: visibleBodyDigest(body),
      state: r?.state ?? null,
      commitOid: r?.commitOid ?? null,
      path: null,
      url: r?.url ?? null,
    });
  }
  for (const t of snap?.reviewThreads?.nodes ?? []) {
    for (const c of t?.comments ?? []) {
      const body = c?.body ?? '';
      out.push({
        source: 'thread',
        id: c?.id,
        author: c?.author,
        authorIsBot: Boolean(c?.authorIsBot),
        authorAssociation: c?.authorAssociation ?? null,
        at: c?.updatedAt ?? c?.createdAt,
        body,
        bodyDigest: visibleBodyDigest(body),
        path: t?.path ?? null,
        threadResolved: Boolean(t?.isResolved),
        threadOutdated: Boolean(t?.isOutdated),
        url: c?.url ?? null,
      });
    }
  }
  return out.filter((r) => r.id && Number.isFinite(Date.parse(r.at ?? '')));
}

function buildNextSeenRemarks(prevSeen, allRemarks) {
  // The snapshot bounds the current window. Evicting visible IDs makes them look like
  // newly published backdated replies the next time the same snapshot is read.
  const current = Object.fromEntries(allRemarks.map((r) => [
    r.id,
    r.source === 'comment' && r.authorIsBot && r.bodyDigest ? { at: r.at, digest: r.bodyDigest } : { at: r.at },
  ]));
  const historical = Object.entries(prevSeen ?? {}).filter(([id]) => !Object.hasOwn(current, id));
  if (historical.length > MAX_HISTORICAL_REMARKS) {
    historical.sort((a, b) => (Date.parse(b[1]?.at ?? '') || 0) - (Date.parse(a[1]?.at ?? '') || 0));
  }
  return { ...Object.fromEntries(historical.slice(0, MAX_HISTORICAL_REMARKS)), ...current };
}

function canDetectBackdatedRemark(r, snap) {
  if (r.source === 'thread') return !snap?.reviewThreads?.truncated;
  if (r.source === 'review') return (snap?.reviews?.length ?? 0) < 50;
  if (r.source === 'comment') return !(Number(snap?.commentsOmitted) > 0);
  return false;
}

/**
 * 判断一轮新留言里是否包含「不得被自动合并/静默入队跳过」的实质反馈：
 * - 任何非空批准的人类留言（顶层评论、评审正文、行内回复，含已解决/过时线程中的新回复）；
 * - 任何新的行内 review thread 留言；
 * - 任何非空批准的评审（CHANGES_REQUESTED、带正文的 COMMENTED、带可执行意见的 APPROVED）；
 * - 审查机器人在当前 head 未批准时发表的非无发现顶层评论。
 */
export function hasBlockingAutoMergeRemarks(events, snap, reviewerBots = []) {
  const head = snap?.latestCommitOid ?? null;
  const reviewerBotSet = effectiveReviewerBotSet(snap, reviewerBots);
  const approvedBotsOnHead = new Set(
    (snap?.reviews ?? [])
      .filter((r) => r?.authorIsBot && String(r?.state ?? '').toUpperCase() === 'APPROVED' && (!head || !r.commitOid || r.commitOid === head))
      .map((r) => botKey(r.author))
      .filter(Boolean),
  );
  for (const event of events ?? []) {
    if (event.kind !== 'remarks') continue;
    for (const r of event.remarks ?? []) {
      if (!r.authorIsBot) {
        if (!isBareApprovalRemark(r)) return true;
        continue;
      }
      if (r.source === 'thread') return true;
      if (r.source === 'review') {
        if (isBareApprovalRemark(r)) continue;
        const state = String(r.state ?? '').toUpperCase();
        if (state === 'CHANGES_REQUESTED' || state === 'APPROVED') return true;
        if (visibleBodyText(r.body).length > 0) return true;
        continue;
      }
      if (r.source === 'comment' && reviewerBotSet.has(botKey(r.author))) {
        if (approvedBotsOnHead.has(botKey(r.author))) continue;
        if (isCleanCodexSummaryComment(r, head)) continue;
        if (visibleBodyText(r.body).length > 0) return true;
      }
    }
  }
  return false;
}

const queueProblemsOf = (snap) =>
  [...new Set((snap?.mergeQueue?.blockers ?? []).filter((b) => b !== 'merge_queue_pending'))].sort();

/**
 * 新跟进的起点:检查从空白开始(这样失败、全部通过都会报一次),评论从首次检查前一个调度
 * 间隔起算 —— 开始跟进的那一轮 agent 已经处理过更早的评论。
 */
export function freshWatch(snap, now) {
  return {
    headSha: null,
    failedChecks: [],
    passed: false,
    passedChecks: [],
    owedChecks: [],
    remarksThrough: isoAt(now - FIRST_CHECK_LOOKBACK_MS),
    remarkIds: [],
    conflicting: false,
    isDraft: Boolean(snap?.isDraft),
    queueProblems: [],
    wakes: 0,
    checksAwaitedSince: null,
    everHadChecks: false,
    baseSha: null,
  };
}

/**
 * 对比已确认的 watch 与这次快照,算出要告诉 agent 的事件和下一份 watch(纯函数)。规则与 T3 Code
 * 一致:每个 head 上新失败的检查(按名字)、必需检查全部通过(没有必需检查时看全部)、别人的新
 * 留言、开始冲突、新 head 迟迟没有检查;另加草稿转换与合并队列出问题。
 */
export function evaluateWatch(watch, snap, now, lastKnownConflicting = null, { reviewerBots, rule = 'default' } = {}) {
  const events = [];
  const headSha = snap?.latestCommitOid ?? null;
  const headMoved = headSha !== watch.headSha;
  let inventoryRecoveryOwed = !headMoved && Boolean(watch.inventoryRecoveryOwed);
  if (inventoryRecoveryOwed && !snap.gate?.requiredChecksUnavailable && snap.verdict === 'READY') {
    events.push({ kind: 'rules-recovered' });
    inventoryRecoveryOwed = false;
  }

  // 读不到检查时(快照标了 unavailable)保留原状态,不把「没读到」当成「没有检查」。
  let failedChecks = headMoved ? [] : watch.failedChecks ?? [];
  let passed = headMoved ? false : Boolean(watch.passed);
  let passedChecks = headMoved ? [] : watch.passedChecks ?? [];
  let owedChecks = headMoved ? [] : watch.owedChecks ?? [];
  const priorChecks = !headMoved && watch.waitFacts?.complete ? watch.waitFacts.checks ?? [] : [];
  const heldFailures = headMoved ? {} : watch.heldFailureAttempts ?? {};
  let rerunningChecks = headMoved ? [] : watch.rerunningChecks ?? [];
  let failureCompletionOwed = !headMoved && (watch.failureCompletionOwed ??
    (priorChecks.some((c) => c.outcome === 'failed') && priorChecks.some((c) => c.outcome === 'pending')));
  const checksUnavailable = Boolean(snap?.checksSummary?.unavailable);
  const checks = checksUnavailable ? [] : (snap?.checks ?? []).filter((c) => c?.name);
  if (checks.length > 0) {
    // A pending rerun can still share its Actions run ID with other red jobs.
    const finished = new Set(priorChecks.filter((c) => c.outcome !== 'pending').map(checkKey));
    rerunningChecks = checks.filter((c) => {
      const key = checkKey(c);
      return checkOutcome(c) === 'pending' &&
        (finished.has(key) || Object.hasOwn(heldFailures, key) || rerunningChecks.includes(key));
    }).map(checkKey);
    const failed = checks.filter((c) => checkOutcome(c) === 'failed');
    // Two workflows can each have a check with the same name: remember failures per workflow too.
    // (An entry stored by an older version is a bare name and still matches by name.)
    const failedKey = (c) => (c.workflowName ? `${c.workflowName}\u0000${c.name}` : c.name);
    // A rerun can finish between two reads without ever being observed as pending.
    const priorFailures = new Map(priorChecks.filter((c) => c.outcome === 'failed').map((c) => [checkKey(c), c.attempt]));
    const newlyFailed = failed.filter((c) => {
      const prior = priorFailures.get(checkKey(c));
      return prior ? prior !== checkAttempt(c) : !failedChecks.includes(failedKey(c)) && !failedChecks.includes(c.name);
    });
    if (newlyFailed.length > 0) events.push({ kind: 'checks-failed', failed: newlyFailed });
    failedChecks = failed.map(failedKey);
    // Report the end of the batch once if a failure was seen before all checks finished.
    // Keep the obligation through partial or unavailable reads and on the acknowledged watch.
    if (!snap.gate?.truncated && !snap.checksSummary?.truncated) {
      const pending = checks.some((c) => checkOutcome(c) === 'pending');
      if (newlyFailed.length && pending) failureCompletionOwed = true;
      if (!pending && failureCompletionOwed) {
        if (failed.length) events.push({ kind: 'checks-finished', count: checks.length, failed });
        failureCompletionOwed = false;
      }
    }

    const required = checks.filter((c) => c.required === true);
    const gate = required.length > 0 ? required : checks;
    const passedNow = gate.every((c) => checkOutcome(c) === 'passed');
    const gateNames = gate.map((c) => c.name);
    const told = passed && passedChecks.length === 0 ? gateNames : passedChecks;
    // 必需检查可能在两次检查之间新增;没有必需检查时不理会非必需检查的增减。
    const gateGrew = required.length > 0 && gateNames.some((name) => !told.includes(name));
    // 必需检查通过时仍在跑的其它检查,全部结束时再报一次;之后它们怎么变都不再唤起。
    const owed = passedNow && passed
      ? checks.filter((c) => c.required !== true && owedChecks.includes(c.name)).map((c) => c.name)
      : [];
    const settled = failed.length === 0 && checks.every((c) => checkOutcome(c) !== 'pending');
    owedChecks = owed;
    if (passedNow && (!passed || gateGrew)) {
      events.push({ kind: 'checks-passed', count: gate.length, required: required.length > 0 });
      owedChecks = required.length > 0
        ? checks.filter((c) => c.required !== true && checkOutcome(c) === 'pending').map((c) => c.name)
        : [];
    } else if (settled && owed.length > 0) {
      events.push({ kind: 'checks-passed', count: checks.length, required: false });
      owedChecks = [];
    }
    passed = passedNow;
    passedChecks = passedNow ? gateNames : [];
  }

  // 这个 PR 以前跑过检查,新 head 却迟迟没有任何检查:可能没触发,也可能被禁用了。
  const everHadChecks = Boolean(watch.everHadChecks) || checks.length > 0;
  let checksAwaitedSince = watch.checksAwaitedSince ?? null;
  let noChecksReminded = Boolean(watch.noChecksReminded);
  const missingRequired = checks.some((c) => c.expected === true);
  const runningActual = checks.some(c => !c.expected && checkOutcome(c) === 'pending');
  if (watch.everHadChecks || missingRequired) {
    // 计时从 head 前进的那一刻开始,哪怕这一轮检查读不到:watch.headSha 会随之推进,
    // 之后 headMoved 不会再为 true,读取恢复时才起算就永远起算不了。
    if (headMoved) checksAwaitedSince = isoAt(now);
    if (missingRequired && runningActual) checksAwaitedSince = isoAt(now);
    // 同一提交上新增(或恢复读取后首次发现)的缺失必需检查:首次看到就起算。提醒过一次后
    // 不再重新起算,直到缺失项补齐或 head 前进。
    if (headMoved || !missingRequired) noChecksReminded = false;
    if (missingRequired && !noChecksReminded && checksAwaitedSince === null && !checksUnavailable) checksAwaitedSince = isoAt(now);
    if (!checksUnavailable) {
      if (checks.length > 0 && !missingRequired) checksAwaitedSince = null;
      const awaitedMs = checksAwaitedSince === null ? 0 : now - Date.parse(checksAwaitedSince);
      if (awaitedMs >= NO_CHECKS_MS && !runningActual) {
        events.push({ kind: 'no-checks', minutes: Math.round(awaitedMs / 60_000), ...(missingRequired ? { missing: checks.filter(c => c.expected).map(c => c.name) } : {}) });
        checksAwaitedSince = null;
        noChecksReminded = true;
      }
    }
  }

  // 别人的新留言;自己账号(agent 就用它回复)的不算。用 seenRemarks 按 id 追踪已见留言，
  // 同时保留 remarksThrough/remarkIds 兼容旧状态：既捕获晚提交 pending review 的回溯行评，
  // 也捕获人工、行内线程与审查机器人的正文编辑。
  const own = String(snap?.viewer ?? '').toLowerCase();
  const through = Date.parse(watch.remarksThrough) || 0;
  const prevSeen = watch.seenRemarks && typeof watch.seenRemarks === 'object' ? watch.seenRemarks : null;
  const allRemarks = remarksOf(snap, { reviewerBots });
  const fresh = allRemarks.filter((r) => {
    // custom 规则把本机账号自己的回复也交给脚本判断。
    if (rule === 'default' && own && String(r.author ?? '').toLowerCase() === own) return false;
    const at = Date.parse(r.at);
    const prev = prevSeen ? prevSeen[r.id] : null;
    if (prev) {
      const prevAt = Date.parse(prev.at ?? '') || 0;
      if (at <= prevAt) return false;
      if (r.editRequiresBodyChange && prev.digest && r.bodyDigest === prev.digest) return false;
      return true;
    }
    if (at > through || (at === through && !(watch.remarkIds ?? []).includes(r.id))) return true;
    return prevSeen !== null && canDetectBackdatedRemark(r, snap);
  }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (fresh.length > 0) events.push({ kind: 'remarks', remarks: fresh });
  const latest = Math.max(through, ...fresh.map((r) => Date.parse(r.at)));
  const atLatest = fresh.filter((r) => Date.parse(r.at) === latest);
  const remarksThrough = latest === through ? watch.remarksThrough : isoAt(latest);
  const remarkIds = [...(latest === through ? watch.remarkIds ?? [] : []), ...atLatest.map((r) => r.id)];
  const seenRemarks = buildNextSeenRemarks(prevSeen, allRemarks);

  // 合并态未知(GitHub 还在算)时沿用上次的结论,只有明确的答案才清除冲突。
  const conflicting = normalizeConflicting(snap, lastKnownConflicting ?? Boolean(watch.conflicting));
  if (conflicting && !watch.conflicting) events.push({ kind: 'conflicting' });

  const isDraft = Boolean(snap?.isDraft);
  if (isDraft !== Boolean(watch.isDraft)) events.push({ kind: isDraft ? 'draft-entered' : 'draft-exited' });

  // 检查失败期间盯住 base 分支:base 前进了(可能修掉了导致失败的基线问题)就报一次,
  // agent 去合并 base 或重跑。没有失败时不看 base,base 的日常前进不会唤起。
  const baseNow = snap?.baseCommitOid ?? null;
  let baseSha = null;
  if (failedChecks.length > 0 && baseNow) {
    if (watch.baseSha && baseNow !== watch.baseSha && !headMoved) events.push({ kind: 'base-moved', sha: baseNow });
    baseSha = baseNow;
  }

  const queueProblems = queueProblemsOf(snap);
  if (queueProblems.some((b) => !(watch.queueProblems ?? []).includes(b))) {
    events.push({ kind: 'merge-queue', blockers: queueProblems, reason: snap?.mergeQueue?.reason ?? null });
  }

  const commentsOnly = events.length > 0 && events.every((e) => e.kind === 'remarks');
  const progress = headMoved || (events.length > 0 && !commentsOnly);
  const wakes = (progress ? 0 : Number(watch.wakes) || 0) + (commentsOnly ? 1 : 0);
  return {
    events,
    exhausted: commentsOnly && wakes >= COMMENT_WAKE_LIMIT,
    next: {
      headSha, failedChecks, passed, passedChecks, owedChecks, failureCompletionOwed, remarksThrough, remarkIds, seenRemarks,
      conflicting, isDraft, queueProblems, wakes, checksAwaitedSince, noChecksReminded, everHadChecks, baseSha,
      waitFacts: waitFacts(snap), inventoryRecoveryOwed,
      ...(rerunningChecks.length ? { rerunningChecks } : {}),
      // A filtered rule may hide substantive feedback from the model, but it
      // must never erase the merge-safety waterline. Keep it until an explicit
      // follow-up state transition handles the feedback.
      ...(Array.isArray(watch.autoMergeBlockedByFilteredRemarks) && watch.autoMergeBlockedByFilteredRemarks.length
        ? { autoMergeBlockedByFilteredRemarks: watch.autoMergeBlockedByFilteredRemarks } : {}),
    },
  };
}

/** 从旧版状态升级时的起点:把这次快照里的一切当作已知,不补报旧事。 */
export function watchFromSnapshot(snap, now, lastKnownConflicting = null) {
  const base = { ...freshWatch(snap, now), remarksThrough: isoAt(0), conflicting: normalizeConflicting(snap, lastKnownConflicting) };
  const { next } = evaluateWatch(base, snap, now, lastKnownConflicting);
  return { ...next, queueProblems: queueProblemsOf(snap), wakes: 0, checksAwaitedSince: null };
}

function snippet(body) {
  const text = visibleBodyText(body);
  return text.length <= SNIPPET_LENGTH ? text : `${text.slice(0, SNIPPET_LENGTH - 3)}...`;
}

function listed(items, line) {
  const lines = items.slice(0, LISTED_ITEMS).map(line);
  if (items.length > LISTED_ITEMS) lines.push(`  - and ${items.length - LISTED_ITEMS} more`);
  return lines;
}

/** 唤起 agent 时附上的「发生了什么」:具体到检查名、留言人和片段、链接,agent 不必再从头翻。 */
export function eventReport(events, snap, exhausted = false) {
  const commit = snap?.latestCommitOid ? ` on ${String(snap.latestCommitOid).slice(0, 7)}` : '';
  const base = snap?.baseRefName || 'the base branch';
  const lines = [];
  for (const e of events) {
    if (e.kind === 'checks-failed') {
      lines.push(`- Checks failed${commit}:`, ...listed(e.failed, (c) => {
        const outcome = String(c.conclusion ?? c.status ?? '').toLowerCase();
        return `  - ${c.name}${outcome && outcome !== 'failure' ? ` (${outcome})` : ''}${c.detailsUrl ? ` ${c.detailsUrl}` : ''}`;
      }));
    } else if (e.kind === 'checks-finished') {
      lines.push(`- All ${e.count} checks finished${commit}; ${e.failed.length} still failed:`,
        ...listed(e.failed, (c) => `  - ${c.workflowName ? c.workflowName + ' / ' : ''}${c.name}${c.detailsUrl ? ' ' + c.detailsUrl : ''}`));
    } else if (e.kind === 'rules-recovered') {
      lines.push('- Required-check rules are readable again. Reassess the previously withheld ready-to-merge result.');
    } else if (e.kind === 'checks-passed') {
      lines.push(`- All ${e.count} ${e.required ? 'required ' : ''}${e.count === 1 ? 'check' : 'checks'} passed${commit}.`);
    } else if (e.kind === 'remarks') {
      lines.push(`- ${e.remarks.length} new ${e.remarks.length === 1 ? 'comment' : 'comments'}:`, ...listed(e.remarks, (r) => {
        const body = snippet(r.body);
        const said = body ? `"${body}"` : String(r.state ?? 'reviewed').toLowerCase();
        return `  - ${r.author ?? 'someone'}${r.path ? ` on ${r.path}` : ''}: ${said}${r.url ? ` ${r.url}` : ''}`;
      }));
    } else if (e.kind === 'no-checks') {
      lines.push(e.missing?.length
        ? `- Required checks have not registered${commit} after ${e.minutes} minutes: ${e.missing.join(', ')}. Check whether they were triggered.`
        : `- No checks have reported${commit} after ${e.minutes} minutes, although this PR ran checks before. They may not have been triggered.`);
    } else if (e.kind === 'conflicting') {
      if (e.unresolvedAfterResume) {
        const repeatedNote = e.repeated
          ? ' Repeated --resume calls without a pushed commit will not clear this blocker: notify the user (schedule_notify_current_run) if human intervention is genuinely required.'
          : '';
        lines.push(`- Merge conflicts remain unresolved${commit} after --resume (no new commit was pushed). Merge ${base} into this branch to resolve the conflicts and push; do not use --resume without pushing a fix.${repeatedNote}`);
      } else {
        lines.push(`- The branch now conflicts with ${base}.`);
      }
    } else if (e.kind === 'draft-entered') {
      lines.push('- The PR was converted to a draft.');
    } else if (e.kind === 'draft-exited') {
      lines.push('- The PR left draft and is ready for review.');
    } else if (e.kind === 'worktree') {
      lines.push('- Check the bound worktree: ' + e.reason + '. Verify ownership and activity before acting. No new permissions.');
    } else if (e.kind === 'wait-changed') {
      lines.push(`- The wait condition changed: ${e.changes.join(', ')}. Reassess what can proceed.`);
    } else if (e.kind === 'head-changed') {
      lines.push(`- New commit ${String(e.sha).slice(0, 7)}.`);
    } else if (e.kind === 'base-moved') {
      const uncoveredNote = e.uncovered?.length
        ? ` Active baseline wait does not cover failing check(s): ${e.uncovered.join(', ')} — include all baseline failures in --wait checks to absorb unrelated ${base} commits.`
        : '';
      lines.push(`- ${base} moved to ${String(e.sha).slice(0, 7)} while checks are failing${commit}. If the failure came from ${base}, check for its fix on the updated base; if present, merge, verify and push, then confirm CI starts on the new head. Re-running the old head does not bring in the fix.${uncoveredNote}`);
    } else if (e.kind === 'merge-queue') {
      lines.push(`- Merge queue problem: ${e.blockers.join(', ')}${e.reason ? ` (reason: ${e.reason})` : ''}.`);
    } else if (e.kind === 'auto-merge-notice') {
      lines.push(`- ${e.detail}`);
      if (e.remarks?.length) lines.push(eventReport([{ kind: 'remarks', remarks: e.remarks }], snap));
    }
  }
  if (exhausted) {
    lines.push(`- This is the ${COMMENT_WAKE_LIMIT}th update in a row with only comments. Stop following: delete this schedule and tell the user why.`);
  }
  return lines.join('\n');
}

function checkEventIdentity(c) {
  const name = c.workflowName ? `${c.workflowName}\u0000${c.name}` : c.name;
  return `${name}@${checkAttempt(c)}`;
}

/** 这次要报的事件的身份:同一批事件重复放行才算重试。纳入提交 SHA 与检查运行身份,确保新提交或重跑同名失败必破静默。 */
function eventKey(events, headSha = '') {
  const parts = events.map((e) => {
    if (e.kind === 'checks-failed') return `${e.kind}:${e.failed.map(checkEventIdentity).sort().join(',')}`;
    if (e.kind === 'checks-finished') return `${e.kind}:${e.count}:${e.failed.map(checkEventIdentity).sort().join(',')}`;
    if (e.kind === 'remarks') return `${e.kind}:${e.remarks.map((r) => `${r.id}@${r.at}`).sort().join(',')}`;
    if (e.kind === 'merge-queue') return `${e.kind}:${e.blockers.join(',')}`;
    if (e.kind === 'wait-changed') return `${e.kind}:${e.signature}`;
    if (e.kind === 'base-moved') return `${e.kind}:${e.sha}`;
    if (e.kind === 'auto-merge-notice' || e.kind === 'worktree') return e.key;
    return e.kind;
  });
  if (headSha) parts.push(`head:${headSha}`);
  return createHash('sha256').update(parts.sort().join('\n')).digest('hex').slice(0, 16);
}

function filteredRemarksNotice(snap, ids, pending, reviewerBots) {
  const batch = new Set(pending?.filteredNoticeIds ?? ids);
  // Never confirm comments that could not be shown (GitHub's bounded
  // snapshot, or more comments than we can include in one report).
  const remarks = remarksOf(snap, { reviewerBots })
    .filter((remark) => batch.has(remark.id)).slice(0, LISTED_ITEMS);
  const remarkIds = pending?.filteredNoticeIds ?? remarks.map((remark) => remark.id).sort();
  const hash = createHash('sha256').update(JSON.stringify(remarkIds.length ? remarkIds : [...batch].sort())).digest('hex');
  return {
    kind: 'auto-merge-notice',
    key: pending?.autoMergeNoticeKey ?? `auto-merge:filtered:${snap.latestCommitOid}:${hash}`,
    reason: 'auto-merge-filtered-remarks',
    detail: remarks.length
      ? 'Auto-merge paused because of unhandled comments. Handle the feedback, then confirm with --ack or --resume.'
      : 'Auto-merge paused because of unhandled comments. The comments are not in the current snapshot; review the PR on GitHub. This notice cannot clear feedback it did not show.',
    remarks,
    remarkIds,
  };
}

function autoMergeNoticeFor(attempt) {
  if (!attempt) return null;
  const { sha, status, reason } = attempt;
  let detail;
  if (status === 'ineligible') {
    detail = `auto-merge unavailable (${reason}); check branch rules or account permissions`;
  } else if (status === 'rejected') {
    detail = `auto-merge rejected (${reason}); will not retry this head`;
  } else if (status === 'unknown') {
    detail = `auto-merge outcome unknown (${reason}); check PR status manually, will not auto-retry this head`;
  } else {
    return null;
  }
  return { kind: 'auto-merge-notice', key: `auto-merge:${sha}:${status}:${reason}`, reason: `auto-merge-${status}`, detail };
}

/**
 * 决策(纯函数,可测)。返回本轮退出码与**下一轮状态**,由 main 原样落库:
 *   { exitCode, reason, detail, report, fingerprint,
 *     nextWatch, nextPendingWatch, nextPendingKey, nextPendingCount, nextRetryBackoffUntil, keepNextAllowAt }
 *
 * 两段式:`watch` 是 agent 已确认处理完的基线(由 --ack / --defer 提升,或在没有新事件时直接
 * 前进),`pendingWatch` 是已放行、未确认的那一份。事件一律拿已确认的 watch 算,所以放行后
 * agent 没跑成时,同一批事件下一轮还在,会被重试。
 *
 * 优先级:
 *   1. merged / closed     → 放行:收口(汇报 + 删调度 + cleanup)必须有 agent 出场
 *   2. 快照被截断          → 放行:数据不全时不得判定「无变化」
 *   3. 只剩人工批准的等待  → 跳过并吸收变化(真实的检查失败、冲突不在此列)
 *   4. 有新事件            → 放行,附上事件清单;同一批事件未确认时按快速重试 + 退避重试
 *   5. 没有新事件          → 基线直接前进;defer 未到点、等人批准或空闲时跳过,
 *                            defer 到点或太久没唤起过(保底巡检)时放行一次
 */
export function decide(input) {
  const { snap, previous, settle } = input;
  const decision = decideFollowUp(input);
  const threads = snap.cleanup?.outdatedUnresolvedThreads;
  if ((input.rule && input.rule !== 'default') || !snap.latestCommitOid || snap.merged || snap.closed || snap.isDraft ||
      snap.gate?.truncated || !threads?.length) return decision;

  const ids = [...new Set(threads.map(thread => thread.id).filter(Boolean))].sort();
  if (!ids.length) return decision;
  const key = createHash('sha256').update(JSON.stringify([snap.latestCommitOid, ids])).digest('hex');
  if (key === previous?.outdatedCleanupKey) return decision;

  // Do not bypass the review settle window, technical waits, backoff, or
  // defer. Other work already released by the gate carries the same hint.
  const quietHumanWait = decision.reason === 'waiting' && decision.nextWait?.kind === 'human' &&
    !setsAside(decision.nextWait);
  const quietIdle = ['idle', 'waiting-human', 'blocked-human', 'ready-silent'].includes(decision.reason) &&
    (waitingOnHumans(snap) || isHumanOnlyReviewPending(snap) || !(snap.blockers ?? []).length);
  if (decision.exitCode !== EXIT_PASS && (settle?.open || (!quietHumanWait && !quietIdle))) return decision;

  const report = [
    '- Outdated unresolved review threads (cleanup only; verdict unchanged). Verify against current HEAD and follow the authorization and reply rules in fix-round.md steps 2 and 9.',
    ...listed(threads, (thread) => `  - ${thread.id}${thread.path ? ` on ${thread.path}` : ''}${thread.lastAuthor ? ` (last reply: ${thread.lastAuthor})` : ''}${thread.url ? ` ${thread.url}` : ''}`),
  ].join('\n');
  return {
    ...decision,
    ...(decision.exitCode === EXIT_PASS ? {} : {
      exitCode: EXIT_PASS,
      reason: 'outdated-thread-cleanup',
      detail: `${ids.length} outdated unresolved review thread(s); verdict=${snap.verdict}`,
    }),
    report: [decision.report, report].filter(Boolean).join('\n'),
    // This is a one-shot housekeeping hint, not an unacknowledged CI/review
    // event. A failed or deferred cleanup must not retry the same batch.
    nextOutdatedCleanupKey: key,
  };
}

function resolveBaselineWatch(previous, snap, now, lastKnownConflicting) {
  // 基线:新跟进从空白起;旧版 gate 留下的状态(只有指纹)从这次快照起,不补报旧事。
  const legacy = !previous?.watch && Boolean(previous?.fingerprint || previous?.pendingFingerprint);
  let baseline = previous?.watch
    ?? (legacy ? watchFromSnapshot(snap, now, lastKnownConflicting) : freshWatch(snap, now));
  // A takeover may retain only CI registration facts, not an acknowledged
  // watch. Fill the missing baseline fields using the current snapshot.
  if (previous?.watch && !previous.watch.remarksThrough) {
    baseline = { ...freshWatch(snap, now), ...previous.watch };
  }
  const pendingWatch = previous?.pendingWatch ?? null;
  // 规则故障提醒还没被确认就恢复了:待确认的那份记着「欠一次复核」,不能因为已确认的 watch
  // 没有这个标记而丢掉。
  if (pendingWatch?.inventoryRecoveryOwed === true && !baseline.inventoryRecoveryOwed
      && pendingWatch.headSha === baseline.headSha) {
    baseline = { ...baseline, inventoryRecoveryOwed: true };
  }
  return { baseline, legacy };
}

// Keep the acknowledged checks intact during a burst so every held failure can be delivered.
// Record their attempts separately so a rerun of a held check is distinguishable from a new shard.
const FAILURE_BATCH_MS = 20 * 60_000;
function batchableFailures(baseline, { events, next }, snap, waiting) {
  if (!baseline.failureCompletionOwed || baseline.headSha !== next.headSha ||
      !baseline.waitFacts?.complete || !next.waitFacts.complete ||
      !next.waitFacts.checks.some((c) => c.outcome === 'pending')) return null;

  const added = events.find((e) => e.kind === 'checks-failed')?.failed;
  if (!added?.length || events.some((e) => !['checks-failed', 'base-moved', 'wait-changed'].includes(e.kind))) return null;
  // A checks wait may name the very same shards. Never hold a different wait change.
  if (waiting.changed.length && (!waiting.checksPending || waiting.newlyFailedTargets.length !== waiting.changed.length ||
      !waiting.newlyFailedTargets.every((key) => added.some((c) => checkKey(c) === key)))) return null;

  const prior = new Map(baseline.waitFacts.checks.map((c) => [checkKey(c), c]));
  const run = (c) => String(c.detailsUrl ?? '').match(/^https:\/\/[^/]+\/[^/]+\/[^/]+\/actions\/runs\/\d+(?=\/|$)/)?.[0];
  const anchors = snap.checks.filter(c => {
    if (!c?.name) return false;
    const old = prior.get(checkKey(c));
    return run(c) && old?.outcome === 'failed' && checkOutcome(c) === 'failed' && old.attempt === checkAttempt(c);
  });
  // A run can also contain unrelated jobs. Only collect sibling shards and rollups.
  const shard = / \([^()]*\d+\/\d+\)$/;
  const family = name => name.replace(/^(Linux|Windows|macOS) /i, '').replace(shard, '');
  const summary = /^(verify(?:-checks)?|aggregate|summary)$/i;
  const sameRun = added.every((c) => {
    const key = checkKey(c);
    const heldAttempt = baseline.heldFailureAttempts?.[key];
    const related = anchors.some(old => run(old) === run(c) && old.workflowName === c.workflowName
      && (family(old.name) === family(c.name) || summary.test(c.name)
        || (summary.test(old.name) && (shard.test(c.name) || / unit tests$/i.test(c.name)))
        || (shard.test(old.name) && family(old.name).endsWith(' ' + family(c.name)))));
    return related && !baseline.rerunningChecks?.includes(key)
      && (heldAttempt === undefined || heldAttempt === checkAttempt(c))
      && (!prior.has(key) || prior.get(key).outcome === 'pending')
      && String(c.conclusion).toUpperCase() !== 'ACTION_REQUIRED';
  });
  return sameRun ? added : null;
}

function decideFollowUp({
  localEvent,
  snap,
  previous,
  now,
  maxPassAttempts = DEFAULT_MAX_PASS_ATTEMPTS,
  retryBackoffMs = DEFAULT_RETRY_BACKOFF_MINUTES * 60_000,
  minPassSpacingMs = DEFAULT_MIN_PASS_SPACING_MINUTES * 60_000,
  maxSilenceMs = DEFAULT_MAX_SILENCE_HOURS * 3_600_000,
  settle = null,
  autoMergeEnqueued = false,
  autoMergeAttempt = null,
  autoMergeFilteredNotice = null,
  readyAction = 'notify',
  reviewerBots = null,
  rule = 'default', ruleFile,
}) {
  const lastKnownConflicting =
    typeof previous?.lastKnownConflicting === 'boolean' ? previous.lastKnownConflicting : null;
  const current = fingerprint(snap, lastKnownConflicting);
  const pendingWatch = previous?.pendingWatch ?? null;
  const pendingKey = previous?.pendingKey ?? null;
  const pendingCount = Number(previous?.pendingPassCount) || 0;
  // 距上次放行太近 = 上一次放行没换来一轮真实处理(宿主顺延/spawn 失败/重启),
  // 本轮照常放行但不消耗额度。理由见 DEFAULT_MIN_PASS_SPACING_MINUTES 的注释。
  const lastPassAt = Number(previous?.lastPassAt) || 0;
  const emptyPass = isEmptyPass(previous, now, minPassSpacingMs);
  const emptyPassNote = emptyPass
    ? ` (previous release was only ${formatDuration(now - lastPassAt)} ago and produced no real run; not counted)`
    : '';

  const { baseline, legacy } = resolveBaselineWatch(previous, snap, now, lastKnownConflicting);
  const result = evaluateWatch(baseline, snap, now, lastKnownConflicting, { reviewerBots, rule });
  // If an agent finished a conflicting round with --resume without pushing a new commit,
  // verify on the next poll that headSha moved or mergeability cleared; never silently park
  // an unchanged conflicting head in SKIP unchanged/idle.
  const prevResumedConflictHead = previous?.resumedConflictHead ?? null;
  const prevResumedConflictCount = Number(previous?.resumedConflictCount) || 0;
  const prevResumedConflictBackoffUntil = Number(previous?.resumedConflictBackoffUntil) || 0;
  const snapHead = snap?.latestCommitOid ?? null;
  const sameResumedConflictHead = Boolean(prevResumedConflictHead && snapHead === prevResumedConflictHead);
  const conflictKnown = mergeSignalKnown(snap);
  let nextResumedConflict = null;
  let resumedConflictBackoffSkip = null;
  const snapshotTruncated = Boolean(snap.gate?.truncated);
  if (prevResumedConflictHead && !snap.merged && !snap.closed && (snapshotTruncated || sameResumedConflictHead)) {
    if (snapshotTruncated || !conflictKnown) {
      nextResumedConflict = {
        head: prevResumedConflictHead,
        count: Math.max(1, prevResumedConflictCount),
        ...(prevResumedConflictBackoffUntil > now ? { backoffUntil: prevResumedConflictBackoffUntil } : {}),
      };
    } else if (result.next.conflicting) {
      const count = Math.max(1, prevResumedConflictCount);
      if (!pendingWatch && prevResumedConflictBackoffUntil > now && result.events.length === 0) {
        nextResumedConflict = { head: prevResumedConflictHead, count, backoffUntil: prevResumedConflictBackoffUntil };
        resumedConflictBackoffSkip = `merge conflict on ${String(snapHead).slice(0, 7)} remained unresolved after repeated --resume without a pushed commit; next try at ${isoAt(prevResumedConflictBackoffUntil)}`;
      } else {
        if (!result.events.some((e) => e.kind === 'conflicting')) {
          result.events.push({ kind: 'conflicting', unresolvedAfterResume: true, repeated: count >= 2 });
        }
        nextResumedConflict = { head: prevResumedConflictHead, count };
      }
    }
  }
  const waiting = inspectWait(previous?.wait, snap);
  if (baseline.localKey) result.next.localKey = baseline.localKey;
  if (localEvent) {
    result.next.localKey = localEvent.sample;
    result.events.push({ kind: 'worktree', reason: localEvent.reason, key: localEvent.sample });
  }
  const waitingOnWorktree = waiting.wait?.worktree === true;
  // A wait was installed only after ack; base noise must not defeat retries of its deadline.
  if (waiting.wait && waiting.ignoreBase) {
    // A baseline wait exists to catch the base's fix: absorb the commit but look within the hour.
    if (result.events.some((e) => e.kind === 'base-moved')) waiting.wait = baseMovedWait(waiting.wait, now);
    result.events = result.events.filter((e) => e.kind !== 'base-moved');
  } else if (waiting.wait?.kind === 'baseline' && result.events.some((e) => e.kind === 'base-moved')) {
    const uncovered = uncoveredFailedChecks(waiting.wait.checks, result.next.waitFacts)
      .map((c) => (c.workflowName ? `${c.workflowName} / ${c.name}` : c.name));
    if (uncovered.length > 0) {
      result.events = result.events.map((e) => (e.kind === 'base-moved' ? { ...e, uncovered } : e));
    }
  }
  // The ordinary required-check milestone must not bypass a batch of awaited checks.
  // Keep failures and all non-check events; the original wait deadline remains unchanged.
  if (waiting.checksPending) result.events = result.events.filter((e) => e.kind !== 'checks-passed');
  // Another attempt of a failure the wait already accounts for is reported as `wait-changed`,
  // once per batch, not as a new failure for each job that finishes.
  if (waiting.wait) {
    result.events = result.events
      .map((e) => (e.kind === 'checks-failed' ? { ...e, failed: e.failed.filter((c) => !handledFailure(waiting.wait, c)) } : e))
      .filter((e) => e.kind !== 'checks-failed' || e.failed.length > 0);
  }
  const attemptNotice = !snap.isDraft && autoMergeAttempt?.sha === snap.latestCommitOid
    ? autoMergeNoticeFor(autoMergeAttempt) : null;
  // Only the earliest released observation can be acknowledged. Do not attach
  // a filtered batch to an unrelated pending round.
  const autoMergeNotice = [attemptNotice, autoMergeFilteredNotice].find((notice) =>
    notice && notice.key !== baseline.autoMergeNoticeKey &&
    (!notice.remarkIds || !pendingWatch || pendingWatch.autoMergeNoticeKey === notice.key));
  const hasAutoMergeNotice = Boolean(autoMergeNotice);
  if (baseline.autoMergeNoticeKey) result.next.autoMergeNoticeKey = baseline.autoMergeNoticeKey;
  const waitEvent = waiting.changed.length ? { kind: 'wait-changed', changes: waiting.changed, signature: waiting.signature } : null;
  if (rule === 'default' && waitEvent) result.events.push(waitEvent);
  let ruleResult;
  if (rule !== 'default' && !snap.merged && !snap.closed) {
    // A partial reply window cannot establish an acknowledged watermark:
    // unseen threads may contain an older author reply than the newest visible one.
    ruleResult = filtersReplies(rule) && (snap.gate?.reviewThreadsTruncated || snap.reviewThreads?.truncated)
      ? { events: [], issue: 'snapshot-truncated', retain: true, state: previous?.ruleState }
      : selectPrEvents(rule, ruleFile, snap, result.events, previous, now,
        Boolean(baseline.headSha && baseline.headSha !== result.next.headSha));
    const deliveredRemarkIds = new Set(ruleResult.events.flatMap((event) => event.kind === 'remarks'
      ? event.remarks.map((remark) => remark.id) : []));
    const filteredBlockingIds = result.events.flatMap((event) => event.kind === 'remarks'
      ? event.remarks
        .filter((remark) => !deliveredRemarkIds.has(remark.id))
        .filter((remark) => hasBlockingAutoMergeRemarks([{ kind: 'remarks', remarks: [remark] }], snap, reviewerBots))
        .map((remark) => remark.id)
      : []);
    result.events = ruleResult.events;
    if (ruleResult.retain) result.next = { ...baseline };
    const priorBlockingIds = Array.isArray(baseline.autoMergeBlockedByFilteredRemarks)
      ? baseline.autoMergeBlockedByFilteredRemarks : [];
    const remainingBlockingIds = priorBlockingIds.filter((id) => !deliveredRemarkIds.has(id));
    const mergedBlockingIds = [...new Set([...remainingBlockingIds, ...filteredBlockingIds])];
    if (mergedBlockingIds.length) result.next.autoMergeBlockedByFilteredRemarks = mergedBlockingIds;
    else delete result.next.autoMergeBlockedByFilteredRemarks;
    if (!ruleResult.retain) {
      // Carry remarks that already woke on a mention through quiet rounds too.
      const mentionIds = ruleResult.mentionIds ?? baseline.mentionIds;
      if (mentionIds?.length) result.next = { ...result.next, mentionIds };
    }
  }
  // Gate-owned auto-merge notices are not subject to wake-rule filtering.
  if (hasAutoMergeNotice) result.events.push(autoMergeNotice);
  // Assistant-defined waits and terminal cleanup are independent of filtering.
  if (rule !== 'default' && waitEvent) result.events.push(waitEvent);
  // Absorbed base commits must not reset the comment-loop guard.
  const commentsOnly = result.events.length > 0 && result.events.every((e) => e.kind === 'remarks');
  const progress = baseline.headSha !== result.next.headSha || (result.events.length > 0 && !commentsOnly);
  result.next.wakes = (progress ? 0 : Number(baseline.wakes) || 0) + (commentsOnly ? 1 : 0);
  result.exhausted = commentsOnly && result.next.wakes >= COMMENT_WAKE_LIMIT;
  const base = {
    fingerprint: current,
    nextWait: waiting.wait,
    ...(ruleResult?.issue ? { ruleIssue: ruleResult.issue } : {}),
    ...(ruleResult?.state ? { nextRuleState: ruleResult.state } : {}),
    ...(nextResumedConflict ? { nextResumedConflict } : {}),
  };

  /**
   * 放行并登记「已放行未确认」。同一批事件每轮快速重试 maxPassAttempts 次后转入退避重试:
   * 既不永久放弃(那会漏事件),也不继续每轮唤起(那会无限烧 token)。
   * pendingWatch 只记**最早一份**:慢 agent 随后的 --ack 只能确认它确实被告知过的状态。
   */
  const passPending = (reason, detail, report, key, nextWatch) => {
    const decidedRuleIds = ruleResult?.state?.entries.filter(row => row.allow !== undefined).map(row => row.candidate.id);
    const nextPendingWatch = pendingWatch ?? (decidedRuleIds?.length ? { ...nextWatch, decidedRuleIds } : nextWatch);
    const prevHeadSha = previous?.lastResult?.headSha ?? previous?.headOid ?? null;
    const headMoved = Boolean(snap?.latestCommitOid && prevHeadSha && snap.latestCommitOid !== prevHeadSha);
    const samePending = pendingKey === key && !headMoved;
    const prevStuckSilenced = samePending && Boolean(previous?.stuckSilenced);
    const repeatFinalBackoff = samePending && isPendingStuckBackoffRetry(previous, now, minPassSpacingMs);
    const attempt = samePending ? Math.max(1, emptyPass ? pendingCount : pendingCount + 1) : 1;
    const pending = { ...base, report, nextWatch: baseline, nextPendingWatch, nextPendingKey: key };
    if (attempt > maxPassAttempts) {
      const stuckCycles = attempt - maxPassAttempts;
      if (repeatFinalBackoff) {
        return {
          ...pending,
          exitCode: EXIT_PASS,
          reason: 'retry-backoff-attempt',
          detail: `${detail}; attempt=${attempt} (final backoff retry; further unchanged checks stay silent until the PR changes or --ack/--wait/--resume is recorded); ⚠️ the same update has gone unacknowledged for ${stuckCycles} backoff cycles: notify the user (schedule_notify_current_run) with what is stuck; do not keep retrying silently${emptyPassNote}`,
          nextPendingCount: attempt,
          nextStuckSilenced: true,
        };
      }
      if (prevStuckSilenced || stuckCycles > MAX_RETRY_BACKOFF_CYCLES) {
        return {
          ...pending,
          exitCode: EXIT_SKIP,
          reason: 'stuck-silent',
          detail: `${detail}; unacknowledged after ${pendingCount} attempts — staying silent until the PR changes or --ack/--wait/--resume is recorded`,
          nextPendingCount: pendingCount,
          nextStuckSilenced: true,
        };
      }
      const backoffUntil = Number(previous?.retryBackoffUntil) || 0;
      if (backoffUntil > now) {
        return {
          ...pending,
          exitCode: EXIT_SKIP,
          reason: 'retry-backoff',
          detail: `${detail}; released ${pendingCount} times without --ack, next try at ${isoAt(backoffUntil)}`,
          nextPendingCount: pendingCount,
          nextRetryBackoffUntil: backoffUntil,
        };
      }
      if (stuckCycles >= MAX_RETRY_BACKOFF_CYCLES) {
        return {
          ...pending,
          exitCode: EXIT_PASS,
          reason: 'retry-backoff-attempt',
          detail: `${detail}; attempt=${attempt} (final backoff retry; further unchanged checks stay silent until the PR changes or --ack/--wait/--resume is recorded); ⚠️ the same update has gone unacknowledged for ${stuckCycles} backoff cycles: notify the user (schedule_notify_current_run) with what is stuck; do not keep retrying silently${emptyPassNote}`,
          nextPendingCount: attempt,
          nextStuckSilenced: true,
        };
      }
      const nextDelayMs = retryBackoffDelayMs(stuckCycles, retryBackoffMs);
      const stuckNote = stuckCycles >= STUCK_NOTIFY_BACKOFF_CYCLES
        ? `; ⚠️ the same update has gone unacknowledged for ${stuckCycles} backoff cycles: notify the user (schedule_notify_current_run) with what is stuck; do not keep retrying silently`
        : '';
      return {
        ...pending,
        exitCode: EXIT_PASS,
        reason: 'retry-backoff-attempt',
        detail: `${detail}; attempt=${attempt} (backoff retry, next in ${Math.round(nextDelayMs / 60_000)} min)${stuckNote}${emptyPassNote}`,
        nextPendingCount: attempt,
        nextRetryBackoffUntil: now + nextDelayMs,
      };
    }
    return {
      ...pending,
      exitCode: EXIT_PASS,
      reason: attempt > 1 ? 'retry-unacked' : reason,
      detail: `${detail}; attempt=${attempt}/${maxPassAttempts}${emptyPassNote}`,
      nextPendingCount: attempt,
    };
  };
  const skip = (reason, detail, nextWatch, extra = {}) => ({
    ...base, exitCode: EXIT_SKIP, reason, detail,
    // An auto-merge pause is a released batch, not a readiness signal that
    // may be absorbed when checks change before the assistant confirms it.
    ...(pendingWatch?.filteredNoticeIds
      ? { nextWatch: baseline, nextPendingWatch: pendingWatch, nextPendingKey: pendingKey,
          nextPendingCount: pendingCount, nextRetryBackoffUntil: previous.retryBackoffUntil,
          ...(previous.stuckSilenced ? { nextStuckSilenced: true } : {}) }
      : { nextWatch, nextPendingWatch: null, nextPendingKey: null, nextPendingCount: 0 }),
    ...extra,
  });

  if (snap.merged || snap.closed) {
    // Allow up to maxPassAttempts fast cleanup wakes (ignoring host-deferred empty passes), then
    // wait one backoff interval and emit at most one final manual-action reminder before silencing
    // (`terminal-silent`) so an unstoppable schedule never burns tokens indefinitely.
    // Cleared automatically if a closed PR reopens or a new follow-up starts.
    const stateLabel = snap.merged ? 'merged' : 'closed';
    const prevTerminalCount = Number(previous?.terminalPassCount) || (pendingKey === 'terminal' ? pendingCount : 0);
    const prevTerminalBackoffUntil = Number(previous?.terminalBackoffUntil) || 0;
    const prevTerminalSilenced = Boolean(previous?.terminalSilenced);
    const unackedEmptyPass = Boolean(pendingWatch) && emptyPass;
    const repeatBackoffAttempt = isPendingTerminalBackoffRetry(previous, now, minPassSpacingMs);
    const attempt = prevTerminalCount > 0 && unackedEmptyPass ? prevTerminalCount : prevTerminalCount + 1;
    if (attempt > maxPassAttempts) {
      if (repeatBackoffAttempt) {
        return {
          ...base,
          exitCode: EXIT_PASS,
          reason: 'terminal-backoff-attempt',
          detail: `${stateLabel}; cleanup already attempted ${attempt} times and the schedule is still running (final reminder; further checks stay silent unless reopened): notify the user (schedule_notify_current_run) with the schedule ID so it can be paused or stopped manually${emptyPassNote}`,
          nextWatch: baseline,
          nextPendingWatch: pendingWatch ?? result.next,
          nextPendingKey: 'terminal',
          nextPendingCount: attempt,
          nextTerminalPassCount: attempt,
          nextTerminalSilenced: true,
        };
      }
      if (prevTerminalSilenced || attempt > maxPassAttempts + 1) {
        return {
          ...base,
          exitCode: EXIT_SKIP,
          reason: 'terminal-silent',
          detail: `${stateLabel}; final cleanup reminder already sent (${prevTerminalCount} attempts), staying silent unless reopened`,
          nextWatch: baseline,
          nextPendingWatch: null,
          nextPendingKey: null,
          nextPendingCount: 0,
          nextTerminalPassCount: prevTerminalCount,
          nextTerminalSilenced: true,
        };
      }
      const backoffUntil = prevTerminalBackoffUntil > 0
        ? prevTerminalBackoffUntil
        : (lastPassAt > 0 ? lastPassAt : now) + terminalBackoffMs(0, retryBackoffMs);
      if (backoffUntil > now) {
        return {
          ...base,
          exitCode: EXIT_SKIP,
          reason: 'terminal-backoff',
          detail: `${stateLabel}; cleanup already requested ${prevTerminalCount} times, final reminder at ${isoAt(backoffUntil)}`,
          nextWatch: baseline,
          nextPendingWatch: pendingWatch,
          nextPendingKey: pendingWatch ? 'terminal' : null,
          nextPendingCount: pendingWatch ? prevTerminalCount : 0,
          nextTerminalPassCount: prevTerminalCount,
          nextTerminalBackoffUntil: backoffUntil,
        };
      }
      return {
        ...base,
        exitCode: EXIT_PASS,
        reason: 'terminal-backoff-attempt',
        detail: `${stateLabel}; cleanup already attempted ${prevTerminalCount} times and the schedule is still running (final reminder; further checks stay silent unless reopened): notify the user (schedule_notify_current_run) with the schedule ID so it can be paused or stopped manually${emptyPassNote}`,
        nextWatch: baseline,
        nextPendingWatch: pendingWatch ?? result.next,
        nextPendingKey: 'terminal',
        nextPendingCount: attempt,
        nextTerminalPassCount: attempt,
        nextTerminalSilenced: true,
      };
    }
    return {
      ...base,
      exitCode: EXIT_PASS,
      reason: 'terminal',
      detail: `${stateLabel}; attempt=${attempt}/${maxPassAttempts}${emptyPassNote}`,
      nextWatch: baseline,
      nextPendingWatch: pendingWatch ?? result.next,
      nextPendingKey: 'terminal',
      nextPendingCount: attempt,
      nextTerminalPassCount: attempt,
    };
  }
  if (rule === 'default' && snap.gate?.requiredChecksUnavailable) {
    const sustained = (previous?.inventoryFailures ?? 0) + 1 >= 2;
    const due = sustained && (!previous?.inventoryNoticeAt || now - previous.inventoryNoticeAt >= 24 * 3_600_000);
    // The observation failure is independent of a model's resume/ack. Keep checking real news.
    if (!result.events.length && !waitIsDue(waiting.wait, now)) {
      if (pendingKey === 'required-checks-unavailable' || due) {
        return passPending('required-checks-unavailable', 'required-check rules unavailable; do not report ready; observation continues', '', 'required-checks-unavailable', result.next);
      }
    }
  }
  if (waiting.wait && !(ruleResult?.retain ? waitFacts(snap) : result.next.waitFacts).complete && !snap.gate?.truncated) {
    return passPending('wait-unavailable', 'cannot verify the wait condition: snapshot is incomplete', '', 'wait-unavailable', baseline);
  }
  if ((rule === 'default' || waiting.wait) && snap.gate?.truncated) {
    // 数据不全:不推进基线(确认后仍从原基线算,不会越过可能漏掉的留言)
    return passPending('truncated', 'snapshot truncated', '', 'truncated', baseline);
  }
  if (rule === 'default' && legacy && previous?.pendingFingerprint) {
    return passPending('upgraded', 'the follow-up check was upgraded while an update was still unacknowledged; look at the PR once', '', 'upgraded', result.next);
  }
  const collectingBaseline = waiting.wait?.programPaced && baseline.failureBatchUntil > now
    && !waiting.wait.baseMovedAt;
  if (rule === 'default' && !pendingWatch && (!waitIsDue(waiting.wait, now) || collectingBaseline)
      && (!previous?.nextAllowAt || previous.nextAllowAt > now)) {
    const until = baseline.failureBatchUntil ?? now + FAILURE_BATCH_MS;
    const added = now < until ? batchableFailures(baseline, result, snap, waiting) : null;
    if (added) {
      const heldFailureAttempts = {
        ...baseline.heldFailureAttempts,
        ...Object.fromEntries(added.map((c) => [checkKey(c), checkAttempt(c)])),
      };
      if (collectingBaseline && waitIsDue(waiting.wait, now)) base.nextWait = { ...waiting.wait, until };
      return skip('batching-failures', `additional failures in the same CI run; collect until ${isoAt(until)}`,
        { ...baseline, failureBatchUntil: until, heldFailureAttempts, rerunningChecks: result.next.rerunningChecks },
        { keepNextAllowAt: Boolean(previous?.nextAllowAt) });
    }
  }
  // 本轮零队列自动入队成功:只由检查通过/无阻塞 bot 评论构成的新事件不再额外唤起模型,推进基线并等待合并队列终态;
  // 若同轮有人工留言、实质审查意见、冲突或队列异常,仍照常唤起。
  if (autoMergeEnqueued && result.events.length > 0 && !pendingWatch && !breaksSettle(result.events)
    && !hasBlockingAutoMergeRemarks(result.events, snap, reviewerBots)) {
    return skip('auto-enqueued', 'enqueued in merge queue; waiting for queue completion', result.next);
  }
  // 推送后收齐再叫醒:新提交上要等的 bot reviewer 还没全部给出结果、也没超过收齐窗口时,
  // 只由 bot 与检查产生的新事件先压着(watch 不推进,下一轮连同新到的一起报);人的留言、
  // 合并队列问题和草稿变化不压。已放行未确认的更新照常走重试,不在这里压。
  const failedRun = result.events.some(e => e.kind === 'checks-failed'
    && e.failed.some(c => /\/actions\/runs\/\d+/.test(c.detailsUrl)));
  if (result.events.length > 0 && !pendingWatch && settle?.open && !hasAutoMergeNotice && !failedRun
      && !waitIsDue(waiting.wait, now) && !breaksSettle(result.events)) {
    const kinds = [...new Set(result.events.map((e) => e.kind))];
    return skip(
      'settling',
      `events=[${kinds.join(',')}] held until ${settle.waiting.join(', ')} answer on the new commit or ${isoAt(settle.until)}`,
      baseline,
    );
  }
  // 纯人工批准等待期间,检查通过这类外部变化不再唤起 agent;首次退化成这种状态时
  // 仍按事件放行一次,让 agent 看到并留下必要的收尾说明。新留言、冲突等一律交给 agent 判断
  // (旧线程的「等批准」分类管不了新来的技术评论),上一轮还没确认的更新也不能被这里清掉。
  if (result.events.length > 0 && !pendingWatch && previous?.humanOnlyPending === true
    && result.events.every((e) => e.kind === 'checks-passed') && isHumanOnlyReviewPending(snap)) {
    return skip('blocked-human', `${humanOnlyReviewDetail(snap)}; only external state changed, confirmed without waking the agent`, result.next);
  }
  // 模型已显式登记纯人工等待（只等批准或合并，不含被搁置的失败检查/未解线程）且无评审状态或新阻塞变化时，
  // 后续可选/迟到检查的 checks-passed 直接吸收，不再额外唤起 agent 重复询问合并。
  if (result.events.length > 0 && !pendingWatch && waiting.wait?.kind === 'human' && !setsAside(waiting.wait)
    && waiting.changed.length === 0 && result.events.every((e) => e.kind === 'checks-passed') && waitingOnHumans(snap)) {
    const dueAt = waitDueAt(waiting.wait);
    return skip(
      'waiting',
      `${waiting.wait.kind}: ${waiting.wait.reason}; ${dueAt === null ? 'relevant events only' : `review at ${isoAt(dueAt)}`}; optional check completion absorbed while awaiting human action`,
      result.next,
    );
  }
  // 同一提交上必需检查此前已通过且 PR 上一轮已处于纯人工等待态（READY / BLOCKED_HUMAN）时，
  // 迟到的非必需检查（如 CodeQL）通过且无其他事件或 wait 变化，直接吸收不再二次唤起模型。
  if (result.events.length > 0 && !pendingWatch && !waiting.wait
    && waiting.changed.length === 0
    && baseline.headSha === snap.latestCommitOid && baseline.passed === true
    && waitingOnHumans(previous) && waitingOnHumans(snap)
    && result.events.every((e) => e.kind === 'checks-passed' && e.required === false)) {
    return skip(
      'waiting-human',
      `verdict=${snap.verdict}; optional check completion absorbed while already awaiting human action`,
      result.next,
    );
  }
  // CI 运行中（WAITING_CI）收到的无正文纯 APPROVED（例如仓库自动批准机器人或人在 CI 跑完前先点批准）
  // 在所有模式下都不需要唤起大模型；直接并入基线跳过，等 CI 完成后按原策略（notify/merge/silent）处理。
  if (!pendingWatch && !hasAutoMergeNotice && !snap.merged && !snap.closed && !snap.isDraft
    && snap.verdict === 'WAITING_CI' && rule === 'default' && !waitIsDue(waiting.wait, now)
    && !snap.commentsOmitted && !snap.reviewThreads?.commentsOmitted && result.next.waitFacts.complete
    && !snap.gate?.requiredChecksUnavailable && !snap.reviewThreads?.rawUnresolvedCount
    && !snap.reviewThreads?.nodes?.some(t => !t.isResolved)
    && result.events.length > 0
    && result.events.every((e) => e.kind === 'remarks' && (e.remarks ?? []).length > 0 && e.remarks.every((r) => quietCiRemark(r, snap)))) {
    const silentNext = { ...result.next, wakes: Math.min(Number(baseline.wakes) || 0, Number(result.next.wakes) || 0) };
    return skip(
      'bare-approval-waiting-ci',
      'verdict=WAITING_CI; approval or verified clean review absorbed while CI is running',
      silentNext,
    );
  }
  // 用户明确设为「可合并时：静默」时，纯就绪/纯批准事件不唤起模型也不发通知，直接吸收并继续观察；
  // 任何失败、冲突、草稿切换、非纯批准评论或合并/关闭仍照常唤起。
  // 注：result.events 始终基于已确认的 watch 计算，所以即使之前有未确认的 checks-failed/checks-passed，
  // 只要当前已完全健康就绪且不存在任何未处理的非静默事件，也可以安全吸收并清掉过期的 pendingWatch。
  if (readyAction === 'silent' && result.events.length > 0 && !hasAutoMergeNotice
    && isSilentReadyState(snap)
    && result.events.every((e) => isSilentReadyEvent(e, snap))) {
    const clearedWait = !waitingOnWorktree && (snap.verdict === 'READY' || waitingOnHumans(snap));
    const silentNext = { ...result.next, wakes: Math.min(Number(baseline.wakes) || 0, Number(result.next.wakes) || 0) };
    return skip(
      'ready-silent',
      `verdict=${snap.verdict}; when_ready=silent, staying silent while awaiting merge`,
      silentNext,
      ...(clearedWait ? [{ nextWait: null }] : []),
    );
  }
  if (result.events.length > 0) {
    const kinds = [...new Set(result.events.map((e) => e.kind))];
    const reason = result.exhausted ? 'comment-limit'
      : hasAutoMergeNotice ? autoMergeNotice.reason
        : kinds.length === 1 && kinds[0].startsWith('draft-') ? kinds[0] : 'changed';
    if (hasAutoMergeNotice) {
      result.next.autoMergeNoticeKey = autoMergeNotice.key;
      if (autoMergeNotice.remarkIds) result.next.filteredNoticeIds = autoMergeNotice.remarkIds;
    }
    const delivery = passPending(
      reason,
      `events=[${kinds.join(',')}]; verdict=${snap.verdict}${hasAutoMergeNotice ? `; ${autoMergeNotice.reason}: ${autoMergeNotice.detail}` : ''}`,
      eventReport(result.events, snap, result.exhausted),
      eventKey(result.events, snap.latestCommitOid ?? ''),
      result.next,
    );
    if (delivery.exitCode === EXIT_PASS && kinds.some((kind) => kind === 'checks-failed' || kind === 'checks-finished')
      && !delivery.detail.includes('schedule_notify_current_run')) {
      delivery.detail += '; handle the check results; stay silent if you fix and push for CI or wait on an external/baseline fix without a user decision or --wait notice';
    }
    return delivery;
  }
  if (rule === 'default' && resumedConflictBackoffSkip) {
    return skip('retry-backoff', resumedConflictBackoffSkip, result.next);
  }

  // 没有新事件:推送、检查在跑、自己的评论这类变化直接并入基线,不唤起 agent。
  const changedKeys = diffFingerprintFields(previous?.fingerprintFields, fingerprintFieldHashes(snap, lastKnownConflicting));
  const quietNote = changedKeys ? `; no news in changedFields=[${changedKeys}]` : '';
  if (waiting.wait) {
    const wait = waiting.wait;
    const dueAt = waitDueAt(wait);
    if (waitIsDue(wait, now)) {
      if (!waitingOnWorktree && readyAction === 'silent'
        && (snap.verdict === 'READY' || waitingOnHumans(snap)) && isSilentReadyState(snap)) {
        return skip(
          'ready-silent',
          `verdict=${snap.verdict}; when_ready=silent, wait cleared while awaiting merge`,
          result.next,
          { nextWait: null },
        );
      }
      // 必需检查已全部通过且无失败/线程/冲突，仅非必需慢检查（如 CodeQL）仍在跑时，
      // 到期自动延后等待时间而不是每 20 分钟空唤模型；一旦完成或失败，inspectWait 仍会即时唤醒。
      if (isOptionalPendingChecksWait(wait, snap)) {
        const extended = extendOptionalChecksWait(wait, now);
        return skip(
          'waiting',
          `${wait.kind}: ${wait.reason}; optional check(s) still running, extended review to ${isoAt(extended.until)}${quietNote}`,
          result.next,
          { nextWait: extended },
        );
      }
      // Unlike a fire-and-forget timer, keep this pending until an agent really acknowledges it.
      const age = setsAside(wait)
        ? `; set aside for a human ${formatDuration(now - (wait.since ?? wait.createdAt))} ago: recheck that it still holds before waiting again`
        : wait.baseMovedAt
          ? `; the base moved ${formatDuration(now - wait.baseMovedAt)} ago: look for the fix there first`
          : wait.kind === 'retry' && Number.isInteger(wait.step) && wait.step >= 3
            ? '; if this blocker actually needs human action (such as push authorization or cleaning/handing off another worktree), switch to kind "human" and notify the user instead of continuing silent retry backoff'
            : '';
      return passPending('wait-expired', `the ${wait.kind} wait is due: ${wait.reason}${age}`, '',
        `wait:${wait.createdAt}:${dueAt}`, result.next);
    }
    return skip('waiting', `${wait.kind}: ${wait.reason}; ${dueAt === null ? 'relevant events only' : `review at ${isoAt(dueAt)}`}${quietNote}`, result.next);
  }
  // defer = 「到点叫我,除非先有事」:未到点跳过,到点放行一次(放行即消费掉)。
  const nextAllowAt = Number(previous?.nextAllowAt) || 0;
  if (nextAllowAt > now) {
    return skip('deferred', `nextAllowAt=${isoAt(nextAllowAt)}${quietNote}`, result.next, { keepNextAllowAt: true });
  }
  if (nextAllowAt > 0) {
    return {
      ...base,
      exitCode: EXIT_PASS,
      reason: 'defer-expired',
      detail: `the wait you set with --defer is over and nothing new happened meanwhile (verdict=${snap.verdict})`,
      nextWatch: result.next,
      nextPendingWatch: null,
      nextPendingKey: null,
      nextPendingCount: 0,
    };
  }
  if (rule !== 'default') return skip(ruleResult?.issue ?? 'rule-filtered', `rule=${rule}; verdict=${snap.verdict}`, result.next);
  // 只等人审批或合并时保底巡检也不叫醒 agent:它没有可做的事,有变化时检查自己会报。
  if (isHumanOnlyReviewPending(snap)) return skip('blocked-human', humanOnlyReviewDetail(snap), result.next);
  // 保底巡检:太久没有真正放行过 —— 指纹看不到的东西,以及 gate 自身的静默失效,让 AI 看一眼。
  const silenceAnchor = silenceAnchorOf(previous);
  if (silenceAnchor > 0 && now - silenceAnchor >= maxSilenceMs && waitingOnHumans(snap)) {
    return skip('waiting-human', `verdict=${snap.verdict}; only approval or merge is left, not waking the agent for the silence guard`, result.next);
  }
  if (silenceAnchor > 0 && now - silenceAnchor >= maxSilenceMs) {
    return {
      ...base,
      exitCode: EXIT_PASS,
      reason: 'silence-guard',
      detail: `the agent has not been woken for ${formatDuration(now - silenceAnchor)}; safety check-in (verdict=${snap.verdict})`,
      nextWatch: result.next,
      nextPendingWatch: null,
      nextPendingKey: null,
      nextPendingCount: 0,
    };
  }
  if (isHumanOnlyReviewPending(snap)) return skip('blocked-human', humanOnlyReviewDetail(snap), result.next);
  return skip('idle', `verdict=${snap.verdict}${quietNote}`, result.next);
}

/**
 * 放行轮附加的机判提示(打进 detail,agent 每轮必看到)。纯函数,只读快照与回合数。
 *
 * 三类提示对应三种已实测过的失控模式(常量注释里有出处):
 *   1. 回合收敛 —— 回合数每轮如实报数,过检查点/收敛提醒线时直接给行动指令;
 *   2. 临门一脚 —— agent 可干的活将尽、只剩人类动作时,静默等待而不是继续找活;
 *   3. 无底洞 —— 单文件 thread 数超阈值时点名,提示划范围/转 issue。
 * 草稿与终态(merged/closed)轮不加:那两种状态各有自己的专用指令。
 */
export function passAdvisories(snap, roundCount, extras = {}) {
  const notes = [];
  if (Number.isFinite(roundCount) && roundCount > 0) {
    if (roundCount >= ROUND_HARD_STOP) {
      notes.push(
        `round=${roundCount} ⚠️ convergence mode (${ROUND_HARD_STOP} rounds): this is not a stop condition, but stop patching comment by comment. The goal is a mergeable PR: this round, group same-family issues per references/review-convergence.md §3/§6 and land one verifiable fix, or reply to out-of-scope feedback and resolve it, then continue with the remaining technical blockers; notify the user only if you decide to keep or add complex machinery (concurrency, locks, caches, persistence, retries). Also tell the user the round count and the failure families once`,
      );
    } else if (roundCount >= ROUND_CHECKPOINT) {
      notes.push(
        `round=${roundCount} ⚠️ past the convergence checkpoint (${ROUND_CHECKPOINT} rounds): before editing, ask "what is still between this PR and mergeable?", group feedback into failure families and complete the checkpoint (references/review-convergence.md §2), then fix each family in one go instead of patching comment by comment`,
      );
    } else {
      notes.push(`round=${roundCount}`);
    }
  }
  const blockers = snap.blockers ?? [];
  const humanBlockers = blockers.filter((b) => HUMAN_ONLY_BLOCKERS.has(b));
  const hardAgentWork = blockers.some((b) => HARD_AGENT_BLOCKERS.has(b));
  const activeUnresolved = Number(snap.reviewThreads?.unresolvedCount);
  if (humanBlockers.length && !hardAgentWork && Number.isFinite(activeUnresolved) && activeUnresolved <= 2) {
    notes.push(
      `almost there: only ${activeUnresolved} active thread(s) left and blockers include ${humanBlockers.join('/')} (only a human can move these). Finish the remaining threads; if the user must decide, notify and ask again this round with progress and a recommendation. Wait silently only when no user decision remains (another reviewer or an already-authorized merge); do not widen the fix just to find work`,
    );
  }
  const additions = Number(snap.additions);
  const initialAdditions = Number(extras.initialAdditions);
  if (
    Number.isFinite(additions) &&
    Number.isFinite(initialAdditions) &&
    initialAdditions > 0 &&
    additions - initialAdditions >= SCOPE_GROWTH_MIN_LINES &&
    additions >= initialAdditions * SCOPE_GROWTH_MIN_RATIO
  ) {
    notes.push(
      `scope growth: the diff grew from +${initialAdditions} to +${additions} lines since following started. Machinery grown during review is usually forced by feedback (reviewers comment on the code that exists, not on the requirement). Ask "if the newly grown machinery were deleted, would the PR's original goal still hold?" If yes, delete or revert it this round and shrink back to the original goal: that is autonomous technical convergence, not splitting the PR, needs no user confirmation, and must not be parked behind --ack waiting for "scope confirmation". Only if the original goal fails without it, and you decide to keep or add complex machinery (concurrency, locks, caches, persistence, retries), ask the user first`,
    );
  }
  const threadsByPath = new Map();
  for (const t of snap.reviewThreads?.nodes ?? []) {
    if (!t?.path) continue;
    threadsByPath.set(t.path, (threadsByPath.get(t.path) ?? 0) + 1);
  }
  let hotPath = null;
  let hotCount = 0;
  for (const [p, n] of threadsByPath) {
    if (n > hotCount) {
      hotPath = p;
      hotCount = n;
    }
  }
  if (hotPath && hotCount >= HOTSPOT_THREAD_THRESHOLD) {
    notes.push(
      `hotspot: ${hotPath} has accumulated ${hotCount} review threads, a bottomless-pit signal: this code needs a redesign (remove the failure family) or a scope statement (reply to out-of-scope feedback and resolve), not more one-by-one fixes that only produce the next round of feedback`,
    );
  }
  return notes;
}

/** Confirm only the earliest released observation. Choosing the next action owns wait changes. */
function promotePending(state, now, confirmFilteredNotice) {
  const next = { ...state, lastAckAt: now };
  if (state.pendingWatch) {
    const { decidedRuleIds, filteredNoticeIds, ...observed } = state.pendingWatch;
    next.watch = observed;
    if (filteredNoticeIds && confirmFilteredNotice) {
      const cleared = new Set(filteredNoticeIds);
      const remaining = (next.watch.autoMergeBlockedByFilteredRemarks ?? []).filter((id) => !cleared.has(id));
      if (remaining.length) next.watch.autoMergeBlockedByFilteredRemarks = remaining;
      else delete next.watch.autoMergeBlockedByFilteredRemarks;
    } else if (filteredNoticeIds) {
      // An unrelated wait/defer does not confirm the merge-safety notice.
      if (state.watch?.autoMergeNoticeKey) next.watch.autoMergeNoticeKey = state.watch.autoMergeNoticeKey;
      else delete next.watch.autoMergeNoticeKey;
    }
    if (decidedRuleIds?.length && state.ruleState) {
      const ids = new Set(decidedRuleIds);
      const entries = state.ruleState.entries.filter(row => !ids.has(row.candidate.id));
      if (entries.length || state.ruleState.attempts) next.ruleState = { ...state.ruleState, entries };
      else delete next.ruleState;
    }
  }
  // 旧版 gate 留下的未确认指纹:确认后照旧前进,下一轮按新规则从快照建立基线
  if (state.pendingFingerprint) next.fingerprint = state.pendingFingerprint;
  for (const key of ['pendingWatch', 'pendingKey', 'pendingFingerprint', 'pendingPassCount', 'retryBackoffUntil', 'stuckSilenced']) delete next[key];
  return next;
}

/** 跑快照。永不 throw:把退出码与输出原样交回,由调用方翻译成协议语义。 */
const DEFAULT_SNAPSHOT_TIMEOUT_MS = 90_000;
const DEFAULT_PROBE_TIMEOUT_MS = 35_000;
const CHILD_KILL_GRACE_MS = 2_000;

function resolveChildTimeoutMs(env, envKey, fallback) {
  const raw = env?.[envKey];
  const parsed = raw !== undefined && String(raw).trim() !== '' ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function execChildWithTimeout(command, args, options, timeoutMs, label) {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let timeoutTimer = null;
    let killTimer = null;
    let forceSettleTimer = null;
    let child = null;
    let untrack = null;

    const cleanup = () => {
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      if (forceSettleTimer) clearTimeout(forceSettleTimer);
      timeoutTimer = null;
      killTimer = null;
      forceSettleTimer = null;
      untrack?.();
    };

    const finish = (err, stdout = '', stderr = '') => {
      if (settled) return;
      settled = true;
      cleanup();
      if (timedOut) {
        const timeoutLine = `[gate] ${label} timed out after ${timeoutMs}ms`;
        resolve({
          code: 1,
          stdout: stdout ?? '',
          stderr: stderr ? `${String(stderr).trimEnd()}\n${timeoutLine}` : timeoutLine,
          spawnError: `${label} timed out after ${timeoutMs}ms`,
          timedOut: true,
        });
        return;
      }
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: stdout ?? '',
        stderr: stderr ?? '',
        spawnError: err && typeof err.code !== 'number' ? err.message : undefined,
      });
    };

    child = execFile(
      command,
      args,
      {
        ...options,
        windowsHide: true,
      },
      (err, stdout, stderr) => finish(err, stdout ?? '', stderr ?? ''),
    );
    untrack = trackChild(child);

    timeoutTimer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      killChild(child, 'SIGTERM');
      killTimer = setTimeout(() => {
        if (!settled) killChild(child, 'SIGKILL');
      }, CHILD_KILL_GRACE_MS);
      killTimer.unref?.();
      forceSettleTimer = setTimeout(() => {
        releaseChild(child);
        finish(new Error(`${label} timed out after ${timeoutMs}ms`));
      }, CHILD_KILL_GRACE_MS + 1_000);
      forceSettleTimer.unref?.();
    }, timeoutMs);
    timeoutTimer.unref?.();
  });
}

function runSnapshot(snapshotPath, repo, number, { stateDir = null, env = process.env } = {}) {
  // Preserve the legacy CLI argument contract (`<number> --repo <owner/repo>`) for
  // older/custom `--snapshot` and `PR_SNAPSHOT_SCRIPT` scripts; pass cache location
  // via `CINDY_PR_STATE_DIR`, and explicitly strip it in diagnostic read-only runs.
  const childEnv = { ...env };
  for (const key of Object.keys(childEnv)) {
    if (key.toUpperCase() === 'CINDY_PR_STATE_DIR') delete childEnv[key];
  }
  if (stateDir) childEnv.CINDY_PR_STATE_DIR = stateDir;
  const timeoutMs = resolveChildTimeoutMs(childEnv, 'CINDY_PR_SNAPSHOT_TIMEOUT_MS', DEFAULT_SNAPSHOT_TIMEOUT_MS);
  return execChildWithTimeout(
    process.execPath,
    [snapshotPath, String(number), '--repo', repo],
    { encoding: 'utf8', maxBuffer: SNAPSHOT_MAX_BUFFER, env: childEnv },
    timeoutMs,
    'pr-snapshot',
  );
}

/** 低成本探测(pr-snapshot.mjs --probe)。永不 throw;限流、鉴权或网络/超时中断直接走快照故障退避，其它失败照常做完整读取。 */
function runProbe(snapshotPath, repo, number, env = process.env) {
  const timeoutMs = resolveChildTimeoutMs(env, 'CINDY_PR_PROBE_TIMEOUT_MS', DEFAULT_PROBE_TIMEOUT_MS);
  return execChildWithTimeout(
    process.execPath,
    [snapshotPath, String(number), '--repo', repo, '--probe'],
    { encoding: 'utf8', env },
    timeoutMs,
    'pr-snapshot --probe',
  );
}

// A live base observed on any PR invalidates older sibling observations once.
// Never wake the model for the hint itself. Only a fresh PR read can prove a conflict.
function rememberBase(repo, name, oid, now) {
  if (repo.baseHint?.oid !== oid || repo.baseHint.name !== name) repo.baseHint = { name, oid, at: now };
}

// GitHub recomputes asynchronously. Keep the cheap probe path and bound retries,
// even when further commits land during the same UNKNOWN episode.
function mergeRetry(previous, unknown, now) {
  if (!unknown) return {};
  const prior = previous?.mergeRetry;
  if (prior?.at > now) return { mergeRetry: prior };
  const step = prior?.step ?? 0;
  const minutes = [1, 5, 15][step];
  return { mergeRetry: minutes ? { step: step + 1, at: now + minutes * 60_000 } : { step } };
}

function parseProbeValue(value) {
  return typeof value?.status === 'string' && typeof value?.remarks === 'string'
    ? { status: value.status, remarks: value.remarks,
      ...(Number.isInteger(value.mergedFix) ? { mergedFix: value.mergedFix } : {}), ...(typeof value.base === 'string' ? { base: value.base } : {}) }
    : null;
}

function parseProbe(run) {
  if (run?.code !== 0) return null;
  try {
    return parseProbeValue(JSON.parse(run.stdout));
  } catch {
    return null;
  }
}

/**
 * Compare two probe status strings. Whenever the base branch advances, GitHub briefly reports
 * `mergeable=UNKNOWN` while recalculating mergeability. If every other status field matches and
 * the previous full read already had a known mergeable state (`MERGEABLE` or `CONFLICTING`),
 * treat transient `UNKNOWN` as unchanged so base churn does not force full 4-call snapshots.
 * Real transitions (`MERGEABLE` <-> `CONFLICTING`, or `UNKNOWN` -> known) still mismatch.
 */
function probeStatusMatches(previousStatus, currentStatus) {
  if (previousStatus === currentStatus) return true;
  const prevParts = String(previousStatus ?? '').split(' ');
  const currParts = String(currentStatus ?? '').split(' ');
  if (prevParts.length < 4 || prevParts.length !== currParts.length) return false;
  if (currParts[2] !== 'UNKNOWN') return false;
  if (prevParts[2] !== 'MERGEABLE' && prevParts[2] !== 'CONFLICTING') return false;
  return prevParts.every((part, i) => i === 2 || part === currParts[i]);
}

/**
 * 仅凭上次状态与当前时间即可确定必须做完整快照的场景:此时不必白跑一次 --probe。
 * 包括未确认放行、检查在跑/合并态未知、终态、收齐窗口未闭、defer/wait/无检查/保底巡检已到点。
 */
export function mustFullReadBeforeProbe(previous, now, maxSilenceMs = DEFAULT_MAX_SILENCE_HOURS * 3_600_000) {
  if (!previous?.watch) return false;
  if ((previous.pendingWatch && !previous.stuckSilenced) || previous.inFlight || previous.merged || previous.closed) return true;
  // After --resume on a conflicting head, verify the next snapshot in full once due
  // so --probe cannot silently skip an unchanged CONFLICTING head.
  if (previous.resumedConflictHead && (Number(previous.resumedConflictBackoffUntil) || 0) <= now) return true;
  // News is being held until the bots answer: read in full each time so the hold ends at its deadline.
  if ((Number(previous.settleUntil) || 0) > 0) return true;
  if ((Number(previous.nextAllowAt) || 0) > 0 && now >= Number(previous.nextAllowAt)) return true;
  if (waitIsDue(previous.wait, now)) return true;
  if (previous.watch.failureBatchUntil > 0 && now >= previous.watch.failureBatchUntil) return true;
  const awaited = previous.watch.checksAwaitedSince ? Date.parse(previous.watch.checksAwaitedSince) : NaN;
  if (Number.isFinite(awaited) && now - awaited >= NO_CHECKS_MS) return true;
  // Mirror decide(): when silence-guard is suppressed (active non-due wait/defer or human-only wait),
  // do not discard a matching probe and force a full snapshot on every tick.
  if (previous.stuckSilenced || previous.wait || (Number(previous.nextAllowAt) || 0) > now || previous.humanOnlyPending === true || waitingOnHumans(previous)) {
    return false;
  }
  const silenceAnchor = silenceAnchorOf(previous);
  return silenceAnchor > 0 && now - silenceAnchor >= maxSilenceMs;
}

/** 本轮是否存在走 --probe 跳过完整快照的可能(未检查实际 probe 结果前)。 */
export function canSkipWithProbe(previous, now, maxSilenceMs = DEFAULT_MAX_SILENCE_HOURS * 3_600_000) {
  if (!previous?.watch || !previous.probe) return false;
  if (mustFullReadBeforeProbe(previous, now, maxSilenceMs)) return false;
  if (!(now - (Number(previous.lastFullReadAt) || 0) < FULL_REREAD_MS)) return false;
  return true;
}

/**
 * 探测结果与上次完整读取时一致、且没有必须完整读取的理由时,本轮直接跳过。必须完整读取:
 * 还有未确认的放行、上次读到检查在跑或合并态未知、已合并/关闭、超过 2 小时没完整读过、
 * 新 head 等检查的期限到了、保底巡检到点。
 */
export function probeAllowsSkip(previous, probe, now, maxSilenceMs = DEFAULT_MAX_SILENCE_HOURS * 3_600_000) {
  if (!probe || !canSkipWithProbe(previous, now, maxSilenceMs)) return false;
  if (probe.mergedFix && probe.mergedFix === previous.wait?.fixPr) return false;
  if (!probeStatusMatches(previous.probe.status, probe.status) || probe.remarks !== previous.probe.remarks) return false;
  // 检查失败期间 base 前进要报,探测看到 base 变了就完整读取;
  // 但若显式 wait 已覆盖全部失败检查(且 baseline wait 已记录首次基线移动),后续 base 前进会被吸收。
  if (previous.watch.baseSha && probe.base && probe.base !== previous.watch.baseSha && !waitAbsorbsBase(previous)) return false;
  return true;
}

const FINISH_HINT = 'Finish: blocked → --wait <plan.json>; handled/pushed → --resume <reason>; clear → --ack. See references/follow-up.md.';

// This optional line is a host receipt, never part of the decision or trace.
export function recheckPendingLine(payload, canRecheck) {
  try {
    if (payload?.recheckPendingSupported !== true ||
        payload.scheduleId === 'test' || payload.scheduleId === 'self-test') return '';
    const { runId } = payload;
    if (typeof runId !== 'string' || !/^[^\s\p{Cc}]{1,128}$/u.test(runId) || !canRecheck()) return '';
    return `CINDY_RECHECK_PENDING=${runId}\n`;
  } catch {
    return '';
  }
}

function emit(args, payload, out = (text) => process.stdout.write(text), pendingLine = '') {
  if (args.json) {
    out(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }
  const decision =
    payload.exitCode === EXIT_PASS ? 'PASS' : payload.exitCode === EXIT_SKIP ? 'SKIP' : 'BLOCK';
  out(
    `[pr-heartbeat-gate] ${decision} ${payload.repo}#${payload.number} ` +
      `reason=${payload.reason}${payload.detail ? ` (${payload.detail})` : ''}\n` +
      pendingLine +
      (payload.report ? `${payload.report}\n` : '') +
      (payload.finish ? `${payload.finish}\n` : ''),
  );
}

const NETWORK_DIAGNOSIS_RE =
  /\b(?:no route to host|network is unreachable|network is down|host is down|connection refused|connection reset(?: by peer)?|software caused connection abort|broken pipe|cannot assign requested address|proxyconnect tcp|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EHOSTDOWN|ECONNREFUSED|ECONNRESET|ECONNABORTED|EPIPE|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_CONNECTION_(?:REFUSED|RESET|CLOSED|ABORTED))\b|(?:dial tcp|read tcp|write tcp|tls:|https?:\/\/api\.github\.com)[^\n]*:\s*(?:unexpected )?EOF\b/i;

const SNAPSHOT_WRAPPER_LINE_RE = /^(?:\[pr-snapshot\]\s*)?Command failed:\s*/i;

// gh CLI auth failures may print recovery suggestions even when it cannot reach GitHub.
function snapshotDiagnosis(stderr) {
  const raw = String(stderr ?? '');
  const lines = raw.trim().split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !/^-?\s*To (?:re-authenticate|forget about this account)/i.test(line));
  const detailLines = lines.filter(line => !SNAPSHOT_WRAPPER_LINE_RE.test(line));
  const candidateLines = detailLines.length > 0 ? detailLines : lines;

  const explicitRateLimit = /\[gh-rate-limit\]|HTTP 429\b/i.test(raw);
  const dns = /\blookup ([\w.-]+)(?::\d+)?[^\n]*(?:no such host|server misbehaving|i\/o timeout|context deadline exceeded)|\b(?:ENOTFOUND|EAI_AGAIN) ([\w.-]+)/i.exec(raw);
  if (dns && !explicitRateLimit) {
    const host = dns[1] || dns[2];
    return { kind: 'dns', host, summary: `DNS lookup failed for ${host}` };
  }
  if (explicitRateLimit || /rate limit/i.test(raw)) {
    return { kind: 'rate-limit', summary: 'GitHub API rate limit reached' };
  }
  if (/i\/o timeout|timed? ?out|context deadline exceeded/i.test(raw)) {
    return { kind: 'timeout', summary: 'Connection to GitHub timed out' };
  }
  const networkLine = candidateLines.findLast(line => NETWORK_DIAGNOSIS_RE.test(line));
  if (networkLine) {
    const concise = networkLine.replace(/^(?:Get|Post|Put|Patch|Delete|Head)\s+"https?:\/\/[^"]+":\s*/i, '');
    return {
      kind: 'network',
      summary: `Network error reaching GitHub: ${concise || networkLine}`.slice(0, 200),
    };
  }
  if (/HTTP 401\b|bad credentials|token[^\n]* is invalid|not logged into any(?: GitHub)? hosts|no oauth token found|gh auth login|populate the GH_TOKEN|authentication required|requires authentication/i.test(raw)) {
    return { kind: 'auth', summary: 'GitHub sign-in required' };
  }
  const summary = candidateLines.findLast(line => /\b(?:error|failed|fatal)\b/i.test(line)) ?? candidateLines.at(-1);
  return { kind: 'unknown', summary: summary?.slice(0, 200) || 'PR snapshot failed' };
}

/** Per-PR existing state owns backoff; no global lock or shared service. */
export function snapshotFailurePlan(run, previous, now, threshold = DEFAULT_MAX_SNAPSHOT_FAILURES) {
  const diagnosis = snapshotDiagnosis(run.stderr);
  const rateLimited = diagnosis.kind === 'rate-limit';
  const networkFailure = diagnosis.kind === 'dns' || diagnosis.kind === 'timeout' || diagnosis.kind === 'network';
  const normalized = rateLimited ? 'rate-limit' : run.stderr.trim().split('\n').slice(-3).join(' ')
    .replace(/\b\d{4}-\d{2}-\d{2}T\S+/g, '<time>')
    .replace(/\b(?:request|trace)[-_ ]?id[=: ]+\S+/gi, 'request-id=<id>');
  // A resolver can alternate between a timeout and a lookup error during one outage.
  const fingerprint = createHash('sha256').update(networkFailure ? 'github-network' : `${run.code}:${normalized}`).digest('hex');
  const failures = (Number(previous?.consecutiveSnapshotFailures) || 0) + 1;
  const eligible = rateLimited || failures >= threshold;
  const reports = Object.fromEntries(Object.entries(previous?.snapshotFailureReports ?? {})
    .filter(([, at]) => Number.isFinite(at) && at > now - 24 * 60 * 60_000));
  const alreadyReported = Number(reports[fingerprint]) > now - 24 * 60 * 60_000;
  const retryAt = Number(/\[gh-rate-limit\] retryAt=(\d+)/.exec(run.stderr)?.[1]);
  const rawBucket = /\[gh-rate-limit\] retryAt=\d+\s+bucket=(graphql|rest)\b/i.exec(run.stderr)?.[1]?.toLowerCase();
  const rateLimitBucket = rawBucket === 'rest' ? 'rest' : 'graphql';
  const scheduledRetry = Number(previous?.snapshotFailureBackoffUntil) || 0;
  let until = eligible ? (rateLimited && retryAt > now ? retryAt + 1000 : now + 30 * 60_000) : 0;
  let watchRetryAt;
  if (eligible && networkFailure) {
    // Only a fresh PR event may use this opening. Repeated events share one read per tick.
    const early = scheduledRetry > now;
    if (early) until = scheduledRetry;
    watchRetryAt = early ? now + TICK_MS : now;
  }
  const block = eligible && !alreadyReported;
  if (block) reports[fingerprint] = now;
  return { diagnosis, failures, fingerprint, rateLimited, rateLimitBucket, block, until, watchRetryAt, reports: Object.fromEntries(Object.entries(reports).slice(-8)) };
}

const GC_INTERVAL_MS = 6 * 60 * 60_000;
const GC_TERMINAL_MAX_AGE_MS = 30 * 24 * 60 * 60_000;
const GC_MAX_SCAN = 200;
const GC_COMPANION_SUFFIXES = ['.json.trace.jsonl', '.json.trace-seq', '.rest-cache.json', '.json.lock'];

/**
 * Opportunistic, throttled cache GC: at most once every 6 hours, prune terminal (merged/closed)
 * PR state files and their companion traces older than 30 days so ~/.cache/cindy-pr does not grow unbounded.
 * Never touches active PRs, dotfiles, repo/rules caches, actions caches, or `keepBase`.
 */
export function gcStalePrCache(stateDir, now, keepBase = '') {
  if (!stateDir) return 0;
  const stampFile = path.join(stateDir, '.gc-stamp');
  try {
    const stat = fs.statSync(stampFile);
    if (now - stat.mtimeMs < GC_INTERVAL_MS) return 0;
  } catch { /* stamp missing: run GC */ }
  try {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(stampFile, `${now}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch {
    return 0;
  }
  let entries;
  try {
    entries = fs.readdirSync(stateDir);
  } catch {
    return 0;
  }
  let removed = 0;
  let scanned = 0;
  for (const name of entries) {
    if (scanned >= GC_MAX_SCAN) break;
    if (!name.endsWith('.json') || name.startsWith('.') || name.startsWith('actions-')) continue;
    if (name.endsWith('.repo.json') || name.endsWith('.rules-cache.json') || name.endsWith('.rest-cache.json')) continue;
    const base = name.slice(0, -5);
    if (!base || base === keepBase) continue;
    scanned += 1;
    const full = path.join(stateDir, name);
    try {
      const st = fs.statSync(full);
      if (now - st.mtimeMs < GC_TERMINAL_MAX_AGE_MS) continue;
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
      if (!parsed?.merged && !parsed?.closed) continue;
      fs.unlinkSync(full);
      removed += 1;
      for (const suffix of GC_COMPANION_SUFFIXES) {
        const companion = path.join(stateDir, `${base}${suffix}`);
        try {
          fs.unlinkSync(companion);
          removed += 1;
        } catch { /* companion absent */ }
      }
    } catch { /* skip unreadable or racing file */ }
  }
  return removed;
}

function writeTerminalReport(filePath, args, snap, previous, err) {
  if (!filePath || (!snap.merged && !snap.closed) || (snap.merged ? previous?.merged : previous?.closed)) return;
  const occurredAt = Date.parse(snap.merged ? snap.mergedAt : snap.closedAt);
  if (!Number.isFinite(occurredAt)) return;
  const actor = snap.merged ? snap.mergedBy : snap.closedBy;
  const summary = `PR #${args.number} ${snap.merged ? '已合并' : '已关闭'}${snap.title ? `：${snap.title}` : ''}`;
  try {
    fs.writeFileSync(filePath, JSON.stringify({
      type: snap.merged ? 'pr.merged' : 'pr.closed',
      summary: summary.slice(0, 400),
      url: snap.url || `https://github.com/${args.repo}/pull/${args.number}`,
      ...(typeof actor === 'string' && actor.trim() ? { actor: actor.slice(0, 100) } : {}),
      occurredAt,
      ...(snap.merged && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(snap.mergeCommit || '')
        ? { mergeCommit: snap.mergeCommit } : {}),
    }), { encoding: 'utf8', flag: 'r+' });
  } catch {
    err('[pr-heartbeat-gate] could not write the terminal report\n');
  }
}

async function gateMain(args, ctx) {
  const { env, out, err, nodeMajor } = ctx;
  const emitPrecheckOk = () => out(`CINDY_PRECHECK_OK\nCINDY_PR_NODE=${nodeMajor}\n`);
  const emitNextCheckAt = (nextAt, isDiagnostic) => {
    if (!args.json && !isDiagnostic && Number.isFinite(nextAt) && nextAt > now) {
      out(`CINDY_NEXT_CHECK_AT=${Math.ceil(nextAt)}\n`);
    }
  };
  if (args.help) {
    usage(err);
    return EXIT_PASS;
  }

  const file = stateFilePath(args.stateDir, args.repo, args.number);
  const now = ctx.now();

  // Same diagnosed failure on the same PR, across all heads and follow-up restarts.
  // Exclusive creation prevents two callers from both consuming its one attempt.
  // Distinct diagnoses share two fixed exclusive slots for the immutable PR ID.
  // Keep receipts in durable user data, independently of observation cache.
  // Never refund or prune this sentinel with the
  // observation/trace state: an interrupted push may already have reached GitHub.
  // This is a budget receipt only; the agent must read live plugin preferences and
  // establish every safety condition in references/ci-retry.md before any Git write.
  if (args.ciRetryRequested) {
    // Parent directory confirmation is not a receipt-file flush capability probe.
    // Keep status read-only and report whether returned receipt evidence was
    // actually flushed; the reservation itself must flush before any Git write.
    ciRetryReceiptIO.confirmParent(args.ciRetryDir);
    // The Agent verifies this serialization and its historical identity scope
    // against GitHub before invoking the CLI; ID migration is not a new budget.
    // Preserve previous outcomes even when this invocation's diagnosis is invalid.
    adoptCiRetryEvidence(args.ciRetryDir, args.ciRetryId);
    const failure = readCiRetryFailure(args.ciRetryFailure);
    if (args.reserveCiRetry) {
      const claim = claimCiRetrySlot(args.ciRetryDir, { prNodeId: args.ciRetryId, failure, sourceHead: args.reserveCiRetry, reservedAt: now });
      if (!claim.created) throw new Error('CI repush budget already consumed for this failure on this PR; verify the previous outcome, do not amend or push again');
    }
    // Malformed or unreadable evidence fails closed. Never reinterpret it as unused.
    const slots = readCiRetrySlots(args.ciRetryDir, args.ciRetryId);
    const reservation = slots.find(value => value && JSON.stringify(value.failure) === JSON.stringify(failure)) ?? null;
    const consumed = slots.filter(Boolean).length;
    emit(args, {
      exitCode: EXIT_PASS, repo: args.repo, number: args.number,
      reason: args.reserveCiRetry ? 'ci-retry-reserved' : 'ci-retry-status',
      detail: !args.reserveCiRetry && consumed === 0
        ? 'Budget only: quota is unused, but receipt-file flush has not been confirmed. A successful reservation must confirm its file flush before any Git write. Read live pr_follow_settings and follow references/ci-retry.md.'
        : !args.reserveCiRetry && consumed === CI_RETRY_PR_LIMIT
        ? 'PR total limit of 2 consumed. Stop and report; no new amend or push regardless of diagnosis. Verify any previous outcome.'
        : 'Budget only, not authorization. Read live pr_follow_settings and follow references/ci-retry.md before Git writes.',
      available: reservation === null && consumed < CI_RETRY_PR_LIMIT,
      // A validated stored slot was read through the flushing I/O boundary.
      // This does not promise that a future new-slot write will succeed.
      receipt_flush_confirmed: consumed > 0,
      pr_limit: CI_RETRY_PR_LIMIT, pr_consumed: consumed, pr_remaining: CI_RETRY_PR_LIMIT - consumed,
      reservation, reservation_only: true,
    }, out);
    return EXIT_PASS;
  }

  const trigger = await ctx.readTrigger();
  const pluginSnapshot = trigger?.recheck?.scheduleId && typeof trigger.recheck.runId === 'string' && /^[\w-]{1,128}$/.test(trigger.recheck.runId)
    ? (await import('./lib/plugin-snapshot.mjs')).consumeSnapshot(args.stateDir, args.repo, args.number, trigger.recheck)
    : null;
  // Host previews leave follow-up observations and trace unchanged. Explicit
  // quota-only CLI commands above retain their separate early-return path.
  const diagnostic = trigger?.kind === 'diagnostic';
  if (!diagnostic) adoptLegacyStateFile(args.stateDir, args.repo, args.number, file);
  const persist = diagnostic ? () => {} : writeState;
  // --last-result:只读最近一轮普通 gate 的实际结果。preRunHook 本身只负责 run/skip；
  // 被 run 唤起的 AI 再结合这份 reason/detail/report 与 fresh snapshot 自主决定是否通知。
  if (args.lastResult) {
    const state = readState(file);
    const lastResult =
      state?.lastResult ??
      (state?.lastDecision
        ? {
            decision:
              state.lastDecision === 'pass'
                ? 'run'
                : state.lastDecision === 'block'
                  ? 'block'
                  : 'skip',
            reason: state.lastDecisionReason ?? 'unknown',
            checkedAt: state.lastCheckedAt ?? state.lastSnapshotFailureAt ?? null,
          }
        : null);
    emit(args, {
      exitCode: EXIT_PASS,
      repo: args.repo,
      number: args.number,
      reason: 'last-result',
      detail: lastResult
        ? `decision=${lastResult.decision} reason=${lastResult.reason}${lastResult.detail ? ` (${lastResult.detail})` : ''}`
        : 'no gate result recorded yet',
      report: lastResult?.report,
      lastResult,
      wait: state?.wait ?? null,
      waitContext: state?.pendingWatch?.waitFacts ?? state?.watch?.waitFacts ?? null,
      ...(lastResult?.decision === 'run' ? { finish: FINISH_HINT } : {}),
    }, out);
    return EXIT_PASS;
  }

  // --suggest 已退役:检查不再降频(每次先做一个低成本探测),保留只读兼容输出。
  if (args.suggest) {
    emit(args, {
      exitCode: EXIT_PASS,
      repo: args.repo,
      number: args.number,
      reason: 'suggest-fixed',
      detail: 'the check paces itself from what it last saw; keep the schedule as created',
    }, out);
    return EXIT_PASS;
  }

  // Finish commands are local: validate before acknowledging or changing any wait.
  if (args.ack || args.deferMinutes !== undefined || args.waitFile || args.resumeReason) {
    if (diagnostic) throw new Error('A diagnostic hook cannot acknowledge or replace a real follow-up wait.');
    const previous = readState(file) ?? {};
    const facts = previous.pendingWatch?.waitFacts ?? previous.watch?.waitFacts;
    if (!args.waitFile && !args.resumeReason) {
      const needsDecision = previous.wait || (args.deferMinutes === undefined &&
        (!facts?.complete || facts.blockers.length || facts.checks.some((c) => c.outcome !== 'passed')
          || facts.threads.some((t) => !t.resolved)));
      if (needsDecision) throw new Error(`finish decision required; state unchanged. ${FINISH_HINT}`);
    }
    // Validate against the earliest released observation BEFORE acknowledging anything.
    const wait = args.waitFile ? makeWait(JSON.parse(fs.readFileSync(args.waitFile, 'utf8')),
      facts, now, previous.wait) : null;
    let next = promotePending(previous, now, args.ack || Boolean(args.resumeReason));
    if (args.bindLocal) {
      const local = bindWorktree(fs.realpathSync(process.cwd()), args.repo, previous);
      next.local = observeWorktree({ ...previous, local, wait }, args.repo, now);
    }
    const acknowledgedHead = next.watch?.headSha ?? facts?.headSha ?? previous.headOid ?? null;
    const conflictAtResume = Boolean(
      args.resumeReason && acknowledgedHead
      && (next.watch?.conflicting || facts?.blockers?.includes('merge_conflict')),
    );
    if (args.resumeReason) {
      delete next.wait;
      delete next.nextAllowAt;
      if (conflictAtResume) {
        const sameHead = previous.resumedConflictHead === acknowledgedHead;
        const count = sameHead ? (Number(previous.resumedConflictCount) || 0) + 1 : 1;
        next.resumedConflictHead = acknowledgedHead;
        next.resumedConflictCount = count;
        if (count >= 2) {
          next.resumedConflictBackoffUntil = now + args.retryBackoffMs;
        } else {
          delete next.resumedConflictBackoffUntil;
        }
      } else {
        delete next.resumedConflictHead;
        delete next.resumedConflictCount;
        delete next.resumedConflictBackoffUntil;
      }
    }
    if (wait) {
      next.wait = wait;
      delete next.nextAllowAt;
      delete next.resumedConflictHead;
      delete next.resumedConflictCount;
      delete next.resumedConflictBackoffUntil;
    }
    let detail = next.watch ? `confirmed head=${String(next.watch.headSha ?? 'none').slice(0, 7)}` : 'confirmed';
    if (args.resumeReason) detail += `; ${args.resumeReason}`;
    if (conflictAtResume) {
      detail += '; merge_conflict still requires a new pushed commit (next check will re-wake if head has not moved)';
    }
    if (args.deferMinutes !== undefined) {
      // defer 隐含 ack,并约定到点再唤起一次;期间新事件照常唤起。
      // deferredHeadOid:当前 head 已用掉一次等待额度(回合制机判依据),head 一变由普通轮清掉。
      const nextAllowAt = now + Math.round(args.deferMinutes * 60_000);
      next = {
        ...next,
        nextAllowAt,
        deferredAt: now,
        ...(next.headOid ? { deferredHeadOid: next.headOid } : {}),
      };
      detail += ` nextAllowAt=${new Date(nextAllowAt).toISOString()}`;
    }
    const notice = waitNotice(wait, now);
    const uncovered = wait?.kind === 'baseline'
      ? uncoveredFailedChecks(wait.checks, facts).map((c) => (c.workflowName ? `${c.workflowName} / ${c.name}` : c.name))
      : [];
    if (wait && waitDueAt(wait) !== null) detail += `; review at ${isoAt(waitDueAt(wait))}`;
    if (wait && Number.isInteger(wait.step)) {
      detail += ` (backoff step ${wait.step + 1}/${BACKOFF_STEPS_MIN.length}; the same blocker on this head waits longer each renewal, up to ${BACKOFF_STEPS_MIN.at(-1) / 60} h)`;
      if (wait.kind === 'retry' && wait.step >= 3) {
        detail += '; if this blocker actually needs human action (such as push authorization or cleaning/handing off another worktree), use kind "human" and notify the user instead of continuing silent retry backoff';
      }
    }
    if (uncovered.length > 0) {
      detail += `; warning: uncovered failing check(s) [${uncovered.join(', ')}] will still wake on base-branch moves`;
    }
    if (notice === 'entered') {
      detail += '; tell the user now who has to act and what exactly they have to do (in a background round also schedule_notify_current_run)';
    } else if (notice === 'reminder') {
      detail += `; still waiting for human action after ${formatDuration(now - wait.since)}: state progress and the blocker; if the user must decide, ask for that specific decision again with a recommendation (in a background round also schedule_notify_current_run)`;
    }
    persist(file, next);
    emit(args, {
      exitCode: EXIT_PASS,
      repo: args.repo,
      number: args.number,
      reason: wait ? 'wait-set' : args.resumeReason ? 'resumed' : args.deferMinutes !== undefined ? 'defer-set' : 'acked',
      detail,
      ...(wait ? { wait } : {}),
      ...(uncovered.length > 0 ? { uncoveredFailedChecks: uncovered } : {}),
      ...(notice ? { notice } : {}),
    }, out);
    return EXIT_PASS;
  }

  if (!fs.existsSync(args.snapshot)) {
    // 确定性配置错误:必须暴露,不能当瞬时抖动跳过
    throw new Error(`snapshot script not found: ${args.snapshot}`);
  }

  let previous = readState(file);
  // The first hook of a newly created schedule must not inherit the old follower's
  // acknowledged failures or waits after the user stopped and started following again.
  // A deferred first run can execute the hook several times; keep the ID so retries
  // use the ordinary pending-watch protocol instead of resetting on every attempt.
  const newFollow = Boolean(trigger?.firstScheduleId && previous?.followStartId !== trigger.firstScheduleId);
  if (newFollow) {
    // Retain only PR-level facts and actual API retry evidence, not the old
    // owner's deliveries, acknowledgements, pacing or suppression markers.
    // New notification fields must not silently inherit an old owner's state.
    const facts = ['headOid', 'roundCount', 'reviewersSeen', 'deferredHeadOid',
      'initialAdditions', 'headSeenAt', 'reviewerBots', 'reviewerBotsVersion', 'reviewerCheckAppBots', 'lastKnownConflicting',
      'currentFingerprint', 'fingerprintFields', 'lastChangeAt', 'inventoryFailures',
      'consecutiveSnapshotFailures', 'lastSnapshotFailureAt', 'snapshotFailureFingerprint',
      'snapshotFailureSummary', 'snapshotFailureBackoffUntil', 'snapshotWatchRetryAt',
      'autoMergeAttempt', 'autoMergeAttempts', 'autoMergeRevokePending'];
    // The 1.5.35 cache stored the failure reason only in lastResult.
    if (previous?.lastResult?.reason === 'snapshot-failed') facts.push('lastResult');
    // CI having existed is a PR fact, not an acknowledgement. Prefer the
    // last observed (possibly unacknowledged) head. When its missing-CI
    // notice still awaits acknowledgement, its original timer is in watch.
    const observed = previous?.pendingWatch ?? previous?.watch;
    const everHadChecks = Boolean(observed?.everHadChecks || previous?.watch?.everHadChecks);
    const awaited = observed?.checksAwaitedSince ??
      (observed?.noChecksReminded && observed.headSha === previous?.watch?.headSha
        ? previous.watch.checksAwaitedSince : null);
    previous = { ...Object.fromEntries(Object.entries(previous ?? {}).filter(([key]) => facts.includes(key))),
      followStartId: trigger.firstScheduleId,
      // Keep the clock only for its original head. If the old notice was
      // confirmed (clock consumed), the new owner can start a fresh clock.
      ...(everHadChecks ? { watch: { everHadChecks, headSha: awaited ? observed.headSha : null,
        checksAwaitedSince: awaited ?? null } } : {}) };
    persist(file, previous);
  }
  const backoffUntil = Math.max(Number(previous?.snapshotFailureBackoffUntil) || 0, pluginSnapshot?.deferredUntil || 0);
  const backingOff = backoffUntil > now;
  if (newFollow && Number(previous?.snapshotFailureBackoffUntil) > now) {
    // Notify the new owner of the previous failure without touching GitHub
    // before the actual retry deadline. The same outage is deduplicated again.
    const inheritedReason = previous.snapshotFailureSummary ||
      (previous.lastResult?.reason === 'snapshot-failed' && previous.lastResult.detail) || 'Previous PR snapshot failed';
    const detail = `${inheritedReason}; retry at ${new Date(backoffUntil).toISOString()}`;
    const lastResult = { decision: 'block', exitCode: EXIT_BLOCK, reason: 'snapshot-failed', detail, checkedAt: now };
    const reports = previous.snapshotFailureFingerprint ? { [previous.snapshotFailureFingerprint]: now } : {};
    persist(file, { ...previous, snapshotFailureReports: reports, lastDecision: 'block',
      lastDecisionReason: lastResult.reason, lastResult });
    throw new Error(detail);
  }
  const watchRetryDue = Number.isFinite(previous?.snapshotWatchRetryAt) && previous.snapshotWatchRetryAt <= now;
  const webhookHealthy = env?.CINDY_PR_WEBHOOK_HEALTHY === '1' || trigger?.webhookHealthy === true;
  if (!diagnostic) {
    gcStalePrCache(args.stateDir, now, path.basename(file, '.json'));
  }
  const hookTrigger = backingOff && !watchRetryDue ? null : trigger;
  if (pluginSnapshot?.deferredUntil || (backingOff && hookTrigger?.source !== 'pr-status')) {
    const detail = `nextProbeAt=${new Date(backoffUntil).toISOString()}`;
    const lastResult = { decision: 'skip', exitCode: EXIT_SKIP, reason: 'snapshot-failure-backoff', detail, checkedAt: now };
    persist(file, { ...previous, lastDecision: 'skip', lastDecisionReason: lastResult.reason, lastResult });
    const nextCheckAt = computeNextCheckAt(previous, now, { webhookHealthy, fallbackNextAt: backoffUntil, reason: lastResult.reason });
    emit(args, { ...lastResult, repo: args.repo, number: args.number, ...(nextCheckAt ? { nextCheckAt } : {}) }, out);
    emitNextCheckAt(nextCheckAt, diagnostic);
    return EXIT_SKIP;
  }
  // 同一账号下任一 PR 触发 GitHub 限流后,其余 PR(含 pr-status 提前触发)在重置前直接静默跳过,
  // 不消耗剩余配额也不重复抛 exit 1 报警。
  const sharedRateLimit = diagnostic ? null : readSharedRateLimit(args.stateDir, now);
  if (sharedRateLimit) {
    const detail = `shared GitHub rate limit; nextProbeAt=${isoAt(sharedRateLimit.until)}`;
    const lastResult = { decision: 'skip', exitCode: EXIT_SKIP, reason: 'snapshot-failure-backoff', detail, checkedAt: now };
    persist(file, { ...(previous ?? {}), lastDecision: 'skip', lastDecisionReason: lastResult.reason, lastResult });
    const nextCheckAt = computeNextCheckAt(previous, now, { webhookHealthy, sharedRateLimitUntil: sharedRateLimit.until, reason: lastResult.reason });
    emit(args, { ...lastResult, repo: args.repo, number: args.number, ...(nextCheckAt ? { nextCheckAt } : {}) }, out);
    emitNextCheckAt(nextCheckAt, diagnostic);
    return EXIT_SKIP;
  }
  const isReconcileWatch = hookTrigger?.kind === 'watch' && hookTrigger?.reason === 'reconcile';
  const repoFile = repoStateFilePath(args.stateDir, args.repo);
  const hint = readState(repoFile)?.baseHint;
  const lastLook = Math.max(previous?.lastFullReadAt || 0, previous?.lastProbeAt || 0);
  const baseChanged = hint && hint.at > lastLook && hint.name === previous?.baseName
    && hint.oid !== previous?.baseOid && !previous?.pendingWatch && !previous?.merged && !previous?.closed;
  const settledBaseline = isSettledBaselineWait(previous);
  const passiveRetry = isPassiveRetryWait(previous);
  const targetedWait = Boolean(previous?.wait) && !passiveRetry
    && ((previous.wait.threads?.length ?? 0) > 0
      || ((previous.wait.checks?.length ?? 0) > 0 && !settledBaseline));
  // 宿主看到这个 PR 的状态变了而提前触发的一轮:不看节奏;明确状态变化直接完整读取,
  // 但 overflow/重连补查 (reason='reconcile') 先走轻量 --probe 验证是否真有评论或状态变化,
  // 避免未变化的 PR 在补查扫表时反复拉全量快照。
  const triggered = args.triggered || (hookTrigger?.kind === 'watch') || newFollow || diagnostic;
  // Neither an idle tick nor an unchanged summary proves that a failed snapshot recovered.
  const recovering = previous?.consecutiveSnapshotFailures > 0;
  let autoMergePolicy = diagnostic ? null : readAutoMergePolicy(args.stateDir);
  const autoMergeProbeBypass = shouldBypassProbeForAutoMerge(previous, autoMergePolicy, {
    repo: args.repo,
    number: args.number,
  });
  // 按阶段决定这一轮要不要看:不到时间就直接跳过,不调用 GitHub,也不改状态。
  const scheduledRetryDue = backoffUntil > 0 && !backingOff;
  const ruleFullReadDue = ruleFullReadAt(previous, args.rule) <= now;
  // Keep the rule's full-read/retry deadline even if the host honors the
  // longer webhook-aware sleep. GitHub failure and rate-limit backoff above
  // intentionally take precedence over the rule deadline.
  const nextCheckForRule = (state, options) => {
    const next = computeNextCheckAt(state, now, { webhookHealthy, ...options });
    const ruleAt = ruleFullReadAt(state, args.rule, now);
    return Number.isFinite(ruleAt) ? Math.min(next ?? Infinity, ruleAt) : next;
  };
  // A scheduled hook can run outside the checkout. Never infer ownership from its cwd.
  const priorLocal = previous?.local;
  if (priorLocal && previous.followStartId && trigger?.scheduleId === previous.followStartId
      && !previous.merged && !previous.closed && !diagnostic && args.rule === 'default') {
    previous.local = observeWorktree(previous, args.repo, now);
  }
  const local = previous?.local;
  const localDue = local?.reason && local.sample !== previous.watch?.localKey
    && trigger?.scheduleId === previous.followStartId && args.rule === 'default' && !diagnostic;
  if (!pluginSnapshot?.pluginFailure && args.pacing && !(localDue && !previous.pendingWatch) && !baseChanged && !scheduledRetryDue && !ruleFullReadDue && !autoMergeProbeBypass) {
    const pace = pacingDue(previous, now, { triggered, minPassSpacingMs: args.minPassSpacingMs, webhookHealthy });
    if (!pace.due) {
      if (local && JSON.stringify(priorLocal) !== JSON.stringify(local)) persist(file, previous);
      const nextCheckAt = nextCheckForRule(previous, {
        fallbackNextAt: pace.nextAt ?? null,
        reason: 'not-due',
      });
      emit(args, {
        exitCode: EXIT_SKIP,
        repo: args.repo,
        number: args.number,
        reason: 'not-due',
        detail: pace.nextAt ? `pace=${pace.pace}; next look at ${isoAt(pace.nextAt)}` : `pace=${pace.pace}`,
        ...(nextCheckAt ? { nextCheckAt } : {}),
      }, out);
      emitNextCheckAt(nextCheckAt, diagnostic);
      if (!args.json && !recovering) emitPrecheckOk();
      return EXIT_SKIP;
    }
  }
  // 先问一句「有没有变」:一个很小的查询,与上次完整读取时一致就不做三四个接口的完整读取。
  // Counts alone cannot reveal a named check's rerun or a thread being resolved/replied to.
  // While explicitly waiting on those items, inspect them each tick rather than waiting 30 minutes.
  // Settled baseline waits (all failed checks finished, no named threads) wait on a base-branch fix
  // rather than a rerun on the old head, so they can use the lightweight probe between 30m full reads.
  // Also skip the probe whenever state already forces a full snapshot (except when a legacy snapshot
  // without embedded `snap.probe` still needs the probe solely to refresh the probe baseline).
  // A merged PR on GitHub is irreversible: once merged is already persisted, evaluate the
  // terminal cleanup / backoff / silence state machine locally with zero GitHub API calls.
  const mergedLocalBypass = Boolean(previous?.merged === true && !diagnostic && !newFollow && !recovering);
  const skipProbe = pluginSnapshot || mergedLocalBypass || localDue || ruleFullReadDue || args.triggered || newFollow || diagnostic || autoMergeProbeBypass
    || (hookTrigger?.kind === 'watch' && !isReconcileWatch)
    || targetedWait || recovering
    || mustFullReadBeforeProbe(previous, now, args.maxSilenceMs)
    || (Boolean(previous?.snapshotProvidesProbe) && !canSkipWithProbe(previous, now, args.maxSilenceMs));
  const readEnv = { ...env, CINDY_PR_FIX_NUMBER: String(previous?.wait?.fixPr ?? '') };
  const probeRun = skipProbe ? null : await ctx.runProbe(args.snapshot, args.repo, args.number, readEnv);
  const probe = parseProbe(probeRun);
  if (!skipProbe && probeAllowsSkip(previous, probe, now, args.maxSilenceMs)) {
    const lastResult = { decision: 'skip', exitCode: EXIT_SKIP, reason: 'unchanged', detail: 'probe matches the last full read', checkedAt: now };
    const shared = readState(repoFile) ?? {};
    if (previous.baseName && probe.base && previous.baseOid !== probe.base) {
      rememberBase(shared, previous.baseName, probe.base, now);
      persist(repoFile, shared);
    }
    const nextState = { ...previous, mergeRetry: undefined,
      ...mergeRetry(previous, probe.status.split(' ')[2] === 'UNKNOWN', now),
      baseOid: probe.base || previous.baseOid, lastProbeAt: now, lastDecision: 'skip', lastDecisionReason: lastResult.reason, lastResult };
    persist(file, nextState);
    const nextCheckAt = nextCheckForRule(nextState, { reason: lastResult.reason });
    emit(args, { ...lastResult, repo: args.repo, number: args.number, ...(nextCheckAt ? { nextCheckAt } : {}) }, out);
    emitNextCheckAt(nextCheckAt, diagnostic);
    if (!args.json) emitPrecheckOk();
    return EXIT_SKIP;
  }
  const probeFailureKind = probeRun && probeRun.code !== 0 ? snapshotDiagnosis(probeRun.stderr).kind : null;
  const useProbeFailure = probeFailureKind === 'rate-limit'
    || probeFailureKind === 'auth'
    || probeFailureKind === 'dns'
    || probeFailureKind === 'timeout'
    || probeFailureKind === 'network';
  if (!mergedLocalBypass && !useProbeFailure && !diagnostic) {
    const sharedRestLimit = readSharedRateLimit(args.stateDir, now, 'rest');
    if (sharedRestLimit) {
      const detail = `shared GitHub REST rate limit; nextProbeAt=${isoAt(sharedRestLimit.until)}`;
      const lastResult = { decision: 'skip', exitCode: EXIT_SKIP, reason: 'snapshot-failure-backoff', detail, checkedAt: now };
      persist(file, { ...(previous ?? {}), lastDecision: 'skip', lastDecisionReason: lastResult.reason, lastResult });
      const nextCheckAt = computeNextCheckAt(previous, now, { webhookHealthy, sharedRateLimitUntil: sharedRestLimit.until, reason: lastResult.reason });
      emit(args, { ...lastResult, repo: args.repo, number: args.number, ...(nextCheckAt ? { nextCheckAt } : {}) }, out);
      emitNextCheckAt(nextCheckAt, diagnostic);
      return EXIT_SKIP;
    }
  }
  const syntheticMergedSnap = mergedLocalBypass
    ? {
        fetchedAt: new Date(now).toISOString(),
        repo: args.repo,
        number: args.number,
        url: previous.url || `https://github.com/${args.repo}/pull/${args.number}`,
        state: 'MERGED',
        closed: true,
        merged: true,
        isDraft: false,
        latestCommitOid: previous.headOid || previous.watch?.headSha || null,
        verdict: 'MERGED_CLEANUP_READY',
        blockers: [],
        checks: [],
        checksSummary: {
          total: 0, totalCount: 0, pending: 0, failed: 0, actionRequired: 0,
          unavailable: false, truncated: false, pendingRuns: [], failingRuns: [], actionRequiredRuns: [],
        },
        reviewThreads: {
          totalCount: 0, fetchedCount: 0, unresolvedCount: 0, activeUnresolvedCount: 0,
          outdatedUnresolvedCount: 0, rawUnresolvedCount: 0, truncated: false, commentsOmitted: 0, nodes: [],
        },
        reviews: [],
        comments: [],
        reactions: [],
        gate: {
          verdict: 'MERGED_CLEANUP_READY', requiredChecksUnavailable: false,
          truncated: false, reviewThreadsTruncated: false, checksTruncated: false,
        },
      }
    : null;
  const run = mergedLocalBypass && !pluginSnapshot?.pluginFailure
    ? { code: 0, stdout: '', stderr: '' }
    : useProbeFailure
      ? { code: probeRun.code, stdout: '', stderr: String(probeRun.stderr ?? '') }
      : pluginSnapshot
        ? pluginSnapshot.pluginFailure
          ? { code: 1, stdout: '', stderr: pluginSnapshot.pluginFailure }
          : { code: 0, stdout: JSON.stringify(pluginSnapshot), stderr: '' }
        : await ctx.runSnapshot(args.snapshot, args.repo, args.number, {
          stateDir: diagnostic ? null : args.stateDir,
          env: readEnv,
        });

  let snap = pluginSnapshot?.pluginFailure ? null : syntheticMergedSnap;
  if (!snap && run.code === 0) {
    try {
      snap = JSON.parse(run.stdout);
    } catch (err) {
      snap = null;
      run.stderr += `\n[gate] snapshot stdout is not valid JSON: ${err.message}`;
    }
  }

  // 普通故障容忍 N 轮抖动;明确限流立即退避,已提醒的故障不每轮重复报警。
  if (!snap) {
    const plan = snapshotFailurePlan(run, previous, now, args.maxSnapshotFailures);
    const { failures } = plan;
    const { summary, ...cause } = plan.diagnosis;
    let effectiveUntil = plan.until;
    let shouldBlock = plan.block;
    let sharedSuppressed = false;
    if (plan.rateLimited && !diagnostic) {
      const sharedClaim = await claimSharedRateLimit(
        args.stateDir,
        { until: plan.until, bucket: plan.rateLimitBucket, reportedBy: `${args.repo}#${args.number}`, summary },
        now,
      );
      effectiveUntil = Math.max(plan.until, sharedClaim.until);
      if (!sharedClaim.claimed) {
        shouldBlock = false;
        sharedSuppressed = true;
      }
    }
    const reports = shouldBlock ? plan.reports : (previous?.snapshotFailureReports ?? {});
    const detail = sharedSuppressed
      ? `${summary}; shared rate-limit backoff already active, nextProbeAt=${isoAt(effectiveUntil)}`
      : `${summary}; snapshotExit=${run.code} failures=${failures}/${args.maxSnapshotFailures}`;
    persist(file, {
      ...(previous ?? {}),
      consecutiveSnapshotFailures: failures,
      lastSnapshotFailureAt: now,
      snapshotFailureFingerprint: plan.fingerprint,
      snapshotFailureSummary: summary,
      snapshotFailureBackoffUntil: effectiveUntil,
      snapshotWatchRetryAt: plan.watchRetryAt,
      snapshotFailureReports: reports,
      lastDecision: shouldBlock ? 'block' : 'skip',
      lastDecisionReason: sharedSuppressed ? 'snapshot-failure-backoff' : 'snapshot-failed',
      lastResult: {
        decision: shouldBlock ? 'block' : 'skip',
        exitCode: shouldBlock ? EXIT_BLOCK : EXIT_SKIP,
        reason: sharedSuppressed ? 'snapshot-failure-backoff' : 'snapshot-failed',
        detail,
        checkedAt: now,
      },
    }, out);
    if (shouldBlock) {
      // Keep wire kind within the host's 5-value contract (dns | timeout | auth | rate-limit | unknown)
      // so deployed Cindy hosts retain structured device/failures/retryAt metadata.
      const wireKind = cause.kind === 'network' ? 'unknown' : cause.kind;
      out(`CINDY_PR_CHECK_DIAGNOSIS ${JSON.stringify({ ...cause, kind: wireKind, failures, retryAt: effectiveUntil })}\n`);
      throw new Error(`${summary}; PR snapshot failed ${failures} consecutive rounds. Scheduled checks may retry from ${new Date(effectiveUntil).toISOString()}\n${run.stderr.trim()}`);
    }
    emit(args, {
      exitCode: EXIT_SKIP,
      repo: args.repo,
      number: args.number,
      reason: sharedSuppressed ? 'snapshot-failure-backoff' : 'snapshot-failed',
      detail,
    }, out);
    return EXIT_SKIP;
  }

  const checkSucceeded = !snap.gate?.truncated && !snap.gate?.requiredChecksUnavailable && !snap.checksSummary?.unavailable
    && !(snap.blockers ?? []).includes('merge_queue_unavailable');
  // 推送后收齐:新提交第一次被看到的时刻,和要等的 bot reviewer(本 PR 见过的 + 本仓库近期见过的)。
  // 开始跟进时已在的提交不知道何时推送,不算新提交(不压)。例外:PR 刚开出来就开始跟进,
  // 这个提交和 PR 一样新,bot 正要给结果,从 PR 创建时刻起算同一个收齐窗口。
  const headFirstSeen = Boolean(snap.latestCommitOid) && Boolean(previous?.headOid) && snap.latestCommitOid !== previous.headOid;
  const openedAt = previous?.headOid ? NaN : Date.parse(snap.createdAt ?? '');
  const justOpened = Number.isFinite(openedAt) && now >= openedAt && now - openedAt < SETTLE_MAX_MS;
  const headSeenAt = headFirstSeen ? now : Number(previous?.headSeenAt) || (justOpened ? openedAt : null);
  const repoState = readState(repoFile) ?? {};
  const repoBots = updateRepoBots(repoState.reviewerBots, snap, now);
  const repoCheckAppBots = updateRepoCheckAppBots(repoState.reviewerCheckAppBots, snap, now);
  const prCheckAppBots = resolvePrCheckAppBots(previous, snap);
  const checkAppBots = [...new Set([...prCheckAppBots, ...Object.keys(repoCheckAppBots)])].sort();
  const waitFor = expectedBots({ snap, previous, repoBots, viewer: snap.viewer });
  // 旧版状态没有 headSeenAt:这个提交不知道何时推送的,不压。
  const settle = settleState({ snap, headSeenAt, expected: waitFor, now, checkAppBots });

  // 卡片可能一直排在繁忙来源会话后面。后台看见授权失效条件时，
  // 先持久化待撤销标记，再清理策略；失败后即使 PR 恢复 READY 也必须继续清理。
  let autoMergeRevokePending = previous?.autoMergeRevokePending ?? null;
  if (!diagnostic && autoMergePolicy) {
    const policyKey = `${args.repo.toLowerCase()}#${args.number}`;
    const grant = autoMergePolicy.prs?.[policyKey];
    const invalidGrant = grant && grant.enabled !== false && (
      snap.state === 'CLOSED' || snap.state === 'MERGED' || snap.closed === true ||
      snap.merged === true || snap.isDraft === true ||
      (typeof snap.baseRefName === 'string' && snap.baseRefName !== grant.base)
    );
    if (!autoMergeRevokePending && invalidGrant) {
      autoMergeRevokePending = { repo: args.repo, number: args.number, authorizedAt: grant.authorizedAt, base: grant.base };
      persist(file, { ...(previous ?? {}), autoMergeRevokePending });
    }
    if (autoMergeRevokePending) {
      ctx.revokePrPolicy(args.stateDir, autoMergeRevokePending);
      autoMergeRevokePending = null;
    }
    // 用户可能在快照读取期间关闭授权；合并判定使用最新落盘策略。
    autoMergePolicy = readAutoMergePolicy(args.stateDir);
  }
  // 每个 SHA 的 pending/unknown/rejected 都要跨分支切换与调度重启保留。
  const autoMergeAttempts = { ...(previous?.autoMergeAttempts ?? {}) };
  if (previous?.autoMergeAttempt?.sha && !autoMergeAttempts[previous.autoMergeAttempt.sha]) {
    autoMergeAttempts[previous.autoMergeAttempt.sha] = previous.autoMergeAttempt;
  }
  let autoMergeAttempt = autoMergeAttempts[snap.latestCommitOid] ?? null;
  // 零队列直合/自动入队(显式授权时才启用,默认关闭):在进目标会话队列前、经完整全绿与实时规则复核后直合或入队远端 PR。
  // 先对照已确认基线检查未处理留言，绝不越过人工评论/回复或机器人实质评审意见直接合并。
  let autoMergeDetail = null;
  let autoMergeEnqueued = false;
  const lastKnownConflictingForAutoMerge =
    typeof previous?.lastKnownConflicting === 'boolean' ? previous.lastKnownConflicting : null;
  const preAutoMergeBaseline = (!diagnostic && autoMergePolicy)
    ? resolveBaselineWatch(previous, snap, now, lastKnownConflictingForAutoMerge).baseline
    : null;
  const preAutoMergeWatch = preAutoMergeBaseline
    ? evaluateWatch(preAutoMergeBaseline, snap, now, lastKnownConflictingForAutoMerge, { reviewerBots: waitFor })
    : null;
  const hasNewBlockingRemarks = preAutoMergeWatch
    ? hasBlockingAutoMergeRemarks(preAutoMergeWatch.events, snap, waitFor)
    : false;
  const filteredBlockingIds = preAutoMergeWatch?.next.autoMergeBlockedByFilteredRemarks ?? [];
  const ownedBranch = snap.sameRepoHead && snap.viewer && snap.viewer === snap.author ? snap.headRefName : null;
  const bound = local && ownedBranch === local.branch && !snap.merged && !snap.closed;
  const localEvent = bound && localDue && previous.headOid === snap.latestCommitOid ? local : null;
  const waitingOnWorktree = (previous?.wait?.worktree === true && previous.wait.headSha === snap.latestCommitOid)
    || Boolean(bound && local.sample);
  let autoMergeFilteredNotice = null;
  if (!diagnostic && autoMergePolicy && !waitingOnWorktree && isSnapshotEligibleForAutoMerge(snap, settle)
      && !hasBlockedAutoMergeAttempt({ autoMergeAttempts }, snap.latestCommitOid)) {
    const policyMatch = matchAutoMergePolicy(autoMergePolicy, {
      repo: args.repo,
      number: args.number,
      viewer: snap.viewer,
      baseRefName: snap.baseRefName,
    });
    if (policyMatch && filteredBlockingIds.length) {
      const pending = previous?.pendingWatch;
      // Retrying the first pending batch must not absorb a later comment.
      if (pending?.filteredNoticeIds || (!pending && !hasNewBlockingRemarks)) {
        autoMergeFilteredNotice = filteredRemarksNotice(snap, filteredBlockingIds, pending, waitFor);
      }
    }
    if (policyMatch && !filteredBlockingIds.length && !hasNewBlockingRemarks) {
      const mergeRes = await ctx.runAutoMerge({
        repo: args.repo,
        number: args.number,
        snap,
        match: policyMatch,
        now,
        persistBeforeWrite: (pendingMarker) => {
          autoMergeAttempt = pendingMarker;
          autoMergeAttempts[pendingMarker.sha] = pendingMarker;
          persist(file, { ...(previous ?? {}), autoMergeAttempts });
        },
      });
      if (mergeRes.outcome === 'merged') {
        autoMergeAttempt = {
          sha: mergeRes.sha,
          status: 'merged',
          method: mergeRes.method,
          scope: mergeRes.scope,
          at: now,
        };
        snap = {
          ...snap,
          state: 'MERGED',
          merged: true,
          closed: true,
          mergedAt: mergeRes.mergedAt || new Date(now).toISOString(),
          mergedBy: mergeRes.alreadyMerged || mergeRes.confirmedByRecheck ? mergeRes.mergedBy : mergeRes.actor,
          mergeCommit: mergeRes.mergeCommit,
          verdict: 'MERGED_CLEANUP_READY',
          blockers: [],
        };
        autoMergeDetail = `auto-merged (${mergeRes.scope} policy, method=${mergeRes.method}, sha=${String(mergeRes.sha).slice(0, 7)})`;
      } else if (mergeRes.outcome === 'enqueued') {
        autoMergeAttempt = {
          sha: mergeRes.sha,
          status: 'enqueued',
          method: 'merge_queue',
          scope: mergeRes.scope,
          ...(mergeRes.entryId ? { entryId: mergeRes.entryId } : {}),
          at: now,
        };
        snap = {
          ...snap,
          verdict: 'WAITING_CI',
          blockers: ['merge_queue_pending'],
          mergeQueue: {
            status: 'ENQUEUED',
            entryId: mergeRes.entryId ?? null,
            state: 'AWAITING_CHECKS',
            eventId: null,
            reason: null,
            groupCommitOid: null,
            checksSummary: {
              total: 0, totalCount: 0, pending: 0, failed: 0, actionRequired: 0,
              unavailable: false, truncated: false, pendingRuns: [], failingRuns: [], actionRequiredRuns: [],
            },
            blockers: ['merge_queue_pending'],
          },
        };
        autoMergeEnqueued = true;
        autoMergeDetail = `auto-enqueued in merge queue (${mergeRes.scope} policy, sha=${String(mergeRes.sha).slice(0, 7)})`;
      } else if (mergeRes.outcome === 'rejected') {
        autoMergeAttempt = {
          sha: mergeRes.sha,
          status: 'rejected',
          method: mergeRes.method,
          scope: mergeRes.scope,
          reason: mergeRes.reason,
          at: now,
        };
      } else if (mergeRes.outcome === 'unknown') {
        autoMergeAttempt = {
          sha: mergeRes.sha,
          status: 'unknown',
          method: mergeRes.method,
          scope: mergeRes.scope,
          reason: mergeRes.reason,
          at: now,
        };
      } else if (mergeRes.outcome === 'not-eligible' && mergeRes.reason) {
        if (isPersistentAutoMergeIneligible(mergeRes.reason)) {
          autoMergeAttempt = {
            sha: snap.latestCommitOid,
            status: 'ineligible',
            scope: policyMatch.scope,
            reason: mergeRes.reason,
            at: now,
          };
        } else {
          autoMergeDetail = `auto-merge skipped (${mergeRes.reason})`;
        }
      }
      if (autoMergeAttempt?.sha) autoMergeAttempts[autoMergeAttempt.sha] = autoMergeAttempt;
    }
  }

  const readyPolicy = autoMergePolicy
    ? resolveReadyActionPolicy(autoMergePolicy, {
        repo: args.repo,
        number: args.number,
        viewer: snap.viewer,
        baseRefName: snap.baseRefName,
      })
    : { action: 'notify', scope: 'default', entry: null };

  const decision = decide({
    localEvent,
    snap,
    previous,
    now,
    maxPassAttempts: args.maxPassAttempts,
    retryBackoffMs: args.retryBackoffMs,
    minPassSpacingMs: args.minPassSpacingMs,
    maxSilenceMs: args.maxSilenceMs,
    settle,
    autoMergeEnqueued,
    autoMergeAttempt,
    autoMergeFilteredNotice,
    readyAction: readyPolicy.action,
    reviewerBots: waitFor,
    rule: args.rule,
    ruleFile: args.ruleFile,
  });
  if (autoMergeDetail) {
    if (autoMergeEnqueued && decision.exitCode === EXIT_SKIP) {
      decision.reason = 'auto-enqueued';
    }
    decision.detail = decision.detail ? `${decision.detail}; ${autoMergeDetail}` : autoMergeDetail;
    decision.report = decision.report ? `${decision.report}\n- ${autoMergeDetail}` : `- ${autoMergeDetail}`;
  }
  const passed = decision.exitCode === EXIT_PASS;
  if (passed && !snap.merged && !snap.closed) {
    if (readyPolicy.action === 'silent') {
      decision.detail = decision.detail
        ? `${decision.detail}; when_ready=silent (stay silent if PR is ready to merge with no user decision)`
        : 'when_ready=silent (stay silent if PR is ready to merge with no user decision)';
    } else if (readyPolicy.fallbackReason) {
      const note = `when_ready=notify (merge grant skipped: ${readyPolicy.fallbackReason}; notify when ready instead of waiting for auto-merge)`;
      decision.detail = decision.detail ? `${decision.detail}; ${note}` : note;
    }
  }
  if (passed && snap.gate?.requiredChecksUnavailable && snap.verdict === 'NOT_READY'
      && !snap.isDraft && decision.nextPendingWatch?.headSha === snap.latestCommitOid) {
    decision.nextPendingWatch = { ...decision.nextPendingWatch, inventoryRecoveryOwed: true };
  }
  if (passed && snap.gate?.requiredChecksUnavailable) decision.detail += '; rules unknown: observed check results are not proof the PR is ready to merge';
  const nextRepoState = { ...repoState, reviewerBots: repoBots };
  if (snap.baseRefName && snap.baseCommitOid && !mergedLocalBypass) {
    rememberBase(nextRepoState, snap.baseRefName, snap.baseCommitOid, now);
  }
  if (Object.keys(repoCheckAppBots).length) nextRepoState.reviewerCheckAppBots = repoCheckAppBots;
  else delete nextRepoState.reviewerCheckAppBots;
  persist(repoFile, nextRepoState);
  // 回合状态:per-head 持久化,供「回合制与收敛止损」的机判使用(references/review-convergence.md)。
  // 这些信息理论上能从即时快照推导,但快照的 reviews 窗口只有 50 条、defer 痕迹又只活
  // 一轮,推导出的判据在边界上会失效 —— 所以由 gate 用确定性代码跨轮累积:
  // - headOid / roundCount:head 每变一次算新一轮,不受 reviews 窗口截断影响;
  // - reviewersSeen:见过的 review 作者全集(含人类与作者本人的 inline 回复,worker
  //   自行剔除后作为「应等待的 bot reviewer」集合);
  // - deferredHeadOid:当前 head 是否已用掉一次等待额度,head 变化即清零。
  const prevHeadOid = previous?.headOid ?? null;
  const headOid = snap.latestCommitOid ?? prevHeadOid ?? null;
  const headChanged = Boolean(snap.latestCommitOid) && snap.latestCommitOid !== prevHeadOid;
  // 首次建档(中途给老 PR 挂 gate / 状态文件丢失重建)不能从 1 起数,否则已打了十轮
  // 补丁的 PR 会被当成第 1 轮、永远够不到止损线 —— 用可见 reviews 窗口里不同的
  // review 目标 commit 数保守播种(窗口被截断时仍是下界,读侧另与快照近似取较大值)。
  const seededRounds = Math.max(
    1,
    new Set((snap.reviews ?? []).map((r) => r?.commitOid).filter(Boolean)).size,
  );
  const roundCount = !prevHeadOid
    ? Math.max(Number(previous?.roundCount) || 0, seededRounds)
    : headChanged
      ? (Number(previous?.roundCount) || 0) + 1
      : Number(previous?.roundCount) || seededRounds;
  const reviewersSeen = [
    ...new Set([
      ...(Array.isArray(previous?.reviewersSeen) ? previous.reviewersSeen : []),
      ...(snap.reviews ?? []).map((r) => r?.author).filter(Boolean),
    ]),
  ].sort();
  const deferredHeadOid = headChanged ? null : (previous?.deferredHeadOid ?? null);
  // 范围膨胀基线:首次见到有效 additions 时锚定,此后跨轮携带不变(中途建档的老 PR
  // 从建档时刻起算,增长只会被低估不会误报)。
  const initialAdditions = Number.isFinite(Number(previous?.initialAdditions))
    ? Number(previous.initialAdditions)
    : Number.isFinite(Number(snap.additions))
      ? Number(snap.additions)
      : undefined;
  // 机判提示打进放行 detail(回合止损/范围膨胀/临门一脚/无底洞,见 passAdvisories 注释)。
  // 草稿与终态(merged/closed)轮不掺和 —— 那两种状态各有专用指令。
  if (passed && !snap.merged && !snap.closed && !snap.isDraft) {
    const advisories = passAdvisories(snap, roundCount, { initialAdditions });
    if (advisories.length) decision.detail = `${decision.detail}; ${advisories.join('; ')}`;
  }
  // 合并态 carry-forward:本轮已算出就刷新,未知窗口(GitHub 重算中)保留上次已知值。
  const lastKnownConflicting = mergeSignalKnown(snap)
    ? normalizeConflicting(snap, null)
    : typeof previous?.lastKnownConflicting === 'boolean'
      ? previous.lastKnownConflicting
      : null;
  // 上次读到检查在跑、合并态还没算出、或快照内检查列表与探测计数发生时间错位:
  // 下一轮不靠探测跳过，按活跃节奏直接完整读取。
  const checksTrustworthy = !snap.checksSummary?.unavailable && !snap.checksSummary?.truncated;
  const snapshotHasProbe = Boolean(snap && Object.hasOwn(snap, 'probe'));
  const snapProbe = snapshotHasProbe ? parseProbeValue(snap.probe) : null;
  const probeSkewed = !snap.merged && !snap.closed && checksTrustworthy && snapshotHasProbe && !snapProbe;
  const inFlight = !mergeSignalKnown(snap)
    || (snap.checks ?? []).some((c) => checkOutcome(c) === 'pending')
    || snap.mergeQueue?.status === 'ENQUEUED'
    || probeSkewed;
  const savedProbe = !checksTrustworthy || autoMergeEnqueued
    ? null
    : snapshotHasProbe
      ? snapProbe
      : probe;
  const persistedState = {
    // watch 只由 --ack / --defer 或「没有新事件」推进,放行时不推进
    watch: decision.nextWatch,
    ...(ownedBranch ? { ownedBranch } : {}),
    ...(bound ? { local } : {}),
    baseName: snap.baseRefName, baseOid: snap.baseCommitOid,
    ...mergeRetry(previous, !snap.closed && !snap.merged && (snap.mergeable === 'UNKNOWN'
      || snap.mergeStateStatus === 'UNKNOWN' || snap.blockers?.includes('mergeability_pending')), now),
    ...(args.rule !== 'default' ? { followRule: args.rule, ruleIssue: decision.ruleIssue ?? null } : {}),
    ...(decision.nextRuleState && (decision.ruleIssue || decision.nextPendingWatch || decision.reason === 'settling')
      ? { ruleState: decision.nextRuleState } : {}),
    ...((decision.nextOutdatedCleanupKey || previous?.outdatedCleanupKey)
      ? { outdatedCleanupKey: decision.nextOutdatedCleanupKey || previous.outdatedCleanupKey } : {}),
    ...(previous?.followStartId ? { followStartId: previous.followStartId } : {}),
    ...(Object.keys(autoMergeAttempts).length ? { autoMergeAttempts } : {}),
    ...(autoMergeRevokePending ? { autoMergeRevokePending } : {}),
    ...(decision.nextWait ? { wait: decision.nextWait } : {}),
    ...(decision.nextResumedConflict
      ? {
          resumedConflictHead: decision.nextResumedConflict.head,
          resumedConflictCount: decision.nextResumedConflict.count,
          ...(decision.nextResumedConflict.backoffUntil
            ? { resumedConflictBackoffUntil: decision.nextResumedConflict.backoffUntil }
            : {}),
        }
      : {}),
    ...(decision.nextPendingWatch
      ? {
          pendingWatch: decision.nextPendingWatch,
          pendingKey: decision.nextPendingKey,
          pendingPassCount: decision.nextPendingCount,
        }
      : {}),
    ...(decision.nextRetryBackoffUntil ? { retryBackoffUntil: decision.nextRetryBackoffUntil } : {}),
    ...(decision.nextStuckSilenced ? { stuckSilenced: true } : {}),
    ...(decision.nextTerminalPassCount ? { terminalPassCount: decision.nextTerminalPassCount } : {}),
    ...(decision.nextTerminalBackoffUntil ? { terminalBackoffUntil: decision.nextTerminalBackoffUntil } : {}),
    ...(decision.nextTerminalSilenced ? { terminalSilenced: true } : {}),
    // 旧版状态的未确认指纹:在 agent 确认前保留,让升级那一轮能继续按未确认处理
    ...(previous?.pendingFingerprint && !previous?.watch && decision.nextPendingWatch
      ? { pendingFingerprint: previous.pendingFingerprint } : {}),
    inventoryFailures: snap.gate?.requiredChecksUnavailable ? (previous?.inventoryFailures ?? 0) + 1 : 0,
    inventoryNoticeAt: decision.nextPendingKey === 'required-checks-unavailable' && passed ? now : previous?.inventoryNoticeAt ?? null,
    currentFingerprint: decision.fingerprint,
    verdict: snap.verdict ?? null,
    blockers: snap.blockers ?? [],
    // NEEDS_WORK 里若只剩明确的人工批准 thread,下一轮 gate 静默跳过
    humanOnlyPending: isHumanOnlyReviewPending(snap),
    merged: Boolean(snap.merged),
    closed: Boolean(snap.closed),
    url: snap.url ?? null,
    ...(savedProbe ? { probe: savedProbe } : {}),
    ...(snapshotHasProbe ? { snapshotProvidesProbe: true } : {}),
    inFlight,
    lastFullReadAt: now,
    consecutiveSnapshotFailures: !checkSucceeded
      ? Number(previous?.consecutiveSnapshotFailures) || 0 : 0,
    ...(!checkSucceeded && previous?.snapshotFailureReports
      ? { snapshotFailureReports: previous.snapshotFailureReports } : {}),
    ...(!checkSucceeded && backingOff && { snapshotFailureBackoffUntil: backoffUntil, snapshotWatchRetryAt: now + TICK_MS }),
    lastCheckedAt: now,
    lastDecision: passed ? 'pass' : 'skip',
    lastDecisionReason: decision.reason,
    lastResult: {
      decision: passed ? 'run' : 'skip',
      exitCode: decision.exitCode,
      reason: decision.reason,
      detail: decision.detail,
      ...(decision.report ? { report: decision.report } : {}),
      verdict: snap.verdict ?? null,
      blockers: snap.blockers ?? [],
      headSha: snap.latestCommitOid ?? null,
      baseRefName: snap.baseRefName ?? null,
      readyAction: readyPolicy.action,
      ...(readyPolicy.fallbackReason ? { readyActionFallback: readyPolicy.fallbackReason } : {}),
      checkedAt: now,
    },
    ...(previous?.lastAckAt ? { lastAckAt: previous.lastAckAt } : {}),
    // 跳过的轮次也要把上次放行时间带下去:「距上次放行多久」是空放行与保底巡检的依据
    ...(passed
      ? { lastPassAt: now }
      : previous?.lastPassAt
        ? { lastPassAt: previous.lastPassAt }
        : {}),
    // 从未放行过:固定住首次检查时间,作为保底巡检的计时起点(lastCheckedAt 每轮都会刷新)
    ...(!passed && !previous?.lastPassAt
      ? { silenceSince: Number(previous?.silenceSince) || Number(previous?.lastCheckedAt) || now }
      : {}),
    // 放行即消费掉 defer;跳过时原样保留,否则 defer 永远只生效一轮。
    ...(decision.keepNextAllowAt ? { nextAllowAt: previous.nextAllowAt } : {}),
    // 回合状态(见上方注释):writeState 是整对象替换,必须显式带上才能跨轮存活
    ...(initialAdditions !== undefined ? { initialAdditions } : {}),
    ...(headOid ? { headOid, roundCount } : {}),
    ...(reviewersSeen.length ? { reviewersSeen } : {}),
    ...(deferredHeadOid ? { deferredHeadOid } : {}),
    ...(typeof lastKnownConflicting === 'boolean' ? { lastKnownConflicting } : {}),
    // 节奏与收齐:新提交首次看到的时刻、本 PR 见过的 bot reviewer、收齐窗口截止、上次有变化的时刻
    ...(headSeenAt ? { headSeenAt } : {}),
    ...(() => {
      const resolved = resolvePrReviewerBots(previous, snap);
      return {
        reviewerBots: resolved.bots,
        reviewerBotsVersion: resolved.version,
        ...(prCheckAppBots.length ? { reviewerCheckAppBots: prCheckAppBots } : {}),
      };
    })(),
    ...(settle.open && decision.reason === 'settling' ? { settleUntil: settle.until } : {}),
    lastChangeAt: decision.fingerprint !== previous?.currentFingerprint || !previous?.lastChangeAt
      ? now : previous.lastChangeAt,
    fingerprintFields: fingerprintFieldHashes(
      snap,
      typeof previous?.lastKnownConflicting === 'boolean' ? previous.lastKnownConflicting : null,
    ),
  };
  persist(file, persistedState);
  if (!diagnostic && (decision.exitCode === EXIT_PASS || decision.exitCode === EXIT_SKIP)) {
    writeTerminalReport(env.CINDY_REPORT_FILE, args, snap, previous, err);
  }

  const nextCheckAt = decision.exitCode === EXIT_SKIP
    ? nextCheckForRule(persistedState, {
        settle: readyPolicy.action === 'merge'
          ? settle
          : (settle?.open ? { open: true, until: settle.until } : null),
        reason: decision.reason,
      })
    : null;

  const pendingLine = recheckPendingLine(trigger?.recheck, () =>
    !args.json && !diagnostic && decision.exitCode === EXIT_PASS && decision.nextPendingWatch &&
    !decision.nextRetryBackoffUntil && !decision.nextStuckSilenced &&
    !decision.nextTerminalSilenced && !decision.nextTerminalBackoffUntil &&
    !decision.nextOutdatedCleanupKey &&
    (decision.nextPendingKey !== 'terminal' || decision.nextPendingCount < args.maxPassAttempts));

  emit(args, {
    exitCode: decision.exitCode,
    repo: args.repo,
    number: args.number,
    reason: decision.reason,
    detail: diagnostic ? `${decision.detail}; diagnostic only, follow-up state unchanged` : decision.detail,
    report: decision.report,
    verdict: snap.verdict ?? null,
    ...(nextCheckAt ? { nextCheckAt } : {}),
    ...(passed ? { finish: FINISH_HINT } : {}),
  }, out, pendingLine);
  emitNextCheckAt(nextCheckAt, diagnostic);
  // Optional host marker: healthy SKIP is recovery, backoff SKIP is not.
  if (!args.json && checkSucceeded) {
    emitPrecheckOk();
  }
  return decision.exitCode;
}

/**
 * 把路径归一到真实路径;取不到(argv[1] 不是真实文件等)就原样返回,不为此中断启动。
 */
function realpathOrSelf(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return target;
  }
}

/**
 * 直接执行时才跑 main(被测试 import 时只取纯函数)。
 *
 * **两侧都要先归一到真实路径再比。** Cindy 把技能经软链(插件技能的私有投影入口、Claude 的临时链接目录等)投影给各 Agent,agent 会话
 * 里看到的 skill 目录就是那个软链路径;照它拼出的命令会让 `process.argv[1]` 带着软链前缀,
 * 而 `import.meta.url` 默认已被 Node 解析成真实路径 —— 两者不等,main 被静默跳过,脚本
 * exit 0 什么都不做。而 exit 0 在 preRunHook 协议里的语义恰好是「放行」,于是 gate 退化成
 * 「每轮无条件唤起 agent、一个判定都不做」,`--ack` 也一并静默失效(2026-08-01 实测)。
 *
 * 反向同样要防:`node --preserve-symlinks` 下反而是 `import.meta.url` 保留软链,所以不能
 * 只归一 argv 那一侧。
 */
/**
 * 可注入入口:CLI 与测试共用同一条判定路径。测试在进程内调用,注入时钟、快照执行器与输出,
 * 不必为每一轮各起两个 node 进程;CLI 使用真实实现。任何未预期错误按协议 fail-closed。
 */
/**
 * 宿主经 stdin 传给前置检查一个 JSON(schedule-pre-run),提前触发的轮次带 `trigger`:
 * `{ kind: 'watch', source, detail }`。手动运行(终端)没有 stdin,不等待。
 */
export async function readHookTrigger(stdin = process.stdin, timeoutMs = 500) {
  if (!stdin || stdin.isTTY) return null;
  const text = await new Promise((resolve) => {
    let data = '';
    const done = () => { clearTimeout(timer); stdin.removeAllListeners('data'); stdin.removeAllListeners('end'); resolve(data); };
    const timer = setTimeout(done, timeoutMs);
    stdin.setEncoding?.('utf8');
    stdin.on('data', (chunk) => { data += chunk; if (data.length > 64 * 1024) done(); });
    stdin.on('end', done);
    stdin.on('error', done);
  });
  try {
    const payload = JSON.parse(text);
    const trigger = payload && typeof payload.trigger === 'object' ? payload.trigger : null;
    const webhookHealthy = payload?.webhookHealthy === true;
    if (payload?.event === 'schedule-pre-run' &&
      (payload.scheduleId === 'test' || payload.scheduleId === 'self-test') && payload.runId === payload.scheduleId) {
      return { kind: 'diagnostic' };
    }
    if (payload?.event === 'schedule-pre-run' && payload.scheduleId) {
      const { runId, recheckPendingSupported, scheduleId } = payload;
      return {
        ...trigger,
        ...(typeof scheduleId === 'string' && payload.lastFinishedAt == null ? { firstScheduleId: scheduleId } : { scheduleId }),
        ...(webhookHealthy ? { webhookHealthy: true } : {}),
        recheck: { runId, recheckPendingSupported, scheduleId },
      };
    }
    if (webhookHealthy) {
      return { ...(trigger ?? {}), webhookHealthy: true };
    }
    return trigger;
  } catch {
    return null;
  }
}

export async function runGate(argv, {
  env = process.env,
  now = Date.now,
  runSnapshot: snapshotRunner = runSnapshot,
  runProbe: probeRunner = runProbe,
  runAutoMerge: autoMergeRunner = attemptAutoMerge,
  revokePrPolicy: revokePrPolicyRunner = revokePrAutoMergePolicy,
  readTrigger = readHookTrigger,
  out = (text) => process.stdout.write(text),
  err = (text) => process.stderr.write(text),
  nodeVersion = process.versions.node,
} = {}) {
  const nodeMajor = supportedNodeMajor(nodeVersion);
  if (!nodeMajor) {
    err(`[pr-heartbeat-gate] Node.js ${MIN_NODE_MAJOR}+ is required (running ${nodeVersion || 'unknown'}). Switch to pr-node.cjs in Automation settings.\n`);
    return EXIT_BLOCK;
  }
  let record, traceFile, args, code;
  const at = now();
  try {
    args = parseArgs(argv, env);
    if (!args.help) {
      // The effective directory comes from the completed parse, even if a CI
      // value is missing before --state-dir. Reject ambiguous historical roots
      // first, then preserve raw bytes before semantic validation/adoption.
      if (args.ciRetryRequested) {
        refuseAlternateCiRetryRoot(args.ciRetryDir);
        preserveCiRetryEvidence(args.stateDir, args.ciRetryDir);
      }
      validateArgs(args);
    }
    try {
    if (!args.help && !args.lastResult && !args.suggest && !args.ciRetryRequested && env.CINDY_PR_TRACE !== '0') {
      const file = stateFilePath(args.stateDir, args.repo, args.number);
      traceFile = file + '.trace.jsonl';
      const before = readState(file);
      record = { schema: 1, at, replayable: args.rule !== 'custom' && !args.bindLocal && !before?.local, repo: args.repo, number: args.number,
        argv: argv.filter((v,i) => !['--state-dir','--snapshot','--wait','--rule-file'].includes(v)
          && !['--state-dir','--snapshot','--wait','--rule-file'].includes(argv[i-1])),
        before: scrub(before, HUMAN_APPROVAL_LANGUAGE),
        repoBefore: scrub(readState(repoStateFilePath(args.stateDir,args.repo)), HUMAN_APPROVAL_LANGUAGE),
        ...(args.waitFile ? {waitPlan:{...scrub(JSON.parse(fs.readFileSync(args.waitFile,'utf8')),HUMAN_APPROVAL_LANGUAGE),reason:'recorded wait'}} : {}) };
    }
    } catch { record = null; }
    const ctx = { env, now: () => at, out, err, nodeMajor,
      runSnapshot: async (...a) => {
        const value = await snapshotRunner(...a);
        if (record) {
          try {
            const snap = JSON.parse(value.stdout);
            record.snapshot = scrub(snap, HUMAN_APPROVAL_LANGUAGE);
            if (snap.comments?.some(comment => quietCiRemark({ ...comment, source: 'comment' }, snap))) {
              record.replayable = false;
              record.omitted = 'review-summary-redacted';
            }
          }
          catch { record.replayable = false; record.omitted = 'snapshot-failed'; }
        }
        return value;
      },
      runProbe: async (...a) => { const value = await probeRunner(...a); if (record) { try { record.probe = value.code === 0 ? JSON.parse(value.stdout) : null; } catch { record.probe = null; } } return value; },
      runAutoMerge: autoMergeRunner,
      revokePrPolicy: revokePrPolicyRunner,
      readTrigger: async () => {
        const event = await readTrigger();
        if (event?.kind === 'diagnostic') {
          // Do not append a diagnostic observation to the replayable production trace.
          record = null;
          return { kind: 'diagnostic' };
        }
        const url = `https://github.com/${args.repo}/pull/${args.number}`;
        let trigger = null;
        if (event?.kind === 'watch') {
          // Keep replay deterministic without retaining arbitrary event details.
          trigger = {
            kind: 'watch',
            ...(event.reason === 'reconcile' ? { reason: 'reconcile' } : {}),
          };
          if (event.source === 'pr-status' && typeof event.detail === 'string' && event.detail.toLowerCase() === url.toLowerCase()) {
            trigger = {
              kind: 'watch',
              source: 'pr-status',
              detail: url,
              ...(event.reason === 'reconcile' ? { reason: 'reconcile' } : {}),
            };
          }
        }
        if (typeof event?.firstScheduleId === 'string' && event.firstScheduleId) {
          trigger = { ...trigger, firstScheduleId: event.firstScheduleId };
        }
        if (event?.webhookHealthy === true) {
          trigger = { ...trigger, webhookHealthy: true };
        }
        if (record) record.trigger = trigger;
        return event?.scheduleId || event?.recheck
          ? { ...trigger, scheduleId: event.scheduleId, recheck: event.recheck }
          : trigger;
      },
    };
    code = await gateMain(args, ctx);
  } catch (error) {
    err(`[pr-heartbeat-gate] ${error.message}\n`);
    code = EXIT_BLOCK;
  }
  if (record) {
    const state = readState(stateFilePath(args.stateDir,args.repo,args.number));
    record.exitCode = code;
    record.decision = args.waitFile ? 'wait' : args.resumeReason ? 'resume' : args.ack ? 'ack'
      : args.deferMinutes !== undefined ? 'defer' : state?.lastResult?.reason ?? 'error';
    // Never retain the human/model explanation passed to resume.
    if (record.argv.includes('--resume')) record.argv[record.argv.indexOf('--resume')+1] = 'recorded resume';
    // Pacing-only firings contain no new evidence. Do not duplicate the old state each tick.
    if (record.trigger?.firstScheduleId || record.snapshot || Object.hasOwn(record,'probe') || ['wait','resume','ack','defer'].includes(record.decision) || record.replayable === false) {
      // 连续编号放在状态文件旁的小文件里(不动状态本身),写入失败也照常前进:
      // 下一条成功记录的编号会跳号,回放据此标出缺口。
      try {
        const seqFile = `${stateFilePath(args.stateDir, args.repo, args.number)}.trace-seq`;
        const last = Number.parseInt(fs.existsSync(seqFile) ? fs.readFileSync(seqFile, 'utf8') : '0', 10) || 0;
        record.seq = last + 1;
        fs.writeFileSync(seqFile, String(record.seq), { mode: 0o600 });
      } catch { /* Numbering must not change the follow decision. */ }
      appendTrace(traceFile, record);
    }
  }
  return code;
}

const entryPath = process.argv[1] ? realpathOrSelf(process.argv[1]) : null;
if (entryPath && entryPath === realpathOrSelf(fileURLToPath(import.meta.url))) {
  runGate(process.argv.slice(2)).then((code) => process.exit(code));
}
