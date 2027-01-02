'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const F = require('./files.cjs');
const V = require('./variants.cjs');
const T = require('./tools.cjs');

const stateName = '.taptap-play.json';
const snap = value => typeof value === 'string' && /^[a-f0-9]{20}$/.test(value) ? value : null;
const text = (value, max = 1000) => typeof value === 'string' ? value.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').slice(0,max) : '';
const fail = (message, code = 'PLAY_STATE') => { throw new F.UserError(message, code); };
const list = v => Array.isArray(v) ? v : [];
const good = r => r.code === 0 && !r.timedOut && r.json && r.json.ok !== false && !r.json.error;

function binding(game) {
  const file = V.stateFileSource(game, 'taptap', stateName);
  if (!file) return null;
  const data = F.readJson(file, {});
  if (!data.game || typeof data.game !== 'string') return null;
  return { id: data.game, base: data.base || null, data, fingerprint: F.sha(JSON.stringify(data)) };
}

async function scratch(bound, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-play-read-'));
  try {
    F.writeJson(path.join(dir, stateName), bound.data);
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function invoke(tool, dir, args, timeoutMs = 35000) {
  return T.run(tool, [...args, '--json'], { cwd: dir, timeoutMs });
}

function checked(r) {
  if (!good(r)) fail(T.messageOf(r) || '未取得 TapTap Play 的有效回执。', 'PLAY_CLI');
  return r.json;
}

function accountKey(status) {
  if (!status?.tool || status.loggedIn !== true || !(status.accountId || status.account)) fail('请先登录 TapTap Play。', 'NO_LOGIN');
  return F.sha(JSON.stringify([status.accountId, status.account, status.tool.path]));
}

function summarize(st, review, bound) {
  const game = st.game;
  if (!game || game.id !== bound.id) fail('作品编号与当前项目不一致，请核对账号和绑定。', 'STALE');
  const app = Object.hasOwn(review,'application') ? review.application : st.application ?? game.application ?? game.candidate?.application;
  const discussion = review.discussion;
  const round = list(discussion?.rounds).find(r => r.id === discussion.round);
  const active = ['queued','reviewing','changes_requested','pending'].includes(app?.status);
  const issues = list(round?.issues ?? review.review?.rules).map(item => ({
    thread: text(item.thread, 64), level: text(item.level, 20), state: text(item.state, 30),
    message: text(item.message), fix: text(item.fix), path: text(item.path, 200), line: Number(item.line) || null,
    actual: text(item.actual), expected: text(item.expected), reproduce: text(item.reproduce),
    canReply: Boolean(round && discussion.canReply && item.replyState !== 'fix_only'),
    canRecheck: Boolean(round && discussion.canRecheck && item.level === 'block' && ['open','new'].includes(item.state)),
    replies: list(item.replies).map(r => ({ by: r.by === 'author' ? 'author' : 'reviewer', message: text(r.message), recheck: !!r.recheck, verdict: text(r.verdict,24) })),
  }));
  const community = snap(game.community?.snapshot);
  const live = snap(game.live);
  const snapshot = snap(app?.snapshot);
  let url = null;
  try {
    const link = new URL(game.url || (live && live === community ? game.community?.url : null));
    if (link.protocol === 'https:' && !link.username && !link.password && !['removed','hidden'].includes(game.status)) url = link.href;
  } catch {}
  const remote = {
    id: bound.id, title: text(game.title,100), base: snap(bound.base), live, community,
    candidate: snap(game.candidate?.snapshot), latest: snap(st.latest?.id), check: text(st.latest?.check,40),
    checkIssues: list(st.latest?.report?.rules ?? st.latest?.report?.issues).slice(0,30).map(i=>({message:text(i.message),fix:text(i.fix)})),
    recommended: !!game.recommended, paused: !!game.recommendationPaused,
    visibility: text(game.status, 32),
    url,
    head: snap(st.sync?.head), behind: st.sync?.behind === true, reason: text(st.sync?.reason,64),
    reviewAvailable: !review.unavailable, applicationId: app?.id ?? null,
    reviewSnapshot: snapshot, active, stage: text(discussion?.stage || review.stage || app?.status || 'none',50),
    reasonText: text(app?.reason || discussion?.failureReason), position: Number.isFinite(app?.position) ? app.position : null,
    round: round?.id || null, shots: list(round?.shots).length, issues,
    canApply: Boolean(!review.unavailable && community && game.community.channel!=='g' && (!game.status || game.status==='live') &&
      (!active || (snapshot && snapshot !== community)) && !(app?.status==='approved' && snapshot===community && game.recommended)),
  };
  if (Object.hasOwn(review,'community') && snap(review.community?.snapshot)!==community) fail('社区版已变动，请刷新后核对。','STALE');
  if (round && (!snapshot || round.snapshot !== snapshot)) {
    remote.issues = [];
    remote.round = null;
    remote.shots = 0;
  }
  return remote;
}

async function readRemote(tool, bound, { review = true } = {}) {
  return scratch(bound, async dir => {
    const status = checked(await invoke(tool, dir, ['status', '.']));
    let details = { unavailable: true };
    if (review) {
      const result = await invoke(tool, dir, ['recommend','status','--dir','.']);
      if (good(result) && (Object.hasOwn(result.json,'application') || result.json.stage==='none')) details = result.json;
      else if (result.json?.error === 'no_application') details = {application:null};
    }
    return summarize(status, details, bound);
  });
}

function transition(r) {
  return F.sha(JSON.stringify([r.id, r.live, r.community, r.latest, r.check, r.head, r.recommended, r.paused, r.candidate,
    r.applicationId, r.reviewSnapshot, r.stage, r.round, r.issues, r.reasonText, r.reviewAvailable, r.canApply, r.shots, r.checkIssues]));
}

module.exports = { stateName, snap, text, fail, good, binding, scratch, invoke, checked, accountKey, summarize, readRemote, transition };
