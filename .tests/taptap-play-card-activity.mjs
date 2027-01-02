// 点卡片按钮后，任务什么时候不再显示忙碌。
// 宿主给每次点击单独计忙：一条 state:'done' 只结束最早的一次，没等到就要 3 分钟后才超时。
// 同一毫秒的两次点击在宿主那里共用一份，一条 done 就全结束。
// 卡片标了 working 另算一份，每次更新都重新计 3 分钟。卡片一更新，最近一次点击的拒绝原因就没了。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const MAIN = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'taptap-play', 'main.js'), 'utf8');
const CARD = 'card';
const BUSY_MS = 180_000;
const HEX = 'a'.repeat(64);
const SNAP = 'abcdef0123456789abcd';
const PREVIEW = {
  gameDir: '/w/game', gameId: 'g', title: 'Game', view: 'single', preset: 'iphone', runtimeMode: 'sandbox',
  studioUrl: 'http://127.0.0.1:1/_studio/?view=single', wallUrl: 'http://127.0.0.1:1/_studio/?view=wall',
  mockSdkUrl: 'http://127.0.0.1:1/_studio/?mode=mock-sdk',
};

// manualTime：定时器不自动走，由 advance 推进
function harness({ state, node = {}, preview = async () => ({ ok: true }), manualTime = false }) {
  let clock = 1_000_000;
  let dispatch;
  let acceptedAt = -Infinity;
  let workingUntil = 0;
  let latestClick = null, reason = null;
  const pendingClicks = new Map(); // 点击 → 超时时刻
  const timers = [];
  const expire = () => { for (const [key, until] of pendingClicks) if (clock >= until) pendingClicks.delete(key); };
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(setImmediate); };
  let clickCount = 0;
  const cards = [], dropped = [], acks = [];
  const saved = new Map([[CARD, state]]);
  const cindy = {
    request: async () => ({ ok: true, context: { uiLocale: 'zh-CN' } }),
    preview,
    send: async msg => {
      if (msg.type === 'card-action-ack') {
        acks.push(msg);
        if (msg.status === 'rejected' && msg.clickId === latestClick) reason = msg.note;
      }
      if (msg.type !== 'card-update' || msg.callId !== CARD) return { ok: true };
      // 同一张卡 1 秒内只收一次更新，多的丢掉，回执照样 ok
      if (!msg.sourceCallId && clock - acceptedAt < 1000) { dropped.push(msg); return { ok: true }; }
      acceptedAt = clock;
      cards.push(msg);
      reason = null;
      expire();
      if (msg.state === 'done') { workingUntil = 0; pendingClicks.delete(pendingClicks.keys().next().value); }
      else if (msg.state === 'working' || clock < workingUntil) workingUntil = clock + BUSY_MS;
      return { ok: true };
    },
    onHostMessage: fn => { dispatch = fn; },
    agent: { run: async () => ({ ok: true }) },
    node: { request: async ({ method, params }) => {
      if (method === 'card/get') return { ok: true, result: { state: structuredClone(saved.get(params.callId)) } };
      if (method === 'card/save' || method === 'card/delete') return { ok: true, result: {} };
      const reply = node[method + ':' + params?.action] ?? node[method] ?? {};
      try {
        return { ok: true, result: structuredClone(typeof reply === 'function' ? await reply(params) : reply) };
      } catch (error) { return { ok: false, message: error.message, ...(error.code ? { errorCode: error.code } : {}) }; }
    } },
  };
  class FakeDate extends Date { static now() { return clock; } }
  vm.runInNewContext(MAIN, {
    cindy, URL, Date: FakeDate, clearTimeout: () => {},
    setTimeout: (fn, ms = 0) => {
      const at = clock + ms;
      if (manualTime) { timers.push({ at, fn }); return 0; }
      if (ms <= 2000) setImmediate(() => { clock = Math.max(clock, at); fn(); });
      return 0;
    },
  });
  return {
    cards, dropped, acks,
    reason: () => reason,
    clickOtherCard: () => dispatch({ type: 'event', name: 'card-action', callId: 'other', actionId: 'x', sessionId: 'task', clickId: 'other' }),
    settle,
    tick: ms => { clock += ms; },
    advance: async ms => {
      const end = clock + ms;
      await settle();
      for (;;) {
        const next = timers.filter(t => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers.splice(timers.indexOf(next), 1);
        clock = Math.max(clock, next.at);
        next.fn();
        await settle();
      }
      clock = end;
    },
    notify: (method, params) => dispatch({ type: 'event', name: 'node-notification', method, params }),
    call: (tool, callId, args = {}) => dispatch({ type: 'tool-call', tool, callId, args: { ...args, session_context: {
      session_id: 'task', workdir: '/w', workdir_is_local: true, workdir_is_read_only: false } } }),
    busy: () => { expire(); return clock < workingUntil || pendingClicks.size > 0; },
    click(actionId, extra = {}) {
      const clickId = 'click-' + (++clickCount) + '-' + actionId;
      pendingClicks.set(CARD + '::' + clock.toString(36), clock + BUSY_MS);
      latestClick = clickId;
      reason = null;
      acceptedAt = -Infinity; // 宿主派发点击时重新打开这张卡
      return dispatch({ type: 'event', name: 'card-action', callId: CARD, actionId, sessionId: 'task', clickId, ...extra });
    },
  };
}

const base = { workdir: '/w', sessionId: 'task' };
const publicArgs = { public: true, dir: '/w/game' };
const fail = message => () => { throw new Error(message); };
const previewState = { ...base, kind: 'preview', data: PREVIEW };
const coverState = { ...base, kind: 'cover', data: { gameDir: '/w/game', title: 'Game', studioUrl: PREVIEW.studioUrl, draft: { id: 'd1' } } };
const publishCover = { ...base, kind: 'publish-cover', args: publicArgs, data: { gameDir: '/w/game', version: 'v1', current: 'cover.webp', draft: { id: 'd1' } } };
const authState = retryTool => ({ ...base, kind: 'auth', retryTool, args: publicArgs, data: { gameDir: '/w/game', verifyUrl: 'https://play.example.test/verify' } });
const termsState = { ...base, kind: 'terms', args: publicArgs, data: { gameDir: '/w/game', url: 'https://play.example.test/terms' } };
const consentState = { ...base, kind: 'terms-consent', args: publicArgs, data: { gameDir: '/w/game', termsConfirmation: {
  confirm: HEX, account: '1', version: 'v1', url: 'https://play.example.test/terms', text: { zh: '协议', en: 'Terms' } } } };
const wishState = { ...base, kind: 'wish', args: publicArgs, data: { gameDir: '/w/game', id: '7', confirm: 'c', canSkip: true } };
const wishAction = { ...base, kind: 'wish-action', approval: 'ok', wishId: '7', wishUrl: 'https://play.example.test/wish/7' };
const wishAccess = { ...base, kind: 'wish-access' };
const commentAction = { ...base, kind: 'comment-action', approval: 'ok', view: { game: { id: 'u-abcdefghjk', title: 'T' }, account: { id: '1', nickname: 'A' },
  comment: { id: '5', nickname: 'P', body: 'hi' }, message: 'hello' } };
const commentAccess = { ...base, kind: 'comment-access' };
const staleBase = { ...base, kind: 'stale-base', args: publicArgs, data: { gameDir: '/w/game' } };
const rollback = { ...base, kind: 'rollback', data: { dir: '/w/game', effect: { to: SNAP, outcome: 'ok' } } };
const gameState = { ...base, kind: 'game', gameId: 'u-1234567890', gameDir: '/w/game', ui: {},
  data: { gameDir: '/w/game', game: { id: 'u-1234567890', title: 'Game', canRelease: true }, snapshot: { id: SNAP, check: 'passed' } } };
const who = { ok: true, user: { nickname: 'N' } };
const sessionClosed = async () => ({ ok: false, errorCode: 'NOT_FOUND', message: 'closed' });

// [说明, 卡片, 按钮, worker 的回答, 右侧栏的回答]
const CASES = [
  ...['open_phone', 'open_single', 'open_wall', 'open_mocksdk'].flatMap(id => [
    [`预览 ${id}：打开成功`, previewState, id, { 'preview/start': PREVIEW }],
    [`预览 ${id}：右侧栏打不开`, previewState, id, { 'preview/start': PREVIEW }, sessionClosed],
    [`预览 ${id}：本地预览没起来`, previewState, id, { 'preview/start': fail('boom') }],
  ]),
  ['停止预览', previewState, 'stop_server', {}],
  ['封面看效果：打开成功', coverState, 'open_look', { 'preview/start': PREVIEW }],
  ['封面看效果：打不开', coverState, 'open_look', { 'preview/start': fail('boom') }],
  ['用作封面', coverState, 'apply_cover', { 'game/cover': { ok: true, action: 'apply' } }],
  ['不用封面', coverState, 'discard_cover', { 'game/cover': { ok: true, action: 'discard' } }],
  ['用作封面：失败', coverState, 'apply_cover', { 'game/cover': fail('There is no cover draft') }],
  ['封面已经处理过', { ...coverState, done: 'applied' }, 'apply_cover', {}],
  ['发布前看封面：打开成功', publishCover, 'cover_preview', { 'preview/start': PREVIEW }],
  ['发布前看封面：打不开', publishCover, 'cover_preview', { 'preview/start': PREVIEW }, sessionClosed],
  ['发布前选封面：取消', publishCover, 'cover_cancel', {}],
  ['发布前选封面：按钮对应的封面已经换掉', publishCover, 'cover_keep:old', {}],
  ['发布前选封面：没发布成', publishCover, 'cover_keep:v1', { 'game/publish': { ok: false, error: 'x', message: 'no' } }],
  ['授权后继续：网页上还没确认', authState('manage'), 'retry_after_auth', { 'game/manage': { error: 'authorization_pending' } }],
  ['授权后继续：已连接', authState('manage'), 'retry_after_auth', { 'game/manage': who }],
  ['授权后继续：愿望', authState('wish'), 'retry_after_auth', { 'game/manage': who }],
  ['授权后继续：失败', authState('manage'), 'retry_after_auth', { 'game/manage': { ok: false, message: 'no' } }],
  ['授权后同步：没有公开授权', { ...authState('sync_and_publish'), args: { dir: '/w/game' } }, 'retry_after_auth', { 'game/manage': who }],
  ...[
    ['没发布成', { ok: false, error: 'x', message: 'no' }],
    ['没有公开授权', { ok: false, error: 'public_required' }],
    ['要确认协议', { ok: false, error: 'terms_required', url: 'https://play.example.test/terms' }],
    ['还要授权', { ok: false, error: 'authorization_pending', verifyUrl: 'https://play.example.test/verify' }],
    ['要先同步', { ok: false, error: 'stale_base' }],
    ['结果未知', { ok: false, execution: 'unknown', message: 'unknown' }],
    ['要选封面', { ok: false, error: 'cover_choice_required', version: 'v2', current: 'cover.webp' }],
    ['要确认愿望', { ok: false, error: 'wish_confirmation_required', wishConfirmation: { id: '7', confirm: 'c' } }],
    ['发布成功', { ok: true, gameDir: '/w/game', game: gameState.data.game, snapshot: { id: SNAP, check: 'passed' }, released: SNAP }],
  ].map(([name, result]) => [`授权后发布：${name}`, authState('publish'), 'retry_after_auth', { 'game/manage': who, 'game/publish': result }]),
  ['协议确认后继续：还没确认', termsState, 'retry_after_terms', { 'game/publish': { ok: false, error: 'terms_required', url: termsState.data.url } }],
  ['展开协议', consentState, 'terms_read', {}],
  ['同意协议：没发布成', consentState, 'terms_accept:' + HEX, { 'game/publish': { ok: false, error: 'terms_changed' } }],
  ['愿望：取消发布', wishState, 'wish_cancel', {}],
  ['愿望：没发布成', wishState, 'wish_link', { 'game/publish': { ok: false, error: 'x', message: 'no' } }],
  ['愿望：需要补授权', wishState, 'wish_link', { 'game/publish': { ok: false, error: 'token_scope_required', required: ['comments:write'] },
    'game/manage': { verifyUrl: 'https://play.example.test/verify' } }],
  ['愿望回复：取消', wishAction, 'wish_abort', {}],
  ['愿望回复：已核实', wishAction, 'wish_approve', { 'wish/confirm': { ok: true, verified: true, replyId: '9' } }],
  ['愿望授权：打开授权页', wishAccess, 'wish_authorize', { 'game/manage': { verifyUrl: 'https://play.example.test/verify' } }],
  ['愿望授权：失败', wishAccess, 'wish_authorize', { 'game/manage': { error: 'login_required' } }],
  ['回复评论：取消', commentAction, 'comment_abort', {}],
  ['回复评论：已发送', commentAction, 'comment_approve', { 'comment/confirm': { ok: true, execution: 'executed', id: '9' } }],
  ['回复评论：结果未知', commentAction, 'comment_approve', { 'comment/confirm': { ok: false, execution: 'unknown', error: 'comment_result_unknown' } }],
  ['回复评论：未发送', commentAction, 'comment_approve', { 'comment/confirm': { ok: false, execution: 'not_executed', error: 'comment_changed' } }],
  ['评论授权：打开授权页', commentAccess, 'comment_authorize', { 'game/manage': { verifyUrl: 'https://play.example.test/verify' } }],
  ['先同步：暂不发布', staleBase, 'sync_cancel', {}],
  ['先同步：没有公开授权', { ...staleBase, args: { dir: '/w/game' } }, 'sync_and_publish', {}],
  ['先同步：有冲突', staleBase, 'sync_and_publish', { 'game/manage': { ok: false, error: 'local_changes', files: ['a.js'] } }],
  ['先同步：登录过期', staleBase, 'sync_and_publish', { 'game/manage': { error: 'authorization_pending', verifyUrl: 'https://play.example.test/verify' } }],
  ['先同步：同步后没发布成', staleBase, 'sync_and_publish', { 'game/manage': { ok: true, synced: true }, 'game/publish': { ok: false, error: 'x', message: 'no' } }],
  ['回退：先不了', rollback, 'cancel_rollback', {}],
  ['回退：完成', rollback, 'confirm_rollback', { 'game/manage': { ok: true, live: SNAP, effect: { to: SNAP } } }],
  ['回退：没有回退', rollback, 'confirm_rollback', { 'game/manage': { ok: false, message: 'no' } }],
  ['回退：结果未知', rollback, 'confirm_rollback', { 'game/manage': { ok: false, execution: 'unknown', message: 'unknown' } }],
  ['作品卡：展开设置', gameState, 'gc:settings', {}],
  ['作品卡：按钮对应的版本已经换掉', gameState, 'release:live:old', {}],
  ['作品卡：不认识的旧按钮', gameState, 'gone', {}],
];

for (const [name, state, actionId, node, preview] of CASES) {
  test('点击处理完后任务不再忙碌 · ' + name, async () => {
    const h = harness({ state: structuredClone(state), node, preview });
    await h.click(actionId);
    assert.deepEqual(h.acks.map(a => a.status), ['accepted']);
    assert.ok(h.cards.length > 0, '卡片要有更新');
    assert.equal(h.cards.at(-1).state, 'done');
    assert.equal(h.busy(), false);
    assert.equal(h.dropped.length, 0);
  });
}

test('同步和发布还在进行时保持忙碌，出结果后才结束', async () => {
  let syncDone, publishDone;
  const started = { sync: null, publish: null };
  const syncing = new Promise(r => { started.sync = r; });
  const publishing = new Promise(r => { started.publish = r; });
  const h = harness({ state: structuredClone(staleBase), node: {
    'game/manage': () => { started.sync(); return new Promise(r => { syncDone = r; }); },
    'game/publish': () => { started.publish(); return new Promise(r => { publishDone = r; }); },
  } });
  const click = h.click('sync_and_publish');
  await syncing;
  assert.match(h.cards.at(-1).html, /正在同步/);
  assert.equal(h.busy(), true);
  assert.ok(h.cards.every(c => c.state === 'working'));
  syncDone({ ok: true, synced: true });
  await publishing;
  assert.match(h.cards.at(-1).html, /正在发布/);
  assert.equal(h.busy(), true);
  assert.ok(h.cards.every(c => c.state === 'working'));
  publishDone({ ok: false, error: 'x', message: '平台没收下' });
  await click;
  assert.match(h.cards.at(-1).html, /平台没收下/);
  assert.equal(h.cards.at(-1).state, 'done');
  assert.equal(h.busy(), false);
});

test('授权后接着发布：上传期间保持忙碌', async () => {
  let finish, started;
  const publishing = new Promise(r => { started = r; });
  const h = harness({ state: authState('publish'), node: {
    'game/manage': who, 'game/publish': () => { started(); return new Promise(r => { finish = r; }); },
  } });
  const click = h.click('retry_after_auth');
  await publishing;
  assert.match(h.cards.at(-1).html, /正在发布/);
  assert.equal(h.cards.at(-1).state, 'working');
  assert.equal(h.busy(), true);
  finish({ ok: false, error: 'x', message: 'no' });
  await click;
  assert.equal(h.busy(), false);
});

test('连点几次，结果合成一版发出时每次点击都结束', async () => {
  const h = harness({ state: structuredClone(previewState), node: { 'preview/start': PREVIEW } });
  await Promise.all([h.click('open_wall'), h.click('open_wall'), h.click('open_wall'), h.click('open_wall')]);
  assert.match(h.cards.at(-1).html, /已在右侧栏打开评审 5 尺寸/);
  assert.equal(h.busy(), false);
  assert.equal(h.dropped.length, 0);
});

test('连点齿轮时只画最新一版，每次点击都结束', async () => {
  const h = harness({ state: structuredClone(gameState) });
  await Promise.all([h.click('gc:settings'), h.click('gc:settings'), h.click('gc:settings')]);
  assert.equal(h.busy(), false);
  assert.equal(h.dropped.length, 0);
});

test('正在打开时点了停止，打开因此失败：卡片停在已停止，两次点击都结束', async () => {
  let abort, started;
  const opening = new Promise(r => { started = r; });
  const h = harness({ state: structuredClone(previewState), node: {
    'preview/start': () => { started(); return new Promise((_, reject) => { abort = reject; }); },
  } });
  const first = h.click('open_wall');
  await opening;
  await h.click('stop_server');
  assert.match(h.cards.at(-1).html, /本地预览已停止/);
  assert.equal(h.busy(), true);
  abort(new Error('stopped'));
  await first;
  assert.ok(h.cards.every(c => /本地预览已停止/.test(c.html)));
  assert.equal(h.busy(), false);
});

test('重复点提交时，第二次不抢着重画，也不留下忙碌', async () => {
  const game = { id: 'u-1234567890', title: 'Game', status: 'draft', canRelease: true };
  const state = { ...gameState, data: { gameDir: '/w/game', game, snapshot: { id: SNAP, check: 'passed' },
    testBuild: { snapshot: SNAP, url: 'https://play.example.test/playtest#abc' } } };
  let writes = 0;
  const h = harness({ state: structuredClone(state), node: { 'game/manage': () => {
    writes += 1;
    return { ok: true, released: SNAP, mode: 'live', dir: '/w/game', game: { ...game, status: 'live', live: SNAP } };
  } } });
  await h.click('gc:settings');
  const release = h.cards.at(-1).html.match(/data-ghost-action="(release:live:[^"]+)"/)[1];
  await Promise.all([h.click(release), h.click(release)]);
  assert.equal(writes, 1);
  assert.match(h.cards.at(-1).html, />已上线</);
  assert.doesNotMatch(h.cards.at(-1).html, /release:live:/);
  assert.equal(h.cards.at(-1).state, 'done');
  assert.equal(h.busy(), false);
});

for (const [when, gap] of [['同一毫秒', 0], ['前后脚', 5], ['隔了两秒', 2000]]) {
  for (const [slow, fast] of [['open_phone', 'open_wall'], ['open_wall', 'open_phone']]) {
    test(`连点「试玩」和「5 种尺寸」（${when}，${slow} 慢）：慢的没打开完之前不报空闲`, async () => {
      const waiting = {};
      const h = harness({ state: structuredClone(previewState), node: {
        'preview/start': ({ view }) => new Promise(r => { waiting[view === 'wall' ? 'open_wall' : 'open_phone'] = () => r(PREVIEW); }),
      } });
      const first = h.click('open_phone');
      h.tick(gap);
      const second = h.click('open_wall');
      const clicks = { open_phone: first, open_wall: second };
      while (!waiting[slow] || !waiting[fast]) await new Promise(setImmediate);
      waiting[fast]();
      await clicks[fast];
      assert.match(h.cards.at(-1).html, /已在右侧栏打开/);
      assert.equal(h.busy(), true);
      assert.ok(h.cards.every(c => c.state !== 'done'));
      waiting[slow]();
      await clicks[slow];
      assert.equal(h.cards.at(-1).state, 'done');
      assert.equal(h.busy(), false);
      assert.equal(h.dropped.length, 0);
    });
  }
}

test('正在保存设置时后台刷新了同一张作品卡：保存完之前保持忙碌', async () => {
  let save, started;
  const saving = new Promise(r => { started = r; });
  const follow = { gameId: gameState.gameId, cardId: CARD, state: 'paused' };
  const h = harness({ state: structuredClone(gameState), node: {
    'follow/get': { follow, gate: null, settings: {} },
    'follow/settings': () => { started(); return new Promise(r => { save = r; }); },
  } });
  const click = h.click('gc:set:autofollow');
  await saving;
  await h.notify('follow/update', { follow });
  assert.equal(h.cards.length, 1);
  assert.equal(h.busy(), true);
  save({});
  await click;
  assert.equal(h.cards.at(-1).state, 'done');
  assert.equal(h.busy(), false);
});

// 慢点击还在处理时，AI 或后台更新了同一张卡
const hang = () => { const h = {}; h.started = new Promise(r => { h.start = r; }); h.reply = () => { h.start(); return new Promise(r => { h.finish = r; }); }; return h; };
const follow = { gameId: gameState.gameId, gameDir: '/w/game', cardId: CARD, cardSessionId: 'task', sessionId: 'task', state: 'paused' };

test('作品卡正在保存设置时 AI 查询跟进状态、刷新了这张卡：保存完之前保持忙碌', async () => {
  const saving = hang();
  const h = harness({ state: structuredClone(gameState), node: {
    'follow/get': { gameId: gameState.gameId, meta: { gameDir: '/w/game', title: 'Game' }, follow, gate: null, settings: {} },
    'follow/settings': saving.reply,
  } });
  const click = h.click('gc:set:autofollow');
  await saving.started;
  await h.call('manage_game', 'next', { action: 'follow_status', dir: '/w/game' });
  assert.equal(h.cards.at(-1).sourceCallId, 'next');
  assert.equal(h.cards.at(-1).supersededBy, undefined);
  assert.equal(h.busy(), true);
  saving.finish({});
  await click;
  assert.equal(h.cards.at(-1).state, 'done');
  assert.equal(h.busy(), false);
});

test('作品卡正在保存设置时被新卡收起：照常收起，保存完之前保持忙碌', async () => {
  const saving = hang();
  const h = harness({ state: structuredClone(gameState), node: {
    'follow/get': { gameId: gameState.gameId, meta: { gameDir: '/w/other', title: 'Game' }, follow, gate: null, settings: {} },
    'follow/settings': saving.reply,
  } });
  const click = h.click('gc:set:autofollow');
  await saving.started;
  await h.call('manage_game', 'next', { action: 'follow_status', dir: '/w/other' });
  assert.equal(h.cards.at(-1).supersededBy, 'next');
  assert.equal(h.busy(), true);
  saving.finish({});
  await click;
  await h.settle();
  h.tick(BUSY_MS);
  assert.equal(h.busy(), false);
});

test('补发还在排队时卡片被新卡收起：不再画回来', async () => {
  const h = harness({ manualTime: true, state: structuredClone(gameState), node: {
    'follow/get': { gameId: gameState.gameId, meta: { gameDir: '/w/other', title: 'Game' }, follow, gate: null, settings: {} },
  } });
  // 点两次，收起只结束其中一次，还欠一次
  const clicks = [h.click('gc:settings')];
  await h.settle();
  h.tick(5);
  clicks.push(h.click('gc:settings'));
  await h.advance(1200);
  const shown = h.cards.length;
  h.call('manage_game', 'next', { action: 'follow_status', dir: '/w/other' });
  await h.advance(20_000);
  await Promise.all(clicks);
  assert.equal(h.cards.length, shown + 1);
  assert.equal(h.cards.at(-1).supersededBy, 'next');
  assert.equal(h.busy(), true);
  await h.advance(BUSY_MS);
  assert.equal(h.busy(), false);
});

test('预览卡正在打开时 AI 停止了预览：打开完成前保持忙碌', async () => {
  const opening = hang();
  const h = harness({ state: structuredClone(previewState), node: {
    'preview/start': opening.reply, 'preview/stop': { gameDir: '/w/game', previewCards: [CARD] },
  } });
  const click = h.click('open_wall');
  await opening.started;
  await h.call('stop_preview', 'next');
  assert.match(h.cards.at(-1).html, /本地预览已停止/);
  assert.equal(h.busy(), true);
  opening.finish(PREVIEW);
  await click;
  assert.equal(h.busy(), false);
});

test('封面卡正在打开外观时 AI 换了草稿：打开完成前保持忙碌', async () => {
  const opening = hang();
  const h = harness({ state: structuredClone(coverState), node: {
    'preview/start': opening.reply,
    'game/cover': { ok: true, gameDir: '/w/game', title: 'Game', studioUrl: PREVIEW.studioUrl, draft: { id: 'd2' }, expiredCards: [CARD] },
  } });
  const click = h.click('open_look');
  await opening.started;
  await h.call('set_cover', 'next', { action: 'draft', image: 'a.png' });
  assert.match(h.cards.at(-1).html, /草稿已更换/);
  assert.equal(h.busy(), true);
  opening.finish(PREVIEW);
  await click;
  assert.equal(h.busy(), false);
});

// 补发排在 1.1 秒后，这段时间里又点了一次
const stopFails = { 'preview/start': PREVIEW, 'preview/stop': fail('停不下来') };

test('补发还在排队时又点了一次并被拒绝：原因留在卡上', async () => {
  const h = harness({ manualTime: true, state: structuredClone(previewState), node: stopFails });
  h.click('open_wall');
  await h.settle();
  assert.equal(h.cards.length, 1);
  h.click('stop_server');
  await h.settle();
  assert.equal(h.reason(), '停不下来');
  await h.advance(10_000);
  assert.equal(h.reason(), '停不下来');
  assert.equal(h.cards.length, 1);
  await h.advance(BUSY_MS);
  assert.equal(h.busy(), false);
});

test('补发还在排队时又点了一个慢的：补发不画卡，也不结束慢的那次', async () => {
  const opening = hang();
  let first = true;
  const h = harness({ manualTime: true, state: structuredClone(previewState), node: {
    'preview/start': () => { if (first) { first = false; return PREVIEW; } return opening.reply(); },
  } });
  h.click('open_wall');
  await h.settle();
  h.click('open_phone');
  await h.advance(10_000);
  assert.equal(h.cards.length, 1);
  assert.equal(h.busy(), true);
  opening.finish(PREVIEW);
  await h.advance(10_000);
  assert.equal(h.cards.at(-1).state, 'done');
  assert.equal(h.busy(), false);
});

test('排队的是真正的新内容时，后来的拒绝不取消它', async () => {
  const h = harness({ manualTime: true, state: structuredClone(previewState), node: stopFails });
  h.click('open_wall');
  h.click('open_single');
  await h.settle();
  assert.equal(h.cards.length, 1);
  h.click('stop_server');
  await h.advance(10_000);
  assert.ok(h.cards.length > 1);
  assert.match(h.cards[1].html, /已在右侧栏打开/);
  assert.notEqual(h.cards[1].html, h.cards[0].html);
});

for (const [name, wait] of [['过期前', BUSY_MS - 2000], ['快过期时', BUSY_MS - 500], ['过期后', BUSY_MS + 500]]) {
  test(`被拒绝的点击${name}又点了两次：补发只补还在等的，不结束新的慢点击`, async () => {
    const opening = hang();
    let starts = 0;
    const h = harness({ manualTime: true, state: structuredClone(previewState), node: {
      ...stopFails, 'preview/start': () => (++starts === 1 ? PREVIEW : opening.reply()),
    } });
    h.click('stop_server');
    await h.advance(wait);
    h.click('open_wall');
    await h.advance(1200);
    assert.equal(h.cards.filter(c => c.state === 'done').length, 1);
    h.click('open_phone');
    await h.advance(20_000);
    assert.equal(h.busy(), true);
    assert.equal(h.cards.filter(c => c.state === 'done').length, 1);
    opening.finish(PREVIEW);
    await h.advance(10_000);
    assert.equal(h.cards.at(-1).state, 'done');
    assert.equal(h.busy(), false);
  });
}

test('每次点击单独算超时：只补还没超时的那几次', async () => {
  const h = harness({ manualTime: true, state: structuredClone(previewState), node: stopFails });
  h.click('stop_server'); // 被拒绝，到第三次点击时已超时
  await h.advance(BUSY_MS - 10_000);
  h.click('stop_server'); // 被拒绝，还没超时
  await h.advance(15_000);
  h.click('open_wall');
  await h.advance(20_000);
  assert.equal(h.cards.filter(c => c.state === 'done').length, 2);
  assert.equal(h.busy(), false);
});

test('发完「正在发布」后出错，再点也没有新卡：不把「正在发布」当终版补发', async () => {
  const h = harness({ manualTime: true, state: authState('publish'), node: {
    'game/manage': who, 'game/publish': { ok: false, error: 'wish_confirmation_required' } } });
  h.click('retry_after_auth');
  await h.advance(5000);
  assert.equal(h.acks.at(-1).status, 'rejected');
  assert.match(h.cards.at(-1).html, /正在发布/);
  h.click('gone');
  await h.advance(5000);
  assert.equal(h.acks.at(-1).status, 'accepted');
  assert.match(h.cards.at(-1).html, /正在发布/);
  assert.ok(h.cards.every(c => c.state === 'working'));
  assert.equal(h.busy(), true);
  await h.advance(BUSY_MS);
  assert.equal(h.busy(), false);
});

test('「正在同步」时又点一次被拒绝：不当终版补发，同步出结果后才结束', async () => {
  const syncing = hang();
  const h = harness({ manualTime: true, state: structuredClone(staleBase), node: {
    'game/manage': syncing.reply,
  } });
  h.click('sync_and_publish');
  await syncing.started;
  h.click('sync_and_publish'); // 第二次被拒绝
  await h.advance(5000);
  assert.match(h.reason(), /正在同步线上版本/);
  assert.match(h.cards.at(-1).html, /正在同步/);
  assert.ok(h.cards.every(c => c.state === 'working'));
  syncing.finish({ ok: false, error: 'local_changes', files: ['a.js'] });
  await h.advance(10_000);
  assert.doesNotMatch(h.cards.at(-1).html, /正在同步/);
  assert.equal(h.cards.at(-1).state, 'done');
  assert.equal(h.busy(), false);
});

test('上传超过 3 分钟：出结果后约 1 秒结束，不再多忙 3 分钟', async () => {
  const publishing = hang();
  const h = harness({ manualTime: true, state: structuredClone(staleBase), node: {
    'game/manage': async () => { await h.advance(150_000); return { ok: true, synced: true }; }, 'game/publish': publishing.reply,
  } });
  h.click('sync_and_publish');
  await publishing.started;
  await h.advance(60_000);
  assert.equal(h.busy(), true);
  publishing.finish({ ok: false, error: 'x', message: '平台没收下' });
  await h.advance(3000);
  assert.match(h.cards.at(-1).html, /平台没收下/);
  assert.equal(h.busy(), false);
});

test('先同步再发布超过 3 分钟，收尾补发还在排队时点了别的卡：只补一次就停', async () => {
  const publishing = hang();
  const h = harness({ manualTime: true, state: structuredClone(staleBase), node: {
    'game/manage': async () => { await h.advance(150_000); return { ok: true, synced: true }; }, 'game/publish': publishing.reply,
  } });
  let finished = false;
  h.click('sync_and_publish').then(() => { finished = true; });
  await publishing.started;
  await h.advance(60_000);
  publishing.finish({ ok: false, error: 'x', message: '平台没收下' });
  await h.settle();
  const shown = h.cards.length;
  h.clickOtherCard();
  await h.advance(30_000);
  assert.equal(finished, true);
  assert.equal(h.cards.length, shown + 1);
  assert.equal(h.cards.at(-1).state, 'done');
  assert.equal(h.busy(), false);
});

const timeout = () => { throw Object.assign(new Error('等待超时'), { code: 'TIMEOUT' }); };
for (const [name, state, actionId, node, shown] of [
  ['回退', rollback, 'confirm_rollback', { 'game/manage': timeout }, /待核对平台结果/],
  ['发布', termsState, 'retry_after_terms', { 'game/publish': timeout }, /待核对平台结果/],
  ['同步', staleBase, 'sync_and_publish', { 'game/manage': timeout }, /等待超时/],
  ['用作封面', coverState, 'apply_cover', { 'game/cover': timeout }, /等待超时/],
]) {
  test(`${name}没等到结果，后台可能还在写：卡片说明情况，但不报处理完`, async () => {
    const h = harness({ state: structuredClone(state), node });
    await h.click(actionId);
    assert.match(h.cards.at(-1).html, shown);
    assert.ok(h.cards.every(c => c.state !== 'done'));
    assert.equal(h.busy(), true);
  });
}

test('正在打开时 AI 刷新了同一张预览卡：打开完成前保持忙碌', async () => {
  const starts = [];
  let started;
  const opening = new Promise(r => { started = r; });
  const h = harness({ state: { ...structuredClone(previewState), sidebarOpened: true }, node: {
    'preview/start': () => {
      if (starts.length) return { ...PREVIEW, title: 'Renamed', previewCards: [CARD] };
      started();
      return new Promise(r => { starts.push(r); });
    },
  } });
  const click = h.click('open_wall');
  await opening;
  await h.call('preview_game', 'next');
  assert.match(h.cards.at(-1).html, /Renamed/);
  assert.equal(h.cards.at(-1).sourceCallId, 'next');
  assert.equal(h.busy(), true);
  starts[0](PREVIEW);
  await click;
  assert.equal(h.cards.at(-1).state, 'done');
  assert.equal(h.busy(), false);
});

test('没有执行的点击只回原因，不重画卡片把原因盖掉；下一次点击处理完时一并结束', async () => {
  let fails = true;
  const h = harness({ state: structuredClone(previewState), node: {
    'preview/stop': () => { if (fails) throw new Error('停不下来'); return {}; },
  } });
  await h.click('stop_server');
  assert.deepEqual(h.acks.map(a => [a.status, a.note]), [['accepted', undefined], ['rejected', '停不下来']]);
  assert.equal(h.cards.length, 0);
  fails = false;
  await h.click('stop_server');
  assert.match(h.cards.at(-1).html, /本地预览已停止/);
  assert.equal(h.busy(), false);
});
