'use strict';
const TABS = [['play', '试玩', 'play'], ['home', '总览', 'home'], ['check', '检查', 'check'], ['publish', '发布', 'send'], ['data', '数据', 'chart'], ['versions', '版本', 'clock']];
const STEP_STATE = { done: '成功', failed: '失败', unknown: '结果未知', running: '进行中' };
const view = { metric: 'impressions', level: 'all', tab: 'play', platform: null, variant: 'taptap', device: 'phone', cover: 'none', days: 7, source: null, checkVariant: 'original', gamesOpen: false };
let state = null;
let insight = null;
let insightKey = '';
let checked = null;
let checking = false;
let liveVersions = null;
let douyinCloud = null;
let bilibiliCloud = null;
let shareCode = null;
let checkRun = 0;
let pollTimer = 0;
const loginFlows = new Map();
let loginPollTimer = 0;
let hostTheme = null;

function syncAllReleases() {
  $('trial')?.syncRelease?.();
  $('overview-release')?.syncRelease?.();
  if (view.tab === 'publish' || view.tab === 'data' || view.tab === 'home') render();
}

function scheduleLoginPoll() {
  clearTimeout(loginPollTimer);
  const active = [...loginFlows.entries()].filter(([, v]) => v?.state === 'pending');
  if (!active.length) return;
  loginPollTimer = setTimeout(async () => {
    let changed = false;
    for (const [plat] of active) {
      try {
        const r = await call('loginStatus', { platform: plat });
        if (r.state === 'done') {
          loginFlows.delete(plat);
          changed = true;
          toast(`${platformOf(plat)?.name || plat} 登录成功`);
        } else if (r.state === 'blocked') {
          loginFlows.set(plat, r);
          changed = true;
          toast(r.error || '当前账号未开通官方 CLI 权限');
        } else if (r.state === 'failed' || r.state === 'idle') {
          if (r.error) loginFlows.set(plat, { state: 'failed', error: r.error });
          else loginFlows.delete(plat);
          changed = true;
        } else {
          loginFlows.set(plat, r);
        }
      } catch {}
    }
    if (changed) {
      await load(true);
      douyinCloud = null;
      bilibiliCloud = null;
      if (view.platform === 'douyin' || view.variant === 'douyin') loadDouyinCloud({ refresh: true });
      if (view.platform === 'bilibili' || view.variant === 'bilibili') loadBilibiliCloud({ refresh: true });
    }
    syncAllReleases();
    scheduleLoginPoll();
  }, 2000);
}

async function beginDirectLogin(plat, { force = false } = {}) {
  loginFlows.set(plat, { state: 'starting' });
  syncAllReleases();
  try {
    const res = await call('loginStart', { platform: plat, openBrowser: true, force }, { timeout: 95_000 });
    if (res.state === 'done') {
      loginFlows.delete(plat);
      toast(`${platformOf(plat)?.name || plat} 已完成登录`);
      await load(true);
      if (plat === 'douyin') { douyinCloud = null; loadDouyinCloud({ refresh: true }); }
      if (plat === 'bilibili') { bilibiliCloud = null; loadBilibiliCloud({ refresh: true }); }
    } else {
      loginFlows.set(plat, res);
      toast(`已在浏览器打开 ${platformOf(plat)?.name || plat} 授权页，也可直接手机扫码`);
      scheduleLoginPoll();
    }
  } catch (err) {
    loginFlows.set(plat, { state: 'failed', error: err.message || '未能发起登录，请重试。' });
    toast(err.message || '未能发起登录');
  }
  syncAllReleases();
}

async function checkDirectLogin(plat) {
  try {
    const res = await call('loginStatus', { platform: plat, checkNow: true }, { timeout: 45_000 });
    if (res.state === 'done') {
      loginFlows.delete(plat);
      toast(`${platformOf(plat)?.name || plat} 登录成功`);
      await load(true);
      if (plat === 'douyin') { douyinCloud = null; loadDouyinCloud({ refresh: true }); }
      if (plat === 'bilibili') { bilibiliCloud = null; loadBilibiliCloud({ refresh: true }); }
    } else if (res.state === 'blocked') {
      loginFlows.set(plat, res);
      toast(res.error || '当前账号未开通官方 CLI 权限');
    } else if (res.state === 'failed') {
      loginFlows.set(plat, res);
      toast(res.error || '授权未完成，请重试');
    } else {
      if (res.state === 'pending') loginFlows.set(plat, res);
      toast('尚未收到授权确认，请在浏览器或手机上确认后再点刷新');
    }
  } catch (err) {
    toast(err.message || '刷新失败');
  }
  syncAllReleases();
}

async function stopDirectLogin(plat) {
  loginFlows.delete(plat);
  try { await call('loginCancel', { platform: plat }); } catch {}
  syncAllReleases();
}

function oauthLoginBox(p) {
  const flow = loginFlows.get(p.id);
  if (!flow) return '';
  if (flow.state === 'starting') {
    return el('div', { class: 'oauth-login-box' },
      el('div', { class: 'oauth-login-head' }, el('span', {}, '正在获取官方授权链接…'), el('small', {}, p.name)));
  }
  if (flow.state === 'blocked') {
    const canExport = p.id === 'bilibili' || p.id === 'douyin';
    const exportBtn = canExport
      ? button('导出 ZIP', async () => {
        try {
          const gameKey = state?.game?.key;
          const plat = typeof platformOf === 'function' ? platformOf(p.id) : null;
          const digest = p.digest || plat?.digest;
          await call('export', { platform: p.id, gameKey, ...(digest ? { digest } : {}) });
          loginFlows.delete(p.id);
          toast('ZIP 已导出到电脑');
          await load(true);
        } catch (err) {
          toast(err?.message || '导出失败', true);
        }
      })
      : '';
    return el('div', { class: 'oauth-login-box' },
      el('div', { class: 'oauth-login-head' }, el('span', {}, '当前账号未开通官方 CLI 权限'), flow.code ? el('small', {}, flow.code) : ''),
      el('p', { class: 'soft' }, flow.error || '当前账号暂未在官方 CLI 白名单内，请先申请权限或切换已开通账号。'),
      el('div', { class: 'actions' },
        flow.applyUrl ? el('a', { class: 'button primary', href: flow.applyUrl, rel: 'noopener noreferrer' }, `${flow.applyLabel || '申请资格'} ↗`) : '',
        button('切换账号重登', () => beginDirectLogin(p.id, { force: true })),
        exportBtn,
        button('关闭', () => stopDirectLogin(p.id))));
  }
  if (flow.state === 'failed') {
    return el('div', { class: 'oauth-login-box' },
      el('div', { class: 'oauth-login-head' }, flow.error || '登录未完成'),
      el('div', { class: 'actions' },
        button('重新登录', () => beginDirectLogin(p.id, { force: true }), { kind: 'primary' }),
        button('关闭', () => stopDirectLogin(p.id))));
  }
  if (flow.state === 'pending' && flow.url) {
    return el('div', { class: 'oauth-login-box' },
      el('div', { class: 'oauth-login-head' }, el('span', {}, '等待官方授权确认…'), el('small', {}, p.name)),
      flow.userCode ? el('div', { class: 'oauth-login-code' }, el('span', {}, '核对码'), el('code', {}, flow.userCode)) : '',
      el('div', { class: 'oauth-login-qr' },
        flow.qr ? qrCode(flow.qr) : '',
        el('p', {}, '已尝试在电脑默认浏览器打开授权页；也可以用手机直接扫码完成登录。确认后这里会自动继续。')),
      el('div', { class: 'actions' },
        el('a', { class: 'button primary', href: flow.url, rel: 'noopener noreferrer' }, '打开官方登录页 ↗'),
        button('我已登录，刷新', () => checkDirectLogin(p.id)),
        button('取消', () => stopDirectLogin(p.id))));
  }
  return '';
}

async function installPlatformTool(id, { upgrade = false } = {}) {
  try {
    toast(upgrade ? '确认后将在插件内升级官方工具…' : '确认后将在插件内安装官方工具…');
    await call('installTool', { platform: id, upgrade: Boolean(upgrade) }, { timeout: 240_000 });
    toast(upgrade ? '官方工具升级完成' : '官方工具安装完成');
    if (id === 'douyin') douyinCloud = null;
    await load(true);
    if (id === 'douyin' && (view.tab === 'publish' || view.tab === 'versions')) loadDouyinCloud({ refresh: true });
    if (view.tab === 'data' || view.tab === 'home') loadInsight(true);
  } catch (err) {
    if (err?.code === 'CANCELLED') return;
    toast(err?.message || (upgrade ? '官方工具升级失败' : '官方工具安装失败'), true);
  }
}

const THEME_KEY = 'gp-theme';
let themePref = 'auto';
try {
  const savedTheme = localStorage.getItem(THEME_KEY);
  if (['light', 'dark', 'auto'].includes(savedTheme)) themePref = savedTheme;
} catch {}

function parseColorDark(raw) {
  const s = String(raw || '').trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (hex) {
    const h = hex[1].length === 3 ? hex[1].replace(/./g, (c) => c + c) : hex[1];
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) < 128;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
  if (rgb) return (0.2126 * Number(rgb[1]) + 0.7152 * Number(rgb[2]) + 0.0722 * Number(rgb[3])) < 128;
  return null;
}

function resolveHostDark() {
  if (hostTheme === 'dark') return true;
  if (hostTheme === 'light') return false;
  const hostBg = parseColorDark(getComputedStyle(document.documentElement).getPropertyValue('--panel-bg'));
  if (hostBg !== null) return hostBg;
  return matchMedia('(prefers-color-scheme: dark)').matches;
}

function themeSvg(mode) {
  if (mode === 'dark') {
    return svg('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' },
      svg('path', { d: 'M15.6 12.6A6.5 6.5 0 0 1 7.4 4.4a6.6 6.6 0 1 0 8.2 8.2z' }));
  }
  if (mode === 'auto') {
    return svg('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' },
      svg('circle', { cx: '10', cy: '10', r: '6.5' }),
      svg('path', { d: 'M10 3.5v13a6.5 6.5 0 0 0 0-13z', fill: 'currentColor', stroke: 'none' }));
  }
  return svg('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true' },
    svg('circle', { cx: '10', cy: '10', r: '3.6' }),
    svg('path', { d: 'M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M15.3 4.7l-1.4 1.4M6.1 13.9l-1.4 1.4' }));
}

function syncThemeToggle() {
  const btn = $('theme-toggle');
  if (!btn) return;
  const titles = { light: '主题：浅色', dark: '主题：深色', auto: '主题：跟随宿主' };
  const label = window.GP_I18N ? window.GP_I18N.t(titles[themePref]) : titles[themePref];
  btn.title = label;
  btn.setAttribute('aria-label', label);
  btn.dataset.mode = themePref;
  btn.replaceChildren(themeSvg(themePref));
  for (const b of document.querySelectorAll('#tabs [data-theme-pref]')) {
    b.setAttribute('aria-pressed', String(b.dataset.themePref === themePref));
  }
}

function setThemePref(next) {
  if (!['light', 'dark', 'auto'].includes(next)) return;
  themePref = next;
  try { localStorage.setItem(THEME_KEY, next); } catch {}
  darkness();
}

function syncLocaleButtons() {
  const cur = window.GP_I18N ? window.GP_I18N.getPref() : 'auto';
  for (const b of document.querySelectorAll('#tabs [data-lang-pref]')) {
    b.setAttribute('aria-pressed', String(b.dataset.langPref === cur));
  }
}

const menuGameSwitch = el('button', {
  id: 'menu-game-switch',
  type: 'button',
  onclick: () => {
    if ($('tabs').matches(':popover-open')) $('tabs').hidePopover();
    view.gamesOpen = true;
    renderGames();
  },
}, icon('folder'), el('span', { id: 'menu-game-title' }, '切换游戏'), el('i', { class: 'caret' }));
$('tabs').append(menuGameSwitch, ...TABS.map(([id, name, image], i) => el('button', { 'data-tab': id, onclick: () => go(id) }, icon(image), name, el('kbd', {}, i + 1))));
$('tabs').append(
  el('div', { class: 'menu-prefs' },
    el('div', { class: 'menu-pref-row' },
      el('span', {}, '外观'),
      el('div', { class: 'menu-pref-seg' },
        ...[['light', '浅色'], ['dark', '深色'], ['auto', '跟随']].map(([mode, label]) =>
          el('button', { type: 'button', 'data-theme-pref': mode, 'aria-pressed': String(mode === themePref), onclick: () => setThemePref(mode) }, label)
        )
      )
    ),
    el('div', { class: 'menu-pref-row' },
      el('span', {}, '语言'),
      el('div', { class: 'menu-pref-seg', 'data-no-i18n': '1' },
        ...[['auto', 'Auto'], ['zh-CN', '中'], ['en', 'EN'], ['ja', '日'], ['ko', '한']].map(([loc, label]) =>
          el('button', { type: 'button', 'data-lang-pref': loc, 'aria-pressed': String((window.GP_I18N?.getPref() || 'auto') === loc), onclick: () => { window.GP_I18N?.setPref(loc); syncLocaleButtons(); syncThemeToggle(); } }, label)
        )
      )
    )
  )
);
if ($('theme-toggle')) {
  $('theme-toggle').onclick = () => {
    const order = ['light', 'dark', 'auto'];
    setThemePref(order[(order.indexOf(themePref) + 1) % order.length]);
  };
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (themePref === 'auto') darkness(); });
$('view-nav').append(...TABS.map(([id, name]) => el('button', { 'data-tab': id, onclick: () => go(id) }, name)));
function syncViewSlider() {
  const nav = $('view-nav');
  const slider = $('view-slider');
  const active = nav?.querySelector('button[aria-current=true]');
  if (!slider || !active || !active.offsetWidth) return;
  slider.style.width = active.offsetWidth + 'px';
  slider.style.transform = `translateX(${active.offsetLeft}px)`;
}
document.addEventListener('pointerdown',e=>{
  if(view.gamesOpen&&!e.target.closest('#games,.switcher')){view.gamesOpen=false;renderGames();}
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&view.gamesOpen){view.gamesOpen=false;renderGames();}
});

$('drawer-tabs').append(...TABS.slice(1).map(([id,name])=>el('button',{'data-view':id,onclick:()=>go(id)},name)));
$('back-to-play').onclick = () => go('play');
$('projects').replaceChildren(studioIcon('stack'),el('span',{},'项目'),el('i',{class:'caret'}));
$('send-now').replaceChildren(icon('send'), el('span', {}, '发布到'));
function currentTabPlatform() {
  if (view.tab === 'home') return null;
  if (view.tab === 'publish') return view.platform || (view.variant !== 'original' ? view.variant : null);
  if (view.tab === 'check') return view.checkVariant && view.checkVariant !== 'original' ? view.checkVariant : null;
  if (view.tab === 'data') return dataSource();
  if (view.tab === 'versions') return view.versionPlatform && view.versionPlatform !== 'original' ? view.versionPlatform : null;
  return trialPrefs.compare || view.variant === 'original' ? null : view.variant;
}
$('send-now').onclick = () => attempt(null, () => {
  const target = currentTabPlatform();
  if (target === 'xiaohongshu' && platformOf(target)?.next?.kind === 'red') return openRedPublish(state.game.key);
  const host = view.tab === 'home' && $('overview-release')?.openRelease
    ? $('overview-release')
    : $('trial')?.openRelease ? $('trial') : $('overview-release')?.openRelease ? $('overview-release') : null;
  if (host) return host.openRelease(target, false);
  go('publish', { platform: target || 'taptap' });
});

function go(tab, patch = {}, fromCard = false) {
  if ($('tabs').matches(':popover-open')) $('tabs').hidePopover();
  if (tab === 'check' && view.tab !== 'check') patch.checkVariant ??= view.variant;
  if (tab === 'publish' && view.tab !== 'publish') patch.platform ??= view.variant;
  if (['home','data'].includes(tab) && view.tab!==tab && view.variant!=='original'){
    patch.source ??= view.tab==='publish'?view.platform:view.tab==='check'&&view.checkVariant!=='original'?view.checkVariant:view.variant;
    if (patch.source !== view.source) patch.metric = 'impressions';
  }
  if(tab==='versions'&&view.tab!=='versions')patch.versionPlatform??=view.tab==='publish'?view.platform:view.tab==='check'?view.checkVariant:view.variant;
  if (tab === 'play' && patch.variant) selectTrialPlatform(patch.variant);

  const moved = view.tab !== tab;
  const changedCheck = tab === 'check' && patch.checkVariant && patch.checkVariant !== view.checkVariant;
  if((moved || changedCheck) && view.tab==='check'){checkRun+=1;checking=false;}
  if((moved || changedCheck) && tab==='check' && checked?.id!==(patch.checkVariant||view.checkVariant))checked=null;
  Object.assign(view, { tab, gamesOpen: false }, patch);
  if (moved) { if(tab === 'versions') liveVersions = null; if(tab === 'versions' || tab === 'publish') { douyinCloud = null; bilibiliCloud = null; } checked = tab === 'check' ? checked : null; }
  render(moved);
  if (moved) $('drawer').scrollTop = 0;
  if (tab === 'publish') load();
  if (tab === 'play' && !fromCard) notifyTrialSelection();
}

addEventListener('keydown', (e) => {
  if (!state?.game || document.querySelector("dialog[open]") || e.ctrlKey || e.metaKey || e.altKey || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  const tab = TABS[Number(e.key) - 1];
  if (tab) go(tab[0]);
});

let lastTrial;
let lastReleaseSettings;
channel.onmessage = ({ data }) => {
  if (data?.session === session && data.type === 'releaseSettings') {
    channel.postMessage({type:'releaseSettingsAck',session,nonce:data.nonce});
    if (lastReleaseSettings === data.nonce) return;
    lastTrial = null;
    lastReleaseSettings = data.nonce;
    load().then(() => {
      if (lastReleaseSettings === data.nonce && data.gameKey === state?.game?.key && state.platforms.some(p=>p.id===data.platform)) {
        if (data.destination === 'versions') go('versions',{versionPlatform:data.platform},true);
        else if (data.destination === 'check') go('check',{checkVariant:data.platform},true);
        else go('publish',{platform:data.platform},true);
      }
    });
    return;
  }
  if (data?.session === session && data.type === 'trial') {
    lastReleaseSettings = null;
    channel.postMessage({type:'trialAck',session,nonce:data.nonce});
    if(lastTrial===data.nonce)return;
    lastTrial=data.nonce;
    load().then(()=>{if(state?.game && (!data.gameKey || data.gameKey===state.game.key) && lastTrial===data.nonce){if(data.redKey && data.redKey===state.game.key)openRedPublish(data.redKey);else go('play',{variant:data.variant,device:data.wall?'all':'phone'},true);}});
  }
  if (data?.session === session && data.type === 'trialMirror' && data.gameKey && data.gameKey===state?.game?.key) {
    if (!state.variants.some(v=>v.id===data.variant)) return;
    lastReleaseSettings=null;
    lastTrial=null;
    const device=data.wall?'all':view.device==='all'?trialPrefs.last||'phone':view.device;
    if (view.variant===data.variant && view.device===device && !trialPrefs.compare) return;
    if (view.tab==='play') go('play',{variant:data.variant,device},true);
    else { selectTrialPlatform(data.variant); view.device=device; }
  }
  if (data?.session === session && data.type === 'stopTrial' && (!data.gameKey || data.gameKey===state?.game?.key)) {lastTrial=null;if(view.tab==='play') { disposeTrial(); $('page').replaceChildren(); go('home'); }}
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
    if (before) {
      const prevDy = before.platforms?.find((x) => x.id === 'douyin');
      const nextDy = next.platforms?.find((x) => x.id === 'douyin');
      if (prevDy && nextDy && (prevDy.workId !== nextDy.workId || prevDy.history?.length !== nextDy.history?.length || prevDy.account !== nextDy.account || prevDy.target !== nextDy.target)) douyinCloud = null;
      const prevBili = before.platforms?.find((x) => x.id === 'bilibili');
      const nextBili = next.platforms?.find((x) => x.id === 'bilibili');
      if (prevBili && nextBili && (prevBili.workId !== nextBili.workId || prevBili.history?.length !== nextBili.history?.length || prevBili.account !== nextBili.account)) bilibiliCloud = null;
    }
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
  Object.assign(view, { tab:'play', platform: null, variant: 'taptap', device: 'phone', checkVariant: 'taptap', metric: 'impressions', source: null, gamesOpen: false });
  insight = null;
  insightKey = '';
  dataSequence++;
  dataTargets.clear();
  document.querySelectorAll('dialog.data-dialog').forEach(d => d.close());
  checked = null;
  liveVersions = null;
  douyinCloud = null;
  bilibiliCloud = null;
  shareCode = null;
}

const platformOf = (id) => state.platforms.find((p) => p.id === id);
const dataSource = () => view.source || (platformOf('bilibili').workId && !platformOf('taptap').stages.at(-1).done ? 'bilibili' : 'taptap');

const darkness = () => {
  const isDark = themePref === 'dark' || (themePref === 'auto' && resolveHostDark());
  if (isDark) document.documentElement.setAttribute('data-dark', '');
  else document.documentElement.removeAttribute('data-dark');
  syncThemeToggle();
};

function render(enter = false) {
  darkness();
  $('loading').hidden = true;
  $('empty').hidden = Boolean(state.game);
  $('work').hidden = !state.game;
  if (!state.game) return renderEmpty();
  $('title').textContent = state.game.title;
  if ($('menu-game-title')) $('menu-game-title').textContent = state.game.title;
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
  for (const node of $('view-nav').querySelectorAll('button')) {
    const on = node.dataset.tab === view.tab;
    node.setAttribute('aria-current', String(on));
  }
  renderGames();
  if (view.tab === 'data' || view.tab === 'home') loadInsight();
  const drawer = $('drawer');
  const studio = view.tab === 'play';
  $('page').hidden = !studio;
  drawer.hidden = studio;
  $('maker-tools').hidden = !studio;
  if (studio) {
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
    drawSections(content, PAGES[view.tab]());
    const side = view.tab === 'home' ? 'taptap'
      : view.tab === 'publish' ? (view.platform || 'taptap')
      : view.tab === 'check' ? (view.checkVariant && view.checkVariant !== 'original' ? view.checkVariant : 'taptap')
      : view.tab === 'data' ? dataSource()
      : view.tab === 'versions' ? (view.versionPlatform && view.versionPlatform !== 'original' ? view.versionPlatform : 'taptap')
      : (view.variant && view.variant !== 'original' ? view.variant : 'taptap');
    drawer.dataset.side = side;
    $('work').dataset.platform = side;
    syncPlatformPicker?.(side);
    syncTopPublish(currentTabPlatform());
  }
  requestAnimationFrame(syncViewSlider);
  entering = false;
  $('trial')?.syncRelease?.();
  $('trial')?.syncPanel?.();
  if (view.tab === 'home') {
    $('overview-release')?.syncRelease();
    autoCover();
  } else cancelCover?.();
  if (view.tab === 'versions' && view.versionPlatform==='taptap' && liveVersions === null) loadLive();
  if (((view.tab === 'versions' && view.versionPlatform === 'douyin') || (view.tab === 'publish' && view.platform === 'douyin')) && douyinCloud === null) loadDouyinCloud();
  if (((view.tab === 'versions' && view.versionPlatform === 'bilibili') || (view.tab === 'publish' && view.platform === 'bilibili')) && bilibiliCloud === null) loadBilibiliCloud();
  window.GP_I18N?.translateDom(document.body);
  syncLocaleButtons();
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

function loadDouyinCloud({ qr = false, notify = false, refresh = false } = {}) {
  const prev = douyinCloud?.loaded ? douyinCloud : null;
  const prevQr = qr ? null : prev?.qrImage || null;
  const ticket = douyinCloud = {
    ...(prev || {}),
    loading: true,
    loadingQr: qr,
    qrError: qr ? null : prev?.qrError || null,
  };
  if (notify) {
    if (view.tab === 'versions' || view.tab === 'publish') render();
    $('trial')?.syncPanel?.();
  }
  call('douyinCloud', { qr, refresh }, { timeout: 130_000 })
    .catch((error) => ({ state: 'error', message: error.message }))
    .then((value) => {
      if (douyinCloud !== ticket) return;
      douyinCloud = {
        ...value,
        qrImage: value.qrImage || (value.state === 'ready' && value.taskId === prev?.taskId ? prevQr : null),
        loaded: true,
        loading: false,
        loadingQr: false,
      };
      if (view.tab === 'versions' || view.tab === 'publish') render();
      $('trial')?.syncPanel?.();
    });
}

function douyinCloudPanel({ compact = false, inDetail = false } = {}) {
  if (!douyinCloud) loadDouyinCloud();
  const c = douyinCloud || { loading: true };
  if (inDetail && c.loaded && ['no-tool', 'upgrade', 'blocked', 'login'].includes(c.state)) return '';
  const wrap = (body) => compact
    ? el('section', { class: 'inspect-group dy-cloud' },
      el('div', { class: 'trial-row' }, el('h3', {}, '云端进度与真机预览'), el('span', { class: 'grow' }), button(c.loading && !c.loadingQr ? '刷新中…' : '刷新', () => loadDouyinCloud({ notify: true, refresh: true }))),
      ...body)
    : el('section', { class: 'dy-cloud' },
      heading('云端进度与真机预览', button(c.loading && !c.loadingQr ? '刷新中…' : '刷新', () => loadDouyinCloud({ notify: true, refresh: true }))),
      ...body);
  if (!c.loaded && c.loading) return wrap([el('p', { class: 'soft' }, '正在读取抖音小站云端状态…')]);
  if (c.state === 'no-tool') {
    return wrap([
      el('p', { class: 'soft' }, '还没有安装抖音小站官方工具。安装并登录后，可以直接在这里查看云端处理进度、最近上传的作品和抖音 App 真机预览码。'),
      el('div', { class: 'actions' },
        button('一键安装官方工具', () => installPlatformTool('douyin'), { kind: 'primary' }),
        el('a', { class: 'button', href: c.consoleUrl || 'https://creator.douyin.com/doubridge', rel: 'noopener noreferrer' }, '打开抖音小站门户 ↗')),
    ]);
  }
  if (c.state === 'upgrade') {
    return wrap([
      el('p', { class: 'soft' }, c.message || '抖音小站官方工具需要升级或同步组件，升级后可继续检查与上传。'),
      el('div', { class: 'actions' },
        button('一键升级官方工具', () => installPlatformTool('douyin', { upgrade: true }), { kind: 'primary' }),
        el('a', { class: 'button', href: c.consoleUrl || 'https://creator.douyin.com/doubridge', rel: 'noopener noreferrer' }, '打开抖音小站门户 ↗')),
    ]);
  }
  if (c.state === 'blocked') {
    return wrap([
      el('p', { class: 'soft' }, c.message || '当前账号尚未开通抖音小站使用资格（40380）。'),
      el('div', { class: 'actions' },
        c.applyUrl ? el('a', { class: 'button primary', href: c.applyUrl, rel: 'noopener noreferrer' }, '申请抖音小站资格 ↗') : '',
        c.consoleUrl ? el('a', { class: 'button', href: c.consoleUrl, rel: 'noopener noreferrer' }, '打开抖音小站门户 ↗') : ''),
    ]);
  }
  if (c.state === 'login') {
    const dyFlow = loginFlows.get('douyin');
    const dyLoginActive = Boolean(dyFlow && ['starting', 'pending', 'failed', 'blocked'].includes(dyFlow.state));
    return wrap([
      el('p', { class: 'soft' }, '登录抖音小站工具后，可以直接查看云端处理进度、生成抖音 App 真机预览码，或绑定已上传的草稿。'),
      oauthLoginBox({ id: 'douyin', name: '抖音小站' }),
      el('div', { class: 'actions' },
        !dyLoginActive ? button('登录抖音小站', () => beginDirectLogin('douyin'), { kind: 'primary' }) : '',
        c.consoleUrl ? el('a', { class: 'button', href: c.consoleUrl, rel: 'noopener noreferrer' }, '打开抖音小站门户 ↗') : ''),
    ]);
  }
  if (c.state !== 'ready') {
    return wrap([
      el('p', { class: 'soft' }, c.message || '暂时读不到抖音小站云端状态。'),
      el('div', { class: 'actions' }, button('重试', () => loadDouyinCloud({ notify: true }))),
    ]);
  }
  const nodes = [];
  if (c.taskId) {
    const cur = c.current || {};
    const meta = [
      ['任务编号', c.taskId],
      cur.stage ? ['处理进度', cur.stage] : null,
      cur.publishStatus ? ['投稿状态', cur.publishStatus] : null,
      cur.version ? ['当前版本', cur.version] : null,
    ].filter(Boolean);
    const sc = cur.styleChecks;
    const styleLine = sc?.screenshotError ? '首屏截图采集异常，可点「首屏样式复检」续跑审核（无需重传）。'
      : sc?.status === 'pending' ? '首屏样式审核仍在等待中，可点「首屏样式复检」续跑。'
        : sc?.warnings?.length ? `首屏样式提醒：${sc.warnings[0]}` : '';
    nodes.push(el('div', { class: 'dy-cloud-card' },
      el('div', { class: 'dy-cloud-meta' }, ...meta.map(([k, v]) => el('span', {}, `${k}：`, el('b', {}, v)))),
      cur.failReason ? el('p', { class: 'dy-fail' }, `处理失败原因：${cur.failReason}`) : '',
      styleLine ? el('p', { class: sc?.screenshotError ? 'dy-fail' : 'soft' }, styleLine) : '',
      c.statusError ? el('p', { class: 'soft' }, c.statusError) : '',
      el('div', { class: 'actions' },
        button(c.loadingQr ? '正在生成预览码…' : c.qrImage ? '重新生成预览码' : '生成抖音 App 真机预览码', () => loadDouyinCloud({ qr: true, notify: true }), { kind: 'primary' }),
        !cur.published ? button('首屏样式复检', () => attempt(null, async () => {
          const res = await call('douyinStyleCheck', {}, { timeout: 190_000 });
          toast(res?.message || '首屏样式校验已完成。');
          douyinCloud = null;
          loadDouyinCloud({ refresh: true });
        })) : '',
        cur.url ? el('a', { class: 'button', href: cur.url, rel: 'noopener noreferrer' }, '打开作品页 ↗') : ''),
      (c.qrImage || c.qrCode) ? el('div', { class: 'dy-qr-box' },
        c.qrImage ? el('img', { src: c.qrImage, alt: '抖音 App 真机预览二维码' }) : qrCode(c.qrCode),
        el('small', {}, '请打开抖音 App（41.6.0 及以上，需登录同一抖音账号）扫码体验真机画面与安全区')) : '',
      c.qrError ? el('p', { class: 'dy-fail' }, c.qrError) : ''));
  } else {
    nodes.push(el('p', { class: 'soft' }, '当前游戏还没有关联抖音小站任务。上传一次调试包，或从下方云端作品里绑定一个未投稿草稿，就能查看进度并生成真机预览码。'));
    if (c.draftTaskId) {
      nodes.push(el('div', { class: 'actions' }, button(`绑定草稿 ${c.draftTaskId}`, async () => {
        await call('settings', { platform: 'douyin', values: { workId: c.draftTaskId } });
        await load();
        douyinCloud = null;
        loadDouyinCloud({ notify: true });
        toast(`已绑定抖音任务 ${c.draftTaskId}`);
      })));
    }
  }
  if (c.tasks?.length) {
    nodes.push(el('small', { class: 'soft' }, `我的云端作品（最近 ${c.tasks.length} 个）`));
    nodes.push(el('ul', { class: 'dy-task-list' }, ...c.tasks.map((t) => el('li', { class: 'dy-task-item' },
      el('div', {},
        el('b', {}, t.title),
        el('small', {}, [t.id, t.stage, t.publishStatus].filter(Boolean).join(' · '))),
      el('div', { class: 'dy-task-actions' },
        t.id === c.taskId ? el('span', { class: 'tag good' }, '当前任务')
          : !t.published ? button('绑定续传', async () => {
            await call('settings', { platform: 'douyin', values: { workId: t.id } });
            await load();
            douyinCloud = null;
            loadDouyinCloud({ notify: true });
            toast(`已绑定抖音任务 ${t.id}`);
          }) : el('span', { class: 'tag' }, '已投稿'),
        t.url ? el('a', { href: t.url, rel: 'noopener noreferrer' }, '查看 ↗') : '')))));
  } else if (c.listError) {
    nodes.push(el('p', { class: 'soft' }, c.listError));
  }
  return wrap(nodes);
}

function loadBilibiliCloud({ notify = false, refresh = false } = {}) {
  const prev = bilibiliCloud?.loaded ? bilibiliCloud : null;
  const ticket = bilibiliCloud = { ...(prev || {}), loading: true };
  if (notify && (view.tab === 'versions' || view.tab === 'publish')) render();
  call('bilibiliCloud', { refresh }, { timeout: 130_000 })
    .catch((error) => ({ state: 'error', message: error.message }))
    .then((value) => {
      if (bilibiliCloud !== ticket) return;
      bilibiliCloud = { ...value, loaded: true, loading: false };
      if (view.tab === 'versions' || view.tab === 'publish') render();
    });
}

function bilibiliCloudPanel({ inDetail = false } = {}) {
  if (!bilibiliCloud) loadBilibiliCloud();
  const c = bilibiliCloud || { loading: true };
  if (inDetail && c.loaded && ['no-tool', 'blocked', 'login'].includes(c.state)) return '';
  const wrap = (body) => el('section', { class: 'dy-cloud' },
    heading('B 站云端作品与审核回执', button(c.loading ? '刷新中…' : '刷新', () => loadBilibiliCloud({ notify: true, refresh: true }))),
    ...body);
  if (!c.loaded && c.loading) return wrap([el('p', { class: 'soft' }, '正在读取 B 站云端作品与审核状态…')]);
  if (c.state === 'no-tool' || c.state === 'blocked' || c.state === 'login') {
    return wrap([el('p', { class: 'soft' }, c.message || '安装并登录 B 站 Toy 官方工具后，可在这里查看云端作品、审核回执与最新通知。')]);
  }
  if (c.state !== 'ready') {
    return wrap([
      el('p', { class: 'soft' }, c.message || '暂时读不到 B 站云端状态。'),
      el('div', { class: 'actions' }, button('重试', () => loadBilibiliCloud({ notify: true, refresh: true }))),
    ]);
  }
  const nodes = [];
  const rev = Array.isArray(c.reviewInfo) ? c.reviewInfo[0] : c.reviewInfo;
  const cur = c.currentWork || {};
  if (c.workId || rev) {
    const meta = [
      c.workId ? ['作品编号', c.workId] : null,
      cur.status ? ['状态', cur.status] : null,
      rev?.result ? ['审核结果', rev.result] : null,
      rev?.version ? ['当前版本', rev.version] : null,
      c.boundVideos?.length ? ['绑定视频', `${c.boundVideos.length} 个`] : null,
    ].filter(Boolean);
    const rejected = Boolean(rev?.result && /驳回|拒绝|未通过|fail|reject/i.test(rev.result));
    nodes.push(el('div', { class: 'dy-cloud-card' },
      meta.length ? el('div', { class: 'dy-cloud-meta' }, ...meta.map(([k, v]) => el('span', {}, `${k}：`, el('b', {}, v)))) : '',
      rev?.reason ? el('p', { class: rejected ? 'dy-fail' : 'soft' }, `审核回执：${rev.reason}`) : (rev?.text ? el('p', { class: 'soft' }, rev.text) : ''),
      c.boundVideos?.length ? el('div', { class: 'actions' }, ...c.boundVideos.slice(0, 3).map((v) => (v.url ? el('a', { class: 'button', href: v.url, rel: 'noopener noreferrer' }, `${v.bvid || v.title || '绑定视频'} ↗`) : ''))) : '',
      cur.url ? el('div', { class: 'actions' }, el('a', { class: 'button', href: cur.url, rel: 'noopener noreferrer' }, '打开作品页 ↗')) : ''));
  }
  if (c.notifications?.length) {
    nodes.push(el('small', { class: 'soft' }, `最新平台通知（只读，不清空未读 · ${c.notifications.length} 条）`));
    nodes.push(el('ul', { class: 'dy-task-list' }, ...c.notifications.slice(0, 5).map((n) => el('li', { class: 'dy-task-item' },
      el('div', {},
        el('b', {}, n.title || n.category || '平台通知'),
        el('small', {}, [n.content, n.at].filter(Boolean).join(' · ')))))));
  }
  if (c.works?.length) {
    nodes.push(el('small', { class: 'soft' }, `我的云端作品（最近 ${c.works.length} 个）`));
    nodes.push(el('ul', { class: 'dy-task-list' }, ...c.works.slice(0, 10).map((w) => el('li', { class: 'dy-task-item' },
      el('div', {},
        el('b', {}, w.title),
        el('small', {}, [w.id, w.status, w.visibility].filter(Boolean).join(' · '))),
      el('div', { class: 'dy-task-actions' },
        w.id === c.workId ? el('span', { class: 'tag good' }, '当前作品')
          : button('绑定续传', async () => {
            await call('settings', { platform: 'bilibili', values: { workId: w.id } });
            await load();
            bilibiliCloud = null;
            loadBilibiliCloud({ notify: true, refresh: true });
            toast(`已绑定 B 站作品 ${w.id}`);
          }),
        w.url ? el('a', { href: w.url, rel: 'noopener noreferrer' }, '查看 ↗') : '')))));
  } else if (c.listError) {
    nodes.push(el('p', { class: 'soft' }, c.listError));
  }
  return wrap(nodes.length ? nodes : [el('p', { class: 'soft' }, '当前账号下还没有云端 Toy 作品。')]);
}

const pick = async () => { if (await call('pick', {}, { timeout: 600_000 })) await load(); };
const sample = async () => { await call('sample'); await load(); };
const gameTile = (g) => el('button', { class: 'game-tile', onclick: (e) => attempt(e.currentTarget, async () => { await call('switch', { key: g.key }); await load(); }) },
  art(g.thumb, g.title), el('b', {}, g.title), el('small', {}, g.published.length ? el('span', { class: 'marks' }, ...g.published.map(glyph)) : ago(g.openedAt)));

function renderEmpty() {
  const mark = JSON.stringify(state.recent);
  if ($('empty').keyMark === mark) return;
  $('empty').keyMark = mark;
  const platPills = [
    ['taptap', 'TapTap Play'],
    ['bilibili', 'B 站 Toy'],
    ['xiaohongshu', '小红书'],
    ['douyin', '抖音小站'],
    ['itch', 'itch.io'],
  ];
  $('empty').replaceChildren(el('div', { class: 'welcome' }, el('div', {}, el('h1', {}, '一个游戏，五个平台'), el('p', {}, '选一个能在浏览器里打开的游戏文件夹。先试玩和检查，再分别打包、上传，之后回来看玩家数据。'),
    el('div', { class: 'welcome-platforms' }, ...platPills.map(([id, label]) => el('span', { class: 'welcome-plat', 'data-platform': id }, brandLogo(id, 14), el('span', {}, label)))),
    el('div', { class: 'actions' }, button('选择游戏文件夹', pick, { kind: 'primary', image: 'folder' }), button('先玩示例游戏', sample, { image: 'play' }))),
  el('div', { class: 'orbit', 'aria-hidden': 'true' }, svg('svg', { viewBox: '0 0 300 240' }, ...[24, 72, 120, 168, 216].map((y) => svg('path', { d: `M70,120C150,120 150,${y} 236,${y}` })), ...[24, 72, 120, 168, 216].map((y, i) => svg('circle', { r: 3.5, opacity: 0, class: 'mote' }, svg('animateMotion', { dur: '2.6s', begin: `${i * 0.45}s`, repeatCount: 'indefinite', path: `M70,120C150,120 150,${y} 236,${y}` }), svg('animate', { attributeName: 'opacity', values: '0;1;1;0', keyTimes: '0;0.12;0.88;1', dur: '2.6s', begin: `${i * 0.45}s`, repeatCount: 'indefinite' })))),
    el('span', { class: 'orbit-game' }, icon('play')), ...['taptap', 'bilibili', 'xiaohongshu', 'douyin', 'itch'].map(glyph))),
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
  if (d.kind === 'report') return extraKpis(d);
  if (d.metricsAvailable === false) return [el('p', { class: 'soft' }, '当前账号无权查看游玩指标。')];
  if (d.kind === 'bilibili') return toyKpis(d);
  const take = d.totals.impressions && d.totals.took !== null ? d.totals.took / d.totals.impressions : null;
  const back = d.totals.actors && d.totals.back !== null ? d.totals.back / d.totals.actors : null;
  return [gauge('展示', d.totals.impressions, count, null, 1, change(d.current?.impressions, d.previous?.impressions)), gauge('玩家', d.totals.players, count, null, 1, change(d.current?.players, d.previous?.players)),
    gauge('看到后开始玩', take, percent, d.reference.take, 100), gauge('玩多久（中位数）', d.totals.medianPlayerPlay, span, d.reference.play, 1), gauge('再次回来', back, percent, d.reference.back, 100)];
}

const timeline = (items, empty) => (items.length ? el('ul', { class: 'timeline' }, ...items.map((a) => el('li', {}, glyph(a.platform), el('div', {}, el('b', {}, `${a.name}，${a.step}`), el('p', {}, a.message)), el('span', { class: `state ${a.state}` }, STEP_STATE[a.state], el('small', {}, ago(a.at))))))
  : el('p', { class: 'soft' }, empty));

function syncTopPublish(id) {
  const btn = $('send-now');
  if (!btn || !state?.platforms) return;
  const p = id && id !== 'original' && id !== 'compare' ? platformOf(id) : null;
  const label = releaseLabel(p);
  btn.hidden = false;
  if (btn.dataset.label !== label) {
    btn.dataset.label = label;
    btn.replaceChildren(icon('send'), el('span', {}, label));
  }
  btn.title = p ? `${p.name} · ${p.headline}` : '选择要发布的平台';
}

function projectRoute(p){
  const issues=p.audit||p.issues;
  const blockers=issues.filter(i=>i.level==='error').length;
  const warnings=issues.filter(i=>i.level!=='error').length;
  const step=blockers?blockers+' 项需修复':
    p.next?.kind==='login'||p.next?.task==='login'?'登录账号':p.next?.task==='install'?'安装工具':
    p.next?.kind==='cindy'?p.next.label:releaseLabel(p);
  const current=p.stages.findIndex(s=>!s.done);
  const badgeTone=blockers?'poor':p.tone==='done'?'done':warnings?'warn':'';
  const badgeText=blockers?blockers+' 项待修':p.tone==='done'?(p.id==='itch'?'已上传':'已完成'):p.headline;
  const sub=p.account?p.account+(p.build?' · '+sizeText(p.build.bytes):''):p.id==='bilibili'?'Toy 容器 · 4∶3 动态封面':p.id==='xiaohongshu'?'严格离线 CSP · 胶囊与半屏':p.id==='douyin'?'Feed + 详情双场景 · 9∶16 封面':p.id==='itch'?'HTML5 网页试玩 · butler 上传':'开放发布沙盒 · 五屏评审';
  const meta=p.build?sizeText(p.build.bytes)+' · '+ago(p.build.createdAt):p.files?sizeText(p.size)+' · '+p.files+' 个文件':'尚未打包';
  return el('article',{class:'plat-tile','data-platform':p.id},
    el('div',{class:'tile-top'},
      el('div',{class:'tile-brand','data-token':p.id},brandLogo(p.id,24),el('div',{},el('b',{},p.name),el('small',{},sub))),
      el('span',{class:'tile-badge '+badgeTone,title:p.headline},badgeText)),
    el('div',{class:'tile-stepper'},...p.stages.map((s,i)=>el('div',{class:'tile-step '+(s.done?'complete':i===current?'current':'')},el('i'),el('span',{},s.label)))),
    el('div',{class:'tile-foot'},
      el('small',{},meta),
      el('div',{class:'tile-actions'},
        button('试玩主题',async()=>go('play',{variant:p.id})),
        el('button',{class:'tile-cta','aria-haspopup':'dialog',title:p.headline,onclick:()=>attempt(null,()=>$('overview-release').openRelease(p.id,false))},step))));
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
    ['lanes',state.platforms.map(p=>[p.id,p.stages,p.headline,p.tone,p.next,p.audit,p.account,p.build?.bytes]),()=>[
      heading('发布到',button('作品设置与记录',()=>go('publish'),{kind:'link'})),
      el('div',{class:'project-routes matrix-4'},...state.platforms.map(projectRoute))]],
    ['numbers', [insight, dataSource()], () => [heading(`玩家数据，${platformOf(dataSource()).name}`, button('查看全部', async () => go('data'), { kind: 'link' })),
      insight?.state === 'ready' ? el('div', { class: 'gauges' }, ...kpis(insight.data)) : insightGate(true)]],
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
      el('section', { class: `verdict ${verdict?.[1] || ''}` }, el('div', {}, el('h1', {}, verdict ? verdict[0] : platform==='itch' ? (checking?'正在五种屏幕上运行…':'在五种屏幕上跑一遍') : checking ? '正在四种屏幕上运行…' : '在四种屏幕上跑一遍'),
        el('p', { class: 'soft' }, checked ? [...checked.notes, platform==='xiaohongshu'?'请在发布面板核对权限，用「手机试玩」在 iOS 和 Android 复测。':platform==='bilibili'?'请在 B 站 App 预览中核对实际安全区和已授权域名。':platform==='douyin'?'请在抖音小站 CLI 模拟器或抖音 App 扫码复测 Feed、详情页安全区与真机音频。':platform==='itch'?'请在 itch.io 草稿核对浏览器运行文件、手机方向和声音。':platform==='taptap'?'仍需核对 TapTap 官方检查结果和真实试玩链接。':'', checked.unsaved ? '检查的是 Cindy 正在修改、还没保存的版本。' : ''].filter(Boolean).join(' ') : '会检查白屏、报错、画面超出、缺少文件、联网、包体大小和平台规则。')),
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
      channelArt[view.checkVariant]?el('section',{},heading(view.checkVariant==='bilibili'?'Toy 容器验收':view.checkVariant==='douyin'?'抖音小站验收':'小工具验收'),el('p',{class:'soft gap'},view.checkVariant==='bilibili'?'分别测试普通、沉浸和视频半屏。沉浸模式默认隐藏评论栏。请在 App 核对顶部工具栏和底部安全区。':view.checkVariant==='douyin'?'分别验证 Feed 推荐流与详情页双场景，核对顶部/底部/右侧 ≥ 44pt 安全区避让与离线零外链，再扫码真机复测。':'用「手机试玩」扫码验证权限、离线资源与宿主按钮。'),channelLinks(view.checkVariant)):'',
      el('section', {}, heading((pack?.name||'原版')+' · 最大的文件'), bars(largest.map((f) => ({ name: f.file||f.rel, value: f.bytes, text: sizeText(f.bytes), tip: [`占整个包的 ${percent(f.bytes / (pack?.size||state.game.pack.total))}`] }))))),
      view.checkVariant==='taptap' && quality.report?.shots.length ? el('div', { class: 'shots' }, ...quality.report.shots.map((x) => el('figure', {}, shotImage(x), el('figcaption', {}, x.label)))) : '']],
  ];
}

function publishPage() {
  const current = platformOf(view.platform) || state.platforms.find((p) => p.tone === 'warn') || state.platforms.find((p) => p.next && p.tone === 'ready') || state.platforms[0];
  view.platform = current.id;
  return [
    ['rail', [state.platforms.map((p) => [p.headline, p.tone]), current.id, state.checking], () => el('div', { class: 'rail', role: 'tablist' }, ...state.platforms.map((p) => el('button', { role: 'tab', 'aria-selected': String(p.id === current.id), onclick: () => { view.platform = p.id; render(); } }, glyph(p.id), el('span', {}, el('b', {}, p.name), el('small', {}, p.headline)), el('i', { class: `lamp ${p.tone}` }))))],
    ['detail', [current, state.game.key, state.game.thumb, current.id === 'douyin' ? douyinCloud : current.id === 'bilibili' ? bilibiliCloud : null], () => current.id==='taptap'?playDetail(current):platformDetail(current)],
    ['refresh', state.checking, () => button(state.checking ? '正在刷新登录和作品状态' : '刷新登录和作品状态', () => load(true), { kind: 'link', image: 'reload' })],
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
    ...(view.versionPlatform === 'douyin' ? [['douyin-cloud', douyinCloud, () => [douyinCloudPanel()]]] : []),
    ...(view.versionPlatform === 'bilibili' ? [['bili-cloud', bilibiliCloud, () => [bilibiliCloudPanel()]]] : []),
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
  const act = (label, work, kind = 'primary', hint = '') => button(label, () => run(work, hint), { kind });
  const n = p.next;
  const id = p.id;
  const upload = (step) => () => call('publish', { platform: id, step, gameKey, openBrowser: true }, { timeout: 180_000 });
  const out = [];
  const linked = new Set();
  const addLink = (url, label, primary = false) => {
    if (!url || linked.has(url)) return;
    linked.add(url);
    out.push(el('a', { class: primary ? 'button primary' : 'button', href: url, rel: 'noopener noreferrer' }, label));
  };
  const loginFlow = loginFlows.get(id);
  const loginActive = Boolean(loginFlow && ['starting', 'pending', 'failed', 'blocked'].includes(loginFlow.state));
  const loginBlockedExport = loginFlow?.state === 'blocked' && (id === 'bilibili' || id === 'douyin');
  if (loginFlow?.state === 'blocked' && loginFlow.applyUrl) linked.add(loginFlow.applyUrl);
  if (n?.kind === 'red') out.push(button(n.label,()=>openRedPublish(gameKey),{kind:'primary'}));
  if (id==='xiaohongshu' && p.agentManagement==='on' && p.tone!=='busy') out.push(act('关闭项目管理',()=>call('redDisable',{gameKey}),''));
  if (n?.kind === 'install') out.push(act(n.label, () => installPlatformTool(id), 'primary', 'install'));
  if (n?.kind === 'upgrade') out.push(act(n.label, () => installPlatformTool(id, { upgrade: true }), 'primary', 'upgrade'));
  if (n?.kind === 'login' && !loginActive) out.push(button(n.label, () => beginDirectLogin(id), { kind: 'primary' }));
  if (n?.kind === 'cindy') out.push(button(n.label, () => askCindy(id, n.task, n.task === 'fix' ? p.issues : undefined), { kind: 'primary' }));
  if (n?.kind === 'build') out.push(act(n.label, () => call('build', { platform: id, gameKey }, { timeout: 150_000 }), 'primary', 'build'));
  if (n?.kind === 'export') out.push(act(n.label, () => call('export', { platform: id, gameKey, ...(p.digest ? { digest: p.digest } : {}) }), 'primary', 'export'));
  if (n?.kind === 'reveal') {
    if (p.url) addLink(p.url, '打开平台后台上传 ↗', true);
    out.push(act(n.label, () => call('reveal', { platform: id }), ''));
  }
  if (n?.kind === 'action') out.push(act(n.label, upload(n.step), 'primary', 'action'));
  if (n?.kind === 'follow') out.push(act(n.label, () => call('follow', { platform: id }, { timeout: 90_000 }), 'primary', 'follow'));
  if (n?.kind === 'refresh') out.push(button(n.label, () => load(true), { kind: 'primary' }));
  if (n?.kind === 'link') addLink(n.url, `${n.label} ↗`, true);
  if (n?.kind === 'unknown') {
    if (p.consoleUrl) addLink(p.consoleUrl, '打开平台后台 ↗', true);
    out.push(act('后台有，已成功', () => call('resolve', { platform: id, succeeded: true }), ''), act('后台没有', () => call('resolve', { platform: id, succeeded: false }), ''));
  }
  if (p.alternate?.kind === 'login' && !loginActive) out.push(button(p.alternate.label, () => beginDirectLogin(id), ''));
  else if (p.alternate?.kind === 'install') out.push(act(p.alternate.label, () => installPlatformTool(id), '', 'install'));
  else if (p.alternate?.kind === 'upgrade') out.push(act(p.alternate.label, () => installPlatformTool(id, { upgrade: true }), '', 'upgrade'));
  else if (p.alternate?.kind === 'build') out.push(act(p.alternate.label, () => call('build', { platform: id, gameKey }, { timeout: 150_000 }), '', 'build'));
  else if (p.alternate?.kind === 'cindy') out.push(button(p.alternate.label, () => askCindy(id, p.alternate.task, p.alternate.task === 'fix' ? p.issues : undefined), ''));
  else if (p.alternate?.kind==='export' && !loginBlockedExport) out.push(act('导出 ZIP',async()=>{if(id==='xiaohongshu')await call('build',{platform:id,gameKey},{timeout:150000});return call('export',{platform:id,gameKey,...(p.digest?{digest:p.digest}:{})});},'','export'));
  else if (p.alternate && p.alternate.kind !== 'export' && p.alternate.kind !== 'login') out.push(act(p.alternate.label, upload(p.alternate.step), '', 'action'));
  if (p.applyLink?.url) addLink(p.applyLink.url, `${p.applyLink.label || '申请资格'} ↗`, false);
  if (p.url && !linked.has(p.url)) {
    linked.add(p.url);
    out[n?.kind === 'action' ? 'unshift' : 'push'](el('a', { class: 'button', href: p.url, rel: 'noopener noreferrer' }, p.tone === 'done' ? '打开 ↗' : '打开预览 ↗'));
  }
  if (p.consoleUrl && (p.needsTool || n?.kind === 'install' || n?.kind === 'upgrade' || n?.kind === 'export' || n?.kind === 'login' || n?.kind === 'link' || p.applyLink)) {
    addLink(p.consoleUrl, '打开平台后台 ↗', false);
  }
  return out;
}

async function openPlayStudio(wall=false) {
  try { await call('playStudio',{gameKey:state.game.key,wall}); }
  finally { await load(); }
}
async function savePlayStudio(){
  await call('saveStudio',{gameKey:state.game.key});
  await load();
}
function platformDetail(p) {
  const fold = (id, title, ...content) => el('details', { 'data-id': `${p.id}-${id}` }, el('summary', {}, title), ...content);
  const field = (f) => {
    const input = f.type === 'select' ? el('select', {}, ...f.options.map((o) => el('option', { value: o.value }, o.label))) : el('input', { type: 'text', maxlength: f.max });
    input.value = f.value;
    input.addEventListener('change', () => attempt(null, async () => {
      await call('settings', { platform: p.id, values: { [f.key]: input.value } });
      input.blur();
      await load();
      if (p.id === 'douyin' && (f.key === 'workId' || f.key === 'target')) { douyinCloud = null; loadDouyinCloud(); }
      if (p.id === 'bilibili' && f.key === 'workId') { bilibiliCloud = null; loadBilibiliCloud(); }
    }));
    return el('label', {}, f.label, input, f.key === 'workId' ? el('small', {}, p.id === 'douyin' ? '填上未投稿任务的编号后，上传会直接更新该草稿；已投稿的作品不能覆盖更新。' : '填上以后，发布会更新那个作品，也能在这里看它的数据。') : '');
  };
  const hint = p.next?.kind !== 'action' ? '' : p.id === 'taptap' ? 'TapTap Play 没有草稿，发布后所有人都能玩到。' : p.id === 'douyin' && p.next?.step === 'publish' ? '抖音小站每个作品只能投稿一次，投稿后不能再覆盖更新。' : '';
  const loginFlow = loginFlows.get(p.id);
  const accountText = p.account || (p.applyLink || loginFlow?.state === 'blocked' ? '已登录（未开通资格）' : (p.id === 'xiaohongshu' || p.id === 'douyin' || p.id === 'itch' || p.id === 'bilibili') ? (p.needsTool ? '未安装工具（可导出压缩包）' : '未登录（可导出压缩包）') : '未登录');
  const canLogout = Boolean(p.account && ['bilibili', 'douyin'].includes(p.id));
  const accountNode = canLogout
    ? el('span', { class: 'inline-fact' }, accountText, ' ', button('退出登录', async () => {
      await call('logout', { platform: p.id }, { timeout: 45_000 });
      if (p.id === 'douyin') douyinCloud = null;
      if (p.id === 'bilibili') bilibiliCloud = null;
      toast(`已退出${p.name}登录`);
      await load(true);
    }, { kind: 'link' }))
    : accountText;
  const dyTargetLabel = p.id === 'douyin' ? ({ pc: 'PC 端（横屏）', both: '移动 + PC 双端' }[p.target] || '移动端（竖屏）') : null;
  const facts = [
    ['账号', accountNode],
    ...(dyTargetLabel ? [['发布端型', dyTargetLabel]] : []),
    ['平台版本', p.files ? sizeText(p.size) : '还没有'],
    ['安装包', p.build ? `${sizeText(p.build.bytes)}，${ago(p.build.createdAt)}` : '还没打包'],
    ...(p.id === 'bilibili' || p.id === 'douyin' || (p.id === 'taptap' && p.workId) ? [[p.id === 'douyin' ? '任务编号' : '作品编号', p.workId || '首次上传后生成']] : []),
  ];
  const headline = loginFlow?.state === 'blocked' ? '账号还没开通' : p.headline;
  const detailText = loginFlow?.state === 'blocked' || loginFlow?.state === 'pending' ? '' : p.detail;
  return el('article', { class: 'detail' },
    el('header', {}, channelArt[p.id]?channelCover(p.id,state.game):overviewCover(state.game,'medium'), el('div', {}, el('span', { class: 'detail-name' }, glyph(p.id), p.name), el('h1', {}, headline), detailText ? el('p', { class: 'soft' }, detailText) : '')),
    lane(p),
    p.id==='taptap' ? el('section',{class:'play-studio-entry'},
      el('strong',{},'Play Studio'),
      el('p',{class:'soft'},p.studioEditing?'正在编辑独立副本。完成后回到这里保存，再打包发布。':'用独立副本多屏试玩、检查封面和查看自检报告。'),
      el('div',{class:'actions'},
        button(p.studioEditing?'继续编辑':'打开 Play Studio',()=>openPlayStudio(),{image:'play'}),
        button('多屏对照',()=>openPlayStudio(true)),
        p.studioEditing?button('保存 Play 版本',savePlayStudio,{kind:'primary'}):'')):'',
    oauthLoginBox(p),
    el('div', { class: 'actions' }, ...platformActions(p),
      channelArt[p.id] && !p.issues.some((i) => i.level === 'error') ? button(`让 Cindy 适配${p.name}`, () => askCindy(p.id, 'adapt', p.audit || p.issues)) : '',
      button('试玩这一版', async () => go('play', { variant: p.id }), { image: 'play' }),channelArt[p.id]?button('编辑发布素材',()=>{
      lastPaneByPlatform.set(p.id,p.id==='bilibili'?'动态':p.id==='douyin'?'小站':'笔记');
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
    p.id === 'douyin' ? douyinCloudPanel({ inDetail: true }) : p.id === 'bilibili' ? bilibiliCloudPanel({ inDetail: true }) : '',
    p.fields.length ? fold('fields', '作品设置', el('div', { class: 'fields' }, ...p.fields.map(field))) : '',
    p.history.length ? fold('history', '发布记录', timeline(p.history.map((h) => ({ ...h, platform: p.id, name: p.name })), '')) : '');
}

function insightGate(compact) {
  const s = insight?.state;
  const source = dataSource();
  const { name } = platformOf(source);
  if (s === 'external' || s === 'blocked' || s === 'unavailable' || (usesReport(source) && s === 'error')) {
    const p = platformOf(source);
    return el('section', { class: 'gate' }, el('div', {},
      el('b', {}, insight.message || '暂时没有数据。'),
      s === 'external' ? el('p', { class: 'soft' }, '可从创作后台整理日报，导入后在这里查看趋势和明细。') : ''),
      el('div', { class: 'actions' },
        source === 'douyin' ? button('查看云端进度与真机码', () => go('versions', { versionPlatform: 'douyin' })) : '',
        source === 'xiaohongshu' ? button('查看发布进度', () => go('publish', { platform: source })) : '',
        p.consoleUrl ? el('a', { class: 'button', href: p.consoleUrl, rel: 'noopener noreferrer' }, '打开创作后台 ↗') : ''));
  }
  if (s === 'unpublished') return el('section', { class: 'gate' },
    el('div', {}, el('b', {}, '当前项目还没有关联线上作品'), el('p', { class: 'soft' }, '已有作品可以直接选择，无需重新发布。')),
    button('去发布', () => go('publish', { platform: source })));
  const gateLoginFlow = s === 'login' ? loginFlows.get(source) : null;
  const gateLoginActive = Boolean(gateLoginFlow && ['starting', 'pending', 'failed', 'blocked'].includes(gateLoginFlow.state));
  const show = { loading: ['正在读取数据…', ''], install: [`装好 ${name} 官方工具后就能看数据`, ['一键安装官方工具', 'direct-install']], login: [`登录 ${name} 后就能看数据`, [`登录 ${name}`, 'direct-login']], error: [insight?.message || '没有取到数据', null] }[s] || ['正在读取数据…', ''];
  const hideAction = show[1]?.[1] === 'direct-login' && gateLoginActive;
  return el('section', { class: `gate ${compact ? 'compact' : ''}` }, el('div', {}, el('b', {}, show[0]), compact ? '' : el('p', { class: 'soft' }, source === 'bilibili' ? '包括每天的访问次数、访问人数、次日留存，以及点赞、收藏、评论和分享。' : '包括展示和游玩漏斗、时长、回访、加载速度、真机帧率、来源、语言、报错和玩家评论。'), s === 'login' ? oauthLoginBox({ id: source, name }) : ''),
    show[1] && !hideAction ? el('div', { class: 'actions' },
      button(show[1][0], () => show[1][1] === 'direct-login' ? beginDirectLogin(source) : installPlatformTool(source), { kind: 'primary' })) : '');
}

const languageNames = new Intl.DisplayNames(['zh-CN'], { type: 'language', fallback: 'code' });
const language = (code) => { try { return languageNames.of(code); } catch { return code; } };

function toyKpis(d) {
  return [gauge('访问次数', d.views, count), gauge('平均每天访问人数', d.dailyVisitors, dailyMean), gauge('次日留存', d.nextDay, (v) => percent(v, 1)),
    ...(d.social ? [gauge('点赞', d.social.likes, count), gauge('收藏', d.social.favorites, count)] : [])];
}

function toyDashboard(d) {
  const next = (r) => (r.returned === null || !r.visitors ? '未结算' : percent(r.returned / r.visitors, 1));
  const chart = (title, key) => el('section', {}, heading(title), columns(d.rows.filter(r => r[key] !== null).map((r) => ({ name: r.label.replace(/^\d{4}-/, ''), value: r[key] || 0, tip: [`访问 ${count(r.views)} 次`, `${count(r.visitors)} 人`, `次日留存 ${next(r)}`] })), { height: 200, width: 460 }));
  return [
    el('div', { class: 'gauges large' }, ...toyKpis(d)),
    el('p', { class: 'soft gap' }, '数据截至昨天。次日留存晚 2 天结算。访问人数按天去重，所以不跨天相加。'),
    d.rows.length ? el('div', { class: 'split' }, d.rows.some(r => r.views !== null) ? chart('每天访问次数', 'views') : '', d.rows.some(r => r.visitors !== null) ? chart('每天访问人数', 'visitors') : '') : el('p', { class: 'soft' }, '这段时间还没有访问记录。'),
    d.social ? el('section', {}, heading('互动累计'), el('div', { class: 'scores' }, ...[['点赞', d.social.likes], ['收藏', d.social.favorites], ['评论', d.social.comments], ['分享', d.social.shares]].map(([k, v]) => el('div', {}, num(v, count), el('span', {}, k))))) : '',
    d.rows.length ? el('section', {}, heading('每日明细'), table(['日期', '访问次数', '访问人数', '次日留存'], [...d.rows].reverse().map((r) => [r.label, count(r.views), count(r.visitors), next(r)]))) : '',
  ];
}

function dashboard(d) {
  const t = d.totals;
  const section = (title, ...body) => el('section', {}, heading(title), ...body);
  const none = (text) => el('p', { class: 'soft' }, text);
  const comments = el('section', {}, heading('最新评论', d.comments.length ? button('让 Cindy 整理', () => askCindy('taptap', 'comments', null, { workId: d.workId, days: d.days })) : ''), d.comments.length ? el('ul', { class: 'comments' }, ...d.comments.map((c) => el('li', {}, el('div', {}, el('b', {}, c.name || '玩家'), el('small', {}, ago(c.at))), el('p', {}, c.body), el('small', {}, `${count(c.likes)} 个赞${c.replies ? `，${c.replies} 条回复` : ''}`)))) : none(d.commentsAvailable ? '还没有评论。' : '当前登录没有读取评论的权限。'));
  if (d.metricsAvailable === false) return [
    el('p', { class: 'notice' }, '当前账号无权查看游玩指标。'), comments,
  ];
  const fps = d.frames?.buckets || [];
  const metrics = [['impressions', '展示'], ['players', '玩家'], ['takeovers', '开始玩']].filter(([key]) => d.series?.some(r => r[key] != null));
  const metric = metrics.some(([key]) => key === view.metric) ? view.metric : metrics[0]?.[0];
  return [
    el('div', { class: 'gauges large' }, ...kpis(d)),
    metric ? el('section', {}, heading('趋势', segmented(metrics, metric, (v) => { view.metric = v; render(); }, '指标')), columns(d.series.filter(r => r[metric] != null).map((r) => ({ name: r.label, value: r[metric], tip: [`展示 ${count(r.impressions)}`, `玩家 ${count(r.players)}`, `开始玩 ${count(r.takeovers)}`] })), { height: 190 }),
      el('details', { 'data-id': 'series' }, el('summary', {}, '看表格'), table(['时间', '展示', '玩家', '开始玩'], d.series.map((r) => [r.label, count(r.impressions), count(r.players), count(r.takeovers)])))) : '',
    section('从看到到开始玩', flow([['看到游戏', t.impressions], ['没有划走', t.skips === null || t.impressions === null ? null : t.impressions - t.skips], ['开始玩', t.took]])),
    section('玩了多久', flow([['玩家', t.players], ['玩满 8 秒', t.effectivePlayers], ['玩满 20 秒', t.deepPlayers], ['玩满 2 分钟', t.longPlayers], ['玩满 10 分钟', t.heavyPlayers]])),
    el('div', { class: 'split' },
      section('会不会回来', d.retention.repeatBase || d.retention.d1Base ? bars([['重复玩', d.retention.repeat, d.retention.repeatBase], ['第二天回来', d.retention.d1, d.retention.d1Base], ['7 天内回来', d.retention.week, d.retention.weekBase]].filter((r) => r[1] !== null).map(([name, v, base]) => ({ name, value: v, text: percent(v), tip: [`样本 ${count(base)}`] })), { max: 1 }) : none('样本还不够。')),
      section('互动', el('div', { class: 'scores' }, ...[['点赞', t.likes], ['收藏', t.bookmarks], ['评论', t.comments], ['现在在线', d.online]].map(([k, v]) => el('div', {}, num(v, count), el('span', {}, k)))))),
    el('div', { class: 'split' }, section('玩家从哪来', d.sources.length ? bars(d.sources.map((s) => ({ name: s.name, value: s.views, text: count(s.views), note: `${percent(s.take)} 开始玩` }))) : none('还没有来源记录。')),
      section('玩家语言', d.languages.length ? bars(d.languages.map((l) => ({ name: language(l.name), value: l.players, text: `${count(l.players)} 人` }))) : none('还没有语言记录。'), d.missingLanguages.length ? el('p', { class: 'soft gap' }, `还没翻译：${d.missingLanguages.map(language).join('、')}`) : '')),
    el('div', { class: 'split' }, section('真机帧率', d.frames ? columns(['低于 20', '20 到 28', '28 到 45', '45 到 55', '55 以上'].map((name, i) => ({ name, value: fps[i], tip: [percent(fps[i] / d.frames.samples, 1), `${count(fps[i])} 个样本`] })), { height: 200, width: 460 }) : none('还没有真机样本。')),
      section('加载和稳定', el('dl', { class: 'facts' }, ...[['一半玩家在', t.loadP50Ms], ['九成玩家在', t.loadP90Ms]].map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, v === null ? '暂无' : `${msText(v)}内打开`))), el('div', {}, el('dt', {}, '没等加载完就走'), el('dd', {}, percent(t.impressions && t.preReadySkips !== null ? t.preReadySkips / t.impressions : null, 1))), el('div', {}, el('dt', {}, '加载失败'), el('dd', {}, percent(t.impressions && t.fails !== null ? t.fails / t.impressions : null, 1)))),
        d.smoothness.early && d.smoothness.late ? el('p', { class: 'soft gap' }, `低于 28 帧的比例：刚开始 ${percent(d.smoothness.early.slow, 1)}，玩 10 分钟后 ${percent(d.smoothness.late.slow, 1)}。`) : '')),
    d.platforms.length || d.smoothness.devices.length ? section('不同设备', d.platforms.length ? table(['设备', '展示', '开始玩', '时长中位数', '平均加载', '失败'], d.platforms.map((p) => [p.id === 'mobile' ? '手机' : '电脑', count(p.views), percent(p.take), span(p.play), msText(p.load), percent(p.fail, 1)])) : '',
      d.smoothness.devices.length ? table(['系统或机型', '样本', '低于 28 帧', '卡住超过半秒'], d.smoothness.devices.map((x) => [x.name, count(x.samples), percent(x.slow, 1), percent(x.stall, 1)])) : '') : '',
    ...playBreakdowns(d),
    d.levels.length ? section('关卡', table(['关卡', '进入', '通关率', '一次通过', '用时中位数'], d.levels.map((l) => [`第 ${l.level} 关`, count(l.entrants), percent(l.clear), percent(l.first), span(l.seconds)]))) : '',
    d.diagnostics.length ? section('玩家遇到的报错', table(['次数', '内容', '位置'], d.diagnostics.map((x) => [count(x.count), x.error || x.kind, `${x.file}${x.line ? `:${x.line}` : ''}`]))) : '',
    comments,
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
addEventListener('resize', () => {
  syncViewSlider();
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (state?.game) render(); }, 200);
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
call('appContext', {}).then((ctx) => {
  if (ctx?.theme === 'dark' || ctx?.theme === 'light') {
    hostTheme = ctx.theme;
    if (themePref === 'auto') darkness();
  }
  if (ctx?.locale) window.GP_I18N?.setHostLocale(ctx.locale);
  syncLocaleButtons();
  syncThemeToggle();
}, () => {});
darkness();
load().then(()=>channel.postMessage({type:'trialReady',session,gameKey:state?.game?.key}));
