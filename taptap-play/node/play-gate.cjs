'use strict';

// 作品跟进自动化的前置检查（Cindy 自动化的 preRunHook）：
//   node play-gate.cjs <gameId>
// 查一次发布检查和推荐评审，写下看到的状态（<gameId>.gate.json，插件据此更新卡片）：
// - 要 AI 动手或作者该知道的节点：输出原因和摘要，exit 0 → Cindy 叫醒绑定任务里的 AI
// - 其余：exit 2 跳过本轮（不花 token），并用 CINDY_NEXT_CHECK_AT 约下一次什么时候看
// - 查询失败：exit 2 不报 CINDY_PRECHECK_OK，按次数退避；跟进记录没了或目录不在：exit 1 让这一轮记失败
// 输出会原样附在叫醒 AI 的提示里（宿主标为不可信数据），所以这里只写状态，不写指令。

const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const F = require('./follow.cjs');

const OK = 'CINDY_PRECHECK_OK';
const nextAt = ms => `CINDY_NEXT_CHECK_AT=${Date.now() + ms}`;

function spawnCli(args, { cwd, server, timeoutMs = 60000 } = {}) {
  const bin = process.env.TAPTAP_PLAY_CLI_BIN || path.join(__dirname, 'taptap-play.mjs');
  const cliArgs = [bin, ...args, '--json', ...(server ? ['--server', String(server)] : [])];
  return new Promise(resolve => {
    let child;
    try { child = spawn(process.execPath, cliArgs, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) {
      resolve({ ok: false, error: 'cli_failed', message: e.message });
      return;
    }
    const out = [];
    const err = [];
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, timeoutMs);
    child.stdout.on('data', b => out.push(b));
    child.stderr.on('data', b => err.push(b));
    child.on('error', e => err.push(Buffer.from(String(e.message))));
    child.on('close', code => {
      clearTimeout(timer);
      const text = Buffer.concat(out).toString('utf8').trim();
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object') { resolve(parsed); return; }
      } catch {}
      resolve({ ok: false, error: 'cli_failed', message: (Buffer.concat(err).toString('utf8').trim().split('\n').pop() || `CLI 退出码 ${code}`).slice(0, 300) });
    });
  });
}

const failed = r => !r || (r.ok === false && !r.game && !r.state) || (!!r.error && !r.game && !r.state);

async function runGate({ gameId, store = F.createStore(), runCli = spawnCli, now = Date.now(), observeOnly = false, ack = false } = {}) {
  if (!F.GAME_ID_RE.test(String(gameId || ''))) return { exit: 1, lines: [`用法：node play-gate.cjs <游戏 ID>（收到「${gameId || ''}」）`] };
  const rec = store.get(gameId);
  if (!rec) return { exit: 1, lines: [`TapTap Play 插件里没有 ${gameId} 的跟进记录（跟进已停止）。这条自动化可以删掉。`] };
  // 已结束：自动化应该已经删了，一天后再看；正在开启、暂停（刚点继续时自动化可能先跑一轮）：一分钟后再看
  if (rec.state !== 'active' && (!observeOnly || ack)) {
    const ended = rec.state === 'ended';
    return { exit: 2, lines: [`《${rec.title || gameId}》的跟进${ended ? '已结束' : rec.state === 'paused' ? '已暂停' : '还没开好'}。`, OK, nextAt(ended ? 24 * 60 * 60 * 1000 : 60 * 1000)] };
  }
  if (!rec.gameDir || !fs.existsSync(rec.gameDir)) return { exit: 1, lines: [`《${rec.title || gameId}》的游戏目录不在了：${rec.gameDir || '（没有记录）'}`] };

  const lock = F.dirLock(store.dir, fs.realpathSync(rec.gameDir));
  const release = F.holdLock(lock);
  const skipped = reason => ({ exit: 2, lines: [`《${rec.title || gameId}》：${reason}，一分钟后再查。`, OK, nextAt(60 * 1000)] });
  if (!release) return { ...skipped('正在发布或查询'), busy: true };
  let obs;
  let gate;
  let wake;
  let current;
  try {
    const cli = args => runCli(args, { cwd: rec.gameDir, server: rec.server || undefined, timeoutMs: 60000 });
    const prev = store.gate(gameId);
    const st = await cli(['status', '.']);
    const rv = !failed(st) && F.needsReview(st, prev?.obs, rec.applicationId)
      ? await cli(['recommend', 'status', '--dir', '.']) : null;
    current = store.get(gameId);
    if (!current || current.startedAt !== rec.startedAt || current.gameDir !== rec.gameDir ||
        current.releasedSnapshot !== rec.releasedSnapshot || current.server !== rec.server || current.sessionId !== rec.sessionId || current.state !== rec.state) {
      return skipped('跟进已变化');
    }
    const followStartedAt = rec.startedAt ?? null;
    const bad = failed(st) ? st || { error: 'cli_failed' } : rv && failed(rv) && rv.error !== 'no_application' ? rv : null;
    if (bad) {
      const errors = (prev?.errors || 0) + 1;
      const auth = F.isAuthError(bad.error);
      const message = String(bad.message || bad.error || '查询失败').slice(0, 300);
      store.putGate(gameId, { ...(prev || {}), followStartedAt, checkedAt: new Date(now).toISOString(), errors, lastError: message, authLost: auth });
      const wait = auth ? 30 * 60 * 1000 : F.ERROR_BACKOFF[Math.min(errors - 1, F.ERROR_BACKOFF.length - 1)];
      return { exit: 2, lines: [`查询《${rec.title || gameId}》失败（第 ${errors} 次）：${message}`, nextAt(wait)] };
    }

    // 部分平台响应撤回后没有讨论详情；status 若仍带申请，就保留它的终态和理由。
    const result = rv?.application || (rv && !failed(rv) && rv.stage !== 'none') ? rv
      : rv && st.application ? { application: st.application } : null;
    obs = F.observe(st, result, rec.releasedSnapshot, prev?.obs);
    ({ wake, gate } = F.decide(obs, prev, current, now, { observeOnly, ack }));
    gate.observationId = randomUUID();
    store.putGate(gameId, { ...gate, followStartedAt });
  } finally {
    release();
  }
  const title = obs.title || rec.title || gameId;
  if (!wake) return { exit: 2, observationId: gate.observationId, autoFix: current.autoFix !== false, lines: [`《${title}》：${obs.phase}，这一轮不用处理。`, OK, nextAt(F.nextCheckMs(obs, gate.lastWake, now))] };
  const r = obs.review;
  const summary = {
    gameId, gameDir: rec.gameDir, title, phase: obs.phase, wake, autoFix: current.autoFix !== false,
    snapshot: obs.snapshot, check: obs.check, live: obs.live,
    ...(obs.rules.length ? { checkRules: obs.rules } : {}),
    ...(r ? { review: { applicationId: r.applicationId, snapshot: r.snapshot, kind: r.kind, stage: r.stage, action: r.action, round: r.round, blocking: r.blockingTotal || r.rulesTotal, advice: r.adviceTotal, reason: r.reason } } : {}),
    autoFixRounds: gate.wakeCount,
  };
  return {
    exit: 0,
    wake,
    lines: [`TapTap Play 跟进《${title}》：${wake === 'fix' ? '需要修改' : '有新进展'}（${obs.phase}）。`, JSON.stringify(summary), OK],
  };
}

module.exports = { runGate, spawnCli };

if (require.main === module) {
  runGate({ gameId: process.argv[2] }).then(r => {
    process.stdout.write(r.lines.join('\n') + '\n');
    process.exitCode = r.exit;
  }, e => {
    process.stdout.write(`TapTap Play 跟进检查出错：${e && e.message || e}\n`);
    process.exitCode = 1;
  });
}
