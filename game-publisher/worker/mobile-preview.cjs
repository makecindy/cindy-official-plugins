'use strict';

const MOBILE_SDK_FILE = '__gp_mobile_sdk.js';
const POSTER_MAX_BYTES = 300 * 1024;
const POSTER_CANDIDATES = [
  'cover.webp', 'cover.png', 'cover.jpg', 'cover.jpeg',
  'poster.webp', 'poster.png', 'poster.jpg', 'icon.png',
];

const VARIANT_META = {
  itch: { name: 'itch.io', short: 'itch.io', color: '#fa5c5c' },
  taptap: { name: 'TapTap Play', short: 'TapTap', color: '#0f9f94' },
  bilibili: {
    name: 'B 站', short: 'B 站', color: '#fb7299', defaultLayout: 'immersive',
    modes: [
      { id: 'immersive', label: '沉浸' },
      { id: 'normal', label: '普通' },
      { id: 'video', label: '边看边玩' },
    ],
  },
  xiaohongshu: {
    name: '小红书', short: '小红书', color: '#ff2442', defaultLayout: 'capsule',
    modes: [
      { id: 'capsule', label: '胶囊' },
      { id: 'half', label: '半屏' },
      { id: 'legacy', label: '旧版' },
    ],
  },
  douyin: {
    name: '抖音小站', short: '抖音', color: '#fe2c55', defaultLayout: 'feed',
    modes: [
      { id: 'feed', label: 'Feed 流' },
      { id: 'detail', label: '详情页' },
    ],
  },
};

const SDK_VARIANTS = new Set(['bilibili', 'xiaohongshu', 'douyin']);

function escapeHtml(text) {
  return String(text || '').replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

function hasMobileSdk(variant) {
  return SDK_VARIANTS.has(variant);
}

function pickPoster(files) {
  for (const name of POSTER_CANDIDATES) {
    const buf = files.get(name);
    if (buf && buf.length > 0 && buf.length <= POSTER_MAX_BYTES) return name;
  }
  return null;
}

function mobileTitle(title, variant, wall) {
  const base = String(title || '游戏发行台').trim() || '游戏发行台';
  const meta = VARIANT_META[variant];
  const suffix = wall
    ? (meta ? ` · ${meta.short} 多屏` : ' · 多屏')
    : (meta ? ` · ${meta.name}` : '');
  return (base + suffix).slice(0, 80);
}

function injectMobileHtml(html, variant, rel = 'index.html') {
  if (!hasMobileSdk(variant)) return html;
  let out = html;
  if (variant === 'bilibili') {
    out = out.replace(
      /<script\b[^>]*?\ssrc\s*=\s*(["'])(?:(?:https?:)?\/\/s1\.hdslb\.com\/bfs\/seed\/toy\/app\/sdk\/toy-sdk\.js|(?:\.\/)?(?:[^"'/]+\/)*toy-sdk\.js)(?:\?[^"']*)?\1[^>]*>\s*<\/script\s*>/gi,
      '',
    );
  }
  const depth = String(rel || 'index.html').split('/').filter(Boolean).length - 1;
  const sdkSrc = (depth > 0 ? '../'.repeat(depth) : './') + MOBILE_SDK_FILE;
  const tag = `<script src="${sdkSrc}"></script>`;
  const spot = /<head\b[^>]*>/i.exec(out) || /<html\b[^>]*>/i.exec(out) || /<!doctype[^>]*>/i.exec(out);
  const at = spot ? spot.index + spot[0].length : 0;
  return out.slice(0, at) + tag + out.slice(at);
}

function mobileHudScript(variant) {
  const meta = VARIANT_META[variant];
  if (!meta?.modes) return '';
  const cfg = JSON.stringify({
    id: variant,
    short: meta.short,
    name: meta.name,
    color: meta.color,
    mode: meta.defaultLayout,
    modes: meta.modes,
  });
  return `(() => {
    const cfg = ${cfg};
    let mode = cfg.mode;
    let open = false;
    let mini = false;
    let guideOn = false;
    let mounted = false;
    const modeLabel = (id) => (cfg.modes.find((m) => m.id === id) || cfg.modes[0]).label;
    const renderBoxes = (layer) => {
      layer.innerHTML = '';
      if (!guideOn || typeof trialViewport === 'undefined') return;
      const w = Math.max(1, innerWidth), h = Math.max(1, innerHeight);
      const addBox = (r, cls, text) => {
        if (!r || r.width <= 0 || r.height <= 0) return;
        const el = document.createElement('div');
        el.className = 'gp-box ' + cls;
        el.style.cssText = 'left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
        if (text) {
          const tag = document.createElement('span');
          tag.textContent = text;
          el.appendChild(tag);
        }
        layer.appendChild(el);
      };
      if (cfg.id === 'douyin') {
        const g = trialViewport.douyin('phone', w, h, mode, h);
        addBox(g.safeArea, 'gp-safe', '安全区');
        (g.avoidAreas || []).forEach((r, i) => addBox(r, 'gp-avoid', i === 0 ? '互动避让' : '底部避让'));
      } else if (cfg.id === 'xiaohongshu') {
        const g = trialViewport.xhs('phone', w, h, mode, h, devicePixelRatio || 1);
        addBox(g.safeArea, 'gp-safe', '安全区');
        const btns = trialViewport.buttons(true, g);
        for (const [k, r] of Object.entries(btns)) addBox(r, 'gp-avoid', k === 'capsule' ? '胶囊' : k);
        if (g.gestureArea?.width > 0) addBox(g.gestureArea, 'gp-avoid', '手势');
      } else if (cfg.id === 'bilibili') {
        const g = trialViewport.bilibili('phone', w, h, mode, h);
        const s = g.safeArea || { top: 0, bottom: 0, left: 0, right: 0 };
        addBox({ left: s.left, top: s.top, width: Math.max(0, w - s.left - s.right), height: Math.max(0, h - s.top - s.bottom) }, 'gp-safe', '安全区');
      }
    };
    const mount = () => {
      if (mounted || !document.body) return;
      mounted = true;
      const host = document.createElement('div');
      host.id = '__gp_mobile_host';
      host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646';
      const root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
      const style = document.createElement('style');
      style.textContent = [
        ':host{all:initial;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",system-ui,sans-serif}',
        '.gp-layer{position:fixed;inset:0;pointer-events:none}',
        '.gp-box{position:fixed;box-sizing:border-box;border-radius:10px;pointer-events:none}',
        '.gp-safe{border:1.5px dashed ' + cfg.color + ';background:color-mix(in srgb,' + cfg.color + ' 7%,transparent)}',
        '.gp-avoid{border:1px solid rgba(239,68,68,.75);background:rgba(239,68,68,.16)}',
        '.gp-box span{position:absolute;top:4px;left:6px;padding:1px 5px;border-radius:4px;font-size:10px;font-weight:600;color:#fff;background:rgba(24,24,27,.72)}',
        '.gp-dock{position:fixed;left:max(12px,env(safe-area-inset-left,0px));bottom:max(12px,env(safe-area-inset-bottom,0px));display:flex;flex-direction:column;align-items:flex-start;gap:8px;pointer-events:none}',
        '.gp-dock.top{flex-direction:column-reverse}',
        '.gp-pill,.gp-panel{pointer-events:auto;backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);background:rgba(255,255,255,.88);color:#18181b;border:1px solid rgba(24,24,27,.12);box-shadow:0 6px 20px rgba(0,0,0,.16)}',
        '@media(prefers-color-scheme:dark){.gp-pill,.gp-panel{background:rgba(24,24,27,.84);color:#f4f4f5;border-color:rgba(255,255,255,.16)}}',
        '.gp-pill{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 11px;border-radius:999px;font:600 12px/1 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none}',
        '.gp-pill.mini{width:30px;height:30px;padding:0;justify-content:center}',
        '.gp-dot{width:8px;height:8px;border-radius:50%;background:' + cfg.color + ';flex:none}',
        '.gp-panel{display:none;min-width:214px;max-width:min(296px,calc(100vw - 24px));padding:10px;border-radius:14px;font-size:12px}',
        '.gp-panel.open{display:flex;flex-direction:column;gap:8px}',
        '.gp-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:600;font-size:12.5px}',
        '.gp-head span{display:inline-flex;align-items:center;gap:6px}',
        '.gp-seg{display:grid;gap:4px;grid-auto-flow:column;grid-auto-columns:1fr;padding:3px;border-radius:10px;background:rgba(128,128,128,.14)}',
        '.gp-btn{appearance:none;border:0;border-radius:7px;padding:6px 8px;font:500 12px/1.2 inherit;color:inherit;background:transparent;cursor:pointer;white-space:nowrap}',
        '.gp-btn.on{background:' + cfg.color + ';color:#fff;font-weight:600}',
        '.gp-row{display:flex;align-items:center;gap:6px}',
        '.gp-chip{flex:1;appearance:none;border:1px solid rgba(128,128,128,.28);border-radius:8px;padding:6px 9px;font:500 12px/1.2 inherit;color:inherit;background:transparent;cursor:pointer;text-align:center}',
        '.gp-chip.on{border-color:' + cfg.color + ';color:' + cfg.color + ';background:color-mix(in srgb,' + cfg.color + ' 12%,transparent);font-weight:600}',
      ].join('');
      const layer = document.createElement('div');
      layer.className = 'gp-layer';
      const dock = document.createElement('div');
      dock.className = 'gp-dock';
      const panel = document.createElement('div');
      panel.className = 'gp-panel';
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.className = 'gp-pill';
      const stop = (e) => e.stopPropagation();
      for (const ev of ['touchstart', 'mousedown', 'pointerdown']) {
        panel.addEventListener(ev, stop);
      }
      const sync = () => {
        pill.className = 'gp-pill' + (mini ? ' mini' : '');
        pill.setAttribute('aria-label', cfg.name + ' · ' + modeLabel(mode));
        pill.innerHTML = mini
          ? '<span class="gp-dot"></span>'
          : '<span class="gp-dot"></span><span>' + cfg.short + ' · ' + modeLabel(mode) + '</span>';
        panel.className = 'gp-panel' + (open && !mini ? ' open' : '');
        panel.querySelectorAll('[data-gp-mode]').forEach((b) => {
          b.className = 'gp-btn' + (b.getAttribute('data-gp-mode') === mode ? ' on' : '');
        });
        const guideBtn = panel.querySelector('[data-gp-guide]');
        if (guideBtn) {
          guideBtn.className = 'gp-chip' + (guideOn ? ' on' : '');
          guideBtn.textContent = guideOn ? '安全区：开' : '安全区：关';
        }
        renderBoxes(layer);
      };
      const setMode = (next) => {
        if (!cfg.modes.some((m) => m.id === next)) return;
        mode = next;
        window.postMessage({ __trial: 1, cmd: 'env', layout: mode, denied: false, offline: false }, '*');
        sync();
      };
      panel.innerHTML =
        '<div class="gp-head"><span><i class="gp-dot"></i>' + cfg.name + ' 模拟</span></div>' +
        '<div class="gp-seg">' + cfg.modes.map((m) => '<button type="button" class="gp-btn" data-gp-mode="' + m.id + '">' + m.label + '</button>').join('') + '</div>' +
        '<div class="gp-row">' +
          '<button type="button" class="gp-chip" data-gp-guide>安全区：关</button>' +
          '<button type="button" class="gp-chip" data-gp-mini>缩成圆点</button>' +
        '</div>';
      panel.addEventListener('click', (e) => {
        e.stopPropagation();
        const modeEl = e.target.closest?.('[data-gp-mode]');
        if (modeEl) { setMode(modeEl.getAttribute('data-gp-mode')); return; }
        if (e.target.closest?.('[data-gp-guide]')) { guideOn = !guideOn; sync(); return; }
        if (e.target.closest?.('[data-gp-mini]')) { open = false; mini = true; sync(); }
      });
      let drag = null;
      pill.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        const rect = dock.getBoundingClientRect();
        drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, left: rect.left, bottom: Math.max(8, innerHeight - rect.bottom), moved: false };
        pill.setPointerCapture?.(e.pointerId);
      });
      pill.addEventListener('pointermove', (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
        if (!drag.moved && Math.hypot(dx, dy) < 7) return;
        drag.moved = true;
        const left = Math.max(8, Math.min(innerWidth - 48, drag.left + dx));
        const bottom = Math.max(8, Math.min(innerHeight - 64, drag.bottom - dy));
        dock.style.left = left + 'px';
        dock.style.bottom = bottom + 'px';
        dock.classList.toggle('top', bottom > innerHeight * 0.55);
      });
      const finishDrag = (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const moved = drag.moved;
        drag = null;
        if (moved) return;
        if (mini) { mini = false; open = true; } else { open = !open; }
        sync();
      };
      pill.addEventListener('pointerup', finishDrag);
      pill.addEventListener('pointercancel', () => { drag = null; });
      window.addEventListener('message', (e) => {
        if (e.data?.__gamePublisher === 1 && e.data.type === 'layout' && e.data.data?.layout) {
          const next = e.data.data.layout;
          if (cfg.modes.some((m) => m.id === next) && next !== mode) {
            mode = next;
            sync();
          }
        }
      });
      window.addEventListener('resize', () => renderBoxes(layer));
      dock.append(panel, pill);
      root.append(style, layer, dock);
      document.body.appendChild(host);
      sync();
    };
    if (document.body) mount();
    else document.addEventListener('DOMContentLoaded', mount, { once: true });
  })();`;
}

function buildMobileSdk({ viewportSource, platformsSource, variant, gameKey, customBtn = false }) {
  const meta = VARIANT_META[variant];
  const query = new URLSearchParams({
    platform: variant,
    game: gameKey,
    device: 'phone',
    layout: meta?.defaultLayout || 'immersive',
  });
  if (customBtn) query.set('customBtn', '1');
  const patchedPlatforms = platformsSource.replace(
    'new URL(document.currentScript.src).searchParams',
    `new URLSearchParams(${JSON.stringify(query.toString())})`,
  );
  return '(() => {\n' + viewportSource + '\n' + patchedPlatforms + '\n' + mobileHudScript(variant) + '\n})();';
}

function mobileWall({ title = '游戏发行台', variant = 'original' } = {}) {
  const meta = VARIANT_META[variant];
  const accent = meta?.color || '#0f9f94';
  const heading = escapeHtml(mobileTitle(title, variant, true));
  const sub = meta ? `${escapeHtml(meta.name)} · 五屏尺寸参考` : '五屏尺寸参考';
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">'
    + `<title>${heading}</title><style>`
    + `:root{color-scheme:light dark;--bg:#f5f5f7;--card:#ffffff;--soft:rgba(0,0,0,.04);--text:#18181b;--mute:#71717a;--edge:rgba(0,0,0,.09);--accent:${accent};--dot:rgba(0,0,0,.06)}`
    + '@media(prefers-color-scheme:dark){:root{--bg:#111114;--card:#1c1c21;--soft:rgba(255,255,255,.06);--text:#f4f4f5;--mute:#a1a1aa;--edge:rgba(255,255,255,.12);--dot:rgba(255,255,255,.06)}}'
    + '*{box-sizing:border-box}html,body{margin:0;min-height:100%}body{background:var(--bg);background-image:radial-gradient(var(--dot) 1px,transparent 1px);background-size:18px 18px;color:var(--text);font:13.5px/1.45 -apple-system,BlinkMacSystemFont,"PingFang SC",system-ui,sans-serif;padding-bottom:max(18px,env(safe-area-inset-bottom,0px))}'
    + 'header{position:sticky;top:0;z-index:4;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:max(10px,env(safe-area-inset-top,0px)) max(108px,env(safe-area-inset-right,0px)) 10px max(14px,env(safe-area-inset-left,0px));background:color-mix(in srgb,var(--card) 92%,transparent);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);border-bottom:1px solid var(--edge)}'
    + '.head-text{min-width:0}header strong{display:block;font-size:14px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}header span{display:block;font-size:11.5px;color:var(--mute)}'
    + '.cta{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px 14px;border-radius:999px;background:var(--accent);color:#fff;font-size:12.5px;font-weight:600;text-decoration:none;white-space:nowrap}'
    + '.tabs{display:none;gap:6px;padding:10px 12px 0;overflow-x:auto;-webkit-overflow-scrolling:touch}.tabs button{appearance:none;border:1px solid var(--edge);background:var(--card);color:var(--mute);padding:6px 11px;border-radius:999px;font:500 12px/1.2 inherit;white-space:nowrap;cursor:pointer}.tabs button.on{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 14%,var(--card));color:var(--text);font-weight:600}'
    + 'main{display:grid;gap:10px;padding:12px;grid-template-columns:repeat(6,1fr)}'
    + 'section{grid-column:span 2;min-width:0;background:var(--card);border:1px solid var(--edge);border-radius:14px;padding:10px;box-shadow:0 2px 10px rgba(0,0,0,.04)}'
    + 'section:nth-child(n+4){grid-column:span 3}section b{display:block;font-size:11.5px;font-weight:600;color:var(--mute);margin-bottom:8px;text-align:center;font-variant-numeric:tabular-nums}'
    + 'section .stage{height:38vh;position:relative;overflow:hidden;border-radius:10px;background:var(--soft)}'
    + 'iframe{position:absolute;top:50%;left:50%;border:none;border-radius:16px;box-shadow:0 0 0 1px var(--edge),0 8px 20px rgba(0,0,0,.14)}'
    + '.fallback{display:none;max-width:460px;margin:14px auto;padding:0 14px;flex-direction:column;gap:12px}'
    + '.fb-card{background:var(--card);border:1px solid var(--edge);border-radius:16px;padding:16px;display:flex;flex-direction:column;gap:12px}'
    + '.fb-card h2{margin:0;font-size:15px;font-weight:650}.fb-card p{margin:0;font-size:12.5px;color:var(--mute);line-height:1.55}'
    + '.fb-now{display:flex;align-items:center;justify-content:space-between;padding:9px 12px;border-radius:10px;background:var(--soft);font-size:12px;font-variant-numeric:tabular-nums}'
    + '.fb-list{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}'
    + '.fb-item{padding:10px 11px;border-radius:11px;background:var(--soft);border:1px solid var(--edge);display:flex;flex-direction:column;gap:3px}'
    + '.fb-item strong{font-size:12.5px}.fb-item span{font-size:11.5px;color:var(--mute);font-variant-numeric:tabular-nums}'
    + '.fb-cta{width:100%;padding:11px 16px;font-size:14px;border-radius:12px}'
    + '@media(max-width:680px){.tabs{display:flex}main{grid-template-columns:1fr}section,section:nth-child(n+4){grid-column:auto;display:none}section.active{display:block}section .stage{height:calc(100vh - 180px);min-height:360px}}'
    + 'body.no-frames .tabs,body.no-frames main{display:none}body.no-frames .fallback{display:flex}'
    + '</style></head><body>'
    + `<header><div class="head-text"><strong>${heading}</strong><span>${sub}</span></div><a class="cta" href="./index.html">单屏试玩</a></header>`
    + '<nav class="tabs" aria-label="切换屏幕尺寸"></nav>'
    + '<main></main>'
    + '<div class="fallback"><div class="fb-card">'
    + '<h2>真机全屏试玩更清晰</h2>'
    + '<p>手机端安全沙盒不允许嵌套五屏 iframe。直接进入全屏即可体验当前真机尺寸与安全区，五屏同屏对比可在电脑右侧工作台查看。</p>'
    + '<div class="fb-now"><span>当前手机视口</span><strong id="fb-vp">--</strong></div>'
    + '<a class="cta fb-cta" href="./index.html">进入全屏真机试玩</a>'
    + '<div class="fb-list"></div>'
    + '</div></div>'
    + '<script>'
    + 'const PRESETS=[["小屏手机",320,568],["主流手机",390,844],["大屏手机",430,932],["折叠屏",626,890],["横屏",890,626]];'
    + 'const main=document.querySelector("main"),tabs=document.querySelector(".tabs"),fbList=document.querySelector(".fb-list"),fbVp=document.getElementById("fb-vp");'
    + 'const updateVp=()=>{if(fbVp)fbVp.textContent=innerWidth+"×"+innerHeight+" · @"+(Math.round((devicePixelRatio||1)*10)/10)+"x";};'
    + 'updateVp();addEventListener("resize",updateVp);'
    + 'for(const [name,w,h] of PRESETS){const d=document.createElement("div");d.className="fb-item";d.innerHTML="<strong>"+name+"</strong><span>"+w+" × "+h+"</span>";fbList.append(d);}'
    + 'const probe=document.createElement("iframe");probe.style.display="none";document.body.append(probe);'
    + 'const framesBlocked=!probe.contentWindow;probe.remove();'
    + 'if(framesBlocked){document.body.classList.add("no-frames");}else{'
    + 'let active=1;const sections=[],btns=[];'
    + 'const activate=(idx)=>{active=idx;sections.forEach((s,i)=>s.classList.toggle("active",i===idx));btns.forEach((b,i)=>b.classList.toggle("on",i===idx));};'
    + 'PRESETS.forEach(([name,w,h],i)=>{'
    + 'const b=document.createElement("button");b.type="button";b.textContent=name;b.onclick=()=>activate(i);tabs.append(b);btns.push(b);'
    + 'const s=document.createElement("section"),lbl=document.createElement("b"),v=document.createElement("div"),f=document.createElement("iframe");'
    + 'lbl.textContent=name+" · "+w+"×"+h;v.className="stage";f.width=w;f.height=h;f.src="./index.html";v.append(f);s.append(lbl,v);main.append(s);sections.push(s);'
    + 'new ResizeObserver(()=>{const cw=Math.max(1,v.clientWidth-10),ch=Math.max(1,v.clientHeight-10);f.style.transform="translate(-50%,-50%) scale("+Math.min(cw/w,ch/h)+")";}).observe(v);'
    + '});activate(active);}'
    + '</script></body></html>';
}

module.exports = {
  MOBILE_SDK_FILE,
  VARIANT_META,
  hasMobileSdk,
  pickPoster,
  mobileTitle,
  injectMobileHtml,
  buildMobileSdk,
  mobileWall,
};
