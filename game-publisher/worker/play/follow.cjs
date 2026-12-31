'use strict';

// 作品跟进：和 GitHub 插件跟进 PR 一样，跟进是一条 Cindy 自动化（cindy_scheduler），不是插件进程里的定时器。
// - 自动化每轮先跑前置检查 play-gate.cjs：用随包 CLI 查发布检查和推荐评审，算出「现在到哪一步」（observe），
//   再决定要不要叫醒绑定任务里的 AI（decide）。没事就跳过本轮，不花 token。
// - 叫醒只在两种时候：要动手（评审要求修改、发布检查没过）→ fix；作者该知道的节点（转人工、已上线、通过、没通过、
//   需要作者拿主意）→ report。每一步只叫醒一次。
// - 「现在该谁做什么」以 CLI 的判断为准（stage / action），插件不另算一套。
// 本文件只放纯逻辑和跟进记录的读写，插件 worker 和前置检查脚本共用。
//
// 跟进记录放在 ~/.config/xd-games/game-publisher-play-follow/：
// - <gameId>.json       插件写：目录、标题、绑定的任务和自动化、设置
// - <gameId>.gate.json  前置检查写：最近一次看到的状态、叫醒记录
// - <gameId>.poster.json 作品卡上的海报：卡片所说那一版的封面
// 各写各的文件，不会互相覆盖。

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
// 每个阶段多久再看一次（写进 CINDY_NEXT_CHECK_AT）
const NEXT = {
  checking: 2 * MIN, manual: 30 * MIN, check_failed: 30 * MIN,
  queued: 3 * MIN, reviewing: 3 * MIN, needs_changes: 10 * MIN, ask_author: 30 * MIN,
  awaiting_decision: 30 * MIN, review_failed: 30 * MIN, unknown: 10 * MIN, final: 24 * HOUR,
};
const ERROR_BACKOFF = [2 * MIN, 5 * MIN, 15 * MIN, 30 * MIN];
// 同一条申请最多自动修改几轮（安全上限）。同一条意见改了还在，CLI 到第 3 轮就转成 ask_author
const MAX_AUTO_FIX_ROUNDS = 5;
// 走到这些阶段，这次送审就结束了：自动化删掉，卡片停在结果上
const FINAL = new Set(['community', 'test_ready', 'live', 'approved', 'rejected', 'withdrawn', 'removed', 'hidden', 'none']);
// 作者该知道的节点：进入时叫醒一次，让 AI 把卡片挪到最新处并说一句
const REPORT = new Set(['community', 'test_ready', 'manual', 'live', 'approved', 'rejected', 'ask_author', 'removed']);
const GAME_ID_RE = /^u-[A-Za-z0-9]{10}$/;
// 早期作品用短名当编号（如 blast-maze），格式同 CLI 的 OPEN_WORK_ID_RE。编号会拼进文件名和自动化命令，只认这两种；settings 留给设置文件。
const WORK_ID_RE = /^(?:u-[A-Za-z0-9]{10}|(?!u-|gh-|settings$)[a-z0-9][a-z0-9-]{1,31})$/;
const isWorkId = id => typeof id === 'string' && WORK_ID_RE.test(id);
const LEGACY_STAGE = { queued: 'queued', reviewing: 'reviewing', changes_requested: 'needs_changes', approved: 'approved', rejected: 'rejected', withdrawn: 'withdrawn', none: 'none' };
const LEGACY_ACTION = { queued: 'wait', reviewing: 'wait', changes_requested: 'fix', approved: 'done', rejected: 'ask_author', withdrawn: 'idle', none: 'idle' };

const str = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);

function defaultFollowDir() {
  return process.env.TAPTAP_PLAY_FOLLOW_DIR || path.join(os.homedir(), '.config', 'xd-games', 'game-publisher-play-follow');
}

function createStore(dir = defaultFollowDir()) {
  const file = (id, kind) => {
    if (!isWorkId(id)) throw new Error(`不是游戏 ID：${id}`);
    return path.join(dir, kind ? `${id}.${kind}.json` : `${id}.json`);
  };
  const read = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  // 先写临时文件再改名：另一个进程读到的永远是完整的 JSON
  const write = (f, obj) => {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${f}.${process.pid}.${Date.now().toString(36)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
    fs.renameSync(tmp, f);
    return obj;
  };
  return {
    dir,
    get: id => read(file(id)),
    gate(id) {
      const gate = read(file(id, 'gate'));
      return gate?.followStartedAt !== undefined && gate.followStartedAt !== (read(file(id))?.startedAt ?? null) ? null : gate;
    },
    put(id, patch) {
      const cur = read(file(id)) || { v: 1, gameId: id, createdAt: new Date().toISOString() };
      return write(file(id), { ...cur, ...patch, gameId: id, updatedAt: new Date().toISOString() });
    },
    putGate: (id, obj) => write(file(id, 'gate'), obj),
    clearGate(id) { try { fs.unlinkSync(file(id, 'gate')); } catch {} },
    poster: id => read(file(id, 'poster')),
    putPoster: (id, obj) => write(file(id, 'poster'), obj),
    list() {
      let names = [];
      try { names = fs.readdirSync(dir); } catch {}
      return names.filter(n => n.endsWith('.json') && isWorkId(n.slice(0, -5))).map(n => read(path.join(dir, n))).filter(Boolean);
    },
    settings: () => ({ autoFollow: true, autoFix: true, ...(read(path.join(dir, 'settings.json')) || {}) }),
    putSettings(patch) {
      const cur = read(path.join(dir, 'settings.json')) || {};
      return write(path.join(dir, 'settings.json'), { ...cur, ...patch });
    },
  };
}

// 同一目录的发布和跟进查询都会更新项目文件，用同一把锁串行执行。
function dirLock(dir, gameDir) {
  const id = crypto.createHash('sha1').update(String(gameDir)).digest('hex').slice(0, 16);
  return path.join(dir, 'locks', id);
}

function holdLock(file) {
  const dir = path.dirname(file);
  const prefix = path.basename(file) + '.';
  fs.mkdirSync(dir, { recursive: true });
  const ticket = fs.mkdtempSync(file + '.' + process.pid + '.');
  const release = () => removeTicket(ticket);
  function removeTicket(ticketPath) {
    try { fs.rmdirSync(ticketPath); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  try {
    // 先放自己的票，再看有没有其他持有者；同时竞争的双方都可以退让。
    // 崩溃留下的票有独立名字，清理它不会删掉后来者的锁。
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith(prefix) || path.join(dir, name) === ticket) continue;
      const pid = Number(name.slice(prefix.length).split('.')[0]);
      if (!Number.isSafeInteger(pid) || pid <= 0) continue;
      try {
        process.kill(pid, 0);
      } catch (e) {
        if (e.code === 'ESRCH') {
          removeTicket(path.join(dir, name));
          continue;
        }
        if (e.code !== 'EPERM') throw e;
      }
      release();
      return null;
    }
    return release;
  } catch (e) {
    release();
    throw e;
  }
}

function issueOf(i) {
  const out = { thread: String(i.thread || ''), id: str(i.id, 64), level: i.level === 'warn' ? 'warn' : 'block' };
  for (const [k, max] of [['path', 200], ['message', 600], ['fix', 600], ['actual', 300], ['expected', 300], ['reproduce', 300], ['retest', 300]]) {
    const v = str(i[k], max);
    if (v) out[k] = v;
  }
  if (Number.isInteger(i.line)) out.line = i.line;
  if (Number.isInteger(i.rounds)) out.rounds = i.rounds;
  if (typeof i.replyState === 'string') out.replyState = i.replyState.slice(0, 20);
  out.replies = Array.isArray(i.replies) ? i.replies.length : 0;
  return out;
}

// round 是平台的评审编号（如 35694），答复和复测要用它；给人看的「第几轮」从这条申请的历史里数。
// 历史分页没取全，或找不到这一轮时返回 null，卡片就不写轮次。
function roundNumber(discussion, round) {
  const rounds = Array.isArray(discussion?.rounds) ? discussion.rounds : [];
  if (round == null || discussion?.nextBefore || !rounds.some(r => r?.id === round)) return null;
  return new Set(rounds.map(r => r?.id).filter(id => Number.isInteger(id) && id <= round)).size;
}

// recommend status → 卡片和 AI 用得上的部分。旧服务端没有 stage / action 时按 application.status 推
function summarize(res) {
  const app = res.application || null;
  const state = res.state || (app ? app.status : 'none');
  const stage = res.stage || LEGACY_STAGE[state] || 'unknown';
  const action = res.action || LEGACY_ACTION[state] || 'check_later';
  const cur = res.current || null;
  const rules = Array.isArray(res.review?.rules) ? res.review.rules : [];
  const blocking = cur ? (cur.blocking || []).map(issueOf) : [];
  const advice = cur ? (cur.advice || []).map(issueOf) : [];
  // 逐条评审给每条建议标 replyState；旧服务端只列出待答复的 thread
  const pending = new Set(Array.isArray(res.discussion?.pendingReplies) ? res.discussion.pendingReplies.map(String) : []);
  const round = cur?.round ?? res.discussion?.round ?? null;
  const toAnswer = advice.filter(i => i.replyState ? i.replyState === 'needed' : !pending.size || pending.has(i.thread));
  return {
    state,
    stage,
    action,
    actionReason: res.actionReason || null,
    kind: app?.kind || 'recommend',
    applicationId: app?.id ?? null,
    snapshot: app?.snapshot ?? null,
    position: app?.position ?? null,
    reason: app?.reason ?? null,
    pendingVersion: res.pendingVersion || null,
    events: Array.isArray(res.events) ? res.events.length : 0,
    round,
    roundNumber: roundNumber(res.discussion, round),
    full: !!cur?.full,
    canReply: res.discussion?.canReply === true,
    canRecheck: res.discussion?.canRecheck === true,
    blocking: blocking.slice(0, 20),
    blockingTotal: blocking.length,
    advice: advice.slice(0, 10),
    adviceTotal: advice.length,
    // 等答复时每条都要写草稿，不能只带前几条
    ...(stage === 'needs_reply' ? { toAnswer: toAnswer.slice(0, 30), toAnswerTotal: toAnswer.length } : {}),
    carried: cur ? (cur.carried || []).slice(0, 20).map(c => ({ thread: String(c.thread || ''), state: c.state, message: str(c.message, 300) })) : [],
    shots: cur ? (cur.shots || []).length : 0,
    untrusted: res.untrusted || null,
    // 旧服务端只有 review.rules；新服务端也照样带着，逐条意见以 blocking 为准
    rules: rules.slice(0, 20).map(r => ({
      id: String(r.id || ''),
      level: String(r.level || ''),
      ...(r.path ? { path: String(r.path) } : {}),
      message: String(r.message || '').slice(0, 600),
      fix: String(r.fix || '').slice(0, 600),
    })),
    rulesTotal: rules.length,
    next: Array.isArray(res.next) ? res.next.slice(0, 8).map(n => String(n).slice(0, 800)) : [],
  };
}

const ACTIVE_APP = new Set(['queued', 'reviewing', 'changes_requested']);
// 评审还在进行、需要继续跟进的阶段（summarize 的 stage 与旧版申请状态）。
const ACTIVE_STAGE = new Set(['queued', 'reviewing', 'needs_changes', 'needs_reply', 'awaiting_decision', 'changes_requested']);
// 一旦看到申请，直到拿到结束状态前都要读评审结果，即使 status 已不再显示进行中的申请。
function needsReview(st, previous, applicationId) {
  const g = st?.game || {};
  const app = st?.application || g.application;
  return ACTIVE_APP.has(app?.status) || (app && app.snapshot === st.latest?.id) ||
    !!previous?.review?.applicationId || !!previous?.watch || applicationId != null ||
    g.recommended === true || g.recommendationPaused === true || !!g.candidate;
}

/**
 * 平台状态 → 这次送审走到哪一步。
 * st：taptap-play status --json；rv：taptap-play recommend status --json（没有进行中的评审时为 null）
 */
function observe(st, rv, released, prevObs) {
  const game = st?.game || {};
  // A historical release takes priority over a private test, but not a new public community build.
  const currentCommunity = st?.latest?.id && st.latest.id === game.community?.snapshot;
  const latest = !currentCommunity && released && (released === game.community?.snapshot || released === game.live || released === game.candidate?.snapshot)
    ? { id: released, check: 'passed' } : st?.latest || null;
  const snap = latest?.id || null;
  const check = latest?.check || null;
  const live = !!snap && game.live === snap;
  // A confirmed release target is never a plain test build: once it was sent, keep reading its review
  // outcome even after an update review rejected and dropped the candidate.
  const community = snap && game.community?.snapshot === snap ? game.community : null;
  const trial = !community && !released && game.canRelease && snap && !live && snap !== game.candidate?.snapshot;
  const result = !trial && rv && !rv.error ? summarize(rv) : null;
  const app = st.application || game.application;
  const active = ACTIVE_APP.has(app?.status) ? app : ACTIVE_STAGE.has(result?.stage) ? result : null;
  // A platform-optimized build may have a different id but still review this author upload.
  const optimized = snap && (rv?.application?.optimization?.author === snap ||
    (app?.optimization?.author === snap && app.snapshot === result?.snapshot));
  const review = result && (!('community' in game) || result.snapshot === snap || optimized) ? result : null;
  const replace = active && active.snapshot !== snap && !optimized && app?.optimization?.author !== snap ? active.snapshot : null;
  const base = {
    title: str(game.title, 200), community, replace, applicationId: active?.id ?? active?.applicationId ?? null,
    url: str(community?.url || game.url, 500), gameStatus: game.status || null,
    snapshot: snap, check, live, liveSnapshot: game.live || null,
    recommended: game.recommended === true, recommendationPaused: game.recommendationPaused === true,
    candidateUrl: snap && snap === game.candidate?.snapshot && !live ? str(community?.url || (!('community' in game) && game.latestUrl), 500) : null,
    canReleaseAndApply: game.canReleaseAndApply === true && ['draft', 'live'].includes(game.status),
    candidate: game.candidate?.snapshot || null, canPublishNow: game.canPublishNow === true,
    testNoExpiry: st?.testBuild?.snapshot === snap && st.testBuild?.expiresAt === null,
    testUrl: !community && st?.testBuild?.snapshot === snap ? str(st.testBuild.url, 500) : null,
    rules: (latest?.report?.rules || []).filter(r => r.level === 'block' || r.definite).slice(0, 10)
      .map(r => ({ id: String(r.id || ''), ...(r.path ? { path: String(r.path) } : {}), message: String(r.message || r.id || '').slice(0, 400) })),
    review,
  };
  // 社区版发布和原来那条还在进行的评审是两件事：发布新版不能结束对原评审的跟进。
  // 上一轮看到另一版在评审时记下它（watch），之后它通过、被驳回或撤回也要汇报一次，再结束跟进。
  const watched = prevObs?.watch || null;
  const prior = community && result && !review && result.stage !== 'none' && result.stage !== 'unknown' &&
    (ACTIVE_STAGE.has(result.stage) || (watched && result.snapshot === watched.snapshot)) ? result : null;
  // 终态也保留绑定：前置检查和 follow_status 会连续读同一结果，到跟进结束才清除。
  base.watch = prior ? { snapshot: prior.snapshot } : null;
  const at = (phase, extra) => ({ ...base, ...extra, phase, final: FINAL.has(phase) && !(phase === 'community' && (prior || base.replace)) });
  if (game.status === 'removed') return at('removed');
  if (trial && check === 'passed') return at('test_ready');
  if (game.status === 'hidden') return at('hidden');
  // 最新一版还没上线：先看它的发布检查（评审进行中时，新版本检查完才会接到同一条申请上）
  if (snap && !live) {
    if (check === 'pending' || check === 'running' || !check) return at('checking');
    if (check === 'manual') return at('manual');
    if (check === 'rejected') return at('check_failed');
  }
  const reviewPhase = (rv, extra) => {
    if (rv.actionReason === 'new_version_checking') return at('checking', extra);
    // 只差答复建议时，CLI 对逐条评审给 action reply，对旧评审给 ask_author。两种都要叫醒，草稿由作者确认后再发
    if (rv.stage === 'needs_reply' || (rv.action === 'ask_author' && rv.stage !== 'rejected')) return at('ask_author', extra);
    const s = rv.stage;
    if (s === 'needs_changes') return at(rv.action === 'fix' ? 'needs_changes' : 'ask_author', extra);
    if (['queued', 'reviewing', 'awaiting_decision', 'review_failed', 'approved', 'rejected', 'withdrawn'].includes(s)) return at(s, extra);
    return at('unknown', extra);
  };
  if (review && review.stage !== 'none') return reviewPhase(review);
  // Keep the old review visible, without treating its findings as a new fix round.
  // The two reads can straddle an application change. Never offer a write on mixed data.
  if (prior?.stage === 'needs_changes' && prior.actionReason !== 'new_version_checking') {
    const ready = check === 'passed' && (!community.check || community.check === 'passed') &&
      !(live && game.recommended) && !!base.replace && base.replace === prior.snapshot &&
      (!app || (app.status === 'changes_requested' && (app.id == null || app.id === prior.applicationId)));
    return reviewPhase(prior, { review: prior, reviewHandoff: ready ? 'ready' : 'refresh' });
  }
  // 原评审要作者处理时照常叫醒；排队或评审中则继续跟进，社区版状态不变。
  if (prior && !['queued', 'reviewing', 'changes_requested'].includes(prior.stage)) return reviewPhase(prior, { review: prior });
  if (community && !(live && game.recommended)) return at('community');
  if (!snap) return at('none');
  if (live) return at(game.recommended ? 'approved' : 'live');
  // 过了检查但没上线：已推荐作品的新版本在等更新评审（还没查到申请时按检查中看）
  return at('checking');
}

/**
 * 这一轮要不要叫醒 AI。prev：上一轮的 gate 记录；rec：跟进记录（autoFix）。
 * 返回 { wake: 'fix' | 'report' | null, gate: 新的 gate 记录 }
 * observeOnly：插件自己立刻看一眼（开始跟进、点卡片按钮后）。只记下看到的状态，不叫醒，也不动叫醒记录：
 * 该告诉作者的、该修改的，照样留给自动化叫醒 AI。
 * ack：AI 调 follow_status 时看的这一眼。AI 就在场、马上拿到说明，所以按叫醒记下（不再叫醒第二次），但不返回 wake。
 */
function decide(obs, prev, rec, now = Date.now(), { observeOnly = false, ack = false } = {}) {
  const p = prev || {};
  const gate = {
    checkedAt: new Date(now).toISOString(),
    obs,
    errors: 0,
    lastError: null,
    roundKey: p.roundKey || null,
    wakeCount: p.wakeCount || 0,
    fixKey: p.fixKey || null,
    fixWake: p.fixWake || (p.lastWake?.key === p.fixKey ? p.lastWake?.kind : null),
    reported: Array.isArray(p.reported) ? p.reported.slice(-20) : [],
    lastWake: p.lastWake || null,
  };
  const review = obs.review;
  // 每条申请从头数自动修改的轮数
  const appKey = String(review?.applicationId ?? '');
  if (review && appKey && gate.roundKey !== appKey) { gate.roundKey = appKey; gate.wakeCount = 0; }
  const autoFix = rec?.autoFix !== false;
  let wake = null;
  let key = null;
  if (observeOnly && !ack) {
    return { wake: null, gate: { ...gate, roundKey: p.roundKey || null, wakeCount: p.wakeCount || 0, autoFixCapped: p.autoFixCapped === true } };
  }
  if (!obs.reviewHandoff && (obs.phase === 'needs_changes' || obs.phase === 'check_failed')) {
    key = obs.phase === 'check_failed'
      ? `check:${obs.snapshot}`
      : `${review.applicationId}:${review.round ?? `${review.snapshot}:${review.events}`}`;
    // 关闭自动修改时的通知不消耗自动修改轮数；重新开启后仍可处理当前意见。
    const canFix = autoFix && gate.wakeCount < MAX_AUTO_FIX_ROUNDS;
    const sameRound = gate.fixKey === key;
    gate.autoFixCapped = autoFix && !canFix && (!sameRound || gate.fixWake !== 'fix');
    if (!sameRound || (canFix && gate.fixWake === 'report')) {
      gate.fixKey = key;
      wake = canFix ? 'fix' : 'report';
      gate.fixWake = wake;
      if (canFix) gate.wakeCount += 1;
    }
  } else if (obs.reviewHandoff || REPORT.has(obs.phase)) {
    key = obs.reviewHandoff
      ? `${obs.reviewHandoff}:${review.applicationId}:${review.round}:${review.snapshot}:${obs.snapshot}`
      : `${obs.phase}:${review?.applicationId ?? obs.snapshot}:${review?.round ?? ''}`;
    if (!gate.reported.includes(key)) {
      gate.reported.push(key);
      wake = 'report';
    }
  }
  if (wake) gate.lastWake = { kind: wake, key, phase: obs.phase, at: gate.checkedAt, ...(ack ? { ack: true } : {}) };
  return { wake: ack ? null : wake, gate };
}

const FINAL_REPORT_GRACE = 30 * MIN;
function nextCheckMs(obs, lastWake, now) {
  if (obs.final) {
    if (lastWake?.phase === obs.phase && REPORT.has(obs.phase)) {
      const remaining = Date.parse(lastWake.at) + FINAL_REPORT_GRACE - now;
      if (remaining > 0) return remaining;
    }
    return NEXT.final;
  }
  if (obs.review?.actionReason === 'new_version_checking') return NEXT.checking;
  return NEXT[obs.phase] || NEXT.unknown;
}

const isAuthError = e => e === 'authorization_pending' || e === 'unauthorized' || e === 'auth_required' || /auth|login|授权/i.test(String(e || ''));

module.exports = {
  createStore, defaultFollowDir, dirLock, holdLock, summarize, observe, decide, needsReview, nextCheckMs, isAuthError,
  ERROR_BACKOFF, MAX_AUTO_FIX_ROUNDS, GAME_ID_RE, isWorkId,
};
