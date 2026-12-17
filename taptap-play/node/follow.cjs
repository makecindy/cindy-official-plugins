'use strict';

// 推荐评审自动跟进：像 GitHub 插件跟进 PR 一样，在后台定时查 recommend status。
// 「现在该谁做什么」以 CLI 的判断为准（action：wait / fix / check_later / ask_author / done / idle），插件不另算一套：
// - fix：评审给了逐条意见（每条有 thread、现象、预期、复现、复测）→ 叫醒原任务里的 Agent 修改
// - ask_author：同一条阻断意见连续 3 轮还在，或申请被驳回 → 只提醒作者，不再自动改
// - check_later：评审在等人决定，或评审自身没跑完 → 不是作品的问题，不叫醒、慢慢看
// 状态变化时通知 main.js（node notification → 卡片刷新、系统提示）。跟进记录存在插件状态文件里，Cindy 重启后接着跟。
// 旧服务端没有 stage / action 时，按 application.status 推出来，行为和以前一样。

const MIN = 60 * 1000;
const INTERVAL = {
  queued: 10 * MIN, reviewing: 3 * MIN, checking: 2 * MIN,
  needs_changes: 10 * MIN, awaiting_decision: 30 * MIN, review_failed: 30 * MIN, unknown: 10 * MIN,
};
const ERROR_BACKOFF = [2 * MIN, 5 * MIN, 15 * MIN, 30 * MIN];
// 同一条申请最多自动叫醒 Agent 几轮（安全上限）。「同一条意见改了还在」由 CLI 按每条意见数，到 3 轮就转成 ask_author
const MAX_AUTO_FIX_ROUNDS = 5;
const LEGACY_STAGE = { queued: 'queued', reviewing: 'reviewing', changes_requested: 'needs_changes', approved: 'approved', rejected: 'rejected', withdrawn: 'withdrawn', none: 'none' };
const LEGACY_ACTION = { queued: 'wait', reviewing: 'wait', changes_requested: 'fix', approved: 'done', rejected: 'ask_author', withdrawn: 'idle', none: 'idle' };
// 结束跟进的情况：通过、没有申请、被驳回。ask_author 的「没有进展」申请还开着，继续看但不再叫醒
const isFinal = s => s.action === 'done' || s.action === 'idle' || s.stage === 'rejected';

const str = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);

function issueOf(i) {
  const out = { thread: String(i.thread || ''), id: str(i.id, 64), level: i.level === 'warn' ? 'warn' : 'block' };
  for (const [k, max] of [['path', 200], ['message', 600], ['fix', 600], ['actual', 300], ['expected', 300], ['reproduce', 300], ['retest', 300]]) {
    const v = str(i[k], max);
    if (v) out[k] = v;
  }
  if (Number.isInteger(i.line)) out.line = i.line;
  if (Number.isInteger(i.rounds)) out.rounds = i.rounds;
  out.replies = Array.isArray(i.replies) ? i.replies.length : 0;
  return out;
}

function summarize(res) {
  const app = res.application || null;
  const state = res.state || (app ? app.status : 'none');
  const stage = res.stage || LEGACY_STAGE[state] || 'unknown';
  const action = res.action || LEGACY_ACTION[state] || 'check_later';
  const cur = res.current || null;
  const rules = Array.isArray(res.review?.rules) ? res.review.rules : [];
  const blocking = cur ? (cur.blocking || []).map(issueOf) : [];
  const advice = cur ? (cur.advice || []).map(issueOf) : [];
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
    round: cur?.round ?? res.discussion?.round ?? null,
    full: !!cur?.full,
    canReply: res.discussion?.canReply === true,
    canRecheck: res.discussion?.canRecheck === true,
    blocking: blocking.slice(0, 20),
    blockingTotal: blocking.length,
    advice: advice.slice(0, 10),
    adviceTotal: advice.length,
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

function intervalOf(s) {
  if (s.actionReason === 'new_version_checking') return INTERVAL.checking;
  return INTERVAL[s.stage] || INTERVAL.unknown;
}

function createFollower({ runCli, readState, writeState, notify, log = () => {} }) {
  let timer = null;
  let running = false;
  const pending = new Map();

  const all = () => readState().follows || {};
  const save = follows => writeState({ follows });
  const put = rec => { const f = all(); f[rec.gameDir] = rec; save(f); return rec; };

  async function poll(gameDir) {
    let rec = all()[gameDir];
    if (!rec?.active || rec.paused) return;
    const request = Symbol();
    pending.set(gameDir, request);
    let res;
    try {
      res = await runCli(['recommend', 'status', '--dir', '.'], { cwd: rec.gameDir, server: rec.server, timeoutMs: 60000 });
    } catch (e) {
      res = { ok: false, error: 'cli_failed', message: e.message };
    }
    if (pending.get(gameDir) !== request) return;
    pending.delete(gameDir);
    rec = all()[gameDir];
    if (!rec?.active || rec.paused) return;

    const now = Date.now();
    if (res.error && !res.state) {
      const authLost = res.error === 'authorization_pending' || res.error === 'unauthorized' || res.error === 'auth_required' || /auth|login|授权/i.test(String(res.error));
      rec.errors = (rec.errors || 0) + 1;
      rec.lastError = res.message || res.error;
      rec.nextAt = now + ERROR_BACKOFF[Math.min(rec.errors - 1, ERROR_BACKOFF.length - 1)];
      const warn = authLost && !rec.authWarned;
      if (authLost) {
        rec.authWarned = true;
        rec.paused = true;
      }
      put(rec);
      if (warn) notify({ type: 'auth_lost', follow: rec, message: 'TapTap Play 授权失效，推荐评审跟进已暂停。重新登录后点卡片上的「刷新」继续。' });
      return;
    }
    rec.errors = 0;
    rec.lastError = null;
    rec.authWarned = false;
    const s = summarize(res);
    const prev = rec.status || null;
    const changed = !prev || prev.stage !== s.stage || prev.action !== s.action || prev.position !== s.position
      || prev.events !== s.events || prev.snapshot !== s.snapshot || prev.round !== s.round || prev.pendingVersion !== s.pendingVersion;
    rec.status = s;
    rec.checkedAt = new Date(now).toISOString();

    // 每条申请从头数叫醒次数
    const appKey = String(s.applicationId ?? s.snapshot ?? '');
    if (rec.roundKey !== appKey) { rec.roundKey = appKey; rec.wakeCount = 0; rec.askedKey = null; }

    let wake = false;
    let wakeCapped = false;
    if (s.action === 'fix') {
      // 每一轮评审（round）只叫醒一次；旧服务端没有 round 时按快照和事件数
      const key = `${s.applicationId}:${s.round ?? `${s.snapshot}:${s.events}`}`;
      if (rec.lastWakeKey !== key) {
        rec.lastWakeKey = key;
        if (rec.autoFix !== false && (rec.wakeCount || 0) < MAX_AUTO_FIX_ROUNDS) {
          rec.wakeCount = (rec.wakeCount || 0) + 1;
          wake = true;
        } else if (rec.autoFix !== false) wakeCapped = true;
      }
    }
    // 需要作者拿主意：每条申请的每一轮只提醒一次
    let askAuthor = false;
    if (s.action === 'ask_author') {
      const key = `${s.applicationId}:${s.round ?? s.stage}`;
      if (rec.askedKey !== key) { rec.askedKey = key; askAuthor = true; }
    }

    if (isFinal(s)) {
      rec.active = false;
      rec.endedAt = rec.checkedAt;
    } else {
      rec.nextAt = now + intervalOf(s);
    }
    put(rec);
    if (changed || wake || askAuthor) notify({ type: 'update', follow: rec, status: s, previous: prev ? prev.stage : null, wake, wakeCapped, askAuthor });
  }

  async function tick() {
    if (running) return;
    running = true;
    try {
      const now = Date.now();
      for (const gameDir of Object.keys(all())) {
        const rec = all()[gameDir];
        if (!rec?.active || rec.paused || pending.has(gameDir) || (rec.nextAt || 0) > now) continue;
        await poll(gameDir);
      }
    } catch (e) {
      log(`follow tick failed: ${e.message}`);
    } finally {
      running = false;
    }
  }

  return {
    boot() {
      if (timer) return;
      timer = setInterval(tick, 30 * 1000);
      timer.unref?.();
      setTimeout(tick, 5000).unref?.();
    },
    stopAll() { clearInterval(timer); timer = null; },
    // 开始或更新跟进；立刻查一次
    async start({ gameDir, gameId, title, url, server, sessionId, callId, autoFix }) {
      const prev = all()[gameDir] || {};
      const rec = {
        ...prev,
        gameDir,
        gameId: gameId || prev.gameId || null,
        title: title || prev.title || null,
        url: url || prev.url || null,
        server: server || prev.server || null,
        sessionId: sessionId || prev.sessionId || null,
        callId: callId || prev.callId || null,
        autoFix: autoFix !== undefined ? !!autoFix : prev.autoFix !== false,
        active: true,
        stoppedAt: null,
        paused: false,
        startedAt: prev.active ? prev.startedAt : new Date().toISOString(),
        nextAt: 0,
      };
      put(rec);
      await poll(gameDir);
      return all()[gameDir];
    },
    // 作者刚发布了新版本、回复或申请了复核：马上刷新一次
    async refresh(gameDir, patch = {}) {
      const rec = all()[gameDir];
      if (!rec || (!rec.active && patch.active !== true)) return rec || null;
      Object.assign(rec, patch, { stoppedAt: null, paused: false, nextAt: 0 });
      put(rec);
      await poll(gameDir);
      return all()[gameDir];
    },
    stop(gameDir) {
      const f = all();
      if (!f[gameDir]) return null;
      pending.delete(gameDir);
      f[gameDir].active = false;
      f[gameDir].stoppedAt = new Date().toISOString();
      save(f);
      return f[gameDir];
    },
    setAutoFix(gameDir, on) {
      const f = all();
      if (!f[gameDir]) return null;
      f[gameDir].autoFix = !!on;
      if (on) f[gameDir].wakeCount = 0;
      save(f);
      return f[gameDir];
    },
    get: gameDir => all()[gameDir] || null,
    byCallId: callId => Object.values(all()).find(r => r.callId === callId) || null,
    list: () => Object.values(all()),
    isFinal,
  };
}

module.exports = { createFollower, summarize, MAX_AUTO_FIX_ROUNDS };
