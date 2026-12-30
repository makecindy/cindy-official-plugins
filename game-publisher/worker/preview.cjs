'use strict';
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { feed, policy: playPolicy } = require('./feed.cjs');
const TYPES = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', ico: 'image/x-icon',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', m4a: 'audio/mp4', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', wasm: 'application/wasm', glb: 'model/gltf-binary', gltf: 'model/gltf+json',
};

function lanAddress() {
  const all = Object.entries(os.networkInterfaces()).flatMap(([name, list]) => (list || []).filter((n) => n.family === 'IPv4' && !n.internal && !n.address.startsWith('169.254.')).map((n) => ({ name, address: n.address })));
  const real = all.filter((n) => !/virtual|vethernet|vmware|vbox|docker|wsl|tailscale|zerotier|tun|tap/i.test(n.name));
  const pool = real.length ? real : all;
  return (pool.find((n) => /^192\.168\./.test(n.address)) || pool.find((n) => /^(10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(n.address)))?.address || null;
}

class Preview {
  constructor({ loadFiles, getSignature, getPolicy }) {
    Object.assign(this, { loadFiles, getSignature, getPolicy });
    this.token = crypto.randomBytes(18).toString('hex');
    this.cache = new Map();
    this.mobile = new Map();
    this.probe = fs.readFileSync(path.join(__dirname, 'probe.js'), 'utf8');
    this.platforms = '(() => {\n' + fs.readFileSync(path.join(__dirname,'../ui/viewport.js'),'utf8') + '\n' + fs.readFileSync(path.join(__dirname,'platforms.js'),'utf8') + '\n})();';
    this.server = null;
  }

  start() {
    this.starting ??= this.listen().catch((error) => { this.starting = null; throw error; });
    return this.starting;
  }

  async listen() {
    this.server = http.createServer(async (req, res) => {
      try {
        await this.handle(req, res);
      } catch (error) {
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(error.code && error.message ? error.message : '预览出错');
      }
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    this.origin = `http://127.0.0.1:${this.server.address().port}`;
    this.server.unref();
  }

  base(gameKey, variant) {
    return `${this.origin}/${this.token}/g/${gameKey}/${variant}/`;
  }

  mobileLink(session, game, variant, wall) {
    const files = this.files(game.key, variant);
    const token = crypto.randomBytes(18).toString('hex');
    const links = this.mobile.get(session) || [];
    this.mobile.set(session, [...links.slice(-3), { token, key:game.key, variant, until:Date.now()+1800000 }]);
    const entry = wall ? 'compare.html' : 'index.html';
    const url = new URL(this.origin+'/'+token+'/'+entry);
    url.searchParams.set('cindyView','immersive');
    url.searchParams.set('cindyTitle',game.title.slice(0,80));
    url.searchParams.set('cindyBytes',String([...files.values()].reduce((n,b)=>n+b.length,0)));
    if (files.has('cover.webp')) url.searchParams.set('cindyPoster','cover.webp');
    return url.href;
  }

  serveMobile(req,res,parts,item) {
    const rel = decodeURIComponent(parts.slice(1).join('/'));
    const files = this.files(item.key,item.variant);
    const data = rel === 'compare.html' ? Buffer.from(mobileWall()) : files.get(rel);
    if (!data) return res.writeHead(404).end();
    this.send(req,res,{ 'cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff' },
      TYPES[path.extname(rel).slice(1).toLowerCase()] || 'application/octet-stream',data);
  }

  async share(gameKey, variant, lifetime) {
    this.stopShare();
    const address = lanAddress();
    if (!address) throw Object.assign(new Error('没有找到局域网地址，请先连上 Wi-Fi 或网线。'), { code: 'NO_LAN' });
    const secret = crypto.randomBytes(9).toString('base64url');
    const server = http.createServer((req, res) => {
      try {
        const parts = new URL(req.url, 'http://local').pathname.split('/').slice(1);
        if (parts[0] !== secret || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404).end(); return; }
        const rel = decodeURIComponent(parts.slice(1).join('/')) || 'index.html';
        const data = this.files(gameKey, variant).get(rel);
        if (!data) { res.writeHead(404).end(); return; }
        this.send(req, res, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, TYPES[path.extname(rel).slice(1).toLowerCase()] || 'application/octet-stream', data);
      } catch {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, address, resolve); });
    server.unref();
    const timer = setTimeout(() => this.stopShare(), lifetime);
    timer.unref();
    this.shared = { server, timer, variant, gameKey, url: `http://${address}:${server.address().port}/${secret}/`, until: Date.now() + lifetime };
    return this.shareState();
  }

  shareState() {
    return this.shared ? { url: this.shared.url, variant: this.shared.variant, gameKey: this.shared.gameKey, until: this.shared.until } : null;
  }

  stopShare() {
    if (!this.shared) return;
    clearTimeout(this.shared.timer);
    this.shared.server.closeAllConnections?.();
    this.shared.server.close();
    this.shared = null;
  }

  files(gameKey, variant) {
    const id = `${gameKey}/${variant}`;
    const sign = this.getSignature(gameKey, variant);
    const hit = this.cache.get(id);
    if (hit?.sign === sign) return hit.files;
    const files = this.loadFiles(gameKey, variant);
    this.cache.set(id, { sign, files });
    if (this.cache.size > 8) this.cache.delete(this.cache.keys().next().value);
    return files;
  }

  async handle(req, res) {
    const url = new URL(req.url, this.origin);
    const parts = url.pathname.split('/').slice(1);
    if (req.headers.host !== new URL(this.origin).host || !['GET','HEAD'].includes(req.method)) return res.writeHead(404).end();
    if (parts[0] !== this.token) {
      const item = [...this.mobile.values()].flat().find(m => m.token === parts[0] && m.until > Date.now());
      if (item) return this.serveMobile(req,res,parts,item);
      res.writeHead(404).end();
      return;
    }
    const headers = { 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'x-content-type-options': 'nosniff' };
    if (parts[1] === 'platforms.js' || parts[1] === 'probe.js') {
      res.writeHead(200, { ...headers, 'content-type': TYPES.js }).end(parts[1] === 'platforms.js' ? this.platforms : this.probe);
      return;
    }
    const [, kind, gameKey, variant, ...rest] = parts;
    if (kind === 'play' && variant === 'taptap' && !rest.join('/') && /^[a-f0-9]{16}$/.test(gameKey)) {
      const page = await feed(this, url, gameKey, this.files(gameKey, variant));
      res.writeHead(200, page.headers).end(req.method === 'HEAD' ? undefined : page.body);
      return;
    }
    if (kind === 'g' && (variant === 'sdk' && rest.join('/') === 'i18n.js' || gameKey === 'sdk' && variant === 'i18n.js')) {
      res.writeHead(200, { ...headers, 'content-type': TYPES.js }).end(fs.readFileSync(path.join(__dirname, 'play/game-i18n.js')));
      return;
    }
    if (kind === 'events') {
      this.events(res, headers, gameKey, variant);
      return;
    }
    if (kind !== 'g') {
      res.writeHead(404).end();
      return;
    }
    let rel;
    try { rel = decodeURIComponent(rest.join('/')) || 'index.html'; } catch { rel = ''; }
    const files = this.files(gameKey, variant);
    if (variant === 'bilibili' && /(?:^|\/)toy-sdk\.js$/i.test(rel)) {
      this.send(req, res, headers, TYPES.js, '/* Bilibili Toy SDK mocked by game-publisher preview */\n');
      return;
    }
    const data = files.get(rel);
    if (!data) {
      res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' }).end('找不到文件');
      return;
    }
    const type = TYPES[path.extname(rel).slice(1).toLowerCase()] || 'application/octet-stream';
    let body = data;
    if (type === TYPES.html) {
      const checking = url.searchParams.get('check') === '1';
      const play = variant === 'taptap' && url.searchParams.get('play');
      if (play === 'sandbox') {
        const rules = playPolicy.openSecurityHeaders(this.base(gameKey, variant), [this.origin]);
        delete headers['access-control-allow-origin'];
        delete headers['x-content-type-options'];
        rules['Content-Security-Policy'] = rules['Content-Security-Policy'].replace(/; frame-ancestors .+$/, '');
        Object.assign(headers, rules);
      } else if (checking || variant === 'xiaohongshu' || variant === 'douyin') {
        const policy = this.getPolicy(variant, this.origin);
        if (policy) headers['content-security-policy'] = policy;
      }
      body = this.inject(data.toString('utf8'), gameKey, variant, url.searchParams.get('frame') || '', { play, params: url.searchParams, live: !checking && !url.searchParams.has('quiet'), touch: url.searchParams.has('touch'), files });
    }
    this.send(req, res, headers, type, body);
  }

  send(req, res, headers, type, body) {
    const data = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
    if (range && start <= end) {
      res.writeHead(206, { ...headers, 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${data.length}`, 'content-length': end - start + 1 });
      res.end(req.method === 'HEAD' ? undefined : data.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, { ...headers, 'content-type': type, 'accept-ranges': 'bytes', 'content-length': data.length });
    res.end(req.method === 'HEAD' ? undefined : data);
  }

  inject(html, gameKey, variant, frame, { live, touch, play, params, files }) {
    const query = new URLSearchParams({ frame });
    if (['xiaohongshu', 'bilibili', 'douyin'].includes(variant)) query.set('platform', variant);
    if (touch) query.set('touch', '1');
    if (params.has('check')) query.set('check','1');
    if (live) query.set('events', `${this.origin}/${this.token}/events/${gameKey}/${variant}`);
    let tag = `<script src="${this.origin}/${this.token}/probe.js?${query.toString().replace(/&/g, '&amp;')}"></script>`;
    if (play) tag = playPolicy.STUDIO_PREVIEW + '<script>' + this.probe.replace('new URL(document.currentScript.src).searchParams', 'new URLSearchParams(location.search)') + '</script>';
    if (['bilibili', 'xiaohongshu', 'douyin'].includes(variant)) {
      if (variant==='bilibili') {
        html=html.replace(/<script\b[^>]*?\ssrc\s*=\s*(["'])(?:(?:https?:)?\/\/s1\.hdslb\.com\/bfs\/seed\/toy\/app\/sdk\/toy-sdk\.js|(?:\.\/)?(?:[^"'/]+\/)*toy-sdk\.js)(?:\?[^"']*)?\1[^>]*>\s*<\/script\s*>/gi,'');
      }
      if (variant==='douyin' && files?.has('openplay.json')) {
        try {
          const cfg = JSON.parse(files.get('openplay.json').toString('utf8'));
          if (cfg?.customDetailEntryButton === true) query.set('customBtn', '1');
        } catch {}
      }
      query.delete('events');
      query.set('platform', variant);
      query.set('game', gameKey);
      for (const name of ['layout','device','wall','denied','offline','muted','height','width','profile']) if (params.has(name)) query.set(name, params.get(name));
      tag += '<script src="' + this.origin + '/' + this.token + '/platforms.js?' + query.toString().replace(/&/g, '&amp;') + '"></script>';
    }
    const spot = /<head\b[^>]*>/i.exec(html) || /<html\b[^>]*>/i.exec(html) || /<!doctype[^>]*>/i.exec(html);
    const at = spot ? spot.index + spot[0].length : 0;
    return html.slice(0, at) + tag + html.slice(at);
  }

  events(res, headers, gameKey, variant) {
    res.writeHead(200, { ...headers, 'content-type': 'text/event-stream' });
    res.write(': ok\n\n');
    let sent = this.getSignature(gameKey, variant);
    let pending = null;
    const timer = setInterval(() => {
      let now;
      try { now = this.getSignature(gameKey, variant); } catch { return; }
      if (now !== sent && now === pending) {
        sent = now;
        res.write('event: change\ndata: 1\n\n');
      } else {
        res.write(': keep\n\n');
      }
      pending = now;
    }, 900);
    res.on('close', () => clearInterval(timer));
  }

  stop() {
    this.mobile.clear();
    this.stopShare();
    this.server?.closeAllConnections?.();
    this.server?.close();
    this.server = null;
    this.starting = null;
  }
}

function mobileWall() {
  return '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>五屏同步预览 · 游戏发行台</title><style>'
    + ':root{color-scheme:light;--bg:#f7f7f8;--card:#ffffff;--text:#18181b;--mute:#71717a;--edge:rgba(0,0,0,.08);--accent:#0f9f94;--dot:rgba(0,0,0,.065)}'
    + '*{box-sizing:border-box}body{margin:0;background:var(--bg);background-image:radial-gradient(var(--dot) 1px,transparent 1px);background-size:18px 18px;color:var(--text);font:13px/1.4 -apple-system,BlinkMacSystemFont,"PingFang SC",system-ui,sans-serif}'
    + 'header{position:sticky;top:0;z-index:4;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px;background:var(--card);border-bottom:1px solid var(--edge)}'
    + 'header strong{font-size:13.5px;font-weight:650}header a{display:inline-flex;align-items:center;padding:5px 12px;border-radius:999px;background:var(--accent);color:#fff;font-size:12px;font-weight:600;text-decoration:none}'
    + 'main{display:grid;gap:10px;padding:12px;grid-template-columns:repeat(6,1fr)}'
    + 'section{grid-column:span 2;min-width:0;background:var(--card);border:1px solid var(--edge);border-radius:12px;padding:8px;box-shadow:0 2px 8px rgba(0,0,0,.04)}'
    + 'section:nth-child(n+4){grid-column:span 3}section b{display:block;font-size:11px;font-weight:600;color:var(--mute);margin-bottom:6px;text-align:center;font-variant-numeric:tabular-nums}'
    + 'section div{height:38vh;position:relative;overflow:hidden;border-radius:8px;background:var(--bg)}'
    + 'iframe{position:absolute;top:50%;left:50%;border:none;border-radius:16px;box-shadow:0 0 0 1px var(--edge),0 8px 20px rgba(0,0,0,.12)}'
    + '</style><header><strong>游戏发行台 · 五屏同步预览</strong><a href="./index.html">单屏试玩</a></header><main></main>'
    + '<script>for(const [name,w,h] of [["小屏手机",320,568],["主流手机",390,844],["大屏手机",430,932],["折叠屏",626,890],["横屏",890,626]]){const s=document.createElement("section"),b=document.createElement("b"),v=document.createElement("div"),f=document.createElement("iframe");b.textContent=name+" · "+w+"×"+h;f.width=w;f.height=h;f.src="./index.html";v.append(f);s.append(b,v);document.querySelector("main").append(s);new ResizeObserver(()=>f.style.transform="translate(-50%,-50%) scale("+Math.min((v.clientWidth-8)/w,(v.clientHeight-8)/h)+")").observe(v)}</script>';
}
module.exports = { Preview };
