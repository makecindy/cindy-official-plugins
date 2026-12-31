'use strict';

// 远程查看用的「评审 5 尺寸」：另一台电脑或手机上的 Cindy 经自己的通道按需取文件，只能取同一地址下的内容。
// 所以这里不带工作台的接口和实时刷新，五个尺寸都直接嵌同源的 /_m/ 游戏文件。
// 手机上的预览不允许内嵌页面，嵌不进去就直接换成单屏试玩。
// 侧边栏较窄时三台手机排一行，折叠屏和横屏各占一行，不留空格子。

const { MOBILE_SIZES, DUO_SIZES } = require('./policy.cjs');
const viewport = (id, preset, zh, en, [w, h], span) => ({ id, preset, zh, en, w, h, span });
const VIEWPORTS = [
  viewport('w-se', 'se', '小屏', 'Small', MOBILE_SIZES[0], 2),
  viewport('w-phone', 'iphone', '手机', 'Phone', MOBILE_SIZES[1], 2),
  viewport('w-max', 'pro-max', '大屏手机', 'Large phone', MOBILE_SIZES[2], 2),
  viewport('w-fold', 'duo-open', '折叠展开', 'Unfolded', DUO_SIZES[0], 3),
  viewport('w-land', 'duo-land', '横屏', 'Landscape', DUO_SIZES[1], 3),
];

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderRemoteWallHtml({ ui, title } = {}) {
  const en = ui === 'en';
  const L = (zh, english) => (en ? english : zh);
  const name = String(title || '').trim();
  const cards = VIEWPORTS.map(v =>
    `<section class="card s${v.span}"><header><b>${esc(L(v.zh, v.en))}</b><small>${v.w}×${v.h} · <span data-pct></span></small></header>` +
    `<div class="vp"><div class="scaler" data-w="${v.w}" data-h="${v.h}"><iframe title="${esc(L(v.zh, v.en))}"></iframe></div></div></section>`
  ).join('');
  return `<!doctype html>
<html lang="${en ? 'en' : 'zh-CN'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(name ? `${name} · ${L('评审 5 尺寸', '5 review sizes')}` : L('评审 5 尺寸', '5 review sizes'))}</title>
<style>
  :root{color-scheme:dark;--bg:#0b0b0d;--panel:#111113;--line:rgba(255,255,255,.07);--fg:#ededef;--fg2:#a1a1aa;--fg3:#6b6b74;--hover:#1f1f23;
    --mono:"SF Mono",ui-monospace,"JetBrains Mono",Menlo,Consolas,monospace;--shadow:0 0 0 1px rgba(0,0,0,.5),0 24px 48px -12px rgba(0,0,0,.65);}
  @media (prefers-color-scheme: light){:root{color-scheme:light;--bg:#f7f7f8;--panel:#fff;--line:rgba(0,0,0,.07);--fg:#18181b;--fg2:#52525b;--fg3:#8e8e96;--hover:#ebebee;
    --shadow:0 0 0 1px rgba(0,0,0,.08),0 18px 40px -14px rgba(0,0,0,.28);}}
  *{box-sizing:border-box}
  html,body{margin:0;height:100%;background:var(--bg);color:var(--fg);font:12px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;font-feature-settings:"tnum" 1;}
  body{display:flex;flex-direction:column;}
  .bar{flex:none;height:40px;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 12px;background:var(--panel);border-bottom:1px solid var(--line);}
  .bar h1{margin:0;min-width:0;font-size:13px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .bar h1 span{color:var(--fg3);font-weight:400;margin-left:8px;}
  .bar a{flex:none;height:28px;display:inline-flex;align-items:center;padding:0 10px;border-radius:8px;color:var(--fg2);font-size:12px;font-weight:500;text-decoration:none;}
  .bar a:hover{background:var(--hover);color:var(--fg);}
  .bar a:focus-visible{outline:2px solid var(--fg3);outline-offset:1px;}
  main{flex:1;min-height:0;padding:14px 16px 16px;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));grid-template-rows:repeat(2,minmax(0,1fr));gap:14px 18px;}
  .card{display:flex;flex-direction:column;min-width:0;min-height:0;}
  .card.s2{grid-column:span 2;}
  .card.s3{grid-column:span 3;}
  .card header{flex:none;height:24px;display:flex;align-items:center;gap:6px;padding:0 2px;font-size:12px;white-space:nowrap;overflow:hidden;}
  .card header b{font-weight:500;color:var(--fg2);}
  .card header small{color:var(--fg3);font-family:var(--mono);font-size:11px;}
  .vp{flex:1;min-height:0;position:relative;overflow:hidden;}
  .scaler{position:absolute;left:50%;top:50%;background:#000;box-shadow:var(--shadow);border-radius:12px;overflow:hidden;transform-origin:center center;}
  .scaler iframe{width:100%;height:100%;border:0;display:block;}
  @media (max-width:720px){
    main{grid-template-rows:none;grid-auto-rows:300px;overflow-y:auto;gap:12px 14px;}
    .card.s3{grid-column:span 6;}
  }
</style>
</head>
<body>
<div class="bar"><h1>${esc(name || 'TapTap Play')}<span>${esc(L('评审 5 尺寸', '5 review sizes'))}</span></h1><a href="/_m/index.html">${esc(L('单屏试玩', 'Play single'))}</a></div>
<main>${cards}</main>
<script>
(function () {
  var playUrl = document.querySelector('.bar a').href;
  function layout() {
    document.querySelectorAll('.card').forEach(function (card) {
      var vp = card.querySelector('.vp'), sc = card.querySelector('.scaler');
      var w = Number(sc.dataset.w), h = Number(sc.dataset.h);
      var scale = Math.max(0.1, Math.min((vp.clientWidth - 4) / w, (vp.clientHeight - 4) / h, 1));
      sc.style.width = w + 'px';
      sc.style.height = h + 'px';
      sc.style.transform = 'translate(-50%,-50%) scale(' + scale.toFixed(4) + ')';
      card.querySelector('[data-pct]').textContent = Math.round(scale * 100) + '%';
    });
  }
  var single = false;
  // Only fall back when the game entry is blocked, not when an embedded game opens another URL.
  document.addEventListener('securitypolicyviolation', function (event) {
    if (single || event.disposition !== 'enforce' || event.effectiveDirective !== 'frame-src' || event.blockedURI !== playUrl) return;
    single = true;
    location.replace(playUrl);
  });
  document.querySelectorAll('iframe').forEach(function (frame) { frame.src = playUrl; });
  addEventListener('resize', layout);
  layout();
})();
</script>
</body>
</html>`;
}

module.exports = { renderRemoteWallHtml, REMOTE_WALL_VIEWPORTS: VIEWPORTS };
