'use strict';
const TABS = [['play', '试玩', 'play'], ['home', '总览', 'home'], ['check', '检查', 'check'], ['publish', '发布', 'send'], ['data', '数据', 'chart'], ['versions', '版本', 'clock']];
const STEP_STATE = { done: '成功', failed: '失败', unknown: '结果未知', running: '进行中' };
const view = { metric: 'impressions', level: 'all', tab: 'play', platform: null, variant: 'taptap', device: 'phone', cover: 'none', days: 7, demo: false, source: null, checkVariant: 'original', gamesOpen: false };
let state = null;
let insight = null;
let insightKey = '';
let checked = null;
let checking = false;
let liveVersions = null;
let shareCode = null;
let checkRun = 0;
let pollTimer = 0;

$('tabs').append(...TABS.map(([id, name, image],i) => el('button', { 'data-tab': id, onclick: () => go(id) }, icon(image), name, el('kbd',{},i+1))));
document.addEventListener('pointerdown',e=>{
  if(view.gamesOpen&&!e.target.closest('#games,.switcher')){view.gamesOpen=false;renderGames();}
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&view.gamesOpen){view.gamesOpen=false;renderGames();}
});

$('drawer-tabs').append(...TABS.slice(1).map(([id,name])=>el('button',{'data-view':id,onclick:()=>go(id)},name)));
$('back-to-play').onclick = () => go('play');
$('drawer').oncancel = e => { e.preventDefault(); go('play'); };
$('drawer').onclick = e => { if (e.target === $('drawer')) go('play'); };
$('projects').replaceChildren(studioIcon('stack'),el('span',{},'项目'),el('i',{class:'caret'}));
$('send-now').append(icon('send'));
$('send-now').onclick = () => attempt(null, () => $('trial').openRelease(trialPrefs.compare || view.variant==='original' ? null : view.variant, false));

function go(tab, patch = {}) {
  if ($('tabs').matches(':popover-open')) $('tabs').hidePopover();
  if (tab === 'check' && view.tab !== 'check') patch.checkVariant ??= view.variant;
  if (tab === 'publish' && view.tab !== 'publish') patch.platform ??= view.variant;
  if (['home','data'].includes(tab) && view.tab!==tab && view.variant!=='original'){
    patch.source ??= view.tab==='publish'?view.platform:view.tab==='check'&&view.checkVariant!=='original'?view.checkVariant:view.variant;
    if(patch.source!==view.source)patch.demo=false;
  }
  if(tab==='versions'&&view.tab!=='versions')patch.versionPlatform=view.tab==='publish'?view.platform:view.tab==='check'?view.checkVariant:view.variant;
  if (tab === 'play' && patch.variant) selectTrialPlatform(patch.variant);

  const moved = view.tab !== tab;
  if(moved&&view.tab==='check'){checkRun+=1;checking=false;}
  if(moved&&tab==='check'&&checked?.id!==(patch.checkVariant||view.checkVariant))checked=null;
  Object.assign(view, { tab, gamesOpen: false }, patch);
  if (moved) { if(tab === 'versions') liveVersions = null; checked = tab === 'check' ? checked : null; }
  render(moved);
  if (moved) $('drawer').scrollTop = 0;
  if (tab === 'publish') load();
}

addEventListener('keydown', (e) => {
  if (!state?.game || document.querySelector("dialog[open]") || e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  const tab = TABS[Number(e.key) - 1];
  if (tab) go(tab[0]);
});

let lastTrial;
channel.onmessage = ({ data }) => {
  if (data?.session === session && data.type === 'trial') {
    channel.postMessage({type:'trialAck',session,nonce:data.nonce});
    if(lastTrial===data.nonce)return;
    lastTrial=data.nonce;
    load().then(()=>{if(state?.game && lastTrial===data.nonce)go('play',{variant:data.variant,device:data.wall?'all':'phone'});});
  }
  if (data?.session === session && data.type === 'stopTrial') {lastTrial=null;if(view.tab==='play') { disposeTrial(); $('page').replaceChildren(); go('home'); }}
  if (data?.type === 'ack') pending.get(data.reqId)?.ack();
  if (data?.type === 'reply') pending.get(data.reqId)?.done(data);
  if (data?.type === 'changed' && (!data.session || data.session === session)) load();
};

async function load(refresh = false) {
  clearTimeout(pollTimer);
  try {
    const next = await call('state', { refresh });
    const switched = next.game?.key !== state?.game?.key;
    if (switched) reset();
    const before = switched ? null : state;
    state = next;
    render(switched);
    if (before) {
      celebrate(before);
      if(view.tab==='play' && (before.quality?.running!==state.quality?.running || before.quality?.error!==state.quality?.error || before.quality?.report?.at!==state.quality?.report?.at || JSON.stringify(before.platforms.find(x=>x.id==='taptap')?.issues)!==JSON.stringify(platformOf('taptap')?.issues)))$('trial')?.updateCheck?.();
    }
  } catch (error) {
    if (!state) $('loading').textContent = error.message;
  }
  clearTimeout(pollTimer);
  const busy = state?.checking || state?.quality?.running || state?.platforms?.some((p) => p.tone === 'busy');
  pollTimer = setTimeout(load, document.hidden ? 60_000 : busy ? 1500 : view.tab === 'publish' ? 5000 : 15_000);
}

function celebrate(before) {
  for (const p of state.platforms) {
    const old = before.platforms.find((x) => x.id === p.id);
    if (!old || old.stages.at(-1).done || !p.stages.at(-1).done) continue;
    toast(`${p.name}：${p.headline}`);
    burst(document.querySelector(`[data-token="${p.id}"]`), [BRANDS[p.id][1], '#ffd35c', '#ffffff', '#7ea6ff']);
  }
}

function reset() {
  cancelCover?.();
  checkRun+=1;checking=false;
  disposeTrial();
  $('page').replaceChildren();
  lastPaneByPlatform.clear();
  trialPrefs.compare = false;
  trialPrefs.pane = '运行';
  Object.assign(view, { tab:'play', platform: null, variant: 'taptap', device: 'phone', checkVariant: 'taptap', demo: false, source: null, gamesOpen: false });
  insight = null;
  insightKey = '';
  checked = null;
  liveVersions = null;
  shareCode = null;
}

const platformOf = (id) => state.platforms.find((p) => p.id === id);
const dataSource = () => view.source || (platformOf('bilibili').workId && !platformOf('taptap').stages.at(-1).done ? 'bilibili' : 'taptap');

function loadInsight(refresh = false) {
  const source = dataSource();
  const key = `${source}/${state.game.key}/${view.days}/${view.demo}`;
  if (!refresh && insightKey === key) return;
  if(source==='xiaohongshu'){insightKey=key;insight={state:'external'};return;}
  insightKey = key;
  insight = { state: 'loading' };
  call('data', { platform: source, days: view.days, demo: view.demo, refresh }, { timeout: 130_000 })
    .catch((error) => ({ state: 'error', message: error.message }))
    .then((value) => { if (insightKey === key) { insight = value; render(); } });
}

const darkness = () => {
  const rgb = getComputedStyle(document.body).backgroundColor.match(/[\d.]+/g)?.map(Number) || [255, 255, 255];
  document.documentElement.toggleAttribute('data-dark', rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11 < 128);
};

function render(enter = false) {
  darkness();
  $('loading').hidden = true;
  $('empty').hidden = Boolean(state.game);
  $('work').hidden = !state.game;
  if (!state.game) return renderEmpty();
  $('title').textContent = state.game.title;
  if ($('top-art').dataset.key !== String(state.game.thumb)) {
    const next = art(state.game.thumb, state.game.title, 'tiny');
    next.id = 'top-art';
    next.dataset.key = String(state.game.thumb);
    $('top-art').replaceWith(next);
    tint(state.game.thumb);
  }
  for (const node of $('tabs').querySelectorAll('button')) {
    const on = node.dataset.tab === view.tab;
    node.setAttribute('aria-current', String(on));
  }
  renderGames();
  if (view.tab === 'data' || view.tab === 'home') loadInsight();
  const drawer = $('drawer');
  const studio = view.tab === 'play';
  if (studio) {
    if (drawer.open) drawer.close();
    $('workspace').replaceChildren();
    const [tools,...screens]=playPage();
    drawSections($('maker-tools'),[tools]);
    drawSections($('page'),screens);
  } else {
    $('drawer-name').textContent=state.game.title;
    for(const tab of $('drawer-tabs').children)tab.setAttribute('aria-current',String(tab.dataset.view===view.tab));
    const content = $('workspace');
    if (enter || content.dataset.tab !== view.tab) {
      content.replaceChildren();
      content.dataset.tab = view.tab;
      entering = true;
    }
    if (!drawer.open) drawer.showModal();
    drawSections(content, PAGES[view.tab]());
    drawer.dataset.side = view.tab === 'publish' ? (view.platform || 'taptap')
      : view.tab === 'check' ? (view.checkVariant && view.checkVariant !== 'original' ? view.checkVariant : 'taptap')
      : view.tab === 'data' ? dataSource()
      : view.tab === 'versions' ? (view.versionPlatform && view.versionPlatform !== 'original' ? view.versionPlatform : 'taptap')
      : 'taptap';
  }
  entering = false;
  $('trial')?.syncRelease?.();
  $('trial')?.syncPanel?.();
  if (view.tab === 'home') {
    $('overview-release')?.syncRelease();
    autoCover();
  } else cancelCover?.();
  if (view.tab === 'versions' && view.versionPlatform==='taptap' && liveVersions === null) loadLive();
}

function drawSections(page, sections) {
  const ids = new Set(sections.map((x) => x[0]));
  for (const node of [...page.children]) if (!ids.has(node.dataset.sec)) node.remove();
  sections.forEach(([id, key, build], i) => {
    let node = page.children[i];
    if (node?.dataset.sec !== id) {
      node = el('div', { class: `sec sec-${id}`, 'data-sec': id, style: `--i:${i}` });
      page.insertBefore(node, page.children[i] || null);
    }
    const mark = JSON.stringify(key);
    if (node.keyMark === mark) return;
    const active = document.activeElement;
    if (node.keyMark && node.contains(active) && active.tagName === 'INPUT') return;
    const open = new Set([...node.querySelectorAll('details[open]')].map((d) => d.dataset.id));
    node.keyMark = mark;
    node.replaceChildren(...[build()].flat().filter(Boolean));
    for (const d of node.querySelectorAll('details')) if (open.has(d.dataset.id)) d.open = true;
  });
}

function loadLive() {
  const ticket = liveVersions = {};
  call('history', {}, { timeout: 130_000 }).catch((error) => ({ items: null, message: error.message })).then((value) => {
    if (liveVersions !== ticket) return;
    liveVersions = { ...value, loaded: true };
    if (view.tab === 'versions') render();
    $('trial')?.syncPanel?.();
  });
}

const pick = async () => { if (await call('pick', {}, { timeout: 600_000 })) await load(); };
const sample = async () => { await call('sample'); await load(); };
const gameTile = (g) => el('button', { class: 'game-tile', onclick: (e) => attempt(e.currentTarget, async () => { await call('switch', { key: g.key }); await load(); }) },
  art(g.thumb, g.title), el('b', {}, g.title), el('small', {}, g.published.length ? el('span', { class: 'marks' }, ...g.published.map(glyph)) : ago(g.openedAt)));

function renderEmpty() {
  const mark = JSON.stringify(state.recent);
  if ($('empty').keyMark === mark) return;
  $('empty').keyMark = mark;
  $('empty').replaceChildren(el('div', { class: 'welcome' }, el('div', {}, el('h1', {}, '一个游戏，三个平台'), el('p', {}, '选一个能在浏览器里打开的游戏文件夹。先试玩和检查，再分别打包、上传，之后回来看玩家数据。'),
    el('div', { class: 'actions' }, button('选择游戏文件夹', pick, { kind: 'primary', image: 'folder' }), button('先玩示例游戏', sample, { image: 'play' }))),
  el('div', { class: 'orbit', 'aria-hidden': 'true' }, svg('svg', { viewBox: '0 0 300 240' }, ...[44, 120, 196].map((y) => svg('path', { d: `M70,120C150,120 150,${y} 236,${y}` })), ...[44, 120, 196].map((y, i) => svg('circle', { r: 4, class: 'mote' }, svg('animateMotion', { dur: '2.6s', begin: `${i * 0.5}s`, repeatCount: 'indefinite', path: `M70,120C150,120 150,${y} 236,${y}` })))),
    el('span', { class: 'orbit-game' }, icon('play')), ...Object.keys(BRANDS).map(glyph))),
  ...(state.recent.length ? [heading('最近的游戏'), el('div', { class: 'tiles' }, ...state.recent.map(gameTile))] : []));
}

function renderGames() {
  const trigger = document.querySelector('[data-act=games]');
  trigger.setAttribute('aria-expanded', String(view.gamesOpen));
  trigger.onclick = () => { view.gamesOpen = !view.gamesOpen; renderGames(); };
  $('games').hidden = !view.gamesOpen;
  if (view.gamesOpen) $('games').replaceChildren(heading('换一个游戏', state.game.sample ? '' : button('示例游戏', sample, { image: 'play' }), button('选择文件夹', pick, { image: 'folder' })), el('div', { class: 'tiles' }, ...state.recent.map(gameTile)), state.recent.length ? '' : el('p', { class: 'soft' }, '还没有别的游戏。'));
}

function lane(p) {
  const at = p.stages.findIndex((x) => !x.done);
  const now = at < 0 ? p.stages.length - 1 : at;
  const spot = (i) => `${((i + 0.5) / p.stages.length) * 100}%`;
  return el('div', { class: `lane ${at < 0 ? 'finished' : ''}`, style: `--at:${spot(now)};--start:${spot(0)}` }, el('i', { class: 'lane-line' }), el('i', { class: 'lane-done' }),
    el('ol', {}, ...p.stages.map((x, i) => el('li', { class: `${x.done ? 'done' : ''} ${i === now ? 'now' : ''}` }, el('i', {}), el('span', {}, x.label)))),
    el('span', { class: `token ${p.tone === 'busy' ? 'moving' : ''}`, 'data-token': p.id }, channelArt[p.id]?glyph(p.id):art(state.game.thumb, state.game.title)));
}
const segmented = (items, value, change, label) => el('div', { class: 'segmented', role: 'group', 'aria-label': label }, ...items.map(([id, name, mark]) => el('button', { 'aria-pressed': String(id === value), onclick: () => change(id) }, mark || '', name)));
const change = (now, before) => (now !== null && before ? now / before - 1 : null);

function kpis(d) {
  if (d.kind === 'bilibili') return toyKpis(d);
  const take = d.totals.impressions ? d.totals.took / d.totals.impressions : null;
  const back = d.totals.actors ? d.totals.back / d.totals.actors : null;
  return [gauge('展示', d.totals.impressions, count, null, 1, change(d.current?.impressions, d.previous?.impressions)), gauge('玩家', d.totals.players, count, null, 1, change(d.current?.players, d.previous?.players)),
    gauge('看到后开始玩', take, percent, d.reference.take, 100), gauge('玩多久（中位数）', d.totals.medianPlayerPlay, span, d.reference.play, 1), gauge('再次回来', back, percent, d.reference.back, 100)];
}

const timeline = (items, empty) => (items.length ? el('ul', { class: 'timeline' }, ...items.map((a) => el('li', {}, glyph(a.platform), el('div', {}, el('b', {}, `${a.name}，${a.step}`), el('p', {}, a.message)), el('span', { class: `state ${a.state}` }, STEP_STATE[a.state], el('small', {}, ago(a.at))))))
  : el('p', { class: 'soft' }, empty));

function projectRoute(p){
  const issues=p.audit||p.issues;
  const blockers=issues.filter(i=>i.level==='error').length;
  const step=blockers?blockers+' 项需修复':
    p.next?.task==='login'?'登录账号':p.next?.task==='install'?'安装工具':
    p.next?.kind==='cindy'?p.next.label:releaseLabel(p);
  const current=p.stages.findIndex(s=>!s.done);
  return el('button',{class:'project-route',title:p.headline,'data-platform':p.id,'aria-haspopup':'dialog',
    onclick:()=>attempt(null,()=>$('overview-release').openRelease(p.id,false))},
    el('span',{class:'route-id','data-token':p.id},platformMark(p.id),el('b',{},p.name)),
    el('span',{class:'route-progress'},...p.stages.map((s,i)=>el('span',{class:s.done?'complete':i===current?'current':''},
      s.done?studioIcon('tick'):el('i'),s.label))),
    el('span',{class:'route-action',title:p.headline},step,studioIcon('arrow')));
}

function overviewCover(game,size='full'){
  const node=art(game.thumb,game.title,size);
  if(!game.thumb){
    const preview=$('trial')?.previewPicture?.();
    preview?.then(src=>{if(node.isConnected&&src)node.replaceChildren(el('img',{src,alt:'试玩截图'}));});
  }
  return node;
}
function homePage() {
  const { game } = state;
  return [
    ['hero',[game.key,game.thumb,game.title,game.bytes,game.files,game.pack.packed],()=>el('section',{class:'project-head'},
      el('div',{class:'project-art'},overviewCover(game)),
      el('div',{class:'project-name'},el('h1',{},game.title),
        el('p',{title:game.dir},game.dir.split(/[\\/]/).filter(Boolean).at(-1)),
        el('div',{class:'project-stats'},el('span',{},game.files+' 个文件'),el('span',{},'原版 '+sizeText(game.bytes)),
          game.pack.packed?el('span',{},'压缩后 '+sizeText(game.pack.packed)):'')),
      button('继续试玩',()=>go('play'),{image:'play'}))],
    ['release', game.key, () => {
      const host = el('div', { id: 'overview-release' });
      attachRelease(host, null, 'original', game.key);
      return host;
    }],
    ['lanes',state.platforms.map(p=>[p.id,p.stages,p.headline,p.tone,p.next,p.audit]),()=>[
      heading('发布到',button('作品设置与记录',()=>go('publish'),{kind:'link'})),
      el('div',{class:'project-routes'},...state.platforms.map(projectRoute))]],
    ['numbers', [insight, dataSource()], () => [heading(`玩家数据，${platformOf(dataSource()).name}`, button('查看全部', async () => go('data'), { kind: 'link' })),
      insight?.state === 'ready' ? [insight.data.demo ? el('p', { class: 'notice' }, '这是示例数据，不是真实玩家。') : '', el('div', { class: 'gauges' }, ...kpis(insight.data))] : insightGate(true)].flat()],
    ['pack', [game.pack, state.activity], () => {
      const max = Math.max(1, ...game.pack.groups.map((g) => g.bytes));
      return el('div', { class: 'split' }, el('section', {}, heading('包体构成'), bars(game.pack.groups.map((g) => ({ name: g.kind, value: g.bytes, text: sizeText(g.bytes), tip: [`${g.count} 个文件`, `占 ${percent(g.bytes / game.pack.total)}`] })), { max }), el('p', { class: 'soft gap' }, `打开游戏先要下载约 ${sizeText(game.pack.first)}。`)),
        el('section', {}, heading('最近动态'), timeline(state.activity.slice(0, 5), '还没有发布过。每次上传都会记在这里。')));
    }],
  ];
}

function checkPage() {
  const { quality } = state;
  const errors = checked?.issues.filter((i) => i.level === 'error').length || 0;
  const verdict = checked && (errors ? [`${errors} 个问题要先改`, 'poor'] : checked.issues.length ? ['本地检查有提醒', 'fair'] : ['本地检查未发现阻断项', 'good']);
  const platform = view.checkVariant === 'original' ? null : view.checkVariant;
  const pack=platformOf(platform);
  const largest=pack?.metrics?.largest||state.game.pack.largest;
  const choose = (id) => { if(view.checkVariant===id)return;view.checkVariant = id; checked = null; checking=false;checkRun += 1; render(); };
  const spotlight = (devices) => { for (const f of $('check-stage')?.children || []) f.classList.toggle('dim', Boolean(devices?.length) && !devices.includes(f.dataset.device)); };
  return [
    ['verdict', [view.checkVariant, checked?.at, checking, state.platforms.map((p) => p.issues)], () => [
      segmented([['original', '原版'], ...state.platforms.map((p) => [p.id, p.name, glyph(p.id)])], view.checkVariant, choose, '检查哪个版本'),
      el('section', { class: `verdict ${verdict?.[1] || ''}` }, el('div', {}, el('h1', {}, verdict ? verdict[0] : checking ? '正在四种屏幕上运行…' : '在四种屏幕上跑一遍'),
        el('p', { class: 'soft' }, checked ? [...checked.notes, platform==='xiaohongshu'?'请在小红书后台核对勾选权限，用同一份 ZIP 在 iOS 和 Android 复测。':platform==='bilibili'?'请在 B 站 App 预览中核对实际安全区和已授权域名。':platform==='taptap'?'仍需核对 TapTap 官方检查结果和真实试玩链接。':'', checked.unsaved ? '检查的是 Cindy 正在修改、还没保存的版本。' : ''].filter(Boolean).join(' ') : '会检查白屏、报错、画面超出、缺少文件、联网、包体大小和平台规则。')),
      el('div', { class: 'actions' }, checked?.issues.length ? button('让 Cindy 修复', () => askCindy(platform, 'fix', checked.issues), { kind: 'primary' }) : '', button(checked ? '重新检查' : '开始检查', runCheck, { kind: checked?.issues.length ? '' : 'primary', image: 'check' })))]],
    ['strip', checkRun, () => el('div', { id: 'check-stage', class: 'stage filmstrip' })],
    ...(checked ? [['found', [checked.at, view.level], () => {
      const shown = checked.issues.filter((i) => view.level === 'all' || i.level === view.level);
      const list = issueList(shown);
      const order = [...shown].sort((a, b) => (a.level === 'error' ? 0 : 1) - (b.level === 'error' ? 0 : 1));
      [...list.children].forEach((node, i) => {
        const { devices } = order[i];
        if (!devices) return;
        node.tabIndex = 0;
        node.classList.add('linked');
        for (const name of ['pointerenter', 'focus']) node.addEventListener(name, () => spotlight(devices));
        for (const name of ['pointerleave', 'blur']) node.addEventListener(name, () => spotlight(null));
      });
      return [checked.issues.length ? heading('发现的问题', segmented([['all', `全部 ${checked.issues.length}`], ['error', `必须改 ${errors}`], ['warn', `建议 ${checked.issues.length - errors}`]], view.level, (v) => { view.level = v; render(); }, '筛选')) : '', checked.issues.length ? list : '',
        checked.rows.length ? el('details', { 'data-id': 'rows' }, el('summary', {}, '各屏幕的帧率和加载'), table(['屏幕', '帧率', '最长卡顿', '打开用时', '结果'], checked.rows.map((r) => [r.device, r.tick?.fps > 1 ? `${r.tick.fps}` : '没测到', r.tick?.fps > 1 ? msText(r.tick.gap) : '没测到', msText(r.tick?.load), r.ok ? '通过' : '有问题']))) : ''];
    }]] : []),
    ['rules', [view.checkVariant, state.platforms.map((p) => [p.audit||p.issues, p.size])], () => [heading('各平台规则'), el('div', { class: 'cards' }, ...state.platforms.map((p) => {
      const found=p.audit||p.issues;
      const bad = found.filter((i) => i.level === 'error').length;
      return el('button', { class: 'card', 'aria-pressed': String(p.id === view.checkVariant), onclick: () => { choose(p.id); scrollTo({ top: 0, behavior: calm.matches ? 'auto' : 'smooth' }); } }, el('span', { class: 'card-top' }, glyph(p.id), el('b', {}, p.name)), el('span', { class: `card-state ${bad ? 'poor' : 'good'}` }, bad ? `${bad} 个必须改` : found.length ? `本地 ${found.length} 项提醒` : '静态检查无阻断'), el('small', {}, `${sizeText(p.size)}，${p.files} 个文件`));
    }))]],
    ['deep', [view.checkVariant,quality,largest,pack?.digest,state.platforms[1].needsTool], () => [el('div', { class: 'split' }, view.checkVariant==='taptap'?el('section', {}, heading('TapTap 官方实测'), qualityBlock(quality)):
      channelArt[view.checkVariant]?el('section',{},heading(view.checkVariant==='bilibili'?'Toy 容器验收':'小工具验收'),el('p',{class:'soft gap'},view.checkVariant==='bilibili'?'分别测试普通、沉浸和视频半屏。沉浸模式默认隐藏评论栏。请在 App 核对顶部工具栏和底部安全区。':'用同一份 ZIP 在创作服务平台和真机验证，检查权限、离线资源与宿主按钮。'),channelLinks(view.checkVariant)):'',
      el('section', {}, heading((pack?.name||'原版')+' · 最大的文件'), bars(largest.map((f) => ({ name: f.file||f.rel, value: f.bytes, text: sizeText(f.bytes), tip: [`占整个包的 ${percent(f.bytes / (pack?.size||state.game.pack.total))}`] }))))),
      view.checkVariant==='taptap' && quality.report?.shots.length ? el('div', { class: 'shots' }, ...quality.report.shots.map((x) => el('figure', {}, shotImage(x), el('figcaption', {}, x.label)))) : '']],
  ];
}

function publishPage() {
  const current = platformOf(view.platform) || state.platforms.find((p) => p.tone === 'warn') || state.platforms.find((p) => p.next && p.tone === 'ready') || state.platforms[0];
  view.platform = current.id;
  return [
    ['rail', [state.platforms.map((p) => [p.headline, p.tone]), current.id, state.checking], () => el('div', { class: 'rail', role: 'tablist' }, ...state.platforms.map((p) => el('button', { role: 'tab', 'aria-selected': String(p.id === current.id), onclick: () => { view.platform = p.id; render(); } }, glyph(p.id), el('span', {}, el('b', {}, p.name), el('small', {}, p.headline)), el('i', { class: `lamp ${p.tone}` }))))],
    ['detail', [current, state.game.thumb], () => platformDetail(current)],
    ['refresh', state.checking, () => button(state.checking ? '正在刷新登录和作品状态' : '刷新登录和作品状态', () => load(true), { kind: 'link', image: 'reload' })],
  ];
}

function dataPage() {
  const source = dataSource();
  const pickSource = (id) => { view.demo=false; view.source = id; loadInsight(); render(true); };
  const pickDays = (days) => { view.days = days; loadInsight(); render(true); };
  const ready = insight?.state === 'ready';
  const sources=segmented(['taptap','bilibili','xiaohongshu'].map(id=>[id,platformOf(id).name,glyph(id)]),source,pickSource,'平台');
  if(source==='xiaohongshu')return [['bar',source,()=>el('div',{class:'toolbar'},sources)],['body',source,()=>insightGate(false)]];
  return [
    ['bar', [source, view.days, view.demo, insight?.state], () => el('div', { class: 'toolbar' }, sources, segmented([[1, source === 'bilibili' ? '昨天' : '今天'], [7, '7 天'], [30, '30 天']], view.days, pickDays, '时间'), el('span', { class: 'grow' }),
      el('button', { onclick: () => { view.demo = !view.demo; loadInsight(); render(true); } }, view.demo ? '退出示例' : '看示例数据'),
      ready && !view.demo ? button('让 Cindy 分析', () => askCindy(source, 'insights'), { kind: 'primary', image: 'chat' }) : '', view.demo ? '' : button('', async () => { loadInsight(true); render(); }, { image: 'reload', title: '刷新数据' }))],
    ['body', [insight, view.metric], () => (ready ? [insight.data.demo ? el('p', { class: 'notice' }, '这是示例数据，用来看页面长什么样，不是真实玩家。') : '', ...(insight.data.kind === 'bilibili' ? toyDashboard(insight.data) : dashboard(insight.data))] : [insightGate(false)])],
  ];
}

function versionsPage() {
  const newest = state.versions.find((v) => v.current);
  const delta = (v) => { const d = newest ? v.bytes - newest.bytes : 0; return !d ? '' : `比现在${d > 0 ? '大' : '小'} ${sizeText(Math.abs(d))}`; };
  return [
    ['local', [state.versions, state.canRestore], () => {
      const saveBtn = button('保存当前版本', async () => { await call('saveVersion', { label: $('snapshot-label').value.trim() }); $('snapshot-label').value = ''; await load(); toast('已保存本机版本'); }, { kind: 'primary' });
      return [heading('本机版本', saveBtn),
      el('input',{id:'snapshot-label','aria-label':'本机版本备注',placeholder:'为这次修改写一句备注（可选）',maxlength:48,onkeydown:(e)=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();saveBtn.click();}}}),
      el('p', { class: 'soft gap' }, state.canRestore ? '最多保存 40 个原版快照。恢复前会先备份当前文件，平台线上版本不会回退。' : '每次打包都会自动存一版。这里放的是构建结果，要回退请让 Cindy 改源码。'),
      state.versions.length ? el('ol', { class: 'history' }, ...state.versions.map((v) => el('li', { class: v.current ? 'current' : '' }, el('div', {}, el('b', {}, v.label || '打包时自动保存'), v.current ? el('span', { class: 'tag good' }, '现在') : '', el('p', {}, [ago(v.at), sizeText(v.bytes), `${v.count} 个文件`, delta(v)].filter(Boolean).join('，')),
        el('p', { class: 'diff' }, v.added ? el('span', { class: 'good' }, `新增 ${v.added}`) : '', v.changed ? el('span', {}, `修改 ${v.changed}`) : '', v.removed ? el('span', { class: 'poor' }, `删除 ${v.removed}`) : '')),
      v.current || !state.canRestore ? '' : button('恢复到这版', async () => { await call('restore', { id: v.id }, { timeout: 150_000 }); toast('已恢复。'); await load(); })))) : el('p', { class: 'soft' }, '还没有保存过版本。')];
    }],
    ...(channelArt[view.versionPlatform]?[['platform-history',platformOf(view.versionPlatform).history,()=>{
      const target=platformOf(view.versionPlatform);
      return [heading(target.name+' · 本机发布记录',button('作品设置与记录',()=>go('publish',{platform:target.id}))),
        timeline(target.history.map(item=>({...item,platform:target.id,name:target.name})),'还没有通过本机发布的记录。'),channelLinks(target.id)];
    }]]:view.versionPlatform==='taptap'?[['online', liveVersions, () => [heading('TapTap Play 线上版本'), liveVersions?.items?.length ? table(['版本', '大小', '状态'], liveVersions.items.map((v) => [`${v.id.slice(0, 10)} ${ago(v.at || v.liveAt)}`, v.bytes ? sizeText(v.bytes) : '暂无', v.live ? '正在给玩家玩' : v.recommended ? '通过过推荐评审' : v.liveAt ? '曾经公开' : '没有公开']))
      : el('p', { class: 'soft' }, !liveVersions?.loaded ? '正在查询…' : liveVersions.message || '发布到 TapTap Play 并登录后，这里会列出每个线上版本。')]]]:[]),
  ];
}

const PAGES = { home: homePage, play: playPage, check: checkPage, publish: publishPage, data: dataPage, versions: versionsPage };

const shotCache = new Map();
function shotImage(s) {
  const key = `${state.game.key}/${state.quality.report.at}/${s.file}`;
  const image = el('img', { alt: s.label });
  if (!shotCache.has(key)) shotCache.set(key, call('shot', { file: s.file }).then((r) => r.image));
  shotCache.get(key).then((src) => { image.src = src; }, () => { image.replaceWith(el('span', { class: 'soft' }, '截图无法显示')); shotCache.delete(key); });
  return image;
}

function qualityBlock(q) {
  const ready = !state.platforms.find((p) => p.id === 'taptap').needsTool;
  if (q.running) return el('div', {}, el('p', { class: 'busy' }, '正在本机浏览器里实测，一般要几分钟。可以先去做别的。'));
  const r = q.report;
  const start = ready ? button(r ? '重新实测' : '完整自检', async () => { await call('quality'); await load(); }, { image: 'play' }) : button('让 Cindy 安装官方工具', () => askCindy('taptap', 'install'));
  const quick=ready?button('快速自检',async()=>{await call('quality',{quick:true});await load();}):'';
  if (!r) return el('div', {}, el('p', { class: 'soft gap' }, q.error || '快速自检查首屏和接手。完整自检还会模拟多种屏幕、弱网和低端手机。结果仅保存在本机。'), el('div',{class:'actions'},quick,start));
  return el('div', {}, el('p',{class:'soft gap'},q.error?'上次运行未完成，以下为旧报告。'+q.error:q.quick?'快速自检 · 首屏与接手':'多设备实测'), r.browser ? el('div', { class: 'scores' }, ...[['要改', r.counts.fix], ['可优化', r.counts.consider], ['会被退回', r.sendBack === null ? '未测' : r.sendBack]].map(([k, v]) => el('div', {}, el('strong', {}, `${v}`), el('span', {}, k)))) : el('p', { class: 'soft gap' }, `没有用上浏览器：${r.reason}`),
    q.stale ? el('p', { class: 'soft gap' }, '游戏在这次实测后改过，结果可能过时。') : '',
    r.items.length ? el('ul', { class: 'issues' }, ...r.items.slice(0, 6).map((i) => el('li', {}, el('span', { class: `tag ${i.level === 'fix' ? 'error' : ''}` }, i.level === 'fix' ? '要改' : '可优化'), el('div', {}, el('b', {}, i.title), el('p', {}, i.finding))))) : '',
    r.demo.length ? el('details', { 'data-id': 'demo' }, el('summary', {}, `演示和接手检查，${r.demo.filter((i) => i.status === 'pass').length}/${r.demo.length} 项通过`), table(['项目', '结果', '实测', '目标'], r.demo.map((i) => [i.title, { pass: '通过', fail: '没通过', warn: '要留意' }[i.status] || '未测', msText(i.ms), msText(i.target)]))) : '',
    el('div', { class: 'actions' }, quick, start, r.browser ? (r.items.length ? button('让 Cindy 改进', () => askCindy('taptap', 'quality', r.items.map((i) => ({ level: i.level === 'fix' ? 'error' : 'warn', title: i.title, detail: `${i.finding} ${i.suggestion}` })))) : '') : button('让 Cindy 准备浏览器组件', () => askCindy('taptap', 'playwright'))));
}

async function runCheck() {
  if(checking)return;
  checking = true;
  checked = null;
  view.level = 'all';
  checkRun += 1;
  const run = checkRun;
  render();
  try {
    const id = view.checkVariant;
    const [result, played] = await Promise.all([call('check', { platform: id }), inspect(state.variants.find((v) => v.id === id), $('check-stage'))]);
    if (run !== checkRun || view.tab !== 'check') return;
    if (played.image && !state.game.thumb) await call('thumb', { image: played.image });
    if(run!==checkRun||view.tab!=='check')return;
    checked = { at: Date.now(), id, issues: [...result.issues, ...played.issues], rows: played.rows, notes: result.notes || [], unsaved: result.unsaved };
  } finally {
    if(run===checkRun){checking = false;if(view.tab==='check')render();}
  }
  if (checked && !checked.issues.length) burst(document.querySelector('.verdict h1'), ['#62c492', '#ffd35c', '#7ea6ff']);
}

function platformActions(p, run = async work=>{await work();await load();}, gameKey=state.game.key) {
  const act = (label, work, kind = 'primary') => button(label, () => run(work), { kind });
  const n = p.next;
  const id = p.id;
  const upload = (step) => () => call('publish', { platform: id, step, gameKey }, { timeout: 180_000 });
  const out = [];
  if (n?.kind === 'cindy') out.push(button(n.label, () => askCindy(id, n.task, n.task === 'fix' ? p.issues : undefined), { kind: 'primary' }));
  if (n?.kind === 'build') out.push(act(n.label, () => call('build', { platform: id, gameKey }, { timeout: 150_000 })));
  if (n?.kind === 'export') out.push(act(n.label, () => call('export', { platform: id, gameKey })));
  if (n?.kind === 'reveal') out.push(act(n.label, () => call('reveal', { platform: id }), ''));
  if (n?.kind === 'action') out.push(act(n.label, upload(n.step)));
  if (n?.kind === 'follow') out.push(act(n.label, () => call('follow', { platform: id }, { timeout: 90_000 })));
  if (n?.kind === 'refresh') out.push(button(n.label, () => load(true), { kind: 'primary' }));
  if (n?.kind === 'link') out.push(el('a', { class: 'button primary', href: n.url }, n.label));
  if (n?.kind === 'unknown') {
    if (p.consoleUrl) out.push(el('a', { class: 'button primary', href: p.consoleUrl }, '打开平台后台'));
    out.push(act('后台有，已成功', () => call('resolve', { platform: id, succeeded: true }), ''), act('后台没有', () => call('resolve', { platform: id, succeeded: false }), ''));
  }
  if (p.alternate) out.push(act(p.alternate.label, upload(p.alternate.step), ''));
  if (p.url) out[n?.kind === 'action' ? 'unshift' : 'push'](el('a', { class: 'button', href: p.url }, p.tone === 'done' ? '打开' : '打开预览'));
  return out;
}

function platformDetail(p) {
  const fold = (id, title, ...content) => el('details', { 'data-id': `${p.id}-${id}` }, el('summary', {}, title), ...content);
  const field = (f) => {
    const input = f.type === 'select' ? el('select', {}, ...f.options.map((o) => el('option', { value: o.value }, o.label))) : el('input', { type: 'text', maxlength: f.max });
    input.value = f.value;
    input.addEventListener('change', () => attempt(null, async () => { await call('settings', { platform: p.id, values: { [f.key]: input.value } }); input.blur();  await load(); }));
    return el('label', {}, f.label, input, f.key === 'workId' ? el('small', {}, '填上以后，发布会更新那个作品，也能在这里看它的数据。') : '');
  };
  const hint = p.next?.kind !== 'action' ? '' : p.id === 'taptap' ? 'TapTap Play 没有草稿，发布后所有人都能玩到。' : '';
  const facts = [['账号', p.account || (p.id === 'xiaohongshu' ? '本机导出无需登录' : '未登录')], ['平台版本', p.files ? sizeText(p.size) : '还没有'], ['安装包', p.build ? `${sizeText(p.build.bytes)}，${ago(p.build.createdAt)}` : '还没打包'], ['作品编号', p.workId || '首次发布后生成']].slice(0, p.id === 'bilibili' ? 4 : 3);
  return el('article', { class: 'detail' },
    el('header', {}, channelArt[p.id]?channelCover(p.id,state.game):overviewCover(state.game,'medium'), el('div', {}, el('span', { class: 'detail-name' }, glyph(p.id), p.name), el('h1', {}, p.headline), p.detail ? el('p', { class: 'soft' }, p.detail) : '')),
    lane(p),
    el('div', { class: 'actions' }, ...platformActions(p),
      channelArt[p.id] && !p.issues.some((i) => i.level === 'error') ? button(`让 Cindy 适配${p.name}`, () => askCindy(p.id, 'adapt', p.audit || p.issues)) : '',
      button('试玩这一版', async () => go('play', { variant: p.id }), { image: 'play' }),channelArt[p.id]?button('编辑发布素材',()=>{
      lastPaneByPlatform.set(p.id,p.id==='bilibili'?'动态':'笔记');
      if(view.variant===p.id&&!trialPrefs.compare)trialPrefs.pane=lastPaneByPlatform.get(p.id);
      trialPrefs.drawer=true;
      go('play',{variant:p.id});
      $('trial')?.removeAttribute('data-compact');
      $('trial')?.openMaterials?.();
    }):''),
    hint ? el('p', { class: 'soft gap' }, hint) : '',
    el('dl', { class: 'facts' }, ...facts.map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, v)))),
    ...p.notes.map((n) => el('p', { class: 'soft' }, n)),
    p.issues.length ? (p.issues.some((i) => i.level === 'error') ? issueList(p.issues) : fold('issues', `${p.issues.length} 个建议`, issueList(p.issues))) : '',
    p.fields.length ? fold('fields', '作品设置', el('div', { class: 'fields' }, ...p.fields.map(field))) : '',
    p.history.length ? fold('history', '发布记录', timeline(p.history.map((h) => ({ ...h, platform: p.id, name: p.name })), '')) : '');
}

function insightGate(compact) {
  const s = insight?.state;
  const source = dataSource();
  const { name } = platformOf(source);
  if(source==='xiaohongshu')return el('section',{class:'gate'},el('div',{},el('b',{},'小红书小工具'),el('p',{class:'soft'},'当前未接入小红书作品数据。请在创作服务平台查看账号可用的信息。')),el('a',{class:'button',href:channelArt[source].url,target:'_blank',rel:'noopener noreferrer'},'打开创作服务平台 ↗'));
  const show = { loading: ['正在读取数据…', ''], install: [`装好 ${name} 官方工具后就能看数据`, ['让 Cindy 安装', 'install']], login: [`登录 ${name} 后就能看数据`, ['让 Cindy 打开登录页', 'login']], unpublished: [`发布到 ${name} 后，这里会显示玩家数据`, null], error: [insight?.message || '没有取到数据', null] }[s] || ['正在读取数据…', ''];
  return el('section', { class: `gate ${compact ? 'compact' : ''}` }, el('div', {}, el('b', {}, show[0]), compact ? '' : el('p', { class: 'soft' }, source === 'bilibili' ? '包括每天的访问次数、访问人数、次日留存，以及点赞、收藏、评论和分享。' : '包括展示和游玩漏斗、时长、回访、加载速度、真机帧率、来源、语言、报错和玩家评论。')),
    el('div', { class: 'actions' }, show[1] ? button(show[1][0], () => askCindy(source, show[1][1])) : s === 'unpublished' ? button('去发布', async () => go('publish', { platform: source })) : '', compact ? '' : el('button', { onclick: () => { view.demo = true; loadInsight();  render(); } }, '看示例数据')));
}

const languageNames = new Intl.DisplayNames(['zh-CN'], { type: 'language', fallback: 'code' });
const language = (code) => { try { return languageNames.of(code); } catch { return code; } };

function toyKpis(d) {
  return [gauge('访问次数', d.views, count), gauge('平均每天访问人数', d.dailyVisitors, count), gauge('次日留存', d.nextDay, (v) => percent(v, 1)),
    ...(d.social ? [gauge('点赞', d.social.likes, count), gauge('收藏', d.social.favorites, count)] : [])];
}

function toyDashboard(d) {
  const next = (r) => (r.returned === null || !r.visitors ? '未结算' : percent(r.returned / r.visitors, 1));
  const chart = (title, key) => el('section', {}, heading(title), columns(d.rows.map((r) => ({ name: r.label.replace(/^\d{4}-/, ''), value: r[key] || 0, tip: [`访问 ${count(r.views)} 次`, `${count(r.visitors)} 人`, `次日留存 ${next(r)}`] })), { height: 200, width: 460 }));
  return [
    el('div', { class: 'gauges large' }, ...toyKpis(d)),
    el('p', { class: 'soft gap' }, '数据截至昨天。次日留存晚 2 天结算。访问人数按天去重，所以不跨天相加。'),
    d.rows.length ? el('div', { class: 'split' }, chart('每天访问次数', 'views'), chart('每天访问人数', 'visitors')) : el('p', { class: 'soft' }, '这段时间还没有访问记录。'),
    d.social ? el('section', {}, heading('互动累计'), el('div', { class: 'scores' }, ...[['点赞', d.social.likes], ['收藏', d.social.favorites], ['评论', d.social.comments], ['分享', d.social.shares]].map(([k, v]) => el('div', {}, num(v, count), el('span', {}, k))))) : '',
    d.rows.length ? el('section', {}, heading('每日明细'), table(['日期', '访问次数', '访问人数', '次日留存'], [...d.rows].reverse().map((r) => [r.label, count(r.views), count(r.visitors), next(r)]))) : '',
  ];
}

function dashboard(d) {
  const t = d.totals;
  const section = (title, ...body) => el('section', {}, heading(title), ...body);
  const none = (text) => el('p', { class: 'soft' }, text);
  const fps = d.frames?.buckets || [];
  return [
    el('div', { class: 'gauges large' }, ...kpis(d)),
    d.series ? el('section', {}, heading('趋势', segmented([['impressions', '展示'], ['players', '玩家'], ['takeovers', '开始玩']], view.metric, (v) => { view.metric = v; render(); }, '指标')), columns(d.series.map((r) => ({ name: r.label, value: r[view.metric] || 0, tip: [`展示 ${count(r.impressions)}`, `玩家 ${count(r.players)}`, `开始玩 ${count(r.takeovers)}`] })), { height: 190 }),
      el('details', { 'data-id': 'series' }, el('summary', {}, '看表格'), table(['时间', '展示', '玩家', '开始玩'], d.series.map((r) => [r.label, count(r.impressions), count(r.players), count(r.takeovers)])))) : '',
    section('从看到到开始玩', flow([['看到游戏', t.impressions], ['没有划走', t.skips === null ? null : t.impressions - t.skips], ['开始玩', t.took]])),
    section('玩了多久', flow([['玩家', t.players], ['玩满 8 秒', t.effectivePlayers], ['玩满 20 秒', t.deepPlayers], ['玩满 2 分钟', t.longPlayers], ['玩满 10 分钟', t.heavyPlayers]])),
    el('div', { class: 'split' },
      section('会不会回来', d.retention.repeatBase || d.retention.d1Base ? bars([['重复玩', d.retention.repeat, d.retention.repeatBase], ['第二天回来', d.retention.d1, d.retention.d1Base], ['7 天内回来', d.retention.week, d.retention.weekBase]].filter((r) => r[1] !== null).map(([name, v, base]) => ({ name, value: v, text: percent(v), tip: [`样本 ${count(base)}`] })), { max: 1 }) : none('样本还不够。')),
      section('互动', el('div', { class: 'scores' }, ...[['点赞', t.likes], ['收藏', t.bookmarks], ['评论', t.comments], ['现在在线', d.online]].map(([k, v]) => el('div', {}, num(v, count), el('span', {}, k)))))),
    el('div', { class: 'split' }, section('玩家从哪来', d.sources.length ? bars(d.sources.map((s) => ({ name: s.name, value: s.views, text: count(s.views), note: `${percent(s.take)} 开始玩` }))) : none('还没有来源记录。')),
      section('玩家语言', d.languages.length ? bars(d.languages.map((l) => ({ name: language(l.name), value: l.players, text: `${count(l.players)} 人` }))) : none('还没有语言记录。'), d.missingLanguages.length ? el('p', { class: 'soft gap' }, `还没翻译：${d.missingLanguages.map(language).join('、')}`) : '')),
    el('div', { class: 'split' }, section('真机帧率', d.frames ? columns(['低于 20', '20 到 28', '28 到 45', '45 到 55', '55 以上'].map((name, i) => ({ name, value: fps[i], tip: [percent(fps[i] / d.frames.samples, 1), `${count(fps[i])} 个样本`] })), { height: 200, width: 460 }) : none('还没有真机样本。')),
      section('加载和稳定', el('dl', { class: 'facts' }, ...[['一半玩家在', t.loadP50Ms], ['九成玩家在', t.loadP90Ms]].map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, v === null ? '暂无' : `${msText(v)}内打开`))), el('div', {}, el('dt', {}, '没等加载完就走'), el('dd', {}, percent(t.impressions ? t.preReadySkips / t.impressions : null, 1))), el('div', {}, el('dt', {}, '加载失败'), el('dd', {}, percent(t.impressions ? t.fails / t.impressions : null, 1)))),
        d.smoothness.early && d.smoothness.late ? el('p', { class: 'soft gap' }, `低于 28 帧的比例：刚开始 ${percent(d.smoothness.early.slow, 1)}，玩 10 分钟后 ${percent(d.smoothness.late.slow, 1)}。`) : '')),
    d.platforms.length || d.smoothness.devices.length ? section('不同设备', d.platforms.length ? table(['设备', '展示', '开始玩', '时长中位数', '平均加载', '失败'], d.platforms.map((p) => [p.id === 'mobile' ? '手机' : '电脑', count(p.views), percent(p.take), span(p.play), msText(p.load), percent(p.fail, 1)])) : '',
      d.smoothness.devices.length ? table(['系统或机型', '样本', '低于 28 帧', '卡住超过半秒'], d.smoothness.devices.map((x) => [x.name, count(x.samples), percent(x.slow, 1), percent(x.stall, 1)])) : '') : '',
    d.levels.length ? section('关卡', table(['关卡', '进入', '通关率', '一次通过', '用时中位数'], d.levels.map((l) => [`第 ${l.level} 关`, count(l.entrants), percent(l.clear), percent(l.first), span(l.seconds)]))) : '',
    d.diagnostics.length ? section('玩家遇到的报错', table(['次数', '内容', '位置'], d.diagnostics.map((x) => [count(x.count), x.error || x.kind, `${x.file}${x.line ? `:${x.line}` : ''}`]))) : '',
    el('section', {}, heading('最新评论', d.comments.length && !d.demo ? button('让 Cindy 整理', () => askCindy('taptap', 'comments')) : ''), d.comments.length ? el('ul', { class: 'comments' }, ...d.comments.map((c) => el('li', {}, el('div', {}, el('b', {}, c.name || '玩家'), el('small', {}, ago(c.at))), el('p', {}, c.body), el('small', {}, `${c.likes} 个赞${c.replies ? `，${c.replies} 条回复` : ''}`)))) : none(d.commentsAvailable ? '还没有评论。' : '当前登录没有读取评论的权限。')),
  ];
}

const posed = new Set();
let cancelCover;
async function autoCover() {
  const { game } = state;
  if (game.thumb || posed.has(game.key)) return;
  posed.add(game.key);
  const figure = screen(state.variants[0], DEVICES[0], { width: 390, checking: true });
  figure.className = 'offstage';
  document.body.append(figure);
  const cancel=()=>{figure.remove();posed.delete(game.key);if(cancelCover===cancel)cancelCover=null;};
  cancelCover=cancel;
  await new Promise((resolve) => setTimeout(resolve, 2500));
  if(!figure.isConnected)return;
  const image = await capture(figure.querySelector('iframe'));
  if(!figure.isConnected)return;
  if(cancelCover===cancel)cancelCover=null;
  figure.remove();
  if (!image || state.game?.key !== game.key || state.game.thumb) return;
  await call('thumb', { image }).then(() => load(), () => {});
}

let resizeTimer = 0;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (state?.game) render(); }, 200); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
load().then(()=>channel.postMessage({type:'trialReady',session}));
