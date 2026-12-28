const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const http = require('node:http');
const crypto = require('node:crypto');
const { readyBuild, fail, hash, buildRevision, shareFiles, regularFile } = require('./project.cjs');
const { writeClipboard } = require('./clipboard.cjs');

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.txt': 'text/plain',
};

function privateIPv4(address) {
  if (net.isIP(address) !== 4) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168;
}

function interfaces(network = os.networkInterfaces()) {
  const found = [];
  for (const [name, entries] of Object.entries(network)) {
    for (const entry of entries || []) {
      if (entry.internal || !privateIPv4(entry.address) || found.some(item => item.address === entry.address)) continue;
      found.push({ name, address: entry.address });
    }
  }
  return found;
}

async function closeServer(server) {
  if (!server.listening) return;
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

class LanPreview {
  constructor({ network = os.networkInterfaces, createServer = http.createServer, copyText = writeClipboard } = {}) {
    this.network = network;
    this.createServer = createServer;
    this.copyText = copyText;
    this.current = null;
  }

  state() {
    const available = interfaces(this.network());
    return { interfaces: available, current: this.describe(),
      addressPresent: !this.current || available.some(item => item.address === this.current.address) };
  }

  describe() {
    if (!this.current) return null;
    const { shareId, dir, buildId, address, interfaceName, url, title, revision, startedAt } = this.current;
    return { shareId, dir, buildId, address, interfaceName, url, title, revision, startedAt, listening: this.current.server.listening };
  }

  async start({ dir, address, title }) {
    const selected = interfaces(this.network()).find(item => item.address === address);
    if (!selected) fail('LAN_INTERFACE_UNAVAILABLE', '请选择当前可用的局域网地址；连接 Wi-Fi 或有线网络后可以刷新。', { address });
    const build = readyBuild(dir);
    if (this.current?.dir === build.dir && this.current.buildId === build.buildId && this.current.address === address)
      return this.describe();
    const prefix = '/' + build.buildId + '/' + crypto.randomBytes(16).toString('hex') + '/';
    const shareId = crypto.randomUUID();
    const workTitle = typeof title === 'string' && title.trim() ? title.slice(0, 100) : path.basename(build.dir);
    const published = await shareFiles(build);
    const siteRelative = '.webxr/builds/' + build.buildId + '/site/';
    const files = [...published].sort((a, b) => a.localeCompare(b)).map(file => {
      const stat = regularFile(build.dir, siteRelative + file);
      if (!stat) fail('BUILD_CHANGED', '构建文件缺失，请重新构建。', { file, buildId: build.buildId });
      return { path: file, bytes: stat.size, sha256: build.manifest.hashes[file] };
    });
    if (files.length > 2048 || files.some(file => file.bytes > 64 * 1024 * 1024 || ['__share', '__instance', '__diagnostics', '__diagnostics.js'].includes(file.path.toLowerCase())) ||
        files.reduce((sum, file) => sum + file.bytes, 0) > 256 * 1024 * 1024)
      fail('LAN_SHARE_LIMIT', '作品超出局域网接收范围，请减少素材或移除保留的接口文件名。');
    const receipt = Buffer.from(JSON.stringify({ kind: 'miaoquxiang-webxr-share', version: 1, shareId, buildId: build.buildId, title: workTitle, files }));
    if (receipt.length > 512 * 1024) fail('LAN_SHARE_LIMIT', '作品文件清单过大，请减少素材或缩短文件名。');
    let origin;
    const server = this.createServer((request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Referrer-Policy', 'no-referrer');
      const reject = (status, message) => response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(request.method === 'HEAD' ? '' : message);
      if (request.headers.host !== origin?.slice(7)) return reject(403, '分享来源无效');
      if (!['GET', 'HEAD'].includes(request.method)) return reject(405, '分享只提供静态网页');
      let pathname;
      try {
        const url = new URL(request.url, origin);
        if (url.origin !== origin) return reject(403, '分享来源无效');
        pathname = decodeURIComponent(url.pathname);
      } catch { return reject(400, '请求路径无效'); }
      if (!pathname.startsWith(prefix)) return reject(404, '分享地址无效');
      const file = pathname.slice(prefix.length);
      if (file === '__share') {
        response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': receipt.length });
        response.end(request.method === 'HEAD' ? '' : receipt);
        return;
      }
      if (!file || file.startsWith('.') || file.includes('\\') || file.split('/').includes('..') || !published.has(file))
        return reject(404, '分享中没有该文件');
      try {
        const filePath = path.join(build.root, 'site', file);
        if (!regularFile(build.dir, siteRelative + file)) return reject(409, '构建文件位置异常，请重新构建');
        const content = fs.readFileSync(filePath);
        if (hash(content) !== build.manifest.hashes[file]) {
          process.stderr.write('LAN_BUILD_HASH_MISMATCH build=' + build.buildId + ' file=' + file + '\n');
          return reject(409, '构建文件校验失败，请重新构建');
        }
        response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
        response.end(request.method === 'HEAD' ? '' : content);
      } catch (error) {
        process.stderr.write('LAN_READ_FAILED build=' + build.buildId + ' file=' + file + ' code=' + error.code + '\n');
        reject(500, '分享文件读取失败，请在电脑上查看错误');
      }
    });
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, address, () => { server.off('error', reject); resolve(); });
      });
    } catch (error) {
      fail('LAN_LISTEN_FAILED', '无法在所选网络开启分享，请检查网络是否仍连接。', { address, systemCode: error.code, active: this.describe() });
    }
    server.on('error', error => process.stderr.write('LAN_SERVER_ERROR code=' + error.code + ' address=' + address + '\n'));
    origin = 'http://' + address + ':' + server.address().port;
    const url = origin + prefix + 'index.html';
    // Prepare the requested version before retiring the previous share.
    const previous = this.current;
    const share = { shareId, dir: build.dir, buildId: build.buildId,
      address, interfaceName: selected.name, url, server, title: workTitle,
      revision: buildRevision(build.manifest.hashes),
      startedAt: new Date().toISOString() };
    if (previous) {
      try { await closeServer(previous.server); }
      catch (error) { await closeServer(server); throw error; }
    }
    this.current = share;
    return this.describe();
  }

  async copy({ shareId }) {
    if (!this.current || this.current.shareId !== shareId || !this.current.server.listening)
      fail('LAN_SHARE_NOT_CURRENT', '分享已停止或地址已更新，请刷新后再复制。');
    if (!this.state().addressPresent)
      fail('LAN_INTERFACE_UNAVAILABLE', '分享网络已断开。请选择与体验电脑同网的网卡，再更新分享。');
    const { url } = this.current;
    await this.copyText(url);
    return { shareId, copied: true };
  }

  async stop({ shareId }) {
    if (!this.current || this.current.shareId !== shareId)
      fail('LAN_SHARE_NOT_CURRENT', '分享状态已变化，请刷新后再停止。', { active: this.describe() });
    const stopped = this.current.shareId;
    await closeServer(this.current.server);
    this.current = null;
    return { stopped };
  }

  async close() {
    if (this.current) await this.stop({ shareId: this.current.shareId });
  }
}

module.exports = { LanPreview, interfaces, privateIPv4 };
