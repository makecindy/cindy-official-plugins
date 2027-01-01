'use strict';
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { feed, policy: playPolicy } = require('./feed.cjs');
const {
  MOBILE_SDK_FILE,
  hasMobileSdk,
  pickPoster,
  mobileTitle,
  injectMobileHtml,
  buildMobileSdk,
  mobileWall,
} = require('./mobile-preview.cjs');
const {resource: itchResource} = require('./itch-html.cjs');
const {ItchHost,launchPage} = require('./itch-host.cjs');
const TYPES = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  xml: 'application/xml', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', txt: 'text/plain; charset=utf-8', svg: 'image/svg+xml',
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
    this.itchHost = new ItchHost();
    this.mobile = new Map();
    this.probe = fs.readFileSync(path.join(__dirname, 'probe.js'), 'utf8');
    this.viewportSrc = fs.readFileSync(path.join(__dirname, '../ui/viewport.js'), 'utf8');
    this.platformsSrc = fs.readFileSync(path.join(__dirname, 'platforms.js'), 'utf8');
    this.platforms = '(() => {\n' + this.viewportSrc + '\n' + this.platformsSrc + '\n})();';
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
    return `${this.origin}/${this.token}/${variant==='itch'?'html':'g'}/${gameKey}/${variant}/`;
  }

  mobileLink(session, game, variant, wall, locale) {
    const files = this.files(game.key, variant);
    const token = crypto.randomBytes(18).toString('hex');
    const links = this.mobile.get(session) || [];
    this.mobile.set(session, [...links.slice(-3), { token, key: game.key, title: game.title, variant, locale, until: Date.now() + 1800000 }]);
    const entry = wall ? 'compare.html' : 'index.html';
    const url = new URL(this.origin + '/' + token + '/' + entry);
    if (variant==='itch' && !wall) url.searchParams.set('itchLaunch','1');
    url.searchParams.set('cindyView', 'immersive');
    url.searchParams.set('cindyTitle', mobileTitle(game.title, variant, wall, locale));
    const sdkExtra = hasMobileSdk(variant) ? this.platforms.length + 5200 : 0;
    url.searchParams.set('cindyBytes', String([...files.values()].reduce((n, b) => n + b.length, 0) + sdkExtra));
    const poster = pickPoster(files);
    if (poster) url.searchParams.set('cindyPoster', poster);
    return url.href;
  }

  mobileSdkBundle(files, gameKey, variant) {
    let customBtn = false;
    if (variant === 'douyin' && files?.has('openplay.json')) {
      try {
        customBtn = JSON.parse(files.get('openplay.json').toString('utf8'))?.customDetailEntryButton === true;
      } catch {}
    }
    return buildMobileSdk({
      viewportSource: this.viewportSrc,
      platformsSource: this.platformsSrc,
      variant,
      gameKey,
      customBtn,
    });
  }

  serveMobileAsset(req, res, files, rel, gameKey, variant, headers, title, locale) {
    if (variant==='itch' && rel!=='compare.html') {
      const request=new URL(req.url,'http://local');
      if (rel==='index.html' && (request.searchParams.get('itchLaunch')==='1'||request.pathname.endsWith('/'))) {
        return this.send(req,res,headers,TYPES.html,launchPage({direct:true,poster:pickPoster(files)}));
      }
      const data=files.get(rel);
      if (!data) return res.writeHead(403).end();
      const asset=itchResource(rel,data,TYPES);
      return this.send(req,res,{...headers,...asset.headers},asset.type,data);
    }
    if (rel === 'compare.html') {
      this.send(req, res, headers, TYPES.html, mobileWall({ title, variant, locale }));
      return;
    }
    if (rel === MOBILE_SDK_FILE && hasMobileSdk(variant)) {
      this.send(req, res, headers, TYPES.js, this.mobileSdkBundle(files, gameKey, variant));
      return;
    }
    if (variant === 'bilibili' && /(?:^|\/)toy-sdk\.js$/i.test(rel)) {
      this.send(req, res, headers, TYPES.js, '/* Bilibili Toy SDK mocked by game-publisher mobile preview */\n');
      return;
    }
    const data = files.get(rel);
    if (!data) { res.writeHead(404).end(); return; }
    const type = TYPES[path.extname(rel).slice(1).toLowerCase()] || 'application/octet-stream';
    const body = type === TYPES.html && hasMobileSdk(variant)
      ? injectMobileHtml(data.toString('utf8'), variant, rel)
      : data;
    this.send(req, res, headers, type, body);
  }

  serveMobile(req, res, parts, item) {
    const rel = decodeURIComponent(parts.slice(1).join('/')) || 'index.html';
    const files = this.files(item.key, item.variant);
    this.serveMobileAsset(
      req, res, files, rel, item.key, item.variant,
      { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' },
      item.title, item.locale,
    );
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
        this.serveMobileAsset(
          req, res, this.files(gameKey, variant), rel, gameKey, variant,
          { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' },
          '游戏发行台',
        );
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
    // Keep the /g/sdk development fallback out of itch.io packages.
    if (kind==='html' && (variant!=='itch' || !/^[a-f0-9]{16}$/.test(gameKey))) return res.writeHead(403).end();
    if (kind !== 'g' && kind !== 'html') {
      res.writeHead(404).end();
      return;
    }
    let rel;
    if (variant==='itch' && !rest.join('/')) return res.writeHead(403,headers).end();
    try { rel = decodeURIComponent(rest.join('/')) || 'index.html'; } catch { rel = ''; }
    const files = this.files(gameKey, variant);
    if (variant === 'bilibili' && /(?:^|\/)toy-sdk\.js$/i.test(rel)) {
      this.send(req, res, headers, TYPES.js, '/* Bilibili Toy SDK mocked by game-publisher preview */\n');
      return;
    }
    const data = files.get(rel);
    if (!data) {
      res.writeHead(variant==='itch'?403:404, { ...headers, 'content-type': 'text/plain; charset=utf-8' }).end('找不到文件');
      return;
    }
    const asset=variant==='itch'?itchResource(rel,data,TYPES):null;
    if (asset?.headers['content-encoding']) return this.send(req,res,{...headers,...asset.headers},asset.type,data);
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
    if (variant==='itch' && !req.headers.range && /(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers['accept-encoding']||'') &&
        (/\.(?:html|js|css|svg|wasm|wav|glb|pck)$/i.test(rel)||/^(?:text\/(?:html|javascript|css)|application\/(?:xml|json)|image\/svg\+xml)\b/i.test(type))) {
      res.writeHead(200,{...headers,'content-type':type,'content-encoding':'gzip','vary':'Accept-Encoding'});
      if (req.method==='HEAD') return res.end();
      // Stream the encoded response. Ranges and already encoded assets keep their original bytes.
      const gz=require('node:zlib').createGzip({level:1});
      res.once('close',()=>gz.destroy());
      gz.on('error',()=>res.destroy()).pipe(res);
      return gz.end(body);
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
    if (variant==='itch') {
      query.set('platform','itch');
      if (params.get('scroll')==='1') query.set('scroll','1');
    }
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
    this.itchHost.close();
    this.stopShare();
    this.server?.closeAllConnections?.();
    this.server?.close();
    this.server = null;
    this.starting = null;
  }
}

module.exports = { Preview, TYPES };
