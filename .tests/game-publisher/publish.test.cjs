'use strict';
const { test, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'game-publisher-test-'));
const bin = path.join(root, 'bin');
const fakeHome = path.join(root, 'fake');
fs.mkdirSync(bin);
fs.mkdirSync(fakeHome);
const originalPath = process.env.PATH;
const originalHome = process.env.HOME;
const originalUserProfile = process.env.USERPROFILE;
const testUserHome = path.join(root, 'userhome');
fs.mkdirSync(testUserHome, { recursive: true });
process.env.HOME = testUserHome;
process.env.USERPROFILE = testUserHome;
process.env.GAME_PUBLISHER_HOME = path.join(root, 'home');
process.env.APPDATA = path.join(root, 'appdata');
process.env.LOCALAPPDATA = path.join(root, 'local');
process.env.FAKE_CLI_HOME = fakeHome;
const TOOLS = ['toy', 'taptap-play', 'redminitool', 'douyin-interact-bridge-cli'];
for (const name of TOOLS) {
  fs.writeFileSync(path.join(bin, `${name}.js`), `process.argv.splice(2, 0, ${JSON.stringify(name)}); require(${JSON.stringify(path.join(__dirname, 'fake-cli.cjs'))});`);
}
const PATH = `${bin}${path.delimiter}${path.dirname(process.execPath)}`;
function install(names = TOOLS) {
  process.env.PATH = PATH;
  for (const name of TOOLS) {
    const file = path.join(bin, process.platform === 'win32' ? `${name}.cmd` : name);
    fs.rmSync(file, { force: true });
    if (!names.includes(name)) continue;
    if (process.platform === 'win32') fs.writeFileSync(file, `@"%~dp0\\node.exe" "%~dp0\\${name}.js" %*\r\n`);
    else fs.writeFileSync(file, `#!/usr/bin/env node\nrequire(${JSON.stringify(path.join(bin, `${name}.js`))});\n`, { mode: 0o755 });
  }
}

const { Service } = require('../../game-publisher/worker/service.cjs');
const T = require('../../game-publisher/worker/tools.cjs');
const { extractInline } = require('../../game-publisher/platforms/xiaohongshu.cjs');
const services = [];
let service;
let dir;
let count = 0;
const S = 'session-1';
const opened = [];

const setMode = (value = {}) => fs.writeFileSync(path.join(fakeHome, 'mode.json'), JSON.stringify(value));
const calls = () => (fs.existsSync(path.join(fakeHome, 'calls.log')) ? fs.readFileSync(path.join(fakeHome, 'calls.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const writes = () => calls().filter((c) => ['create', 'update', 'publish', 'upload'].includes(c.args[0]) && !c.args.includes('--dry-run'));
const put = (rel, text) => { const file = path.join(dir, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true; };
const newService = () => { const s = new Service({ open: (f) => opened.push(f) }); services.push(s); return s; };
const last = (id) => service.attempts(service.current(S), id).at(-1);

async function act(id, step) {
  const { ticket, confirm } = await service.prepareAction(S, id, step);
  await service.runAction(S, ticket);
  await service.running.get(`${service.current(S).key}/${id}`)?.job;
  return confirm;
}

const HTML = '<!doctype html><meta name="viewport" content="width=device-width"><title>小测试</title><h1>hi</h1><script src="game.js"></script>';

beforeEach(() => {
  install();
  setMode();
  fs.rmSync(path.join(fakeHome, 'calls.log'), { force: true });
  dir = path.join(root, `game-${count += 1}`);
  fs.mkdirSync(dir);
  put('index.html', HTML);
  put('game.js', 'let a = 1;\nlet b = 2;\nlet c = 3;\nlet d = 4;\nlet e = 5;\n');
  service = newService();
  service.bind(S, dir);
});
afterEach(async () => {
  // state() starts background CLI probes. Drain them before resetting the shared fake CLI log.
  await Promise.all([...service.statuses.values()].map(entry=>entry.promise));
});
after(() => {
  for (const s of services) s.close();
  process.env.PATH = originalPath;
  if (originalHome === undefined) delete process.env.HOME; else process.env.HOME = originalHome;
  if (originalUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = originalUserProfile;
  fs.rmSync(root, { recursive: true, force: true });
});

test('B 站：预览、提交、记住作品编号、再次发布走更新', async () => {
  assert.equal((await service.build(S, 'bilibili')).ok, true);
  await assert.rejects(service.prepareAction(S, 'bilibili', 'submit'), code('NEEDS_PREVIEW'));
  const confirm = await act('bilibili', 'preview');
  assert.match(confirm.body, /测试账号/);
  assert.match(confirm.body, /小测试/);
  await assert.rejects(service.prepareAction(S, 'bilibili', 'preview'), code('DUPLICATE'));
  await act('bilibili', 'submit');
  assert.equal(last('bilibili').receipt.workId, 'T100');
  const state = async () => (await service.state(S, { platform: 'bilibili', wait: true, refresh: true })).platforms[0];
  assert.equal((await state()).release.changed, false);
  assert.equal((await state()).release.workId, 'T100');
  await assert.rejects(service.prepareAction(S, 'bilibili', 'submit'), code('DUPLICATE'));
  put('game.js', 'let a = 9;');
  assert.equal((await state()).release.changed, true);
  assert.equal((await state()).stages.find(stage=>stage.label==='打包').done, false);
  await assert.rejects(service.prepareAction(S, 'bilibili', 'preview'), code('STALE'));
  await service.build(S, 'bilibili');
  await act('bilibili', 'preview');
  assert.deepEqual(writes().at(-1).args.slice(0, 2), ['update', 'T100']);
});

test('没装工具、没登录时不能上传', async () => {
  install([]);
  await assert.rejects(service.build(S, 'bilibili'), code('NO_TOOL'));
  install();
  setMode({ toy: { anonymous: true } });
  await service.build(S, 'bilibili');
  await assert.rejects(service.prepareAction(S, 'bilibili', 'preview'), code('NO_LOGIN'));
  assert.equal(writes().length, 0);
});

test('包太大和入口太大会被拦下', async () => {
  put('index.html', HTML + ' '.repeat(1024 * 1024));
  await assert.rejects(service.build(S, 'bilibili'), code('HAS_ERRORS'));
  put('index.html', HTML);
  put('big.bin', require('node:crypto').randomBytes(11 * 1024 * 1024));
  const result = await service.build(S, 'xiaohongshu');
  assert.equal(result.ok, false);
  assert.throws(() => service.exportPackage(S, 'xiaohongshu'), code('HAS_ERRORS'));
});

test('确认后文件变化或安装包被改，都不会上传', async () => {
  await service.build(S, 'bilibili');
  const first = await service.prepareAction(S, 'bilibili', 'preview');
  put('game.js', 'changed');
  await assert.rejects(service.runAction(S, first.ticket), code('STALE'));
  await service.build(S, 'bilibili');
  const second = await service.prepareAction(S, 'bilibili', 'preview');
  fs.appendFileSync(service.record(service.current(S)).platforms.bilibili.build.path, 'x');
  await assert.rejects(service.runAction(S, second.ticket), code('STALE'));
  await assert.rejects(service.prepareAction(S, 'bilibili', 'preview'), code('TAMPERED'));
  assert.equal(writes().length, 0);
});

test('确认只能用一次', async () => {
  await service.build(S, 'bilibili');
  const { ticket } = await service.prepareAction(S, 'bilibili', 'preview');
  const both = await Promise.allSettled([service.runAction(S, ticket), service.runAction(S, ticket)]);
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  await service.running.get(`${service.current(S).key}/bilibili`)?.job;
  assert.equal(writes().length, 1);
});

for (const how of ['network', 'silent', 'empty']) {
  test(`结果不明确（${how}）标为未知，确认前不能重传`, async () => {
    setMode({ toy: { preview: how } });
    await service.build(S, 'bilibili');
    await act('bilibili', 'preview');
    assert.equal(last('bilibili').state, 'unknown');
    await assert.rejects(service.prepareAction(S, 'bilibili', 'preview'), code('UNKNOWN_RESULT'));
    service.resolveUnknown(S, 'bilibili', false);
    setMode();
    await act('bilibili', 'preview');
    assert.equal(last('bilibili').state, 'done');
  });
}

test('平台明确拒绝时显示原因，可以重试', async () => {
  setMode({ toy: { preview: 'reject' } });
  await service.build(S, 'bilibili');
  await act('bilibili', 'preview');
  assert.equal(last('bilibili').state, 'failed');
  assert.match(last('bilibili').message, /标题/);
  await service.prepareAction(S, 'bilibili', 'preview');
});

test('上传时登录失效会提示重新登录', async () => {
  setMode({ toy: { preview: 'login' } });
  await service.build(S, 'bilibili');
  await act('bilibili', 'preview');
  assert.equal(last('bilibili').login, true);
});

test('工具卡住会超时，并结束整个进程', async () => {
  setMode({ toy: { preview: 'hang' } });
  const result = await T.run(T.resolveTool('toy'), ['create', 'x', '--json'], { timeoutMs: 1500 });
  assert.equal(result.timedOut, true);
  assert.equal(T.failureKind(result), 'unknown');
});

test('上传中插件重启，结果变成未知', async () => {
  const game = service.current(S);
  service.updateRecord(game, 'bilibili', (item) => item.attempts.push({ id: 'x', step: 'preview', buildId: 'b', state: 'running', startedAt: new Date().toISOString() }));
  service = newService();
  service.current(S);
  assert.equal(last('bilibili').state, 'unknown');
});

test('平台改动不动原文件，原版更新后自动合并，冲突会停下', async () => {
  const before = fs.readFileSync(path.join(dir, 'game.js'), 'utf8');
  const { dir: work } = service.startEdit(S, 'bilibili');
  fs.writeFileSync(path.join(work, 'game.js'), before.replace('let e = 5', 'let e = 50'));
  await assert.rejects(service.build(S, 'bilibili'), code('WORKING'));
  service.saveEdit(S, 'bilibili');
  assert.equal(fs.readFileSync(path.join(dir, 'game.js'), 'utf8'), before);
  put('game.js', before.replace('let a = 1', 'let a = 10'));
  const saved = process.env.PATH;
  process.env.PATH = `${saved}${path.delimiter}${originalPath}`;
  service.forget(service.current(S), 'bilibili');
  const merged = service.variantFiles(service.current(S), 'bilibili').get('game.js').toString();
  assert.match(merged, /a = 10;/);
  assert.match(merged, /e = 50;/);
  put('game.js', before.replace('let e = 5', 'let e = 7'));
  await assert.rejects(service.build(S, 'bilibili'), code('CONFLICT'));
  const again = service.startEdit(S, 'bilibili');
  assert.deepEqual(again.conflicts, ['game.js']);
  assert.match(fs.readFileSync(path.join(work, '.conflicts', 'platform', 'game.js'), 'utf8'), /e = 50/);
  process.env.PATH = saved;
});

function makePlay() {
  put('game.js', 'let safe = {}; const t = "ready"; parent.postMessage({ __g: 1, type: t }, "*"); addEventListener("message", (e) => e.data.__h);');
  put('cover.webp', Buffer.alloc(1000));
  put('game.json', JSON.stringify({ title: '小测试', desc: '一个用来测试的小游戏', hint: '点击屏幕', category: 'casual', tags: ['休闲'], howto: ['点一下', '再点一下'], inputs: ['tap'], platforms: ['mobile'], poster: '#112233', mark: '★', cover: 'cover.webp', devModel: 'human-only' }));
}

test('TapTap：缺作品信息时拦下，发布后记住作品，线上有新版时停下', async () => {
  await assert.rejects(service.build(S, 'taptap'), code('HAS_ERRORS'));
  makePlay();
  await service.build(S, 'taptap');
  const first = await act('taptap', 'publish');
  assert.match(first.body, /作为新作品/);
  assert.equal(last('taptap').state, 'done');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.publish/platforms/taptap/state/.taptap-play.json'))).game, 'g1');
  const current = async () => (await service.state(S, {platform:'taptap',wait:true,refresh:true})).platforms[0];
  const published = await current();
  assert.equal(published.release?.workId, 'g1');
  assert.equal(published.release.snapshot, 's1');
  assert.equal(published.release.changed, false);
  assert.equal(published.stages.at(-1).done, true);
  put('extra.js', 'let z = 1;');
  assert.equal((await current()).release.changed, true);
  setMode({ 'taptap-play': { publish: { ok: false, error: 'stale_base', message: 'newer' } } });
  await service.build(S, 'taptap');
  const second = await act('taptap', 'publish');
  assert.match(second.body, /原作品/);
  assert.equal(last('taptap').fix, 'sync');
  const view = (await service.state(S)).platforms.find((p) => p.id === 'taptap');
  assert.equal(view.next.task, 'sync');
  assert.ok(!writes().some((c) => c.args.includes('--force')));
});

test('TapTap：结构化的服务端异常保留发布结果未知', async () => {
  makePlay();
  await service.build(S, 'taptap');
  setMode({ 'taptap-play': { publish: { ok: false, error: 'http_500', status: 500, message: 'The server had an error.' } } });
  const result = await service.publishSession(S, { platform: 'taptap', step: 'publish' });
  assert.equal(result.execution, 'unknown');
  assert.equal(last('taptap').state, 'unknown');
  await assert.rejects(service.prepareAction(S, 'taptap', 'publish'), code('UNKNOWN_RESULT'));
  assert.equal(writes().filter((call) => call.args[0] === 'publish').length, 1);
});

test('TapTap：等待公开时不会要求重传', async () => {
  makePlay();
  setMode({ 'taptap-play': { pending: true } });
  await service.build(S, 'taptap');
  await act('taptap', 'publish');
  assert.equal(last('taptap').receipt.pending, true);
  const pending = (await service.state(S)).platforms.find((p) => p.id === 'taptap');
  assert.equal(pending.next.kind, 'follow');
  assert.equal(pending.stages.at(-1).done, false);
  assert.equal(pending.release.snapshot, 's1');
  await service.followUp(S, 'taptap');
  assert.equal(last('taptap').receipt.url, 'https://example.test/g1');
  assert.equal((await service.state(S,{platform:'taptap'})).platforms[0].stages.at(-1).done,true);
});

test('TapTap：切换绑定后不复用原作品的发布回执、链接和完成状态', async () => {
  makePlay();
  await service.build(S, 'taptap');
  await act('taptap', 'publish');
  fs.writeFileSync(path.join(dir,'.publish/platforms/taptap/state/.taptap-play.json'),JSON.stringify({game:'g2',base:'s2'}));
  const p = (await service.state(S,{platform:'taptap',wait:true})).platforms[0];
  assert.equal(p.workId,'g2');
  assert.equal(p.release,undefined);
  assert.equal(p.stages.at(-1).done,false);
  assert.notEqual(p.tone,'done');
  assert.ok(!p.liveUrl && !p.url);
});

test('小红书：不装工具也能导出，内联脚本会拆开，行内事件会拦下', async () => {
  install([]);
  put('index.html', `${HTML}<script>start();</script>`);
  await service.build(S, 'xiaohongshu');
  const { file } = service.exportPackage(S, 'xiaohongshu');
  assert.ok(fs.statSync(file).size > 0);
  assert.equal(opened.at(-1), file);
  const { files } = extractInline(new Map([['index.html', fs.readFileSync(path.join(dir, 'index.html'))]]));
  assert.equal(files.get('inline-1.js').toString(), 'start();');
  put('index.html', HTML.replace('<h1>', '<h1 onclick="go()">'));
  await assert.rejects(service.build(S, 'xiaohongshu'), code('HAS_ERRORS'));
});

test('账号在确认后变化时不上传', async () => {
  await service.build(S, 'bilibili');
  const { ticket } = await service.prepareAction(S, 'bilibili', 'preview');
  setMode({ toy: { account: '另一个账号' } });
  await assert.rejects(service.runAction(S, ticket), code('ACCOUNT_CHANGED'));
  assert.equal(writes().length, 0);
});

test('上传前刷新登录状态期间更改设置时拒绝继续', async () => {
  await service.build(S, 'bilibili');
  const { ticket } = await service.prepareAction(S, 'bilibili', 'preview');
  const refresh = service.status.bind(service);
  service.status = async (...args) => {
    const status = await refresh(...args);
    service.saveSettings(S, 'bilibili', { title: '确认后修改的标题' });
    return status;
  };
  await assert.rejects(service.runAction(S, ticket), code('STALE'));
  assert.equal(writes().length, 0);
});

test('示例游戏能指出预设的问题', () => {
  service.useSample(S);
  const original = service.check(S).issues.map((i) => i.id);
  assert.ok(original.includes('missing'));
  assert.ok(original.includes('viewport'));
  assert.ok(service.check(S, 'xiaohongshu').issues.some((i) => i.id === 'handler'));
  assert.ok(service.check(S, 'taptap').issues.some((i) => i.id === 'game-json'));
});

test('预览服务只提供当前游戏，不能越界读取', async () => {
  const state = await service.state(S);
  const url = state.variants[0].url;
  const page = await (await fetch(`${url}index.html?frame=f1`)).text();
  assert.match(page, /probe\.js/);
  assert.equal((await fetch(`${url}..%2f..%2fpackage.json`)).status, 404);
  assert.equal((await fetch(url.replace(/\/[0-9a-f]{36}\//, '/wrong/'))).status, 404);
  const xhs = state.variants.find((v) => v.id === 'xiaohongshu');
  assert.ok((await fetch(`${xhs.url}index.html?check=1`)).headers.get('content-security-policy'));
});

test('.publish 不会进安装包', async () => {
  service.startEdit(S, 'bilibili');
  service.saveEdit(S, 'bilibili');
  service.saveSettings(S, 'bilibili', { title: '新名字' });
  await service.build(S, 'bilibili');
  const build = service.record(service.current(S)).platforms.bilibili.build;
  assert.equal(build.files, 2);
  assert.match(path.basename(build.path), /新名字/);
});

async function onTapTap() {
  service.bind(S, dir);
  const state = path.join(service.current(S).dir, '.publish', 'platforms', 'taptap', 'state');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, '.taptap-play.json'), JSON.stringify({ game: 'g1', base: 's1' }));
}

test('玩家数据：没装、没登录、没发布、查询失败各有说明，不拿示例冒充', async () => {
  install([]);
  process.env.PATH='';
  try {assert.equal((await service.data(S, { days: 7 })).state, 'install');}
  finally {install();}
  setMode({ 'taptap-play': { anonymous: true } });
  assert.equal((await service.data(S, { days: 7, refresh: true })).state, 'login');
  setMode();
  assert.equal((await service.data(S, { days: 7, refresh: true })).state, 'unpublished');
  await onTapTap();
  setMode({ 'taptap-play': { statsFail: true } });
  const failed = await service.data(S, { days: 7, refresh: true });
  assert.equal(failed.state, 'error');
  assert.equal(failed.data, undefined);
  await assert.rejects(service.data(S, { days: 7, demo: true }), code('NO_DATA'));
});

test('玩家数据：读取真实返回，缺少的字段留空', async () => {
  await onTapTap();
  const { state, data } = await service.data(S, { days: 30 });
  assert.equal(state, 'ready');
  assert.equal(data.demo, undefined);
  assert.equal(data.days, 30);
  assert.equal(data.totals.players, 300);
  assert.equal(data.previous.impressions, 800);
  assert.equal(data.online, 2);
  assert.equal(data.retention.d1, null);
  assert.equal(data.series, null);
  assert.deepEqual(data.missingLanguages, ['ko']);
  assert.equal((await service.liveVersions(S)).items.length, 2);
});

test('官方实测：不改游戏文件，截图只能读报告里列出的', async () => {
  const before = fs.readdirSync(dir).filter((n) => n !== '.publish');
  await service.startQuality(S);
  await assert.rejects(service.startQuality(S), code('BUSY'));
  await service.quality.get(service.current(S).key).promise;
  const { report, stale } = service.qualityState(service.current(S));
  assert.equal(report.counts.fix, 1);
  assert.equal(report.sendBack, 1);
  assert.equal(stale, false);
  assert.match(service.qualityShot(S, 'play.jpg').image, /^data:image\/jpeg/);
  assert.throws(() => service.qualityShot(S, '../source.json'));
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n !== '.publish'), before);
  put('game.js', 'let changed = 1;');
  service.forget(service.current(S), 'taptap');
  assert.equal(service.qualityState(service.current(S)).stale, true);
});

test('版本：恢复前先备份，能换回来，不动 .git', async () => {
  put('.git/HEAD', 'ref');
  const first = service.saveVersion(S, '第一版').id;
  put('game.js', 'let later = 1;');
  put('extra.js', 'let extra = 1;');
  assert.match(service.describeVersion(S, first).confirm.body, /改写游戏文件夹/);
  service.restoreVersion(S, first);
  assert.match(fs.readFileSync(path.join(dir, 'game.js'), 'utf8'), /let a = 1/);
  assert.equal(fs.existsSync(path.join(dir, 'extra.js')), false);
  assert.equal(fs.readFileSync(path.join(dir, '.git/HEAD'), 'utf8'), 'ref');
  const backup = (await service.state(S)).versions.find((v) => v.label === '恢复前自动保存');
  service.restoreVersion(S, backup.id);
  assert.match(fs.readFileSync(path.join(dir, 'game.js'), 'utf8'), /later/);
  assert.equal(fs.existsSync(path.join(dir, 'extra.js')), true);
});

test('手机试玩：能打开，停止后立即失效', async () => {
  const share = await service.startShare(S, 'original');
  assert.equal((await fetch(share.url)).status, 200);
  assert.ok(share.code.length >= 21);
  service.stopShare();
  await assert.rejects(fetch(share.url));
});

test('封面只收图片，游戏列表能切换', async () => {
  assert.throws(() => service.saveThumb(S, 'data:text/html;base64,AAAA'));
  service.saveThumb(S, 'data:image/jpeg;base64,/9j/4AAQ');
  const key = service.current(S).key;
  const other = path.join(root, 'other-game');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'index.html'), HTML);
  service.bind(S, other);
  const state = await service.state(S);
  const seen = state.recent.find((r) => r.key === key);
  assert.match(service.thumbImage(S, seen.thumb).image, /^data:image\/jpeg/);
  assert.throws(() => service.thumbImage(S, '../../x'));
  service.switchGame(S, key);
  assert.equal(service.current(S).key, key);
  assert.throws(() => service.switchGame(S, 'missing'));
});

test('B 站数据：按作品读取，未结算的留存不当成 0', async () => {
  assert.equal((await service.data(S, { platform: 'bilibili' })).state, 'unpublished');
  await service.build(S, 'bilibili');
  await act('bilibili', 'preview');
  await act('bilibili', 'submit');
  const { state, data } = await service.data(S, { platform: 'bilibili', days: 7 });
  assert.equal(state, 'ready');
  assert.deepEqual(calls().filter((c) => c.args[0] === 'stats').at(-1).args, ['stats', 'T100', '--days', '7', '--json']);
  assert.equal(data.views, 350);
  assert.equal(data.dailyVisitors, 90);
  assert.equal(data.nextDay, 0.1);
  assert.equal(data.rows[1].returned, null);
  assert.deepEqual(data.social, { likes: 5, favorites: 4, comments: 3, shares: 2 });
  setMode({ toy: { statsShape: { unexpected: true } } });
  assert.equal((await service.data(S, { platform: 'bilibili', days: 7, refresh: true })).state, 'error');
  setMode({ toy: { statsFail: true } });
  assert.equal((await service.data(S, { platform: 'bilibili', days: 7, refresh: true })).state, 'error');
  assert.equal((await service.data(S, { platform: 'xiaohongshu' })).state, 'external');
  await assert.rejects(service.data(S, { platform: 'other' }), code('NO_DATA'));
});

test('游戏自带封面时直接用它，换游戏后仍能在列表里看到', async () => {
  put('game.json', JSON.stringify({ title: '有封面', cover: 'art.webp' }));
  fs.writeFileSync(path.join(dir, 'art.webp'), Buffer.concat([Buffer.from('RIFF0000WEBP', 'latin1'), Buffer.alloc(20)]));
  const { game } = await service.state(S);
  assert.equal(game.ownCover, true);
  assert.match(service.thumbImage(S, game.thumb).image, /^data:image\/webp/);
  service.useSample(S);
  const seen = (await service.state(S)).recent.find((r) => r.key === game.key);
  assert.match(service.thumbImage(S, seen.thumb).image, /^data:image\/webp/);
});

test('当前五个平台就绪，旧的未知平台记录和遗留目录不影响使用', async () => {
  put('.publish/platforms/legacy-channel/project/game/index.html', 'old');
  const game = service.current(S);
  service.updateRecord(game, 'legacy-channel', (item) => { item.attempts.push({ step: 'draft', state: 'done', at: '2026-12-01' }); });
  const state = await service.state(S);
  assert.deepEqual(state.platforms.map((p) => p.id), ['bilibili', 'taptap', 'xiaohongshu', 'douyin', 'itch']);
  assert.equal(state.activity.length, 0);
  assert.throws(() => service.startEdit(S, 'legacy-channel'), code('BAD_PLATFORM'));
  assert.equal(fs.readFileSync(path.join(dir, '.publish/platforms/legacy-channel/project/game/index.html'), 'utf8'), 'old');
});

test('同时看多个屏幕时只有一个画面占用自动刷新连接', async () => {
  const { variants } = await service.state(S);
  const page = async (query) => (await fetch(`${variants[0].url}index.html?frame=a${query}`)).text();
  assert.match(await page(''), /events=/);
  assert.doesNotMatch(await page('&quiet=1&touch=1'), /events=/);
  assert.match(await page('&quiet=1&touch=1'), /touch=1/);
  assert.doesNotMatch(await page('&check=1'), /events=/);
});

function platformPreview(platform, layout, {device='phone',width=390,height=844,screenHeight=height,profile,extraQuery=''}={}) {
  const vm = require('node:vm');
  const events = new Map(), values = new Map(), messages = [];
  const parent = { postMessage:m=>messages.push(m) };
  const globals = {
    document:{ currentScript:{src:'http://localhost/platforms.js?platform='+platform+'&game=test&layout='+layout+'&height='+screenHeight+'&device='+device+(profile?'&profile='+encodeURIComponent(JSON.stringify(profile)):'')+extraQuery}, dispatchEvent:()=>{} },
    localStorage:{ getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v) },
    addEventListener:(k,fn)=>events.set(k,fn),dispatchEvent:e=>events.get(e.type)?.(e),
    parent,innerWidth:width,innerHeight:height,devicePixelRatio:2,URL,TextEncoder,Event,structuredClone,
    setInterval:()=>{},queueMicrotask,crypto:require('node:crypto'),performance:{now:()=>42},
  };
  globals.window=globals;
  vm.runInNewContext(service.preview.platforms,globals);
  return { api:globals.toy || globals.dy || globals.xhs.miniTool, messages,
    send:(cmd,data={},source=parent)=>events.get('message')({source,data:{__trial:1,cmd,...data}}) };
}

test('B 站容器、视频事件和存档在有数据时也可读取，撤回授权不修改记录',async()=>{
  const {api,send}=platformPreview('bilibili','immersive');
  assert.equal(await api.isSupport('onPlayerChange'),true);
  let count=0;
  const off=api.onPlayerChange(()=>count++);
  await api.setPlayerState({playing:true,position:3000});
  off();
  await api.setPlayerState({muted:true});
  assert.equal(count,2);
  assert.equal((await api.getPlayerState()).muted,true);
  await api.setContainerMode({immersive:false});
  assert.equal((await api.getContainerState()).safeArea.top,0);
  await api.setCloudStorage({score:'120',name:'local'});
  assert.equal((await api.getCloudStorage()).score,'120');
  assert.equal((await api.getCloudStorage(['name'])).score,undefined);
  await api.removeCloudStorage(['name']);
  assert.equal((await api.getCloudStorage()).name,undefined);
  await api.submitScore({score:120});
  await api.submitScore({score:10});
  assert.equal((await api.getMyRank()).score,120);
  await assert.rejects(api.submitScore({score:20000000}),/参数/);
  send('env',{denied:true,layout:'normal'},{});
  assert.equal((await api.getRankInfo()).total,1);
  send('env',{denied:true,layout:'normal'});
  await assert.rejects(api.setCloudStorage({score:'0'}),/未授权/);
  send('env',{layout:'normal'});
  assert.equal((await api.getCloudStorage()).score,'120');
});

test('小红书旧版按钮、半屏、回调模式、本地缓存和陀螺仪',async()=>{
  const {api,send}=platformPreview('xiaohongshu','legacy');
  assert.equal((await api.getWindowInfo()).menuButtons.back.width,32);
  send('env',{layout:'half'});
  assert.equal((await api.getWindowInfo()).menuButtons.capsule,null);
  await assert.rejects(api.share({type:'card'}),e=>e.errCode===15502);
  const seq=[];
  await new Promise((resolve,reject)=>{
    assert.equal(api.setStorage({key:'test',data:'abc',success:()=>seq.push('ok'),fail:reject,complete:()=>{seq.push('done');resolve();}}),undefined);
  });
  assert.deepEqual(seq,['ok','done']);
  assert.equal((await api.getStorage({key:'test'})).data,'abc');
  let y=0;
  api.onGyroscopeChange(m=>{y=m.y;});
  await api.startGyroscope();
  send('motion',{value:{y:2}});
  api.offGyroscopeChange();
  send('motion',{value:{y:4}});
  assert.equal(y,2);
});

test('小红书云记录分页、更新、删除、重复校验和离线反馈',async()=>{
  const {api,send}=platformPreview('xiaohongshu','capsule');
  const collection='stars';
  const {data}=await api.addCloudStorage({collection,items:[{content:{s:1}},{content:{s:2}}]});
  const id=data[0].id;
  const first=await api.queryCloudStorage({collection,limit:1});
  assert.equal(first.hasMore,true);
  assert.equal((await api.queryCloudStorage({collection,cursor:first.nextCursor})).items[0].content.s,2);
  await api.updateCloudStorage({collection,items:[{id,content:{s:8}}]});
  assert.equal((await api.queryCloudStorage({collection,ids:[id]})).items[0].content.s,8);
  await assert.rejects(api.removeCloudStorage({collection,ids:[id,id]}),e=>!!e.errCode);
  await api.removeCloudStorage({collection,ids:[id]});
  assert.equal((await api.queryCloudStorage({collection})).items.length,1);
  await api.submitScore({score:77});
  assert.equal((await api.getRankList()).data[0].score,77);
  send('env',{offline:true,layout:'capsule'});
  await assert.rejects(api.queryCloudStorage({collection}),e=>e.errCode===2001);
  await assert.rejects(api.getMyRank(),e=>e.errCode===2002);
});

test('手机单屏和五屏只读取所选游戏，停止后链接同时失效',async()=>{
  const p=service.preview,game={key:service.current(S).key,title:'测试'};
  await p.start();
  const single=p.mobileLink(S,game,'original',false), wall=p.mobileLink(S,game,'original',true);
  assert.equal(await (await fetch(single)).text(),HTML);
  assert.match(await (await fetch(wall)).text(),/ResizeObserver/);
  assert.equal((await fetch(new URL('probe.js',single))).status,404);
  p.mobile.delete(S);
  for (const url of [single,wall]) assert.equal((await fetch(url)).status,404);
});

test('Play 断网简化界面、第一方 SDK 和开放发布隔离规则',async()=>{
  const p=service.preview;
  await p.start();
  const url=p.base(service.current(S).key,'taptap');
  const shell=url.replace('/g/','/play/');
  for (const sdk of [0,1]) {
    const res=await fetch(shell+'?simple=1&frame=f&sdk='+sdk);
    assert.equal(res.status,200);
    assert.match(await res.text(),sdk?/mock-sdk/:/sandbox/);
  }
  assert.equal((await fetch(shell+'games/index-boot.json')).status,404);
  const res=await fetch(url+'index.html?play=sandbox&frame=f');
  assert.match(res.headers.get('content-security-policy'),/script-src/);
  assert.match(await res.text(),/xdPreview/);
});

test('Play 快速自检携带 quick 标记并保留检查范围，官方指南可读取',async()=>{
  assert.match((await service.playGuide(S)).text,/Test Play Guide/);
  await service.startQuality(S,true);
  await service.quality.get(service.current(S).key).promise;
  assert.equal(service.qualityState(service.current(S)).quick,true);
  assert.equal(calls().find(v=>v.args[0]==='quality').args.includes('--quick'),true);
});

test('B 站手机横屏只能沉浸，平板可使用普通布局，Web 不提供 App 容器能力',async()=>{
  const opts={width:844,height:390,device:'land'};
  const {api}=platformPreview('bilibili','normal',opts);
  const g=await api.getContainerState();
  assert.equal(g.immersive,true);
  assert.equal(g.orientation,'landscape');
  assert.deepEqual({...g.safeArea},{top:44,left:47,right:47,bottom:21});
  await assert.rejects(api.setContainerMode({immersive:false}),/横屏/);
  await assert.rejects(api.setContainerMode({orientation:'sideways'}),/invalid_param/);
  const pad=platformPreview('bilibili','normal',{...opts,device:'pad'}).api;
  assert.equal((await pad.getContainerState()).immersive,false);
  const web=platformPreview('bilibili','immersive',{...opts,device:'desktop'}).api;
  assert.equal(await web.isSupport('onContainerChange'),false);
  await assert.rejects(web.getContainerState(),/unsupported/);
  assert.throws(()=>web.onPlayerChange(()=>{}),/unsupported/);
});

test('小红书启动窗口区分系统安全区、按钮遮挡和侧滑手势，半屏使用窗口坐标',async()=>{
  const {api,send}=platformPreview('xiaohongshu','capsule');
  const full=await api.getWindowInfo();
  assert.equal(full.gestureArea.width,0);
  assert.equal(full.safeArea.top,47);
  assert.equal(full.menuButtons.capsule.top,53);
  assert.equal(full.menuButtons.share,null);
  send('env',{layout:'legacy'});
  assert.equal((await api.getWindowInfo()).gestureArea.width,20);
  assert.equal((await api.getLaunchOptions()).miniToolEnv.windowInfo.menuButtons.capsule.top,53);
  const half=await platformPreview('xiaohongshu','half',{height:473,screenHeight:844}).api.getWindowInfo();
  assert.equal(half.screenTop,371);
  assert.equal(half.safeArea.top,0);
  assert.equal(half.menuButtons.capsule,null);
  assert.equal(half.safeArea.bottom,439);
});

test('真机窗口回放保留小数坐标，只接收有效的几何字段，不修改存档和原有设备',async()=>{
  const b=await platformPreview('bilibili','immersive').api.getContainerState();
  b.safeArea.top=105.5;
  const replay=platformPreview('bilibili','immersive',{profile:b}).api;
  assert.equal((await replay.getContainerState()).safeArea.top,105.5);
  await assert.rejects(replay.setContainerMode({immersive:false}),/回放/);
  const red=await platformPreview('xiaohongshu','legacy').api.getWindowInfo();
  red.menuButtons.capsule=null;
  red.menuButtons.share.left-=0.75;
  red.menuButtons.share.right-=0.75;
  red.ignore='unrelated';
  const game=platformPreview('xiaohongshu','legacy',{profile:red}).api;
  const snap=(await game.getLaunchOptions()).miniToolEnv.windowInfo;
  assert.equal(snap.ignore,undefined);
  assert.equal(snap.menuButtons.share.left,345.25);
  snap.menuButtons.share.left=0;
  assert.equal((await game.getWindowInfo()).menuButtons.share.left,345.25);
  red.safeArea.right+=400;
  assert.throws(()=>platformPreview('xiaohongshu','legacy',{profile:red}),/矩形/);
  b.safeArea.left=-5;
  assert.throws(()=>platformPreview('bilibili','immersive',{profile:b}),/矩形/);
});

test('B 站本地预览只替换官方 SDK，保留项目文件和其他脚本',async()=>{
  const raw=HTML+'<script src="https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js?v=1"></script>';
  put('index.html',raw);
  const p=service.preview;
  await p.start();
  const url=p.base(service.current(S).key,'bilibili');
  const html=await (await fetch(url+'index.html?frame=test&device=land&layout=immersive')).text();
  assert.match(html,/platforms\.js/);
  assert.match(html,/device=land/);
  assert.doesNotMatch(html,/toy-sdk\.js/);
  assert.match(html,/game\.js/);
  assert.equal(fs.readFileSync(path.join(dir,'index.html'),'utf8'),raw);
});

test('Play 检查页使用试玩页的设备尺寸和实测演示边距，接手时释放右侧空间',()=>{
  const vm=require('node:vm');
  const src=['viewport.js','stage.js'].map(f=>fs.readFileSync(path.join(__dirname,'../..','game-publisher','ui',f),'utf8')).join('\n');
  const {safeFor,DEVICES}=vm.runInNewContext(src+'\n;({safeFor,DEVICES})',{addEventListener(){}});
  for(const [id,w,h,top,bottom,right] of [
    ['phone',390,844,99,110,60],['land',844,390,52,97,60],['small',320,568,72,76,60],
    ['tablet',768,1024,76,96,60],['wide',890,626,52,97,0],['fold',626,890,82,110,60],
    ['desktop',1280,800,52,76,0],['large',430,932,111,110,60]
  ]){
    const device=DEVICES.find(d=>d.id===id);
    assert.deepEqual([device.w,device.h],[w,h]);
    assert.deepEqual({...safeFor('ai',id)},{top,bottom,right});
    assert.equal(safeFor('human',id).right,0);
  }
});

test('Play 试玩沿用游戏的 WebGL 配置，只有自动检查才读回画布',()=>{
  function instrument(check) {
    const vm=require('node:vm');
    const timeouts=[], ticks=[], messages=[], events={};
    class Canvas {getContext(kind,options){return options;}}
    const base=Canvas.prototype.getContext;
    let now=0,next;
    const context={
      HTMLCanvasElement:Canvas,URL,document:{currentScript:{src:'http://localhost/probe.js?frame=x'+(check?'&check=1':'')},
        addEventListener:(name,fn)=>{events[name]=fn;}},
      addEventListener:(name,fn)=>{events[name]=fn;},requestAnimationFrame:fn=>{next=fn;},
      setTimeout:(fn,t)=>timeouts.push(t),setInterval:fn=>ticks.push(fn),console:{log(){},warn(){},error(){}},
      performance:{now:()=>now,getEntriesByType:()=>[]},parent:{postMessage:m=>messages.push(m)}
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/worker/probe.js'),'utf8'),context);
    for(let i=0;i<30;i++)context.console.log('log');
    events.securitypolicyviolation({effectiveDirective:'script-src-elem',blockedURI:'inline'});
    events.load();
    assert.equal(messages[0].type,'starting');
    assert.equal(messages.at(-2).data,'blocked · script-src-elem inline');
    assert.equal(messages.at(-1).type,'loaded');
    for (const t of [10,26,42,58,106])next(now=t);
    now=1000;
    for(const tick of ticks)tick();
    return {timeouts,canvas:new Canvas(),base,sample:messages.find(m=>m.type==='tick')};
  }
  const live=instrument(false);
  assert.equal(live.canvas.getContext,live.base);
  assert.equal(live.canvas.getContext('webgl2',{preserveDrawingBuffer:false}).preserveDrawingBuffer,false);
  assert.equal(live.timeouts.includes(2200),false);
  assert.equal(live.sample.p95,48);
  assert.equal(live.sample.slow,1);
  const check=instrument(true);
  assert.ok(check.timeouts.includes(2200));
  assert.equal(check.canvas.getContext('webgl').preserveDrawingBuffer,true);
  assert.equal(check.canvas.getContext('2d',{alpha:false}).alpha,false);
});

test('试玩性能记录取最近十个有效采样，与后续设备数据隔离',()=>{
  const vm=require('node:vm');
  const {snapshotOf}=vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/trial.js'),'utf8')+'\n;({snapshotOf})',{});
  const r={d:{name:'手机'},samples:[{fps:2,gap:500,slow:1}]};
  assert.equal(snapshotOf(r),null);
  for(let i=0;i<10;i++)r.samples.push({fps:60-i,gap:16+i,slow:0});
  const snap=snapshotOf(r);
  r.samples.pop();
  assert.deepEqual({...snap},{device:'手机',n:10,fps:55.5,gap:25,slow:0});
});

test('可直达 Play 示例试玩，参数冲突时保留当前项目',async()=>{
  const calls=[],posts=[],sent=[];
  const cindy={onHostMessage(){},send:m=>sent.push(m),taskView:async()=>({ok:true}),
    node:{request:async m=>{calls.push(m.method);return {ok:true,result:{ok:true,value:{title:'星星港',dir:'sample'}}};}}};
  const {tool}=require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8')+'\n;({tool})',{
    cindy,crypto:require('node:crypto'),BroadcastChannel:class{postMessage(m){posts.push(m);}},setTimeout(){}});
  const args={session_context:{session_id:S,workdir_is_local:true},preview:'taptap',sample:true};
  const run=overrides=>tool({tool:'open_workbench',callId:'test',args:{...args,...overrides}});
  await assert.rejects(run({dir:'elsewhere'}),/只能选一个/);
  await assert.rejects(run({preview:'other'}),/有效的试玩平台/);
  assert.deepEqual(calls,[]);
  const result=await run({});
  assert.equal(result.previewRequested,'taptap');
  assert.deepEqual(calls,['sample']);
  assert.equal(posts[0].session,S);
  assert.equal(posts[0].variant,'taptap');
  assert.equal(posts[0].type,'trial');
});

test('切换游戏后旧的试玩入口不能打包、上传或导出另一个游戏',async()=>{
  const first=service.current(S).key;
  service.useSample(S);
  await assert.rejects(service.build(S,'bilibili',first),code('STALE'));
  await assert.rejects(service.prepareAction(S,'bilibili','preview',first),code('STALE'));
  assert.throws(()=>service.exportPackage(S,'xiaohongshu',first),code('STALE'));
});

function cardHarness(platform,{poster,cloud,play}={}){
  const game={key:'a123456789012345',title:'标题<测试>'};
  const events=[],requests=[],confirms=[],posts=[];
  const state={game,platforms:[platform]};
  const cindy={
    onHostMessage(){},send:m=>{events.push(m);if(m.kind==='deposit_media')return {ok:true,url:'cindy-media://blobs/'+'a'.repeat(64)+'.webp'};},
    preview:async()=>({ok:true}),taskView:async()=>({ok:true}),
    confirm:async opts=>{confirms.push(opts);return cindy.answer;},
    node:{request:async ({method,params})=>{
      requests.push({method,params});
      const value=method==='phone'?{gameKey:game.key,url:'http://127.0.0.1/'}:
        method==='state'?state:method==='prepare'?{ticket:'single',confirm:{body:'确认'}}:
        method==='releasePoster'?poster:method==='platformStatus'?cloud:method==='playStatus'?play:{};
      return {ok:true,result:{ok:true,value}};
    }}
  };
  const {trialAction,tool,releaseFacts,platformBrief}=require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8')+'\n;({trialAction,tool,releaseFacts,platformBrief})',{
    cindy,URL,crypto:require('node:crypto'),BroadcastChannel:class{postMessage(m){posts.push(m);}},setTimeout(){}});
  const click=(actionId,mobilePageId='on-phone')=>trialAction({callId:'test',sessionId:S,clickId:'click-'+events.length,actionId,mobilePageId});
  const lastCard=()=>events.filter(e=>e.type==='card-update').at(-1).html;
  const release=cmd=>'release:'+game.key+':'+platform.id+':'+cmd;
  return {state,requests,events,confirms,posts,cindy,click,release,lastCard,tool,releaseFacts,platformBrief};
}

test('发布详情卡用现有封面与回执展示版本、预检、待上传改动和真实的设置记录',async()=>{
  const p={id:'bilibili',name:'B 站',tone:'done',headline:'已提交审核',workId:'toy-1',account:'创作者',
    consoleUrl:'https://example.test/dashboard',release:{workId:'toy-1',version:'1.2',changed:true},
    build:{verification:'passed'},stages:[{label:'适配',done:true},{label:'送审',done:true}],
    history:[{step:'提交审核',state:'done',at:'2026-12-31T12:00:00Z',message:'审核回执'}]};
  const h=cardHarness(p,{poster:{key:'cover',data:'data:image/webp;base64,YQ=='}});
  await h.click(h.release('show'));
  assert.match(h.lastCard(),/cindy-media:\/\/blobs\/a{64}\.webp/);
  for(const text of ['已提交审核','作品 toy-1','版本 1.2','官方工具预检通过','本地有未上传改动','发布设置与记录'])assert.ok(h.lastCard().includes(text),text);
  assert.doesNotMatch(h.lastCard(),/已上线|已公开|审核回执/);
  assert.equal(h.platformBrief(p,false,'#000000').text,'已提交审核');
  await h.click(h.release('settings'));
  assert.match(h.lastCard(),/审核回执/);
  assert.match(h.lastCard(),/https:\/\/example.test\/dashboard/);
  assert.doesNotMatch(h.lastCard(),/release:[^"]+:workbench/);
  assert.equal(h.events.filter(m=>m.kind==='deposit_media').length,1);
  await h.click(h.release('settings'));
  assert.doesNotMatch(h.lastCard(),/审核回执/);
  await h.click(h.release('settings'),null);
  for(const [action,destination] of [['workbench','publish'],['checkdetails','check'],['versionhistory','versions']]) {
    assert.ok(h.lastCard().includes(h.release(action)));
    await h.click(h.release(action),null);
    assert.ok(h.posts.some(m=>m.type==='releaseSettings'&&m.platform==='bilibili'&&m.gameKey===h.state.game.key&&m.destination===destination));
  }
  assert.equal(h.requests.some(r=>['run','prepare','settings'].includes(r.method)),false);
});

test('只有当前作品的云端回执能补充版本和作品链接',async()=>{
  const p={id:'douyin',name:'抖音小站',tone:'ready',headline:'已上传调试包',account:'创作者',workId:'task-1',
    stages:[{label:'适配',done:true},{label:'打开投稿页',done:false}]};
  const cloud={state:'ready',taskId:'task-1',current:{taskId:'task-1',version:'7',stage:'处理成功',publishStatus:'未投稿',url:'https://example.test/task/1'}};
  const h=cardHarness(p,{cloud});
  await h.click(h.release('show'));
  assert.ok(h.lastCard().includes(h.release('status')));
  await h.click(h.release('status'));
  assert.match(h.lastCard(),/版本 7/);
  assert.match(h.lastCard(),/data-ghost-copy-link="https:\/\/example.test\/task\/1"/);
  assert.match(h.lastCard(),/未投稿/);
  assert.doesNotMatch(h.lastCard(),/已上线|已公开/);
  const different=h.releaseFacts(p,{cloud:{...cloud,current:{...cloud.current,taskId:'another',version:'other'}}});
  assert.deepEqual(Array.from(different.meta),['任务 task-1']);
  assert.equal(different.link,'');
  await h.click(h.release('settings'),null);
  assert.match(h.lastCard(),/版本 7/);
  assert.match(h.lastCard(),/:douyin:workbench"/);
  assert.match(h.lastCard(),/:douyin:publish"/);
  assert.doesNotMatch(h.lastCard(),/data-ghost-action="trial:/);
  await h.click(h.release('settings'),null);
  assert.doesNotMatch(h.lastCard(),/:douyin:workbench"/);
  assert.match(h.lastCard(),/版本 7/);
  p.workId='task-2';
  await h.click(h.release('status'));
  assert.match(h.lastCard(),/任务 task-2/);
  assert.doesNotMatch(h.lastCard(),/任务 task-1|版本 7|example\.test|未投稿|:douyin:publish"|:douyin:style_check"/);
  assert.match(h.lastCard(),/:douyin:cloud"/);
});

test('发布卡显示 Play 快照短号，不复用其他作品的快照',()=>{
  const p={id:'taptap',workId:'g1',release:{workId:'g1',snapshot:'12345678abcdef123456'}};
  const h=cardHarness(p);
  assert.deepEqual(Array.from(h.releaseFacts(p).meta),['作品 g1','快照 12345678']);
  assert.deepEqual(Array.from(h.releaseFacts({...p,workId:'g2'}).meta),['作品 g2']);
});

test('Play 单平台查询复用已核实的线上进度和跟进状态，隐藏或改绑后不沿用旧状态',async()=>{
  const p={id:'taptap',name:'TapTap Play',tone:'ready',headline:'可以打包',workId:'g1'};
  const play={gameKey:'a123456789012345',bound:true,id:'g1',community:'fedcba98765432100000',live:'fedcba98765432100000',
    recommended:true,following:true,stage:'none',reviewAvailable:true,url:'https://example.test/g/g1'};
  const h=cardHarness(p,{play});
  const query=()=>h.tool({tool:'get_publish_status',callId:'test',args:{platform:'taptap',showCard:true,session_context:{session_id:S,workdir_is_local:true}}});
  await query();
  assert.equal(h.requests.filter(r=>r.method==='playStatus').length,1);
  for(const value of ['快照 fedcba98','已上线，在推荐里','社区版','更新评审','更新推荐版','data-ghost-live','data-ghost-progress="success,success,success"','data-ghost-copy-link="https://example.test/g/g1"'])assert.ok(h.lastCard().includes(value),value);
  assert.doesNotMatch(h.lastCard(),/送审 —| · none|线上 fedcba98|社区 fedcba98/);
  assert.match(h.lastCard(),/data-ghost-link="https:\/\/example\.test\/g\/g1"[^>]*>推荐版/);
  await h.click(h.release('settings'));
  assert.match(h.lastCard(),/已上线，在推荐里/);
  assert.equal(h.requests.filter(r=>r.method==='playStatus').length,1);
  Object.assign(play,{stage:'queued',position:3,active:true,following:false});
  await query();
  assert.match(h.lastCard(),/排队第 3 位/);
  assert.doesNotMatch(h.lastCard(),/已上线，在推荐里|data-ghost-live/);
  play.visibility='hidden';
  await query();
  assert.match(h.lastCard(),/已隐藏/);
  assert.doesNotMatch(h.lastCard(),/已上线，在推荐里|排队第 3 位|example\.test/);
  p.workId='g2';
  await query();
  assert.doesNotMatch(h.lastCard(),/已隐藏|fedcba98|example\.test|更新评审/);
  assert.equal(h.requests.some(r=>['run','prepare','playPrepare','playExecute'].includes(r.method)),false);
});

test('发布状态卡需显式请求，并区分 Play 快速自检、未完成和旧版本结果',async()=>{
  const p={id:'taptap',name:'TapTap Play',tone:'ready',headline:'可以打包',stages:[{label:'打包',done:false}]};
  const h=cardHarness(p);
  const session_context={session_id:S,workdir_is_local:true};
  const opts={tool:'get_publish_status',callId:'test'};
  await h.tool({...opts,args:{session_context}});
  assert.equal(h.events.some(e=>e.type==='card-update'),false);
  const readOnly=await h.tool({...opts,args:{showCard:true,session_context:{...session_context,workdir_is_read_only:true}}});
  assert.equal(readOnly.cardDisplayed,false);
  assert.equal(h.events.some(e=>e.type==='card-update'),false);
  h.state.prevCardIds=['older-trial'];
  const visible=await h.tool({...opts,args:{showCard:true,session_context}});
  assert.equal(visible.cardDisplayed,true);
  assert.equal(h.requests.filter(item=>item.method==='state'&&item.params.cardId==='test').length,1);
  assert.ok(h.events.some(item=>item.callId==='older-trial'&&item.supersededBy==='test'));
  assert.ok(h.lastCard().includes(h.release('show')));
  const quality={report:{browser:true,counts:{fix:0}},quick:true};
  h.state.quality=quality;
  await h.click(h.release('show'));
  assert.match(h.lastCard(),/快速自检完成/);
  h.state.quality={...quality,partial:true};
  await h.click(h.release('show'));
  assert.match(h.lastCard(),/本地自检未完成/);
  assert.doesNotMatch(h.lastCard(),/快速自检完成/);
  h.state.quality={...quality,stale:true};
  await h.click(h.release('show'));
  assert.match(h.lastCard(),/版本已变化，自检需重跑/);
  assert.doesNotMatch(h.lastCard(),/快速自检完成/);
});

test('手机试玩返回后可上传，原手机取消或拒绝确认不会执行，明确同意才运行',async()=>{
  const h=cardHarness({id:'taptap',name:'TapTap Play',next:{kind:'action',step:'publish',label:'公开发布'},headline:'已打包'});
  await h.click('trial:taptap');
  const id=h.release('publish');
  assert.ok(h.lastCard().includes(id));
  assert.ok(h.lastCard().includes('&lt;测试&gt;'));
  assert.equal(h.confirms.length,0);
  for(const answer of [{ok:true,confirmed:false},{ok:false,confirmed:true,errorCode:'UNAVAILABLE'}]){
    h.cindy.answer=answer;
    await h.click(id);
    assert.equal(h.confirms.at(-1).mobilePageId,'on-phone');
    assert.equal(h.requests.filter(r=>r.method==='run').length,0);
  }
  h.cindy.answer={ok:true,confirmed:true};
  await h.click(id);
  assert.equal(h.requests.filter(r=>r.method==='run').length,1);
  assert.equal(h.requests.find(r=>r.method==='prepare').params.gameKey,h.state.game.key);
});

test('旧手机按钮不会从 B 站预览变为提交审核，切换游戏后也不能上传',async()=>{
  const h=cardHarness({id:'bilibili',name:'B 站',next:{kind:'action',step:'submit',label:'提交审核'},headline:'预览已生成',url:'https://example.test/preview'});
  await h.click(h.release('preview'));
  assert.ok(h.lastCard().includes('打开预览'));
  assert.ok(h.lastCard().includes(h.release('submit')));
  const submit=h.release('submit');
  h.state.game={key:'b123456789012345',title:'另一个游戏'};
  await h.click(submit);
  assert.equal(h.events.at(-1).status,'rejected');
  assert.equal(h.requests.some(r=>r.method==='prepare'),false);
});

test('小红书的手机卡片仅在可直传时显示上传，导出 ZIP 不会触发上传',async()=>{
  const p={id:'xiaohongshu',name:'小红书',headline:'可以导出',next:{kind:'export',step:'export',label:'导出 ZIP'}};
  const h=cardHarness(p);
  await h.click('trial:xiaohongshu');
  assert.ok(h.lastCard().includes(h.release('export')));
  assert.ok(!h.lastCard().includes(h.release('upload')));
  await h.click(h.release('export'));
  assert.equal(h.requests.filter(r=>r.method==='export').length,1);
  assert.equal(h.requests.some(r=>r.method==='run'),false);
  p.alternate={kind:'action',step:'upload',label:'直接上传'};
  await h.click(h.release('refresh'));
  assert.ok(h.lastCard().includes(h.release('upload')));
});

test('版本页只读取当前快照有效的 Play 试玩链接', async()=>{
  await onTapTap();
  const live=await service.liveVersions(S);
  assert.equal(live.playtest.url,'https://play.taptap.com/p/demo');
  assert.ok(live.playtest.code);
  for(const opt of [{expiresAt:'2000-01-01'},{snapshot:'wrong'},{playUrl:'https://example.test/a'},{playUrl:'http://tap.dev/abc'}]){
    setMode({'taptap-play':opt});
    assert.equal((await service.liveVersions(S)).playtest,null);
  }
  assert.ok(calls().filter(c=>c.args[0]==='playtest').every(c=>c.args[1]==='show'));
  assert.deepEqual(writes(),[]);
});

test('未安装独立 Play 命令时可离线阅读内置指南', async()=>{
  install([]);
  const cli=require('../../game-publisher/platforms/taptap.cjs').find();
  const guide=await T.run(cli,['guide'],{timeoutMs:30000});
  assert.equal(guide.code,0);
  assert.match(guide.stdout,/TapTap Play/i);
  const vendor=path.join(__dirname,'../../game-publisher/vendor/playwright-core');if(fs.existsSync(vendor))assert.equal(typeof require(vendor).chromium.launch,'function');else{const deps=JSON.parse(fs.readFileSync(path.join(__dirname,'../../game-publisher/binary-dependencies.json'),'utf8'));assert.ok(deps.dependencies.some(d=>d.name==='playwright-core'&&d.assets.some(a=>a.files.some(f=>f.target==='vendor/playwright-core/index.js'))));}
});

test('Play 封面写入平台版本，拒绝错误图片和过期请求且不覆盖原件',()=>{
  const game=service.current(S),image='data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvV8LHEAcQERGIiP4HAA==';
  assert.throws(()=>service.applyPlayCover(S,'',image),code('STALE'));
  assert.throws(()=>service.applyPlayCover(S,game.key,image.slice(0,-8)),code('BAD_COVER'));
  assert.throws(()=>service.applyPlayCover(S,game.key,image),code('NO_CONFIG'));
  put('game.json','{"title":"demo"}');
  put('cover.webp','existing');
  assert.ok(service.applyPlayCover(S,game.key,image).saved);
  const plan=service.analyse(game,'taptap');
  assert.equal(JSON.parse(plan.files.get('game.json')).cover,'studio-cover.webp');
  assert.equal(plan.files.get('studio-cover.webp').toString('base64'),image.split(',')[1]);
  assert.equal(fs.readFileSync(path.join(dir,'game.json'),'utf8'),'{"title":"demo"}');
  assert.equal(plan.files.get('cover.webp').toString(),'existing');
  assert.equal(fs.existsSync(path.join(dir,'studio-cover.webp')),false);
  const {coverThumb}=service.view(game,require('../../game-publisher/platforms/taptap.cjs'));
  assert.equal(service.thumbImage(S,coverThumb).image,image);
  assert.equal(service.ownCover(game),null);
  assert.throws(()=>service.thumbImage(S,coverThumb+'-old'),code('STALE'));
  assert.throws(()=>service.thumbImage(S,coverThumb.replace(game.key,'other')),code('STALE'));
});

test('Play 允许非推荐尺寸的项目封面，单独限制 300 KiB',()=>{
  makePlay();
  const issues=()=>{
    service.forget(service.current(S),'taptap');
    return service.check(S,'taptap').issues.filter(i=>i.id.startsWith('cover'));
  };
  const meta=JSON.parse(fs.readFileSync(path.join(dir,'game.json'),'utf8'));
  put('game.json',JSON.stringify({...meta,cover:'small.png'}));
  put('small.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
  assert.deepEqual(issues(),[]);
  put('game.json',JSON.stringify(meta));
  put('cover.webp',Buffer.alloc(300*1024));
  assert.deepEqual(issues(),[]);
  put('cover.webp',Buffer.alloc(300*1024+1));
  assert.ok(issues().some(i=>i.id==='cover-size'&&i.detail.includes('300 KiB')));
  fs.unlinkSync(path.join(dir,'cover.webp'));
  assert.ok(issues().some(i=>i.id==='cover'&&i.detail.includes('建议')));
});

test('窗口说明把模拟尺寸、桌面 Web 与参数回放分开',()=>{
  const source=['viewport.js','trial.js'].map(f=>fs.readFileSync(path.join(__dirname,'../../game-publisher/ui',f),'utf8')).join('\n');
  const {g,note}=require('node:vm').runInNewContext(source+'\n;({g:trialViewport,note:viewportNote})',{});
  const toy={geo:g.bilibili('phone',390,666,'normal',844),layout:'normal'};
  assert.match(note(false,toy),/估算 44 px/);
  assert.doesNotMatch(note(false,{...toy,profile:true}),/44|估算/);
  assert.match(note(false,{geo:g.bilibili('desktop',1200,800,'normal')}),/Web/);
  const red={geo:g.xhs('phone',390,844,'capsule',844,3),layout:'capsule'};
  assert.match(note(true,red),/胶囊估算 90 × 34/);
  assert.doesNotMatch(note(true,{...red,profile:true}),/胶囊估算/);
  assert.match(note(true,{...red,layout:'half',ratio:63}),/63%/);
});

test('试玩指南由 Markdown 标题拆章，段落、代码块和子标题保持各自内容',()=>{
  const vm=require('node:vm');
  const src=fs.readFileSync(path.join(__dirname,'../..','game-publisher','ui','guide.js'),'utf8');
  const chapters=vm.runInNewContext(src+'\nguideChapters');
  const data=chapters('# Play\r\n**第一屏**\n\n说明\n## 开玩\n```js\n# 代码里的标题\n```\n### 重试\n再试');
  assert.equal(data.length,3);
  assert.equal(data[0].title,'Play');
  assert.equal(data[0].body,'**第一屏**\n\n说明');
  assert.match(data[1].body,/# 代码里的标题/);
  assert.equal(data[2].title,'重试');
});

test('相同设备下 B 站沉浸与小红书胶囊避让依据不同，独立按钮另算侧滑区',async()=>{
  const b=await platformPreview('bilibili','immersive').api.getContainerState();
  const x=await platformPreview('xiaohongshu','capsule').api.getWindowInfo();
  assert.equal(b.safeArea.top,100);
  assert.equal(x.safeArea.top,47);
  assert.equal(x.menuButtons.capsule.bottom,87);
  assert.equal(x.menuButtons.back,null);
  assert.equal(x.gestureArea.width,0);
  const legacy=await platformPreview('xiaohongshu','legacy').api.getWindowInfo();
  assert.ok(legacy.menuButtons.share.width>0 && legacy.menuButtons.back.width>0 && legacy.menuButtons.me.width>0);
  assert.ok(legacy.gestureArea.width>0);
});

test('刷新 Play 时只转发当前游戏遥测并通知界面丢弃旧帧率',()=>{
  const vm=require('node:vm');
  const src=fs.readFileSync(path.join(__dirname,'../..','game-publisher','worker','feed.cjs'),'utf8');
  const listeners=[],messages=[];
  let changed,current=null;
  const context={document:{body:{}},addEventListener:(type,fn)=>listeners.push(fn),
    MutationObserver:class{constructor(fn){changed=fn}observe(){}},
    parent:{postMessage:m=>messages.push(m)},window:{xdWorkbench:{frame:()=>current}}};
  const relay=vm.runInNewContext(src.slice(src.indexOf('function relay('),src.indexOf('function parse('))+'\nrelay',context);
  const first={contentWindow:{}},second={contentWindow:{}};
  current=first;
  relay('preview',null,true);
  const tick=(from,fps)=>listeners.forEach(fn=>fn({source:from.contentWindow,data:{__gamePublisher:1,type:'tick',fps}}));
  tick(first,60);
  current=second;changed();changed();
  tick(first,55);tick(second,48);
  assert.deepEqual(messages.filter(m=>m.type==='tick').map(m=>m.fps),[60,48]);
  assert.equal(messages.filter(m=>m.type==='switchFrame').length,2);
});

test('发布素材按作品、平台和用途隔离，不进入游戏包或工作台缩略图',()=>{
  const game=service.current(S);
  const before=service.variantFiles(game,'bilibili');
  const base={gameKey:game.key,platform:'bilibili'};
  const jpeg=tag=>'data:image/jpeg;base64,'+Buffer.concat([Buffer.from([255,216]),Buffer.alloc(34,tag),Buffer.from([255,217])]).toString('base64');
  service.materials(S,{...base,kind:'cover',image:jpeg(1)});
  service.materials(S,{...base,kind:'icon',image:jpeg(2)});
  const red={...base,platform:'xiaohongshu'};
  assert.deepEqual(service.materials(S,red),{cover:null,icon:null});
  service.materials(S,{...red,kind:'cover',image:jpeg(3)});
  assert.deepEqual(service.materials(S,base),{cover:jpeg(1),icon:jpeg(2)});
  assert.deepEqual(service.materials(S,red),{cover:jpeg(3),icon:null});
  assert.deepEqual(service.variantFiles(game,'bilibili'),before);
  assert.equal(fs.existsSync(service.thumbFile(game.key)),false);
  service.materials(S,{...red,reveal:true});
  assert.equal(fs.readFileSync(opened.at(-1)).toString('base64'),jpeg(3).split(',')[1]);
  for(const patch of [{kind:'../cover'},{gameKey:'old'},{platform:'taptap'},{image:'invalid'}]){
    assert.throws(()=>service.materials(S,{...base,kind:'icon',image:jpeg(4),...patch}));
  }
  assert.equal(service.materials(S,base).icon,jpeg(2));
});
test('小红书权限提示只列出当前版本命中的接口并区分公开榜与好友榜',()=>{
  const game=service.current(S);
  put('game.js','xhs.miniTool.getLocation();xhs.miniTool.getRankList();xhs.miniTool.getImRankList();');
  put('unused.txt','saveImageToPhotosAlbum');
  const data=service.xhsCapabilities(S,game.key);
  assert.deepEqual(data.hits.map(hit=>hit.title),['定位','公开排行榜','好友榜']);
  assert.ok(data.hits.every(hit=>hit.file==='game.js'));
  assert.throws(()=>service.xhsCapabilities(S,'stale'));
});
test('图片裁剪保留原图比例并分别适配横封面、竖封面与图标',()=>{
  const vm=require('node:vm');
  const {centerCrop,channelArt}=vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/materials.js'),'utf8')+'\n;({centerCrop,channelArt})',{});
  assert.deepEqual([...centerCrop(400,800,...channelArt.bilibili.cover,100)],[0,500,400,300]);
  assert.deepEqual([...centerCrop(800,400,...channelArt.xiaohongshu.cover,0)],[0,0,300,400]);
  assert.deepEqual([...centerCrop(800,400,...channelArt.bilibili.icon)],[200,0,400,400]);
});

test('Toy 发布页手机预览的游戏区域避开互动栏，边看边玩保留屏幕方向',async()=>{
  const geometry=require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/viewport.js'),'utf8')+';trialViewport');
  for(const [layout,top,height] of [['normal',100,666],['immersive',0,844],['video',314,452]]){
    const frame=geometry.toyFrame('phone',390,844,layout);
    assert.equal(frame.top,top);
    assert.equal(frame.height,height);
    if(layout!=='video'){
      assert.equal(frame.toolsTop+frame.top,55);
      if(layout==='normal')assert.ok(frame.toolsTop+32<=0);
    }
    assert.equal(frame.top+frame.height+frame.bar,844);
    const info=await platformPreview('bilibili',layout,{height,screenHeight:844}).api.getContainerState();
    assert.equal(info.viewport.height,height);
    assert.equal(info.safeArea.top,layout==='immersive'?100:0);
    assert.equal(info.safeArea.bottom,layout==='immersive'?34:0);
    assert.equal(frame.bar,layout==='immersive'?0:78);
  }
  const height=geometry.windowHeight('bilibili','small',320,568,'video');
  assert.equal(height,276);
  const info=await platformPreview('bilibili','video',{device:'small',height,width:320,screenHeight:568}).api.getContainerState();
  assert.equal(info.orientation,'portrait');
  assert.equal(info.immersive,false);
  assert.equal(geometry.resolveLayout('bilibili','land',844,390,'video'),'immersive');
  assert.equal(geometry.resolveLayout('bilibili','tablet',768,1024,'video'),'normal');
  assert.equal(geometry.windowHeight('taptap','phone',390,844,'normal'),844);
});

test('小红书创作预览切换半屏，窗口与拖杆共用可见区域，启动快照保留原值',async()=>{
  const geometry=require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/viewport.js'),'utf8')+';trialViewport');
  const height=geometry.windowHeight('xiaohongshu','phone',390,844,'half',75);
  assert.equal(height,633);
  const {api,send}=platformPreview('xiaohongshu','half',{height,screenHeight:844});
  const half=await api.getWindowInfo();
  assert.equal(half.screenTop,211);
  assert.equal(Object.values(half.menuButtons).every(x=>x===null),true);
  send('env',{layout:'creator'});
  const full=await api.getWindowInfo();
  assert.equal(full.menuButtons.back.left,8);
  assert.equal(full.menuButtons.share.top,50);
  assert.equal(full.menuButtons.share.left,310);
  assert.equal(full.menuButtons.me,null);
  assert.equal((await api.getLaunchOptions()).miniToolEnv.windowInfo.menuButtons.capsule,null);
});

test('小红书性能预算与硬上限分开，文本和编码按解压后内容计算',()=>{
  const {measure}=require('../../game-publisher/worker/diagnostics.cjs');
  const red=require('../../game-publisher/platforms/xiaohongshu.cjs'),mb=1024*1024;
  assert.deepEqual(red.packageChecks({bytes:2*mb}),[]);
  assert.equal(red.packageChecks({bytes:2*mb+1})[0].level,'warn');
  assert.equal(red.packageChecks({bytes:10*mb})[0].level,'warn');
  assert.equal(red.packageChecks({bytes:10*mb+1})[0].level,'error');
  const data=Buffer.alloc(102401,33).toString('base64');
  const files=new Map([['index.html',Buffer.from('<script src="a.js"></script>')],['a.js',Buffer.from('const s="'+data+'";'+' '.repeat(2*mb))],['z.json',Buffer.alloc(3*mb,32)]]);
  const issues=[],metrics=measure(files,'xiaohongshu',issues);
  assert.equal(metrics.base64,102401);
  assert.equal(metrics.first,files.get('index.html').length+files.get('a.js').length);
  assert.deepEqual(issues.map(i=>i.id),['parse-file','parse-total','embedded']);
  assert.ok(issues.every(i=>i.level==='warn'));
  const others=[];measure(files,'bilibili',others);assert.deepEqual(others,[]);
});

test('小红书预检和直传资格分别计算，变更后失效，记录仍对应旧包',async()=>{
  setMode({redminitool:{dry:true}});
  const view=()=>service.view(service.current(S),service.platform('xiaohongshu'));
  await service.build(S,'xiaohongshu');
  const before=view();
  assert.equal(before.build.verification,'passed');
  assert.equal(before.next.kind,'red');
  assert.equal(before.alternate.kind,'export');
  assert.equal(before.build.direct,false);
  service.exportPackage(S,'xiaohongshu');
  assert.equal(view().history[0].current,true);
  assert.equal(view().history[0].digest,before.digest);
  put('game.js','xhs.miniTool.chooseImage(); navigator.mediaDevices.getUserMedia({audio:true,video:true})');
  service.forget(service.current(S),'xiaohongshu');
  assert.equal(view().build,null);
  assert.equal(view().history[0].current,false);
  assert.notEqual(view().digest,before.digest);
  assert.deepEqual(view().metrics.hits.map(h=>h.title),['相机','麦克风','系统相册']);
  assert.equal(writes().length,0);
});

test('小红书工具没有执行预检时不能标为通过，编辑中的检查读取实际平台文件',async()=>{
  await service.build(S,'xiaohongshu');
  const view=()=>service.view(service.current(S),service.platform('xiaohongshu'));
  assert.equal(view().build.verification,'unconfirmed');
  const work=service.startEdit(S,'xiaohongshu').dir;
  fs.writeFileSync(path.join(work,'game.js'),'xhs.miniTool.getUserProfile()');
  service.forget(service.current(S),'xiaohongshu');
  assert.equal(view().build,null);
  assert.equal(view().metrics.hits[0].title,'头像与昵称');
  assert.equal(service.check(S,'xiaohongshu').unsaved,true);
});

test('Toy 无法确认可见范围时停止上传，不向工作台回传外部地址中的查询参数',async()=>{
  put('game.js','fetch("https://assets.example.test/a?key=private")');
  setMode({toy:{hideVisibility:true}});
  await service.build(S,'bilibili');
  const view=service.view(service.current(S),service.platform('bilibili'));
  assert.deepEqual(view.metrics.hosts,['assets.example.test']);
  await assert.rejects(service.prepareAction(S,'bilibili','preview'),code('VISIBILITY'));
  assert.equal(writes().length,0);
});

test('TapTap 官方检查与当前目录绑定，阻断项也在多屏自检返回',async()=>{
  makePlay();
  setMode({'taptap-play':{block:true}});
  await service.build(S,'taptap');
  const target=()=>service.view(service.current(S),service.platform('taptap'));
  assert.equal(target().build.verification,'failed');
  assert.ok(service.check(S,'taptap').issues.some(i=>i.id==='official'&&i.level==='error'));
  setMode();await service.build(S,'taptap');
  assert.equal(target().build.verification,'passed');
  assert.ok(!service.check(S,'taptap').issues.some(i=>i.id==='official'));
});

test('多屏实测识别 Toy 沉浸安全区和小红书胶囊遮挡，半屏不误用全屏按钮',()=>{
  const g=require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/viewport.js'),'utf8')+';trialViewport');
  const controls=[{left:300,top:58,right:343,bottom:84},{left:180,top:817,right:260,bottom:838}];
  assert.deepEqual([...g.overlaps('bilibili',g.bilibili('phone',390,844,'immersive'),controls)],['顶部安全区','底部手势区']);
  assert.deepEqual([...g.overlaps('bilibili',g.bilibili('phone',390,666,'normal',844),controls)],[]);
  assert.deepEqual([...g.overlaps('xiaohongshu',g.xhs('phone',390,844,'capsule',844,2),controls)],['底部手势区','胶囊']);
  assert.deepEqual([...g.overlaps('xiaohongshu',g.xhs('phone',390,633,'half',844,2),controls)],[]);
});

test('Toy 本地导出只写当前版本，不需账号、不会上传、不会把导出当成审核或预览',async()=>{
  install([]);
  const game=service.current(S),view=()=>service.view(game,service.platform('bilibili'));
  const before=view(),file=service.exportPackage(S,'bilibili',game.key,before.digest);
  assert.ok(fs.statSync(file.file).size===file.bytes&&file.bytes>0);
  assert.equal(view().history[0].step,'导出 ZIP');
  assert.equal(view().history[0].digest,before.digest);
  assert.equal(view().history[0].current,false);
  assert.equal(view().build,null);
  assert.equal(calls().length,0);
  put('game.js','console.log(2)');
  assert.throws(()=>service.exportPackage(S,'bilibili',game.key,before.digest),code('STALE'));
  assert.equal(view().history.length,1);
});

test('B 站和小红书检查识别 TapTap 协议与安全区适配，startEdit 和 adapt 提示附带平台适配要点',()=>{
  put('game.js','parent.postMessage({__g:1,type:"ready"},"*");addEventListener("message",e=>{if(e.data?.__h)start();});');
  const biliBefore=service.check(S,'bilibili').issues.map(i=>i.id);
  const xhsBefore=service.check(S,'xiaohongshu').issues.map(i=>i.id);
  assert.ok(biliBefore.includes('play-host')&&biliBefore.includes('bili-safe-area'));
  assert.ok(xhsBefore.includes('play-host')&&xhsBefore.includes('xhs-safe-area'));
  const editBili=service.startEdit(S,'bilibili');
  assert.ok(Array.isArray(editBili.guide)&&editBili.guide.some(g=>g.includes('getContainerState')));
  fs.writeFileSync(path.join(editBili.dir,'game.js'),'window.toy?.getContainerState?.();');
  service.saveEdit(S,'bilibili');
  const biliAfter=service.check(S,'bilibili').issues.map(i=>i.id);
  assert.ok(!biliAfter.includes('play-host')&&!biliAfter.includes('bili-safe-area'));
  const editXhs=service.startEdit(S,'xiaohongshu');
  assert.ok(Array.isArray(editXhs.guide)&&editXhs.guide.some(g=>g.includes('getWindowInfo')));
  fs.writeFileSync(path.join(editXhs.dir,'game.js'),'window.xhs?.miniTool?.getWindowInfo?.();');
  service.saveEdit(S,'xiaohongshu');
  const xhsAfter=service.check(S,'xiaohongshu').issues.map(i=>i.id);
  assert.ok(!xhsAfter.includes('play-host')&&!xhsAfter.includes('xhs-safe-area'));
  const promptText=service.prompt(S,'bilibili','adapt');
  assert.match(promptText,/publish-web-game/);
  assert.match(promptText,/适配到B 站平台/);
  assert.match(promptText,/getContainerState/);
  assert.match(promptText,/只改平台版本，不要动原来的游戏文件/);
});

test('会话内 publishSession 支持三端直接打包、上传预览、提审、发布与小红书自动降级导出',async()=>{
  install(['toy','taptap-play','redminitool']);
  makePlay();
  // 1. B 站：自动打包 + preview + submit
  const biliPreview=await service.publishSession(S,{platform:'bilibili',title:'云轨测试',visibility:'link-only'});
  assert.equal(biliPreview.ok,true);
  assert.equal(biliPreview.step,'preview');
  assert.match(biliPreview.url,/^https:\/\//);
  const biliSubmit=await service.publishSession(S,{platform:'bilibili'});
  assert.equal(biliSubmit.ok,true);
  assert.equal(biliSubmit.step,'submit');
  assert.ok(biliSubmit.workId);
  // 2. TapTap Play：自动打包 + publish
  const playPub=await service.publishSession(S,{platform:'taptap'});
  assert.equal(playPub.ok,true);
  assert.equal(playPub.step,'publish');
  assert.match(playPub.url,/^https:\/\//);
  // 3. 小红书：未开放直传时自动导出合规 ZIP
  const xhsExport=await service.publishSession(S,{platform:'xiaohongshu'});
  assert.equal(xhsExport.ok,true);
  assert.equal(xhsExport.mode,'export');
  assert.ok(fs.existsSync(xhsExport.file));
  // 4. 小红书：开放直传（已登录且 dry-run 通过）时直接 upload
  setMode({redminitool:{loggedIn:true,dry:true,upload:true}});
  put('game.js','window.xhs?.miniTool?.getWindowInfo?.();console.log(9);');
  const xhsUpload=await service.publishSession(S,{platform:'xiaohongshu'});
  assert.equal(xhsUpload.ok,true);
  assert.equal(xhsUpload.mode,'upload');
  assert.equal(xhsUpload.step,'upload');
  assert.equal(xhsUpload.fileId,'xhs-pkg-1');
  assert.match(xhsUpload.url,/^https:\/\//);
});

test('小红书从 APPDATA/npm 查找 redminitool、按项目目录传 cwd、准确区分未开启托管与未登录并在开启后自动直传',async()=>{
  const prevAppData=process.env.APPDATA;
  const appData=path.join(root,'custom-appdata-'+count);
  const npmDir=path.join(appData,'npm');
  fs.mkdirSync(npmDir,{recursive:true});
  try{
    if(process.platform==='win32'){
      install([]);
      fs.writeFileSync(path.join(npmDir,'redminitool.js'),`process.argv.splice(2, 0, "redminitool"); require(${JSON.stringify(path.join(__dirname,'fake-cli.cjs'))});`);
      fs.writeFileSync(path.join(npmDir,'redminitool.cmd'),`@"%~dp0\\node.exe" "%~dp0\\redminitool.js" %*\r\n`);
      process.env.APPDATA=appData;
      const found=service.platform('xiaohongshu').find();
      assert.ok(found&&found.path.endsWith('redminitool.js'));
    }else{
      install(['redminitool']);
    }
    const gameDir=service.current(S).dir;
    // 1. 项目未开启 Agent 托管（真实 CAPABILITY_DISABLED JSON）：识别为 agent-management-off，不误报“暂未开放”
    setMode({redminitool:{disabled:true}});
    const offRes=await service.publishSession(S,{platform:'xiaohongshu'});
    assert.equal(offRes.ok,true);
    assert.equal(offRes.mode,'export');
    assert.equal(offRes.reason,'agent-management-off');
    assert.equal(offRes.toolInstalled,true);
    assert.equal(offRes.agentManagement,'off');
    assert.match(offRes.message,/agent-management on/);
    assert.doesNotMatch(offRes.message,/暂未开放/);
    const offCalls=calls().filter(c=>c.name==='redminitool');
    assert.ok(offCalls.length>=2&&offCalls.every(c=>c.cwd===gameDir));
    // 2. 开启托管但未登录：识别为 not-logged-in
    setMode({redminitool:{loggedIn:false,dry:true}});
    const noLogin=await service.publishSession(S,{platform:'xiaohongshu'});
    assert.equal(noLogin.mode,'export');
    assert.equal(noLogin.reason,'not-logged-in');
    assert.equal(noLogin.agentManagement,'on');
    assert.match(noLogin.message,/redminitool login/);
    // 3. 登录完成后，即使游戏文件未改动也能自动重检并直接 CLI 上传，且 upload 带项目 cwd
    setMode({redminitool:{loggedIn:true,dry:true,upload:true}});
    const uploaded=await service.publishSession(S,{platform:'xiaohongshu'});
    assert.equal(uploaded.ok,true);
    assert.equal(uploaded.mode,'upload');
    assert.equal(uploaded.step,'upload');
    assert.equal(uploaded.fileId,'xhs-pkg-1');
    const uploadCall=calls().filter(c=>c.name==='redminitool'&&c.args[0]==='upload'&&c.args.includes('--yes')).at(-1);
    assert.equal(uploadCall.cwd,gameDir);
    // 4. 登录态 unavailable 不会被误判为已登录
    setMode({redminitool:{unavailable:true}});
    const unavail=await service.status('xiaohongshu',true,gameDir);
    assert.equal(unavail.loggedIn,null);
    assert.equal(unavail.agentManagement,'on');
    // 5. Windows fchmod 错误明确识别为 cli-windows-fchmod，自动导出 ZIP 且不误报预检警告
    setMode({redminitool:{fchmod:true}});
    put('game.js','window.xhs?.miniTool?.getWindowInfo?.();console.log(10);');
    const fchmodRes=await service.publishSession(S,{platform:'xiaohongshu'});
    assert.equal(fchmodRes.ok,true);
    assert.equal(fchmodRes.mode,'export');
    assert.equal(fchmodRes.reason,'cli-windows-fchmod');
    assert.match(fchmodRes.message,/fchmod/);
  }finally{
    process.env.APPDATA=prevAppData;
  }
});

test('B 站 TOY_AUTH_DENIED 识别为白名单未开通并阻断上传，指向官方申请入口',async()=>{
  install(['toy']);
  setMode({toy:{denied:true}});
  const game=service.current(S);
  const st=await service.status('bilibili',true,game.dir);
  assert.equal(st.loggedIn,false);
  assert.ok(st.blocked&&st.blocked.url==='https://www.bilibili.com/toy/intro');
  const v=service.view(game,service.platform('bilibili'));
  assert.equal(v.headline,'账号还没开通');
  assert.equal(v.next.kind,'link');
  assert.equal(v.next.url,'https://www.bilibili.com/toy/intro');
  await service.build(S,'bilibili');
  await assert.rejects(service.prepareAction(S,'bilibili','preview'),code('BLOCKED'));
});

test('抖音小站静态检查识别 TapTap 协议、安全区与文本输入，隔离适配不动原版且导包不需登录',async()=>{
  install([]);
  put('index.html',HTML+'<input type="text" id="name">');
  put('game.js','parent.postMessage({__g:1,type:"ready"},"*");addEventListener("message",e=>{if(e.data?.__h)start();});');
  const before=service.check(S,'douyin').issues.map(i=>i.id);
  assert.ok(before.includes('play-host')&&before.includes('dy-safe-area')&&before.includes('dy-input'));
  const edit=service.startEdit(S,'douyin');
  assert.ok(Array.isArray(edit.guide)&&edit.guide.some(g=>g.includes('watchSafeArea')));
  fs.writeFileSync(path.join(edit.dir,'index.html'),HTML);
  fs.writeFileSync(path.join(edit.dir,'game.js'),'window.dy?.watchSafeArea?.(()=>{});');
  service.saveEdit(S,'douyin');
  const after=service.check(S,'douyin').issues.map(i=>i.id);
  assert.ok(!after.includes('play-host')&&!after.includes('dy-safe-area')&&!after.includes('dy-input'));
  assert.match(fs.readFileSync(path.join(dir,'index.html'),'utf8'),/<input/);
  const exported=await service.publishSession(S,{platform:'douyin',exportOnly:true});
  assert.equal(exported.ok,true);
  assert.equal(exported.mode,'export');
  assert.ok(fs.statSync(exported.file).size===exported.bytes&&exported.bytes>0);
  assert.equal(exported.consoleUrl,'https://creator.douyin.com/doubridge');
  assert.equal(calls().length,0);
});

test('抖音小站 dy.* Mock SDK 支持 Feed/详情双场景切换、云存档 500 KB 上限、安全区遮挡检测与 9:16 封面裁剪',async()=>{
  const {api,send,messages}=platformPreview('douyin','feed',{width:390,height:844});
  const lifecycles=[];
  api.onLifecycleChange(e=>lifecycles.push(e));
  assert.equal(lifecycles[0].type,'init');
  assert.equal(lifecycles[0].scene,'feed');
  const done=api.deferFeedReady();
  done();
  assert.ok(messages.some(m=>m.type==='ready'));
  let safeSnap=null;
  const sub=api.watchSafeArea(s=>{safeSnap=s;});
  assert.ok(safeSnap&&safeSnap.safeArea.top>40&&safeSnap.safeArea.right<390);
  api.enterDetail();
  assert.equal(lifecycles.at(-1).scene,'detail');
  assert.ok(messages.some(m=>m.type==='layout'&&m.data.layout==='detail'));
  assert.ok(safeSnap.safeArea.right>390*0.8);
  sub.unsubscribe();
  send('background',{on:true});
  assert.equal(lifecycles.at(-1).type,'hide');
  assert.equal((await api.loadArchive()).exist,false);
  assert.equal((await api.saveArchive('{"score":99}')).ok,true);
  const loaded=await api.loadArchive();
  assert.equal(loaded.ok,true);
  assert.equal(loaded.code,0);
  assert.equal(loaded.exist,true);
  assert.equal(loaded.archive,'{"score":99}');
  assert.equal(typeof loaded.updateTime,'number');
  assert.equal(loaded.logid,'local-mock');
  assert.equal((await api.saveArchive('x'.repeat(501*1024))).ok,false);
  send('env',{layout:'detail',denied:false,offline:true});
  assert.equal((await api.loadArchive()).ok,false);

  const vm=require('node:vm');
  const g=vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/viewport.js'),'utf8')+';trialViewport');
  const controls=[{left:340,top:420,right:382,bottom:460}];
  assert.ok(g.overlaps('douyin',g.douyin('phone',390,844,'feed'),controls).includes('右侧安全区'));
  assert.ok(g.overlaps('douyin',g.douyin('phone',390,844,'detail'),controls).includes('右侧左滑避让区'));
  const {centerCrop,channelArt}=vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/materials.js'),'utf8')+'\n;({centerCrop,channelArt})',{});
  assert.deepEqual([...channelArt.douyin.cover],[1080,1920]);
  assert.deepEqual([...centerCrop(1600,900,...channelArt.douyin.cover,50)],[546.875,0,506.25,900]);
});

test('抖音小站 CLI 状态机：40380 白名单未开通与未登录自动降级导出，开通后 check -> upload（带封面与 state.json）-> publish（兼容退出码 7）',async()=>{
  install([]);
  const noCli=await service.publishSession(S,{platform:'douyin'});
  assert.equal(noCli.ok,true);
  assert.equal(noCli.mode,'export');
  assert.equal(noCli.reason,'no-tool');

  install(['douyin-interact-bridge-cli']);
  setMode({'douyin-interact-bridge-cli':{denied:true}});
  const denied=await service.publishSession(S,{platform:'douyin',step:'upload'});
  assert.equal(denied.ok,true);
  assert.equal(denied.mode,'export');
  assert.equal(denied.reason,'not-whitelisted');
  assert.match(denied.applyUrl,/wj\.toutiao\.com/);
  const blockedView=service.view(service.current(S),service.platform('douyin'));
  assert.equal(blockedView.applyLink.url,'https://wj.toutiao.com/q/v2/7714997696545046591/tq44Q4V1/414b/#/');
  assert.match(blockedView.detail||'',/40380|已导出/);
  assert.notEqual(blockedView.next?.kind,'link');
  await assert.rejects(service.publishSession(S,{platform:'douyin',step:'publish'}),code('BLOCKED'));

  setMode({'douyin-interact-bridge-cli':{anonymous:true}});
  const noLogin=await service.publishSession(S,{platform:'douyin'});
  assert.equal(noLogin.ok,true);
  assert.equal(noLogin.mode,'export');
  assert.equal(noLogin.reason,'not-logged-in');

  setMode({'douyin-interact-bridge-cli':{publishCode:7,taskId:'dy-task-88'}});
  const jpg='data:image/jpeg;base64,'+Buffer.from([0xff,0xd8,0xff,0xe0,0,16,74,70,73,70,0,1,1,0,0,1,0,1,0,0,0xff,0xd9]).toString('base64');
  service.materials(S,{gameKey:service.current(S).key,platform:'douyin',kind:'cover',image:jpg});

  const up=await service.publishSession(S,{platform:'douyin',title:'抖音测试作品'});
  assert.equal(up.ok,true);
  assert.equal(up.mode,'upload');
  assert.equal(up.step,'upload');
  assert.equal(up.workId,'dy-task-88');
  assert.match(up.url,/^https:\/\/creator\.douyin\.com/);
  const uploadCall=calls().filter(c=>c.name==='douyin-interact-bridge-cli'&&c.args[0]==='upload').at(-1);
  assert.ok(uploadCall.args.includes('--title')&&uploadCall.args.includes('抖音测试作品'));
  assert.ok(uploadCall.args.includes('--cover'));
  assert.ok(fs.existsSync(path.join(dir,'.publish','platforms','douyin','state','.douyin-interact-bridge-cli','state.json')));

  const pub=await service.publishSession(S,{platform:'douyin'});
  assert.equal(pub.ok,true);
  assert.equal(pub.mode,'upload');
  assert.equal(pub.step,'publish');
  assert.equal(pub.workId,'dy-task-88');
  const publishCall=calls().filter(c=>c.name==='douyin-interact-bridge-cli'&&c.args[0]==='publish').at(-1);
  assert.ok(publishCall.args.includes('--task')&&publishCall.args.includes('dy-task-88'));
  assert.equal((await service.data(S,{platform:'douyin'})).state,'external');

  put('game.js','window.dy?.watchSafeArea?.(()=>{});console.log(2);');
  const up2=await service.publishSession(S,{platform:'douyin'});
  assert.equal(up2.ok,true);
  assert.equal(up2.step,'upload');
  const updateCall=calls().filter(c=>c.name==='douyin-interact-bridge-cli'&&c.args[0]==='upload').at(-1);
  assert.ok(updateCall.args.includes('--task')&&updateCall.args.includes('dy-task-88'));
  assert.ok(calls().filter(c=>c.name==='douyin-interact-bridge-cli').every(c=>!c.args.includes('--lane')));
});

test('抖音小站手机卡片支持打开试玩、离线导出、40380 申请链接与 CLI 上传投稿切换',async()=>{
  const p={id:'douyin',name:'抖音小站',headline:'可以导出',applyLink:{url:'https://wj.toutiao.com/q/v2/7714997696545046591/tq44Q4V1/414b/#/',label:'申请抖音小站资格'},next:{kind:'export',step:'export',label:'导出 ZIP'}};
  const h=cardHarness(p);
  await h.click('trial:douyin');
  assert.ok(h.lastCard().includes(h.release('export')));
  assert.ok(h.lastCard().includes('申请抖音小站资格'));
  await h.click(h.release('export'));
  assert.equal(h.requests.filter(r=>r.method==='export').length,1);
  assert.equal(h.requests.some(r=>r.method==='run'),false);
  p.next={kind:'action',step:'upload',label:'上传到抖音小站'};
  await h.click(h.release('refresh'));
  assert.ok(h.lastCard().includes(h.release('upload')));
});

test('抖音小站登录/失效/40380 双向状态切换不会卡死 UI 或误触发 NO_LOGIN',async()=>{
  install(['douyin-interact-bridge-cli']);
  const game=service.current(S);
  // 1. CLI 已装但未登录，且本地 check 返回 0：打包后 build.direct 必须为 false，UI 给导出按钮而非报错的上传按钮
  setMode({'douyin-interact-bridge-cli':{anonymous:true,checkLocalOk:true}});
  const b1=await service.build(S,'douyin',game.key);
  assert.equal(b1.ok,true);
  const v1=service.view(game,service.platform('douyin'));
  assert.equal(v1.build.direct,false);
  assert.equal(v1.next.kind,'export');

  // 2. 用户随后登录并开通白名单、刷新状态：UI 主动提示可重新打包直传
  setMode({'douyin-interact-bridge-cli':{account:'已开通创作者'}});
  await service.status('douyin',true,game.dir);
  const v2=service.view(game,service.platform('douyin'));
  assert.equal(v2.next.kind,'build');
  assert.match(v2.headline,/直传/);
  await service.build(S,'douyin',game.key);
  const v3=service.view(game,service.platform('douyin'));
  assert.equal(v3.build.direct,true);
  assert.equal(v3.next.kind,'action');
  assert.equal(v3.next.step,'upload');

  // 3. 登录态过期或变成 40380 后刷新：UI 立刻降级为导出 ZIP（附带申请链接），publishSession 也平滑导出不抛 NO_LOGIN
  setMode({'douyin-interact-bridge-cli':{denied:true}});
  await service.status('douyin',true,game.dir);
  const v4=service.view(game,service.platform('douyin'));
  assert.equal(v4.build.direct,false);
  assert.equal(v4.next.kind,'export');
  assert.ok(v4.applyLink&&/wj\.toutiao\.com/.test(v4.applyLink.url));
  const fallback=await service.publishSession(S,{platform:'douyin',step:'upload'});
  assert.equal(fallback.ok,true);
  assert.equal(fallback.mode,'export');
  assert.equal(fallback.reason,'not-whitelisted');
});

test('抖音小站协议细节：30 字标题截断、官方 check warnings/errors、已投稿不可覆盖提示、禁用资源告警、离线 CSP 与大封面',async()=>{
  install(['douyin-interact-bridge-cli']);
  const game=service.current(S);
  // 1. 静态检查同时命中 input + .webp + .ogg + .woff2，且不对 checkbox/range 或 SVG xmlns 误报
  put('index.html','<!doctype html><meta name="viewport" content="width=device-width"><svg xmlns="http://www.w3.org/2000/svg"></svg><input type="text"><input type="checkbox"><input type="range"><script src="game.js"></script>');
  put('game.js','window.dy?.watchSafeArea?.(()=>{});');
  put('hero.webp',Buffer.from('webp'));
  put('bgm.ogg',Buffer.from('ogg'));
  put('font.woff2',Buffer.from('woff2'));
  const ids=service.check(S,'douyin').issues.map(i=>i.id);
  assert.ok(ids.includes('dy-input')&&ids.includes('dy-webp')&&ids.includes('dy-ogg')&&ids.includes('dy-woff2'));
  assert.ok(!ids.includes('external'));
  put('index.html','<!doctype html><meta name="viewport" content="width=device-width"><svg xmlns="http://www.w3.org/2000/svg"></svg><input type="checkbox"><input type="range"><script src="game.js"></script>');
  fs.rmSync(path.join(dir,'hero.webp'));
  fs.rmSync(path.join(dir,'bgm.ogg'));
  fs.rmSync(path.join(dir,'font.woff2'));
  assert.equal(service.check(S,'douyin').issues.length,0);

  // 2. 预览模式强制下发抖音离线 CSP（即使不带 ?check=1）
  await service.preview.start();
  const res=await fetch(service.preview.base(game.key,'douyin')+'index.html');
  assert.equal(res.status,200);
  const csp=res.headers.get('content-security-policy')||'';
  assert.match(csp,/default-src http:\/\/127\.0\.0\.1:\d+/);

  // 3. 官方 check 失败解析 rule/line/fix；通过时保留 warnings
  setMode({'douyin-interact-bridge-cli':{block:true}});
  const badBuild=await service.build(S,'douyin',game.key);
  assert.equal(badBuild.ok,false);
  assert.match(badBuild.issues[0].title,/h5\.external-url/);
  assert.match(badBuild.issues[0].detail,/建议：/);
  assert.equal(badBuild.issues[0].file,'index.html:12');

  setMode({'douyin-interact-bridge-cli':{warnings:[{rule:'perf.audio',file:'game.js',line:3,message:'音频建议 44.1kHz',fix:'转 MP3'}]}});
  const warnBuild=await service.build(S,'douyin',game.key);
  assert.equal(warnBuild.ok,true);
  assert.equal(warnBuild.issues.length,1);
  assert.equal(warnBuild.issues[0].level,'warn');
  assert.match(warnBuild.issues[0].title,/perf\.audio/);

  // 4. 超过 30 字的标题在设置和 --title 均截断到 30 字
  const longTitle='一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十超过三十字';
  const upLong=await service.publishSession(S,{platform:'douyin',title:longTitle});
  assert.equal(upLong.ok,true);
  const longCall=calls().filter(c=>c.name==='douyin-interact-bridge-cli'&&c.args[0]==='upload').at(-1);
  const passedTitle=longCall.args[longCall.args.indexOf('--title')+1];
  assert.equal(passedTitle.length,30);

  // 5. 已投稿作品再 upload 时返回清晰中文提示
  setMode({'douyin-interact-bridge-cli':{alreadyPublished:true}});
  put('game.js','window.dy?.watchSafeArea?.(()=>{});console.log(3);');
  const blockedUp=await service.publishSession(S,{platform:'douyin',step:'upload'});
  assert.equal(blockedUp.ok,false);
  assert.match(blockedUp.message,/已经投稿.*清空/);

  // 6. 1080x1920 高细节 JPEG（2.2 MB base64）可正常保存到抖音封面素材，超 4 MB 被拒
  const bigJpg=Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]),Buffer.alloc(1_700_000,0x42),Buffer.from([0xff,0xd9])]);
  const bigDataUrl='data:image/jpeg;base64,'+bigJpg.toString('base64');
  assert.ok(bigDataUrl.length>2_000_000&&bigDataUrl.length<4_000_000);
  assert.equal(service.materials(S,{gameKey:game.key,platform:'douyin',kind:'cover',image:bigDataUrl}).saved,true);
  const hugeDataUrl='data:image/jpeg;base64,'+Buffer.alloc(3_200_000,0x42).toString('base64');
  assert.throws(()=>service.materials(S,{gameKey:game.key,platform:'douyin',kind:'cover',image:hugeDataUrl}));

  // 7. 根目录已有 .douyin-interact-bridge-cli/state.json 在 startEdit -> saveEdit 后保留
  const rootStateDir=path.join(dir,'.douyin-interact-bridge-cli');
  fs.mkdirSync(rootStateDir,{recursive:true});
  fs.writeFileSync(path.join(rootStateDir,'state.json'),JSON.stringify({task_id:'pre-existing-9'}));
  fs.rmSync(path.join(dir,'.publish','platforms','douyin','state'),{recursive:true,force:true});
  const edit=service.startEdit(S,'douyin');
  assert.ok(fs.existsSync(path.join(edit.dir,'.douyin-interact-bridge-cli','state.json')));
  service.saveEdit(S,'douyin');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'.publish','platforms','douyin','state','.douyin-interact-bridge-cli','state.json'),'utf8')).task_id,'pre-existing-9');
});

test('抖音小站 dy.* SDK 边缘用例：UTF-8 500 KB 限制、setBtnVisibility、双形态 unsubscribe 与 readProfile 校验',async()=>{
  const {api,send,messages}=platformPreview('douyin','feed',{width:390,height:844});
  let callsCount=0;
  const off=api.watchSafeArea(()=>{callsCount+=1;});
  assert.equal(callsCount,1);
  api.refreshSafeArea();
  assert.equal(callsCount,2);
  off();
  api.refreshSafeArea();
  assert.equal(callsCount,2);

  await api.setBtnVisibility(false);
  assert.ok(messages.some(m=>m.type==='btnVisibility'&&m.data===false));

  // 中文每字 3 字节：180,000 字 = 540,000 字节 > 512,000 字节，必须按 UTF-8 字节拒绝
  const tooBigZh=await api.saveArchive('中'.repeat(180_000));
  assert.equal(tooBigZh.ok,false);
  assert.ok(tooBigZh.code&&tooBigZh.logid);

  send('env',{layout:'feed',denied:true,offline:false});
  const deniedArchive=await api.loadArchive();
  assert.equal(deniedArchive.ok,false);
  assert.equal(deniedArchive.code,1006);
  assert.equal(deniedArchive.logid,'local-mock');

  const vm=require('node:vm');
  const vp=vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/viewport.js'),'utf8')+';trialViewport');
  const validJson=JSON.stringify(vp.douyin('phone',390,844,'detail'));
  const parsed=vp.readProfile('douyin',validJson);
  assert.equal(parsed.scene,'detail');
  assert.equal(parsed.windowWidth,390);
  assert.deepEqual({...vp.edges('douyin',parsed)},{top:93,bottom:68,left:16,right:44});
  assert.throws(()=>vp.readProfile('douyin','{"windowWidth":390,"windowHeight":844}'));
});

test('抖音小站跨端发现路径与真实 CLI 1.3.1 协议：Win LOCALAPPDATA 发现、“还没登录”识别与清空任务号后走 --new',async()=>{
  const prevLocal=process.env.LOCALAPPDATA;
  const customLocal=path.join(root,'custom-local-'+count);
  const winDir=path.join(customLocal,'Programs','douyin-interact-bridge-cli');
  fs.mkdirSync(winDir,{recursive:true});
  try{
    if(process.platform==='win32'){
      install([]);
      fs.writeFileSync(path.join(winDir,'douyin-interact-bridge-cli.js'),`process.argv.splice(2, 0, "douyin-interact-bridge-cli"); require(${JSON.stringify(path.join(__dirname,'fake-cli.cjs'))});`);
      fs.writeFileSync(path.join(winDir,'douyin-interact-bridge-cli.cmd'),`@"%~dp0\\node.exe" "%~dp0\\douyin-interact-bridge-cli.js" %*\r\n`);
      process.env.LOCALAPPDATA=customLocal;
      const found=service.platform('douyin').find();
      assert.ok(found&&found.path.endsWith('douyin-interact-bridge-cli.js'));
    }else{
      install([]);
      const localBin=path.join(testUserHome,'.local','bin');
      fs.mkdirSync(localBin,{recursive:true});
      const posixBin=path.join(localBin,'douyin-interact-bridge-cli');
      fs.writeFileSync(posixBin,'#!/bin/sh\nexit 0\n',{mode:0o755});
      try{
        const found=service.platform('douyin').find();
        assert.ok(found&&found.path===posixBin);
      }finally{
        fs.rmSync(posixBin,{force:true});
      }
    }
    install(['douyin-interact-bridge-cli']);
    assert.ok(service.platform('douyin').loginPattern.test('还没登录'));
    setMode({'douyin-interact-bridge-cli':{taskId:'dy-first-1'}});
    const first=await service.publishSession(S,{platform:'douyin',title:'首版作品'});
    assert.equal(first.ok,true);
    assert.equal(first.workId,'dy-first-1');
    // 清空 workId 后，虽然 state.json 仍在平台状态中，但重新上传作为新作品必须带 --new 避免 CLI 报退出码 2
    service.saveSettings(S,'douyin',{workId:''});
    put('game.js','window.dy?.watchSafeArea?.(()=>{});console.log(88);');
    setMode({'douyin-interact-bridge-cli':{taskId:'dy-second-2'}});
    const second=await service.publishSession(S,{platform:'douyin',title:'新作品二号'});
    assert.equal(second.ok,true);
    const newCall=calls().filter(c=>c.name==='douyin-interact-bridge-cli'&&c.args[0]==='upload').at(-1);
    assert.ok(newCall.args.includes('--new'),'Expected --new when state.json exists but workId cleared: '+JSON.stringify(newCall.args));
    assert.ok(newCall.args.includes('--title')&&newCall.args.includes('新作品二号'));
  }finally{
    process.env.LOCALAPPDATA=prevLocal;
  }
});

test('抖音小站云端进度、作品列表与真机预览二维码（含权限/登录/过期/非法二维码防御）',async()=>{
  // 1. 未安装 CLI -> no-tool
  install([]);
  const noTool=await service.douyinCloud(S);
  assert.equal(noTool.state,'no-tool');
  assert.equal(noTool.consoleUrl,'https://creator.douyin.com/doubridge');

  // 2. 40380 白名单未开通 -> blocked（refresh: true 跳过缓存重新探测）
  install(['douyin-interact-bridge-cli']);
  setMode({'douyin-interact-bridge-cli':{denied:true}});
  const blocked=await service.douyinCloud(S,{refresh:true});
  assert.equal(blocked.state,'blocked');
  assert.match(blocked.message,/40380/);
  assert.ok(blocked.applyUrl);

  // 3. 未登录 -> login
  setMode({'douyin-interact-bridge-cli':{anonymous:true}});
  const anon=await service.douyinCloud(S,{refresh:true});
  assert.equal(anon.state,'login');

  // 4. 正常登录 + 绑定任务 + 云端列表 + 进度 + 真机预览 PNG 校验
  setMode({'douyin-interact-bridge-cli':{stageText:'处理成功',publishStatusText:'未投稿',version:'1.0.3'}});
  service.saveSettings(S,'douyin',{workId:'dy-task-1'});
  const ready=await service.douyinCloud(S,{qr:true,refresh:true});
  assert.equal(ready.state,'ready');
  assert.equal(ready.taskId,'dy-task-1');
  assert.equal(ready.current.stage,'处理成功');
  assert.equal(ready.current.publishStatus,'未投稿');
  assert.equal(ready.current.version,'1.0.3');
  assert.equal(ready.current.url,'https://creator.douyin.com/doubridge/task/dy-task-1');
  assert.equal(ready.tasks.length,2);
  assert.equal(ready.tasks[0].published,false);
  assert.equal(ready.tasks[1].published,true);
  assert.ok(ready.qrImage && ready.qrImage.startsWith('data:image/png;base64,'));
  assert.equal(ready.qrError,null);

  for(const mismatch of [{statusTaskId:'dy-other'},{qrTaskId:'dy-other'}]){
    setMode({'douyin-interact-bridge-cli':mismatch});
    const result=await service.douyinCloud(S,{qr:true,refresh:true});
    assert.equal(result.state,'error');
    assert.equal(result.taskId,'dy-task-1');
    assert.ok(!result.current && !result.qrImage && !result.qrCode);
  }

  // 5. 非法二维码文件（非图片 magic bytes）必须拦截，不泄露文本内容
  setMode({'douyin-interact-bridge-cli':{qrBad:true}});
  const badQr=await service.douyinCloud(S,{qr:true});
  assert.equal(badQr.state,'ready');
  assert.equal(badQr.qrImage,null);
  assert.ok(badQr.qrError);

  // 5b. 无 qr_path 时回退使用 preview_schema 生成本机 SVG 二维码矩阵
  setMode({'douyin-interact-bridge-cli':{qrSchema:true}});
  const schemaQr=await service.douyinCloud(S,{qr:true});
  assert.equal(schemaQr.state,'ready');
  assert.equal(schemaQr.qrImage,null);
  assert.ok(Array.isArray(schemaQr.qrCode) && schemaQr.qrCode.length>0,'Expected SVG QR matrix fallback from preview_schema');
  assert.equal(schemaQr.qrError,null);

  // 5c. upload.explain 正确解释 requires_confirmation 历史草稿冲突
  const dyPlatform=require(path.join(__dirname,'../../game-publisher/platforms/douyin.cjs'));
  const uploadStep=dyPlatform.steps({build:{direct:true}}).find(s=>s.id==='upload');
  const explainMsg=uploadStep.explain({requires_confirmation:true,task_id:'dy-draft-9',error:'检测到本地已有未投稿的历史草稿'});
  assert.match(explainMsg,/dy-draft-9/);

  // 6. list 返回退出码 4（中途登录过期）自动失效缓存并退回 login 状态
  setMode({'douyin-interact-bridge-cli':{listExpired:true}});
  const expired=await service.douyinCloud(S);
  assert.equal(expired.state,'login');
  assert.equal(service.statuses.has(service.statusKey('douyin',dir)),false);
});

test('会话卡片按试玩、五屏、停止、切换平台排列，保留当前平台与停止恢复入口',async()=>{
  const posts=[],sent=[],workerCalls=[];
  const state={
    game:{key:'a123456789012345',title:'街区甩尾',dir:'/games/drift'},
    platforms:[
      {id:'taptap',name:'TapTap Play',tone:'done',headline:'已公开'},
      {id:'bilibili',name:'B 站',tone:'todo',headline:'有 2 个问题',issues:[{level:'error'},{level:'error'}]},
      {id:'xiaohongshu',name:'小红书',tone:'ready',headline:'可以导出',next:{kind:'export',step:'export',label:'导出 ZIP'}},
      {id:'douyin',name:'抖音小站',tone:'todo',headline:'还没有登录',next:{kind:'cindy',task:'login',label:'去登录'}},
    ],
  };
  const cindy={
    onHostMessage(){},
    send:m=>sent.push(m),
    taskView:async()=>({ok:true}),
    node:{request:async({method,params})=>{
      workerCalls.push({method,params});
      return {ok:true,result:{ok:true,value:method==='state'?state:{}}};
    }},
  };
  const {tool,trialAction}=require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8')+'\n;({tool,trialAction})',{
    cindy,crypto:require('node:crypto'),BroadcastChannel:class{postMessage(m){posts.push(m);}},setTimeout(){},
  });
  const lastCard=()=>sent.filter(e=>e.type==='card-update').at(-1);
  const click=actionId=>trialAction({callId:'card-1',sessionId:S,clickId:'c-'+sent.length,actionId});

  await tool({tool:'open_workbench',callId:'card-1',args:{session_context:{session_id:S,workdir_is_local:true}}});
  const initial=lastCard().html;
  const actionOrder=html=>[...html.matchAll(/data-ghost-action="trial:([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual(actionOrder(initial),['open','wall','stop','platforms']);
  assert.doesNotMatch(initial,/data-ghost-(?:status|details|progress|callout)/);
  assert.match(initial,/data-ghost-action="trial:open" data-ghost-primary [^>]*>试玩<\/button>/);
  assert.ok(initial.includes('data-ghost-action="trial:open"'));
  assert.ok(initial.includes('data-ghost-action="trial:platforms"'));
  assert.ok(initial.includes('切换平台'));
  assert.ok(!initial.includes('切换平台 (4)'));
  assert.ok(initial.includes('data-ghost-action="trial:wall"'));
  assert.ok(initial.includes('data-ghost-action="trial:stop"'));
  assert.ok(!initial.includes('data-ghost-action="trial:douyin"'));

  // 2. 点击切换平台：展开双列平台面板并带真实状态标签，再点一次收起
  await click('trial:platforms');
  const expanded=lastCard().html;
  assert.ok(expanded.includes('data-ghost-details'));
  assert.ok(expanded.includes('收起平台'));
  assert.match(expanded,/<div data-ghost-details [^>]*><button data-ghost-action="trial:open"/);
  assert.deepEqual(actionOrder(expanded).slice(0,4),['open','wall','stop','platforms']);
  assert.ok(expanded.includes('已公开'));
  assert.doesNotMatch(expanded,/已上线/);
  assert.ok(expanded.includes('2 项待修'));
  assert.ok(expanded.includes('可导出'));
  assert.ok(expanded.includes('未登录'));
  await click('trial:platforms');
  assert.ok(!lastCard().html.includes('data-ghost-details'));

  await click('trial:douyin');
  assert.equal(posts.at(-1).variant,'douyin');
  assert.equal(posts.at(-1).wall,false);
  const dyCard=lastCard().html;
  assert.ok(!dyCard.includes('data-ghost-details'));
  assert.ok(dyCard.includes('试玩 抖音'));
  assert.ok(dyCard.includes('data-ghost-action="trial:open"'));

  // 4. 在抖音态点击五屏：保留 variant='douyin' 不踢回 original，高亮五屏且展开面板不冲突标红“预览中”
  await click('trial:wall');
  assert.equal(posts.at(-1).variant,'douyin');
  assert.equal(posts.at(-1).wall,true);
  const wallCard=lastCard().html;
  assert.ok(wallCard.includes('抖音 五屏对比视图'));
  assert.ok(wallCard.includes('data-ghost-action="trial:wall" data-ghost-selected'));
  await click('trial:platforms');
  const wallExpanded=lastCard().html;
  assert.ok(!wallExpanded.includes('预览中'));
  assert.ok(wallExpanded.includes('抖音 五屏对比视图'));

  await click('trial:open');
  assert.equal(posts.at(-1).variant,'douyin');
  assert.equal(posts.at(-1).wall,false);
  assert.ok(!lastCard().html.includes('data-ghost-action="trial:wall" data-ghost-selected'));

  // 6. 停止预览：移除停止按钮与快捷入口，提供“重新试玩”恢复入口
  await click('trial:stop');
  const stoppedCard=lastCard().html;
  assert.ok(!stoppedCard.includes('data-ghost-action="trial:stop"'));
  assert.ok(!stoppedCard.includes('data-ghost-task-shortcut'));
  assert.ok(stoppedCard.includes('重新试玩'));
});

test('安全区检查不被 CSS safe-area-inset 绕过，抖音识别 DOM 控件与 WebAudio 合成，B 站放行官方 SDK CDN 且预览防本地 toy-sdk 覆盖',async()=>{
  put('index.html','<!doctype html><meta name="viewport" content="width=device-width"><style>body{padding-top:env(safe-area-inset-top)}</style><button id="play">开始</button><script src="//s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js"></script><script src="./toy-sdk.js"></script><script src="game.js"></script>');
  put('toy-sdk.js','window.toy={clobbered:true};');
  put('game.js','const c=new AudioContext();c.createOscillator();');

  const biliIds=service.check(S,'bilibili').issues.map(i=>i.id);
  assert.ok(biliIds.includes('bili-safe-area'));
  assert.ok(!biliIds.includes('external'));
  assert.ok(service.check(S,'xiaohongshu').issues.some(i=>i.id==='xhs-safe-area'));
  const dyIds=service.check(S,'douyin').issues.map(i=>i.id);
  assert.ok(dyIds.includes('dy-safe-area'));
  assert.ok(dyIds.includes('dy-dom-ui'));
  assert.ok(dyIds.includes('dy-webaudio-synth'));

  const game=service.current(S);
  await service.preview.start();
  const base=service.preview.base(game.key,'bilibili');
  const html=await (await fetch(base+'index.html')).text();
  assert.doesNotMatch(html,/toy-sdk\.js/);
  const localSdk=await (await fetch(base+'toy-sdk.js')).text();
  assert.doesNotMatch(localSdk,/clobbered/);
});

test('抖音 openplay.json customDetailEntryButton 隐藏预览默认按钮，未登录构建显式报 official-skipped 并返回统一 ZIP 字节数与单文件导出',async()=>{
  install(['douyin-interact-bridge-cli']);
  setMode({'douyin-interact-bridge-cli':{anonymous:true}});
  put('index.html',HTML);
  put('game.js','window.dy?.watchSafeArea?.(()=>{});');
  put('openplay.json',JSON.stringify({orientation:'portrait',customDetailEntryButton:true}));
  const game=service.current(S);

  await service.preview.start();
  const dyHtml=await (await fetch(service.preview.base(game.key,'douyin')+'index.html')).text();
  assert.match(dyHtml,/platforms\.js\?[^"]*customBtn=1/);

  const {messages,api}=platformPreview('douyin','feed',{width:390,height:844,extraQuery:'&customBtn=1'});
  assert.ok(messages.some(m=>m.type==='btnVisibility'&&m.data===false));
  let entered=false;
  api.enterDetail({success:()=>{entered=true;}});
  assert.equal(entered,true);

  const built=await service.build(S,'douyin',game.key);
  assert.equal(built.ok,true);
  assert.equal(built.verification,'unconfirmed');
  assert.equal(built.direct,false);
  assert.ok(built.issues.some(i=>i.id==='official-skipped'&&i.level==='warn'));
  assert.ok(built.bytes>0&&built.zipBytes===built.bytes&&built.unpackedBytes>0);

  const exp1=await service.publishSession(S,{platform:'douyin',exportOnly:true});
  const exp2=await service.publishSession(S,{platform:'douyin',exportOnly:true});
  assert.equal(exp1.file,exp2.file);
  assert.equal(exp1.bytes,built.bytes);
  assert.match(path.basename(exp1.file),/^Douyin-.+\.zip$/);
  const dyZips=fs.readdirSync(path.dirname(exp1.file)).filter(n=>n.startsWith('Douyin-')&&n.endsWith('.zip'));
  assert.equal(dyZips.length,1);

  const b1=await service.publishSession(S,{platform:'bilibili',exportOnly:true});
  const b2=await service.publishSession(S,{platform:'bilibili',exportOnly:true});
  assert.equal(b1.file,b2.file);
  assert.match(path.basename(b1.file),/^Toy-.+\.zip$/);
  const toyZips=fs.readdirSync(path.dirname(b1.file)).filter(n=>n.startsWith('Toy-')&&n.endsWith('.zip'));
  assert.equal(toyZips.length,1);
});

test('外部地址扫描忽略 JS 模板字符串反引号，小红书模拟好友榜与高版本号，TapTap 已绑定作品透出 workId 与线上链接',async()=>{
  const {measure}=require('../../game-publisher/worker/diagnostics.cjs');
  const files=new Map([
    ['index.html',Buffer.from(HTML)],
    ['sdk.js',Buffer.from('const a=`https://www.bilibili.com`,ct=`https://mall.bilibili.com`;function f(){return `https://s1.hdslb.com/a`;}')],
  ]);
  const metrics=measure(files,'bilibili',[]);
  assert.deepEqual(metrics.hosts,['www.bilibili.com','mall.bilibili.com','s1.hdslb.com']);

  const {api,send}=platformPreview('xiaohongshu','capsule',{width:390,height:844});
  const launch=await api.getLaunchOptions();
  assert.ok(launch.miniToolEnv.buildVersion>=9610001);
  assert.equal((await api.getImRankList({dataType:0,rankType:'all',relationType:'friend'})).data.length,0);
  const saved=await api.setImRankData({dataType:0,value:'42'});
  assert.equal(saved.errMsg,'setImRankData:ok');
  const ranked=await api.getImRankList({dataType:0,rankType:'all',relationType:'friend',rankTitle:'单局诱撞好友榜',suffix:'辆'});
  assert.equal(ranked.errMsg,'getImRankList:ok');
  assert.equal(ranked.data.length,1);
  assert.equal(ranked.data[0].score,42);
  send('env',{layout:'capsule',denied:false,offline:true});
  await assert.rejects(()=>api.getImRankList({dataType:0}));

  install(['redminitool']);
  setMode({redminitool:{disabled:true}});
  const xhsBuild=await service.build(S,'xiaohongshu');
  assert.equal(xhsBuild.ok,true);
  assert.equal(xhsBuild.verification,'unconfirmed');
  assert.ok(xhsBuild.issues.some(i=>i.id==='official-skipped'&&i.level==='warn'));

  put('.taptap-play.json',JSON.stringify({game:'block-drift',url:'https://play.taptap.com/g/mp2u39-block-drift',base:'abc123'}));
  const tapView=service.view(service.current(S),service.platform('taptap'));
  assert.equal(tapView.workId,'block-drift');
  assert.equal(tapView.url,'https://play.taptap.com/g/mp2u39-block-drift');
});

test('verifyRuntime 返回内置预览 URL、校验参数并在缺少浏览器引擎时优雅降级',async()=>{
  put('index.html',HTML);
  put('game.js','window.dy?.watchSafeArea?.(()=>{});');
  put('openplay.json',JSON.stringify({orientation:'portrait',customDetailEntryButton:true}));
  const noPw=new Service({open:()=>{},playwright:false});
  try{
    noPw.bind(S,dir);
    const res=await noPw.verifyRuntime(S,{platform:'douyin',layout:'feed',device:'phone'});
    assert.equal(res.platform,'douyin');
    assert.equal(res.layout,'feed');
    assert.equal(res.device.width,390);
    assert.equal(res.device.height,844);
    assert.equal(res.runtime.executed,false);
    assert.equal(res.runtime.reason,'no-playwright');
    assert.match(res.previewUrl,/^http:\/\/127\.0\.0\.1:\d+\/[^/]+\/g\/[0-9a-f]{16}\/douyin\/index\.html\?/);
    const pageRes=await fetch(res.previewUrl);
    assert.equal(pageRes.status,200);
    const html=await pageRes.text();
    assert.match(html,/platforms\.js\?[^"]*customBtn=1/);
    assert.match(pageRes.headers.get('content-security-policy')||'',/default-src http:\/\/127\.0\.0\.1:\d+/);
    await assert.rejects(noPw.verifyRuntime(S,{platform:'douyin',layout:'capsule'}),code('BAD_LAYOUT'));
    await assert.rejects(noPw.verifyRuntime(S,{platform:'douyin',device:'watch'}),code('BAD_DEVICE'));
    await assert.rejects(noPw.verifyRuntime(S,{platform:'unknown'}),code('BAD_PLATFORM'));
  }finally{
    noPw.close();
  }
});

test('setPlatformMaterial 支持 JPG/PNG/WebP 校验、宽高解析、旧格式替换、抖音 --cover 透传与 TapTap 封面写入',async()=>{
  const pngWithSize=(w,h)=>{
    const buf=Buffer.alloc(33);
    Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]).copy(buf,0);
    buf.writeUInt32BE(13,8);
    buf.write('IHDR',12,'ascii');
    buf.writeUInt32BE(w,16);
    buf.writeUInt32BE(h,20);
    return buf;
  };
  const webp600x800=()=>{
    const buf=Buffer.alloc(40);
    buf.write('RIFF',0,'ascii');
    buf.writeUInt32LE(buf.length-8,4);
    buf.write('WEBP',8,'ascii');
    buf.write('VP8X',12,'ascii');
    buf.writeUInt32LE(10,16);
    buf.writeUIntLE(599,24,3);
    buf.writeUIntLE(799,27,3);
    return buf;
  };
  const game=service.current(S);
  const before=service.setPlatformMaterial(S,{platform:'douyin'});
  assert.equal(before.cover.saved,false);

  const landscapePath=path.join(dir,'dy-wide.png');
  fs.writeFileSync(landscapePath,pngWithSize(1600,900));
  const r1=service.setPlatformMaterial(S,{platform:'douyin',kind:'cover',filePath:'dy-wide.png'});
  assert.equal(r1.saved,true);
  assert.equal(r1.mime,'image/png');
  assert.equal(r1.width,1600);
  assert.equal(r1.height,900);
  assert.ok(r1.warnings.some(w=>w.includes('9:16')));

  const portraitPath=path.join(dir,'dy-tall.png');
  fs.writeFileSync(portraitPath,pngWithSize(1080,1920));
  const r2=service.setPlatformMaterial(S,{platform:'douyin',kind:'cover',filePath:portraitPath});
  assert.equal(r2.saved,true);
  assert.equal(r2.warnings.length,0);
  const uiMat=service.materials(S,{gameKey:game.key,platform:'douyin'});
  assert.match(uiMat.cover,/^data:image\/png;base64,/);

  // 切换为 JPG 封面时清理旧 PNG，避免冲突；CLI 上传自动携带 --cover
  const jpgBuf=Buffer.from([0xff,0xd8,0xff,0xc0,0,17,8,0x07,0x80,0x04,0x38,3,1,17,0,2,17,1,3,17,1,0xff,0xd9]);
  const jpgPath=path.join(dir,'dy-tall.jpg');
  fs.writeFileSync(jpgPath,jpgBuf);
  const r3=service.setPlatformMaterial(S,{platform:'douyin',kind:'cover',filePath:'dy-tall.jpg'});
  assert.equal(r3.mime,'image/jpeg');
  assert.equal(r3.width,1080);
  assert.equal(r3.height,1920);
  assert.equal(fs.existsSync(r2.file),false);
  assert.equal(fs.existsSync(r3.file),true);

  install(['douyin-interact-bridge-cli']);
  setMode({'douyin-interact-bridge-cli':{taskId:'dy-cov-1'}});
  const up=await service.publishSession(S,{platform:'douyin',step:'upload'});
  assert.equal(up.ok,true);
  const upCall=calls().filter(c=>c.name==='douyin-interact-bridge-cli'&&c.args[0]==='upload').at(-1);
  assert.equal(upCall.args[upCall.args.indexOf('--cover')+1],r3.file);

  // 错误场景拦截：抖音不支持 icon、B 站图标超 512 KB、不存在文件、非法内容
  assert.throws(()=>service.setPlatformMaterial(S,{platform:'douyin',kind:'icon',filePath:jpgPath}),code('BAD_KIND'));
  assert.throws(()=>service.setPlatformMaterial(S,{platform:'douyin',kind:'cover',filePath:'missing.jpg'}),code('NO_FILE'));
  const bigIcon=path.join(dir,'big-icon.png');
  fs.writeFileSync(bigIcon,Buffer.concat([pngWithSize(500,500),Buffer.alloc(520*1024)]));
  assert.throws(()=>service.setPlatformMaterial(S,{platform:'bilibili',kind:'icon',filePath:bigIcon}),code('TOO_LARGE'));

  // TapTap Play 仅接受 600x800 WebP <= 300 KiB，并写入平台版本不动原版
  makePlay();
  fs.rmSync(path.join(dir,'cover.webp'),{force:true});
  const playCoverPath=path.join(dir,'new-cover.webp');
  fs.writeFileSync(playCoverPath,webp600x800());
  assert.throws(()=>service.setPlatformMaterial(S,{platform:'taptap',kind:'cover',filePath:jpgPath}),code('BAD_COVER'));
  const tapRes=service.setPlatformMaterial(S,{platform:'taptap',kind:'cover',filePath:'new-cover.webp'});
  assert.equal(tapRes.saved,true);
  assert.equal(tapRes.width,600);
  assert.equal(tapRes.height,800);
  assert.equal(fs.existsSync(path.join(dir,'cover.webp')),false);
  assert.equal(service.setPlatformMaterial(S,{platform:'taptap'}).cover.saved,true);
});

test('移动端结构化卡片语义、外链声明、切平台往返保留发布面板，以及手机端预览注入平台 SDK、封面与五屏降级页',async()=>{
  // 1. ghost.json 显式声明 card.externalLinks=true，确保手机端外链按钮不被裁剪
  const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,'../../game-publisher/ghost.json'),'utf8'));
  assert.equal(manifest.card?.externalLinks,true);

  // 2. 移动端卡片结构化属性与状态恢复（展开再收起平台抽屉后必须完整恢复 release 面板）
  const p={
    id:'douyin',name:'抖音小站',tone:'ready',headline:'可以导出了',
    detail:'ZIP 3.2 MB · 支持 Feed/详情',
    applyLink:{url:'https://developer.open-douyin.com/',label:'抖音门户'},
    stages:[{label:'适配',done:true},{label:'打包',done:true},{label:'导出',done:false}],
    next:{kind:'export',step:'export',label:'导出 ZIP'},
    issues:[],
  };
  const h=cardHarness(p);
  await h.click('trial:douyin');
  const dyRel=h.lastCard();
  const dyBody=dyRel.replace(/<style>[\s\S]*?<\/style>/g,'');
  assert.ok(dyBody.includes('data-ghost-status="success"'));
  assert.ok(dyBody.includes('data-ghost-progress="success,success,waiting"'));
  assert.ok(dyBody.includes('data-ghost-callout'));
  assert.ok(dyBody.includes('data-ghost-link="https://developer.open-douyin.com/"'));
  assert.ok(!dyBody.includes('data-ghost-disclosure'));
  assert.equal((dyBody.match(/data-ghost-primary/g)||[]).length,1);
  assert.ok(!dyBody.includes('▾')&&!dyBody.includes('▴'));
  await h.click('trial:platforms');
  const opened=h.lastCard();
  assert.ok(opened.includes('data-ghost-row'));
  assert.ok(opened.includes('data-ghost-disclosure="open"'));
  await h.click('trial:platforms');
  const restored=h.lastCard();
  assert.ok(restored.includes('data-ghost-progress="success,success,waiting"'));
  assert.ok(restored.includes(h.release('export')));

  // 3. 手机预览链接：带平台标题与非 webp 封面，原版保持原文，平台版自动注入 __gp_mobile_sdk.js 与 B 站防覆盖
  put('index.html','<!doctype html><html><head><meta charset="utf-8"><script src="//s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js"></script><script src="./toy-sdk.js"></script></head><body>ok</body></html>');
  put('toy-sdk.js','window.toy={clobbered:true};');
  put('openplay.json',JSON.stringify({orientation:'portrait',customDetailEntryButton:true}));
  put('cover.png',Buffer.alloc(1024,1));
  const game=service.current(S);
  const gameTitle=service.title(game);
  await service.preview.start();

  const origUrl=service.preview.mobileLink(S,{key:game.key,title:gameTitle},'original',false);
  assert.equal(new URL(origUrl).searchParams.get('cindyPoster'),'cover.png');
  assert.equal(new URL(origUrl).searchParams.get('cindyTitle'),gameTitle);
  const origHtml=await (await fetch(origUrl)).text();
  assert.ok(!origHtml.includes('__gp_mobile_sdk.js'));

  const dyUrl=service.preview.mobileLink(S,{key:game.key,title:gameTitle},'douyin',false);
  assert.match(new URL(dyUrl).searchParams.get('cindyTitle')||'',/抖音小站/);
  const dyHtml=await (await fetch(dyUrl)).text();
  assert.ok(dyHtml.includes('<script src="./__gp_mobile_sdk.js"></script>'));
  const dySdk=await (await fetch(new URL('__gp_mobile_sdk.js',dyUrl))).text();
  assert.ok(dySdk.includes('platform=douyin')&&dySdk.includes('customBtn=1')&&dySdk.includes('__gp_mobile_host'));

  const biliUrl=service.preview.mobileLink(S,{key:game.key,title:gameTitle},'bilibili',false);
  const biliHtml=await (await fetch(biliUrl)).text();
  assert.ok(biliHtml.includes('./__gp_mobile_sdk.js'));
  assert.doesNotMatch(biliHtml,/toy-sdk\.js/);
  const biliStub=await (await fetch(new URL('toy-sdk.js',biliUrl))).text();
  assert.doesNotMatch(biliStub,/clobbered/);

  const wallUrl=service.preview.mobileLink(S,{key:game.key,title:gameTitle},'douyin',true);
  assert.match(new URL(wallUrl).searchParams.get('cindyTitle')||'',/多屏/);
  const wallHtml=await (await fetch(wallUrl)).text();
  assert.match(wallHtml,/ResizeObserver/);
  assert.match(wallHtml,/no-frames/);
  assert.match(wallHtml,/进入全屏真机试玩/);

  // 4. 同一会话再次打开工作台时自动取代旧卡片并移除旧任务快捷入口，且跨重启仍生效
  const r1=service.trackSessionCard(S,'call-old');
  assert.equal(r1.prev,null);
  const serviceReloaded=new Service({open:()=>{}});
  try{
    const r2=serviceReloaded.trackSessionCard(S,'call-new');
    assert.equal(r2.prev,'call-old');
  }finally{
    serviceReloaded.close();
  }
  const sent=[];
  const cardState={game:{key:game.key,title:gameTitle,dir},platforms:[]};
  const persistedCards=new Map();
  const cindyStub={
    onHostMessage(){},
    send:m=>sent.push(m),
    taskView:async()=>({ok:true}),
    node:{request:async({method,params})=>{
      if(method==='state'){
        const prev=params.cardId?(persistedCards.get(params.session)||null):null;
        if(params.cardId)persistedCards.set(params.session,params.cardId);
        return {ok:true,result:{ok:true,value:{...cardState,prevCardId:prev&&prev!==params.cardId?prev:null}}};
      }
      return {ok:true,result:{ok:true,value:{}}};
    }},
  };
  const {tool}=require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8')+'\n;({tool})',{
    cindy:cindyStub,crypto:require('node:crypto'),BroadcastChannel:class{postMessage(){}},setTimeout(){},
  });
  await tool({tool:'open_workbench',callId:'wb-1',args:{session_context:{session_id:S,workdir_is_local:true}}});
  await tool({tool:'open_workbench',callId:'wb-2',args:{session_context:{session_id:S,workdir_is_local:true}}});
  const superseded=sent.find(m=>m.type==='card-update'&&m.callId==='wb-1'&&m.supersededBy==='wb-2');
  assert.ok(superseded,'旧卡片必须被新卡片 supersede');
  assert.equal(superseded.sourceCallId,'wb-2');
  assert.equal(superseded.state,'done');
  assert.ok(!superseded.html.includes('data-ghost-task-shortcut'));
  const latest=sent.find(m=>m.type==='card-update'&&m.callId==='wb-2');
  assert.ok(latest&&latest.html.includes('data-ghost-task-shortcut="gamepad"'));
});

test('TapTap 发布强制携带 --public，支持 submitForReview 与 public_required 错误翻译',async()=>{
  makePlay();
  const buildRes=await service.build(S,'taptap');
  assert.equal(buildRes.ok,true);
  assert.equal(buildRes.direct,true);
  const first=await service.publishSession(S,{platform:'taptap',step:'publish'});
  assert.equal(first.ok,true);
  const pubCall1=calls().filter(c=>c.name==='taptap-play'&&c.args[0]==='publish').at(-1);
  assert.ok(pubCall1.args.includes('--public'));
  assert.ok(!pubCall1.args.includes('--submit-review'));

  const reviewRes=await service.publishSession(S,{platform:'taptap',step:'publish',submitForReview:true});
  assert.equal(reviewRes.ok,true);
  assert.equal(reviewRes.submittedForReview,true);
  assert.equal(reviewRes.liveUrl,'https://example.test/g/g1');
  assert.equal(reviewRes.application?.status,'queued');
  assert.equal(reviewRes.application?.position,12);
  assert.match(reviewRes.summary,/推荐评审.*12/);
  const pubCall2=calls().filter(c=>c.name==='taptap-play'&&c.args[0]==='publish').at(-1);
  assert.ok(pubCall2.args.includes('--public'));
  assert.ok(pubCall2.args.includes('--submit-review'));

  put('extra-review.js','let r = 1;');
  setMode({'taptap-play':{publish:{ok:false,error:'public_required',message:'Nothing uploaded. Use --public'}}});
  const failRes=await service.publishSession(S,{platform:'taptap',step:'publish',submitForReview:false});
  assert.equal(failRes.ok,false);
  assert.match(failRes.message,/缺少公开确认参数/);
});

test('TapTap 状态文件优先采用较新的根目录 .taptap-play.json，且无变更时不误刷新副本时间戳',async()=>{
  makePlay();
  const stateFile=path.join(dir,'.publish','platforms','taptap','state','.taptap-play.json');
  const rootFile=path.join(dir,'.taptap-play.json');
  fs.mkdirSync(path.dirname(stateFile),{recursive:true});
  fs.writeFileSync(stateFile,JSON.stringify({game:'block-drift',url:'https://play.taptap.com/g/mp2u39-block-drift',base:'old-snap'}));
  fs.writeFileSync(rootFile,JSON.stringify({game:'block-drift',url:'https://play.taptap.com/g/mp2u39-block-drift',base:'new-snap'}));
  const past=new Date(Date.now()-60_000);
  const now=new Date();
  fs.utimesSync(stateFile,past,past);
  fs.utimesSync(rootFile,now,now);

  const game=service.current(S);
  assert.equal(service.workState(game)?.base,'new-snap');
  const built=await service.build(S,'taptap');
  assert.equal(built.ok,true);
  const buildDirPath=service.record(game).platforms.taptap.build.path;
  assert.equal(JSON.parse(fs.readFileSync(path.join(buildDirPath,'.taptap-play.json'),'utf8')).base,'new-snap');

  const beforeMtime=fs.statSync(stateFile).mtimeMs;
  const copyDir=fs.mkdtempSync(path.join(os.tmpdir(),'gp-state-noop-'));
  try{
    fs.copyFileSync(stateFile,path.join(copyDir,'.taptap-play.json'));
    const V=require('../../game-publisher/worker/variants.cjs');
    V.saveState(game,'taptap',copyDir,'.taptap-play.json');
    assert.equal(fs.statSync(stateFile).mtimeMs,beforeMtime);
  }finally{
    fs.rmSync(copyDir,{recursive:true,force:true});
  }
});

test('build_platform_package 与 get_publish_status 的 direct 标记在各登录状态下保持一致',async()=>{
  makePlay();
  const tapLogged=await service.build(S,'taptap');
  const biliLogged=await service.build(S,'bilibili');
  assert.equal(tapLogged.direct,true);
  assert.equal(biliLogged.direct,true);
  const s1=await service.state(S);
  assert.equal(s1.platforms.find(p=>p.id==='taptap').build.direct,true);
  assert.equal(s1.platforms.find(p=>p.id==='bilibili').build.direct,true);

  setMode({toy:{anonymous:true},'taptap-play':{anonymous:true}});
  const tapAnon=await service.build(S,'taptap');
  const biliAnon=await service.build(S,'bilibili');
  assert.equal(tapAnon.direct,false);
  assert.equal(biliAnon.direct,false);
  const s2=await service.state(S);
  assert.equal(s2.platforms.find(p=>p.id==='taptap').build.direct,false);
  assert.equal(s2.platforms.find(p=>p.id==='bilibili').build.direct,false);
});

test('verify_runtime 忽略游戏依赖并接受显式配置的 Playwright',async()=>{
  const {resolvePlaywrightPath}=require('../../game-publisher/worker/runtime-check.cjs');
  const sandbox=fs.mkdtempSync(path.join(os.tmpdir(),'gp-pw-find-'));
  try{
    const nestedGame=path.join(sandbox,'workspace','my-game');
    const pwDir=path.join(sandbox,'node_modules','playwright-core');
    fs.mkdirSync(nestedGame,{recursive:true});
    fs.mkdirSync(pwDir,{recursive:true});
    fs.writeFileSync(path.join(pwDir,'index.js'),'module.exports = { chromium: {} };\n');
    assert.notEqual(resolvePlaywrightPath(path.join(sandbox,'empty-home'),undefined,nestedGame),pwDir);
    assert.equal(resolvePlaywrightPath(path.join(sandbox,'empty-home'),false,nestedGame),null);
    const fixture = path.join(__dirname, 'fake-cli.cjs');
    const relativeFixture = path.relative(process.cwd(), fixture);
    assert.equal(path.isAbsolute(relativeFixture), false);
    assert.notEqual(resolvePlaywrightPath(path.join(sandbox,'empty-home'),relativeFixture),fixture);
    assert.equal(resolvePlaywrightPath(path.join(sandbox,'empty-home'),fixture),fixture);

    const prevEnv=process.env.XD_QUALITY_PLAYWRIGHT;
    const envPw=path.join(sandbox,'custom-pw');
    fs.mkdirSync(envPw,{recursive:true});
    fs.writeFileSync(path.join(envPw,'package.json'),'{"name":"playwright-core"}\n');
    process.env.XD_QUALITY_PLAYWRIGHT=envPw;
    try{
      assert.equal(resolvePlaywrightPath(path.join(sandbox,'empty-home'),undefined,nestedGame),envPw);
    }finally{
      if(prevEnv===undefined) delete process.env.XD_QUALITY_PLAYWRIGHT;
      else process.env.XD_QUALITY_PLAYWRIGHT=prevEnv;
    }
  }finally{
    fs.rmSync(sandbox,{recursive:true,force:true});
  }
});

test('平台删掉的 TapTap 专属文件在原版更新后不再复活进 work/，改放 .conflicts/source/ 并标注 delete-modify',async()=>{
  makePlay();
  const {dir:work}=service.startEdit(S,'douyin');
  fs.rmSync(path.join(work,'cover.webp'));
  fs.rmSync(path.join(work,'game.json'));
  fs.writeFileSync(path.join(work,'index.html'),'<!doctype html><html><head><title>抖音版</title></head><body><canvas id="c"></canvas><script src="./game.js"></script></body></html>');
  fs.writeFileSync(path.join(work,'game.js'),'window.dy?.watchSafeArea?.(()=>{});window.dy?.deferFeedReady?.()();');
  service.saveEdit(S,'douyin');

  put('cover.webp',Buffer.alloc(1200,7));
  put('game.json',JSON.stringify({title:'新版大爷',desc:'一个用来测试的新版游戏',hint:'点击屏幕',category:'casual',tags:['休闲'],howto:['点一下','再点一下'],inputs:['tap'],platforms:['mobile'],poster:'#112233',mark:'★',cover:'cover.webp',devModel:'human-only'}));
  put('index.html',HTML.replace('<h1>hi</h1>','<h1>new</h1>'));

  await assert.rejects(service.build(S,'douyin'),code('CONFLICT'));
  const edit=service.startEdit(S,'douyin');
  assert.ok(edit.conflicts.includes('cover.webp'));
  assert.ok(edit.conflicts.includes('game.json'));
  assert.ok(edit.conflicts.includes('index.html'));
  assert.equal(fs.existsSync(path.join(work,'cover.webp')),false);
  assert.equal(fs.existsSync(path.join(work,'game.json')),false);
  assert.equal(fs.existsSync(path.join(work,'.conflicts','source','cover.webp')),true);
  assert.equal(fs.existsSync(path.join(work,'.conflicts','source','game.json')),true);
  assert.equal(fs.existsSync(path.join(work,'.conflicts','platform','index.html')),true);
  assert.ok(!edit.issues.some(i=>i.id==='dy-webp'));
  assert.equal(edit.conflictDetails.find(d=>d.path==='cover.webp')?.kind,'delete-modify');
  assert.equal(edit.conflictDetails.find(d=>d.path==='index.html')?.kind,'modify-modify');

  fs.copyFileSync(path.join(work,'.conflicts','platform','index.html'),path.join(work,'index.html'));
  const saved=service.saveEdit(S,'douyin');
  assert.ok(saved.deleted.includes('cover.webp'));
  assert.ok(saved.deleted.includes('game.json'));
  const built=await service.build(S,'douyin');
  assert.equal(built.ok,true);
});

const redContext=()=>({session:S,gameKey:service.current(S).key,flow:'test-flow'});
const redMode=(additional={})=>setMode({redminitool:{flow:true,loggedIn:true,...additional}});
async function redForm(mode={}){
  redMode(mode);
  const p=redContext();
  const info=await service.red.form(p);
  for(const kind of ['icon','cover']){
    const image='data:image/jpeg;base64,'+Buffer.concat([Buffer.from('ffd8','hex'),Buffer.alloc(24,kind==='icon'?1:2),Buffer.from('ffd9','hex')]).toString('base64');
    service.materials(S,{gameKey:p.gameKey,platform:'xiaohongshu',kind,image});
  }
  return {...p,formId:info.formId,fields:{appName:'测试游戏',version:'1.0.0',category:'game',slogan:'开局就跑',priceMode:'free'}};
}
async function redRun(p){
  const pre=await service.red.prepare(p);
  const job=await service.red.start({...p,ticket:pre.ticket});
  await service.running.get(p.gameKey+'/xiaohongshu').job;
  return service.red.result({...p,...job});
}
test('小红书仅经项目确认开启，扫码隔离到发起窗口，登录后复用，有单独关闭入口',async()=>{
  setMode({redminitool:{disabled:true,scan:650,flow:true}});
  const p=redContext();
  assert.equal((await service.red.connect(p)).consent,true);
  assert.equal(calls().some(c=>c.args[0]==='login'||c.args[0]==='agent-management'),false);
  const r=await service.red.connect({...p,allow:true});
  assert.ok(r.loginId);
  assert.throws(()=>service.red.poll({...p,...r,session:'other'}),code('EXPIRED'));
  let sawCode=false;
  for(let i=0;i<80;i++){
    const poll=service.red.poll({...p,...r});
    if(poll.userCode==='123456' && poll.image.startsWith('data:image/png'))sawCode=true;
    if(poll.state==='ready')break;
    await new Promise(resolve=>setTimeout(resolve,30));
  }
  assert.ok(sawCode);
  assert.equal(service.red.poll({...p,...r}).state,'ready');
  assert.equal((await service.red.connect(p)).ready,true);
  assert.equal(calls().filter(c=>c.args[0]==='login').length,1);
  assert.ok(!JSON.stringify(service.record(service.current(S))).includes('123456'));
  assert.ok(calls().filter(c=>c.name==='redminitool').every(c=>c.cwd===fs.realpathSync(dir)));
  assert.equal((await service.red.disable({...p,allow:true})).disabled,true);
  assert.equal((await service.red.connect(p)).consent,true);
});
test('小红书取消扫码可清除二维码，不能跨项目授权',async()=>{
  redMode({loggedIn:false,scan:20000});
  const p=redContext();
  await assert.rejects(service.red.connect({...p,gameKey:'other'}),code('STALE'));
  const r=await service.red.connect(p);
  assert.equal(service.red.poll({...p,...r,cancel:true}).state,'failed');
  assert.equal(service.red.poll({...p,...r}).image,undefined);
  assert.equal(writes().length,0);
});
test('小红书预览复用包与图标，提审单独确认，回执只记已提审，重复请求拦截',async()=>{
  const p=await redForm();
  const r=await redRun({...p,preview:true});
  assert.ok(r.previewImage,r.message);
  assert.equal(writes().length,2);
  const result=await redRun(p);
  assert.equal(result.appId,'red-id',result.message);
  assert.equal(writes().length,3);
  assert.equal(service.view(service.current(S),service.platform('xiaohongshu')).headline,'已提交审核');
  await assert.rejects(service.red.prepare(p),code('DUPLICATE'));
  assert.equal(calls().filter(c=>c.args[0]==='submit'&&c.args.includes('--yes')).length,1);
});
test('小红书重名、未选定价、版本未递增和账号切换均阻止提审',async()=>{
  const apps=[{appId:'old',appName:'测试游戏',version:'1.0.0',status:2}];
  const p=await redForm({apps});
  await assert.rejects(service.red.prepare({...p,fields:{...p.fields,priceMode:''}}),/首次发布/);
  await assert.rejects(service.red.prepare(p),code('DUPLICATE'));
  p.fields.appId='old';
  await assert.rejects(service.red.prepare(p),/版本号/);
  p.fields.version='1.0.1';
  const pre=await service.red.prepare(p);
  assert.match(pre.confirm.body,/沿用原收费/);
  redMode({apps,creator:'other'});
  await assert.rejects(service.red.start({...p,ticket:pre.ticket}),code('ACCOUNT_CHANGED'));
  assert.equal(writes().length,0);
});
test('小红书上传文件摘要异常不提交，提审断网不重投',async()=>{
  const p=await redForm({mismatch:true});
  const a=await redRun(p);
  assert.equal(a.state,'failed');
  assert.match(a.message,/回执/);
  redMode({uncertain:true});
  const b=await redRun(p);
  assert.equal(b.state,'unknown');
  await assert.rejects(service.red.prepare(p),code('UNKNOWN_RESULT'));
  const game = service.current(S);
  const pendingId = last('xiaohongshu').id;
  assert.ok(fs.statSync(service.exportPackage(S, 'xiaohongshu').file).size > 0);
  await assert.rejects(service.red.prepare(p),code('UNKNOWN_RESULT'));

  const exportAttempt = last('xiaohongshu');
  service.updateRecord(game, 'xiaohongshu', (item) => {
    for (let i = 0; i < 60; i++) item.attempts.push({ ...exportAttempt, id: 'export-' + i });
  });
  assert.equal(service.view(game, service.platform('xiaohongshu')).next.kind, 'unknown');
  assert.equal(service.attempts(game, 'xiaohongshu').find((attempt) => attempt.id === pendingId).state, 'unknown');
  assert.equal(service.resolveUnknown(S, 'xiaohongshu', false).ok, true);
  assert.equal(service.attempts(game, 'xiaohongshu').find((attempt) => attempt.id === pendingId).state, 'failed');
  assert.equal(service.resolveUnknown(S, 'xiaohongshu', false).ok, false);
  await service.red.prepare(p);
});
test('小红书执行已确认票据前仍会核对未决提审', async () => {
  const p = await redForm();
  const { ticket } = await service.red.prepare(p);
  const game = service.current(S);
  service.updateRecord(game, 'xiaohongshu', (item) => item.attempts.push({
    id: 'prior-submission', step: 'redSubmit', state: 'unknown',
  }));
  service.exportPackage(S, 'xiaohongshu');
  await assert.rejects(service.red.start({ ...p, ticket }), code('UNKNOWN_RESULT'));
  assert.equal(writes().length, 0);
});

test('小红书切换登录账号前单独确认，确认后才退出并开始扫码',async()=>{
  redMode({scan:20000});
  const p={...redContext(),switchAccount:true};
  assert.equal((await service.red.connect(p)).logoutConsent,true);
  assert.equal(calls().some(c=>c.args[0]==='logout'),false);
  const r=await service.red.connect({...p,logout:true});
  assert.ok(r.loginId);
  assert.equal(calls().filter(c=>c.args[0]==='logout').length,1);
  service.red.poll({...p,...r,cancel:true});
});
test('小红书试玩无需封面、图标、定价与提审信息，且不创建作品',async()=>{
  redMode();
  const p=redContext();
  const {formId}=await service.red.form(p);
  const fields={appName:'云轨飞驰',version:'1.0.0'};
  const r=await redRun({...p,formId,preview:true,fields});
  assert.ok(r.previewImage,r.message);
  assert.equal(writes().length,1);
  assert.equal(calls().some(c=>c.args[0]==='submit'),false);
  await assert.rejects(service.red.prepare({...p,formId,fields}),/简介/);
});
test('小红书从本地资料建议短简介，草稿按作者隔离，定价和授权不自动恢复',async()=>{
  put('game.json',JSON.stringify({title:'云轨飞驰',hint:'压绿箭头加速 · 连续避障 · 飞跃断桥'}));
  redMode();
  const p=redContext();
  const f=await service.red.form(p);
  assert.equal(f.defaults.slogan,'压绿箭头加速，连续避障');
  service.red.saveDraft({...p,formId:f.formId,fields:{appName:'云轨飞驰',version:'1.0.2',slogan:'三连加速',category:'game',reward:true,priceMode:'paid',userCode:'private',authorizations:['apiCloudStore']}});
  const again=await service.red.form(p);
  assert.deepEqual(again.draft,{appId:'',appName:'云轨飞驰',version:'1.0.2',slogan:'三连加速',category:'game'});
  redMode({creator:'other'});
  assert.equal((await service.red.form(p)).draft,undefined);
});
test('小红书根据同账号同作品同版本显示审核结果，旧版本在线不代表新版本通过',async()=>{
  const p=await redForm();
  service.red.saveDraft(p);
  const r=await redRun(p);
  assert.equal(r.appId,'red-id',r.message);
  const refreshed=await service.red.form(p);
  assert.equal(refreshed.lastSubmitted,true);
  assert.equal(refreshed.draft,undefined);
  const q={...p,formId:refreshed.formId,appId:r.appId};
  for(const [version,auditStatus,expected] of [['0.1.0',2,'different'],['1.0.0',1,'reviewing'],['1.0.0',3,'rejected'],['1.0.0',2,'live']]){
    redMode({apps:[{appId:q.appId,status:2,version,auditStatus}]});
    assert.equal((await service.red.reviewStatus(q)).phase,expected);
  }
  assert.equal(service.view(service.current(S),service.platform('xiaohongshu')).headline,'已上线');
  redMode({creator:'other'});
  await assert.rejects(service.red.reviewStatus(q),code('ACCOUNT_CHANGED'));
  assert.equal(calls().filter(c=>c.args[0]==='submit'&&c.args.includes('--yes')).length,1);
});
test('小红书只分类提审失败原因，不输出服务端原文',()=>{
  const {classification,explain}=require('../../game-publisher/worker/red-submit.cjs');
  assert.equal(classification({code:0,success:true}),null);
  const sample=classification({code:123,msg:'需要实名认证 private-value'});
  assert.deepEqual(sample,{reason:'realname',code:'123'});
  assert.deepEqual(classification({success:false,code:'private-value',message:'secret'}),{reason:'unknown',code:''});
  assert.match(explain('RED_SUBMIT_REASON:realname:123\n'),/实名认证/);
  assert.doesNotMatch(explain('generic private-value'),/private-value/);
});
test('小红书原样重试需匹配已确认内容，拒绝价格变动、重复请求和未明确失败的请求',async()=>{
  const p=await redForm({redReject:true});
  const req={...redContext(),title:p.fields.appName,version:p.fields.version,choices:{priceMode:'free',reward:false,advancedAbilities:[],authorizations:[]}};
  await assert.rejects(service.red.retry(req),code('NOT_RETRYABLE'));
  service.red.saveDraft(p);
  const result=await redRun(p);
  assert.equal(result.state,'failed');assert.match(result.message,/实名认证/);
  await assert.rejects(service.red.retry({...req,choices:{...req.choices,reward:true}}),code('STALE'));
  redMode({apps:[{appId:'duplicate',appName:p.fields.appName}]});
  await assert.rejects(service.red.retry(req),code('DUPLICATE'));
  redMode({redReject:true});
  assert.equal((await service.red.retry(req)).state,'failed');
  await assert.rejects(service.red.retry(req),code('NOT_RETRYABLE'));
  assert.equal(calls().filter(c=>c.args[0]==='submit'&&c.args.includes('--yes')).length,2);
});

test('小红书对话卡片首次打开才启动扫码，重载只恢复同一张码，进度入口不触发登录',async()=>{
  const ui=require('../../game-publisher/worker/red-session.cjs');
  const p=redContext();
  redMode({loggedIn:false,scan:20000});
  const status=await ui.open(service,{...p,status:true});
  assert.ok(status.html.includes('redResume'));
  assert.deepEqual(await service.red.connect({...p,resume:true}),{needsLogin:true});
  assert.equal(calls().some(c=>c.args[0]==='login'),false);
  const {html}=await ui.open(service,p);
  const {loginId}=await service.red.connect({...p,resume:true});
  assert.ok(loginId);
  try{
    assert.ok(!html.includes(loginId)&&!html.includes('123456')&&!html.includes(dir));
    assert.ok(!ui.page({title:'</script><script>unexpected()</script>'},'flow',false).includes('<script>unexpected()'));
    await assert.rejects(service.red.connect({...p,flow:'other',resume:true}),code('BUSY'));
    assert.throws(()=>service.red.poll({...p,flow:'other',loginId}),code('EXPIRED'));
    const same=await service.red.connect({...p,resume:true});
    assert.equal(same.loginId,loginId);
  }finally{
    service.red.poll({...p,loginId,cancel:true});
    await service.red.login.closed;
  }
  assert.equal(writes().length,0);
});
test('小红书不同卡片互不覆盖表单，不能跨卡片保存、提交或读取试玩码',async()=>{
  const p=await redForm();
  const f2=await service.red.form({...p,flow:'card2'});
  assert.notEqual(f2.formId,p.formId);
  assert.throws(()=>service.red.saveDraft({...p,flow:'card2'}),code('EXPIRED'));
  assert.throws(()=>service.red.result({...p,flow:'card2'}),code('EXPIRED'));
  await assert.rejects(service.red.prepare({...p,flow:'card2'}),code('EXPIRED'));
  assert.equal(service.red.saveDraft(p).saved,true);
  assert.equal(writes().length,0);
});
test('小红书发布直接返回对话页面，页面查询无法写入，正式提审需要独立确认',async()=>{
  const game={title:'游戏',key:'0123456789abcdef',dir},log=[];
  let response,entry,confirmed=false;
  const cindy={
    onHostMessage(fn){entry=fn;},send(m){response=m;},
    confirm:async()=>({ok:true,confirmed}),
    taskView:async()=>assert.fail('不应打开工作台'),
    node:{request:async({method,params})=>{
      log.push({method,params});
      const value=({state:{game},redPage:{html:'<main>test</main>'},redPoll:{image:'secret',userCode:'123456'},
        redPrepare:{ticket:'once',confirm:{body:'确认提审'}},redStart:{attemptId:'ok'},redSave:{saved:true}})[method];
      return {ok:true,result:{ok:true,value}};
    }}
  };
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8'),{
    cindy,crypto:require('node:crypto'),BroadcastChannel:class{postMessage(){}},setTimeout(){}});
  const invoke=async(tool,args,ro=false)=>{
    await entry({type:'tool-call',tool,callId:'one',args:{...args,session_context:{session_id:S,workdir_is_local:true,workdir_is_read_only:ro}}});
    return response.result;
  };
  const card=await invoke('publish_game',{platform:'xiaohongshu'});
  assert.equal(card._meta.view.html,'<main>test</main>');
  assert.equal(card.structuredContent.state,'awaiting_user');
  const {flow,gameKey}=log.at(-1).params;
  const q={flow,gameKey,action:'redPoll',loginId:'k',cancel:true,session:'fake'};
  const r=await invoke('red_session_read',q);
  assert.equal(r._meta.data.userCode,'123456');
  assert.doesNotMatch(JSON.stringify(r.content),/123456|secret/);
  assert.equal(log.at(-1).params.session,S);
  assert.equal(log.at(-1).params.cancel,undefined);
  const request={flow,gameKey,action:'redPublish',formId:'form',preview:false,fields:{}};
  assert.equal((await invoke('red_session_read',request)).isError,true);
  assert.equal((await invoke('red_session_action',request,true)).isError,true);
  assert.equal((await invoke('red_session_action',request))._meta.code,'CANCELLED');
  assert.ok(!log.some(x=>x.method==='redStart'));
  confirmed=true;
  assert.equal((await invoke('red_session_action',request))._meta.data.attemptId,'ok');
  assert.equal(log.at(-1).params.flow,flow);
  assert.equal(log.at(-1).params.ticket,'once');
});

test('小红书对话重载恢复正在上传的任务和试玩码，无第二次上传',async()=>{
  const p={...await redForm(),preview:true};
  const pre=await service.red.prepare(p);
  const {attemptId}=await service.red.start({...p,ticket:pre.ticket});
  const job=service.running.get(p.gameKey+'/xiaohongshu').job;
  const q={...p,resumeJob:true};
  assert.equal((await service.red.form(q)).recover,attemptId);
  await job;
  const form=await service.red.form(q);
  assert.equal(form.recover,attemptId);
  assert.ok(service.red.result({...p,attemptId}).previewImage);
  assert.equal((await service.red.form({...q,flow:'other'})).recover,undefined);
  assert.equal(calls().filter(c=>c.args[0]==='preview'&&c.args.includes('--yes')).length,1);
});

test('小红书扫码后主动跟进原对话，卡片未挂载也能核对版本，重载和轮询只通知一次',async()=>{
  const ui=require('../../game-publisher/worker/red-session.cjs');
  const p=await redForm();
  const done=await redRun(p);
  const base=writes().length;
  redMode({loggedIn:false,scan:100,apps:[{appId:done.appId,version:'1.0.0',auditStatus:1,status:1}]});
  let entry,received;
  const sent=[];
  const cindy={onHostMessage(fn){entry=fn;},targets:{async send(m){sent.push(m);return {accepted:true,taskId:S};}},
    node:{async request({method,params}){
      assert.equal(method,'redLoginReceipt');
      const value=await service.red.loginReceipt(params);
      return {ok:true,result:{ok:true,value}};
    }}};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8'),{
    cindy,crypto:require('node:crypto'),BroadcastChannel:class{postMessage(){}},console});
  const event=new Promise(resolve=>{service.red.onSessionLogin=params=>resolve({type:'event',name:'node-notification',method:'red.session.login',params});});
  await ui.open(service,redContext());
  await service.red.login.closed;
  received=await event;
  assert.deepEqual(received.params,redContext());
  assert.equal(await service.red.loginReceipt({...p,session:'other'}),null);
  await Promise.all([entry(received),entry(received)]);
  await service.red.connect({...p,resume:true});
  await entry(received);
  assert.equal(sent.length,1);
  assert.equal(sent[0].target.kind,'task');
  assert.equal(sent[0].target.id,S);
  assert.equal(sent[0].delivery,'steer');
  assert.match(sent[0].text,/登录成功.*1\.0\.0.*正在审核/);
  assert.doesNotMatch(JSON.stringify(sent),/123456|data:image|author1|auth-qr|登录二维码/);
  assert.ok(!JSON.stringify(sent).includes(service.red.login.id));
  assert.equal(writes().length,base);
  assert.equal(service.view(service.current(S),service.platform('xiaohongshu')).headline,'审核中');
});
test('小红书扫码跟进隔离工作台、取消、换项目和不同账号',async()=>{
  const p=redContext(),events=[];
  service.red.onSessionLogin=m=>events.push(m);
  redMode({loggedIn:false,scan:100});
  await service.red.connect(p);
  await service.red.login.closed;
  assert.equal(events.length,0);
  redMode({loggedIn:false,scan:2000});
  const r=await service.red.connect({...p,sessionCard:true});
  service.red.poll({...p,...r,cancel:true});
  await service.red.login.closed;
  assert.equal(events.length,0);
  redMode({loggedIn:false,scan:100});
  await service.red.connect({...p,sessionCard:true});
  await service.red.login.closed;
  service.useSample(S);
  assert.equal(await service.red.loginReceipt(events[0]),null);
  service.bind(S,dir);
  service.updateRecord(service.current(S),'xiaohongshu',item=>{item.red={owner:'someone-else',appId:'not-ours',version:'1.0.0'};});
  redMode({loggedIn:false,scan:100});
  await service.red.connect({...p,sessionCard:true});
  await service.red.login.closed;
  const claim=await service.red.loginReceipt(events[1]);
  assert.equal(claim.phase,'otherAccount');
  assert.equal(claim.version,undefined);
  assert.equal(calls().filter(c=>c.args.includes('not-ours')).length,0);
});

test('小红书提审保留 set_platform_material 配置的 PNG 图标和 JPEG 封面扩展名',async()=>{
  const p=await redForm();
  const filePath=path.join(root,'red-icon.png');
  fs.writeFileSync(filePath,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
  service.setPlatformMaterial(S,{platform:'xiaohongshu',kind:'icon',filePath});
  const result=await redRun(p);
  assert.equal(result.state,'done',result.message);
  const images=calls().filter(c=>c.name==='redminitool'&&c.args[0]==='upload'&&c.args.includes('--yes')&&c.args.includes('image'));
  assert.deepEqual(images.map(c=>path.basename(c.args[c.args.indexOf('--file')+1])),['icon.png','cover.jpg']);
  const {key:gameKey}=service.current(S);
  const poster=service.releasePoster(S,{gameKey,platform:'xiaohongshu'});
  assert.match(poster.data,/^data:image\/jpeg;base64,/);
  assert.equal(poster.key,service.releasePoster(S,{gameKey,platform:'xiaohongshu'}).key);
  service.useSample(S);
  assert.throws(()=>service.releasePoster(S,{gameKey,platform:'xiaohongshu'}),code('STALE'));
});
test('小红书审核进度在手机卡片显示实际状态，进入对话时不打开工作台',async()=>{
  const platform={id:'xiaohongshu',name:'小红书',headline:'审核中',tone:'done',workId:'red-id',next:{kind:'red',label:'查看审核进度'}};
  const h=cardHarness(platform);
  const sent=[];
  h.cindy.targets={send:async m=>{sent.push(m);return {accepted:true};}};
  await h.click('trial:original');
  const row=h.lastCard().split('<button ').find(s=>s.includes(h.release('show'))).split('</button>')[0];
  assert.ok(row.includes('审核中')&&!row.includes('已上线')&&!row.includes('data-ghost-restore-workspace'));
  await h.click(h.release('show'));
  const action=h.lastCard().split('<button ').find(s=>s.includes(h.release('red'))).split('</button>')[0];
  assert.ok(action.includes('查看审核进度')&&!action.includes('data-ghost-restore-workspace'));
  await h.click(h.release('red'));
  assert.equal(sent.length,1);
  assert.equal(sent[0].target.id,S);
  assert.match(sent[0].text,/step=status/);
  assert.ok(!h.requests.some(r=>r.method==='publishSession'||r.method==='redStart'));
});

const {ItchSession,target:itchTarget}=require('../../game-publisher/worker/itch-session.cjs');
const itchCli=require('../../game-publisher/platforms/itch.cjs');
const {oauthURL}=require('../../game-publisher/worker/itch-login.cjs');

test('itch.io 只接受作品网址、合法频道及 butler 官方回调',()=>{
  assert.equal(itchTarget({project:'https://Artist.itch.io/demo/'}).project,'artist/demo');
  assert.equal(itchTarget({project:'artist/demo'}).channel,'html5');
  for(const project of ['https://x.itch.io.evil.com/game','artist/demo?key=123','--help/demo','a/b:c','a/../b']){
    assert.throws(()=>itchTarget({project}),code('INVALID'));
  }
  for(const channel of ['--help','foo:bar','with space'])assert.throws(()=>itchTarget({project:'a/b',channel}),code('INVALID'));
  const url='https://itch.io/user/oauth?client_id=butler&response_type=token&scope=wharf&redirect_uri=http%3A%2F%2F127.0.0.1%3A45678%2Foauth%2Fcallback';
  assert.ok(oauthURL(url));
  assert.equal(oauthURL(url.replace('127.0.0.1','evil.com')),null);
  assert.equal(oauthURL(url+'&scope=other'),null);
  assert.equal(oauthURL(url.replace('itch.io','itch.io.evil.org')),null);
});

test('itch.io 支持无 CLI 导出，独立 iframe 启动仅修改目标副本',async()=>{
  const js='const embedded=parent!==window;\nconst session={running:!embedded};\n// __g:1 __h';
  put('game.js',js);
  const g=service.current(S);
  assert.match(service.analyse(g,'itch').files.get('game.js').toString(),/embedded=false/);
  assert.equal(fs.readFileSync(path.join(dir,'game.js'),'utf8'),js);
  assert.equal(service.analyse(g,'taptap').files.get('game.js').toString(),js);
  const r=await service.publishSession(S,{platform:'itch',exportOnly:true});
  assert.equal(r.mode,'export');
  assert.ok(fs.existsSync(r.file));
  assert.equal(writes().length,0);
  await assert.rejects(service.publishSession(S,{platform:'itch',step:'upload'}),code('BAD_STEP'));
  await assert.rejects(service.prepareAction(S,'itch','itchPush',g.key),code('BAD_STEP'));
  assert.ok(itchCli.checks(new Map([['a'.repeat(241),Buffer.from('')],['secret.pem',Buffer.from('')]])).every(i=>i.level==='error'));
});

function itchSetup(t) {
  const p={session:S,gameKey:service.current(S).key,flow:require('node:crypto').randomUUID(),project:'artist/demo',channel:'html5',version:'1.2.3'};
  const fake={identity:'A',head:null,writes:[],pending:null};
  t.mock.method(itchCli,'find',()=>({command:'butler',prefix:[]}));
  t.mock.method(itchCli,'verify',async()=>({direct:true,issues:[],verification:'butler-dry-run'}));
  const app=new ItchSession(service,{identity:()=>fake.identity,run:async(tool,args)=>{
    const json=value=>({code:0,stdout:'{"type":"log"}\n'+JSON.stringify({type:'result',value})+'\n',stderr:''});
    if(args[1]==='status')return json({target:'artist/demo',channels:[{name:'html5',head:fake.head,pending:fake.pending}]});
    fake.writes.push(args);
    return fake.response||json({buildId:321,skipped:false,dryRun:false,channel:'html5'});
  }});
  app.open(p);
  return {app,p,fake};
}
test('itch.io 授权跟进仅一次，进度卡、跨会话和过期卡均不能写入',async t=>{
  const {app,p}=itchSetup(t);
  let finish,notifications=0;
  app.login=(tool,done)=>{finish=done;return {started:Promise.resolve({url:'https://itch.io'})};};
  app.notify=()=>notifications++;
  await app.connect(p);finish(true);
  assert.equal(notifications,1);
  assert.ok(app.receipt(p).ref);
  assert.ok(!app.receipt(p).ref);
  assert.throws(()=>app.state({...p,session:'another'}),code('STALE'));
  const q={...p,flow:'read',status:true};
  app.open(q);
  await assert.rejects(app.prepare(q),code('READ_ONLY'));
  assert.throws(()=>app.connect(q),code('READ_ONLY'));
  app.flows.get(p.flow).expires=0;
  assert.throws(()=>app.state(p),code('STALE'));
});

test('itch.io 确认绑定账号、频道、包指纹与本地源文件，过期或并发更新不能上传',async t=>{
  const {app,p,fake}=itchSetup(t);
  let a=await app.prepare(p);
  fake.identity='B';
  await assert.rejects(app.start({...p,ticket:a.ticket}),code('STALE'));
  a=await app.prepare(p);
  fake.head={id:123,state:'completed'};
  await assert.rejects(app.start({...p,ticket:a.ticket}),code('STALE'));
  a=await app.prepare(p);
  fs.appendFileSync(service.record(service.current(S)).platforms.itch.build.path,'changed');
  await assert.rejects(app.start({...p,ticket:a.ticket}),code('STALE'));
  a=await app.prepare(p);
  put('game.js','new game');
  await assert.rejects(app.start({...p,ticket:a.ticket}),code('STALE'));
  fake.pending={id:456};
  await assert.rejects(app.prepare(p),code('BUSY'));
  assert.equal(fake.writes.length,0);
});

test('itch.io 上传和状态回读、重复防护、频道可见性保持独立',async t=>{
  const {app,p,fake}=itchSetup(t);
  const a=await app.prepare(p);
  assert.match(a.confirm.body,/artist\.itch\.io\/demo/);
  assert.equal(fake.writes.length,0);
  await app.start({...p,ticket:a.ticket});
  await app.lastJob;
  assert.equal(fake.writes.length,1);
  assert.deepEqual(fake.writes[0].slice(3),['artist/demo:html5','--if-changed','--userversion','1.2.3']);
  assert.equal(last('itch').receipt.buildId,321);
  fake.head={id:321,state:'completed'};
  await assert.rejects(app.start({...p,ticket:a.ticket}),code('STALE'));
  await assert.rejects(app.prepare(p),code('DUPLICATE'));
  assert.doesNotMatch(service.view(service.current(S),itchCli).headline,/已上线/);
  assert.equal(fake.writes.length,1);
});

test('itch.io 中断后禁止重发，CLI 日志和授权信息不写入回执',async t=>{
  const {app,p,fake}=itchSetup(t);
  fake.response={code:1,timedOut:true,stdout:'secret',stderr:'secret'};
  const a=await app.prepare(p);
  await app.start({...p,ticket:a.ticket});await app.lastJob;
  assert.equal(last('itch').state,'unknown');
  assert.doesNotMatch(JSON.stringify(last('itch')),/secret/);
  await assert.rejects(app.prepare(p),code('UNKNOWN_RESULT'));
  assert.equal(fake.writes.length,1);
});

test('itch.io 重启后允许原会话恢复卡片，进度卡仍为只读，旧上传确认失效',async t=>{
  const {app,p}=itchSetup(t);
  const view={...p,flow:require('node:crypto').randomUUID(),status:true};
  app.open(view);
  const {ticket}=await app.prepare(p);
  app.open({...p,flow:require('node:crypto').randomUUID()});
  const bindings=fs.readFileSync(app.cardsFile,'utf8');
  assert.ok(!bindings.includes(ticket) && !bindings.includes(p.project));
  const restarted=new ItchSession(newService());
  assert.equal(restarted.state(p).installed,true);
  assert.throws(()=>restarted.get({...p,session:'other'}),code('STALE'));
  assert.throws(()=>restarted.get(view,true),code('READ_ONLY'));
  await assert.rejects(restarted.start({...p,ticket}),code('STALE'));
  service.useSample(S);
  assert.throws(()=>restarted.get(p),code('STALE'));
});

test('itch.io 上传回执早于频道列表更新时不重复推包；不同频道可独立上传',async t=>{
  const {app,p,fake}=itchSetup(t);
  const {ticket}=await app.prepare(p);
  await app.start({...p,ticket});await app.lastJob;
  assert.equal(last('itch').receipt.buildId,321);
  await assert.rejects(app.prepare(p),code('PENDING_RECEIPT'));
  fake.head={id:310,state:'completed'};
  await assert.rejects(app.prepare(p),code('PENDING_RECEIPT'));
  const other=await app.prepare({...p,channel:'html5-test'});
  assert.match(other.confirm.body,/html5-test/);
  assert.equal(fake.writes.length,1);
});

test('itch.io 从手机发布入口进入对话，不恢复工作台',async()=>{
  const h=cardHarness({id:'itch',name:'itch.io',headline:'连接 itch.io',tone:'ready',next:{kind:'cindy',task:'itch',label:'在对话中发布'}});
  await h.click('trial:original');
  const row=h.lastCard().split('<button ').find(s=>s.includes(h.release('show'))).split('</button>')[0];
  assert.ok(!row.includes('data-ghost-restore-workspace'));
  await h.click(h.release('show'));
  const action=h.lastCard().split('<button ').find(s=>s.includes(h.release('itch'))).split('</button>')[0];
  assert.ok(!action.includes('data-ghost-restore-workspace'));
  const messages=[];
  h.cindy.targets={send:async m=>{messages.push(m);return {accepted:true};}};
  await h.click(h.release('itch'));
  assert.equal(messages.length,1);
  assert.equal(messages[0].target.id,S);
  assert.match(messages[0].text,/publish_game\(platform="itch"\)/);
  assert.ok(!h.requests.some(r=>r.method==='itchStart'||r.method==='publishSession'));
});

test('itch.io 上传后构建失败时允许修复重试，不误判与已成功版本重复',async t=>{
  const {app,p,fake}=itchSetup(t);
  const {ticket}=await app.prepare(p);
  await app.start({...p,ticket});await app.lastJob;
  fake.head={id:321,state:'failed'};
  await assert.rejects(app.prepare(p),code('BUILD_FAILED'));
  fake.pending=fake.head;
  fake.head={id:300,state:'completed'};
  await assert.rejects(app.prepare(p),code('BUILD_FAILED'));
  put('game.js','changed');
  assert.ok((await app.prepare(p)).ticket);
});

test('itch.io 拒绝项目不明确的回执和确认期间被替换的频道',async t=>{
  const {app,p,fake}=itchSetup(t);
  let value={channels:[]};
  app.run=async()=>({code:0,stdout:JSON.stringify({type:'result',value}),stderr:''});
  await assert.rejects(app.prepare(p),code('REMOTE'));
  value={target:p.project,channels:[null]};
  await assert.rejects(app.prepare(p),code('REMOTE'));
  value.channels=[{name:p.channel,uploadId:1}];
  const {ticket}=await app.prepare(p);
  value.channels[0].uploadId=2;
  await assert.rejects(app.start({...p,ticket}),code('STALE'));
  assert.equal(fake.writes.length,0);
});

test('平台级 game.json 标题在 check/build 中生效且 TapTap 状态透出 liveUrl 与 application',async()=>{
  makePlay();
  const {dir:work}=service.startEdit(S,'taptap');
  const meta=JSON.parse(fs.readFileSync(path.join(work,'game.json'),'utf8'));
  meta.title='平台定制版名';
  fs.writeFileSync(path.join(work,'game.json'),JSON.stringify(meta));
  service.saveEdit(S,'taptap');

  const checked=service.check(S,'taptap');
  assert.equal(checked.gameTitle,'平台定制版名');
  const origChecked=service.check(S);
  assert.equal(origChecked.gameTitle,'小测试');

  const built=await service.build(S,'taptap');
  assert.equal(built.ok,true);
  assert.equal(built.gameTitle,'平台定制版名');

  const pub=await service.publishSession(S,{platform:'taptap',step:'publish',submitForReview:true});
  assert.equal(pub.ok,true);
  const st=await service.state(S);
  const tap=st.platforms.find(p=>p.id==='taptap');
  assert.equal(tap.liveUrl,'https://example.test/g/g1');
  assert.equal(tap.application?.status,'queued');
  assert.equal(tap.application?.position,12);
});

test('工作台默认跟随宿主外观并支持浅色/深色/跟随宿主切换与平台暗色主题',async()=>{
  const root=path.join(__dirname,'../../game-publisher');
  const html=fs.readFileSync(path.join(root,'ui/task.html'),'utf8');
  const css=fs.readFileSync(path.join(root,'ui/theme.css'),'utf8');
  const js=fs.readFileSync(path.join(root,'ui/task.js'),'utf8');
  assert.match(html,/id="theme-toggle"/);
  assert.match(html,/src="\/ui\/i18n\.js"/);
  assert.match(css,/:root\[data-dark\]/);
  assert.match(css,/:root\[data-dark\]\s+#work\[data-platform=bilibili\]/);
  assert.match(css,/:root\[data-dark\]\s+#work\[data-platform=xiaohongshu\]/);
  assert.match(css,/:root\[data-dark\]\s+#work\[data-platform=taptap\]/);
  assert.match(js,/themePref\s*=\s*['"]auto['"]/);
  assert.match(js,/function\s+setThemePref\(/);
  assert.match(js,/function\s+syncThemeToggle\(/);
});

test('四语本地化（zh-CN/en/ja/ko）：宿主驱动卡片翻译与工作台可逆切语且无 navigator.language',async()=>{
  const root=path.join(__dirname,'../../game-publisher');
  const i18nSrc=fs.readFileSync(path.join(root,'ui/i18n.js'),'utf8');
  const mainSrc=fs.readFileSync(path.join(root,'main.js'),'utf8');
  const taskSrc=fs.readFileSync(path.join(root,'ui/task.js'),'utf8');
  assert.doesNotMatch(i18nSrc,/navigator\.language/);
  assert.doesNotMatch(mainSrc,/navigator\.language/);
  assert.doesNotMatch(taskSrc,/navigator\.language/);

  const textNode={nodeValue:'原版游戏',parentElement:{tagName:'SPAN',closest:()=>null}};
  const mockDoc={
    documentElement:{lang:''},title:'',readyState:'complete',
    body:{querySelectorAll:()=>[]},
    createTreeWalker:()=>{let done=false;return {nextNode:()=>done?null:(done=true,textNode)};},
  };
  const ctx={window:{},document:mockDoc,NodeFilter:{SHOW_TEXT:4},localStorage:{getItem:()=>null,setItem(){}},location:{search:''}};
  ctx.window=ctx;
  require('node:vm').runInNewContext(i18nSrc,ctx);
  const api=ctx.GP_I18N;
  assert.equal(api.normalizeLocale('en-US'),'en');
  assert.equal(api.normalizeLocale('ja-JP'),'ja');
  assert.equal(api.normalizeLocale('ko-KR'),'ko');
  assert.equal(api.normalizeLocale('zh-Hans'),'zh-CN');
  api.setHostLocale('en-US');
  assert.equal(api.getLocale(),'en');
  assert.equal(api.t('原版游戏'),'Original Game');
  assert.equal(textNode.nodeValue,'Original Game');
  assert.equal(api.t('外观'),'Theme');
  api.setPref('ja');
  assert.equal(textNode.nodeValue,'オリジナル版');
  assert.equal(api.t('外观'),'外観');
  api.setPref('ko');
  assert.equal(textNode.nodeValue,'원본 게임');
  assert.equal(api.t('外观'),'테마');
  api.setPref('zh-CN');
  assert.equal(textNode.nodeValue,'原版游戏');

  for(const [hostLocale,expectedPlay,expectedWall] of [
    ['en-US','Play','5 sizes'],
    ['ja-JP','プレイ','5画面'],
    ['ko-KR','플레이','5화면'],
    ['zh-CN','试玩','五屏'],
  ]){
    const sent=[];
    const cindyStub={
      onHostMessage(){},
      send:m=>sent.push(m),
      request:async({kind})=>kind==='app-context'?{ok:true,context:{uiLocale:hostLocale,theme:'dark'}}:{ok:false},
      taskView:async()=>({ok:true}),
      node:{request:async({method})=>method==='state'
        ?{ok:true,result:{ok:true,value:{game:{key:'0123456789abcdef',title:'Demo',dir},platforms:[]}}}
        :{ok:true,result:{ok:true,value:{}}}
      },
    };
    const {tool,handle}=require('node:vm').runInNewContext(mainSrc+'\n;({tool,handle})',{
      cindy:cindyStub,crypto:require('node:crypto'),BroadcastChannel:class{postMessage(){}},setTimeout(){},
    });
    const appCtx=await handle('appContext',{});
    assert.equal(appCtx.locale,api.normalizeLocale(hostLocale));
    assert.equal(appCtx.theme,'dark');
    await tool({tool:'open_workbench',callId:`loc-${hostLocale}`,args:{session_context:{session_id:S,workdir_is_local:true}}});
    const card=sent.find(m=>m.type==='card-update'&&m.callId===`loc-${hostLocale}`);
    assert.ok(card&&card.html.includes(expectedPlay),`${hostLocale} card should include ${expectedPlay}`);
    assert.ok(card&&card.html.includes(expectedWall),`${hostLocale} card should include ${expectedWall}`);
  }
});

test('binary-dependencies 使用合规 vendor/playwright-core 路径且内置 taptap-play CLI 与 XD_QUALITY_BROWSER 透传正常',async()=>{
  const root=path.join(__dirname,'../../game-publisher');
  const deps=JSON.parse(fs.readFileSync(path.join(root,'binary-dependencies.json'),'utf8'));
  const targets=deps.dependencies.flatMap(d=>d.assets.flatMap(a=>a.files.map(f=>f.target)));
  assert.ok(targets.length>=10);
  for(const target of targets){
    assert.match(target,/^vendor\/playwright-core\//);
  }
  const cliSrc=fs.readFileSync(path.join(root,'worker/play/taptap-play.mjs'),'utf8');
  assert.match(cliSrc,/SDK_VERSION\s*=\s*['"]1\.10\.0['"]/);
  const toolsMod=require('../../game-publisher/worker/tools.cjs');
  const res=await toolsMod.run(
    {command:process.execPath,prefix:[]},
    ['-e','process.stdout.write(process.env.XD_QUALITY_BROWSER||"")'],
    {browser:'/mock/chromium'}
  );
  assert.equal(res.code,0);
  assert.equal(res.stdout,'/mock/chromium');
});

test('B 站白名单未开通时对话发布卡片渲染 kind=link 权限申请外链，并拒绝非 https 链接',async()=>{
  setMode({toy:{denied:true}});
  await service.state(S,{refresh:true});
  await Promise.all([...service.statuses.values()].map(entry=>entry.promise));
  const realState=await service.state(S);
  const bili=realState.platforms.find(p=>p.id==='bilibili');
  assert.equal(bili.next?.kind,'link');
  assert.equal(bili.next?.url,'https://www.bilibili.com/toy/intro');

  const mainSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8');
  const sent=[];
  let activeState=realState;
  const {releaseCard}=require('node:vm').runInNewContext(mainSrc+'\n;({releaseCard})',{
    cindy:{
      onHostMessage(){},
      send:m=>sent.push(m),
      request:async()=>({ok:true,context:{uiLocale:'zh-CN',theme:'light'}}),
      taskView:async()=>({ok:true}),
      node:{request:async({method})=>method==='state'
        ?{ok:true,result:{ok:true,value:activeState}}
        :{ok:true,result:{ok:true,value:{}}}
      },
    },
    crypto:require('node:crypto'),
    BroadcastChannel:class{postMessage(){}},
    setTimeout(){},
  });

  await releaseCard({sessionId:S,callId:'bili-denied-card'},'bilibili',realState.game.key,'show');
  const card=sent.filter(m=>m.type==='card-update').at(-1);
  assert.ok(card&&card.html.includes('data-ghost-link="https://www.bilibili.com/toy/intro"'));
  assert.ok(card.html.includes('data-ghost-primary'));
  assert.ok(card.html.includes('申请 B 站 Toy 权限'));

  activeState={
    ...realState,
    platforms:realState.platforms.map(p=>p.id==='bilibili'
      ?{...p,next:{kind:'link',url:'javascript:alert(1)',label:'Bad Link'}}
      :p),
  };
  await releaseCard({sessionId:S,callId:'bili-bad-link-card'},'bilibili',realState.game.key,'show');
  const badCard=sent.filter(m=>m.type==='card-update').at(-1);
  assert.ok(!badCard.html.includes('javascript:alert(1)'));
});

test('get_publish_status 冷启动等待探测完成、支持单平台过滤并透传 applyLink',async()=>{
  const fresh=new Service({open:()=>{}});
  try{
    fresh.bind(S,dir);
    setMode({'douyin-interact-bridge-cli':{denied:true}});
    const beforeCalls=calls().length;
    const single=await fresh.state(S,{refresh:true,wait:true,platform:'douyin'});
    assert.equal(single.checking,false);
    assert.equal(single.platforms.length,1);
    assert.equal(single.platforms[0].id,'douyin');
    assert.ok(single.platforms[0].applyLink?.url);
    assert.notEqual(single.platforms[0].headline,'正在查看登录状态');
    const spawned=calls().slice(beforeCalls).map(c=>c.name);
    assert.ok(spawned.includes('douyin-interact-bridge-cli'));
    assert.ok(!spawned.includes('toy'));
    assert.ok(!spawned.includes('taptap-play'));
    assert.ok(!spawned.includes('redminitool'));

    const all=await fresh.state(S,{refresh:true,wait:true});
    assert.equal(all.checking,false);
    assert.equal(all.platforms.length,5);
    assert.equal(all.platforms.find(p=>p.id==='bilibili')?.account,'测试账号');
    assert.ok(all.platforms.find(p=>p.id==='taptap')?.account);
    assert.ok(all.platforms.every(p=>p.headline!=='正在查看登录状态'));
    await assert.rejects(fresh.state(S,{platform:'unknown'}),code('BAD_PLATFORM'));

    const rpcCalls=[];
    const mainSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8');
    const {tool}=require('node:vm').runInNewContext(mainSrc+'\n;({tool})',{
      cindy:{
        onHostMessage(){},
        send(){},
        taskView:async()=>({ok:true}),
        node:{request:async({method,params})=>{
          rpcCalls.push({method,params});
          if(method==='state'){
            const value=await fresh.state(params.session,{refresh:Boolean(params.refresh),wait:Boolean(params.wait),platform:params.platform||null});
            return {ok:true,result:{ok:true,value}};
          }
          return {ok:true,result:{ok:true,value:{}}};
        }},
      },
      crypto:require('node:crypto'),
      BroadcastChannel:class{postMessage(){}},
      setTimeout(){},
    });
    const out=await tool({tool:'get_publish_status',callId:'st-1',args:{platform:'douyin',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
    assert.equal(rpcCalls.filter(c=>c.method==='state').length,1);
    assert.equal(rpcCalls[0].params.wait,true);
    assert.equal(rpcCalls[0].params.refresh,true);
    assert.equal(rpcCalls[0].params.platform,'douyin');
    assert.equal(out.checking,false);
    assert.equal(out.platforms.length,1);
    assert.equal(out.platforms[0].id,'douyin');
    assert.ok(out.platforms[0].applyLink?.url);
  }finally{
    await fresh.close();
  }
});

test('setPlatformMaterialAsync 自动转换 TapTap 封面并支持无 game.json/编辑中写入，同时复用共享浏览器',async()=>{
  const validWebp=Buffer.alloc(36,0);
  validWebp.write('RIFF',0,'ascii');
  validWebp.writeUInt32LE(28,4);
  validWebp.write('WEBPVP8 ',8,'ascii');
  validWebp.writeUInt32LE(16,16);
  validWebp.writeUIntLE(0x2a019d,23,3);
  validWebp.writeUInt16LE(600,26);
  validWebp.writeUInt16LE(800,28);
  const validWebpDataUrl=`data:image/webp;base64,${validWebp.toString('base64')}`;

  const sandbox=fs.mkdtempSync(path.join(os.tmpdir(),'gp-mock-pw-'));
  const statsFile=path.join(sandbox,'stats.json');
  const pwFile=path.join(sandbox,'mock-pw.cjs');
  fs.writeFileSync(pwFile,`
    const fs=require('node:fs');
    const stats={launches:0,contexts:0,closed:false};
    const save=()=>fs.writeFileSync(${JSON.stringify(statsFile)},JSON.stringify(stats));
    save();
    module.exports={
      chromium:{
        executablePath:()=>process.execPath,
        launch:async()=>{
          stats.launches+=1;
          save();
          let connected=true;
          return {
            isConnected:()=>connected,
            on(){},
            newContext:async()=>{
              stats.contexts+=1;
              save();
              return {
                newPage:async()=>({
                  setDefaultTimeout(){},
                  on(){},
                  route:async()=>{},
                  goto:async()=>{},
                  waitForTimeout:async()=>{},
                  waitForFunction:async()=>{},
                  evaluate:async(fn,arg)=>{
                    if(typeof arg==='string'&&arg.startsWith('data:image/')){
                      return {nw:1280,nh:720,best:{b64:${JSON.stringify(validWebp.toString('base64'))},quality:0.92,estBytes:${validWebp.length}}};
                    }
                    return {report:{view:{blank:false,collapsed:false,overflowX:0,overflowY:0,controls:[]},found:[]},logs:[],layouts:[]};
                  },
                }),
                close:async()=>{},
              };
            },
            close:async()=>{
              connected=false;
              stats.closed=true;
              save();
            },
          };
        },
      },
    };
  `);

  const pngPath=path.join(dir,'hero-cover.png');
  const fakePng=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.alloc(24,0)]);
  fakePng.writeUInt32BE(1280,16);
  fakePng.writeUInt32BE(720,20);
  fs.writeFileSync(pngPath,fakePng);

  const webpPath=path.join(dir,'ready-cover.webp');
  fs.writeFileSync(webpPath,validWebp);

  const mocked=new Service({open:()=>{},playwright:pwFile});
  const noPw=new Service({open:()=>{},playwright:false});
  try{
    mocked.bind(S,dir);
    noPw.bind(S,dir);

    // 1. 无浏览器引擎时转换非合规 PNG 返回清晰 BAD_COVER
    await assert.rejects(noPw.setPlatformMaterialAsync(S,{platform:'taptap',kind:'cover',filePath:pngPath}),code('BAD_COVER'));

    // 2. 尚未创建 game.json 时也能把 PNG 自动转换为 600x800 WebP 并写入 cover.webp
    const r1=await mocked.setPlatformMaterialAsync(S,{platform:'taptap',kind:'cover',filePath:pngPath});
    assert.equal(r1.saved,true);
    assert.equal(r1.converted,true);
    assert.equal(r1.coverFile,'cover.webp');
    assert.equal(r1.width,600);
    assert.equal(r1.height,800);
    assert.equal(r1.sourceWidth,1280);
    assert.equal(r1.sourceHeight,720);
    assert.ok(r1.warnings.some(w=>w.includes('game.json')));
    const queried=await mocked.setPlatformMaterialAsync(S,{platform:'taptap'});
    assert.equal(queried.cover.saved,true);
    assert.equal(queried.cover.mime,'image/webp');

    // 3. start_platform_edit 打开草稿期间也能直接绑定（含合规 WebP 零浏览器 fast-path）
    const edit=mocked.startEdit(S,'taptap');
    fs.writeFileSync(path.join(edit.dir,'game.json'),JSON.stringify({title:'Draft',desc:'desc',hint:'tap',category:'casual',tags:['休闲'],howto:['a','b'],inputs:['tap'],platforms:['mobile'],poster:'#112233',mark:'★',devModel:'human-only'}));
    const r2=await mocked.setPlatformMaterialAsync(S,{platform:'taptap',kind:'cover',filePath:webpPath});
    assert.equal(r2.saved,true);
    assert.equal(r2.converted,false);
    assert.equal(r2.stagedInWork,true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(edit.dir,'game.json'),'utf8')).cover,'cover.webp');
    mocked.saveEdit(S,'taptap');

    // 4. 复用同一个共享浏览器实例执行 verifyRuntime，launches 仍为 1 且 contexts 递增
    const rt=await mocked.verifyRuntime(S,{platform:'original'});
    assert.equal(rt.runtime.executed,true);
    const midStats=JSON.parse(fs.readFileSync(statsFile,'utf8'));
    assert.equal(midStats.launches,1);
    assert.equal(midStats.contexts,2);
    assert.equal(midStats.closed,false);

    await mocked.close();
    const endStats=JSON.parse(fs.readFileSync(statsFile,'utf8'));
    assert.equal(endStats.closed,true);
  }finally{
    await noPw.close();
    await mocked.close();
    fs.rmSync(sandbox,{recursive:true,force:true});
  }
});

test('SKILL.md 精简路由至按需平台 references/ 且无过时说明',()=>{
  const skillDir=path.join(__dirname,'../../game-publisher/skills/publish-web-game');
  const skillText=fs.readFileSync(path.join(skillDir,'SKILL.md'),'utf8');
  assert.ok(Buffer.byteLength(skillText,'utf8')<8*1024,'SKILL.md 应保持在 8 KiB 以内');
  assert.doesNotMatch(skillText,/play\.taptap\.com\/create\/index\.md/);
  assert.doesNotMatch(skillText,/\.cindy-game-publisher\/tools\/taptap-play\.mjs/);
  for(const plat of ['bilibili','taptap','xiaohongshu','douyin','itch']){
    const rel=`references/${plat}.md`;
    assert.ok(skillText.includes(rel),`SKILL.md 应索引 ${rel}`);
    const refPath=path.join(skillDir,rel);
    assert.ok(fs.existsSync(refPath),`${rel} 必须存在`);
    assert.ok(fs.statSync(refPath).size>300,`${rel} 不应为空`);
  }
  const tapRef=fs.readFileSync(path.join(skillDir,'references/taptap.md'),'utf8');
  assert.match(tapRef,/taptap-play\.mjs/);
  assert.match(tapRef,/vendor\/playwright-core/);
});

test('trackSessionCard 与 supersedePrevCard 覆盖同会话全部历史卡片并兼容旧单值格式',async()=>{
  const s=new Service({open:()=>{}});
  try{
    fs.mkdirSync(path.dirname(s.cardsFile()),{recursive:true});
    fs.writeFileSync(s.cardsFile(),JSON.stringify({[S]:'legacy-card-0'}));
    const t1=s.trackSessionCard(S,'card-1');
    assert.equal(t1.prev,'legacy-card-0');
    assert.deepEqual(t1.prevList,['legacy-card-0']);
    const t2=s.trackSessionCard(S,'card-2');
    assert.equal(t2.prev,'card-1');
    assert.deepEqual(t2.prevList,['legacy-card-0','card-1']);

    const sent=[];
    const mainSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8');
    const {tool}=require('node:vm').runInNewContext(mainSrc+'\n;({tool})',{
      cindy:{
        onHostMessage(){},
        send:m=>sent.push(m),
        taskView:async()=>({ok:true}),
        node:{request:async({method,params})=>{
          if(method==='state'){
            const tracked=params.cardId?s.trackSessionCard(params.session,params.cardId):null;
            return {ok:true,result:{ok:true,value:{game:{key:'0123456789abcdef',title:'Demo',dir},platforms:[],...(tracked?{prevCardId:tracked.prev,prevCardIds:tracked.prevList}:{})}}};
          }
          return {ok:true,result:{ok:true,value:{}}};
        }},
      },
      crypto:require('node:crypto'),
      BroadcastChannel:class{postMessage(){}},
      setTimeout(){},
    });
    await tool({tool:'open_workbench',callId:'card-3',args:{session_context:{session_id:S,workdir_is_local:true}}});
    const supersededIds=sent.filter(m=>m.type==='card-update'&&m.supersededBy==='card-3').map(m=>m.callId).sort();
    assert.deepEqual(supersededIds,['card-1','card-2','legacy-card-0']);
  }finally{
    await s.close();
  }
});

test('直连 OAuth 登录打通 B 站/抖音/TapTap（含 URL 白名单、二维码、取消清理与手机卡片直跳外链）',async()=>{
  const O=require('../../game-publisher/worker/oauth-login.cjs');
  assert.equal(O.validateOAuthUrl('bilibili','https://account.bilibili.com/pc/account-pc/auth/oauth?state=1'),'https://account.bilibili.com/pc/account-pc/auth/oauth?state=1');
  assert.equal(O.validateOAuthUrl('bilibili','https://evil.example.com/oauth'),null);
  assert.equal(O.validateOAuthUrl('douyin','https://creator.douyin.com/doubridge/cli_authorize?user_code=abc'),'https://creator.douyin.com/doubridge/cli_authorize?user_code=abc');
  assert.equal(O.validateOAuthUrl('douyin','javascript:alert(1)'),null);
  assert.equal(O.validateOAuthUrl('taptap','https://play.taptap.com/device?code=ABCD-1234'),'https://play.taptap.com/device?code=ABCD-1234');
  assert.equal(O.extractOAuthUrl('bilibili','\x1b]8;;https://account.bilibili.com/pc/account-pc/auth/oauth?s=1\x1b\\\x1b[34m点此\x1b[0m\x1b]8;;\x1b\\\nhttps://account.bilibili.com/pc/account-pc/auth/oauth?s=1'),'https://account.bilibili.com/pc/account-pc/auth/oauth?s=1');

  // 创建可控 mock CLI 验证 B站 / 抖音 / TapTap 三端直连登录状态机
  const binDir=fs.mkdtempSync(path.join(os.tmpdir(),'gp-oauth-bin-'));
  const flagFile=path.join(binDir,'logged-in.flag');
  const writeCmd=(name,body)=>{
    const file=path.join(binDir,name);
    fs.writeFileSync(file,`#!${process.execPath}\n${body}`,{mode:0o755});
    if(process.platform==='win32') fs.writeFileSync(`${file}.cmd`,`@"${process.execPath}" "${file}" %*\r\n`);
  };
  writeCmd('toy',`
    const fs=require('node:fs');
    const a=process.argv.slice(2);
    if(a[0]==='whoami'){
      if(fs.existsSync(${JSON.stringify(flagFile)})) { console.log(JSON.stringify({name:'B站测试号'})); process.exit(0); }
      console.error('error: 尚未登录，请先执行 toy login'); process.exit(1);
    }
    if(a[0]==='--help-json'){ console.log(JSON.stringify({commands:[{path:['create'],flags:[{name:'--visibility',choices:['link-only','public']}]}]})); process.exit(0); }
    if(a[0]==='login'){
      process.stdout.write('请打开以下 OAuth 授权地址：\\n\\x1b]8;;https://account.bilibili.com/pc/account-pc/auth/oauth?client_id=9938b90bfccc46fe&gourl=https%3A%2F%2Fapi.bilibili.com%2Fx%2Fsunflower%2Fartifex%2Ftoy%2Foauth%2Fcallback&scopes=base%2CUSER_INFO&state=0505af7b-f067-41e0-8e16-ace4f89850bb\\x1b\\\\链接\\x1b]8;;\\x1b\\\\\\nhttps://account.bilibili.com/pc/account-pc/auth/oauth?client_id=9938b90bfccc46fe&gourl=https%3A%2F%2Fapi.bilibili.com%2Fx%2Fsunflower%2Fartifex%2Ftoy%2Foauth%2Fcallback&scopes=base%2CUSER_INFO&state=0505af7b-f067-41e0-8e16-ace4f89850bb\\n');
      setTimeout(()=>process.exit(0),8000);
    }
  `);
  writeCmd('douyin-interact-bridge-cli',`
    const fs=require('node:fs');
    const a=process.argv.slice(2);
    if(a[0]==='auth'&&a[1]==='status'){
      if(fs.existsSync(${JSON.stringify(flagFile)})) { console.log(JSON.stringify({ok:true,logged_in:true,access_granted:true,nickname:'抖音创作者'})); process.exit(0); }
      console.log(JSON.stringify({ok:false,logged_in:false,error:'还没登录'})); process.exit(4);
    }
    if(a[0]==='login'){
      console.log(JSON.stringify({ok:false,status:'pending',url:'https://creator.douyin.com/doubridge/cli_authorize?user_code=DY123',expires_at:new Date(Date.now()+180000).toISOString()}));
      process.exit(7);
    }
    if(a[0]==='auth'&&a[1]==='wait'){
      const check=()=>{ if(fs.existsSync(${JSON.stringify(flagFile)})){ console.log(JSON.stringify({ok:true,logged_in:true})); process.exit(0); } };
      setInterval(check,80);
      setTimeout(()=>{ console.log(JSON.stringify({ok:false,status:'pending'})); process.exit(7); },3000);
    }
  `);
  writeCmd('taptap-play',`
    const fs=require('node:fs');
    const a=process.argv.slice(2);
    if(a[0]==='whoami'){
      if(fs.existsSync(${JSON.stringify(flagFile)})) { console.log(JSON.stringify({ok:true,signedIn:true,user:{nickname:'Tap创作者'}})); process.exit(0); }
      console.log(JSON.stringify({ok:false,signedIn:false})); process.exit(2);
    }
    if(a[0]==='login'){
      console.log(JSON.stringify({ok:true,status:'pending',verifyUrl:'https://play.taptap.com/auth/device?code=TAP-8888',userCode:'TAP-8888',expiresAt:new Date(Date.now()+180000).toISOString()}));
      process.exit(0);
    }
  `);

  const prevPath=process.env.PATH;
  process.env.PATH=`${binDir}${path.delimiter}${prevPath}`;
  const openedUrls=[];
  const s=new Service({open:()=>{},openUrl:(u)=>{openedUrls.push(u);return true;}});
  try{
    makePlay();
    s.bind(S,dir);
    for(const pid of ['bilibili','douyin']){
      const ed=s.startEdit(S,pid);
      fs.rmSync(path.join(ed.dir,'cover.webp'),{force:true});
      fs.writeFileSync(path.join(ed.dir,'index.html'),'<!doctype html><html><head><title>Demo</title></head><body><canvas id="c"></canvas><script src="./game.js"></script></body></html>');
      fs.writeFileSync(path.join(ed.dir,'game.js'),'window.dy?.watchSafeArea?.(()=>{});window.dy?.deferFeedReady?.()();window.toy?.getContainerState?.();');
      s.saveEdit(S,pid);
    }
    const st=await s.state(S,{refresh:true,wait:true});
    const bili=st.platforms.find(p=>p.id==='bilibili');
    const dy=st.platforms.find(p=>p.id==='douyin');
    const tap=st.platforms.find(p=>p.id==='taptap');
    assert.equal(bili.next.kind,'login');
    assert.equal(bili.consoleUrl,'https://www.bilibili.com/toy/intro');
    assert.equal(dy.next.kind,'login');
    assert.equal(dy.alternate?.kind,'export');
    assert.equal(tap.next.kind,'login');
    assert.equal(tap.consoleUrl,'https://play.taptap.com/create');

    const rBili=await s.startLogin(S,{platform:'bilibili',openBrowser:true});
    assert.equal(rBili.state,'pending');
    assert.match(rBili.url,/^https:\/\/account\.bilibili\.com\/pc\/account-pc\/auth\/oauth\?/);
    assert.ok(Array.isArray(rBili.qr)&&rBili.qr.length>=21);
    assert.equal(openedUrls.at(-1),rBili.url);

    const rDy=await s.startLogin(S,{platform:'douyin',openBrowser:true});
    assert.equal(rDy.state,'pending');
    assert.equal(rDy.url,'https://creator.douyin.com/doubridge/cli_authorize?user_code=DY123');
    assert.equal(openedUrls.at(-1),rDy.url);

    const rTap=await s.startLogin(S,{platform:'taptap',openBrowser:false});
    assert.equal(rTap.state,'pending');
    assert.equal(rTap.userCode,'TAP-8888');
    assert.equal(rTap.url,'https://play.taptap.com/auth/device?code=TAP-8888');

    // 验证手机/对话 releaseCard 点击登录后直接吐出可点击 data-ghost-link 授权外链与官网后台外链
    const sent=[];
    const mainSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8');
    const {releaseCard}=require('node:vm').runInNewContext(mainSrc+'\n;({releaseCard})',{
      cindy:{
        onHostMessage(){},
        send:m=>sent.push(m),
        request:async()=>({ok:true,context:{uiLocale:'zh-CN',theme:'light'}}),
        taskView:async()=>({ok:true}),
        node:{request:async({method,params})=>{
          if(method==='state') return {ok:true,result:{ok:true,value:await s.state(params.session,{refresh:Boolean(params.refresh),wait:Boolean(params.wait)})}};
          if(method==='loginStart') return {ok:true,result:{ok:true,value:await s.startLogin(params.session,params)}};
          if(method==='loginStatus') return {ok:true,result:{ok:true,value:await s.loginStatus(params.session,params)}};
          return {ok:true,result:{ok:true,value:{}}};
        }},
      },
      crypto:require('node:crypto'),
      BroadcastChannel:class{postMessage(){}},
      setTimeout(){},
    });
    await releaseCard({sessionId:S,callId:'card-dy-login'},'douyin',st.game.key,'login');
    const dyCard=sent.filter(m=>m.type==='card-update').at(-1);
    assert.ok(dyCard&&dyCard.html.includes('data-ghost-link="https://creator.douyin.com/doubridge/cli_authorize?user_code=DY123"'));
    assert.ok(dyCard.html.includes('data-ghost-link="https://creator.douyin.com/doubridge"'));

    // 模拟浏览器完成授权，checkNow=true 立即收敛为 done 并刷新账号
    fs.writeFileSync(flagFile,'1');
    const doneBili=await s.loginStatus(S,{platform:'bilibili',checkNow:true});
    const doneDy=await s.loginStatus(S,{platform:'douyin',checkNow:true});
    const doneTap=await s.loginStatus(S,{platform:'taptap',checkNow:true});
    assert.equal(doneBili.state,'done');
    assert.equal(doneBili.account,'B站测试号');
    assert.equal(doneDy.state,'done');
    assert.equal(doneTap.state,'done');
    assert.equal(s.logins.size,0);
  }finally{
    await s.close();
    process.env.PATH=prevPath;
    fs.rmSync(binDir,{recursive:true,force:true});
  }
});

test('#tabs 项目菜单 CSS 约束：不泄漏到外观/语言分段控件且无窄屏 100% 越界覆盖',()=>{
  const studioCss=fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/studio.css'),'utf8');
  const taskCss=fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/task.css'),'utf8');
  const trialCss=fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/trial.css'),'utf8');
  const themeCss=fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/theme.css'),'utf8');
  assert.doesNotMatch(studioCss,/#work\s+#tabs\s+button\b/);
  assert.doesNotMatch(trialCss,/#tabs\s+button\b/);
  assert.doesNotMatch(taskCss,/@media\s*\(max-width:\s*560px\)\s*\{[^}]*#tabs\s*\{\s*width:\s*100%/);
  assert.match(themeCss,/#work\s+#tabs\s*\{[\s\S]*width:\s*min\(264px,\s*calc\(100vw - 20px\)\)/);
  assert.match(themeCss,/#work\s+#tabs\s+\.menu-pref-seg\s*\{[\s\S]*grid-auto-columns:\s*minmax\(0,\s*1fr\)/);
});

test('小红书 AUTH_PROMPT 保留白名单 HTTPS H5 授权链接供手机直跳，拒绝非白名单链接且绝不落盘',async()=>{
  install(['redminitool']);
  const game=service.current(S);
  const pollPrompt=async(authUrl)=>{
    setMode({redminitool:{flow:true,loggedIn:false,scan:300,authUrl}});
    const flow='red-auth-'+Math.random().toString(36).slice(2);
    const {loginId}=await service.red.connect({session:S,gameKey:game.key,flow,allow:true});
    let prompt=null;
    for(let i=0;i<25;i++){
      const r=service.red.poll({session:S,gameKey:game.key,flow,loginId});
      if(r.image){prompt=r;break;}
      await new Promise((res)=>setTimeout(res,25));
    }
    service.red.poll({session:S,gameKey:game.key,flow,loginId,cancel:true});
    await new Promise((res)=>setTimeout(res,60));
    return prompt;
  };
  const validUrl='https://www.xiaohongshu.com/fe_api/auth?code=123456';
  const okPrompt=await pollPrompt(validUrl);
  assert.ok(okPrompt&&okPrompt.image.startsWith('data:image/png;base64,'));
  assert.equal(okPrompt.userCode,'123456');
  assert.equal(okPrompt.authUrl,validUrl);

  const badPrompt=await pollPrompt('https://evil.example/steal?code=123456');
  assert.ok(badPrompt&&badPrompt.image.startsWith('data:image/png;base64,'));
  assert.equal(badPrompt.authUrl,undefined);

  const recordPath=path.join(dir,'.publish','record.json');
  const recordRaw=fs.existsSync(recordPath)?fs.readFileSync(recordPath,'utf8'):'';
  assert.equal(recordRaw.includes('xiaohongshu.com/fe_api/auth'),false);
  assert.equal(recordRaw.includes('123456'),false);
});

test('B 站本机保存的封面与图标在 toy create/update 时自动附带 --poster 与 --icon',async()=>{
  install(['toy']);
  setMode({toy:{account:'B站创作者'}});
  const game=service.current(S);
  const jpg='data:image/jpeg;base64,'+Buffer.from([0xff,0xd8,0xff,0xe0,0,16,74,70,73,70,0,1,1,0,0,1,0,1,0,0,0xff,0xd9]).toString('base64');
  service.materials(S,{gameKey:game.key,platform:'bilibili',kind:'cover',image:jpg});
  service.materials(S,{gameKey:game.key,platform:'bilibili',kind:'icon',image:jpg});
  await service.build(S,'bilibili',game.key);
  const prep=await service.prepareAction(S,'bilibili','preview',game.key);
  await service.runAction(S,prep.ticket);
  while(service.running.has(`${game.key}/bilibili`)) await new Promise((r)=>setTimeout(r,20));
  const createCall=calls().filter(c=>c.name==='toy'&&c.args[0]==='create').at(-1);
  assert.ok(createCall,'expected toy create call');
  const posterIdx=createCall.args.indexOf('--poster');
  const iconIdx=createCall.args.indexOf('--icon');
  assert.ok(posterIdx>0&&fs.existsSync(createCall.args[posterIdx+1]),'expected valid --poster path');
  assert.ok(iconIdx>0&&fs.existsSync(createCall.args[iconIdx+1]),'expected valid --icon path');

  service.saveSettings(S,'bilibili',{workId:'T100'});
  await service.build(S,'bilibili',game.key);
  const updPrep=await service.prepareAction(S,'bilibili','preview',game.key);
  await service.runAction(S,updPrep.ticket);
  while(service.running.has(`${game.key}/bilibili`)) await new Promise((r)=>setTimeout(r,20));
  const updateCall=calls().filter(c=>c.name==='toy'&&c.args[0]==='update').at(-1);
  assert.ok(updateCall&&updateCall.args.includes('--poster')&&updateCall.args.includes('--icon'),'expected toy update to carry --poster and --icon');
});

test('抖音未装 CLI 引导安装并保留导出备选，导出后卡片主推上传后台直链，桌面 publish 自动拉起官方投稿页',async()=>{
  const openedUrls=[];
  const s=new Service({open:()=>{},openUrl:(u)=>{openedUrls.push(u);return true;}});
  try{
    install([]);
    s.bind(S,dir);
    const game=s.current(S);
    await s.status('douyin',true,game.dir);
    const vNoCli=s.view(game,s.platform('douyin'));
    assert.equal(vNoCli.next.kind,'install');
    assert.equal(vNoCli.alternate?.kind,'export');
    assert.equal(vNoCli.consoleUrl,'https://creator.douyin.com/doubridge');

    await s.build(S,'douyin',game.key);
    const vBuilt=s.view(game,s.platform('douyin'));
    assert.equal(vBuilt.next.kind,'export');
    assert.equal(vBuilt.alternate?.kind,'install');

    await s.exportPackage(S,'douyin',game.key);
    const vDone=s.view(game,s.platform('douyin'));
    assert.equal(vDone.next.kind,'reveal');
    assert.equal(vDone.url,'https://creator.douyin.com/doubridge');

    const sent=[];
    const runCalls=[];
    const mainSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8');
    const {releaseCard,publish}=require('node:vm').runInNewContext(mainSrc+'\n;({releaseCard,publish})',{
      cindy:{
        onHostMessage(){},
        send:m=>sent.push(m),
        confirm:async()=>({ok:true,confirmed:true}),
        request:async()=>({ok:true,context:{uiLocale:'zh-CN',theme:'light'}}),
        taskView:async()=>({ok:true}),
        node:{request:async({method,params})=>{
          if(method==='state') return {ok:true,result:{ok:true,value:await s.state(params.session,{refresh:Boolean(params.refresh),wait:Boolean(params.wait)})}};
          if(method==='prepare') return {ok:true,result:{ok:true,value:{ticket:'tk-1',confirm:{body:'ok'}}}};
          if(method==='run'){ runCalls.push(params); return {ok:true,result:{ok:true,value:{started:true}}}; }
          return {ok:true,result:{ok:true,value:{}}};
        }},
      },
      crypto:require('node:crypto'),
      BroadcastChannel:class{postMessage(){}},
      setTimeout(){},
    });
    await releaseCard({sessionId:S,callId:'card-dy-exported'},'douyin',game.key,'show');
    const card=sent.filter(m=>m.type==='card-update').at(-1);
    assert.ok(card&&card.html.includes('data-ghost-link="https://creator.douyin.com/doubridge" data-ghost-primary'));
    assert.ok(card.html.includes('打开平台后台上传'));

    await publish({session:S,platform:'douyin',step:'publish',gameKey:game.key,openBrowser:true},'mobile-page-1');
    await publish({session:S,platform:'douyin',step:'publish',gameKey:game.key,openBrowser:true},null);
    assert.equal(runCalls[0].openBrowser,false);
    assert.equal(runCalls[1].openBrowser,true);

    install(['douyin-interact-bridge-cli']);
    setMode({'douyin-interact-bridge-cli':{account:'抖音创作者',publishCode:7,taskId:'dy-open-1'}});
    await s.status('douyin',true,game.dir);
    await s.build(S,'douyin',game.key);
    const upPrep=await s.prepareAction(S,'douyin','upload',game.key);
    await s.runAction(S,upPrep.ticket,{openBrowser:true});
    while(s.running.has(`${game.key}/douyin`)) await new Promise((r)=>setTimeout(r,20));
    assert.equal(openedUrls.length,0);

    const pubPrep=await s.prepareAction(S,'douyin','publish',game.key);
    await s.runAction(S,pubPrep.ticket,{openBrowser:true});
    while(s.running.has(`${game.key}/douyin`)) await new Promise((r)=>setTimeout(r,20));
    assert.deepEqual(openedUrls,['https://creator.douyin.com/doubridge/publish/dy-task-1']);
  }finally{
    await s.close();
  }
});

test('工作台与弹窗外链禁止 target=_blank（适配 Cindy Desktop will-navigate）且 kit.js 对 cindy-ghost 协议兜底剥离',()=>{
  const uiDir=path.join(__dirname,'../../game-publisher/ui');
  for(const name of fs.readdirSync(uiDir)){
    if(!name.endsWith('.js'))continue;
    const src=fs.readFileSync(path.join(uiDir,name),'utf8');
    assert.equal(/_blank/.test(src),false,`${name} should not use target="_blank"`);
  }
  const attrs=new Map();
  const fakeNode={
    className:'',style:{cssText:''},
    addEventListener(){},
    setAttribute(k,v){attrs.set(k,v);},
    append(){},
  };
  const kitSrc=fs.readFileSync(path.join(uiDir,'kit.js'),'utf8');
  const {el}=require('node:vm').runInNewContext(kitSrc+'\n;({el})',{
    URLSearchParams,
    location:{search:'',protocol:'cindy-ghost:'},
    BroadcastChannel:class{postMessage(){}},
    document:{createElement:()=>fakeNode,getElementById:()=>({addEventListener(){}}),addEventListener(){}},
    matchMedia:()=>({matches:true}),
  });
  el('a',{href:'https://creator.douyin.com/doubridge',target:'_blank',rel:'noopener noreferrer'},'打开');
  assert.equal(attrs.get('href'),'https://creator.douyin.com/doubridge');
  assert.equal(attrs.has('target'),false);
});

test('抖音 CLI 退出码 3 自动更新静默重试通过；持续退出码 3 仅引导插件内升级，绝不误报游戏代码错误',async()=>{
  install(['douyin-interact-bridge-cli']);
  const game=service.current(S);
  setMode({'douyin-interact-bridge-cli':{account:'抖音创作者',selfUpdateOnce:true}});
  await service.status('douyin',true,game.dir);
  const b1=await service.build(S,'douyin',game.key);
  assert.equal(b1.ok,true);
  assert.equal(b1.direct,true);
  assert.equal(b1.verification,'passed');
  const checkCalls=calls().filter(c=>c.name==='douyin-interact-bridge-cli'&&c.args[0]==='check');
  assert.ok(checkCalls.length>=2,'expected automatic retry after exit code 3 self-update');

  setMode({'douyin-interact-bridge-cli':{account:'抖音创作者',selfUpdateStuck:true}});
  const b2=await service.build(S,'douyin',game.key);
  assert.equal(b2.ok,true);
  assert.equal(b2.direct,false);
  assert.equal(b2.issues.some(i=>i.level==='error'),false);
  const v2=service.view(game,service.platform('douyin'));
  assert.equal(v2.next.kind,'upgrade');
  assert.equal(v2.alternate?.kind,'export');
});

test('插件内一站式安装与升级官方工具：一次性 ticket + 原生确认 + 自动刷新，不发消息回 session',async()=>{
  const {describeToolInstall}=require('../../game-publisher/worker/tool-installer.cjs');
  for(const pid of ['itch','xiaohongshu','bilibili','douyin']){
    const spec=describeToolInstall(pid);
    assert.match(spec.confirm.body,/工具：/);
    assert.match(spec.confirm.body,/来源：/);
  }
  const installedCalls=[];
  const s=new Service({
    open:()=>{},
    installTool:async(platform,{upgrade})=>{
      installedCalls.push({platform,upgrade});
      install([platform==='itch'?'butler':platform==='xiaohongshu'?'redminitool':platform==='bilibili'?'toy':'douyin-interact-bridge-cli']);
      return {ok:true,platform,mode:upgrade?'upgrade':'install',toolName:platform,path:'/mock/'+platform,version:'1.0.0'};
    },
  });
  try{
    install([]);
    s.bind(S,dir);
    const game=s.current(S);
    const prep=s.prepareToolInstall(S,{platform:'douyin',upgrade:false});
    assert.ok(prep.ticket&&prep.confirm.body.includes('douyin-interact-bridge-cli'));
    const res=await s.runToolInstall(S,prep.ticket);
    assert.equal(res.ok,true);
    assert.equal(res.installed,true);
    await assert.rejects(s.runToolInstall(S,prep.ticket),code('EXPIRED'));

    // 验证 main.js handle('installTool')、releaseCard install、redInstall 与 itch install 全部不触发 cindy.targets.send
    let targetSendCount=0;
    let confirmCount=0;
    install([]);
    s.statuses.clear();
    const mainSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8');
    const ctx=require('node:vm').runInNewContext(mainSrc+'\n;({handle,releaseCard,sessionAction,itchAction})',{
      cindy:{
        onHostMessage(){},
        send(){},
        confirm:async()=>{ confirmCount++; return {ok:true,confirmed:true}; },
        request:async()=>({ok:true,context:{uiLocale:'zh-CN',theme:'light'}}),
        taskView:async()=>({ok:true}),
        targets:{send:async()=>{ targetSendCount++; return {accepted:true}; }},
        node:{request:async({method,params})=>{
          if(method==='state') return {ok:true,result:{ok:true,value:await s.state(params.session,{refresh:Boolean(params.refresh),wait:Boolean(params.wait)})}};
          if(method==='toolInstallPrepare') return {ok:true,result:{ok:true,value:s.prepareToolInstall(params.session,params)}};
          if(method==='toolInstallRun') return {ok:true,result:{ok:true,value:await s.runToolInstall(params.session,params.ticket)}};
          return {ok:true,result:{ok:true,value:{}}};
        }},
      },
      crypto:require('node:crypto'),
      BroadcastChannel:class{postMessage(){}},
      setTimeout(){},
    });
    await ctx.handle('installTool',{session:S,platform:'bilibili'},'req-1');
    await ctx.releaseCard({sessionId:S,callId:'card-dy-inst'},'douyin',game.key,'install');
    await ctx.sessionAction({tool:'red_session_action',callId:'red-1',args:{action:'redInstall',gameKey:game.key,flow:'11111111-1111-4111-8111-111111111111'}},S,{workdir_is_read_only:false});
    await ctx.itchAction({tool:'itch_session_action',callId:'itch-1',args:{action:'install',gameKey:game.key,flow:'22222222-2222-4222-8222-222222222222'}},S,{workdir_is_read_only:false});
    assert.equal(confirmCount,4);
    assert.equal(targetSendCount,0);
    assert.deepEqual(installedCalls.map(c=>c.platform),['douyin','bilibili','douyin','xiaohongshu','itch']);
  }finally{
    await s.close();
  }
});

test('小红书提审确认弹窗结构化分行排版（长账号 ID 缩写）与 9003 实名认证清晰指引',async()=>{
  install(['redminitool']);
  setMode({redminitool:{flow:true,loggedIn:true,creator:'o0753b6e34f34dbea598a373e4e1a'}});
  const game=service.current(S);
  const flow='red-fmt-'+Math.random().toString(36).slice(2);
  const form=await service.red.form({session:S,gameKey:game.key,flow});
  const jpg='data:image/jpeg;base64,'+Buffer.from([0xff,0xd8,0xff,0xe0,0,16,74,70,73,70,0,1,1,0,0,1,0,1,0,0,0xff,0xd9]).toString('base64');
  service.materials(S,{gameKey:game.key,platform:'xiaohongshu',kind:'cover',image:jpg});
  service.materials(S,{gameKey:game.key,platform:'xiaohongshu',kind:'icon',image:jpg});
  form.account='o0753b6e34f34dbea598a373e4e1a';
  service.red.forms.get(form.formId).account='o0753b6e34f34dbea598a373e4e1a';
  const prep=await service.red.prepare({
    session:S,gameKey:game.key,flow,formId:form.formId,preview:false,
    fields:{appName:'街区甩尾',slogan:'引到楼角，黄线锁定后横划掉头',version:'1.0.0',category:'game',priceMode:'free',reward:true,authorizations:[],advancedAbilities:[]},
  });
  assert.match(prep.confirm.body,/^作品：《街区甩尾》 v1\.0\.0\n简介：引到楼角，黄线锁定后横划掉头\n账号：o0753b…e4e1a\n方式：新建 · 免费 · 开启赞赏\n类目：休闲玩法\n权限：无\n\n/);

  const {explain}=require('../../game-publisher/worker/red-submit.cjs');
  const msg9003=explain('RED_SUBMIT_REASON:realname:9003\n');
  assert.match(msg9003,/9003/);
  assert.match(msg9003,/实名认证/);
  assert.match(msg9003,/切换已实名账号/);
});

test('旧版插件遗留的抖音自动更新脏构建缓存自动作废，且真实检查失败也保留插件内重新检查入口',async()=>{
  install(['douyin-interact-bridge-cli']);
  setMode({'douyin-interact-bridge-cli':{anonymous:true}});
  const game=service.current(S);
  const plan=service.analyse(game,'douyin');
  // 模拟旧版 0.20.7 写进 record.json 的脏 build 缓存
  service.updateRecord(game,'douyin',(item)=>{
    item.build={
      id:'stale-dy-1',sourceHash:plan.sourceHash,contentHash:plan.packageHash,bytes:1234,files:2,
      direct:false,verification:'failed',createdAt:new Date().toISOString(),
      issues:[{level:'error',id:'official',title:'抖音小站官方检查未通过',detail:'自动更新：本机的 skill /tmp/douyin-interact-bridge-skill（1.3.1）不是最新版本 1.3.3，下载替换…'}],
    };
  });
  await service.status('douyin',true,game.dir);
  const vRecovered=service.view(game,service.platform('douyin'));
  assert.equal(vRecovered.next.kind,'login');
  assert.equal(vRecovered.issues.some(i=>i.level==='error'),false);

  // 真实官方校验报错时，仍保留插件内 alternate.kind='build' 重新检查按钮
  setMode({'douyin-interact-bridge-cli':{account:'抖音创作者',block:true}});
  await service.status('douyin',true,game.dir);
  await service.build(S,'douyin',game.key);
  const vFailed=service.view(game,service.platform('douyin'));
  assert.equal(vFailed.next.kind,'cindy');
  assert.equal(vFailed.alternate?.kind,'build');
});

test('B 站 OAuth 登录遇到 TOY_AUTH_DENIED 时准确识别白名单未开通而非误报过期，且工作台不重复显示两个登录主按钮',async()=>{
  const binDir=fs.mkdtempSync(path.join(os.tmpdir(),'gp-bili-denied-'));
  const toyPath=path.join(binDir,'toy');
  const script=`#!${process.execPath}\nconst a=process.argv.slice(2);\nif(a[0]==='whoami'){console.error('登录态已失效');process.exit(1);}\nif(a[0]==='login'){\n  console.log('https://account.bilibili.com/pc/account-pc/auth/oauth?response_type=code&client_id=test');\n  setTimeout(()=>{console.error('TOY_AUTH_DENIED 当前账号未在 Toy CLI 白名单内');process.exit(1);},80);\n}\n`;
  fs.writeFileSync(toyPath,script,{mode:0o755});
  const prevPath=process.env.PATH;
  process.env.PATH=`${binDir}${path.delimiter}${prevPath}`;
  const s=new Service({open:()=>{},openUrl:()=>true});
  try{
    s.bind(S,dir);
    const r1=await s.startLogin(S,{platform:'bilibili',openBrowser:false});
    assert.equal(r1.state,'pending');
    await new Promise((r)=>setTimeout(r,200));
    const r2=await s.loginStatus(S,{platform:'bilibili'});
    assert.equal(r2.state,'blocked');
    assert.equal(r2.code,'TOY_AUTH_DENIED');
    assert.equal(r2.applyUrl,'https://www.bilibili.com/toy/intro');
    assert.match(r2.error,/白名单/);
    const taskSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/task.js'),'utf8');
    assert.match(taskSrc,/\['starting',\s*'pending',\s*'failed',\s*'blocked'\]\.includes\(loginFlow\.state\)/);
  }finally{
    await s.close();
    process.env.PATH=prevPath;
    fs.rmSync(binDir,{recursive:true,force:true});
  }
});

test('B 站未装/未登/白名单受阻均支持离线导出 ZIP，且手机卡片刷新保留 TOY_AUTH_DENIED 权限入口并修正导出文案',async()=>{
  install([]);
  const game=service.current(S);
  await service.status('bilibili',true,game.dir);
  const vNoTool=service.view(game,service.platform('bilibili'));
  assert.equal(vNoTool.next.kind,'install');
  assert.equal(vNoTool.alternate?.kind,'export');

  install(['toy']);
  setMode({toy:{anonymous:true}});
  await service.status('bilibili',true,game.dir);
  const vUnlogged=service.view(game,service.platform('bilibili'));
  assert.equal(vUnlogged.next.kind,'login');
  assert.equal(vUnlogged.alternate?.kind,'export');

  setMode({toy:{denied:true}});
  await service.status('bilibili',true,game.dir);
  const vBlocked=service.view(game,service.platform('bilibili'));
  assert.equal(vBlocked.next.kind,'link');
  assert.equal(vBlocked.alternate?.kind,'export');

  const mainSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8');
  const sent=[];
  const exportCalls=[];
  const unloggedState=await service.state(S);
  const biliState={
    ...unloggedState,
    platforms:unloggedState.platforms.map(p=>p.id==='bilibili'?vUnlogged:p),
  };
  let loginStatusReply={
    state:'blocked',
    platform:'bilibili',
    code:'TOY_AUTH_DENIED',
    applyUrl:'https://www.bilibili.com/toy/intro',
    applyLabel:'申请 B 站 Toy 权限',
    error:'当前 B 站账号未在 Toy CLI 白名单内（TOY_AUTH_DENIED）',
  };
  const {releaseCard}=require('node:vm').runInNewContext(mainSrc+'\n;({releaseCard})',{
    cindy:{
      onHostMessage(){},
      send:m=>sent.push(m),
      request:async()=>({ok:true,context:{uiLocale:'zh-CN',theme:'light'}}),
      taskView:async()=>({ok:true}),
      node:{request:async({method,params})=>{
        if(method==='state')return {ok:true,result:{ok:true,value:biliState}};
        if(method==='loginStatus')return {ok:true,result:{ok:true,value:loginStatusReply}};
        if(method==='export'){
          exportCalls.push(params);
          return {ok:true,result:{ok:true,value:{file:'/tmp/Toy-game.zip',bytes:1024}}};
        }
        return {ok:true,result:{ok:true,value:{}}};
      }},
    },
    crypto:require('node:crypto'),
    BroadcastChannel:class{postMessage(){}},
    setTimeout(){},
  });

  await releaseCard({sessionId:S,callId:'bili-refresh-blocked'},'bilibili',game.key,'refresh');
  const blockedCard=sent.filter(m=>m.type==='card-update').at(-1);
  assert.ok(blockedCard.html.includes('TOY_AUTH_DENIED'));
  assert.ok(blockedCard.html.includes('data-ghost-link="https://www.bilibili.com/toy/intro" data-ghost-primary'));
  assert.ok(blockedCard.html.includes('切换账号重登'));
  assert.ok(!blockedCard.html.includes('登录 B 站'));

  await releaseCard({sessionId:S,callId:'bili-export-card'},'bilibili',game.key,'export');
  assert.equal(exportCalls.length,1);
  assert.equal(exportCalls[0].digest,vUnlogged.digest);
  const exportedCard=sent.filter(m=>m.type==='card-update').at(-1);
  assert.ok(exportedCard.html.includes('B 站 Toy'));
  assert.ok(!exportedCard.html.includes('小红书后台导入'));
});

test('抖音 OAuth 登录遇退出码 3 自动更新静默重试拿链接；持续自更新阻断则返回升级指引并清理升级后脏构建',async()=>{
  const binDir=fs.mkdtempSync(path.join(os.tmpdir(),'gp-dy-login-retry-'));
  const flagFile=path.join(binDir,'once.flag');
  const dyBin=path.join(binDir,'douyin-interact-bridge-cli');
  const script=`#!${process.execPath}
const fs=require('node:fs');
const a=process.argv.slice(2);
if(a[0]==='login'){
  if(!fs.existsSync(${JSON.stringify(flagFile)})){
    fs.writeFileSync(${JSON.stringify(flagFile)},'1');
    console.log(JSON.stringify({ok:false,exit_code:3,skills_updated:['douyin-interact-bridge-skill'],message:'自动更新：本机的 skill 不是最新版本，下载替换中'}));
    process.exit(3);
  }
  console.log(JSON.stringify({ok:true,status:'pending',url:'https://creator.douyin.com/doubridge/login?code=retry-ok',expires_at:Date.now()+180000}));
  process.exit(0);
}
if(a[0]==='auth'&&a[1]==='wait'){process.exit(7);}
if(a[0]==='auth'&&a[1]==='status'){console.log(JSON.stringify({ok:true,logged_in:false}));process.exit(0);}
if(a[0]==='list'){console.log(JSON.stringify({ok:false,exit_code:3,message:'自动更新：原命令还没有执行'}));process.exit(3);}
process.exit(0);
`;
  fs.writeFileSync(dyBin,script,{mode:0o755});
  const prevPath=process.env.PATH;
  process.env.PATH=`${binDir}${path.delimiter}${prevPath}`;
  const s=new Service({open:()=>{},openUrl:()=>true,installTool:async()=>({ok:true,platform:'douyin',mode:'upgrade',toolName:'抖音小站官方工具',path:dyBin})});
  try{
    s.bind(S,dir);
    const r=await s.startLogin(S,{platform:'douyin',openBrowser:false});
    assert.equal(r.state,'pending');
    assert.equal(r.url,'https://creator.douyin.com/doubridge/login?code=retry-ok');
    s.cancelLogin(S,{platform:'douyin'});

    // 升级后旧 needsUpgrade 脏构建必须整体清掉，不再残留 failed build
    const g=s.current(S);
    s.updateRecord(g,'douyin',(item)=>{
      item.build={id:'old-up',needsUpgrade:true,verification:'failed',issues:[{level:'error',id:'official',title:'x',detail:'y'}]};
    });
    const prep=s.prepareToolInstall(S,{platform:'douyin',upgrade:true});
    await s.runToolInstall(S,prep.ticket);
    assert.equal(s.record(g).platforms.douyin.build,undefined);
  }finally{
    await s.close();
    process.env.PATH=prevPath;
    fs.rmSync(binDir,{recursive:true,force:true});
  }
});

test('工作台与弹窗交互去重与样式契约：抖音详情不双渲染登录框、数据门禁去重、小红书弹窗按钮与长 ID 规范',()=>{
  const taskSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/task.js'),'utf8');
  const trialSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/trial.js'),'utf8');
  const redJs=fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/red-publish.js'),'utf8');
  const redCss=fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/red-publish.css'),'utf8');

  assert.match(taskSrc,/douyinCloudPanel\(\{\s*inDetail:\s*true\s*\}\)/);
  assert.match(taskSrc,/if\s*\(inDetail\s*&&\s*c\.loaded\s*&&\s*\['no-tool',\s*'upgrade',\s*'blocked',\s*'login'\]\.includes\(c\.state\)\)\s*return\s*''/);
  assert.match(taskSrc,/const\s+hideAction\s*=\s*show\[1\]\?\.\[1\]\s*===\s*'direct-login'\s*&&\s*gateLoginActive/);
  assert.match(taskSrc,/if\(id==='xiaohongshu'\)await call\('build'/);
  assert.match(taskSrc,/const\s+digest\s*=\s*p\.digest\s*\|\|\s*plat\?\.digest/);
  assert.match(trialSrc,/const\s+kind=actionKind\|\|platformOf\(target\)\?\.next\?\.kind/);
  assert.match(trialSrc,/kind==='export'\?'正在导出 ZIP…'/);
  assert.match(redCss,/\.red-publish\s+button\.primary,\.red-publish\s+a\.button\.primary/);
  assert.match(redJs,/shortAccount\(f\.account\)/);
  assert.match(redJs,/footer\.append\(button\('返回',\(\)=>dialog\.close\(\)\),portalNode,exportBtn,actionNode\)/);
});

test('itch.io 授权失败说明具体阶段，回执仅触发一次且不暴露原始输出',async t=>{
  const {app,p,fake}=itchSetup(t);
  const {loginFailure,failures}=require('../../game-publisher/worker/itch-login.cjs');
  fake.identity=null;
  let finish,notifications=0;
  app.notify=()=>notifications++;
  app.login=(tool,done)=>{finish=done;return {started:Promise.resolve({url:'https://itch.io/user/oauth'})};};
  for(const [line,cause] of [
    ['retrieving wharf status: HTTP 401 unauthorized','denied'],
    ['retrieving wharf status: context deadline exceeded','network'],
    ['Could not save API key: permission denied','storage'],
    ['Could not create directory for storing API key','storage'],
    ['retrieving wharf status: unexpected response','verify'],
  ]){
    const raw=line+' example-private-value';
    await app.connect(p);
    assert.equal(app.connectionHint(S,p.gameKey).headline,'等待官网授权');
    assert.equal(loginFailure(raw),cause);
    finish(false,loginFailure(raw));
    const r=app.receipt(p);
    assert.ok(r.ref);
    assert.equal(r.problem,failures[cause]);
    assert.equal(app.receipt(p).ref,undefined);
    assert.equal(app.state(p).loginError,r.problem);
    assert.equal(app.connectionHint(S,p.gameKey).detail,r.problem);
    assert.equal(app.connectionHint('other',p.gameKey),null);
    assert.ok(!fs.readFileSync(app.cardsFile,'utf8').includes('example-private-value'));
  }
  assert.equal(notifications,5);
  await app.connect(p);
  finish(false,'cancelled');
  assert.equal(notifications,5);
  assert.equal(app.state(p).loginError,failures.cancelled);
  await app.connect(p);
  const restored=new ItchSession(newService(),{identity:()=>null});
  assert.equal(restored.state(p).loginError,failures.interrupted);
  fake.identity='B';finish(true);
  assert.equal(app.connectionHint(S,p.gameKey),null);
  assert.equal(app.state(p).loginError,'');
  assert.equal(notifications,6);
});

test('itch.io 首发英文资料取自游戏和英文包，允许传入润色文案，限制短描述长度',()=>{
  const {copyFor}=require('../../game-publisher/worker/itch-listing.cjs');
  const m=new Map([['game.json',Buffer.from(JSON.stringify({title:'测试',id:'night-ride',tags:['竞速'],inputs:['tap','keyboard']}))]]);
  const draft=copyFor(m,'测试');
  assert.equal(draft.title,'Night Ride');
  assert.match(draft.shortDescription,/racing/);
  assert.match(draft.description,/keyboard, touch/);
  m.set('locales/en.json',Buffer.from(JSON.stringify({title:'Moon Ride',desc:'Reach the moon.',howto:['Tap to steer.']})));
  const localized=copyFor(m,'测试');
  assert.equal(localized.title,'Moon Ride');
  assert.match(localized.description,/Reach the moon\.\n\nHow to play\nTap to steer/);
  const custom=copyFor(m,'测试',{slug:' ../MOON ride ',shortDescription:'a'.repeat(130)});
  assert.equal(custom.shortDescription.length,120);
  assert.equal(custom.slug,'moon-ride');
});
test('itch.io 首发资料不上传，进度、旧项目、跨会话均不能读取原图或重新取景',async t=>{
  const {app,p,fake}=itchSetup(t);
  service.playwrightOverride=false;
  const q={...p,project:'',listing:{title:'A </script> Game',description:'Jump just in time.'}};
  put('game.json',JSON.stringify({id:'new-game',title:'测试',howto:['跳跃']}));
  const before=service.check(S,'itch');
  assert.deepEqual(before.listingBrief.howto,['跳跃']);
  const {html,materials}=await app.openWithListing(q);
  assert.ok(!html.includes('A </script> Game'));
  assert.ok(html.includes('Jump just in time.'));
  assert.match(materials.warning,/Playwright/);
  assert.deepEqual(materials.files,[]);
  assert.ok(fs.existsSync(path.join(materials.dir,'listing.txt')));
  app.material({...q,reveal:true});
  assert.equal(opened.at(-1),path.join(materials.dir,'listing.txt'));
  assert.throws(()=>app.material({...q,slot:'../listing.txt'}));
  fs.writeFileSync(path.join(materials.dir,'01-cover.png'),Buffer.from('89504e470d0a1a0a'+'00'.repeat(16),'hex'));
  assert.ok(app.material({...q,slot:0,clipboard:true}).png);
  assert.match(app.material({...q,slot:0}).src,/^data:image\/png;base64,/);
  assert.throws(()=>app.material({...q,session:'other',slot:0}),code('STALE'));
  const recovered=new ItchSession(service);
  assert.equal(recovered.material({...q,slot:0}).src,app.material({...q,slot:0}).src);
  const status={...q,status:true,flow:'progress'};
  assert.equal((await app.openWithListing(status)).materials,undefined);
  assert.throws(()=>app.material({...status,slot:0}),code('READ_ONLY'));
  await assert.rejects(app.retake(status),code('READ_ONLY'));
  assert.equal((await app.openWithListing(p)).materials,undefined);
  assert.throws(()=>app.material({...p,slot:0}));
  assert.equal(fake.writes.length,0);
  assert.equal(service.check(S,'itch').files,before.files);
});

test('itch.io 卡片只复制当前会话指定的原图，宿主限流时不报告成功',async()=>{
  const calls=[];
  const cindy={
    onHostMessage(){},
    node:{request:async req=>{
      calls.push(req);
      return {ok:true,result:{ok:true,value:{png:'iVBORw0KGgo='}}};
    }},
    library:async req=>{calls.push(req);return {ok:true,bytes:8};}
  };
  const handle=require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8')+'\n;tool',{
    cindy,BroadcastChannel:class{postMessage(){}}
  });
  const args={session_context:{session_id:S,workdir_is_local:true},action:'copyImage',slot:2,
    gameKey:'1234567890abcdef',flow:require('node:crypto').randomUUID(),png:'fake',path:'/elsewhere'};
  const msg={tool:'itch_session_action',args};
  const result=await handle(msg);
  assert.equal(result._meta.data.copied,true);
  assert.equal(calls[0].method,'itchMaterial');
  assert.equal(calls[0].params.session,S);
  assert.equal(calls[0].params.slot,2);
  assert.equal(calls[0].params.path,undefined);
  assert.equal(calls[1].op,'clipboardWrite');
  assert.equal(calls[1].content,'iVBORw0KGgo=');
  assert.equal(JSON.stringify(result).includes('iVBOR'),false);
  cindy.library=async()=>({ok:false,errorCode:'RATE_LIMITED'});
  await assert.rejects(handle(msg),/3 秒/);
  args.session_context.workdir_is_read_only=true;
  await assert.rejects(handle(msg),/只读/);
  assert.equal(calls.length,3);
});

test('Agent 工具契约补齐：get_publish_status 透出素材/备选/readyToPublish/itch频道，check_game 等补齐 dir 与离线 guideTopic',async()=>{
  const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,'../../game-publisher/ghost.json'),'utf8'));
  const byName=new Map(manifest.tools.map(t=>[t.name,t]));
  assert.equal(manifest.tools.length,16);
  assert.ok(byName.has('manage_play'));
  for(const name of ['check_game','start_platform_edit','save_platform_edit','get_game_data']){
    assert.ok(byName.get(name)?.parameters?.properties?.dir,`${name} 应支持可选 dir`);
  }
  assert.ok(byName.get('check_game').parameters.properties.guideTopic);
  assert.ok(byName.get('red_session_action').parameters.properties.action.enum.includes('redExport'));

  install(['toy','taptap-play','douyin-interact-bridge-cli']);
  await service.state(S,{refresh:true,wait:true});
  const realState=await service.state(S);
  const mainSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8');
  const {tool}=require('node:vm').runInNewContext(mainSrc+'\n;({tool})',{
    cindy:{
      onHostMessage(){},
      send(){},
      request:async()=>({ok:true,context:{uiLocale:'zh-CN',theme:'light'}}),
      taskView:async()=>({ok:true}),
      node:{request:async({method,params})=>{
        if(method==='state')return {ok:true,result:{ok:true,value:realState}};
        if(method==='check')return {ok:true,result:{ok:true,value:{gameTitle:'街区甩尾',issues:[],bytes:100,files:2,officialGuide:'# Offline Guide',guideTopic:params.guideTopic}}};
        return {ok:true,result:{ok:true,value:{}}};
      }},
    },
    crypto:require('node:crypto'),
    BroadcastChannel:class{postMessage(){}},
    setTimeout(){},
  });

  const st=await tool({tool:'get_publish_status',callId:'agent-st-1',args:{session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  const bili=st.platforms.find(p=>p.id==='bilibili');
  const itch=st.platforms.find(p=>p.id==='itch');
  assert.ok(bili.materials&&typeof bili.materials.cover==='boolean'&&typeof bili.materials.icon==='boolean');
  assert.ok(typeof bili.readyToPublish==='boolean');
  assert.ok(typeof bili.nextAction==='string'&&bili.nextAction.length>0);
  assert.ok(bili.consoleUrl);
  assert.equal(itch.channel,'html5');

  const chk=await tool({tool:'check_game',callId:'agent-chk-1',args:{platform:'taptap',guideTopic:'port',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(chk.guideTopic,'port');
  assert.match(chk.officialGuide,/Offline Guide/);
});

test('TapTap Play 创作者条款前置拦截与离线 playGuide(topic)',async()=>{
  const binDir=fs.mkdtempSync(path.join(os.tmpdir(),'gp-play-terms-'));
  const modeFile=path.join(binDir,'mode.json');
  const playBin=path.join(binDir,'taptap-play');
  const script=`#!${process.execPath}
const fs=require('node:fs');
const mode=JSON.parse(fs.readFileSync(${JSON.stringify(modeFile)},'utf8'));
const a=process.argv.slice(2);
if(a[0]==='whoami'){
  console.log(JSON.stringify({signedIn:true,user:{name:'Play作者'},termsAccepted:mode.termsAccepted!==false,package:{bytes:33554432}}));
  process.exit(0);
}
if(a[0]==='guide'){
  console.log('Guide topic: '+(a[1]||'default'));
  process.exit(0);
}
process.exit(0);
`;
  fs.writeFileSync(playBin,script,{mode:0o755});
  fs.writeFileSync(modeFile,JSON.stringify({termsAccepted:false}));
  const prevPath=process.env.PATH;
  process.env.PATH=`${binDir}${path.delimiter}${prevPath}`;
  const s=newService();
  try{
    put('index.html',HTML+'<script>parent.postMessage({__g:1,type:"ready"},"*");</script>');
    put('game.json',JSON.stringify({title:'Play测试',desc:'一个好玩的测试游戏简介',hint:'点击开始',category:'casual',tags:['休闲'],howto:['点击屏幕','获得高分'],inputs:['tap'],platforms:['mobile'],poster:'#112233',mark:'★',devModel:'human-only',cover:'cover.webp'}));
    put('cover.webp',Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00\x30\x01\x00\x9d\x01\x2a\x58\x02\x20\x03\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00','binary'));
    s.bind(S,dir);
    await s.state(S,{refresh:true,wait:true,platform:'taptap'});
    const st1=await s.state(S,{platform:'taptap'});
    const p1=st1.platforms.find(x=>x.id==='taptap');
    assert.equal(p1.termsRequired,true);
    assert.equal(p1.headline,'还没有确认创作者条款');
    assert.equal(p1.next.kind,'link');
    assert.match(p1.next.url,/play\.taptap\.com\/works/);

    const guideRes=await s.playGuide(S,'takeover');
    assert.match(guideRes.text,/Guide topic: takeover/);
    assert.equal(guideRes.topic,'takeover');
  }finally{
    await s.close();
    process.env.PATH=prevPath;
    fs.rmSync(binDir,{recursive:true,force:true});
  }
});

test('对话 publish_game 结构化业务返回与交互卡（缺工具/未登录/结果未知解锁/传输超时防重传/抖音真机码/TapTap STALE_BASE 指引 manage_play）',async()=>{
  const mainSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8');
  const gameKey='0123456789abcdef';
  const sent=[];
  let mockPlatformState={
    id:'bilibili',name:'B 站',tone:'todo',headline:'需要安装官方工具',detail:'缺少 toy',
    needsTool:true,needsUpgrade:false,consoleUrl:'https://www.bilibili.com/toy/intro',
    next:{kind:'install',label:'一键安装官方工具'},alternate:{kind:'export',step:'export',label:'导出 ZIP'},
    digest:'abc123',issues:[],
  };
  let mockLoginStart={state:'pending',url:'https://account.bilibili.com/pc/account-pc/auth/oauth?client_id=test'};
  let mockPublishError=null;
  let mockDouyinCloud={
    state:'ready',taskId:'dy-888',consoleUrl:'https://creator.douyin.com/doubridge',
    current:{taskId:'dy-888',stage:'处理完成',publishStatus:'未投稿',url:'https://creator.douyin.com/doubridge/task/dy-888'},
    qrImage:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  };
  let resolvedArgs=null;
  const {tool,trialAction}=require('node:vm').runInNewContext(mainSrc+'\n;({tool,trialAction})',{
    cindy:{
      onHostMessage(){},
      send:m=>{sent.push(m);if(m.kind==='deposit_media')return {ok:true,url:'cindy-media://blobs/'+'b'.repeat(64)+'.png'};},
      confirm:async()=>({ok:true,confirmed:true}),
      request:async()=>({ok:true,context:{uiLocale:'zh-CN',theme:'light'}}),
      taskView:async()=>({ok:true}),
      node:{request:async({method,params})=>{
        if(method==='state')return {ok:true,result:{ok:true,value:{game:{key:gameKey,title:'街区甩尾',dir},platforms:[mockPlatformState]}}};
        if(method==='loginStart')return {ok:true,result:{ok:true,value:mockLoginStart}};
        if(method==='resolve'){resolvedArgs=params;mockPlatformState={...mockPlatformState,next:{kind:'build',label:'打包并检查'},tone:'ready',headline:'可以打包了'};return {ok:true,result:{ok:true,value:{ok:true}}};}
        if(method==='build')return {ok:true,result:{ok:false,code:'WORKING',message:'修改还没保存'}};
        if(method==='platformStatus')return {ok:true,result:{ok:true,value:{ok:true,mode:'status',platform:'douyin',...mockDouyinCloud}}};
        if(method==='playPublishPrepare')return {ok:true,result:{ok:false,code:'STALE_BASE',message:'线上版本已更新，请先同步。'}};
        if(method==='publishSession'){
          if(mockPublishError)return {ok:false,errorCode:'WORKER',message:mockPublishError};
          return {ok:true,result:{ok:true,value:{ok:true,mode:'export',platform:'douyin',reason:'not-logged-in',file:'/tmp/Douyin.zip',consoleUrl:'https://creator.douyin.com/doubridge',message:'已导出 ZIP'}}};
        }
        return {ok:true,result:{ok:true,value:{}}};
      }},
    },
    crypto:require('node:crypto'),
    BroadcastChannel:class{postMessage(){}},
    setTimeout(){},
  });

  // 1. B 站缺工具 -> 结构化 NO_TOOL + 安装卡片
  const rNoTool=await tool({tool:'publish_game',callId:'pub-1',args:{platform:'bilibili',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(rNoTool.ok,false);
  assert.equal(rNoTool.code,'NO_TOOL');
  assert.equal(rNoTool.execution,'not_executed');
  assert.equal(rNoTool.state,'awaiting_user');
  const card1=sent.filter(m=>m.type==='card-update'&&m.callId==='pub-1').at(-1);
  assert.ok(card1&&card1.html.includes(`pub:${gameKey}:bilibili:install`));

  // 2. B 站未登录 -> 自动发起 OAuth 并出授权卡片
  mockPlatformState={...mockPlatformState,needsTool:false,headline:'还没有登录',next:{kind:'login',label:'登录 B 站'}};
  const rLogin=await tool({tool:'publish_game',callId:'pub-2',args:{platform:'bilibili',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(rLogin.ok,false);
  assert.equal(rLogin.code,'NO_LOGIN');
  assert.equal(rLogin.verifyUrl,'https://account.bilibili.com/pc/account-pc/auth/oauth?client_id=test');
  const card2=sent.filter(m=>m.type==='card-update'&&m.callId==='pub-2').at(-1);
  assert.ok(card2&&card2.html.includes('data-ghost-link="https://account.bilibili.com/pc/account-pc/auth/oauth?client_id=test"'));

  // 3. UNKNOWN_RESULT -> 核对卡片 + 点击后台未收到解锁
  mockPlatformState={...mockPlatformState,tone:'warn',headline:'上次上传结果未知',next:{kind:'unknown'}};
  const rUnknown=await tool({tool:'publish_game',callId:'pub-3',args:{platform:'bilibili',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(rUnknown.ok,false);
  assert.equal(rUnknown.code,'UNKNOWN_RESULT');
  assert.equal(rUnknown.execution,'unknown');
  await trialAction({sessionId:S,callId:'pub-3',clickId:'clk-1',actionId:`pub:${gameKey}:bilibili:resolve_no`});
  assert.equal(resolvedArgs.session,S);
  assert.equal(resolvedArgs.platform,'bilibili');
  assert.equal(resolvedArgs.succeeded,false);

  // 4. build_platform_package 业务失败返回结构化 JSON（不丢 code/next）
  const rBuild=await tool({tool:'build_platform_package',callId:'bld-1',args:{platform:'bilibili',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(rBuild.ok,false);
  assert.equal(rBuild.code,'WORKING');
  assert.equal(rBuild.execution,'not_executed');
  assert.ok(Array.isArray(rBuild.next)&&rBuild.next.length>0);

  // 5. 传输超时保护 -> 明确标记 execution: 'unknown' 防盲目重传
  mockPlatformState={...mockPlatformState,tone:'ready',headline:'安装包已准备好',next:{kind:'action',step:'preview',label:'上传预览'}};
  mockPublishError='RPC timeout';
  const rTimeout=await tool({tool:'publish_game',callId:'pub-4',args:{platform:'bilibili',step:'preview',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(rTimeout.ok,false);
  assert.equal(rTimeout.code,'UNKNOWN_RESULT');
  assert.equal(rTimeout.execution,'unknown');

  // 6. 抖音 step=status（只读任务亦允许）：Agent JSON 剥离 base64 二维码省 token，卡片直出二维码图
  mockPublishError=null;
  mockPlatformState={id:'douyin',name:'抖音小站',tone:'ready',headline:'已上传调试包',needsTool:false,consoleUrl:'https://creator.douyin.com/doubridge',next:{kind:'action',step:'publish',label:'打开发布页投稿'},issues:[]};
  const rDyStatus=await tool({tool:'publish_game',callId:'pub-5',args:{platform:'douyin',step:'status',session_context:{session_id:S,workdir_is_local:true,workdir_is_read_only:true,workdir:dir}}});
  assert.equal(rDyStatus.ok,true);
  assert.equal(rDyStatus.hasQrImage,true);
  assert.equal(rDyStatus.qrDisplayedInCard,true);
  assert.equal(rDyStatus.qrImage,undefined);
  const card5=sent.filter(m=>m.type==='card-update'&&m.callId==='pub-5').at(-1);
  assert.ok(sent.some(m=>m.kind==='deposit_media' && m.data===mockDouyinCloud.qrImage && m.callId==='pub-5'));
  assert.match(card5.html,/src="cindy-media:\/\/blobs\/b{64}\.png"/);
  assert.doesNotMatch(card5.html,/data:image\/png;base64,/);

  // 7. TapTap STALE_BASE 结构化指引 manage_play(action="sync") 并发送同步卡片
  mockPlatformState={id:'taptap',name:'TapTap Play',tone:'ready',headline:'安装包已准备好',needsTool:false,consoleUrl:'https://play.taptap.com/create',next:{kind:'action',step:'publish',label:'公开发布'},issues:[]};
  const rStale=await tool({tool:'publish_game',callId:'pub-6',args:{platform:'taptap',step:'publish',public:true,session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(rStale.ok,false);
  assert.equal(rStale.code,'STALE_BASE');
  assert.equal(rStale.execution,'not_executed');
  assert.match(rStale.next[0],/manage_play/);
  const card6=sent.filter(m=>m.type==='card-update'&&m.callId==='pub-6').at(-1);
  assert.ok(card6&&card6.html.includes(`pub:${gameKey}:taptap:sync`));

  const ready=mockPlatformState;
  mockLoginStart={state:'pending',url:'https://play.taptap.com/login'};
  for(const [code,change] of [
    ['NO_LOGIN',{next:{kind:'login'}}],
    ['TERMS_REQUIRED',{termsRequired:true}],
    ['UNKNOWN_RESULT',{next:{kind:'unknown'}}],
  ]){
    mockPlatformState={...ready,...change};
    const callId='tap-'+code;
    const blocked=await tool({tool:'publish_game',callId,args:{platform:'taptap',public:true,session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
    assert.equal(blocked.code,code);
    assert.equal(blocked.state,'awaiting_user');
    assert.equal(blocked.execution,code==='UNKNOWN_RESULT'?'unknown':'not_executed');
    assert.ok(sent.some(m=>m.type==='card-update'&&m.callId===callId&&m.html));
  }
});

test('小红书 Windows fchmod 报错透出 WINDOWS_FCHMOD 并在卡片底部提供一键导出合规 ZIP 兜底',async()=>{
  install(['redminitool']);
  setMode({redminitool:{fchmod:true}});
  const game=service.current(S);
  await assert.rejects(
    service.red.connect({session:S,gameKey:game.key,flow:'f-win-1'}),
    code('WINDOWS_FCHMOD'),
  );
  const redJs=fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/red-publish.js'),'utf8');
  const redSess=fs.readFileSync(path.join(__dirname,'../../game-publisher/ui/red-session.js'),'utf8');
  assert.match(redJs,/WINDOWS_FCHMOD/);
  assert.match(redJs,/导出合规 ZIP/);
  assert.match(redSess,/redExport/);
});

test('边界自查回归：assertReady 透传 issues、抖音 NEEDS_PREVIEW/40380/未登卡片、旧官方检查不死锁、无效 guideTopic 不丢静态结果与卡片 STALE 自动重打包',async()=>{
  // 1. assertReady 透传 data.issues
  put('index.html','<html><body><script>fetch("https://example.com/api")</script></body></html>');
  let caughtErr=null;
  try{ await service.build(S,'taptap'); }catch(e){ caughtErr=e; }
  assert.equal(caughtErr?.code,'HAS_ERRORS');
  assert.ok(Array.isArray(caughtErr?.data?.issues)&&caughtErr.data.issues.some(i=>i.level==='error'));

  // 2. main.js 边界回归
  const mainSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8');
  const gameKey='0123456789abcdef';
  const sent=[];
  let buildCount=0;
  let prepareCount=0;
  let mockStatePlatform=null;
  let publishSessionMode=null;
  const {tool,trialAction}=require('node:vm').runInNewContext(mainSrc+'\n;({tool,trialAction})',{
    cindy:{
      onHostMessage(){},
      send:m=>sent.push(m),
      confirm:async()=>({ok:true,confirmed:true}),
      request:async()=>({ok:true,context:{uiLocale:'zh-CN',theme:'light'}}),
      taskView:async()=>({ok:true}),
      node:{request:async({method,params})=>{
        if(method==='state'){
          return {ok:true,result:{ok:true,value:{game:{key:gameKey,title:'街区甩尾',dir},platforms:[mockStatePlatform]}}};
        }
        if(method==='loginStart'){
          return {ok:true,result:{ok:true,value:{state:'pending',url:'https://creator.douyin.com/oauth?code=1'}}};
        }
        if(method==='publishSession'){
          if(publishSessionMode==='needs_preview'){
            return {ok:true,result:{ok:false,code:'NEEDS_PREVIEW',message:'请先上传调试包并真机验收后再投稿。'}};
          }
          if(publishSessionMode==='has_errors'){
            return {ok:true,result:{ok:false,code:'HAS_ERRORS',message:'还有 1 个问题要先解决。',data:{issues:[{level:'error',id:'bad',title:'缺少入口'}]}}};
          }
          return {ok:true,result:{ok:true,value:{ok:true,mode:'upload',platform:params.platform,step:'preview',state:'done',execution:'executed',url:'https://www.bilibili.com/toy/p/1'}}};
        }
        if(method==='build'){
          buildCount++;
          return {ok:true,result:{ok:true,value:{ok:true,issues:[]}}};
        }
        if(method==='prepare'){
          prepareCount++;
          if(prepareCount===1)return {ok:true,result:{ok:false,code:'STALE',message:'请重新打包'}};
          return {ok:true,result:{ok:true,value:{ticket:'tk-1',confirm:{body:'确认上传',confirmText:'上传'}}}};
        }
        if(method==='run')return {ok:true,result:{ok:true,value:{started:true}}};
        return {ok:true,result:{ok:true,value:{}}};
      }},
    },
    crypto:require('node:crypto'),
    BroadcastChannel:class{postMessage(){}},
    setTimeout(){},
  });

  // 2a. 未连接 itch 在 get_publish_status 中 readyToPublish 应为 false 且 canExport 为 true
  mockStatePlatform={id:'itch',name:'itch.io',tone:'ready',headline:'连接 itch.io',account:null,needsTool:false,next:{kind:'cindy',task:'itch',label:'在对话中发布'},alternate:{kind:'export',step:'export',label:'导出 ZIP'},issues:[]};
  const stItch=await tool({tool:'get_publish_status',callId:'edge-1',args:{platform:'itch',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(stItch.platforms[0].readyToPublish,false);
  assert.equal(stItch.platforms[0].canExport,true);

  // 2b. export_platform_package 业务阻断返回结构化 JSON（含 issues）
  publishSessionMode='has_errors';
  const rExp=await tool({tool:'export_platform_package',callId:'edge-2',args:{platform:'bilibili',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(rExp.ok,false);
  assert.equal(rExp.code,'HAS_ERRORS');
  assert.equal(rExp.execution,'not_executed');
  assert.equal(rExp.issues.length,1);

  // 2c. 抖音 step=publish 遇 40380 applyLink 应返回 BLOCKED 并发送权限申请卡片
  mockStatePlatform={id:'douyin',name:'抖音小站',tone:'ready',headline:'可以打包了',account:null,needsTool:false,applyLink:{url:'https://wj.toutiao.com/apply',label:'申请抖音小站资格'},consoleUrl:'https://creator.douyin.com/doubridge',next:{kind:'build',label:'打包并检查'},issues:[]};
  const rDyBlocked=await tool({tool:'publish_game',callId:'edge-3',args:{platform:'douyin',step:'publish',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(rDyBlocked.ok,false);
  assert.equal(rDyBlocked.code,'BLOCKED');
  assert.equal(rDyBlocked.state,'awaiting_user');
  const cardBlocked=sent.filter(m=>m.type==='card-update'&&m.callId==='edge-3').at(-1);
  assert.ok(cardBlocked&&cardBlocked.html.includes('https://wj.toutiao.com/apply'));

  // 2d. 抖音 step=publish 在未 upload 前返回 NEEDS_PREVIEW 时，next 必须指引 step="upload" 而非 step="preview"
  mockStatePlatform={id:'douyin',name:'抖音小站',tone:'ready',headline:'安装包已准备好',account:'抖音作者',needsTool:false,consoleUrl:'https://creator.douyin.com/doubridge',next:{kind:'action',step:'upload',label:'上传'},issues:[]};
  publishSessionMode='needs_preview';
  const rDyNeedUp=await tool({tool:'publish_game',callId:'edge-4',args:{platform:'douyin',step:'publish',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(rDyNeedUp.ok,false);
  assert.equal(rDyNeedUp.code,'NEEDS_PREVIEW');
  assert.match(rDyNeedUp.next[0],/step:\s*"upload"/);

  // 2e. 缓存的官方检查失败（alternate.kind==='build'）不应死锁 publish_game 重试
  mockStatePlatform={id:'bilibili',name:'B 站',tone:'todo',headline:'没有通过发布前检查',account:'UP主',needsTool:false,consoleUrl:'https://www.bilibili.com/toy/intro',next:{kind:'cindy',task:'fix',label:'让 Cindy 修复'},alternate:{kind:'build',label:'重新检查'},issues:[{level:'error',id:'official',title:'瞬时网络错误'}]};
  publishSessionMode='ok';
  const rRetry=await tool({tool:'publish_game',callId:'edge-5',args:{platform:'bilibili',step:'preview',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(rRetry.ok,true);
  assert.equal(rRetry.url,'https://www.bilibili.com/toy/p/1');

  // 2f. 卡片点击提交若遇 STALE 自动重打包后再触发原生确认上传
  await trialAction({sessionId:S,callId:'edge-6',clickId:'clk-stale',actionId:`pub:${gameKey}:bilibili:submit`});
  assert.equal(buildCount,1);
  assert.equal(prepareCount,2);
});

test('边界防重叠回归：TapTap 同步/评审/回退/状态与 itch 首发资料唯一归口，防止重复实现',async()=>{
  // 1. 清单契约边界：16 工具上限、manage_play 独占 Play 后置管理、publish_game 不重复声明 sync 等步骤、保留 itch listing
  const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,'../../game-publisher/ghost.json'),'utf8'));
  assert.equal(manifest.tools.length,16);
  const byName=new Map(manifest.tools.map(t=>[t.name,t]));
  const playActions=byName.get('manage_play')?.parameters?.properties?.action?.enum||[];
  for(const act of ['status','sync','resolve_sync','apply','reply','recheck','shots','rollback','follow','unfollow','resolve']){
    assert.ok(playActions.includes(act),`manage_play 应保留 ${act}`);
  }
  const pubSteps=byName.get('publish_game')?.parameters?.properties?.step?.enum||[];
  for(const dup of ['sync','resolve_sync','apply','reply','recheck','rollback','follow','unfollow']){
    assert.ok(!pubSteps.includes(dup),`publish_game.step 不得重复声明 manage_play 的 ${dup}`);
  }
  const listingProps=Object.keys(byName.get('publish_game')?.parameters?.properties?.listing?.properties||{});
  assert.deepEqual(listingProps.sort(),['description','shortDescription','slug','title']);

  // 四语本地化保留 manage_play 与 itch listingBrief 说明
  for(const loc of ['zh-CN','en','ja','ko']){
    const dict=JSON.parse(fs.readFileSync(path.join(__dirname,`../../game-publisher/locales/${loc}.json`),'utf8'));
    assert.ok(dict.tools?.manage_play?.description,`${loc} 应保留 manage_play 描述`);
    assert.match(dict.tools?.publish_game?.description||'',/listingBrief/,`${loc} 应保留 itch listingBrief 描述`);
  }

  // 2. Worker / Service 唯一实现边界：禁止存在重复 syncPlatform/sync RPC，platformStatus('taptap') 必须委托 PlayFlow
  assert.equal(typeof Service.prototype.syncPlatform,'undefined');
  const indexSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/worker/index.cjs'),'utf8');
  assert.doesNotMatch(indexSrc,/^\s*sync\s*:/m);

  const s=newService();
  try{
    s.bind(S,dir);
    const g=s.current(S);
    const delegated={bound:true,live:'snap-live',community:'snap-comm',gameKey:g.key};
    let playStatusCalled=null;
    s.play.status=async(session,key)=>{playStatusCalled={session,key};return delegated;};
    const res=await s.platformStatus(S,'taptap');
    assert.strictEqual(res,delegated);
    assert.deepEqual(playStatusCalled,{session:S,key:g.key});
  }finally{
    await s.close();
  }

  // 3. TapTap devModel 规则保持唯一口径（拒绝 undisclosed，接受 human-only）
  const taptap=require('../../game-publisher/platforms/taptap.cjs');
  const mkFiles=(devModel)=>new Map([
    ['index.html',Buffer.from('<html><script>parent.postMessage({__g:1,type:"ready"},"*")</script></html>')],
    ['cover.webp',Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00\x30\x01\x00\x9d\x01\x2a\x58\x02\x20\x03\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00','binary')],
    ['game.json',Buffer.from(JSON.stringify({title:'边界测试',desc:'验证唯一规则口径的测试游戏',hint:'点击开始',category:'casual',tags:['休闲'],howto:['点击开始','避开障碍'],inputs:['tap'],platforms:['mobile'],poster:'#112233',mark:'★',devModel,cover:'cover.webp'}))],
  ]);
  assert.ok(taptap.checks(mkFiles('undisclosed')).some(i=>i.id==='game-devModel'&&i.level==='error'));
  assert.ok(!taptap.checks(mkFiles('human-only')).some(i=>i.id==='game-devModel'));

  // 4. main.js 路由防重叠：Play 状态/发布/卡片同步与 itch listing 均走唯一归口
  const mainSrc=fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8');
  const gameKey='0123456789abcdef';
  const calls=[];
  const {tool,trialAction}=require('node:vm').runInNewContext(mainSrc+'\n;({tool,trialAction})',{
    cindy:{
      onHostMessage(){},
      send(){},
      confirm:async()=>({ok:true,confirmed:true}),
      request:async()=>({ok:true,context:{uiLocale:'zh-CN',theme:'light'}}),
      taskView:async()=>({ok:true}),
      node:{request:async({method,params})=>{
        calls.push({method,params});
        if(method==='state')return {ok:true,result:{ok:true,value:{game:{key:gameKey,title:'街区甩尾',dir},platforms:[{id:'taptap',name:'TapTap Play',tone:'ready',headline:'安装包已准备好',needsTool:false,next:{kind:'action',step:'publish',label:'公开发布'},issues:[]}]}}};
        if(method==='playStatus')return {ok:true,result:{ok:true,value:{bound:true,live:'snap-1',gameKey}}};
        if(method==='playPublishPrepare')return {ok:true,result:{ok:true,value:{ticket:'pub-tk',confirm:{body:'公开',confirmText:'公开'}}}};
        if(method==='playPublishFinish')return {ok:true,result:{ok:true,value:{ok:true,state:'done',execution:'executed',snapshot:'snap-2'}}};
        if(method==='playPrepare')return {ok:true,result:{ok:true,value:{ticket:'sync-tk',confirm:{body:'同步',confirmText:'同步'}}}};
        if(method==='playExecute')return {ok:true,result:{ok:true,value:{execution:'executed',synced:true,message:'已同步'}}};
        if(method==='itchPage')return {ok:true,result:{ok:true,value:{html:'<div/>',materials:{cover:true,shots:2}}}};
        throw new Error(`不应调用重叠 RPC: ${method}`);
      }},
    },
    crypto:require('node:crypto'),
    BroadcastChannel:class{postMessage(){}},
    setTimeout(){},
  });

  // 4a. TapTap step=status 走 playStatus，不走 platformStatus
  const stRes=await tool({tool:'publish_game',callId:'dup-1',args:{platform:'taptap',step:'status',session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(stRes.live,'snap-1');
  assert.ok(calls.some(c=>c.method==='playStatus'));
  assert.ok(!calls.some(c=>c.method==='platformStatus'));

  // 4b. TapTap step=publish 走 playPublishPrepare -> playPublishFinish，不走通用 publishSession
  calls.length=0;
  const pubRes=await tool({tool:'publish_game',callId:'dup-2',args:{platform:'taptap',step:'publish',public:true,submitForReview:true,session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  assert.equal(pubRes.snapshot,'snap-2');
  assert.ok(calls.some(c=>c.method==='playPublishPrepare'&&c.params.submitForReview===true));
  assert.ok(calls.some(c=>c.method==='playPublishFinish'&&c.params.ticket==='pub-tk'));
  assert.ok(!calls.some(c=>c.method==='publishSession'));

  // 4c. 卡片点击 pub:...:taptap:sync 走 managePlay（playPrepare action=sync -> playExecute），绝不调用旧 sync RPC
  calls.length=0;
  await trialAction({sessionId:S,callId:'dup-3',clickId:'clk-sync',actionId:`pub:${gameKey}:taptap:sync`});
  assert.ok(calls.some(c=>c.method==='playPrepare'&&c.params.action==='sync'&&c.params.gameKey===gameKey));
  assert.ok(calls.some(c=>c.method==='playExecute'&&c.params.ticket==='sync-tk'));
  assert.ok(!calls.some(c=>c.method==='sync'));

  // 4d. itch.io publish_game 透传 listing 并返回 materials
  calls.length=0;
  const listing={title:'Drift Frame',slug:'drift-frame',shortDescription:'Corner drift arcade.',description:'Tap to drift.'};
  const itchRes=await tool({tool:'publish_game',callId:'dup-4',args:{platform:'itch',listing,session_context:{session_id:S,workdir_is_local:true,workdir:dir}}});
  const itchCall=calls.find(c=>c.method==='itchPage');
  assert.equal(itchCall?.params?.listing?.slug,'drift-frame');
  assert.equal(itchRes.structuredContent.materials.shots,2);
});

test('抖音小站 PC 与双端发布全流程：Godot 拦截、pc_cover 16:9 校验、pack-pc、upload-pc 与 PC ZIP 导出', async () => {
  const douyin = require('../../game-publisher/platforms/douyin.cjs');

  // 1. 静态规则分端检验：PC/双端拦截 Godot，PC 端不误报移动端专属 .webp 警告
  const mkPng = (w, h) => {
    const b = Buffer.alloc(33, 0);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
    b.writeUInt32BE(13, 8);
    b.write('IHDR', 12, 'ascii');
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    return b;
  };
  const godotFiles = new Map([
    ['index.html', Buffer.from('<!doctype html><script>const GODOT_CONFIG = {};</script>')],
    ['game.pck', Buffer.from('GDPC')],
    ['sprite.webp', Buffer.from('RIFF')],
  ]);
  assert.ok(douyin.checks(godotFiles, { target: 'pc' }).some((i) => i.id === 'pc-godot' && i.level === 'error'));
  assert.ok(douyin.checks(godotFiles, { target: 'both' }).some((i) => i.id === 'pc-godot' && i.level === 'error'));
  assert.ok(!douyin.checks(godotFiles, { target: 'mobile' }).some((i) => i.id === 'pc-godot'));
  assert.ok(!douyin.checks(godotFiles, { target: 'pc' }).some((i) => i.id === 'dy-webp'));
  assert.ok(douyin.checks(godotFiles, { target: 'mobile' }).some((i) => i.id === 'dy-webp'));
  assert.ok(douyin.checks(godotFiles, { target: 'both' }).some((i) => i.id === 'dy-webp'));

  // 2. 包体预算分端检验：PC 端允许 60 MB（< 200 MiB），移动端/双端仍严格拦截 > 50 MB
  assert.equal(douyin.packageChecks({ unpackedBytes: 60 * 1024 * 1024, zipBytes: 60 * 1024 * 1024 }, new Map(), { target: 'pc' }).length, 0);
  assert.ok(douyin.packageChecks({ unpackedBytes: 60 * 1024 * 1024, zipBytes: 60 * 1024 * 1024 }, new Map(), { target: 'mobile' }).some((i) => i.id === 'zip-size'));
  assert.ok(douyin.packageChecks({ unpackedBytes: 60 * 1024 * 1024, zipBytes: 60 * 1024 * 1024 }, new Map(), { target: 'both' }).some((i) => i.id === 'zip-size'));

  // 3. pc_cover 绑定与尺寸提示（竖图告警、16:9 横图无告警；非抖音平台拒绝 pc_cover）
  const portraitFile = path.join(dir, 'portrait-cover.png');
  const landscapeFile = path.join(dir, 'pc-landscape-cover.png');
  fs.writeFileSync(portraitFile, mkPng(1080, 1920));
  fs.writeFileSync(landscapeFile, mkPng(1920, 1080));
  assert.throws(() => service.setPlatformMaterial(S, { platform: 'bilibili', kind: 'pc_cover', filePath: landscapeFile }), code('BAD_KIND'));
  const warnPc = service.setPlatformMaterial(S, { platform: 'douyin', kind: 'pc_cover', filePath: portraitFile });
  assert.equal(warnPc.saved, true);
  assert.ok(warnPc.warnings.some((w) => /16:9/.test(w)));
  const okPc = service.setPlatformMaterial(S, { platform: 'douyin', kind: 'pc_cover', filePath: landscapeFile });
  assert.equal(okPc.warnings.length, 0);
  const okMob = service.setPlatformMaterial(S, { platform: 'douyin', kind: 'cover', filePath: portraitFile });
  assert.equal(okMob.warnings.length, 0);
  const matQuery = service.setPlatformMaterial(S, { platform: 'douyin' });
  assert.equal(matQuery.cover.saved, true);
  assert.equal(matQuery.pcCover.saved, true);

  // 工作台 UI materials() 也支持读写抖音 pc_cover
  const fakeJpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 0x11), Buffer.from([0xff, 0xd9])]);
  const uiSaved = service.materials(S, { gameKey: service.current(S).key, platform: 'douyin', kind: 'pc_cover', image: `data:image/jpeg;base64,${fakeJpg.toString('base64')}` });
  assert.equal(uiSaved.saved, true);
  const uiRead = service.materials(S, { gameKey: service.current(S).key, platform: 'douyin' });
  assert.ok(uiRead.pc_cover?.startsWith('data:image/jpeg;base64,'));

  // 4. PC 单端构建（pack-pc）与上传（upload-pc），并解析 style_checks 回执与下一步指引
  setMode({
    'douyin-interact-bridge-cli': {
      taskId: 'dy-pc-99',
      version: 'v3',
      uploadExtra: {
        style_checks: { status: 'pending', screenshot_error: 'headless capture timeout', warnings: ['建议提高首屏对比度'] },
      },
    },
  });
  const pcBuild = await service.build(S, 'douyin', undefined, { target: 'pc' });
  assert.equal(pcBuild.target, 'pc');
  assert.ok(pcBuild.pcPackagePath && fs.existsSync(pcBuild.pcPackagePath));
  assert.ok(calls().some((c) => c.name === 'douyin-interact-bridge-cli' && c.args[0] === 'pack-pc'));

  const pcUp = await service.publishSession(S, { platform: 'douyin', step: 'upload', target: 'pc' });
  assert.equal(pcUp.ok, true);
  assert.equal(pcUp.workId, 'dy-pc-99');
  assert.equal(pcUp.version, 'v3');
  assert.equal(pcUp.styleChecks?.status, 'pending');
  assert.equal(pcUp.styleChecks?.screenshotError, 'headless capture timeout');
  assert.match(pcUp.nextStepHint || '', /style-check/);
  const upPcCall = calls().find((c) => c.name === 'douyin-interact-bridge-cli' && c.args[0] === 'upload-pc');
  assert.ok(upPcCall, 'PC 端上传必须调用 upload-pc');
  assert.ok(upPcCall.args.includes('--pc-package'));
  assert.ok(upPcCall.args.includes('--pc-cover'));
  assert.ok(!upPcCall.args.includes('--mobile-package'));

  // 5. 双端构建（pack + pack-pc）与双端上传（upload-pc 同时带 --pc-package / --mobile-package / --pc-cover / --cover）
  fs.rmSync(path.join(fakeHome, 'calls.log'), { force: true });
  const bothUp = await service.publishSession(S, { platform: 'douyin', step: 'upload', target: 'both' });
  assert.equal(bothUp.ok, true);
  const dyCalls = calls().filter((c) => c.name === 'douyin-interact-bridge-cli');
  assert.ok(dyCalls.some((c) => c.args[0] === 'pack'));
  assert.ok(dyCalls.some((c) => c.args[0] === 'pack-pc'));
  const bothUploadCall = dyCalls.find((c) => c.args[0] === 'upload-pc');
  assert.ok(bothUploadCall.args.includes('--pc-package'));
  assert.ok(bothUploadCall.args.includes('--mobile-package'));
  assert.ok(bothUploadCall.args.includes('--pc-cover'));
  assert.ok(bothUploadCall.args.includes('--cover'));

  // 6. 仅导出 PC ZIP（exportOnly + target=pc）走 pack-pc 导出
  const expPc = await service.publishSession(S, { platform: 'douyin', exportOnly: true, target: 'pc' });
  assert.equal(expPc.ok, true);
  assert.equal(expPc.mode, 'export');
  assert.equal(expPc.target, 'pc');
  assert.ok(expPc.file && fs.existsSync(expPc.file));
});

test('抖音小站首屏样式复检（style-check）、open 直链兜底、草稿暴露与对话卡片联动', async () => {
  // 1. 未绑定任务时直接调 style-check 返回 NO_TASK
  await assert.rejects(() => service.douyinStyleCheck(S, {}), code('NO_TASK'));

  // 2. 未绑定任务但云端有未投稿草稿时，douyinCloud 暴露 draftTaskId
  setMode({
    'douyin-interact-bridge-cli': {
      tasks: [
        { task_id: 'dy-draft-7', title: '未投稿草稿', stage_text: '处理成功', publish_status_text: '未投稿' },
      ],
    },
  });
  const unboundCloud = await service.douyinCloud(S, { refresh: true });
  assert.equal(unboundCloud.state, 'ready');
  assert.equal(unboundCloud.taskId, null);
  assert.equal(unboundCloud.draftTaskId, 'dy-draft-7');

  // 3. 绑定任务且 status 缺少 url、带 style_checks pending 时：自动调 open --no-open 补直链并解析 styleChecks
  service.saveSettings(S, 'douyin', { workId: 'dy-task-55' });
  setMode({
    'douyin-interact-bridge-cli': {
      taskId: 'dy-task-55',
      statusOmitUrl: true,
      openUrl: 'https://creator.douyin.com/doubridge/direct/dy-task-55',
      styleChecks: { status: 'pending', screenshot_error: 'timeout' },
    },
  });
  const boundCloud = await service.douyinCloud(S, { refresh: true });
  assert.equal(boundCloud.current.url, 'https://creator.douyin.com/doubridge/direct/dy-task-55');
  assert.equal(boundCloud.current.styleChecks?.status, 'pending');
  assert.equal(boundCloud.current.styleChecks?.screenshotError, 'timeout');
  const openCall = calls().find((c) => c.name === 'douyin-interact-bridge-cli' && c.args[0] === 'open');
  assert.ok(openCall && openCall.args.includes('--no-open') && openCall.args.includes('dy-task-55'));

  // 4. 调用 publishSession(step='style-check') 带首屏截图直接续跑（不重传包）
  const shotFile = path.join(dir, 'first-screen.png');
  fs.writeFileSync(shotFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]));
  fs.rmSync(path.join(fakeHome, 'calls.log'), { force: true });
  const scRes = await service.publishSession(S, { platform: 'douyin', step: 'style-check', target: 'pc', firstScreen: 'first-screen.png', version: 'v3' });
  assert.equal(scRes.ok, true);
  assert.equal(scRes.mode, 'style-check');
  assert.equal(scRes.taskId, 'dy-task-55');
  assert.equal(scRes.styleChecks?.status, 'passed');
  const scCall = calls().find((c) => c.name === 'douyin-interact-bridge-cli' && c.args[0] === 'style-check');
  assert.ok(scCall && scCall.args.includes('--platform') && scCall.args.includes('pc') && scCall.args.includes('--first-screen') && scCall.args.includes('--version'));
  assert.ok(!calls().some((c) => ['upload', 'upload-pc'].includes(c.args[0])), 'style-check 不应重新上传包体');

  // 5. main.js 对话卡片联动：上传待复检卡片含 style_check 按钮，点击走 douyinStyleCheck（保留 120s timeoutMs 钳制与 maxTotalMs: 180000）
  const mainSrc = fs.readFileSync(path.join(__dirname, '../../game-publisher/main.js'), 'utf8');
  const gameKey = '0123456789abcdef';
  const sentCards = [];
  const rpcCalls = [];
  const { tool, trialAction } = require('node:vm').runInNewContext(mainSrc + '\n;({tool,trialAction})', {
    cindy: {
      onHostMessage() {},
      send(m) { if (m.type === 'card-update') sentCards.push(m); },
      confirm: async () => ({ ok: true, confirmed: true }),
      request: async () => ({ ok: true, context: { uiLocale: 'zh-CN', theme: 'light' } }),
      node: {
        request: async ({ method, params, timeoutMs, maxTotalMs }) => {
          rpcCalls.push({ method, params, timeoutMs, maxTotalMs });
          if (method === 'state') {
            return { ok: true, result: { ok: true, value: { game: { key: gameKey, title: '街区甩尾', dir }, platforms: [{ id: 'douyin', name: '抖音小站', tone: 'ready', headline: '可上传', account: '抖音创作者', needsTool: false, target: 'pc', consoleUrl: 'https://creator.douyin.com/doubridge', next: { kind: 'action', step: 'upload', label: '上传 PC 版到抖音小站' }, issues: [] }] } } };
          }
          if (method === 'publishSession' && params.step === 'upload') {
            return { ok: true, result: { ok: true, value: { ok: true, mode: 'upload', step: 'upload', platform: 'douyin', workId: 'dy-task-55', styleChecks: { status: 'pending', screenshotError: 'timeout' }, summary: '首屏待复检' } } };
          }
          if (method === 'publishSession' && params.step === 'style-check') {
            return { ok: true, result: { ok: false, code: 'NO_TASK', message: '还没有绑定抖音小站任务。' } };
          }
          if (method === 'douyinStyleCheck') {
            return { ok: true, result: { ok: true, value: { ok: true, mode: 'style-check', platform: 'douyin', taskId: 'dy-task-55', styleChecks: { status: 'passed', warnings: [] }, consoleUrl: 'https://creator.douyin.com/doubridge', message: '首屏样式校验已通过' } } };
          }
          throw new Error(`Unexpected RPC: ${method}`);
        },
      },
    },
    crypto: require('node:crypto'),
    BroadcastChannel: class { postMessage() {} },
    setTimeout() {},
  });

  await tool({ tool: 'publish_game', callId: 'dy-c1', args: { platform: 'douyin', step: 'upload', target: 'pc', session_context: { session_id: S, workdir_is_local: true, workdir: dir } } });
  assert.ok(sentCards.at(-1).html.includes(`pub:${gameKey}:douyin:style_check`), '上传待复检卡片应包含首屏样式复检按钮');

  await trialAction({ sessionId: S, callId: 'dy-c1', clickId: 'clk-sc', actionId: `pub:${gameKey}:douyin:style_check` });
  const scRpc = rpcCalls.find((c) => c.method === 'douyinStyleCheck');
  assert.ok(scRpc);
  assert.equal(scRpc.timeoutMs, 120_000, '须保留宿主 120s timeoutMs 钳制');
  assert.equal(scRpc.maxTotalMs, 180_000, 'douyinStyleCheck 应通过 maxTotalMs 申请 180s 总预算');
  assert.ok(sentCards.at(-1).html.includes('首屏校验通过'));

  const noTaskRes = await tool({ tool: 'publish_game', callId: 'dy-c2', args: { platform: 'douyin', step: 'style-check', session_context: { session_id: S, workdir_is_local: true, workdir: dir } } });
  assert.equal(noTaskRes.ok, false);
  assert.equal(noTaskRes.code, 'NO_TASK');
  assert.equal(noTaskRes.execution, 'not_executed');

  // 6. 未登录时调抖音 step=status 渲染「登录抖音小站 + 导出 ZIP」卡片，而非误渲染「刷新进度与真机码」
  const loginCards = [];
  const { tool: dyLoginTool } = require('node:vm').runInNewContext(mainSrc + '\n;({tool})', {
    cindy: {
      onHostMessage() {},
      send(m) { if (m.type === 'card-update') loginCards.push(m); },
      confirm: async () => ({ ok: true, confirmed: true }),
      request: async () => ({ ok: true, context: { uiLocale: 'zh-CN', theme: 'light' } }),
      node: {
        request: async ({ method }) => {
          if (method === 'state') {
            return { ok: true, result: { ok: true, value: { game: { key: gameKey, title: '街区甩尾', dir }, platforms: [{ id: 'douyin', name: '抖音小站', tone: 'ready', headline: '安装包已准备好', account: null, needsTool: false, consoleUrl: 'https://creator.douyin.com/doubridge', next: { kind: 'export', step: 'export', label: '导出 ZIP' }, alternate: { kind: 'login', label: '登录抖音小站' }, issues: [] }] } } };
          }
          if (method === 'platformStatus') {
            return { ok: true, result: { ok: true, value: { ok: false, mode: 'status', platform: 'douyin', state: 'login', message: '还没有登录抖音小站工具。', consoleUrl: 'https://creator.douyin.com/doubridge' } } };
          }
          throw new Error(`Unexpected RPC: ${method}`);
        },
      },
    },
    crypto: require('node:crypto'),
    BroadcastChannel: class { postMessage() {} },
    setTimeout() {},
  });
  await dyLoginTool({ tool: 'publish_game', callId: 'dy-login-st', args: { platform: 'douyin', step: 'status', session_context: { session_id: S, workdir_is_local: true, workdir: dir } } });
  const dyLoginHtml = loginCards.at(-1)?.html || '';
  assert.ok(dyLoginHtml.includes(`pub:${gameKey}:douyin:login`), '未登录查抖音状态应渲染登录按钮');
  assert.ok(dyLoginHtml.includes(`pub:${gameKey}:douyin:export`), '未登录查抖音状态应保留导出 ZIP 备选按钮');
  assert.ok(!dyLoginHtml.includes('刷新进度与真机码'), '未登录时不应误渲染云端真机码刷新按钮');
});

test('B 站云端作品/审核回执/只读通知/绑定视频与跨平台退出登录回归', async () => {
  // 1. B 站 bilibiliCloud / platformStatus('bilibili')：拉取 mylist + review-info + notify --peek + video list
  service.saveSettings(S, 'bilibili', { workId: 'T100' });
  fs.rmSync(path.join(fakeHome, 'calls.log'), { force: true });
  const biliStatus = await service.platformStatus(S, 'bilibili');
  assert.equal(biliStatus.state, 'ready');
  assert.equal(biliStatus.workId, 'T100');
  assert.equal(biliStatus.currentWork?.id, 'T100');
  assert.equal(biliStatus.currentWork?.status, '审核中');
  assert.equal(biliStatus.reviewInfo?.result, '已驳回');
  assert.match(biliStatus.reviewInfo?.reason || '', /封面含外链文字/);
  assert.equal(biliStatus.notifications?.length, 1);
  assert.equal(biliStatus.boundVideos?.length, 1);
  assert.equal(biliStatus.boundVideos[0].bvid, 'BV1xx411c7mD');

  // 强校验：notify 必须带 --peek（绝不清空未读游标）
  const toyCalls = calls().filter((c) => c.name === 'toy');
  const notifyCall = toyCalls.find((c) => c.args[0] === 'notify');
  assert.ok(notifyCall && notifyCall.args.includes('--peek'), 'toy notify 必须传 --peek 以免清空未读通知');
  assert.ok(toyCalls.some((c) => c.args[0] === 'mylist'));
  assert.ok(toyCalls.some((c) => c.args[0] === 'review-info' && c.args.includes('T100')));
  assert.ok(toyCalls.some((c) => c.args[0] === 'video' && c.args[1] === 'list' && c.args[2] === 'T100'));

  // 2. 跨平台 logoutPlatform（bilibili & douyin）执行 logout --json 并清理登录缓存
  await service.status('bilibili', true, dir);
  const outBili = await service.logoutPlatform(S, 'bilibili');
  assert.equal(outBili.ok, true);
  assert.equal(outBili.loggedOut, true);
  assert.ok(calls().some((c) => c.name === 'toy' && c.args[0] === 'logout'));

  const outDy = await service.logoutPlatform(S, 'douyin');
  assert.equal(outDy.ok, true);
  assert.ok(calls().some((c) => c.name === 'douyin-interact-bridge-cli' && c.args[0] === 'logout'));

  // 3. main.js B 站 step=status 发送云端状态卡片，且 pub:...:logout 取消确认时不调用 logout
  const mainSrc = fs.readFileSync(path.join(__dirname, '../../game-publisher/main.js'), 'utf8');
  const gameKey = '0123456789abcdef';
  const sentCards = [];
  const rpcCalls = [];
  let confirmReply = false;
  const { tool, trialAction } = require('node:vm').runInNewContext(mainSrc + '\n;({tool,trialAction})', {
    cindy: {
      onHostMessage() {},
      send(m) { if (m.type === 'card-update') sentCards.push(m); },
      confirm: async () => ({ ok: true, confirmed: confirmReply }),
      request: async () => ({ ok: true, context: { uiLocale: 'zh-CN', theme: 'light' } }),
      node: {
        request: async ({ method, params }) => {
          rpcCalls.push({ method, params });
          if (method === 'state') {
            return { ok: true, result: { ok: true, value: { game: { key: gameKey, title: '街区甩尾', dir }, platforms: [{ id: 'bilibili', name: 'B 站', tone: 'ready', headline: '可发布', account: 'UP主', needsTool: false, consoleUrl: 'https://www.bilibili.com/toy/publish', next: { kind: 'action', step: 'preview', label: '生成预览' }, issues: [] }] } } };
          }
          if (method === 'platformStatus' || method === 'bilibiliCloud') {
            return { ok: true, result: { ok: true, value: biliStatus } };
          }
          if (method === 'logout') {
            return { ok: true, result: { ok: true, value: { ok: true, platform: params.platform, loggedOut: true } } };
          }
          throw new Error(`Unexpected RPC: ${method}`);
        },
      },
    },
    crypto: require('node:crypto'),
    BroadcastChannel: class { postMessage() {} },
    setTimeout() {},
  });

  const stRes = await tool({ tool: 'publish_game', callId: 'bili-st-1', args: { platform: 'bilibili', step: 'status', session_context: { session_id: S, workdir_is_local: true, workdir: dir } } });
  assert.equal(stRes.state, 'ready');
  assert.equal(stRes.reviewInfo.result, '已驳回');
  assert.ok(sentCards.at(-1).html.includes('封面含外链文字'), 'B 站云端卡片应显示审核回执原因');
  assert.ok(sentCards.at(-1).html.includes('已绑定视频 1 个'));
  assert.ok(sentCards.at(-1).html.includes(`pub:${gameKey}:bilibili:bili_cloud`));

  // 点击刷新按钮走 bilibiliCloud
  await trialAction({ sessionId: S, callId: 'bili-st-1', clickId: 'clk-bc', actionId: `pub:${gameKey}:bilibili:bili_cloud` });
  assert.ok(rpcCalls.some((c) => c.method === 'bilibiliCloud'));

  // 点击 logout 取消确认不执行，确认后才执行 logout RPC
  confirmReply = false;
  await trialAction({ sessionId: S, callId: 'bili-st-1', clickId: 'clk-lo-no', actionId: `pub:${gameKey}:bilibili:logout` });
  assert.ok(!rpcCalls.some((c) => c.method === 'logout'), '取消确认时不得退出登录');
  confirmReply = true;
  await trialAction({ sessionId: S, callId: 'bili-st-1', clickId: 'clk-lo-yes', actionId: `pub:${gameKey}:bilibili:logout` });
  assert.ok(rpcCalls.some((c) => c.method === 'logout' && c.params.platform === 'bilibili'));
});

test('itch.io 独立运行副本打包语言脚本、许可和启动修正，保留原文件与同名资源',()=>{
  const html=HTML+'<script defer src="../../sdk/i18n.js?v=5"></script>';
  const js='const IN_FEED = window.parent !== window;\nlet running = !IN_FEED;\nif(IN_FEED)parent.postMessage({__g:1},"*");\nwindow.onmessage=e=>e.data.__h;';
  put('index.html',html);
  put('game.js',js);
  put('itch-i18n/NOTICE','author');
  const g=service.current(S);
  const result=service.check(S,'itch');
  assert.equal(result.issues.some(i=>i.id==='play-host'||i.level==='error'),false);
  const {files}=service.analyse(g,'itch');
  assert.match(files.get('game.js').toString(),/const IN_FEED=false/);
  assert.match(files.get('index.html').toString(),/\.\/itch-i18n-2\/game-i18n\.js\?v=5/);
  assert.equal(files.get('itch-i18n/NOTICE').toString(),'author');
  for(const name of ['game-i18n.js','LICENSE','NOTICE'])assert.ok(files.get('itch-i18n-2/'+name).length>0);
  assert.deepEqual(itchCli.transform(files),{files,notes:[]});
  assert.equal(fs.readFileSync(path.join(dir,'index.html'),'utf8'),html);
  assert.equal(service.variantFiles(g,'original').get('game.js').toString(),js);
  assert.equal(service.variantFiles(g,'taptap').get('game.js').toString(),js);
});

test('itch.io 不改写普通嵌入判断，协议不确定时保留提醒，检查跨域、目录和不安全请求',()=>{
  for(const js of ['const embedded=parent!==window;\nlet running=!embedded;',
    'const IN_FEED=parent!==window;\nconst info={__g:1,__h:1};',
    'const IN_FEED=parent!==window;\nconst embedded=parent!==window;\nlet run=!embedded;\nconst info={__g:1,__h:1};']){
    const files=new Map([['app.js',Buffer.from(js)]]);
    assert.deepEqual(itchCli.transform(files),{files,notes:[]});
    assert.equal(itchCli.checks(files).some(i=>i.id==='play-host'),js.includes('__h'));
  }
  put('index.html',HTML+'<base href="/"><img src="http://invalid.example/a.png"><iframe src="levels/"></iframe>');
  put('game.js','let threads=typeof SharedArrayBuffer; const sdk=parent.xdGame; fetch("http://invalid.example");');
  const {issues}=service.check(S,'itch');
  for(const id of ['itch-sdk','itch-base','itch-isolation','itch-directory','itch-http'])assert.ok(issues.some(i=>i.id===id),id);
  assert.ok(issues.some(i=>i.level==='error'&&i.id==='itch-http'));
  assert.ok(issues.some(i=>i.level==='warn'&&i.id==='itch-http'));
});

test('itch.io 预览模拟 CDN 子目录与大小写 403，识别 gzip、Brotli 及 WebAssembly',async()=>{
  const zlib=require('node:zlib');
  const raw=Buffer.from([0,97,115,109,1,0,0,0]);
  put('libs/module.wasm.gz',zlib.gzipSync(raw));
  put('libs/direct.wasm',zlib.gzipSync(raw));
  put('libs/module.wasm.br',zlib.brotliCompressSync(raw));
  put('libs/index.html','not a directory shortcut');
  const g=service.current(S);
  await service.preview.start();
  const base=service.preview.base(g.key,'itch');
  for(const file of ['libs/module.wasm.gz','libs/direct.wasm','libs/module.wasm.br']){
    const res=await fetch(base+file);
    assert.equal(res.status,200);
    assert.equal(res.headers.get('content-encoding'),file.endsWith('.br')?'br':'gzip');
    assert.equal(res.headers.get('content-type'),'application/wasm');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()),raw);
  }
  const automatic=await fetch(base+'game.js',{headers:{'accept-encoding':'gzip'}});
  assert.equal(automatic.headers.get('content-encoding'),'gzip');
  assert.equal(await automatic.text(),fs.readFileSync(path.join(dir,'game.js'),'utf8'));
  const range=await fetch(base+'game.js',{headers:{range:'bytes=0-2'}});
  assert.equal(range.status,206);
  assert.equal(range.headers.get('content-encoding'),null);
  assert.equal(await range.text(),'let');
  for(const file of ['', 'libs/','libs/Index.html','missing.js','../../sdk/i18n.js'])
    assert.equal((await fetch(new URL(file,base))).status,403,file);
  assert.equal((await fetch(new URL('../../sdk/i18n.js',service.preview.base(g.key,'original')))).status,200);
});

test('itch.io 运行检查区分桌面嵌入、自动和全屏，触屏始终点击全屏，缺浏览器不报通过',async()=>{
  service.playwrightOverride=false;
  for(const [device,layout,actual,width,click] of [
    ['desktop','none','embed',960,true],['desktop','autostart','autostart',960,false],
    ['desktop','fullscreen','fullscreen',1280,true],['phone','autostart','fullscreen',390,true],
    ['ipad','embed','fullscreen',768,true]]){
    const r=await service.verifyRuntime(S,{platform:'itch',device,layout});
    assert.equal(r.runtime.executed,false);
    assert.equal(r.layout,actual);
    assert.equal(r.embed.width,width);
    assert.equal(r.embed.clickToPlay,click);
    assert.equal(r.embed.mobile,device!=='desktop');
  }
  await assert.rejects(service.verifyRuntime(S,{platform:'itch',layout:'feed'}),code('BAD_LAYOUT'));
  await assert.rejects(service.verifyRuntime(S,{platform:'taptap',layout:'embed'}),code('BAD_LAYOUT'));
});

test('itch.io 工作台与首发卡片共享当前副本资料，拒绝跨会话、旧版本和未保存取景',async t=>{
  const {app,p,fake}=itchSetup(t);
  service.playwrightOverride=false;
  put('locales/en.json',JSON.stringify({_meta:{title:'Starlight',desc:'Light the stars.',howto:['Swipe to move.']}}));
  const g=service.current(S);
  assert.equal(service.check(S,'itch').listingBrief.english.desc,'Light the stars.');
  const request={...p,digest:service.analyse(g,'itch').packageHash};
  const view=await app.workbench(request);
  assert.equal(view.copy.title,'Starlight');
  assert.match(view.copy.description,/Swipe to move/);
  const {materials}=await app.openWithListing({...p,project:'',listing:{title:'My Starlight'}});
  assert.equal((await app.workbench(request)).copy.title,'My Starlight');
  assert.match((await app.workbench({...request,capture:true})).warning,/Playwright/);
  await assert.rejects(app.workbench({...request,session:'other'}),code('STALE'));
  await assert.rejects(app.workbench({...request,digest:'old'}),code('STALE'));
  fs.writeFileSync(path.join(materials.dir,'..','current.json'),'{');
  assert.equal((await app.workbench(request)).copy.title,'Starlight');
  put('game.js','console.log("changed")');
  await assert.rejects(app.workbench({...request,capture:true}),code('STALE'));
  const work=service.startEdit(S,'itch').dir;
  fs.writeFileSync(path.join(work,'locales/en.json'),JSON.stringify({_meta:{title:'Pending'}}));
  assert.equal(service.check(S,'itch').listingBrief.english.title,'Pending');
  await assert.rejects(app.workbench({...request,digest:service.analyse(g,'itch').packageHash,capture:true}),/请先保存/);
  assert.equal(fake.writes.length,0);
});

test('itch.io 目录总量可超过 200 MiB，单文件和合计上限在读取大文件前检查',()=>{
  const {listFiles}=require('../../game-publisher/worker/files.cjs');
  const mb=1024*1024;
  // Sparse entries exercise metadata checks without allocating or loading hundreds of MB.
  function size(name,n){put(name,'');fs.truncateSync(path.join(dir,name),n);}
  size('a',200*mb);
  size('b',200*mb);
  const bytes=listFiles(dir).reduce((n,entry)=>n+entry.size,0);
  size('c',500*mb-bytes);
  assert.equal(listFiles(dir).reduce((n,entry)=>n+entry.size,0),500*mb);
  size('c',500*mb-bytes+1);
  assert.throws(()=>listFiles(dir),/500 MB/);
  size('a',200*mb+1);
  assert.throws(()=>listFiles(dir),/单个文件超过 200 MB/);
});

test('itch.io 文件数量、UTF-8 路径字符数及单件大小的边界独立判定',()=>{
  const files=new Map(Array.from({length:999},(_,i)=>[i+'.bin',Buffer.alloc(0)]));
  files.set('🌟'.repeat(240),Buffer.alloc(0));
  assert.deepEqual(itchCli.checks(files),[]);
  files.set('🌟'.repeat(241),{length:200*1024*1024+1});
  const ids=itchCli.checks(files).map(i=>i.id);
  for(const id of ['itch-path','itch-size','count'])assert.ok(ids.includes(id));
});

test('itch.io 外部预览与游戏分源，手机入口点击后进入原包，标识不扩散到其他平台',async()=>{
  service.playwrightOverride=false;
  const r=await service.verifyRuntime(S,{platform:'itch',device:'desktop'});
  assert.notEqual(new URL(r.previewUrl).origin,service.preview.origin);
  const host=await fetch(r.previewUrl);
  assert.equal(host.headers.get('referrer-policy'),'no-referrer');
  assert.match(await host.text(),/Run game/);
  assert.equal((await fetch(new URL('/other',r.previewUrl))).status,404);
  const g=service.current(S);
  const url=service.preview.mobileLink(S,g,'itch',false);
  const html=await (await fetch(url)).text();
  assert.match(html,/href="\.\/index\.html">Launch game/);
  assert.doesNotMatch(html,/<iframe|game\.js/);
  assert.equal(await (await fetch(new URL('./index.html',url))).text(),HTML);
  assert.equal((await fetch(new URL('./Game.js',url))).status,403);
  const other=service.preview.mobileLink(S,g,'original',false);
  assert.equal(await (await fetch(other)).text(),HTML);
});

test('外界用户全链路体验回归：导出不丢登录/安装入口、抖音PC独立命名、Vite/引擎目录识别、无裁剪卡片与四语补全', async () => {
  const F = require('../../game-publisher/worker/files.cjs');
  const C = require('../../game-publisher/worker/checks.cjs');
  const bilibili = require('../../game-publisher/platforms/bilibili.cjs');

  // 1. 导出一次 ZIP 后不进入死胡同：未登录保留 login 备选，缺 CLI 保留 install 备选
  setMode({ 'douyin-interact-bridge-cli': { anonymous: true } });
  await service.build(S, 'douyin', undefined, { target: 'pc' });
  const expPc = await service.publishSession(S, { platform: 'douyin', exportOnly: true, target: 'pc' });
  assert.equal(expPc.ok, true);
  assert.equal(expPc.target, 'pc');
  assert.match(path.basename(expPc.file), /^Douyin-PC-.*\.zip$/, '抖音 PC 离线导出应独立命名为 Douyin-PC-*.zip，不覆盖移动包');

  const stAfterExport = await service.state(S, { refresh: true, wait: true, platform: 'douyin' });
  const dyAfter = stAfterExport.platforms.find((p) => p.id === 'douyin');
  assert.equal(dyAfter.next?.kind, 'reveal');
  assert.equal(dyAfter.alternate?.kind, 'login', '未登录导出 ZIP 后必须保留登录抖音小站入口');

  // 缺 CLI 时导出 ZIP 后保留一键安装入口
  install(['toy', 'taptap-play', 'redminitool']);
  const stNoCli = await service.state(S, { refresh: true, wait: true, platform: 'douyin' });
  const dyNoCli = stNoCli.platforms.find((p) => p.id === 'douyin');
  assert.equal(dyNoCli.next?.kind, 'reveal');
  assert.equal(dyNoCli.alternate?.kind, 'install', '缺 CLI 导出 ZIP 后必须保留安装官方工具入口');
  install();

  // 2. 外部工程识别与垃圾文件过滤：Vite 纯 JS 源码拦截、Cocos build/web-mobile 识别、过滤 Thumbs.db / desktop.ini
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-ext-proj-'));
  try {
    // Vite 纯 JS 未构建源码工程 -> NEEDS_BUILD
    const viteDir = path.join(tmpProj, 'vite-js');
    fs.mkdirSync(viteDir);
    fs.writeFileSync(path.join(viteDir, 'package.json'), '{"name":"demo"}');
    fs.writeFileSync(path.join(viteDir, 'vite.config.js'), 'export default {};');
    fs.writeFileSync(path.join(viteDir, 'index.html'), '<!doctype html><script type="module" src="/src/main.js"></script>');
    assert.throws(() => F.findGameRoot(viteDir), code('NEEDS_BUILD'));

    // Cocos build/web-mobile 目录自动识别 + 忽略 Windows Thumbs.db / desktop.ini
    const cocosDir = path.join(tmpProj, 'cocos-proj');
    fs.mkdirSync(path.join(cocosDir, 'build', 'web-mobile'), { recursive: true });
    fs.writeFileSync(path.join(cocosDir, 'build', 'web-mobile', 'index.html'), '<!doctype html><title>Cocos</title>');
    fs.writeFileSync(path.join(cocosDir, 'build', 'web-mobile', 'Thumbs.db'), 'junk');
    fs.writeFileSync(path.join(cocosDir, 'build', 'web-mobile', 'desktop.ini'), 'junk');
    const resolvedRoot = F.findGameRoot(cocosDir);
    assert.equal(resolvedRoot, path.join(cocosDir, 'build', 'web-mobile'));
    const listed = F.listFiles(resolvedRoot).map((f) => f.rel);
    assert.deepEqual(listed, ['index.html']);
  } finally {
    fs.rmSync(tmpProj, { recursive: true, force: true });
  }

  // 3. checks.cjs 动态 JS 联网扫描尊重平台 allowExternal（B 站官方 SDK 不误报）
  const biliSdkFiles = new Map([
    ['index.html', Buffer.from('<!doctype html><meta name="viewport" content="width=device-width"><script>fetch("https://s1.hdslb.com/bfs/seed/toy/app/sdk/toy-sdk.js?v=1");</script>')],
  ]);
  const biliNetIssues = C.commonChecks(biliSdkFiles, { allowExternal: bilibili.allowExternal });
  assert.ok(!biliNetIssues.some((i) => i.id === 'network'), 'B 站官方白名单 SDK 地址不应误报游戏会联网');

  // 4. main.js renderPublishCard 动态高度防裁剪：QR+4键、带核对码OAuth、长驳回回执均高于固定旧值
  const mainSrc = fs.readFileSync(path.join(__dirname, '../../game-publisher/main.js'), 'utf8');
  const cards = [];
  const { buildPublishStateCard } = require('node:vm').runInNewContext(mainSrc + '\n;({buildPublishStateCard})', {
    cindy: {
      onHostMessage() {},
      send(m) { if (m.type === 'card-update') cards.push(m); if(m.kind==='deposit_media')return {ok:true,url:'cindy-media://blobs/'+'c'.repeat(64)+'.png'}; },
      request: async () => ({ ok: true, context: { uiLocale: 'zh-CN', theme: 'light' } }),
      node: { request: async () => ({ ok: true, result: { ok: true, value: {} } }) },
    },
    crypto: require('node:crypto'),
    BroadcastChannel: class { postMessage() {} },
    setTimeout() {},
  });
  const fakeGame = { key: '0123456789abcdef', title: '街区甩尾' };
  const fakeDy = { id: 'douyin', name: '抖音小站', tone: 'ready', headline: '可上传', consoleUrl: 'https://creator.douyin.com/doubridge', next: { kind: 'export', step: 'export', label: '导出 ZIP' }, alternate: { kind: 'login', label: '登录抖音小站' } };
  await buildPublishStateCard('h-qr', { game: fakeGame, p: fakeDy, cloud: { state: 'ready', taskId: 'dy-1', current: { stage: '处理成功', publishStatus: '未投稿', styleChecks: { status: 'pending', screenshotError: 'timeout' } }, qrImage: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==', consoleUrl: fakeDy.consoleUrl } });
  await buildPublishStateCard('h-code', { game: fakeGame, p: fakeDy, loginRes: { url: 'https://creator.douyin.com/oauth', userCode: 'ABCD-1234' } });
  assert.ok(cards.find((c) => c.callId === 'h-qr').height >= 350, 'QR+多按钮卡片高度应自动扩展，避免截断底部按钮');
  assert.ok(cards.find((c) => c.callId === 'h-code').height >= 215, '带核对码 OAuth 卡片高度应容纳核对码与按钮行');

  // 5. 工作台 B 站云端面板、内联退出登录、抖音草稿快捷绑定与四语补全验证
  const taskSrc = fs.readFileSync(path.join(__dirname, '../../game-publisher/ui/task.js'), 'utf8');
  assert.match(taskSrc, /bilibiliCloudPanel\(\{\s*inDetail:\s*true\s*\}\)/);
  assert.match(taskSrc, /call\('logout',\s*\{\s*platform:\s*p\.id\s*\}/);
  assert.match(taskSrc, /绑定草稿 \$\{c\.draftTaskId\}/);
  const i18nSrc = fs.readFileSync(path.join(__dirname, '../../game-publisher/ui/i18n.js'), 'utf8');
  const i18nCtx = { window: {}, location: { search: '' }, localStorage: { getItem: () => null, setItem() {} }, document: { readyState: 'complete' } };
  require('node:vm').runInNewContext(i18nSrc, i18nCtx);
  const t = i18nCtx.window.GP_I18N.t;
  for (const loc of ['en', 'ja', 'ko']) {
    assert.notEqual(t('退出登录', loc), '退出登录');
    assert.notEqual(t('打开所在文件夹', loc), '打开所在文件夹');
    assert.notEqual(t('B 站云端作品与审核回执', loc), 'B 站云端作品与审核回执');
    assert.notEqual(t('让 Cindy 适配抖音小站', loc), '让 Cindy 适配抖音小站');
  }
});

test('MCP App publish.html 深色主题适配与 publish_game 终态单卡去重回归', async () => {
  // 1. publish.html、red-session、itch-session 均在文档根声明 light dark，避免暗色宿主白底浅字
  const pubHtml = fs.readFileSync(path.join(__dirname, '../../game-publisher/ui/publish.html'), 'utf8');
  assert.match(pubHtml, /<meta\s+name="color-scheme"\s+content="light dark">/i);
  assert.match(pubHtml, /:root\{[^}]*color-scheme:light dark/);
  assert.match(pubHtml, /html,body\{[^}]*background:transparent/);
  assert.match(pubHtml, /document\.documentElement\.style\.colorScheme/);
  assert.match(pubHtml, /app\.getHostContext\?\.\(\)/);
  assert.doesNotMatch(pubHtml, /document\.body\.style\.colorScheme/);
  const redSrc = fs.readFileSync(path.join(__dirname, '../../game-publisher/worker/red-session.cjs'), 'utf8');
  const itchSrc = fs.readFileSync(path.join(__dirname, '../../game-publisher/worker/itch-session.cjs'), 'utf8');
  assert.match(redSrc, /<meta name="color-scheme" content="light dark">/);
  assert.match(itchSrc, /<meta name="color-scheme" content="light dark">/);

  // 2. publish_game 终态完成（TapTap 公开、B 站提审、抖音投稿、无登录兜底导出、TapTap 状态）不再重复发 GhostToolCard，
  //    而交由 MCP App 卡片单卡渲染；需要交互按钮的场景仍发 GhostToolCard 并标记 cardInChat: true 折叠兜底条
  const mainSrc = fs.readFileSync(path.join(__dirname, '../../game-publisher/main.js'), 'utf8');
  const gameKey = '0123456789abcdef';
  const sent = [];
  let entry;
  let playFinishResp = {
    ok: true, mode: 'upload', platform: 'taptap', workId: 'u-mpn7vsy2sk',
    url: 'https://play.taptap.com/play/u-mpn7vsy2sk',
    message: '社区版已公开。原送审版仍在评审，需要时可在评审页替换。',
  };
  let sessionResp = {
    ok: true, mode: 'upload', platform: 'bilibili', step: 'submit', workId: 'T99',
    url: 'https://www.bilibili.com/toy/T99', message: '已提交审核',
  };
  let mockPlat = {
    id: 'taptap', name: 'TapTap Play', tone: 'ready', headline: '可发布', needsTool: false,
    consoleUrl: 'https://play.taptap.com/works', next: { kind: 'action', step: 'publish', label: '发布' }, issues: [],
  };
  require('node:vm').runInNewContext(mainSrc, {
    cindy: {
      onHostMessage(fn) { entry = fn; },
      send(m) { sent.push(m); },
      confirm: async () => ({ ok: true, confirmed: true }),
      request: async () => ({ ok: true, context: { uiLocale: 'zh-CN', theme: 'dark' } }),
      node: {
        request: async ({ method }) => {
          if (method === 'state') return { ok: true, result: { ok: true, value: { game: { key: gameKey, title: '窗边的小鱼缸 · 暖阳 Demo', dir }, platforms: [mockPlat] } } };
          if (method === 'playPublishPrepare') return { ok: true, result: { ok: true, value: { ticket: 'tk-1', confirm: { body: '发布', confirmText: '发布' } } } };
          if (method === 'playPublishFinish') return { ok: true, result: { ok: true, value: playFinishResp } };
          if (method === 'playStatus') return { ok: true, result: { ok: true, value: { bound: true, gameId: 'u-mpn7vsy2sk', live: '111122223333', community: '444455556666', url: 'https://play.taptap.com/play/u-mpn7vsy2sk' } } };
          if (method === 'publishSession') return { ok: true, result: { ok: true, value: sessionResp } };
          return { ok: true, result: { ok: true, value: {} } };
        },
      },
    },
    crypto: require('node:crypto'),
    BroadcastChannel: class { postMessage() {} },
    setTimeout() {},
  });

  const callPub = async (callId, args) => {
    const before = sent.length;
    await entry({ type: 'tool-call', tool: 'publish_game', callId, args: { ...args, session_context: { session_id: S, workdir_is_local: true, workdir: dir } } });
    const batch = sent.slice(before);
    return {
      cards: batch.filter((m) => m.type === 'card-update'),
      reply: batch.find((m) => m.type === 'tool-result')?.result,
    };
  };

  const blocked = await callPub('single-tap-no-public', { platform: 'taptap', step: 'publish', submitForReview: true });
  assert.equal(blocked.reply.structuredContent.code, 'PUBLIC_REQUIRED');
  assert.equal(blocked.reply.structuredContent.execution, 'not_executed');
  assert.equal(blocked.reply._meta.summary.statusLabel, '待处理');
  assert.match(blocked.reply._meta.summary.detail, /公开/);
  assert.equal(blocked.cards.length, 0);

  // 2a. TapTap 公开完成：0 张重复 GhostToolCard，单张 MCP App 卡片带完整 summary 与打开作品链接
  const tapDone = await callPub('single-tap-done', { platform: 'taptap', step: 'publish', public: true });
  assert.equal(tapDone.cards.length, 0, 'TapTap 发布完成不应再额外发重复 GhostToolCard');
  assert.equal(tapDone.reply._meta.summary.cardInChat, false);
  assert.equal(tapDone.reply._meta.summary.headline, 'TapTap Play · u-mpn7vsy2sk');
  assert.equal(tapDone.reply._meta.summary.detail, '社区版已公开。原送审版仍在评审，需要时可在评审页替换。');
  assert.equal(tapDone.reply._meta.summary.links[0].url, 'https://play.taptap.com/play/u-mpn7vsy2sk');

  // 2b. TapTap step=status：返回人类可读版本摘要而非原始 JSON
  const tapStatus = await callPub('single-tap-status', { platform: 'taptap', step: 'status' });
  assert.equal(tapStatus.cards.length, 0);
  assert.equal(tapStatus.reply._meta.summary.cardInChat, false);
  assert.match(tapStatus.reply._meta.summary.detail, /线上 11112222.*社区 44445555/);

  // 2c. B 站 submit 终态完成：0 张重复 GhostToolCard，单卡带打开作品链接
  mockPlat = { id: 'bilibili', name: 'B 站', tone: 'ready', headline: '可提审', needsTool: false, consoleUrl: 'https://www.bilibili.com/toy/publish', next: { kind: 'action', step: 'submit', label: '提交审核' }, issues: [] };
  const biliDone = await callPub('single-bili-done', { platform: 'bilibili', step: 'submit' });
  assert.equal(biliDone.cards.length, 0, 'B 站提交审核完成不应再发重复 GhostToolCard');
  assert.equal(biliDone.reply._meta.summary.cardInChat, false);
  assert.equal(biliDone.reply._meta.summary.links[0].url, 'https://www.bilibili.com/toy/T99');

  // 2d. 需要交互按钮（如 B 站缺工具 / 抖音上传调试包）仍发 GhostToolCard，并标记 cardInChat: true 折叠下方兜底条
  mockPlat = { id: 'bilibili', name: 'B 站', tone: 'warn', headline: '缺少工具', needsTool: true, consoleUrl: 'https://www.bilibili.com/toy/intro', next: { kind: 'install', label: '一键安装官方工具' }, issues: [] };
  const biliNeedTool = await callPub('action-bili-tool', { platform: 'bilibili' });
  assert.equal(biliNeedTool.cards.length, 1);
  assert.equal(biliNeedTool.reply._meta.summary.cardInChat, true);

  mockPlat = { id: 'douyin', name: '抖音小站', tone: 'ready', headline: '可上传', account: 'dy-user', needsTool: false, consoleUrl: 'https://creator.douyin.com/doubridge', next: { kind: 'action', step: 'upload', label: '上传调试包' }, issues: [] };
  sessionResp = { ok: true, mode: 'upload', platform: 'douyin', step: 'upload', workId: 'dy-9', message: '已上传调试包' };
  const dyUp = await callPub('action-dy-up', { platform: 'douyin', step: 'upload' });
  assert.equal(dyUp.cards.length, 1, '抖音上传调试包需要真机码与投稿按钮，应保留交互卡');
  assert.equal(dyUp.reply._meta.summary.cardInChat, true);
});

test('同一任务的手机卡片与电脑共享试玩平台和五屏状态，重启能恢复，过期卡片和其他游戏不能覆盖',async()=>{
  const session='linked-preview';
  const game=service.bind(session,dir);
  const snapshot={game:{key:game.key,title:'大爷，靠边停车！'},platforms:[{id:'taptap',name:'TapTap Play',headline:'本地预览'}]};
  const events=[],previews=[],posts=[];
  let response={ok:true};
  function start(){
    const instance=newService();
    const cindy={
      onHostMessage(){},send:msg=>events.push(msg),taskView:async()=>({ok:true}),
      preview:async args=>{previews.push(args);return response;},
      node:{request:async({method,params})=>{
        let value;
        if(method==='trialSelection')value=instance.trialSelection(params.session,params);
        else if(method==='state'){
          const tracked=params.cardId?instance.trackSessionCard(params.session,params.cardId,params.preview):{};
          value={...snapshot,prevCardId:tracked.prev,prevCardIds:tracked.prevList};
        }else if(method==='phone'){
          assert.equal(params.gameKey,game.key);
          value=params.stop?{stopped:true}:{gameKey:game.key,url:'http://127.0.0.1/'+params.variant+(params.wall?'/compare.html':'/index.html')};
        }else throw Error(method);
        return {ok:true,result:{ok:true,value}};
      }},
    };
    return require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../../game-publisher/main.js'),'utf8')+'\n;({tool,trialAction,channel})',{
      cindy,crypto:require('node:crypto'),BroadcastChannel:class{postMessage(msg){posts.push(msg);}},setTimeout(){},
    });
  }
  let main=start();
  const open=callId=>main.tool({tool:'open_workbench',callId,args:{preview:'taptap',session_context:{session_id:session,workdir_is_local:true}}});
  const click=async (action,callId='linked-card')=>{
    await main.trialAction({callId,clickId:'tap-'+events.length,sessionId:session,actionId:'trial:'+action,mobilePageId:'ios'});
    return events.filter(m=>m.type==='card-action-ack').at(-1);
  };
  const html=()=>events.filter(m=>m.type==='card-update').at(-1).html;
  const desktop=(variant,wall,gameKey=game.key)=>main.channel.onmessage({data:{type:'trialSelection',session,gameKey,variant,wall}});
  await open('linked-card');
  assert.equal((await click('wall')).status,'done');
  assert.match(html(),/TapTap 五屏对比视图/);
  assert.match(html(),/trial:wall" data-ghost-selected/);
  const preview=previews.at(-1);
  assert.equal(preview.mobilePageId,'ios');
  assert.equal(preview.computer.sessionId,session);
  assert.equal(preview.computer.url,preview.url);
  assert.equal(preview.computer.reuseExisting,true);
  assert.match(preview.url,/taptap\/compare\.html$/);
  assert.equal(posts.at(-1).type,'trialMirror');
  assert.equal(posts.at(-1).wall,true);
  assert.equal((await click('platforms')).status,'done');
  assert.match(html(),/trial:original/);
  await click('bilibili');
  assert.match(previews.at(-1).url,/bilibili\/compare\.html$/);
  await desktop('itch',false,'another-game');
  assert.equal(service.trialSelection(session).variant,'bilibili');
  await desktop('itch',false);
  assert.match(html(),/itch.io · 本地预览/);
  main=start();
  await main.channel.onmessage({data:{type:'trialReady',session,gameKey:game.key}});
  assert.equal(posts.at(-1).variant,'itch');
  assert.equal(posts.at(-1).wall,false);
  response={ok:false,errorCode:'RATE_LIMITED'};
  const count=posts.length;
  assert.equal((await click('wall')).status,'rejected');
  assert.equal(service.trialSelection(session).wall,false);
  assert.equal(posts.length,count);
  response={ok:true,openedOn:'computer'};
  assert.equal((await click('wall')).status,'done');
  assert.match(previews.at(-1).url,/itch\/compare\.html$/);
  assert.equal((await click('stop')).status,'done');
  assert.match(html(),/重新试玩/);
  assert.equal(service.trialSelection(session).stopped,true);
  assert.equal(posts.at(-1).type,'stopTrial');
  main=start();
  await main.channel.onmessage({data:{type:'trialReady',session,gameKey:game.key}});
  assert.equal(posts.at(-1).type,'stopTrial');
  assert.equal((await click('open')).status,'done');
  assert.match(previews.at(-1).url,/itch\/index\.html$/);
  await open('next-card');
  const opened=previews.length;
  assert.equal((await click('open')).status,'rejected');
  main=start();
  assert.equal((await click('open')).status,'rejected');
  const other=fs.mkdtempSync(path.join(root,'another-game-'));
  fs.writeFileSync(path.join(other,'index.html'),HTML);
  service.bind(session,other);
  assert.equal((await click('open','next-card')).status,'rejected');
  assert.equal(previews.length,opened);
  assert.throws(()=>service.trialSelection(session,{cardId:'next-card',gameKey:game.key,variant:'taptap'}),{code:'STALE'});
});

test('手机五屏按需启动 TapTap Play 真人模式，沿用设备安全区，并提供四语单屏回退',()=>{
  const {mobileWall}=require('../../game-publisher/worker/mobile-preview.cjs');
  const {playStartup}=require('../../game-publisher/worker/runtime-check.cjs');
  const vm=require('node:vm');
  function project(html){
    const script=html.match(/<script>([\s\S]*)<\/script>/)[1];
    new vm.Script(script);
    return JSON.parse(script.slice(script.lastIndexOf(')([')+2,-1));
  }
  const html=mobileWall({variant:'taptap',title:'Game </script><script>unsafe()</script>'});
  assert.doesNotMatch(html,/<script>unsafe/);
  const presets=project(html);
  assert.deepEqual(presets.map(d=>[d.width,d.height]),[[320,568],[390,844],[430,932],[626,890],[890,626]]);
  for(const {messages} of presets){
    assert.deepEqual(messages.map(m=>m.type),['init','run','mode','safe']);
    assert.equal(messages[0].mode,'human');
    assert.equal(messages[0].safe.right,0);
    assert.equal(messages[1].on,true);
    assert.deepEqual(messages[0].safe,messages[3].safe);
  }
  assert.equal(presets[4].messages[0].safe.bottom,97);
  assert.equal(playStartup({id:'phone',width:390,height:844})[0].mode,'ai');
  for(const [locale,label] of [['zh-CN','进入全屏真机试玩'],['en','Play fullscreen'],['ja','全画面でプレイ'],['ko','전체 화면 플레이']]){
    const wall=mobileWall({variant:'original',locale});
    assert.ok(wall.includes(label));
    assert.ok(project(wall).every(d=>d.messages===null));
  }
});

test('工作台 UX 回归：非试玩页发布弹窗挂载在 #work 且顶栏目标与平台切换器回调保持最新',()=>{
  const vm=require('node:vm');
  const root=path.join(__dirname,'../../game-publisher');
  const taskSrc=fs.readFileSync(path.join(root,'ui/task.js'),'utf8');
  const trialSrc=fs.readFileSync(path.join(root,'ui/trial.js'),'utf8');
  new vm.Script(taskSrc);
  new vm.Script(trialSrc);

  // 1. release-sheet 必须挂在 #work（而非隐藏的 #page / #trial 内），并在 dispose 时移除
  assert.match(trialSrc,/const sheetHost=\$\('work'\)\|\|document\.body;/);
  assert.match(trialSrc,/sheetHost\.append\(sheet\);/);
  assert.match(trialSrc,/return \(\)=>\{if\(sheet\.open\)sheet\.close\(\);sheet\.remove\(\);\};/);
  assert.match(trialSrc,/close\.textContent=view\.tab==='play'\?'继续试玩':'关闭';/);

  // 2. currentTabPlatform() 统一覆盖全部 6 个视图（含 data / versions / publish 在 compare 后切入）
  const fnMatch=taskSrc.match(/function currentTabPlatform\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch);
  const evalTab=(view,trialPrefs,dataSourceVal)=>vm.runInNewContext(
    `${fnMatch[0]}; currentTabPlatform();`,
    {view,trialPrefs,dataSource:()=>dataSourceVal},
  );
  assert.equal(evalTab({tab:'home',variant:'taptap'},{compare:false},'taptap'),null);
  assert.equal(evalTab({tab:'publish',platform:'bilibili',variant:'original'},{compare:true},'taptap'),'bilibili');
  assert.equal(evalTab({tab:'check',checkVariant:'douyin',variant:'taptap'},{compare:false},'taptap'),'douyin');
  assert.equal(evalTab({tab:'check',checkVariant:'original',variant:'taptap'},{compare:false},'taptap'),null);
  assert.equal(evalTab({tab:'data',variant:'taptap'},{compare:false},'bilibili'),'bilibili');
  assert.equal(evalTab({tab:'versions',versionPlatform:'douyin',variant:'taptap'},{compare:false},'taptap'),'douyin');
  assert.equal(evalTab({tab:'play',variant:'taptap'},{compare:true},'taptap'),null);
  assert.equal(evalTab({tab:'play',variant:'itch'},{compare:false},'taptap'),'itch');
  assert.match(taskSrc,/syncTopPublish\(currentTabPlatform\(\)\);/);

  // 3. syncPlatformPicker 在 selection 未变时也必须更新 host._onPick，防止非试玩页残留 playPage 回调
  const pickerIdx=trialSrc.indexOf('function syncPlatformPicker(');
  const pickerBody=trialSrc.slice(pickerIdx,trialSrc.indexOf('function playPage(',pickerIdx));
  const assignPos=pickerBody.indexOf('host._onPick = pick;');
  const earlyReturnPos=pickerBody.indexOf('if(host.dataset.selected===selection');
  assert.ok(assignPos>0 && earlyReturnPos>assignPos);
  assert.match(pickerBody,/host\._onPick\?\.\(id\)/);
});

test('工作台 UX 回归：窄栏可切游戏与进出五屏、中宽五端对比可滚动、无硬编码中文选择器且高分封面不先压糊',()=>{
  const vm=require('node:vm');
  const root=path.join(__dirname,'../../game-publisher');
  const taskHtml=fs.readFileSync(path.join(root,'ui/task.html'),'utf8');
  const taskSrc=fs.readFileSync(path.join(root,'ui/task.js'),'utf8');
  const trialSrc=fs.readFileSync(path.join(root,'ui/trial.js'),'utf8');
  const themeCss=fs.readFileSync(path.join(root,'ui/theme.css'),'utf8');
  const i18nSrc=fs.readFileSync(path.join(root,'ui/i18n.js'),'utf8');

  // 3. 窄栏菜单提供切游戏入口；设备/五屏下拉均可双向进出五屏
  assert.match(taskSrc,/id:\s*'menu-game-switch'/);
  assert.match(themeCss,/@media \(max-width: 660px\)[\s\S]*#work #tabs > #menu-game-switch\s*\{\s*display:\s*flex;\s*\}/);
  assert.match(trialSrc,/\['all','五屏对比'\]/);
  assert.match(trialSrc,/\['single','返回单屏'\]/);

  // 4. 中宽桌面（761–1319px）五端对比可纵向滚动且保持最小卡片高度
  assert.match(themeCss,/@media \(min-width: 761px\) and \(max-width: 1319px\)[\s\S]*overflow-y:\s*auto;[\s\S]*grid-auto-rows:\s*minmax\(/);

  // 5. 窄屏 CSS 隐藏与 JS 扫码/视频滑块选择器全部改为与语言无关的 data-tool / data-role
  assert.doesNotMatch(themeCss,/\[aria-label="安全区"\]|\[aria-label="平台按钮"\]|\[title="切换游戏语言"\]/);
  assert.match(themeCss,/#maker-tools \[data-tool="safe"\],[\s\S]*#maker-tools \[data-tool="rail"\],[\s\S]*#maker-tools \[data-tool="lang"\]/);
  assert.doesNotMatch(trialSrc,/querySelector\('\[aria-label="扫码试玩"\]'\)|querySelector\('\[aria-label="截取封面"\]'\)|querySelector\('\[aria-label="视频播放位置"\]'\)/);
  assert.match(trialSrc,/dock\.querySelector\('\[data-tool="qr"\]'\)\?\.click\(\)/);
  assert.match(trialSrc,/content\.querySelector\('\[data-role="video-seek"\]'\)/);

  // 5b. i18n 覆盖设备尺寸、顶部控制与试玩态文案
  const ctx={window:{},document:{documentElement:{lang:''},title:'',readyState:'complete',body:{querySelectorAll:()=>[]},createTreeWalker:()=>({nextNode:()=>null})},NodeFilter:{SHOW_TEXT:4},localStorage:{getItem:()=>null,setItem(){}},location:{search:''}};
  ctx.window=ctx;
  vm.runInNewContext(i18nSrc,ctx);
  const api=ctx.GP_I18N;
  api.setPref('en');
  assert.equal(api.t('小屏手机 · 320×568'),'Small Phone · 320×568');
  assert.equal(api.t('单屏'),'Single Screen');
  assert.equal(api.t('返回单屏'),'Back to Single Screen');
  assert.equal(api.t('调试台'),'Inspector');
  assert.equal(api.t('局域网扫码试玩'),'LAN QR Play');
  assert.equal(api.t('同屏查看五个平台'),'Compare all 5 platforms side by side');
  assert.equal(api.t('外观'),'Theme');
  api.setPref('ja');
  assert.equal(api.t('小屏手机 · 320×568'),'小型スマホ · 320×568');
  api.setPref('ko');
  assert.equal(api.t('返回单屏'),'단일 화면으로 돌아가기');

  // 6. TapTap Play 封面导入保留最高 1600px 分辨率（不先压到 480px JPEG），缩略图单独缩放
  assert.match(trialSrc,/Math\.min\(1,1600\/Math\.max\(src\.width,src\.height\)\)/);
  assert.match(trialSrc,/async function thumbFromDraft\(/);

  // 7. 默认主题为跟随宿主（auto）
  assert.match(taskHtml,/id="theme-toggle"[^>]*title="主题：跟随宿主"/);
  assert.match(taskSrc,/let themePref = 'auto';/);
});

test('manifest 不声明插件详情页设置页与可选 itch_stats 密钥，保持插件页精简且不触发 SETUP_CANCELLED', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../../game-publisher/ghost.json'), 'utf8'));
  assert.equal(manifest.settingsHtml, undefined);
  assert.equal(manifest.network?.secrets, undefined);
  assert.equal(manifest.setup, undefined);
});
