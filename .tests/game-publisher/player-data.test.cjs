'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { PlayerData } = require('../../game-publisher/worker/player-data.cjs');
const { parseReport, reportData } = require('../../game-publisher/worker/player-report.cjs');
const { redStatsQuery, redStatsResult } = require('../../game-publisher/worker/red-stats.cjs');
const { normalizeToyStats, normalizeStats } = require('../../game-publisher/worker/insight.cjs');
const T = require('../../game-publisher/worker/tools.cjs');
const root = path.join(__dirname, '../../game-publisher');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

function setup(t) {
  const game = { key: 'project', root: '/demo/games/2048', dir: '/demo/games/2048' };
  const status = { installed: true, loggedIn: true, account: 'Creator', accountId: 1, tool: {} };
  const runs = [];
  const service = {
    requireGame: (session,key) => { if (key && game.key !== key) throw new Error('stale'); return game; },
    workState: () => null, attempts: () => [],
    previewOriginal: () => new Map([['game.json',Buffer.from('{"id":"2048","firstParty":true}')]]),
    status: async () => status, stats: new Map(), now: Date.now, platform: () => ({ loginPattern: /expired/, consoleUrl: 'https://example.test/' }),
    statuses: new Map(), statusKey: id => id,
  };
  const response = { code: 0, stdout: '', stderr: '', json: { game: '2048', games: [{ id: '2048', players: 80 }] } };
  t.mock.method(T,'run', async (_, args) => { runs.push(args); return response; });
  return { service, stats: new PlayerData(service), game, response, runs, status };
}

test('first-party reads by ID, explicit queries override only this read, bindings take precedence over game.json', async t => {
  const { stats, runs, response, service, status } = setup(t);
  const first = await stats.read('a');
  assert.equal(first.data.source, 'repository');
  assert.equal(first.data.totals.players, 80);
  assert.deepEqual(runs[0], ['stats','--game','2048','--days','7','--all','--json']);
  await stats.read('a');
  assert.equal(runs.length, 1);
  status.accountId++;
  await stats.read('a');
  assert.equal(runs.length, 2);
  await stats.read('b');
  assert.equal(runs.length, 3);
  response.json = { games: [{id:'u-test', impressions:50}] };
  service.workState = () => ({id:'u-test'});
  assert.equal((await stats.read('a')).data.workId, 'u-test');
  response.json = { games: [{id:'other', players:3}] };
  assert.equal((await stats.read('a', { workId: 'other' })).data.workId, 'other');
  assert.equal((await stats.read('a')).data.workId, 'u-test');
  assert.equal((await stats.read('a',{workId:'wrong'})).state,'error');
  await assert.rejects(stats.read('a',{workId:'--help'}));
  await assert.rejects(stats.read('a',{days:90}));
  await assert.rejects(stats.read('a',{gameKey:'old'}), /stale/);
});

test('a missing or inaccessible work never triggers a publish, demo or all-works statistics', async t => {
  const {stats, service, response, runs} = setup(t);
  response.code = 1;
  response.json = {error:'no_game', status:404};
  assert.equal((await stats.read('a')).state, 'unavailable');
  service.previewOriginal = () => new Map();
  assert.equal((await stats.read('a')).state, 'unpublished');
  assert.equal(runs.length, 1);
  const limited = normalizeStats({ metricsAvailable:false, games:[{title:'test',players:99}], comments:[{body:'ok'}] });
  assert.equal(limited.totals.players, null);
  assert.equal(limited.comments[0].body,'ok');
  assert.equal(normalizeStats({ commentsAvailable:false, totals:{players:1}, comments:[{body:'private'}] }).comments.length,0);
  assert.equal(normalizeStats({broken:true}), null);
});

test('read-only work lists, Toy 90 day range, missing values and expired authentication', async t => {
  const { stats, response, runs } = setup(t);
  response.json = {games:Array.from({length:21}, (_,i)=>({id:'u-'+i,title:'Test',private:'hidden'}))};
  const list = await stats.read('a',{listWorks:true,page:2});
  assert.deepEqual(list.items,[{id:'u-20',title:'Test'}]);
  assert.deepEqual(runs[0],['list','--all','--json']);
  const toy = {platform:'bilibili'};
  response.json = {data:{list:[{toy_id:42,name:'Toy'}]}};
  assert.equal((await stats.read('a',{...toy,listWorks:true})).items[0].id,'42');
  response.json = {data:{list:[{date:'2026-12-01',pv:120,uv:9},{date:'2026-12-02',pv:30}]}};
  const result = await stats.read('a',{...toy,days:90,workId:'42'});
  assert.equal(result.data.dailyVisitors,9);
  assert.equal(result.data.views,150);
  assert.deepEqual(runs.at(-1),['stats','42','--days','90','--json']);
  assert.equal(normalizeToyStats({list:[]},7).views, null);
  assert.equal(normalizeToyStats({list:[{pv:0}]},7).views,0);
  assert.equal(normalizeToyStats({list:[{unknown:true}]},7),null);
  response.code=1; response.json={message:'login expired'};
  assert.equal((await stats.read('a',{...toy,workId:'42',refresh:true})).state,'login');
});

const csv = '\uFEFF日期,曝光量,播放量,访问人数,评论,作品ID,备注\r\n2026-02-08,"1,200",0,6,—,1,"a,b"\r\n2026-02-03,300,9,,2,1,=ignore\r\n2026-02-01,200,10,2,1,1,ignore';

test('all five platforms reject legacy sample requests without producing statistics or comments', async t => {
  const {stats, game, runs} = setup(t);
  const h = host(stats);
  for (const platform of ['taptap', 'bilibili', 'xiaohongshu', 'douyin', 'itch']) {
    await assert.rejects(h.handle('data', {session:'a', gameKey:game.key, platform, demo:true}), {code:'NO_DATA'});
  }
  assert.equal(runs.length, 0);
});

test('Play and Toy reject marked samples before normalizing or caching their metrics', async t => {
  const {stats, service, response, runs} = setup(t);
  for (const platform of ['taptap', 'bilibili']) {
    const params = {platform, workId:'2048'};
    const data = platform === 'taptap' ? {game:'2048',totals:{players:0},comments:[]} : {list:[{pv:0}]};
    response.json = platform === 'taptap' ? {...data, demo:true} : {data:{...data, demo:true}};
    const invalid = await stats.read('a', params);
    assert.equal(invalid.state, 'error');
    assert.equal(invalid.data, undefined);
    assert.equal(service.stats.size, 0);
    response.json = data;
    const live = await stats.read('a', params);
    assert.equal(live.state, 'ready');
    assert.equal(live.data.platform, platform);
    assert.equal(platform === 'taptap' ? live.data.totals.players : live.data.views, 0);
    assert.equal(live.data.demo, undefined);
    service.stats.clear();
  }
  assert.equal(runs.length, 4);
});

test('all three report platforms use only their own import and clear back to the empty state', async t => {
  const {stats, game, runs} = setup(t);
  for (const platform of ['xiaohongshu', 'douyin', 'itch']) {
    const params = {platform, gameKey:game.key};
    const empty = await stats.read('a', params);
    assert.equal(empty.state, 'external');
    assert.equal(empty.data, undefined);
    stats.report('a', {...params, report:csv});
    const loaded = await stats.read('a', params);
    assert.equal(loaded.data.platform, platform);
    assert.equal(loaded.data.source, 'import');
    assert.equal(loaded.data.metrics[0].value, 1500);
    assert.equal(loaded.data.demo, undefined);
    for (const other of ['xiaohongshu', 'douyin', 'itch'].filter(id => id !== platform)) {
      assert.equal((await stats.read('a', {...params, platform:other})).state, 'external');
    }
    stats.report('a', {...params, clear:true});
    assert.equal((await stats.read('a', params)).state, 'external');
  }
  assert.equal(runs.length, 0);
});

test('the overview and data tab never request or render legacy demo responses', async () => {
  for (const tab of ['home', 'data']) {
    const requests = [];
    const ctx = {
      view:{tab, days:7, demo:true}, state:{game:{key:'g'}}, platformOf:()=>({}), dataSource:()=> 'taptap',
      call:async (method,params)=>{
        requests.push([method, params]);
        return {state:'ready',data:{demo:true,days:7,totals:{players:3904}}};
      },
      insight:null, insightKey:'', render(){},
    };
    vm.runInNewContext(read('ui/player-data.js'),ctx);
    ctx.loadInsight();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(requests.length,1);
    assert.equal(requests[0][0],'data');
    assert.equal(Object.hasOwn(requests[0][1],'demo'),false);
    assert.equal(ctx.insight.state,'error');
    assert.equal(ctx.insight.data,undefined);
  }
  for (const file of ['ui/player-data.js','ui/task.js','ui/trial.js','ui/i18n.js']) {
    assert.doesNotMatch(read(file), /看示例数据|退出示例|这是示例数据|view\.demo|patch\.demo/);
  }
  assert.doesNotMatch(read('worker/insight.cjs'), /sample(Toy)?Stats|示例玩家/);
});

test('report dates, coverage, daily means and explicit zero survive CSV and spreadsheet paste', () => {
  const rows=parseReport(csv);
  const data=reportData(rows,'douyin',7);
  assert.equal(data.start,'2026-02-02');
  assert.equal(data.end,'2026-02-08');
  assert.equal(data.rows.length,2);
  assert.deepEqual(data.metrics.map(m=>[m.key,m.value,m.samples]),
    [['impressions',1500,2],['plays',9,2],['visitors',6,1],['comments',2,1]]);
  assert.equal(reportData(rows,'douyin',1).metrics[1].value,0);
  assert.equal(reportData(rows,'douyin',1).metrics.at(-1).value,null);
  assert.doesNotMatch(JSON.stringify(rows),/ignore|a,b|备注/);
  assert.deepEqual(parseReport('day\tlikes\tshares\n2026/2/3\t1\t4'),[{date:'2026-02-03',likes:1,shares:4}]);
  for (const bad of ['日期,点赞数\n2026-02-30,9','日期,点赞数\n2026-01-01,=1+2','日期,点击数\n2026-01-02,-5',
    '日期,评论\n2026-01-02,1\n2026-01-02,3','日期,评论,分享量\n2026-01-01,0','日期,无效\n2026-01-01,1',
    '日期,点赞,点赞数\n2026-01-01,1,2',csv.replace('1,=ignore','2,=ignore'),'x'.repeat(524289)]) {
    assert.throws(()=>parseReport(bad),e=>e.code==='BAD_REPORT');
  }
});

test('imports scoped to session, project and platform, malformed replacement is non-destructive', async t => {
  const {stats,game,runs}=setup(t);
  const p={platform:'xiaohongshu',gameKey:game.key};
  const get=async(session,platform=p.platform)=>stats.read(session,{platform});
  assert.equal((await get('a')).state,'external');
  stats.report('a',{...p,report:csv});
  assert.equal((await get('a')).data.source,'import');
  assert.throws(()=>stats.report('a',{...p,report:'bad'}));
  assert.equal((await get('a')).data.rows.length,2);
  assert.equal((await get('b')).state,'external');
  assert.equal((await get('a','douyin')).state,'external');
  game.key='new';
  assert.equal((await get('a')).state,'external');
  assert.throws(()=>stats.report('a',{...p,report:csv}),/stale/);
  game.key='project';
  stats.report('a',{...p,clear:true});
  assert.equal((await get('a')).state,'external');
  assert.equal((await stats.read('a',{platform:'douyin',report:csv})).data.kind,'report');
  assert.equal((await get('a','douyin')).state,'external');
  assert.equal(runs.length,0);
});

function host(stats, fetch, sent = [], browser) {
  const cindy={ onHostMessage(){},send(){},request:async()=>({ok:true,context:{locale:'zh-CN'}}),fetch,
    host: browser && { call: browser },
    targets:{send:async payload=>{sent.push(payload);return {accepted:true};}},
    node:{request:async ({method,params})=>{
      if (method === 'prompt') return {ok:true,result:{ok:true,value:{text:'prompt'}}};
      if (method === 'redStatsQuery' || method === 'redStatsResult') {
        if (params.gameKey) stats.service.requireGame(params.session, params.gameKey);
        return { ok: true, result: { ok: true, value: (method === 'redStatsQuery' ? redStatsQuery : redStatsResult)(params) } };
      }
      assert.equal(method,'data');
      return {ok:true,result:{ok:true,value:await stats.read(params.session,params)}};
    }}};
  return vm.runInNewContext(read('main.js')+'\n;({tool,handle,playerData,ask})',{
    cindy,crypto:require('node:crypto'),BroadcastChannel:class {postMessage(){}},setTimeout(){},URL,
  });
}

test('Xiaohongshu browser reads only after an explicit request and cleans up the query tab', async t => {
  const {stats, game, runs} = setup(t);
  const workId = 'c'.repeat(24), calls = [];
  let reply = {state:'ready', id:workId, title:'Game', rows:[
    ['2026-12-31', '0%', '0', '0', '100'],
    ['2026-12-30', '-', '4', '2', '98'],
  ]};
  const h = host(stats, undefined, [], async (service, tool, args) => {
    assert.deepEqual([service, tool], ['cindy_browser', 'browser']);
    calls.push(args);
    if (args.action === 'act') assert.match(args.request.expression, /location\.origin/);
    const data = args.action === 'open' ? {suggestedTargetId:'owned-query-tab'} : {result:reply};
    return {content:[{type:'text', text:JSON.stringify({ok:true, data})}]};
  });
  const params = {session:'a', platform:'xiaohongshu', workId, gameKey:game.key, days:7, creator:true};
  assert.equal((await h.handle('data',{session:'a',platform:'xiaohongshu',gameKey:game.key})).state,'external');
  assert.equal(calls.length,0);
  const live = (await h.handle('data',params)).data;
  assert.equal(live.source,'creator');
  assert.equal(live.workId,workId);
  assert.deepEqual(live.metrics.map(m=>[m.key,m.value,m.samples]),[
    ['gamePlays',4,2],['players',1,2],['cumulativeUsers',100,2],['nextDayRetention',null,1],
  ]);
  assert.equal(live.rows.at(-1).nextDayRetention,0);
  assert.equal(live.rows[0].nextDayRetention,null);
  assert.deepEqual(calls.map(c=>c.action),['open','act','close']);
  assert.equal(calls[0].url,'https://creator.xiaohongshu.com/new/red-app');
  assert.ok(calls.slice(1).every(c=>c.targetId==='owned-query-tab'));
  reply = {...reply,id:'a'.repeat(24)};
  assert.equal((await h.handle('data',params)).state,'unavailable');
  reply = {state:'login'};
  assert.equal((await h.handle('data',params)).state,'external');
  await assert.rejects(h.handle('data',{...params,workId:'https://example.test/'}));
  await assert.rejects(h.handle('data',{...params,platform:'douyin'}));
  assert.equal(runs.length,0);
});

function xiaohongshuDashboard(workId, displayedId = workId) {
  const events = [], pending = [];
  const otherId = 'a'.repeat(24);
  const text = textContent => ({ textContent });
  const columns = ['日期', '次日留存率', '使用次数', '使用人数', '累计使用人数'].map(text);
  const recent = ['2026-12-31', '-', '0', '0', '100'];
  const earlier = ['2026-12-15', '25%', '9', '4', '90'];
  let opened = false, loading = false, days = 7, selectedRange = 7, changed;
  const loadTable = range => {
    loading = true;
    changed?.();
    pending.push(() => {
      days = range;
      loading = false;
      events.push(['loaded', days]);
      changed?.();
    });
  };
  const card = (id, title, button) => ({
    querySelector(selector) {
      switch (selector) {
        case '.app-card__app-id-value': return text(id);
        case '.app-card__name-container': return text(title);
        case 'button.app-card__meta-link[aria-label$="的详细数据"]': return button;
        default: return null;
      }
    },
  });
  const cards = [
    card(otherId, 'Another MiniTool', { click: () => { throw new Error('Opened the wrong work'); } }),
    card(workId, 'Target MiniTool', { click: () => {
      events.push(['opened', workId]);
      opened = true;
      loadTable(7);
    } }),
  ];
  const section = {};
  const table = {
    closest: selector => selector === '.table-section' ? section : null,
    querySelectorAll: selector => selector === 'th' ? columns : [],
    get tBodies() {
      return [{ rows: (days === 7 ? [recent] : [recent, earlier]).map(row => ({ cells: row.map(text) })) }];
    },
  };
  const detail = card(displayedId, 'Target MiniTool');
  const findCardField = detail.querySelector.bind(detail);
  detail.querySelector = selector => selector === '.dashboard-table' ? {
    querySelector: name => name === '.d-table-loading' ? loading && {} : name === 'table' ? table : null,
  } : findCardField(selector);
  detail.querySelectorAll = selector => selector === '.dashboard-range button' ? [7, 30].map(range => ({
    textContent: `近${range}日`,
    classList: { contains: name => name === 'selected' && selectedRange === range },
    click() {
      events.push(['range', range]);
      selectedRange = range;
      loadTable(range);
    },
  })) : [];
  const home = {
    querySelector: selector => selector === '.app-card, .d-empty, .app-home__empty' ? cards[0] : null,
    querySelectorAll: selector => selector === '.app-card' ? cards : [],
  };
  const context = {
    location: new URL('https://creator.xiaohongshu.com/new/red-app'),
    document: { querySelector: selector => selector === '.app-home' ? home : selector === '.dashboard-detail' && opened ? detail : null },
    setTimeout(resolve) { pending.shift()?.(); resolve(); },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target) { assert.equal(target, section); changed = this.callback; }
      disconnect() { changed = undefined; events.push(['disconnected']); }
    },
  };
  return { events, read: query => vm.runInNewContext(query.expression, context) };
}

test('Xiaohongshu creator expression selects the AppID and waits through the 30-day refresh', async () => {
  const workId = 'c'.repeat(24);
  const page = xiaohongshuDashboard(workId);
  const list = await page.read(redStatsQuery({ listWorks: true }));
  assert.deepEqual(Array.from(list.items, item => item.id), ['a'.repeat(24), workId]);
  assert.deepEqual(page.events, []);
  const params = { workId, days: 30 };
  const result = await page.read(redStatsQuery(params));
  const readback = redStatsResult({ ...params, result });
  assert.equal(readback.state, 'ready');
  assert.equal(readback.data.workId, workId);
  assert.deepEqual(readback.data.rows.map(row => [row.date, row.gamePlays, row.nextDayRetention]), [
    ['2026-12-15', 9, 0.25], ['2026-12-31', 0, null],
  ]);
  assert.deepEqual(page.events, [
    ['opened', workId], ['loaded', 7], ['range', 30], ['loaded', 30], ['disconnected'],
  ]);
});

test('Xiaohongshu creator expression discards a different AppID even when the table is loaded', async () => {
  const workId = 'c'.repeat(24);
  const page = xiaohongshuDashboard(workId, 'a'.repeat(24));
  const result = await page.read(redStatsQuery({ workId, days: 30 }));
  assert.equal(result.state, 'unavailable');
  assert.equal(result.rows, undefined);
  assert.deepEqual(page.events, [['opened', workId], ['loaded', 7]]);
});

test('native Xiaohongshu CSV preserves daily retention and never sums cumulative users', () => {
  const rows = parseReport('日期,使用次数,使用人数（去重）,累计使用人数,次日留存率\n2026-12-01,3,2,100,25%\n2026-12-02,5,3,102,-');
  assert.deepEqual(rows,[
    {date:'2026-12-01',gamePlays:3,players:2,cumulativeUsers:100,nextDayRetention:0.25},
    {date:'2026-12-02',gamePlays:5,players:3,cumulativeUsers:102,nextDayRetention:null},
  ]);
  const data = reportData(rows,'xiaohongshu',7);
  assert.equal(data.metrics.find(m=>m.key==='cumulativeUsers').value,102);
  assert.equal(data.metrics.find(m=>m.key==='nextDayRetention').value,null);
  assert.throws(()=>parseReport('日期,次日留存率\n2026-12-02,101%'),{code:'BAD_REPORT'});
});

test('itch.io Analytics import reads exact project points and keeps plays and payments separate', () => {
  let title = 'Test Game analytics - itch.io';
  let frequency = 'daily';
  const graph = (name, ...points) => ({
    querySelector: () => ({textContent:name}),
    querySelectorAll: () => points.map(data => ({getAttribute:()=>JSON.stringify(data)})),
  });
  const date = '2026-12-01';
  let graphs = [
    graph('Views',{date,label:'Views: 1,043'}),
    graph('Downloads',{date,label:'Downloads: 0'}),
    graph('Browser Plays',{date,label:'Browser Plays: 7'}),
    graph('Payments',{date,label:'Payments: 2'}),
  ];
  const { readItchDailyHtml } = vm.runInNewContext(read('ui/player-data.js')+'\n;({readItchDailyHtml})',{
    document:{createElement:()=>({content:{
      querySelector:selector=>selector==='title' ? {textContent:title} : {value:frequency},querySelectorAll:()=>graphs,
    }})},
  });
  let result = readItchDailyHtml('');
  assert.equal(result.title,'Test Game');
  assert.deepEqual(parseReport(result.csv),[{date,views:1043,gamePlays:7,downloads:0,payments:2}]);
  frequency = 'weekly';
  assert.throws(()=>readItchDailyHtml(''),/没有精确日数据/);
  frequency = 'daily';
  graphs.push(graph('Views',{date,label:'Views: 9'}));
  assert.throws(()=>readItchDailyHtml(''),/冲突/);
  graphs = [graph('Views')];
  assert.throws(()=>readItchDailyHtml(''),/没有精确日数据/);
  title = 'Analytics - itch.io';
  assert.throws(()=>readItchDailyHtml(''),/单款作品/);
});

test('itch.io uses manual daily report import with views, downloads and purchases and requires no plugin settings secret', async t => {
  const { stats, game, service } = setup(t);
  service.platform = (id) => ({
    loginPattern: /expired/,
    consoleUrl: id === 'itch' ? 'https://itch.io/dashboard' : 'https://example.test/',
  });
  let fetched = false;
  const sent = [];
  const h = host(stats, async () => { fetched = true; return { ok: true, status: 200, body: '{}' }; }, sent);
  const empty = await h.handle('data', { session: 'a', platform: 'itch' });
  assert.equal(empty.state, 'external');
  assert.equal(empty.supportsImport, true);
  assert.equal(empty.consoleUrl, 'https://itch.io/dashboard');
  assert.equal(fetched, false);

  const itchCsv = 'date,views,downloads,purchases\n2026-12-28,120,15,2\n2026-12-29,80,5,1';
  stats.report('a', { platform: 'itch', gameKey: game.key, report: itchCsv });
  const loaded = await h.handle('data', { session: 'a', platform: 'itch', days: 7 });
  assert.equal(loaded.state, 'ready');
  assert.equal(loaded.data.kind, 'report');
  assert.equal(loaded.data.source, 'import');
  assert.equal(loaded.data.platform, 'itch');
  assert.deepEqual(loaded.data.metrics.map(m => [m.key, m.value, m.samples]), [
    ['views', 200, 2],
    ['downloads', 20, 2],
    ['purchases', 3, 2],
  ]);

  const oneOff = await h.tool({
    tool: 'get_game_data',
    callId: 'test-call',
    args: { session_context: { session_id: 's', workdir_is_local: true }, platform: 'itch', report: itchCsv },
  });
  assert.equal(oneOff.state, 'ready');
  assert.equal(oneOff.data.kind, 'report');
  assert.equal(oneOff.data.platform, 'itch');
  assert.equal(fetched, false);

  await assert.rejects(h.playerData({ session: 'a', platform: 'itch', workId: 'maker/demo' }));
  await assert.rejects(h.playerData({ session: 'a', platform: 'itch', listWorks: true }));
  await assert.rejects(h.playerData({ session: 'a', platform: 'itch', demo: true }));

  await h.ask({ session: 'a', platform: 'itch', task: 'insights', selection: { days: 30 } }, 'r1');
  await h.ask({ session: 'a', platform: 'itch', task: 'insights', selection: { days: 1 } }, 'r2');
  assert.match(sent[0].text, /\{"platform":"itch","days":30\}/);
  assert.match(sent[1].text, /\{"platform":"itch","days":1\}/);

  stats.report('a', { platform: 'itch', gameKey: game.key, clear: true });
  assert.equal((await h.handle('data', { session: 'a', platform: 'itch' })).state, 'external');

  const manifest = JSON.parse(read('ghost.json'));
  assert.equal(manifest.settingsHtml, undefined);
  assert.equal(manifest.network?.secrets, undefined);
  assert.equal(manifest.setup, undefined);
});

test('late responses cannot overwrite another platform or a newer refresh',async()=>{
  const pending=[];
  const ctx={view:{days:7},state:{game:{key:'g'}},platformOf:()=>({}),dataSource:()=>ctx.source,source:'taptap',
    call:()=>new Promise(resolve=>pending.push(resolve)),insight:null,insightKey:'',render(){}};
  vm.runInNewContext(read('ui/player-data.js'),ctx);
  ctx.loadInsight(); ctx.source='itch'; ctx.loadInsight(); ctx.loadInsight(true);
  pending[2]({state:'ready'}); pending[0]({state:'error'}); pending[1]({state:'external'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ctx.insight.state,'ready');
});

test('TapTap reads CLI level rows, actual daily/hourly labels, traffic and share metrics without inferring missing fields', () => {
  const fixture = {
    games: [{id:'2048', sharers: 7, shareOpened: 6, sharePlayed: 3,
      byPlace:{'web-mobile':{impressions:9,players:3,took:4}}}],
    trends: {live:{},overview:{today:'2026-03-01',current:{points:[{impressions:12},{impressions:0, players:0}]}}},
    levels:{rows:[{level:4,entrants:4,clears:2,firsts:1,p50:6500}]},
    byLang:[{lang:'en',impressions:10}], byPos:{top:{impressions:3,took:1}},
    search:{totals:{clicked:6,uniqueActors:4}}, commentsAvailable:false,comments:[{body:'private'}],
  };
  const d = normalizeStats(fixture);
  assert.deepEqual(d.levels,[{level:4,entrants:4,clear:.5,first:.25,seconds:6.5}]);
  assert.deepEqual(d.series.map(p=>[p.label,p.players]),[['02-28',null],['03-01',0]]);
  assert.equal(d.places[0].players,3);
  assert.equal(d.positions[0].take,1/3);
  assert.deepEqual(d.search,{clicks:6,people:4});
  assert.equal(d.totals.sharePlayed,3);
  assert.equal(d.online,null);
  assert.equal(d.languages[0].players,null);
  assert.deepEqual(d.comments,[]);
  const hours = normalizeStats({...fixture,trends:{overview:{current:{hours:[{players:1},{players:0}]}}}});
  assert.deepEqual(hours.series.map(r=>r.label),['00:00','01:00']);
  const noMetrics = normalizeStats({...fixture,metricsAvailable:false});
  assert.equal(noMetrics.totals.sharers,null);
  assert.deepEqual(noMetrics.levels,[]);
  assert.deepEqual(noMetrics.positions,[]);
  assert.equal(noMetrics.search.clicks,null);
});

test('Toy rejects a mismatched project or a missing permission and keeps days with only UV',async t=>{
  const {stats,response}=setup(t);
  const p={platform:'bilibili',workId:'42',refresh:true};
  response.json={toy_id:41,list:[{date:'2026-01-01',pv:3}]};
  assert.equal((await stats.read('b',p)).state,'error');
  response.json={toy_id:42,list:[{date:'2026-01-01',uv:7}]};
  const partial=await stats.read('b',p);
  assert.equal(partial.data.views,null);
  assert.equal(partial.data.dailyVisitors,7);
  response.code=1;
  response.json={error:{code:'TOY_AUTH_DENIED'}};
  assert.equal((await stats.read('b',p)).state,'blocked');
});

test('daily report separates video starts from game starts',()=>{
  const rows=parseReport('日期,播放量,游玩次数,访客,玩家\n2026-12-29,120,12,40,8');
  assert.deepEqual(rows,[{date:'2026-12-29',plays:120,gamePlays:12,visitors:40,players:8}]);
});
