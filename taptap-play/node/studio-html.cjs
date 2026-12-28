'use strict';

// TapTap Play Studio：专为 Cindy 右侧栏设计的本地多分辨率试玩 + Play 虚拟组件测试工作台。
// 视觉基调：开发者工具（中性灰阶、1px 分隔线、单一强调色、等宽数字、线性图标），不用大色块和发光。

const ICON_PATHS = {
  logo: '<rect x="2" y="2" width="20" height="20" rx="6" fill="currentColor" stroke="none"/><path d="M10 8.2v7.6l6-3.8z" fill="var(--bg)" stroke="none"/>',
  phone: '<rect x="7" y="2.5" width="10" height="19" rx="2.2"/><path d="M11 18.5h2"/>',
  grid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
  safe: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16"/><rect x="8" y="8" width="8" height="8" rx="1" stroke-dasharray="2 2"/>',
  rail: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><circle cx="16" cy="10" r=".9" fill="currentColor"/><circle cx="16" cy="13.5" r=".9" fill="currentColor"/><circle cx="16" cy="17" r=".9" fill="currentColor"/>',
  panel: '<rect x="3.5" y="3.5" width="17" height="17" rx="2.5"/><path d="M14.5 3.5v17"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  play: '<path d="M7.5 5.2v13.6a.6.6 0 0 0 .9.5l10.6-6.8a.6.6 0 0 0 0-1L8.4 4.7a.6.6 0 0 0-.9.5z" fill="currentColor" stroke="none"/>',
  bot: '<rect x="4.5" y="8" width="15" height="11.5" rx="2.5"/><path d="M12 4.5V8M9.5 13v1.5M14.5 13v1.5"/>',
  restart: '<path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5"/><path d="M3.5 4v4.5H8"/>',
  reload: '<path d="M20.5 11A8.5 8.5 0 0 0 5.6 6.4L3.5 8.5"/><path d="M3.5 4v4.5H8"/><path d="M3.5 13a8.5 8.5 0 0 0 14.9 4.6l2.1-2.1"/><path d="M20.5 20v-4.5H16"/>',
  vol: '<path d="M11 5.5 6.5 9H3.5v6h3l4.5 3.5z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6M18.5 6.5a8.5 8.5 0 0 1 0 11"/>',
  mute: '<path d="M11 5.5 6.5 9H3.5v6h3l4.5 3.5z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  trophy: '<path d="M8 20.5h8M12 16.5v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5.5h2.5v1.5a3 3 0 0 1-3 3M7 5.5H4.5v1.5a3 3 0 0 0 3 3"/>',
  copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2"/><path d="M15.5 8.5V5a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.5 5v9A1.5 1.5 0 0 0 5 15.5h3.5"/>',
  expand: '<path d="M14.5 3.5h6v6M9.5 20.5h-6v-6M20.5 3.5l-6.5 6.5M3.5 20.5l6.5-6.5"/>',
  x: '<path d="M17 7 7 17M7 7l10 10"/>',
  back: '<path d="m14.5 5-7 7 7 7"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7v5l3.5 2"/>',
  me: '<circle cx="12" cy="8.5" r="4"/><path d="M4.5 20c.8-4 3.8-6 7.5-6s6.7 2 7.5 6"/>',
  follow: '<circle cx="10" cy="8.5" r="4"/><path d="M3 20c.7-4 3.5-6 7-6 1.5 0 2.8.3 4 1M18.5 14v6M15.5 17h6"/>',
  heart: '<path d="M12 20 4.6 12.6a4.7 4.7 0 0 1 6.7-6.6l.7.7.7-.7a4.7 4.7 0 0 1 6.7 6.6z"/>',
  comment: '<path d="M20.5 11.5a8 8 0 0 1-11.8 7L4 20l1.5-4.5A8 8 0 1 1 20.5 11.5z"/>',
  bookmark: '<path d="M6.5 4h11v16L12 16l-5.5 4z"/>',
  share: '<path d="M12 15V3.5M7.5 7.5 12 3.5l4.5 4M5.5 12v8h13v-8"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
};

function icon(name, size = 15) {
  return `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
}

const { translateStudio } = require('./studio-i18n.cjs');
const { REMOTE_WALL_VIEWPORTS } = require('./remote-wall.cjs');
const { STUDIO_DEVICES, SAVE_MAX_BYTES } = require('./policy.cjs');

// Device labels and layout belong to Studio. Local and remote previews share the same review sizes.
// A Duo also has the system bar beside the page, which holds the App's buttons.
const strip = preset => STUDIO_DEVICES[preset]?.strip || 0;
const wall = REMOTE_WALL_VIEWPORTS.map(({ zh, en, ...v }) => ({ ...v, label: zh, strip: strip(v.preset) }));
const named = { iphone: 'iPhone', 'iphone-land': '手机横放', ...Object.fromEntries(wall.filter(v => v.preset !== 'iphone').map(v => [v.preset, v.label])),
  'duo-closed': 'iPhone Duo 合上', 'duo-open': 'iPhone Duo 展开', 'duo-land': 'iPhone Duo 横放', 'ipad-p': 'iPad 竖', 'ipad-l': 'iPad 横', desktop: '桌面' };
const presets = Object.entries(STUDIO_DEVICES).map(([preset, { size: [w, h] }]) => ({ preset, label: named[preset] || preset, w, h, strip: strip(preset) }));
// The game asks for sound and full screen through the App's page.
const FRAME_ALLOW = 'autoplay; fullscreen; gamepad; clipboard-write; accelerometer; gyroscope';
const dimensions = v => `${v.w}×${v.h}`;

function renderStudioWorkbenchHtml({ ui, gameKey = '', studioToken = '', feedOrigin = '', mockOrigin = '' } = {}) {
  const html = renderZh({ gameKey, studioToken, feedOrigin, mockOrigin }).replace("const UI_LANG = 'zh';", ui === 'en' ? "const UI_LANG = 'en';" : "const UI_LANG = 'zh';");
  return ui === 'en' ? translateStudio(html) : html;
}

function renderZh({ gameKey, studioToken, feedOrigin, mockOrigin }) {
  const clientIcons = JSON.stringify({ vol: icon('vol'), mute: icon('mute'), copy: icon('copy'), check: icon('check'), expand: icon('expand', 13), x: icon('x', 13), ...Object.fromEntries(['back', 'x', 'grid', 'clock', 'vol', 'mute', 'me', 'follow', 'heart', 'comment', 'bookmark', 'share', 'chevron'].map(name => ['bar-' + name, icon(name, 20)])) }).replace(/</g, '\\u003c');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>TapTap Play Studio</title>
<style>
  :root{
    color-scheme:dark;
    --bg:#0b0b0d;--panel:#111113;--raise:#18181b;--hover:#1f1f23;--well:#08080a;
    --line:rgba(255,255,255,.07);--line2:rgba(255,255,255,.12);--line3:rgba(255,255,255,.2);
    --fg:#ededef;--fg2:#a1a1aa;--fg3:#6b6b74;
    --accent:#2ec4b6;--accent-soft:rgba(46,196,182,.14);--violet:#a78bfa;
    --ok:#3fb950;--warn:#d29922;--bad:#f85149;
    --mono:"SF Mono",ui-monospace,"JetBrains Mono",Menlo,Consolas,monospace;
    --dot:rgba(255,255,255,.055);
    --shadow:0 0 0 1px rgba(0,0,0,.5),0 24px 48px -12px rgba(0,0,0,.65);
  }
  @media (prefers-color-scheme: light){
    :root{
      color-scheme:light;
      --bg:#f7f7f8;--panel:#ffffff;--raise:#f2f2f4;--hover:#ebebee;--well:#eeeef1;
      --line:rgba(0,0,0,.07);--line2:rgba(0,0,0,.12);--line3:rgba(0,0,0,.22);
      --fg:#18181b;--fg2:#52525b;--fg3:#8e8e96;
      --accent:#0f9f94;--accent-soft:rgba(15,159,148,.1);--violet:#7c3aed;
      --ok:#1a7f37;--warn:#9a6700;--bad:#cf222e;
      --dot:rgba(0,0,0,.07);
      --shadow:0 0 0 1px rgba(0,0,0,.08),0 18px 40px -14px rgba(0,0,0,.28);
    }
  }
  *{box-sizing:border-box}
  [hidden]{display:none !important;}
  html,body{margin:0;height:100%;overflow:hidden;background:var(--bg);color:var(--fg);font:12px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;font-feature-settings:"tnum" 1;}
  body{display:flex;flex-direction:column;}
  button,select,input,textarea{font:inherit;color:inherit;}
  button{cursor:pointer;}
  :focus-visible{outline:2px solid var(--accent);outline-offset:1px;}
  .i{display:block;flex:none;}
  code,.mono{font-family:var(--mono);font-size:11px;}
  ::-webkit-scrollbar{width:8px;height:8px;}
  ::-webkit-scrollbar-thumb{background:var(--line2);border-radius:8px;border:2px solid transparent;background-clip:padding-box;}
  ::-webkit-scrollbar-track{background:transparent;}

  /* ── 工具栏 ─────────────────────────────── */
  .toolbar{flex:none;height:44px;display:flex;align-items:center;gap:10px;padding:0 10px 0 12px;background:var(--panel);border-bottom:1px solid var(--line);}
  .tb-left{display:flex;align-items:center;gap:8px;min-width:0;flex:1;overflow:hidden;}
  .tb-right{display:flex;align-items:center;gap:2px;flex:none;}
  .logo{color:var(--accent);display:flex;}
  .brand{font-weight:600;font-size:12.5px;letter-spacing:-.01em;white-space:nowrap;}
  .crumb-sep{color:var(--fg3);}
  .crumb{color:var(--fg2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;max-width:180px;}
  .vsep{width:1px;height:18px;background:var(--line2);margin:0 6px;flex:none;}

  .seg{display:inline-flex;align-items:center;gap:1px;padding:2px;border-radius:7px;background:var(--well);box-shadow:inset 0 0 0 1px var(--line);flex:none;}
  .seg button{height:24px;display:inline-flex;align-items:center;gap:6px;border:0;background:transparent;color:var(--fg3);padding:0 9px;border-radius:5px;font-size:11.5px;font-weight:500;white-space:nowrap;}
  .seg.icon button{width:28px;padding:0;justify-content:center;}
  .seg button:hover{color:var(--fg);}
  .seg button.on{background:var(--raise);color:var(--fg);box-shadow:0 0 0 1px var(--line2),0 1px 2px rgba(0,0,0,.25);}
  .vdot{width:6px;height:6px;border-radius:99px;background:var(--fg3);flex:none;}
  .seg button.on .vdot.sbx{background:var(--accent);}
  .seg button.on.sdk .vdot,.seg button.on .vdot.sdk{background:var(--violet);}

  .picker{position:relative;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 6px 0 8px;border-radius:7px;color:var(--fg2);flex:0 1 auto;min-width:0;}
  .picker:hover{background:var(--hover);color:var(--fg);}
  .picker select{min-width:0;max-width:100%;text-overflow:ellipsis;appearance:none;-webkit-appearance:none;border:0;background:transparent;padding:0 16px 0 0;margin:0;font-size:12px;font-weight:500;color:var(--fg);cursor:pointer;outline:none;}
  .picker select option{background:var(--panel);color:var(--fg);}
  .picker .chev{position:absolute;right:6px;pointer-events:none;color:var(--fg3);}

  .ibtn{position:relative;height:28px;min-width:28px;display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:0 6px;border:0;border-radius:6px;background:transparent;color:var(--fg2);font-size:11px;font-weight:600;letter-spacing:.02em;}
  .ibtn:hover{background:var(--hover);color:var(--fg);}
  .ibtn.on{color:var(--fg);background:var(--raise);box-shadow:inset 0 0 0 1px var(--line2);}
  .ibtn.on::after{content:"";position:absolute;left:50%;bottom:3px;width:3px;height:3px;margin-left:-1.5px;border-radius:9px;background:var(--accent);}
  .ibtn.txt{font-family:var(--mono);font-size:10.5px;min-width:34px;}

  @media (max-width:760px){ .brand,.crumb-sep{display:none;} }
  @media (max-width:600px){ .crumb,.tb-left > .vsep{display:none;} .seg.rt button .lbl-long{display:none;} .tb-right > .vsep{margin:0 3px;} }

  /* ── 主布局 ─────────────────────────────── */
  .main{flex:1;min-height:0;display:flex;flex-direction:row;overflow:hidden;}
  @media (max-width:860px){
    .main{flex-direction:column;}
    .drawer{width:100%!important;height:44%;border-left:0!important;border-top:1px solid var(--line);}
  }

  .stage-col{flex:1;min-width:0;min-height:0;display:flex;flex-direction:column;background-color:var(--bg);background-image:radial-gradient(var(--dot) 1px,transparent 1px);background-size:18px 18px;background-position:-9px -9px;}
  .stage-head{flex:none;height:32px;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:0 12px;font-size:11.5px;color:var(--fg3);}
  .env{display:flex;align-items:center;gap:7px;flex:1;min-width:0;white-space:nowrap;}
  .env-t{min-width:0;overflow:hidden;text-overflow:ellipsis;}
  .env .vdot.warn{background:var(--warn);}
  .env b,.env .link,.env .vdot{flex:none;}
  .env b{font-weight:500;color:var(--fg2);}
  .env .vdot.sbx{background:var(--accent);}
  .env .vdot.sdk{background:var(--violet);}
  .link{border:0;background:transparent;padding:2px 4px;border-radius:4px;color:var(--fg2);font-size:11.5px;text-decoration:underline;text-decoration-color:var(--line3);text-underline-offset:3px;}
  .link:hover{color:var(--fg);text-decoration-color:var(--fg2);}
  .dim{flex:none;font-family:var(--mono);font-size:10.5px;color:var(--fg3);white-space:nowrap;}

  .stage-body{flex:1;min-height:0;position:relative;overflow:hidden;display:flex;align-items:center;justify-content:center;padding:4px 16px 8px;}
  .single-wrap{position:relative;width:100%;height:100%;overflow:hidden;}
  .device-frame{position:absolute;left:50%;top:50%;flex:none;background:#000;border-radius:16px;overflow:hidden;box-shadow:var(--shadow);outline:1px solid var(--line2);outline-offset:-1px;transform-origin:center center;transform:translate(-50%,-50%);}
  .device-frame.fit{position:relative;left:auto;top:auto;transform:none;width:100%;height:100%;border-radius:10px;}
  .device-frame iframe{width:100%;height:100%;border:0;display:block;}
  :is(.device-frame,.wall-scaler).strip{display:flex;}
  :is(.device-frame,.wall-scaler).strip iframe{flex:1;min-width:0;}
  .duo-bar{flex:none;width:84px;height:100%;padding:16px 0 14px;display:flex;flex-direction:column;align-items:center;gap:6px;background:#000;color:#fff;font-size:12px;}
  .duo-bar time{font-weight:600;margin-bottom:6px;}
  .duo-bar div{display:flex;flex-direction:column;gap:2px;padding:4px;border-radius:26px;background:#1c1c1f;}
  .duo-bar div + div{margin-top:auto;}
  .duo-bar button{position:relative;width:44px;height:44px;padding:0;border:0;border-radius:22px;background:none;color:inherit;display:grid;place-items:center;cursor:pointer;}
  .duo-bar button:hover{background:#ffffff1a;}
  .duo-bar button:focus-visible{outline:2px solid #fff;outline-offset:-2px;}
  .duo-bar button.on{color:#ff4fa3;}
  .duo-bar button.saved{color:var(--accent);}
  .duo-bar button.on svg,.duo-bar button.saved svg{fill:currentColor;}
  .duo-bar b{width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:#14776f;font-size:12px;}

  /* ── 多分辨率对比墙 ─────────────────────── */
  .wall-grid{width:100%;height:100%;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr));gap:14px 18px;}
  .wall-card.s2{grid-column:span 2;}
  .wall-card.s3{grid-column:span 3;}
  .wall-card{display:flex;flex-direction:column;min-width:0;min-height:0;}
  .wall-head{flex:none;height:24px;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:0 2px;font-size:11.5px;}
  .wall-head b{font-weight:500;color:var(--fg2);}
  .wall-head small{margin-left:6px;color:var(--fg3);font-family:var(--mono);font-size:10.5px;}
  .wall-head .zoom{opacity:0;transition:opacity .12s;}
  .wall-card:hover .wall-head .zoom,.wall-head .zoom:focus-visible{opacity:1;}
  @media (hover:none){ .wall-head .zoom{opacity:1;} }
  .wall-vp{flex:1;min-height:0;position:relative;overflow:hidden;}
  .wall-scaler{position:absolute;left:50%;top:50%;flex:none;transform-origin:center center;background:#000;box-shadow:var(--shadow);border-radius:12px;overflow:hidden;}
  .wall-scaler iframe{width:100%;height:100%;border:0;display:block;}

  /* ── 底部操作坞 ─────────────────────────── */
  .dock-wrap{flex:none;display:flex;justify-content:center;padding:4px 12px 12px;}
  .dock{display:inline-flex;align-items:center;gap:2px;padding:3px;border-radius:10px;background:var(--panel);box-shadow:0 0 0 1px var(--line2),0 8px 24px -8px rgba(0,0,0,.5);max-width:100%;overflow-x:auto;scrollbar-width:none;}
  .dock::-webkit-scrollbar{display:none;}
  .qbtn{height:28px;display:inline-flex;align-items:center;gap:6px;padding:0 10px;border:0;border-radius:7px;background:transparent;color:var(--fg2);font-size:11.5px;font-weight:500;white-space:nowrap;flex:none;}
  .qbtn:hover{background:var(--hover);color:var(--fg);}
  .qbtn.primary{background:var(--fg);color:var(--bg);font-weight:600;}
  .qbtn.primary:hover{opacity:.9;}
  .dock .vsep{margin:0 3px;height:16px;}
  @media (max-width:640px){ .qbtn .lbl{display:none;} .qbtn{padding:0 8px;} .qbtn.primary .lbl{display:inline;} }

  /* ── 状态栏 ─────────────────────────────── */
  .statusbar{flex:none;height:24px;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:0 10px;border-top:1px solid var(--line);background:var(--panel);font-family:var(--mono);font-size:10.5px;color:var(--fg3);overflow:hidden;}
  .sb-group{display:flex;align-items:center;gap:14px;min-width:0;white-space:nowrap;}
  .badge{display:inline-flex;align-items:center;gap:6px;color:var(--fg3);white-space:nowrap;}
  .badge::before{content:"";width:6px;height:6px;border-radius:99px;background:var(--line3);flex:none;}
  .badge.ok::before{background:var(--ok);}
  .badge.warn::before{background:var(--warn);}
  .badge.bad{color:var(--bad);}
  .badge.bad::before{background:var(--bad);}

  /* ── 检查器抽屉 ─────────────────────────── */
  .drawer{width:340px;flex:none;display:flex;flex-direction:column;background:var(--panel);border-left:1px solid var(--line);min-height:0;overflow:hidden;}
  .tabs{flex:none;display:flex;gap:14px;padding:0 14px;height:38px;align-items:stretch;border-bottom:1px solid var(--line);overflow-x:auto;scrollbar-width:none;}
  .tabs::-webkit-scrollbar{display:none;}
  .tab{flex:none;position:relative;padding:0;border:0;background:transparent;color:var(--fg3);font-size:12px;font-weight:500;}
  .tab:hover{color:var(--fg2);}
  .tab.on{color:var(--fg);}
  .tab.on::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:1.5px;border-radius:2px;background:var(--fg);}
  .pane{flex:1;min-height:0;overflow:auto;display:none;flex-direction:column;}
  .pane.on{display:flex;}
  .guide-search{position:sticky;top:0;padding:10px 14px;background:var(--panel);border-bottom:1px solid var(--line);}
  .guide-search input{width:100%;min-width:0;background:var(--well);border:1px solid var(--line2);border-radius:7px;padding:7px 10px;}
  .guide-search input:focus-visible{outline:2px solid var(--accent);}
  #guideContent details{border-bottom:1px solid var(--line);padding:0 14px;}
  #guideContent summary{padding:11px 0;font-weight:600;cursor:pointer;overflow-wrap:anywhere;}
  #guideContent details[open] summary{color:var(--accent);}
  #guideContent article{line-height:1.7;padding-bottom:15px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;}
  #guideContent code{font:11px var(--mono);background:var(--raise);padding:1px 3px;border-radius:3px;}
  #guideStatus{padding:12px 14px;}
  body.open-mode .fp-only{display:none !important;}

  .card{padding:14px;display:flex;flex-direction:column;gap:10px;border-bottom:1px solid var(--line);}
  .card:last-child{border-bottom:0;}
  .card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:22px;}
  .card-head strong{font-size:11px;font-weight:600;color:var(--fg2);letter-spacing:.04em;text-transform:uppercase;}
  .card-head small,.aux{font-family:var(--mono);font-size:10.5px;color:var(--fg3);}
  .hint{font-size:11.5px;color:var(--fg3);line-height:1.55;}
  .hint code{color:var(--fg2);}
  .stack{display:flex;flex-direction:column;gap:6px;}
  .grp{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}

  .grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1px;background:var(--line);border-bottom:1px solid var(--line);}
  .metric{padding:11px 14px;background:var(--panel);display:flex;flex-direction:column;gap:3px;min-width:0;}
  .metric .k{font-size:11px;color:var(--fg3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .metric .v{font-size:14px;font-weight:500;font-family:var(--mono);color:var(--fg);letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .v.ok{color:var(--ok)}.v.warn{color:var(--warn)}.v.bad{color:var(--bad)}

  .row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 10px;border-radius:7px;background:var(--raise);box-shadow:inset 0 0 0 1px var(--line);}
  .row::before{content:"";align-self:flex-start;margin-top:6px;width:6px;height:6px;border-radius:99px;flex:none;display:none;}
  .row.ok::before{display:block;background:var(--ok);}
  .row.warn::before{display:block;background:var(--warn);}
  .row.bad::before{display:block;background:var(--bad);}
  .row > div{flex:1;min-width:0;}
  .row strong{font-weight:500;font-size:12px;}
  .row small{display:block;color:var(--fg3);font-size:11px;margin-top:1px;}
  .row .num{font-family:var(--mono);font-size:12px;color:var(--fg2);flex:none;}

  .bar{height:3px;border-radius:99px;background:var(--line2);overflow:hidden;margin-top:7px;}
  .bar > i{display:block;height:100%;background:var(--accent);transition:width .25s ease;}
  .bar.bad > i{background:var(--bad);}

  .inp{height:28px;padding:0 9px;border-radius:6px;border:0;box-shadow:inset 0 0 0 1px var(--line2);background:var(--well);color:var(--fg);font-size:12px;min-width:0;outline:none;}
  .inp:focus{box-shadow:inset 0 0 0 1px var(--accent),0 0 0 3px var(--accent-soft);}
  .inp::placeholder{color:var(--fg3);}
  select.inp{appearance:none;-webkit-appearance:none;padding-right:22px;background-image:linear-gradient(45deg,transparent 50%,var(--fg3) 50%),linear-gradient(135deg,var(--fg3) 50%,transparent 50%);background-position:calc(100% - 12px) 12px,calc(100% - 8px) 12px;background-size:4px 4px;background-repeat:no-repeat;}
  textarea.inp{width:100%;height:auto;min-height:130px;padding:8px 10px;font-family:var(--mono);font-size:11px;line-height:1.55;resize:vertical;}
  .mini{height:24px;display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:0 9px;border-radius:6px;border:0;box-shadow:inset 0 0 0 1px var(--line2);background:transparent;color:var(--fg);font-size:11.5px;font-weight:500;white-space:nowrap;flex:none;}
  .mini:hover{background:var(--hover);}
  .mini.accent{background:var(--fg);color:var(--bg);box-shadow:none;}
  .mini.accent:hover{opacity:.88;background:var(--fg);}
  .mini:disabled{opacity:.45;cursor:default;}
  .mini.icon{width:24px;padding:0;color:var(--fg3);box-shadow:none;}
  .mini.icon:hover{color:var(--fg);}
  .mini.block{width:100%;height:28px;}
  /* 分段选择里的 .accent 表示「已选」，不是主按钮 */
  .seg .mini{height:22px;box-shadow:none;color:var(--fg3);padding:0 8px;}
  .seg .mini:hover{background:transparent;color:var(--fg);}
  .seg .mini.accent{background:var(--raise);color:var(--fg);box-shadow:0 0 0 1px var(--line2),0 1px 2px rgba(0,0,0,.2);opacity:1;}
  .seg.full{display:flex;}
  .seg.full .mini{flex:1;}

  /* 本地自检与版本 */
  .ob{padding:8px 10px;border-radius:7px;background:var(--raise);box-shadow:inset 0 0 0 1px var(--line);display:flex;flex-direction:column;gap:3px;}
  .ob .h{display:flex;align-items:center;gap:7px;font-size:12px;font-weight:500;}
  .ob .h i{width:6px;height:6px;border-radius:99px;flex:none;background:var(--fg3);}
  .ob.fix .h i{background:var(--bad);} .ob.consider .h i{background:var(--warn);}
  .ob .h span{min-width:0;}
  .ob .h code{margin-left:auto;flex:none;white-space:nowrap;color:var(--fg3);font-size:10px;}
  .ob .h em{flex:none;font-style:normal;font-size:10px;padding:0 5px;border-radius:99px;background:var(--line);color:var(--fg2);}
  .ob .h em.new{color:var(--bad);} .ob .h em.old{color:var(--warn);}
  .ob .m{font-size:11px;color:var(--fg2);line-height:1.5;}
  .ob .f,.ob .r{font-size:11px;color:var(--fg3);line-height:1.5;}
  .chips{display:flex;flex-wrap:wrap;gap:4px;}
  .chip{font-family:var(--mono);font-size:10px;padding:1px 6px;border-radius:99px;background:var(--line);color:var(--fg2);}
  .chip.ok{color:var(--ok);} .chip.bad{color:var(--bad);} .chip.warn{color:var(--warn);}
  .shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(72px,1fr));gap:6px;}
  .shots a{display:block;text-decoration:none;border-radius:5px;overflow:hidden;box-shadow:inset 0 0 0 1px var(--line);background:var(--raise);}
  .shots img{display:block;width:100%;height:96px;object-fit:contain;}
  .shots span{display:block;font-size:9.5px;color:var(--fg3);padding:2px 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .ver{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 8px;padding:7px 0;border-bottom:1px solid var(--line);}
  .ver:last-child{border-bottom:0;}
  .ver .id{font-family:var(--mono);font-size:11px;}
  .ver .t{font-size:10.5px;color:var(--fg3);}
  .ver .acts{grid-row:1 / span 2;grid-column:2;display:flex;gap:4px;align-items:center;}
  .diff-file{display:flex;gap:8px;align-items:center;font-family:var(--mono);font-size:11px;padding:3px 0;cursor:pointer;}
  .diff-file:hover{color:var(--fg);}
  .diff-file b{width:12px;flex:none;font-weight:600;}
  .diff-file.added b{color:var(--ok);} .diff-file.deleted b{color:var(--bad);} .diff-file.modified b{color:var(--warn);}
  .patch{font-family:var(--mono);font-size:10.5px;line-height:1.5;white-space:pre-wrap;word-break:break-all;background:var(--raise);border-radius:6px;padding:6px 8px;max-height:320px;overflow:auto;}
  .patch .add{color:var(--ok);} .patch .del{color:var(--bad);} .patch .gap{color:var(--fg3);}
  a.link{color:var(--accent);text-decoration:none;word-break:break-all;font-size:11.5px;}
  a.link:hover{text-decoration:underline;}

  /* 上架外观：按 App 发现页卡片和加载画面的样式预览封面、底色、标识 */
  .lk-prev{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;}
  .lk-col{display:flex;flex-direction:column;gap:6px;min-width:0;}
  .lk-cap{font-size:11px;color:var(--fg3);}
  .lk-cv{position:relative;aspect-ratio:3/4;border-radius:12px;overflow:hidden;background:var(--poster,#27272a);display:flex;align-items:center;justify-content:center;font-size:32px;box-shadow:inset 0 0 0 1px var(--line);}
  .lk-cv img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:block;}
  .lk-cv::after{content:"";position:absolute;inset:50% 0 0;background:linear-gradient(to top,rgba(0,0,0,.55),transparent);pointer-events:none;}
  .lk-cv .tag{position:absolute;left:6px;top:6px;z-index:1;font-size:10px;line-height:16px;padding:0 6px;border-radius:99px;background:rgba(0,0,0,.62);color:#fff;}
  .lk-nm{font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .lk-load{position:relative;aspect-ratio:3/4;border-radius:12px;overflow:hidden;background:var(--poster,#27272a);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:#fff;box-shadow:inset 0 0 0 1px var(--line);}
  .lk-load::before{content:"";position:absolute;inset:0;background:var(--cover) center/cover no-repeat;opacity:.55;filter:blur(10px) saturate(125%);transform:scale(1.12);}
  .lk-load::after{content:"";position:absolute;inset:0;background:radial-gradient(circle at 50% 42%,rgba(255,255,255,.08),rgba(0,0,0,.46) 72%);}
  .lk-load > *{position:relative;z-index:1;}
  .lk-tile{width:44px;height:44px;border-radius:12px;background:rgba(255,255,255,.14) var(--cover) center/cover no-repeat;display:flex;align-items:center;justify-content:center;font-size:22px;box-shadow:inset 0 1px 0 rgba(255,255,255,.26),0 8px 20px rgba(0,0,0,.42);}
  .lk-load b{font-size:12px;font-weight:600;max-width:90%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:0 1px 2px rgba(0,0,0,.4);}
  .lk-load small{font-size:10.5px;color:rgba(255,255,255,.72);}
  .lk-facts{display:flex;flex-direction:column;}
  .lk-fact{display:grid;grid-template-columns:44px minmax(0,1fr);gap:10px;align-items:center;padding:7px 0;border-bottom:1px solid var(--line);font-size:12px;}
  .lk-fact:last-child{border-bottom:0;}
  .lk-fact > span:first-child{color:var(--fg3);font-size:11px;}
  html[lang="en"] .lk-fact{grid-template-columns:72px minmax(0,1fr);}
  .lk-fact .v{display:flex;align-items:center;gap:8px;min-width:0;}
  .lk-fact .v > span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .lk-fact .mono{color:var(--fg2);}
  .lk-sw{width:14px;height:14px;border-radius:4px;flex:none;box-shadow:inset 0 0 0 1px var(--line2);}
  .lk-mark{font-size:16px;line-height:1;}

  /* 自检结论 */
  .pf-meter{display:block;margin:6px 0;max-width:100%;height:6px}.pf-verdict{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:8px;background:var(--raise);box-shadow:inset 0 0 0 1px var(--line);}
  .pf-verdict b{font-size:13px;font-weight:600;}
  .pf-verdict small{display:block;color:var(--fg3);font-size:11px;margin-top:1px;}
  .pf-verdict .big{width:10px;height:10px;border-radius:99px;flex:none;background:var(--fg3);}
  .pf-verdict.pass .big{background:var(--ok);} .pf-verdict.fail .big{background:var(--bad);} .pf-verdict.warn .big{background:var(--warn);}
  .pf-group{font-size:10.5px;font-weight:600;color:var(--fg3);letter-spacing:.04em;text-transform:uppercase;margin:8px 0 2px;}
  .pf-item{display:flex;gap:9px;align-items:flex-start;padding:5px 0;}
  .pf-item .d{width:6px;height:6px;border-radius:99px;margin-top:6px;flex:none;background:var(--line3);}
  .pf-item.pass .d{background:var(--ok);} .pf-item.fail .d{background:var(--bad);} .pf-item.warn .d{background:var(--warn);}
  .pf-item.skip{opacity:.6;}
  .pf-item .t{font-size:12px;}
  .pf-item .m{display:block;font-size:11px;color:var(--fg3);margin-top:1px;}
  .pf-item.fail .m{color:var(--fg2);}
  .pf-item .f{display:block;font-size:11px;color:var(--fg3);margin-top:2px;}
  .spin{width:12px;height:12px;border-radius:99px;border:1.5px solid var(--line3);border-top-color:var(--fg);animation:spin .8s linear infinite;flex:none;}
  @keyframes spin{to{transform:rotate(360deg)}}
  .bill-meter{position:relative;height:6px;border-radius:99px;background:var(--line2);overflow:visible;}
  .bill-meter > i{display:block;height:100%;border-radius:99px;background:var(--ok);transition:width .3s;}
  .bill-meter.tight > i{background:var(--warn);} .bill-meter.over > i{background:var(--bad);}
  .bill-meter .tick{position:absolute;top:-3px;width:1px;height:12px;background:var(--fg3);}
  .bill-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;padding:7px 0;border-bottom:1px solid var(--line);}
  .bill-row:last-child{border-bottom:0;}
  .bill-row .p{font-family:var(--mono);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .bill-row .b{font-family:var(--mono);font-size:11px;color:var(--fg2);text-align:right;}
  .bill-row .a{grid-column:1 / -1;font-size:11px;color:var(--fg3);}
  .bill-row .share{grid-column:1 / -1;height:2px;border-radius:2px;background:var(--line);}
  .bill-row .share i{display:block;height:100%;border-radius:2px;background:var(--fg3);}

  /* 触感脉冲 */
  .haptic-pulse{padding:12px;border-radius:8px;background:var(--raise);box-shadow:inset 0 0 0 1px var(--line);display:flex;align-items:center;gap:12px;transition:box-shadow .15s,background .15s;}
  .haptic-pulse.lit{box-shadow:inset 0 0 0 1px var(--accent),0 0 0 3px var(--accent-soft);}
  .haptic-orb{width:10px;height:10px;border-radius:99px;background:var(--fg3);transition:transform .12s,background .12s;flex:none;}
  .haptic-pulse.lit .haptic-orb{background:var(--accent);transform:scale(1.4);}
  .haptic-pulse strong{font-weight:500;}

  .log-item{display:flex;gap:8px;padding:5px 0;border-bottom:1px solid var(--line);font-family:var(--mono);font-size:10.5px;line-height:1.5;color:var(--fg2);word-break:break-word;}
  .log-item:last-child{border-bottom:0;}
  .log-item .ts{color:var(--fg3);flex:none;}
  .log-item.err{color:var(--bad);}
  .log-item.sdk .ts{color:var(--violet);}
  .log-item.haptic .ts{color:var(--accent);}
  .empty{color:var(--fg3);font-size:11.5px;padding:4px 0;}

  /* 手机试玩指引 */
  #saveDialog{border:1px solid var(--line);border-radius:12px;padding:16px;max-width:min(310px,90vw);background:var(--panel);color:var(--fg);}
  #saveDialog::backdrop{background:rgba(0,0,0,.45);}
  #saveDialog .grp{margin-top:16px;justify-content:flex-end;}
  #saveDialog .mini{height:32px;}
  .modal-bg{position:fixed;inset:0;z-index:90;background:rgba(0,0,0,.55);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:16px;}
  .modal{width:min(320px,100%);background:var(--panel);border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:12px;box-shadow:0 0 0 1px var(--line2),0 24px 60px rgba(0,0,0,.5);}
  .modal .card-head strong{text-transform:none;letter-spacing:0;font-size:13px;color:var(--fg);}
  .modal .hint{color:var(--fg2);}
</style>
</head>
<body>
<header class="toolbar">
  <div class="tb-left">
    <span class="logo">${icon('logo', 18)}</span>
    <span class="brand">Play Studio</span>
    <span class="crumb-sep">/</span>
    <span class="crumb" id="gameTitleBadge">加载中…</span>
    <span class="vsep"></span>
    <div class="seg icon" role="group" aria-label="视图">
      <button id="viewSingleBtn" class="on" type="button" title="单屏">${icon('phone', 14)}</button>
      <button id="viewWallBtn" type="button" title="评审 5 尺寸并排对比">${icon('grid', 14)}</button>
    </div>
    <label class="picker" id="devicePick" title="设备画幅">
      <select id="presetSelect" aria-label="设备画幅">
        <option value="fit">自适应</option>
        ${presets.map(v => `<option value="${v.preset}">${v.label} · ${dimensions(v)}</option>`).join('\n        ')}
      </select>
      <span class="chev">${icon('chevron', 12)}</span>
    </label>
  </div>

  <div class="tb-right">
    <div class="seg rt" role="group" aria-label="运行环境">
      <button id="rtSandboxBtn" class="on" type="button" title="开放发布：和 games.tap.dev 一样的隔离沙盒与响应头"><i class="vdot sbx"></i><span>开放<span class="lbl-long">发布</span></span></button>
      <button id="rtMockBtn" type="button" title="平台自有作品用的第一方 SDK v2 预览（Hub、关卡分析、画质档位）。开放作品的榜单、成就和联机在「开放发布」模式里就能预览"><i class="vdot sdk"></i><span>第一方<span class="lbl-long"> SDK</span></span></button>
    </div>
    <span class="vsep"></span>
    <button id="safeBtn" class="ibtn" type="button" title="安全区参考线">${icon('safe')}</button>
    <button id="railBtn" class="ibtn on" type="button" title="显示或隐藏平台按钮">${icon('rail')}</button>
    <button id="langBtn" class="ibtn txt" type="button" title="切换中 / 英文态">中</button>
    <button id="phoneBtn" class="ibtn" type="button" title="在手机上试玩">${icon('phone')}</button>
    <span class="vsep"></span>
    <button id="drawerBtn" class="ibtn on" type="button" title="检查器面板">${icon('panel')}</button>
  </div>
</header>

<main class="main">
  <section class="stage-col">
    <div class="stage-head">
      <span class="env" id="sbxNote"><i class="vdot sbx"></i><b>App 实际界面</b><span class="env-t">先看演示，点画面或「开玩」接手，左上角 ✕ 退出后可以接着玩</span></span>
      <span class="env" id="shellNote" hidden><i class="vdot warn"></i><b>简化界面</b><span class="env-t">没连上 TapTap Play，按钮位置和 App 不完全一样。联网后点「重载」。</span></span>
      <span class="env" id="sdkBanner" hidden><i class="vdot sdk"></i><b>第一方 SDK 预览</b><span class="env-t">平台自有作品用的 SDK v2，开放作品不用它；开放作品的榜单、成就和联机在「开放发布」模式里预览</span><button class="link" id="bannerHubBtn" type="button">打开 Hub</button></span>
      <span class="dim" id="dimBadge">${dimensions(presets[0])}</span>
    </div>

    <div class="stage-body" id="stageBody">
      <div class="single-wrap" id="singleWrap">
        <div class="device-frame" id="deviceFrame">
          <iframe id="mainFrame" title="TapTap Play Preview" allow="${FRAME_ALLOW}"></iframe>
        </div>
      </div>
      <div class="wall-grid" id="wallGrid" hidden></div>
    </div>

    <div class="dock-wrap">
      <div class="dock">
        <button class="qbtn primary" id="takeBtn" type="button" title="接手，和点画面一样">${icon('play', 13)}<span class="lbl">开玩</span></button>
        <button class="qbtn" id="aiBtn" type="button" title="结束这一局，回到演示">${icon('bot', 14)}<span class="lbl">看演示</span></button>
        <button class="qbtn" id="restartBtn" type="button" title="重开本局">${icon('restart', 14)}<span class="lbl">重开</span></button>
        <span class="vsep"></span>
        <button class="qbtn" id="reloadBtn" type="button" title="刷新重载">${icon('reload', 14)}<span class="lbl">重载</span></button>
        <button class="qbtn" id="muteBtn" type="button" title="声音开关">${icon('mute', 14)}<span class="lbl">静音</span></button>
        <button class="qbtn" id="hubBtn" type="button" title="打开虚拟 Play Hub">${icon('trophy', 14)}<span class="lbl">Hub</span></button>
        <span class="vsep"></span>
        <button class="qbtn" id="copyDiagBtn" type="button" title="复制诊断 JSON">${icon('copy', 14)}<span class="lbl">复制诊断</span></button>
      </div>
    </div>
  </section>

  <aside class="drawer" id="drawer">
    <div class="tabs" id="tabBar">
      <button class="tab on" data-tab="audit" type="button">自检</button>
      <button class="tab" data-tab="look" type="button">外观</button>
      <button class="tab" data-tab="guide" type="button">指南</button>
      <button class="tab" data-tab="save" type="button">存档</button>
      <button class="tab" data-tab="logs" type="button">日志</button>
      <button class="tab" data-tab="versions" type="button">版本</button>
      <button class="tab fp-only" data-tab="ach" type="button">成就</button>
      <button class="tab fp-only" data-tab="boards" type="button">榜单</button>
    </div>

    <!-- 本地自检（taptap-play quality） -->
    <div class="pane on" data-pane="audit">
      <div class="card" id="pfCard">
        <div class="card-head">
          <strong>本地自检</strong>
          <div class="grp">
            <button class="mini" id="pfQuickBtn" type="button" title="快速检查首屏和接手">快速</button>
            <button class="mini accent" id="pfFullBtn" type="button" title="检查所有适配尺寸">完整自检</button>
          </div>
        </div>
        <div id="pfBody" class="stack"><div class="empty">用本机 Chrome / Edge 在几个尺寸下实际玩一遍，列出实测到的问题、证据、改法和复测方法。没有分数，也不拦发布和申请推荐。</div></div>
      </div>
      <div class="grid2">
        <div class="metric"><span class="k">Ready</span><span class="v" id="mReady">--</span></div>
        <div class="metric"><span class="k">心跳最大间隔 · &lt;2s</span><span class="v" id="mBeat">--</span></div>
        <div class="metric"><span class="k">模式 / 分数</span><span class="v" id="mMode">--</span></div>
        <div class="metric"><span class="k">异常 / CSP 拦截</span><span class="v ok" id="mErr">0</span></div>
        <div class="metric"><span class="k">包体 / 首屏估算</span><span class="v" id="mSize">--</span></div>
        <div class="metric"><span class="k">安全区 T / B / R</span><span class="v" id="mSafe">--</span></div>
      </div>

      <div class="card">
        <div class="card-head">
          <strong>静态检查</strong>
          <button class="mini" id="runCheckBtn" type="button">${icon('reload', 12)}重新检查</button>
        </div>
        <div id="checkResults" class="stack">
          <div class="empty">运行与服务端同源的红线与首屏传输检查。</div>
        </div>
      </div>

      <div class="card fp-only">
        <div class="card-head">
          <strong>显示档位</strong>
          <small>display.onChange</small>
        </div>
        <div class="seg full">
          <button class="mini accent" data-q="full" type="button">120Hz</button>
          <button class="mini" data-q="balanced" type="button">60Hz</button>
          <button class="mini" data-q="reduced" type="button">热降档</button>
          <button class="mini" data-q="minimal" type="button">30fps</button>
        </div>
      </div>
    </div>

    <!-- 成就 -->
    <div class="pane" data-pane="ach">
      <div class="card">
        <div class="card-head">
          <strong>虚拟成就</strong>
          <button class="mini" id="resetAchBtn" type="button">全部重置</button>
        </div>
        <div class="hint">Mock SDK 模式下，游戏调用 <code>run.event / metric / mark</code> 会推进进度并弹出平台解锁浮条。</div>
        <div id="achList" class="stack"></div>
      </div>

      <div class="card">
        <div class="card-head"><strong>新增测试成就</strong></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
          <input class="inp" id="newAchKey" placeholder="key，如 boss-1">
          <input class="inp" id="newAchName" placeholder="显示名称">
          <select class="inp" id="newAchKind">
            <option value="event">event · 一次性</option>
            <option value="metric">metric · 累计</option>
            <option value="mark">mark · 跨关去重</option>
          </select>
          <input class="inp" id="newAchTarget" type="number" min="1" value="1" placeholder="目标值">
        </div>
        <button class="mini accent block" id="addAchBtn" type="button">添加到虚拟 SDK</button>
      </div>
    </div>

    <!-- 榜单与好友目标 -->
    <div class="pane" data-pane="boards">
      <div class="card">
        <div class="card-head"><strong>玩家身份与隐私</strong></div>
        <div class="grp">
          <input class="inp" id="nickInput" value="测试玩家 Chris" style="flex:1">
          <button class="mini" id="toggleSignBtn" type="button">已登录</button>
          <button class="mini" id="togglePrivBtn" type="button">好友可见</button>
        </div>
        <div class="hint">切到游客或撤回隐私授权后，游戏内的好友目标应立即清空。</div>
      </div>

      <div class="card">
        <div class="card-head">
          <strong>好友目标</strong>
          <button class="mini" id="addRivalBtn" type="button">添加</button>
        </div>
        <div class="hint"><code>view.subscribe('rivals')</code></div>
        <div id="rivalsList" class="stack"></div>
      </div>

      <div class="card">
        <div class="card-head"><strong>成绩提交</strong></div>
        <div id="subList" class="stack"><div class="empty">暂无提交记录</div></div>
      </div>
    </div>

    <!-- 上架外观 -->
    <div class="pane" data-pane="look">
      <div class="card">
        <div class="card-head">
          <strong>上架外观</strong>
          <strong id="lkDraftNotice" role="status" hidden></strong>
          <div class="seg" id="lkWhich" hidden>
            <button class="mini accent" data-which="cover" type="button">当前</button>
            <button class="mini" data-which="draft" type="button">草稿</button>
          </div>
        </div>
        <div class="lk-prev">
          <div class="lk-col"><span class="lk-cap">发现页</span><div class="lk-cv" id="lkCv"></div><span class="lk-nm" id="lkName"></span></div>
          <div class="lk-col"><span class="lk-cap">加载时</span><div class="lk-load" id="lkLoad"></div></div>
        </div>
        <div class="grp" id="lkDraftActs" hidden>
          <button class="mini accent" id="lkApplyBtn" type="button">用这张做封面</button>
          <button class="mini" id="lkDiscardBtn" type="button">不用</button>
          <span class="aux" id="lkDraftMeta"></span>
        </div>
        <div class="hint" role="status" id="lkResult"></div>
        <div class="lk-facts" id="lkFacts"></div>
        <div id="lkNotes" class="stack"></div>
      </div>
      <div class="card">
        <div class="card-head"><strong>设置封面</strong></div>
        <div class="hint">生成后直接替换本地封面，不会发布。也可以在对话里发图或要求先看草稿。</div>
        <button class="mini block" id="lkAskBtn" type="button">让 AI 生成并设置封面</button>
      </div>
    </div>

    <!-- 存档与触感 -->
    <!-- 版本 -->
    <div class="pane" data-pane="versions">
      <div class="card">
        <div class="card-head">
          <strong>试玩链接</strong>
          <button class="mini" id="verReloadBtn" type="button">${icon('reload', 12)}刷新</button>
        </div>
        <div id="verTest" class="stack"><div class="empty">发布过的作品会在这里显示当前版本的试玩链接。</div></div>
      </div>
      <div class="card">
        <div class="card-head"><strong>版本历史</strong><small id="verLive"></small></div>
        <div id="verList" class="stack"><div class="empty">打开这一页时读取。</div></div>
        <div class="hint">要让旧版本重新上线，在对话里告诉 AI，它会先预览影响，再出卡片给你确认。</div>
      </div>
      <div class="card" id="verDiffCard" hidden>
        <div class="card-head"><strong>改动</strong><small id="verDiffHead"></small></div>
        <div id="verDiff" class="stack"></div>
      </div>
    </div>

    <div class="pane" data-pane="guide">
      <div class="guide-search">
        <input type="search" id="guideSearch" placeholder="搜索 CLI 创作与发布指南" aria-label="搜索 CLI 创作与发布指南" disabled>
      </div>
      <div class="hint" id="guideStatus" role="status">加载中…</div>
      <div id="guideContent"></div>
    </div>

    <div class="pane" data-pane="save">
      <div class="card">
        <div class="card-head">
          <strong>本地存档</strong>
          <div class="grp">
            <button class="mini" id="clearSaveBtn" type="button">清空</button>
            <button class="mini accent" id="applySaveBtn" type="button">写回游戏</button>
          </div>
        </div>
        <div>
          <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--fg3);">
            <span>占用 · 上限 ${SAVE_MAX_BYTES / 1024} KB</span><span class="mono" id="saveBytesLabel">0 B / ${SAVE_MAX_BYTES / 1024} KB</span>
          </div>
          <div class="bar" id="saveBar"><i style="width:0%"></i></div>
        </div>
        <div class="grp">
          <button class="mini" id="backupSaveBtn" type="button" disabled>备份当前进度</button>
          <button class="mini" id="restoreSaveBtn" type="button" disabled>恢复备份</button>
          <button class="mini" id="removeBackupBtn" type="button" disabled>删除备份</button>
        </div>
        <small id="backupTime"></small>
        <small role="status" id="saveNotice"></small>
        <textarea class="inp" id="saveEditor" placeholder="null" spellcheck="false"></textarea>
      </div>

      <div class="card">
        <div class="card-head"><strong>触感</strong><small>haptic</small></div>
        <div class="haptic-pulse" id="hapticPulse">
          <div class="haptic-orb"></div>
          <div>
            <strong id="hapticLast">等待触感事件</strong>
            <div class="hint" id="hapticMeta">开玩后经 postMessage / SDK 触发</div>
          </div>
        </div>
        <div id="hapticList" class="stack" style="max-height:200px;overflow:auto;"></div>
      </div>
    </div>

    <!-- 关卡分析与日志 -->
    <div class="pane" data-pane="logs">
      <div class="card">
        <div class="card-head"><strong>关卡分析</strong></div>
        <div id="levelsList" class="stack"><div class="empty">暂无关卡记录</div></div>
      </div>

      <div class="card" style="flex:1;min-height:200px;">
        <div class="card-head">
          <strong>协议与异常</strong>
          <button class="mini" id="clearLogsBtn" type="button">清空</button>
        </div>
        <div class="seg full" id="logFilters">
          <button class="mini accent" data-f="all" type="button">全部</button>
          <button class="mini" data-f="err" type="button">异常</button>
          <button class="mini" data-f="sdk" type="button">SDK</button>
          <button class="mini" data-f="haptic" type="button">触感</button>
        </div>
        <div id="logList" style="display:flex;flex-direction:column;overflow:auto;max-height:320px;"></div>
      </div>
    </div>
  </aside>
</main>

<footer class="statusbar">
  <div class="sb-group">
    <span class="badge ok" id="hotBadge">监听文件改动</span>
    <span class="badge" id="errBadge">0 报错</span>
  </div>
  <div class="sb-group">
    <span class="badge" id="readyBadge">ready --</span>
    <span class="badge" id="beatBadge">心跳 --</span>
  </div>
</footer>

<dialog id="saveDialog" aria-labelledby="saveQuestion">
  <form method="dialog">
    <strong id="saveQuestion"></strong>
    <div class="grp">
      <button class="mini" value="cancel" autofocus>取消操作</button>
      <button class="mini accent" id="confirmSave" value="ok">确认操作</button>
    </div>
  </form>
</dialog>
<div class="modal-bg" id="phoneModal" hidden>
  <div class="modal">
    <div class="card-head">
      <strong>手机真机预览</strong>
      <button class="mini icon" id="closePhoneBtn" type="button" aria-label="关闭">${icon('x', 14)}</button>
    </div>
    <div class="hint">打开手机上的 Cindy 对话，点预览卡片上的手机试玩按钮。</div>
  </div>
</div>

<script>
'use strict';
const ICONS = ${clientIcons};
// 界面语言（ui=en 时服务端换成 'en'）；游戏语言默认跟界面走，?lang= 可单独指定
const UI_LANG = 'zh';
const PRESETS = ${JSON.stringify({
  fit: { w: 0, h: 0 },
  ...Object.fromEntries(presets.map(({ preset, w, h, strip }) => [preset, { w, h, strip }])),
})};
const WALL_VIEWPORTS = ${JSON.stringify(wall)};

const qp = new URLSearchParams(location.search);
const state = {
  view: qp.get('view') === 'wall' ? 'wall' : 'single',
  preset: PRESETS[qp.get('preset')] ? qp.get('preset') : 'iphone',
  runtimeMode: qp.get('mode') === 'mock-sdk' ? 'mock-sdk' : 'sandbox',
  lang: (qp.get('lang') || (UI_LANG === 'en' ? 'en' : 'zh-CN')) === 'en' ? 'en' : 'zh-CN',
  showSafe: qp.get('safe') === '1',
  showRail: true,
  muted: true,
  info: null,
  errors: [],
  logs: [],
  logFilter: 'all',
  haptics: [],
  mock: null,
  levels: [],
  readyMs: null,
  maxBeatGap: 0,
  lastMode: 'ai',
  paused: false,
  lastScore: '--',
};

const FEED_ORIGIN = ${JSON.stringify(feedOrigin).replace(/</g, '\\u003c')};
const MOCK_ORIGIN = ${JSON.stringify(mockOrigin).replace(/</g, '\\u003c')};
const STUDIO_TOKEN = ${JSON.stringify(studioToken).replace(/</g, '\\u003c')};
const GAME_KEY = ${JSON.stringify(gameKey).replace(/</g, '\\u003c')};
const qualityPath = '/_studio/quality/' + GAME_KEY + '/';
const studioApi = (url, options) => fetch(url, { ...options, headers: { 'X-TapTap-Studio': STUDIO_TOKEN } });
const el = id => document.getElementById(id);
const mainFrame = el('mainFrame');
const deviceFrame = el('deviceFrame');
const singleWrap = el('singleWrap');
const wallGrid = el('wallGrid');
const presetSelect = el('presetSelect');

function hostUrlFor(vpId, preset) {
  const p = new URLSearchParams({
    game: GAME_KEY,
    mode: state.runtimeMode,
    vp: vpId,
    device: preset,
    lang: state.lang,
    safe: state.showSafe ? '1' : '0',
    rail: state.showRail ? '1' : '0',
    _t: String(Date.now()),
  });
  const origin = state.runtimeMode === 'mock-sdk' ? MOCK_ORIGIN : FEED_ORIGIN;
  return origin + '/_studio/feed?' + p.toString();
}

function activeFrames() {
  if (state.view === 'single') return [mainFrame];
  return [...wallGrid.querySelectorAll('iframe')];
}

function sendCtrl(msg, only) {
  for (const f of only ? [only] : activeFrames()) {
    if (!f.hasAttribute('src')) continue;
    try { f.contentWindow?.postMessage({ __tpCtrl: 1, ...msg }, new URL(f.src).origin); } catch {}
  }
}

// iPhone Duo keeps the App's buttons in a system bar beside the page. The App reports what each one shows.
const BAR = {
  back: '返回', exit: '退出', discover: '发现', history: '最近玩过', mute: '声音', me: '我的', creator: '作者', follow: '关注',
  like: '喜欢', comments: '评论', bookmark: '收藏', share: '分享', next: '下一个',
};
const BAR_ICONS = { back: 'back', exit: 'x', discover: 'grid', history: 'clock', me: 'me', follow: 'follow', like: 'heart', comments: 'comment', bookmark: 'bookmark', share: 'share', next: 'chevron' };
function mountBar(box, preset) {
  box.querySelector('.duo-bar')?.remove();
  box.classList.toggle('strip', !!preset?.strip);
  if (!preset?.strip) return;
  const bar = document.createElement('nav');
  bar.className = 'duo-bar';
  bar.setAttribute('aria-label', 'iPhone Duo');
  bar.dataset.short = preset.h < 700 ? '1' : '';
  bar.onclick = e => {
    const name = e.target.closest('[data-act]')?.dataset.act;
    if (name) sendCtrl({ cmd: 'act', name }, box.querySelector('iframe'));
  };
  box.append(bar);
}
function renderBar(frame, s) {
  const bar = frame.parentElement.querySelector('.duo-bar');
  if (!bar) return;
  const short = !!bar.dataset.short, open = s.overlay > 0;
  const top = [open ? 'back' : s.playing && 'exit', !(short && s.playing) && 'discover', !short && 'history', 'mute', 'me'];
  const acts = s.rail && !open ? [!(short && s.playing) && 'creator', !short && s.canFollow && !s.followed && 'follow', 'like', 'comments', 'bookmark', 'share', s.playing && 'next'] : [];
  const group = names => '<div>' + names.filter(Boolean).map(name => '<button type="button" data-act="' + name + '" title="' + BAR[name] + '" aria-label="' + BAR[name] + '"' +
    (name === 'like' && s.liked ? ' class="on"' : name === 'bookmark' && s.bookmarked ? ' class="saved"' : '') + '>' +
    (name === 'creator' ? '<b>' + esc(s.creator?.short || '') + '</b>' : ICONS['bar-' + (name === 'mute' ? (s.muted ? 'mute' : 'vol') : BAR_ICONS[name])]) + '</button>').join('') + '</div>';
  const html = '<time>9:41</time>' + group(top) + (acts.length ? group(acts) : '');
  if (bar.dataset.html !== html) { bar.dataset.html = html; bar.innerHTML = html; }
}

function layoutSingle() {
  const p = PRESETS[state.preset] || PRESETS.iphone;
  if (!p.w) {
    deviceFrame.className = 'device-frame fit';
    deviceFrame.style.width = '';
    deviceFrame.style.height = '';
    deviceFrame.style.transform = '';
    el('dimBadge').textContent = '自适应 · ' + singleWrap.clientWidth + '×' + singleWrap.clientHeight;
    return;
  }
  deviceFrame.className = 'device-frame' + (p.strip ? ' strip' : '');
  deviceFrame.style.width = p.w + p.strip + 'px';
  deviceFrame.style.height = p.h + 'px';
  const availW = Math.max(160, singleWrap.clientWidth - 8);
  const availH = Math.max(160, singleWrap.clientHeight - 8);
  const scale = Math.min(1, availW / (p.w + p.strip), availH / p.h);
  deviceFrame.style.transform = 'translate(-50%,-50%) scale(' + scale.toFixed(4) + ')';
  el('dimBadge').textContent = p.w + '×' + p.h + ' · ' + Math.round(scale * 100) + '%';
}

function layoutWall() {
  for (const card of wallGrid.querySelectorAll('.wall-card')) {
    const vp = card.querySelector('.wall-vp');
    const sc = card.querySelector('.wall-scaler');
    const w = Number(sc.dataset.w), h = Number(sc.dataset.h);
    const scale = Math.min((vp.clientWidth - 4) / w, (vp.clientHeight - 4) / h, 1);
    sc.style.width = w + 'px';
    sc.style.height = h + 'px';
    sc.style.transform = 'translate(-50%,-50%) scale(' + Math.max(0.1, scale).toFixed(4) + ')';
    const pct = card.querySelector('[data-pct]');
    if (pct) pct.textContent = Math.round(Math.max(0.1, scale) * 100) + '%';
  }
}

function mountStage() {
  resetSaveView();
  const isWall = state.view === 'wall';
  el('viewSingleBtn').classList.toggle('on', !isWall);
  el('viewWallBtn').classList.toggle('on', isWall);
  el('devicePick').hidden = isWall;
  singleWrap.hidden = isWall;
  wallGrid.hidden = !isWall;

  const isMock = state.runtimeMode === 'mock-sdk';
  el('rtSandboxBtn').classList.toggle('on', !isMock);
  el('rtMockBtn').classList.toggle('on', isMock);
  el('rtMockBtn').classList.toggle('sdk', isMock);
  el('sdkBanner').hidden = !isMock;
  el('sbxNote').hidden = isMock;
  el('shellNote').hidden = true;
  document.body.classList.toggle('open-mode', !isMock);
  const activeTab = el('tabBar').querySelector('.tab.on');
  if (!isMock && activeTab && activeTab.classList.contains('fp-only')) el('tabBar').querySelector('[data-tab="audit"]').click();
  el('langBtn').textContent = state.lang === 'en' ? 'EN' : '中';
  el('langBtn').classList.toggle('on', state.lang === 'en');
  el('safeBtn').classList.toggle('on', state.showSafe);
  el('railBtn').classList.toggle('on', state.showRail);

  state.readyMs = null;
  state.maxBeatGap = 0;
  state.levels = [];
  el('readyBadge').textContent = 'ready --';
  el('readyBadge').className = 'badge';
  el('beatBadge').textContent = '心跳 --';
  el('beatBadge').className = 'badge';

  if (!isWall) {
    wallGrid.innerHTML = '';
    mountBar(deviceFrame, PRESETS[state.preset]);
    mainFrame.src = hostUrlFor('main', state.preset);
    requestAnimationFrame(layoutSingle);
  } else {
    mainFrame.src = 'about:blank';
    // Only the first device plays sound with the dock. The others start once you tap inside them.
    wallGrid.innerHTML = WALL_VIEWPORTS.map((v, i) =>
      '<div class="wall-card s' + v.span + '">' +
      '<div class="wall-head"><span><b>' + v.label + '</b><small>' + v.w + '×' + v.h + ' · <span data-pct></span></small></span>' +
      '<button class="mini icon zoom" data-zoom="' + v.preset + '" type="button" title="放大到单屏">' + ICONS.expand + '</button></div>' +
      '<div class="wall-vp"><div class="wall-scaler" data-w="' + (v.w + v.strip) + '" data-h="' + v.h + '">' +
      '<iframe src="' + hostUrlFor(v.id, v.preset) + '" title="' + v.label + '" allow="' + (i ? '${FRAME_ALLOW.replace('autoplay; ', '')}' : '${FRAME_ALLOW}') + '"></iframe>' +
      '</div></div></div>'
    ).join('');
    wallGrid.querySelectorAll('.wall-scaler').forEach((box, i) => mountBar(box, WALL_VIEWPORTS[i]));
    el('dimBadge').textContent = '评审 5 尺寸';
    requestAnimationFrame(layoutWall);
  }
}

function pushLog(cat, text) {
  const ts = new Date().toTimeString().slice(0, 8);
  state.logs.unshift({ cat, ts, text });
  if (state.logs.length > 160) state.logs.length = 160;
  renderLogs();
}

function renderLogs() {
  const f = state.logFilter;
  const list = f === 'all' ? state.logs : state.logs.filter(x => x.cat === f);
  el('logList').innerHTML = list.slice(0, 80).map(x =>
    '<div class="log-item ' + x.cat + '"><span class="ts">' + x.ts + '</span><span>' + esc(x.text) + '</span></div>'
  ).join('') || '<div class="empty">暂无日志</div>';
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderMockPanels() {
  const m = state.mock;
  if (!m || ![m.achievements, m.rivals, m.submissions, m.levels].every(Array.isArray)) return;
  el('toggleSignBtn').textContent = m.signedIn ? '已登录' : '游客';
  el('toggleSignBtn').classList.toggle('accent', m.signedIn);
  el('togglePrivBtn').textContent = m.privacyAllowed ? '好友可见' : '已撤权';
  el('togglePrivBtn').classList.toggle('accent', m.privacyAllowed);

  el('achList').innerHTML = (m.achievements || []).map(a => {
    const pct = Math.min(100, Math.round(((a.progress || 0) / Math.max(1, a.target || 1)) * 100));
    const marks = Array.isArray(a.marks) && a.marks.length ? ' · 去重 ' + a.marks.join(', ') : '';
    return '<div class="row ' + (a.unlocked ? 'ok' : '') + '">' +
      '<div><strong>' + esc(a.icon || '🏆') + '&nbsp; ' + esc(a.name) + '</strong>' +
      '<small>' + esc(a.desc || a.key) + ' · <span class="mono">' + esc(a.progress) + '/' + esc(a.target) + '</span>' + esc(marks) + '</small>' +
      '<div class="bar"><i style="width:' + pct + '%"></i></div></div>' +
      '<button class="mini ' + (a.unlocked ? '' : 'accent') + '" data-unlock-ach="' + esc(a.id) + '" type="button">' + (a.unlocked ? '重播' : '解锁') + '</button></div>';
  }).join('');

  el('rivalsList').innerHTML = (m.rivals || []).map((r, i) =>
    '<div class="grp" style="flex-wrap:nowrap">' +
    '<input class="inp" data-rival-name="' + i + '" value="' + esc(r.nickname) + '" style="flex:1">' +
    '<input class="inp mono" data-rival-score="' + i + '" type="number" value="' + Number(r.score) + '" style="width:86px">' +
    '<button class="mini icon" data-rival-del="' + i + '" type="button" title="移除">' + ICONS.x + '</button></div>'
  ).join('') || '<div class="empty">暂无好友目标</div>';

  el('subList').innerHTML = (m.submissions || []).slice().reverse().map(s => {
    const cls = s.status === 'accepted' ? 'ok' : (s.status === 'blocked_ai' ? 'bad' : 'warn');
    const txt = s.status === 'accepted' ? '已入虚拟榜' : (s.status === 'blocked_ai' ? '演示时不计' : '游客态未记榜');
    return '<div class="row ' + cls + '"><div><strong>' + esc(s.board) + '</strong><small>' + txt + '</small></div><span class="num">' + esc(s.score) + '</span></div>';
  }).join('') || '<div class="empty">暂无提交记录</div>';

  renderLevels();
}

// First-party SDK runs, then the level messages open games send.
function renderLevels() {
  el('levelsList').innerHTML = [...(state.mock?.levels || []), ...state.levels.map(l => ({ ...l, outcome: l.outcome || l.event }))].reverse().map(l =>
    '<div class="row"><div><strong>关卡 ' + esc(l.level) + ' · 第 ' + esc(l.attempt) + ' 次</strong>' +
    '<small>' + (l.human ? '开玩' : '演示') + ' · ' + Math.round((l.durationMs || 0) / 100) / 10 + 's · 提示 ' + esc(l.hints || 0) + '</small></div>' +
    '<span class="num">' + esc(l.outcome) + '</span></div>'
  ).join('') || '<div class="empty">暂无关卡记录</div>';
}

const modeText = () => state.paused ? '已退出' : state.lastMode === 'human' ? '开玩' : '演示';
// The App's page reports codes. Their wording belongs to Studio.
function errorText(e) {
  if (e.code === 'demo-save') return '演示时写了存档：演示不能覆盖玩家的进度';
  if (e.code === 'demo-vibrate') return '演示时直接调用了 navigator.vibrate，评审会打回；改用 haptic 消息并只在开玩后触发';
  if (e.code === 'save-too-big') return '存档 ' + e.bytes + ' 字节，超过 ' + e.limit + ' 字节上限，没有保存';
  if (e.code === 'silent') return '超过 3 秒没有收到 state，App 会重载游戏（' + (e.mode === 'human' ? '开玩' : '演示') + '）';
  return e.message || JSON.stringify(e);
}

function renderHaptics() {
  el('hapticList').innerHTML = state.haptics.slice(0, 20).map(h =>
    '<div class="row ' + (h.human ? '' : 'warn') + '"><div><strong>' + esc(h.label) + '</strong><small>' + h.ts + ' · ' + (h.human ? '开玩' : '演示 · 线上不应震动') + '</small></div><span class="num">' + esc(h.via) + '</span></div>'
  ).join('');
}

window.addEventListener('message', e => {
  const msg = e.data;
  if (!msg || msg.__tpStudio !== 1) return;
  const frame = activeFrames().find(f => f.contentWindow === e.source && f.hasAttribute('src'));
  if (!frame) return;
  const src = new URL(frame.src);
  if (e.origin !== src.origin) return;
  const { kind, data } = msg;
  const viewportId = src.searchParams.get('vp');
  if (!data || typeof data !== 'object') return;
  const isMain = state.view === 'wall' ? viewportId === 'w-phone' : viewportId === 'main';

  if (kind === 'ready' && isMain) {
    state.readyMs = data.ms;
    el('readyBadge').textContent = 'ready ' + data.ms + 'ms';
    el('readyBadge').className = 'badge ' + (data.ms <= 1500 ? 'ok' : 'warn');
    el('mReady').textContent = data.ms + ' ms';
    el('mReady').className = 'v ' + (data.ms <= 1500 ? 'ok' : 'warn');
    pushLog('proto', '[' + viewportId + '] ready (' + data.ms + 'ms)');
  } else if (kind === 'state' && isMain) {
    state.maxBeatGap = data.maxGapMs || 0;
    state.lastScore = data.score ?? data.label ?? '--';
    const okBeat = state.maxBeatGap < 2000;
    el('beatBadge').textContent = '心跳 ' + (data.gapMs || 0) + 'ms';
    el('beatBadge').className = 'badge ' + (okBeat ? 'ok' : 'bad');
    el('mBeat').textContent = state.maxBeatGap + ' ms';
    el('mBeat').className = 'v ' + (okBeat ? 'ok' : 'bad');
    el('mMode').textContent = modeText() + ' / ' + state.lastScore;
  } else if (kind === 'chrome') {
    if (data.shell) renderBar(frame, data.shell);
    if (!isMain) return;
    state.lastMode = data.mode;
    state.paused = !!data.paused;
    el('takeBtn').lastElementChild.textContent = state.paused ? '继续玩' : '开玩';
    if (state.muted !== !!data.muted) { state.muted = !!data.muted; renderMute(); }
    el('shellNote').hidden = !!data.shell || state.runtimeMode === 'mock-sdk';
    el('sbxNote').hidden = !data.shell || state.runtimeMode === 'mock-sdk';
    el('takeBtn').classList.toggle('primary', data.mode !== 'human' || state.paused);
    el('mMode').textContent = modeText() + ' / ' + state.lastScore;
    if (data.safe) el('mSafe').textContent = data.safe.top + ' / ' + data.safe.bottom + ' / ' + data.safe.right;
  } else if (kind === 'error') {
    state.errors.push(data);
    el('errBadge').textContent = state.errors.length + ' 报错';
    el('errBadge').className = 'badge bad';
    el('mErr').textContent = String(state.errors.length);
    el('mErr').className = 'v bad';
    pushLog('err', '[' + viewportId + '] ' + errorText(data));
  } else if (kind === 'haptic') {
    const p = data.payload || {};
    const label = p.preset || p.kind || (p.ms ? p.ms + 'ms' : 'haptic');
    const ts = new Date().toTimeString().slice(0, 8);
    state.haptics.unshift({ label, human: data.human, via: data.via || 'msg', ts });
    if (state.haptics.length > 30) state.haptics.length = 30;
    el('hapticLast').textContent = label;
    el('hapticMeta').textContent = ts + ' · ' + (data.human ? '开玩' : '演示时不应震动');
    const box = el('hapticPulse');
    box.classList.add('lit');
    setTimeout(() => box.classList.remove('lit'), 220);
    renderHaptics();
    pushLog('haptic', 'haptic: ' + label);
  } else if (kind === 'store' && isMain) {
    const bytes = data.bytes || 0;
    const pct = Math.min(100, Math.round((bytes / (data.limit || ${SAVE_MAX_BYTES})) * 100));
    el('saveBytesLabel').textContent = bytes + ' B · ' + pct + '%';
    el('saveBar').classList.toggle('bad', bytes > (data.limit || ${SAVE_MAX_BYTES}) * 0.85);
    el('saveBar').firstElementChild.style.width = pct + '%';
    liveSave = data.data ?? null;
    if (!editingSave) el('saveEditor').value = JSON.stringify(liveSave, null, 2);
    el('backupSaveBtn').disabled = !validSave(liveSave) || !Object.keys(liveSave).length;
  } else if (kind === 'mock_state' && isMain) {
    state.mock = data;
    renderMockPanels();
  } else if (kind === 'sdk') {
    pushLog('sdk', data.api + ' ' + JSON.stringify(data));
  } else if (kind === 'level') {
    if (isMain) { state.levels.push(data); if (state.levels.length > 30) state.levels.shift(); renderLevels(); }
    pushLog('proto', 'level: ' + JSON.stringify(data));
  }
});

async function runStaticCheck() {
  el('checkResults').innerHTML = '<div class="empty">正在检查…</div>';
  try {
    const res = await studioApi('/_studio/api/check').then(r => r.json());
    const mb = n => (n / 1048576).toFixed(2) + ' MiB';
    if (res.bytes != null) {
      const est = res.initialTransfer?.estimatedBytes;
      el('mSize').textContent = est != null ? (res.bytes / 1048576).toFixed(2) + ' / ' + mb(est) : mb(res.bytes);
      el('mSize').className = 'v ' + (res.initialTransfer?.over ? 'warn' : 'ok');
    }
    const issues = res.issues || [];
    if (!issues.length) {
      el('checkResults').innerHTML = '<div class="row ok"><div><strong>全部通过</strong><small>' + (res.files || 0) + ' 个文件 · ' + mb(res.bytes || 0) + '</small></div></div>';
    } else {
      el('checkResults').innerHTML = issues.map(i =>
        '<div class="row ' + (i.level === 'block' ? 'bad' : 'warn') + '"><div><strong>' + (i.level === 'block' ? '阻断' : '提醒') + (i.path ? ' · <span class="mono">' + esc(i.path) + '</span>' : '') + '</strong>' +
        '<small>' + esc(i.message) + '</small>' +
        (i.fix ? '<small style="color:var(--fg2)">→ ' + esc(i.fix) + '</small>' : '') + '</div></div>'
      ).join('');
    }
  } catch (e) {
    el('checkResults').innerHTML = '<div class="row bad"><div><strong>预检失败</strong><small>' + esc(e.message) + '</small></div></div>';
  }
}

async function bootInfo() {
  try {
    const info = await studioApi('/_studio/api/info').then(r => r.json());
    state.info = info;
    const label = info.title || info.gameId || 'Local Game';
    el('gameTitleBadge').textContent = label;
    document.title = label + ' · Play Studio';
  } catch {}
}

function renderMute() {
  el('muteBtn').innerHTML = (state.muted ? ICONS.mute : ICONS.vol) + '<span class="lbl">' + (state.muted ? '静音' : '有声') + '</span>';
}

// 绑定事件
el('viewSingleBtn').onclick = () => { state.view = 'single'; mountStage(); };
el('viewWallBtn').onclick = () => { state.view = 'wall'; mountStage(); };
presetSelect.value = state.preset;
presetSelect.onchange = () => { state.preset = presetSelect.value; mountStage(); };
el('rtSandboxBtn').onclick = () => { state.runtimeMode = 'sandbox'; mountStage(); };
el('rtMockBtn').onclick = () => { state.runtimeMode = 'mock-sdk'; mountStage(); };
el('safeBtn').onclick = () => { state.showSafe = !state.showSafe; el('safeBtn').classList.toggle('on', state.showSafe); sendCtrl({ cmd: 'setSafe', on: state.showSafe }); };
el('railBtn').onclick = () => { state.showRail = !state.showRail; el('railBtn').classList.toggle('on', state.showRail); sendCtrl({ cmd: 'setRail', on: state.showRail }); };
el('langBtn').onclick = () => { state.lang = state.lang === 'zh-CN' ? 'en' : 'zh-CN'; mountStage(); };
el('drawerBtn').onclick = () => {
  const d = el('drawer');
  d.hidden = !d.hidden;
  el('drawerBtn').classList.toggle('on', !d.hidden);
  requestAnimationFrame(() => state.view === 'wall' ? layoutWall() : layoutSingle());
};
el('takeBtn').onclick = () => sendCtrl({ cmd: 'enterHuman' });
el('aiBtn').onclick = () => sendCtrl({ cmd: 'exitToAi' });
el('restartBtn').onclick = () => sendCtrl({ cmd: 'restart' });
el('reloadBtn').onclick = () => {
  if (state.runtimeMode === 'mock-sdk' && state.lastMode === 'human') sendCtrl({ cmd: 'reload' });
  else mountStage();
};
el('muteBtn').onclick = () => { state.muted = !state.muted; renderMute(); sendCtrl({ cmd: 'setMute', muted: state.muted }); };
el('hubBtn').onclick = () => sendCtrl({ cmd: 'openHub', tab: 'achievements' });
el('bannerHubBtn').onclick = () => sendCtrl({ cmd: 'openHub', tab: 'achievements' });
el('runCheckBtn').onclick = runStaticCheck;
el('clearLogsBtn').onclick = () => { state.logs = []; renderLogs(); };

el('copyDiagBtn').onclick = async () => {
  const report = {
    game: state.info?.title,
    runtimeMode: state.runtimeMode,
    view: state.view,
    preset: state.preset,
    lang: state.lang,
    readyMs: state.readyMs,
    maxBeatGap: state.maxBeatGap,
    errors: state.errors,
    recentLogs: state.logs.slice(0, 20),
  };
  const btn = el('copyDiagBtn');
  try {
    await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
    btn.innerHTML = ICONS.check + '<span class="lbl">已复制</span>';
    setTimeout(() => { btn.innerHTML = ICONS.copy + '<span class="lbl">复制诊断</span>'; }, 1500);
  } catch {}
};

// 对比墙放大
wallGrid.addEventListener('click', e => {
  const btn = e.target.closest('[data-zoom]');
  if (!btn) return;
  state.preset = btn.dataset.zoom;
  presetSelect.value = state.preset;
  state.view = 'single';
  mountStage();
});

// Only request the bundled guide on first use. Keep CLI prose out of the UI translation table.
const guideSearch = el('guideSearch');
const guideContent = el('guideContent');
const guideStatus = el('guideStatus');
let guideLoading = false;
async function showGuide() {
  if (guideLoading || guideContent.childElementCount) return;
  guideLoading = true;
  guideStatus.textContent = '加载中…';
  try {
    const { guide } = await studioApi('/_studio/api/guide').then(r => r.json());
    if (!guide) throw new Error('guide');
    const sections = document.createDocumentFragment();
    for (const section of guide.trim().split(/^(?=#{1,4}\\s)/m)) {
      const [title, ...body] = section.split('\\n');
      const item = document.createElement('details');
      const heading = document.createElement('summary');
      heading.textContent = title.replace(/^#+\\s*/, '');
      const article = document.createElement('article');
      article.innerHTML = esc(body.join('\\n').trim())
        .replace(/\\*\\*([^*\\n]+)\\*\\*/g, '<strong>$1</strong>')
        .replace(/\\x60([^\\x60\\n]+)\\x60/g, '<code>$1</code>');
      item.append(heading, article);
      sections.append(item);
    }
    guideContent.replaceChildren(sections);
    guideSearch.disabled = false;
    guideSearch.oninput();
  } catch {
    guideStatus.textContent = '未能读取 CLI 指南，点击指南重试。';
  } finally {
    guideLoading = false;
  }
}
guideSearch.oninput = () => {
  const query = guideSearch.value.trim().toLowerCase();
  let found = 0;
  for (const item of guideContent.children) {
    item.hidden = !item.textContent.toLowerCase().includes(query);
    item.open = !item.hidden && found === 0;
    if (!item.hidden) found++;
  }
  guideContent.parentElement.scrollTop = 0;
  guideStatus.hidden = found > 0;
  guideStatus.textContent = found ? '' : '没有匹配的章节';
};

// Tab 切换
el('tabBar').addEventListener('click', e => {
  const t = e.target.closest('.tab');
  if (!t) return;
  if (t.dataset.tab === 'guide') showGuide();
  for (const b of el('tabBar').querySelectorAll('.tab')) b.classList.toggle('on', b === t);
  for (const p of document.querySelectorAll('.pane')) p.classList.toggle('on', p.dataset.pane === t.dataset.tab);
});

// 显示档位模拟
document.addEventListener('click', e => {
  const q = e.target.closest('[data-q]');
  if (!q) return;
  for (const b of document.querySelectorAll('[data-q]')) b.classList.toggle('accent', b === q);
  sendCtrl({ cmd: 'setQuality', quality: q.dataset.q });
});

// 成就
el('achList').addEventListener('click', e => {
  const btn = e.target.closest('[data-unlock-ach]');
  if (btn) sendCtrl({ cmd: 'triggerAch', id: btn.dataset.unlockAch });
});
el('resetAchBtn').onclick = () => sendCtrl({ cmd: 'resetAch' });
el('addAchBtn').onclick = () => {
  const key = el('newAchKey').value.trim();
  const name = el('newAchName').value.trim() || key;
  const kind = el('newAchKind').value;
  const target = Math.max(1, Number(el('newAchTarget').value) || 1);
  if (!key) { el('newAchKey').focus(); return; }
  sendCtrl({ cmd: 'addAch', ach: { id: key, key, name, desc: '自定义测试成就 (' + kind + ')', kind, target, icon: '🏅' } });
  el('newAchKey').value = '';
  el('newAchName').value = '';
};

// 好友目标
function syncRivalsFromDom() {
  if (!state.mock) return;
  const list = state.mock.rivals.map((r, i) => ({
    ...r,
    nickname: el('rivalsList').querySelector('[data-rival-name="' + i + '"]')?.value || r.nickname,
    score: Number(el('rivalsList').querySelector('[data-rival-score="' + i + '"]')?.value) || 0,
  }));
  sendCtrl({ cmd: 'updateRivals', rivals: list });
}
el('rivalsList').addEventListener('change', syncRivalsFromDom);
el('rivalsList').addEventListener('click', e => {
  const del = e.target.closest('[data-rival-del]');
  if (!del || !state.mock) return;
  const idx = Number(del.dataset.rivalDel);
  const next = state.mock.rivals.filter((_, i) => i !== idx);
  sendCtrl({ cmd: 'updateRivals', rivals: next });
});
el('addRivalBtn').onclick = () => {
  if (!state.mock) return;
  const next = [...state.mock.rivals, { id: 'f' + Date.now(), nickname: '好友 ' + (state.mock.rivals.length + 1), score: 500, avatarColor: '#10b981' }];
  sendCtrl({ cmd: 'updateRivals', rivals: next });
};
el('nickInput').onchange = () => sendCtrl({ cmd: 'setAccount', nickname: el('nickInput').value });
el('toggleSignBtn').onclick = () => state.mock && sendCtrl({ cmd: 'setAccount', signedIn: !state.mock.signedIn });
el('togglePrivBtn').onclick = () => state.mock && sendCtrl({ cmd: 'setAccount', privacyAllowed: !state.mock.privacyAllowed });

// Back up the latest game report, never a half-edited JSON draft.
let liveSave, editingSave = false;
const backupKey = () => 'tp:checkpoint:' + GAME_KEY + ':' + state.runtimeMode;
const saveNotice = text => { el('saveNotice').textContent = text; };
const validSave = value => value && typeof value === 'object' && !Array.isArray(value)
  && new TextEncoder().encode(JSON.stringify(value)).length <= ${SAVE_MAX_BYTES};
function readBackup() {
  try {
    const item = JSON.parse(localStorage.getItem(backupKey()));
    if (item && validSave(item.data) && Number.isFinite(item.at)) return item;
  } catch { saveNotice('无法读取本地备份'); }
  return null;
}
function showBackup() {
  const item = readBackup();
  el('restoreSaveBtn').disabled = el('removeBackupBtn').disabled = !item;
  el('backupTime').textContent = item ? '备份时间 · ' + new Date(item.at).toLocaleString() : '备份仅保存在当前浏览器和预览地址';
}
function confirmSave(question) {
  const dialog = el('saveDialog');
  el('saveQuestion').textContent = question;
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.onclose = () => resolve(dialog.returnValue === 'ok');
    dialog.showModal();
  });
}
function resetSaveView() {
  if (el('saveDialog').open) el('saveDialog').close('cancel');
  liveSave = null;
  editingSave = false;
  el('saveEditor').value = '';
  el('backupSaveBtn').disabled = true;
  el('saveBytesLabel').textContent = '—';
  el('saveBar').firstElementChild.style.width = '0%';
  saveNotice('');
  showBackup();
}
function replaceSave(value) {
  editingSave = false;
  saveNotice('');
  sendCtrl(value === null ? { cmd: 'clearStore' } : { cmd: 'setStore', value });
}
el('saveEditor').oninput = () => { editingSave = true; };
el('backupSaveBtn').onclick = async () => {
  const checkpoint = liveSave;
  if (!validSave(checkpoint) || (readBackup() && !await confirmSave('覆盖已有备份？'))) return;
  try {
    localStorage.setItem(backupKey(), JSON.stringify({ at: Date.now(), data: checkpoint }));
    saveNotice('已备份游戏进度');
    showBackup();
  } catch { saveNotice('备份失败，请检查浏览器存储空间'); }
};
el('restoreSaveBtn').onclick = async () => {
  const item = readBackup();
  if (item && await confirmSave('用备份替换当前进度并重新加载？')) replaceSave(item.data);
};
el('removeBackupBtn').onclick = async () => {
  if (!await confirmSave('删除这份备份？当前进度不变。')) return;
  try { localStorage.removeItem(backupKey()); saveNotice(''); showBackup(); }
  catch { saveNotice('删除备份失败'); }
};
el('applySaveBtn').onclick = () => {
  try {
    const val = JSON.parse(el('saveEditor').value);
    if (!validSave(val)) return saveNotice('请输入上限内的 JSON 对象，重置请用清空按钮');
    replaceSave(val);
  } catch (e) { saveNotice('存档 JSON 格式错误：' + e.message); }
};
el('clearSaveBtn').onclick = async () => {
  if (await confirmSave('清空当前进度并重新加载？备份会保留。')) replaceSave(null);
};

// 日志过滤
el('logFilters').addEventListener('click', e => {
  const b = e.target.closest('[data-f]');
  if (!b) return;
  state.logFilter = b.dataset.f;
  for (const x of el('logFilters').querySelectorAll('[data-f]')) x.classList.toggle('accent', x === b);
  renderLogs();
});

// 试玩由手机端 Cindy 的预览卡片发起。
el('phoneBtn').onclick = () => { el('phoneModal').hidden = false; };
el('closePhoneBtn').onclick = () => { el('phoneModal').hidden = true; };
el('phoneModal').onclick = e => { if (e.target === el('phoneModal')) el('phoneModal').hidden = true; };
document.addEventListener('keydown', e => { if (e.key === 'Escape') el('phoneModal').hidden = true; });

// SSE 热重载
try {
  const es = new EventSource('/_studio/events?game=' + GAME_KEY);
  es.addEventListener('moved', () => {
    es.close();
    location.reload();
  });
  es.addEventListener('open', async () => {
    // A restarted server for the same game has a new API token.
    try {
      if ((await studioApi('/_studio/api/info')).status === 403) {
        es.close();
        location.reload();
      }
    } catch {}
  });
  es.addEventListener('look', () => {
    lookWhich = 'cover';
    delete el('lkWhich').dataset.seen;
    loadLook();
    const b = el('lkAskBtn');
    b.disabled = false;
    b.textContent = '让 AI 生成并设置封面';
  });
  es.addEventListener('quality', e => {
    const meter = el('pfMeter');
    if (!meter) return;
    const p = JSON.parse(e.data);
    meter.max = p.total;
    meter.value = p.completed;
    el('pfCount').textContent = p.completed + ' / ' + p.total;
  });
  es.addEventListener('reload', () => {
    el('hotBadge').textContent = '已重载 ' + new Date().toTimeString().slice(0, 8);
    state.errors = [];
    el('errBadge').textContent = '0 报错';
    el('errBadge').className = 'badge';
    el('mErr').textContent = '0';
    el('mErr').className = 'v ok';
    mountStage();
    bootInfo();
    runStaticCheck();
  });
} catch {}

window.addEventListener('resize', () => state.view === 'wall' ? layoutWall() : layoutSingle());

// ── 本地自检（taptap-play quality）──────────────
const QA_AREAS = { controls: '操作', visual: '画面', depth: '深度', playability: '可玩性', tech: '技术' };
const fmtB = n => n >= 1048576 ? (n / 1048576).toFixed(2) + ' MiB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : Math.max(0, n) + ' B';
const shortId = id => String(id || '').slice(0, 8);
function renderQuality(r) {
  if (!r) return;
  if (r.ok === false && !r.observations) {
    el('pfBody').innerHTML = '<div class="row warn"><div><strong>自检没能跑完</strong><small>' + esc(r.message || r.error || '未知原因') + '</small></div></div>';
    return;
  }
  const obs = r.observations || [];
  const fix = obs.filter(o => o.level === 'fix'), con = obs.filter(o => o.level === 'consider'), notes = obs.filter(o => o.level === 'note');
  const browserUsed = !(r.browser && r.browser.used === false);
  const blocked = r.check?.blocking > 0;
  const coverOnly = blocked && r.check.blocking === 1 && r.check.blockingIds?.[0] === 'config.cover';
  const cls = r.stale ? 'warn' : blocked ? 'fail' : !browserUsed || r.partial ? 'warn' : fix.length ? 'fail' : con.length ? 'warn' : 'pass';
  const head = r.stale ? '内容已更改，请重新检查' : r.partial ? '自检尚未完成' : coverOnly ? '发布前请设置合规封面' : blocked ? '发布前请先修复静态检查问题' : !browserUsed ? '没能在浏览器里试玩' : fix.length ? '实测到 ' + fix.length + ' 个值得先修的问题' : con.length ? '没有必须修的，' + con.length + ' 条可以看看' : '没有实测到问题';
  const when = r.checkedAt ? new Date(r.checkedAt).toTimeString().slice(0, 5) : '';
  const sizes = (r.sizes || []).filter(z => !z.skipped);
  const sub = (r.quick ? '快速 · ' : '完整 · ') + sizes.length + ' 个尺寸' + (when ? ' · ' + when : '') + (r.durationMs ? ' · ' + Math.round(r.durationMs / 1000) + ' 秒' : '') + (blocked || r.stale || r.partial ? '' : ' · 只是建议，不拦发布');
  let html = '<div class="pf-verdict ' + cls + '"><i class="big"></i><div><b>' + esc(head) + '</b><small>' + esc(sub) + '</small></div></div>';
  if (r.partial && !r.stale) html += '<button id="pfResume" type="button" class="mini accent">补测剩余尺寸</button>';
  if (!browserUsed && r.browser && r.browser.reason) html += '<div class="hint">' + esc(r.browser.reason) + '</div>';
  if (r.transfer) {
    const t = r.transfer;
    html += '<div class="hint">首屏估算 ' + fmtB(t.estimatedBytes) + ' / ' + fmtB(t.limitBytes) + (t.over ? '，超过推荐上限（申请推荐会被退回，不影响直发 /p/ 链接）。' : '。') + '</div>';
  }
  if (r.check && r.check.blocking) html += '<div class="row bad"><div><strong>静态检查有 ' + r.check.blocking + ' 项会拦发布</strong><small>' + esc((r.check.blockingIds || []).join(', ')) + '</small></div></div>';
  const sp = r.sincePrevious;
  if (sp) {
    const chips = [];
    if (sp.resolved && sp.resolved.length) chips.push('<span class="chip ok">已修好 ' + sp.resolved.length + '</span>');
    if (sp.new && sp.new.length) chips.push('<span class="chip bad">新出现 ' + sp.new.length + '</span>');
    if (sp.stillOpen && sp.stillOpen.length) chips.push('<span class="chip warn">仍存在 ' + sp.stillOpen.length + '</span>');
    if (sp.notRetested && sp.notRetested.length) chips.push('<span class="chip">没复测 ' + sp.notRetested.length + '</span>');
    if (chips.length) html += '<div class="pf-group">和上一次比</div><div class="chips">' + chips.join('') + '</div>';
  }
  if (sp && sp.resolved && sp.resolved.length) html += '<div class="hint">已修好：' + sp.resolved.map(esc).join('、') + '</div>';
  const tagOf = id => !sp ? '' : (sp.new || []).includes(id) ? '<em class="new">新出现</em>' : (sp.stillOpen || []).includes(id) ? '<em class="old">上次也有</em>' : '';
  const block = (title, list) => {
    if (!list.length) return '';
    return '<div class="pf-group">' + title + '</div>' + list.map(o =>
      '<div class="ob ' + esc(o.level) + '"><div class="h"><i></i><span>' + esc(o.title || o.id) + '</span>' + tagOf(o.id) + '<code>' + esc(QA_AREAS[o.area] || o.area || '') + '</code></div>' +
      (o.finding ? '<div class="m">' + esc(o.finding) + '</div>' : '') +
      (o.suggestion ? '<div class="f">→ ' + esc(o.suggestion) + '</div>' : '') +
      (o.retest ? '<div class="r">复测：' + esc(o.retest) + '</div>' : '') + '</div>').join('');
  };
  html += block('先修', fix) + block('可以看看', con) + block('记录', notes);
  const shots = [];
  for (const z of sizes) for (const x of (z.shots || [])) shots.push({ z, x });
  if (shots.length) {
    html += '<div class="pf-group">截图</div><div class="shots">' + shots.slice(0, 15).map(({ z, x }) =>
      '<a href="' + qualityPath + 'shots/' + encodeURIComponent(x.file) + '" target="_blank" rel="noopener"><img loading="lazy" src="' + qualityPath + 'shots/' + encodeURIComponent(x.file) + '" alt=""><span>' + esc((z.label || z.name || '') + ' · ' + (x.label || '')) + '</span></a>').join('') + '</div>';
  }
  if ((r.unverified || []).length) html += '<div class="pf-group">没能自动验证</div>' + r.unverified.map(u => '<div class="hint">' + esc(u.what) + (u.how ? ' → ' + esc(u.how) : '') + '</div>').join('');
  if ((r.playQuestions || []).length) html += '<div class="pf-group">拿手机自己玩一下</div>' + r.playQuestions.map(q => '<div class="hint"><b>' + esc(q.areaLabel ? QA_AREAS[q.area] || q.areaLabel : '') + '</b> ' + esc(q.ask || q.title) + '</div>').join('');
  if (r.files && r.files.report) html += '<div class="hint"><a class="link" href="' + qualityPath + 'report.html" target="_blank" rel="noopener">打开完整报告</a></div>';
  el('pfBody').innerHTML = html;
  if (el('pfResume')) el('pfResume').onclick = () => runQualityCheck(r.quick, true);
}
async function runQualityCheck(quick, resume = false) {
  el('pfFullBtn').disabled = true; el('pfQuickBtn').disabled = true;
  el('pfBody').innerHTML = '<div class="pf-verdict"><span class="spin"></span><div><b>正在试玩</b><progress id="pfMeter" class="pf-meter"></progress> <small id="pfCount"></small></div></div>';
  try {
    const r = await studioApi('/_studio/api/quality?quick=' + Number(quick) + '&resume=' + Number(resume)).then(x => x.json());
    renderQuality(r);
    const n = (r.observations || []).filter(o => o.level === 'fix').length;
    if (!r.error && !r.partial && !r.stale) pushLog('proto', '自检完成：' + n + ' 个值得先修的问题');
  } catch (e) {
    el('pfBody').innerHTML = '<div class="row bad"><div><strong>自检失败</strong><small>' + esc(e.message) + '</small></div></div>';
  } finally {
    el('pfFullBtn').disabled = false; el('pfQuickBtn').disabled = false;
  }
}
el('pfFullBtn').onclick = () => runQualityCheck(false);
el('pfQuickBtn').onclick = () => runQualityCheck(true);
studioApi('/_studio/api/quality?cached=1').then(x => x.json()).then(r => { if (r && r.cached && !el('pfFullBtn').disabled) renderQuality(r); }).catch(() => {});

// ── 版本：试玩链接、历史、对比 ─────────────────────
const CHECK_ZH = { pending: '检查中', running: '检查中', passed: '已过检查', manual: '等人工复核', superseded: '已被替换', rejected: '没过检查' };
const VER_ERR = {
  no_project: '这个游戏还没发布过。发布后这里会显示试玩链接和版本历史。',
  auth_required: '还没连接 TapTap Play 账号。在对话里让 AI 发布一次，按卡片完成授权。',
  login_required: '还没连接 TapTap Play 账号。在对话里让 AI 发布一次，按卡片完成授权。',
  token_invalid: '账号授权过期了。在对话里让 AI 重新登录。',
  authorization_pending: '账号授权还没完成，请在授权卡片上确认。',
  history_unavailable: '平台还没开放版本历史，发布和回退照常可用。',
  playtest_unavailable: '平台还没开放试玩链接，发布照常可用。',
  network_error: '连不上 TapTap Play，检查网络后点刷新。',
};
const cliErr = r => r && r.ok === false ? (VER_ERR[r.error] || r.message || r.error || '读取失败') : '';
const SKIP_NOTE = { binary: '图片等二进制文件不能逐行对比，看上面的大小变化；要细看就让 AI 把两个版本都拉下来。', too_big: '文件超过 200 KB，这里不逐行显示；要细看就让 AI 把两个版本都拉下来对比。', too_long: '改动太多，这里显示不下；要细看就让 AI 把两个版本都拉下来对比。' };
function fmtTime(t) { if (!t) return ''; const d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + d.toTimeString().slice(0, 5); }
function renderTestBuild(tb, note) {
  if (tb && tb.url && (tb.channel === 'p' || tb.channel === 'g')) {
    return '<a class="link" href="' + esc(tb.url) + '" target="_blank" rel="noopener">' + esc(tb.url) + '</a>' +
      '<div class="hint">' + (tb.channel === 'g' ? '当前推荐版' : '公开社区版') + ' · ' + esc(shortId(tb.snapshot)) + '</div>';
  }
  if (!tb) return '<div class="empty">' + esc(note || '当前没有试玩链接。') + '</div>';
  return '<a class="link" href="' + esc(tb.url) + '" target="_blank" rel="noopener">' + esc(tb.url) + '</a>' +
    '<div class="hint">版本 ' + esc(shortId(tb.snapshot)) + (tb.check ? ' · ' + esc(CHECK_ZH[tb.check] || tb.check) : '') + (tb.expiresAt ? ' · ' + fmtTime(tb.expiresAt) + ' 过期' : tb.expiresAt === null ? ' · 不设到期时间' : '') + '。拿到链接的人能玩这一版，不用等推荐评审，也不会出现在信息流。</div>';
}
let verLoaded = false;
async function loadVersions() {
  verLoaded = true;
  el('verTest').innerHTML = '<div class="empty"><span class="spin"></span></div>';
  el('verList').innerHTML = '<div class="empty"><span class="spin"></span></div>';
  const [pt, hist] = await Promise.all([
    studioApi('/_studio/api/playtest').then(x => x.json()).catch(e => ({ ok: false, message: e.message })),
    studioApi('/_studio/api/history').then(x => x.json()).catch(e => ({ ok: false, message: e.message })),
  ]);
  el('verTest').innerHTML = cliErr(pt) ? '<div class="empty">' + esc(cliErr(pt)) + '</div>' : renderTestBuild(pt.testBuild, (pt.next || [])[0]);
  if (cliErr(hist)) { el('verList').innerHTML = cliErr(hist) === cliErr(pt) ? '' : '<div class="empty">' + esc(cliErr(hist)) + '</div>'; el('verLive').textContent = ''; return; }
  const items = hist.items || [];
  el('verLive').textContent = hist.live ? '线上 ' + shortId(hist.live) : '';
  if (!items.length) { el('verList').innerHTML = '<div class="empty">还没有发布过的版本。</div>'; return; }
  el('verList').innerHTML = items.map((x, i) =>
    '<div class="ver"><span class="id">' + esc(shortId(x.id)) + (x.live ? ' <span class="chip ok">线上</span>' : '') + (x.recommended ? ' <span class="chip">推荐过</span>' : '') + '</span>' +
    '<span class="acts">' + (i < items.length - 1 ? '<button class="mini" data-diff="' + esc(x.id) + '" type="button">改动</button>' : '') + '<button class="mini" data-try="' + esc(x.id) + '" type="button">试玩</button></span>' +
    '<span class="t">' + esc(fmtTime(x.createdAt)) + (x.check ? ' · ' + esc(CHECK_ZH[x.check] || x.check) : '') + (x.bytes ? ' · ' + fmtB(x.bytes) : '') + '</span></div>').join('');
}
let diffCtx = null;
async function loadDiff(snap, opts) {
  opts = opts || {};
  el('verDiffCard').hidden = false;
  if (!opts.show && !opts.summary) el('verDiff').innerHTML = '<div class="empty"><span class="spin"></span></div>';
  const qs = new URLSearchParams();
  if (opts.from && opts.to) { qs.set('from', opts.from); qs.set('to', opts.to); } else qs.set('from', snap);
  if (opts.summary) qs.set('summary', '1');
  if (opts.show) qs.set('show', opts.show);
  const r = await studioApi('/_studio/api/diff?' + qs).then(x => x.json()).catch(e => ({ ok: false, message: e.message }));
  if (cliErr(r)) { el('verDiff').innerHTML = '<div class="empty">' + esc(cliErr(r)) + '</div>'; return; }
  diffCtx = { from: r.from, to: r.to };
  el('verDiffHead').textContent = shortId(r.from) + ' → ' + shortId(r.to);
  const c = r.counts || {};
  let html = '<div class="chips"><span class="chip ok">新增 ' + (c.added || 0) + '</span><span class="chip warn">修改 ' + (c.modified || 0) + '</span><span class="chip bad">删除 ' + (c.deleted || 0) + '</span>' + (r.bytes ? '<span class="chip">' + fmtB(r.bytes.before) + ' → ' + fmtB(r.bytes.after) + '</span>' : '') + '</div>';
  const sm = r.summary || {};
  if (sm.status === 'ready' && sm.text) html += '<div class="ob"><div class="m">' + esc(sm.text) + '</div><div class="r">AI 根据部分改动写的，可能不准；以文件列表为准。</div></div>';
  else if (sm.status === 'pending') html += '<div class="hint">小结还在生成，过一会儿再点一次。</div><button class="mini" id="verSumBtn" type="button">再看一次小结</button>';
  else if ((r.files || []).length) html += '<button class="mini" id="verSumBtn" type="button">生成改动小结</button>';
  const CH = { added: '+', deleted: '−', modified: '~' };
  html += (r.files || []).map(f => '<div class="diff-file ' + esc(f.change) + '" data-show="' + esc(f.path) + '"><b>' + (CH[f.change] || '·') + '</b><span>' + esc(f.path) + '</span></div>').join('');
  if (r.patch) {
    const pt = r.patch;
    html += '<div class="pf-group">' + esc(pt.path) + '</div>';
    if (pt.skipped) html += '<div class="hint">' + esc(SKIP_NOTE[pt.skipped] || pt.note || '这个文件没法逐行显示。') + '</div>';
    else html += '<div class="patch">' + (pt.lines || []).map(l => {
      const k = l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : l === '…' ? 'gap' : '';
      return '<span class="' + k + '">' + esc(l) + '</span>';
    }).join('<br>') + '</div>';
  }
  el('verDiff').innerHTML = html;
  const sb = el('verSumBtn');
  if (sb) sb.onclick = () => { sb.disabled = true; sb.textContent = '生成中…'; loadDiff(null, { from: diffCtx.from, to: diffCtx.to, summary: true }); };
}
el('verList').addEventListener('click', async e => {
  const d = e.target.closest('[data-diff]');
  if (d) return loadDiff(d.dataset.diff);
  const t = e.target.closest('[data-try]');
  if (t) {
    t.disabled = true;
    const r = await studioApi('/_studio/api/playtest?snapshot=' + encodeURIComponent(t.dataset.try)).then(x => x.json()).catch(e2 => ({ ok: false, message: e2.message }));
    t.disabled = false;
    el('verTest').innerHTML = cliErr(r) ? '<div class="empty">' + esc(cliErr(r)) + '</div>' : renderTestBuild(r.testBuild, (r.next || [])[0]);
    if (r.testBuild && r.testBuild.url) window.open(r.testBuild.url, '_blank', 'noopener');
  }
});
el('verDiff').addEventListener('click', e => {
  const f = e.target.closest('[data-show]');
  if (f && diffCtx) loadDiff(null, { from: diffCtx.from, to: diffCtx.to, show: f.dataset.show });
});
el('verReloadBtn').onclick = loadVersions;
el('tabBar').addEventListener('click', e => { const t = e.target.closest('.tab'); if (t && t.dataset.tab === 'versions' && !verLoaded) loadVersions(); });

// ── 上架外观 ─────────────────────────────
const LOOK_NOTE = {
  'cover.invalid': '请检查封面图片和文件格式。',
  'cover.size': '封面超过 300 KB，发布会被拦下。',
  'cover.ratio': '封面不是 3:4，App 里会被裁掉一部分。',
  'cover.small': '封面小于 450 × 600，在大屏上会发糊。',
  'cover.missing': '发布前请添加一张本作的封面图。',
  'cover.template': '模板封面不能发布，请换成本作的画面。',
  'poster.bad': '底色要写成 #rrggbb，比如 #101826。',
  'mark.bad': '标识要 1 到 4 个字符，最好是一个表情。',
};
let look = null, lookWhich = 'cover', lookStamp = Date.now();
function cssUrl(u) { return 'url("' + String(u).replace(/[^\\w\\/?=.:&-]/g, '') + '")'; }
function renderLook(issues) {
  if (!look) return;
  const hasDraft = !!look.draft;
  if (!hasDraft) lookWhich = 'cover';
  el('lkWhich').hidden = !hasDraft;
  for (const b of el('lkWhich').querySelectorAll('[data-which]')) b.classList.toggle('accent', b.dataset.which === lookWhich);
  const showDraft = lookWhich === 'draft' && hasDraft;
  el('lkDraftActs').hidden = !showDraft;
  el('lkDraftNotice').hidden = !showDraft;
  el('lkDraftNotice').textContent = showDraft ? '草稿预览 · 尚未采用' : '';
  const imageQuery = '?game=' + GAME_KEY + '&t=' + lookStamp;
  const img = showDraft ? '/_studio/look/draft' + imageQuery : (look.cover ? '/_studio/look/cover' + imageQuery : '');
  const poster = look.posterValid ? look.poster : '#27272a';
  const mark = look.mark || '🎮';
  const title = look.title || '—';
  el('lkCv').style.setProperty('--poster', poster);
  el('lkCv').innerHTML = (img ? '<img alt="" src="' + img + '">' : '<span>' + esc(mark) + '</span>') + (look.category ? '<span class="tag">' + esc((look.categoryLabel && look.categoryLabel[UI_LANG === 'en' ? 'en' : 'zh-CN']) || look.category) + '</span>' : '');
  el('lkName').textContent = title;
  el('lkLoad').style.setProperty('--poster', poster);
  el('lkLoad').style.setProperty('--cover', img ? cssUrl(img) : 'none');
  el('lkLoad').innerHTML = '<div class="lk-tile">' + (img ? '' : esc(mark)) + '</div><b>' + esc(title) + '</b><small>加载中…</small>';
  if (hasDraft) el('lkDraftMeta').textContent = look.draft.width + '×' + look.draft.height + ' · ' + fmtB(look.draft.bytes);
  const c = look.cover;
  const coverText = c ? '<span class="mono">' + esc(look.coverPath) + '</span><span class="aux">' + (c.width ? c.width + '×' + c.height + ' · ' : '') + fmtB(c.bytes) + ' / 300 KB</span>' : '<span class="aux">' + esc(look.coverPath || '未设置') + '</span>';
  el('lkFacts').innerHTML =
    '<div class="lk-fact"><span>封面</span><span class="v">' + coverText + '</span></div>' +
    '<div class="lk-fact"><span>底色</span><span class="v"><i class="lk-sw" style="background:' + esc(poster) + '"></i><span class="mono">' + esc(look.poster || '未设置') + '</span><span class="aux">加载时铺满</span></span></div>' +
    '<div class="lk-fact"><span>标识</span><span class="v"><span class="lk-mark">' + esc(look.mark || '—') + '</span><span class="aux">封面加载不出来时显示</span></span></div>';
  const notes = [];
  if (!c) notes.push(['bad', 'cover.missing']);
  for (const n of (c && c.notes) || []) notes.push([n.level === 'block' ? 'bad' : 'warn', n.id]);
  if (!look.posterValid) notes.push(['bad', 'poster.bad']);
  if (!look.markValid) notes.push(['bad', 'mark.bad']);
  el('lkNotes').innerHTML = notes.map(([cls, id]) => '<div class="row ' + cls + '"><div><strong>' + esc(LOOK_NOTE[id]) + '</strong></div></div>').join('');
}
let lookIssues = [];
let lookRequest = 0;
async function loadLook() {
  const request = ++lookRequest;
  try {
    const [l, chk] = await Promise.all([
      studioApi('/_studio/api/look').then(x => x.json()),
      studioApi('/_studio/api/check').then(x => x.json()).catch(() => ({})),
    ]);
    if (request !== lookRequest) return;
    look = l; lookStamp = Date.now(); lookIssues = chk.issues || [];
    if (look.draft && (!look.cover || look.draft.mtimeMs >= look.cover.mtimeMs) && lookWhich === 'cover' && !el('lkWhich').dataset.seen) { lookWhich = 'draft'; el('lkWhich').dataset.seen = '1'; }
    if (!look.draft) delete el('lkWhich').dataset.seen;
    renderLook(lookIssues);
  } catch {}
}
el('lkWhich').addEventListener('click', e => { const b = e.target.closest('[data-which]'); if (!b) return; lookWhich = b.dataset.which; renderLook(lookIssues); });
async function lookPost(op, btn) {
  btn.disabled = true;
  const result = el('lkResult');
  result.textContent = '';
  try {
    const response = await studioApi('/_studio/api/look/' + op + '?draft=' + encodeURIComponent(look.draft.id), { method: 'POST' });
    if (response.status === 409) result.textContent = '草稿已变更，请查看当前封面和草稿。';
    else if (!response.ok) throw new Error(String(response.status));
  } catch { result.textContent = '未能确认操作结果，请查看当前封面和草稿。'; }
  btn.disabled = false;
  await loadLook();
}
el('lkApplyBtn').onclick = () => lookPost('apply', el('lkApplyBtn'));
el('lkDiscardBtn').onclick = () => lookPost('discard', el('lkDiscardBtn'));
el('lkAskBtn').onclick = async () => {
  const b = el('lkAskBtn');
  b.disabled = true;
  try {
    const response = await studioApi('/_studio/api/look/ask', { method: 'POST' });
    if (!response.ok) throw new Error(String(response.status));
    b.textContent = '正在生成，完成后会更新上方的封面';
  } catch { b.disabled = false; }
};
el('tabBar').addEventListener('click', e => { const t = e.target.closest('.tab'); if (t && t.dataset.tab === 'look') loadLook(); });

renderMute();
renderLogs();
bootInfo();
if (qp.get('tab')) { const t = el('tabBar').querySelector('[data-tab="' + qp.get('tab') + '"]'); if (t) t.click(); }
mountStage();
runStaticCheck();
</script>
</body>
</html>`;
}

module.exports = { renderStudioWorkbenchHtml };
