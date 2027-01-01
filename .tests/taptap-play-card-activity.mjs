// 点卡片按钮后，任务什么时候不再显示忙碌。
// 宿主给每次点击单独计忙：一条 state:'done' 只结束最早的一次，没等到就要 3 分钟后才超时。
// 同一毫秒的两次点击在宿主那里共用一份，一条 done 就全结束。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const MAIN = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'taptap-play', 'main.js'), 'utf8');
const CARD = 'card';
const HEX = 'a'.repeat(64);
const SNAP = 'abcdef0123456789abcd';
const PREVIEW = {
  gameDir: '/w/game', gameId: 'g', title: 'Game', view: 'single', preset: 'iphone', runtimeMode: 'sandbox',
  studioUrl: 'http://127.0.0.1:1/_studio/?view=single', wallUrl: 'http://127.0.0.1:1/_studio/?view=wall',
  mockSdkUrl: 'http://127.0.0.1:1/_studio/?mode=mock-sdk',
};

function harness({ state, node = {}, preview = async () => ({ ok: true }) }) {
  let clock = 1_000_000;
  let dispatch;
  let acceptedAt = -Infinity;
  let workingCard = false;
  const pendingClicks = new Set();
  let clickCount = 0;
  const cards = [], dropped = [], acks = [];
  const saved = new Map([[CARD, state]]);
  const cindy = {
    request: async () => ({ ok: true, context: { uiLocale: 'zh-CN' } }),
    preview,
    send: async msg => {
      if (msg.type === 'card-action-ack') acks.push(msg);
      if (msg.type !== 'card-update' || msg.callId !== CARD) return { ok: true };
      // 同一张卡 1 秒内只收一次更新，多的丢掉，回执照样 ok
      if (!msg.sourceCallId && clock - acceptedAt < 1000) { dropped.push(msg); return { ok: true }; }
      acceptedAt = clock;
      cards.push(msg);
      if (msg.state === 'working') workingCard = true;
      if (msg.state === 'done') { workingCard = false; pendingClicks.delete([...pendingClicks][0]); }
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
      if (ms <= 2000) setImmediate(() => { clock = Math.max(clock, at); fn(); });
      return 0;
    },
  });
  return {
    cards, dropped, acks,
    tick: ms => { clock += ms; },
    notify: (method, params) => dispatch({ type: 'event', name: 'node-notification', method, params }),
    call: (tool, callId) => dispatch({ type: 'tool-call', tool, callId, args: { session_context: {
      session_id: 'task', workdir: '/w', workdir_is_local: true, workdir_is_read_only: false } } }),
    busy: () => workingCard || pendingClicks.size > 0,
    click(actionId, extra = {}) {
      const clickId = 'click-' + (++clickCount) + '-' + actionId;
      pendingClicks.add(CARD + '::' + clock.toString(36));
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
