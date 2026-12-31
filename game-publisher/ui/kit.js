'use strict';
const session = new URLSearchParams(location.search).get('session') || '';
const channel = new BroadcastChannel('game-publisher');
const $ = (id) => document.getElementById(id);
const pending = new Map();

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  const inGhostPanel = typeof location !== 'undefined' && location.protocol === 'cindy-ghost:';
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (tag === 'a' && key === 'target' && inGhostPanel) continue;
    if (key === 'class') node.className = value;
    else if (key === 'style') node.style.cssText = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== '' && c !== false));
  return node;
}

function svg(tag, attrs = {}, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) if (value !== null && value !== undefined) node.setAttribute(key, value);
  node.append(...children.flat().filter(Boolean));
  return node;
}

const ICONS = {
  copy:'M7 6h10v11H7zM3 13V2h10',
  home: 'M3 9.5 10 3.5l7 6V16a1 1 0 0 1-1 1h-4v-5H8v5H4a1 1 0 0 1-1-1z', play: 'M6 4.2v11.6L15.5 10z', check: 'M10 2.8 16 5v4.6c0 3.7-2.5 6.3-6 7.6-3.5-1.3-6-3.9-6-7.6V5zM7.2 9.8l2 2 3.6-3.8',
  send: 'M17 3 9 11M17 3l-5 14-3-6-6-3z', chart: 'M4 16.5V11M8 16.5V6.5M12 16.5V9M16 16.5v-13', clock: 'M10 5.5V10l3 2M17 10a7 7 0 1 1-2.2-5.1M17 3v3h-3',
  phone: 'M6.5 2.5h7a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1zM9 15h2', camera: 'M3 6.5h3l1.3-2h5.4l1.3 2h3v9H3zM10 13.5a2.7 2.7 0 1 0 0-5.4 2.7 2.7 0 0 0 0 5.4z',
  reload: 'M16 10a6 6 0 1 1-1.8-4.3M16 3v3.2h-3.2', folder: 'M3 5h5l1.5 2H17v9H3z', chat: 'M3.5 4h13v9.5H9L5.5 17v-3.5h-2z', heart: 'M10 16.5S3.5 12.6 3.5 8A3.4 3.4 0 0 1 10 6.6 3.4 3.4 0 0 1 16.5 8c0 4.6-6.5 8.5-6.5 8.5z',
};
const icon = (name) => svg('svg', { viewBox: '0 0 20 20', class: 'icon', 'aria-hidden': 'true' }, svg('path', { d: ICONS[name] }));
const BRANDS = { itch: ['i', '#e54c58'], bilibili: ['B', '#fb7299'], taptap: ['T', '#0f9f94'], xiaohongshu: ['红', '#ff2442'], douyin: ['抖', '#fe2c55'] };
function brandLogo(id, size = 18) {
  const s = String(size);
  if (id === 'itch') {
    return svg('svg', { width:s,height:s,viewBox:'0 0 32 32',fill:'#e54c58',class:'brand-svg','aria-hidden':'true' },
      svg('path',{d:'M6 5h20l4 7a3.5 3.5 0 0 1-7 0 3.5 3.5 0 0 1-7 0 3.5 3.5 0 0 1-7 0 3.5 3.5 0 0 1-7 0Z'}),
      svg('path',{'fill-rule':'evenodd',d:'M5 16q2 1 4-1 4 3 7 0 4 3 7 0 2 2 4 1v11H5Zm8 2v7l7-3.5Z'}));
  }
  if (id === 'taptap') {
    return svg('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', class: 'brand-svg', 'aria-hidden': 'true' },
      svg('rect', { x: '2', y: '2', width: '20', height: '20', rx: '6', fill: '#0f9f94' }),
      svg('path', { d: 'M9.8 8v8l6.4-4-6.4-4z', fill: '#fff' }));
  }
  if (id === 'bilibili') {
    return svg('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', class: 'brand-svg', 'aria-hidden': 'true' },
      svg('path', { d: 'M7.5 4.2 10 6.8m6.5-2.6L14 6.8', stroke: '#fb7299', 'stroke-width': '1.85', 'stroke-linecap': 'round' }),
      svg('rect', { x: '3', y: '6.8', width: '18', height: '12.6', rx: '3.4', stroke: '#fb7299', 'stroke-width': '1.85', fill: 'rgba(251,114,153,.09)' }),
      svg('path', { d: 'M8.5 11.8v2.2M15.5 11.8v2.2', stroke: '#fb7299', 'stroke-width': '2', 'stroke-linecap': 'round' }));
  }
  if (id === 'xiaohongshu') {
    return svg('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', class: 'brand-svg', 'aria-hidden': 'true' },
      svg('rect', { x: '2', y: '2', width: '20', height: '20', rx: '6', fill: '#ff2442' }),
      svg('path', { d: 'M7 8.5h10M7 12h7.5M7 15.5h10', stroke: '#fff', 'stroke-width': '1.85', 'stroke-linecap': 'round' }));
  }
  if (id === 'douyin') {
    return svg('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', class: 'brand-svg douyin-logo', 'aria-hidden': 'true' },
      svg('path', { d: 'M14.2 4.5v9.8a3.2 3.2 0 1 1-2.5-3.1', stroke: '#25f4ee', 'stroke-width': '2.1', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', transform: 'translate(-1,-0.6)' }),
      svg('path', { d: 'M14.2 4.5c.8 2 2.4 3.2 4.3 3.4', stroke: '#25f4ee', 'stroke-width': '2.1', 'stroke-linecap': 'round', transform: 'translate(-1,-0.6)' }),
      svg('path', { d: 'M14.2 4.5v9.8a3.2 3.2 0 1 1-2.5-3.1', stroke: '#fe2c55', 'stroke-width': '2.1', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', transform: 'translate(1,0.6)' }),
      svg('path', { d: 'M14.2 4.5c.8 2 2.4 3.2 4.3 3.4', stroke: '#fe2c55', 'stroke-width': '2.1', 'stroke-linecap': 'round', transform: 'translate(1,0.6)' }),
      svg('path', { d: 'M14.2 4.5v9.8a3.2 3.2 0 1 1-2.5-3.1M14.2 4.5c.8 2 2.4 3.2 4.3 3.4', stroke: 'var(--dy-ink,#161823)', 'stroke-width': '2.1', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  }
  if (id === 'compare') {
    return svg('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', class: 'brand-svg', 'aria-hidden': 'true' },
      svg('rect', { x: '3.5', y: '3.5', width: '7', height: '7', rx: '1.6' }),
      svg('rect', { x: '13.5', y: '3.5', width: '7', height: '7', rx: '1.6' }),
      svg('rect', { x: '3.5', y: '13.5', width: '7', height: '7', rx: '1.6' }),
      svg('rect', { x: '13.5', y: '13.5', width: '7', height: '7', rx: '1.6' }));
  }
  return svg('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', class: 'brand-svg', 'aria-hidden': 'true' },
    svg('rect', { x: '3', y: '4', width: '18', height: '12', rx: '2' }),
    svg('path', { d: 'M12 16v4M8 20h8' }));
}
const glyph = (id) => el('span', { class: 'glyph brand-glyph', 'data-brand': id, 'aria-hidden': 'true' }, brandLogo(id, 18));
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let entering = false;
function num(value, format) {
  const node = el('strong', { class: 'num' }, format(value));
  if (!entering || calm.matches || !value) return node;
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / 700);
    node.textContent = format(value * (1 - (1 - t) ** 3));
    if (t < 1 && node.isConnected) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  setTimeout(() => { node.textContent = format(value); }, 800);
  return node;
}

function burst(origin, colors) {
  if (calm.matches || !origin) return;
  const box = origin.getBoundingClientRect();
  for (let i = 0; i < 42; i += 1) {
    const bit = el('i', { class: 'confetti', style: `left:${box.left + box.width / 2}px;top:${box.top + box.height / 2}px;background:${colors[i % colors.length]}` });
    document.body.append(bit);
    const angle = (i / 42) * Math.PI * 2;
    const far = 90 + (i % 7) * 26;
    bit.animate([{ transform: 'translate(0,0) rotate(0)', opacity: 1 }, { transform: `translate(${Math.cos(angle) * far}px,${Math.sin(angle) * far - 60}px) rotate(${i * 40}deg)`, opacity: 1, offset: 0.55 }, { transform: `translate(${Math.cos(angle) * far * 1.2}px,${Math.sin(angle) * far + 170}px) rotate(${i * 80}deg)`, opacity: 0 }],
      { duration: 1300 + (i % 5) * 120, easing: 'cubic-bezier(.15,.7,.4,1)' }).onfinish = () => bit.remove();
  }
}

const hues = new Map();
function hueOf(src) {
  if (!hues.has(src)) {
    hues.set(src, new Promise((resolve) => {
      const image = new Image();
      image.onerror = () => resolve(null);
      image.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = 24;
        canvas.height = 24;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image, 0, 0, 24, 24);
        const { data } = ctx.getImageData(0, 0, 24, 24);
        const bins = new Array(36).fill(0);
        for (let i = 0; i < data.length; i += 4) {
          const [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
          const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          const x = 0.5 * (r - g);
          const y = 0.25 * (r + g) - 0.5 * b;
          const chroma = Math.hypot(x, y);
          if (chroma > 0.05 && l > 0.04 && l < 0.95) bins[Math.floor((((Math.atan2(y, x) * 180) / Math.PI + 360) % 360) / 10)] += chroma;
        }
        const best = Math.max(...bins);
        resolve(best > 1.5 ? bins.indexOf(best) * 10 + 5 : null);
      };
      image.src = src;
    }));
  }
  return hues.get(src);
}
async function tint(id) {
  const src = id && await pictures.get(id)?.catch(() => null);
  const hue = src ? await hueOf(src) : null;
  const safe = hue === null ? 174 : hue > 55 && hue < 125 ? 174 : hue;
  document.documentElement.style.setProperty('--cover-hue', safe);
}

const pictures = new Map();
function art(id, title, size = '') {
  const node = el('span', { class: `art ${size}` }, title.slice(0, 1));
  if (!id) return node;
  if (!pictures.has(id)) pictures.set(id, call('image', { id }).then((r) => r.image));
  pictures.get(id).then((src) => node.replaceChildren(el('img', { src, alt: '' })), () => pictures.delete(id));
  return node;
}

const sizeText = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const count = (v) => (v === null || v === undefined ? '暂无' : v >= 10000 ? `${(v / 10000).toFixed(1)} 万` : Math.round(v).toLocaleString('zh-CN'));
const percent = (v, digits = 0) => (v === null || v === undefined ? '暂无' : `${(v * 100).toFixed(digits)}%`);
const span = (s) => (s === null || s === undefined ? '暂无' : s < 60 ? `${Math.round(s)} 秒` : s < 3600 ? `${Math.floor(s / 60)} 分${Math.round(s % 60) ? ` ${Math.round(s % 60)} 秒` : ''}` : `${(s / 3600).toFixed(1)} 小时`);
const msText = (v) => (v === null || v === undefined ? '暂无' : v < 1000 ? `${Math.round(v)} 毫秒` : `${(v / 1000).toFixed(1)} 秒`);
function ago(at) {
  const then = new Date(at).getTime();
  if (!Number.isFinite(then)) return '';
  const minutes = Math.round((Date.now() - then) / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} 小时前`;
  return new Date(at).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
}

const wake = () => fetch('/wake').catch(() => {});
function call(method, params = {}, { timeout = 60_000 } = {}) {
  const reqId = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const message = { type: 'request', reqId, method, params: { ...params, session } };
    // Keep QR images, account details and review receipts out of other task views.
    const replies = ['redPoll','redForm','redResult','redReviewStatus','managePlay','itchListing','data','playerReport'].includes(method) ? new BroadcastChannel('game-publisher-red-'+reqId) : null;
    // Send report contents only to the waiting request channel.
    if (method === 'playerReport') delete message.params.report;
    if (replies) replies.onmessage = ({data}) => {
      if (method === 'playerReport' && data.type === 'report-ready') {
        replies.postMessage({ type: 'report-content', report: params.report });
      } else pending.get(reqId)?.done(data);
    };
    const repeat = setInterval(() => { wake(); channel.postMessage(message); }, 900);
    const finish = (done) => { clearInterval(repeat); clearTimeout(timer); replies?.close(); pending.delete(reqId); done(); };
    const timer = setTimeout(() => finish(() => reject(new Error('Cindy 没有回应，请稍后再试。'))), timeout);
    pending.set(reqId, {
      ack: () => clearInterval(repeat),
      done: (reply) => finish(() => (reply.ok ? resolve(reply.value) : reject(Object.assign(new Error(reply.message), { code: reply.code })))),
    });
    wake().then(() => channel.postMessage(message));
  });
}

let toastTimer = 0;
const toastNode=$('toast');
function toast(text) {
  const owner=document.querySelector('dialog:modal') || document.body;
  if(toastNode.parentElement!==owner)owner.append(toastNode);
  toastNode.textContent = text;
  toastNode.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastNode.hidden = true; }, 5000);
}

async function attempt(button, work) {
  if (button) { button.disabled = true; button.classList.add('working'); }
  try {
    return await work();
  } catch (error) {
    if (error.code !== 'CANCELLED') toast(error.message);
    return null;
  } finally {
    if (button) { button.disabled = false; button.classList.remove('working'); }
  }
}

function button(label, work, { kind = '', image = null, title = null } = {}) {
  return el('button', { class: kind, title, 'aria-label': !label && title ? title : null, onclick: (e) => attempt(e.currentTarget, work) }, image && icon(image), label);
}

const askCindy = async (platform, task, issues, selection) => {
  await call('ask', { platform, task, selection, issues: issues?.map(({ level, title, detail, file }) => ({ level, title, detail, file })).slice(0, 20) });
  toast('已经告诉 Cindy，请看左边的对话。');
};

const heading = (title, ...side) => el('div', { class: 'heading' }, el('h2', {}, title), el('div', { class: 'side' }, ...side));
const issueList = (issues) => el('ul', { class: 'issues' }, ...[...issues].sort((a, b) => (a.level === 'error' ? 0 : 1) - (b.level === 'error' ? 0 : 1)).map((i) => el('li', {},
  el('span', { class: `tag ${i.level}` }, i.level === 'error' ? '必须改' : '建议'),
  el('div', {}, el('b', {}, i.title), el('p', {}, `${i.detail || ''}${i.file ? ` ${i.file}` : ''}`)))));
