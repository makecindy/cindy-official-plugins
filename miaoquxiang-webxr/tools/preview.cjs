const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { readyBuild, fail, hash, regularFile, diagnosticLimit } = require('./project.cjs');

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.txt': 'text/plain',
};

// Runs before the work's own scripts, including errors caught and printed by the viewer.
function browserReporter(endpoint, buildId) {
  const literal = value => JSON.stringify(value);
  return `(() => {
    const endpoint = ${literal(endpoint)};
    const buildId = ${literal(buildId)};
    const stringify = value => value instanceof Error ? value.stack || value.message :
      typeof value === 'string' ? value : JSON.stringify(value);
    const warning = console.warn.bind(console);
    function errorLocation(error) {
      const match = error?.stack?.match(/(http[^\\s)]+):(\\d+):(\\d+)/);
      return match ? {source:match[1],line:Number(match[2]),column:Number(match[3]),stack:error.stack.slice(0,4000)} : {};
    }
    let quotaReached = false;
    function send(event) {
      if (quotaReached) return;
      const data = {...event, buildId, occurredAt: new Date().toISOString()};
      fetch(endpoint, {method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(data),keepalive:true}).then(response => {
          if (response.status === 429) {
            if (!quotaReached) warning('本次构建的诊断日志已达到上限');
            quotaReached = true;
          } else if (!response.ok) warning('预览诊断保存失败 HTTP ' + response.status);
        }).catch(error => warning('预览诊断保存失败',error.message));
    }
    addEventListener('error', event => {
      const source = event.filename || event.target?.src || event.target?.href || '';
      const message = event.message || '资源加载失败';
      send({kind:'error',message:message.slice(0,4000),source,
        line:event.lineno,column:event.colno,stack:event.error?.stack?.slice(0,4000)});
    },true);
    addEventListener('unhandledrejection', event =>
      send({kind:'unhandledrejection',message:String(stringify(event.reason)).slice(0,4000),...errorLocation(event.reason)}));
    const original = console.error.bind(console);
    console.error = (...args) => {
      original(...args);
      try { send({kind:'console.error',message:args.map(stringify).join(' ').slice(0,4000),...errorLocation(args.find(value=>value instanceof Error))}); }
      catch(error) { warning('预览诊断序列化失败',error.message); }
    };
  })();`;
}

const defaultMaxPerProject = 2;
const defaultMaxTotal = 8;

async function closeServer(server) {
  if (!server.listening) return;
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

class Previews {
  constructor(options = {}) {
    this.sessions = new Map();
    this.clock = 0;
    this.maxPerProject = Number.isInteger(options.maxPerProject) && options.maxPerProject >= 1 ? options.maxPerProject : defaultMaxPerProject;
    this.maxTotal = Number.isInteger(options.maxTotal) && options.maxTotal >= 1 ? options.maxTotal : defaultMaxTotal;
    this.isProtected = typeof options.isProtected === 'function' ? options.isProtected : () => false;
    this.onEvict = typeof options.onEvict === 'function' ? options.onEvict : null;
  }

  async start(input) {
    const build = readyBuild(input.dir);
    const key = build.dir + ':' + build.buildId;
    if (this.sessions.has(key)) {
      const existing = this.sessions.get(key);
      if (existing.server.listening) {
        existing.lastUsedAt = ++this.clock;
        return this.describe(existing);
      }
      this.sessions.delete(key);
    }
    const prefix = '/' + build.buildId + '/' + crypto.randomBytes(16).toString('hex') + '/';
    const endpoint = prefix + '__diagnostics';
    const buildRelative = '.webxr/builds/' + build.buildId;
    const reportRelative = buildRelative + '/runtime.jsonl';
    const reportFile = path.join(build.dir, reportRelative);
    let origin;
    let session;
    let quotaReported = false;
    const server = http.createServer((request, response) => {
      if (session) {
        session.activeRequests += 1;
        let finished = false;
        const release = () => {
          if (finished) return;
          finished = true;
          session.activeRequests -= 1;
        };
        response.once('finish', release);
        response.once('close', release);
      }
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      const reject = (status, message) => response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }).end(message);
      if (request.headers.host !== origin.slice(7)) return reject(403, '预览来源无效');
      if (session) session.lastUsedAt = ++this.clock;
      let pathname;
      try {
        pathname = decodeURIComponent(new URL(request.url, origin).pathname);
      } catch {
        return reject(400, '请求路径无效');
      }
      if (pathname === prefix + '__instance') {
        if (request.method !== 'GET') return reject(405, '实例检查只接受 GET');
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ kind: 'miaoquxiang-webxr-preview', version: 1, buildId: build.buildId }));
        return;
      }
      if (pathname === endpoint) {
        if (request.method !== 'POST' || request.headers.origin !== origin ||
            request.headers['content-type'] !== 'application/json') return reject(403, '诊断来源无效');
        const chunks = [];
        let bytes = 0;
        request.on('data', chunk => {
          bytes += chunk.length;
          if (bytes <= 16384) chunks.push(chunk);
        });
        request.on('end', () => {
          if (bytes > 16384) return reject(413, '诊断过长');
          try {
            const event = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (event.buildId !== build.buildId || !['error', 'unhandledrejection', 'console.error'].includes(event.kind) ||
                typeof event.message !== 'string') return reject(400, '诊断格式无效');
            let source;
            if (event.source) {
              const url = new URL(event.source, origin);
              source = url.origin === origin ? decodeURIComponent(url.pathname).slice(prefix.length) : url.origin + url.pathname;
            }
            const diagnostic = {
              buildId: build.buildId, kind: event.kind, message: event.message.slice(0,4000),
              file: source, line: event.line, column: event.column, stack: event.stack,
              occurredAt: event.occurredAt, receivedAt: new Date().toISOString(),
            };
            const record = JSON.stringify(diagnostic) + '\n';
            const size = regularFile(build.dir, reportRelative)?.size || 0;
            const nextSize = size + Buffer.byteLength(record);
            if (nextSize > diagnosticLimit) {
              if (!quotaReported) {
                process.stderr.write('PREVIEW_DIAGNOSTIC_LIMIT build=' + build.buildId + ' attemptedBytes=' + nextSize + ' limit=' + diagnosticLimit + '\n');
                quotaReported = true;
              }
              return reject(429, '本次构建的诊断日志已达到上限');
            }
            fs.appendFileSync(reportFile, record);
            response.writeHead(204).end();
          } catch (error) {
            process.stderr.write('PREVIEW_DIAGNOSTIC_FAILED ' + error.message + '\n');
            reject(500, '诊断保存失败');
          }
        });
        return;
      }
      if (!['GET', 'HEAD'].includes(request.method)) return reject(405, '请求方法无效');
      if (pathname === '/favicon.ico') return response.writeHead(204).end();
      if (!pathname.startsWith(prefix)) return reject(404, '预览不存在');
      const file = pathname.slice(prefix.length) || 'index.html';
      if (file === '__diagnostics.js') {
        response.writeHead(200, { 'Content-Type': types['.js'] });
        response.end(request.method === 'HEAD' ? '' : browserReporter(endpoint, build.buildId));
        return;
      }
      if (!Object.hasOwn(build.manifest.hashes, file)) return reject(404, '构建中没有该文件');
      try {
        if (!regularFile(build.dir, buildRelative + '/site/' + file)) return reject(409, '构建文件位置异常，请重新构建');
        const content = fs.readFileSync(path.join(build.root, 'site', file));
        if (hash(content) !== build.manifest.hashes[file]) {
          return reject(409, '构建文件校验失败，请重新构建');
        }
        let output = content;
        if (path.extname(file) === '.html') {
          const html = content.toString('utf8');
          const reporter = '<script src="' + prefix + '__diagnostics.js"></script>';
          // Keep original source line numbers stable for browser diagnostics.
          output = /<head\b[^>]*>/i.test(html) ? html.replace(/<head\b[^>]*>/i, tag => tag + reporter) : reporter + html;
        }
        response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
        response.end(request.method === 'HEAD' ? '' : output);
      } catch (error) {
        process.stderr.write('PREVIEW_READ_FAILED ' + file + ' ' + error.message + '\n');
        reject(500, '预览读取失败');
      }
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    origin = 'http://127.0.0.1:' + server.address().port;
    session = {
      key, server, dir: build.dir, buildId: build.buildId,
      url: origin + prefix + 'index.html',
      lastUsedAt: ++this.clock, activeRequests: 0,
    };
    this.sessions.set(key, session);
    await this.trim(key);
    return this.describe(session);
  }

  describe(session) {
    return { dir: session.dir, buildId: session.buildId, url: session.url };
  }

  // Studio polling must not count as traffic for the preview eviction policy.
  current(dir, buildId) {
    const session = this.sessions.get(dir + ':' + buildId);
    return session?.server.listening ? this.describe(session) : undefined;
  }

  async trim(keepKey) {
    const evictedDirs = new Set();
    const eligible = candidates => candidates
      .filter(session => session.key !== keepKey && session.activeRequests === 0 && !this.isProtected(session))
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
    const evictOne = async victim => {
      this.sessions.delete(victim.key);
      evictedDirs.add(victim.dir);
      try {
        await closeServer(victim.server);
      } catch (error) {
        process.stderr.write('PREVIEW_EVICT_FAILED build=' + victim.buildId + ' ' + error.message + '\n');
      }
    };
    const dirs = new Set([...this.sessions.values()].map(session => session.dir));
    for (const dir of dirs) {
      while (true) {
        const group = [...this.sessions.values()].filter(session => session.dir === dir);
        if (group.length <= this.maxPerProject) break;
        const [victim] = eligible(group);
        if (!victim) break;
        await evictOne(victim);
      }
    }
    while (this.sessions.size > this.maxTotal) {
      const [victim] = eligible([...this.sessions.values()]);
      if (!victim) break;
      await evictOne(victim);
    }
    if (this.onEvict) {
      for (const dir of evictedDirs) await this.onEvict(dir);
    }
    return [...evictedDirs];
  }

  async stop({ dir, buildId }) {
    const selected = [...this.sessions.values()].filter(session => session.dir === fs.realpathSync(dir) && (!buildId || session.buildId === buildId));
    if (!selected.length) fail('PREVIEW_NOT_RUNNING', '当前工作进程没有这个预览。');
    for (const session of selected) {
      this.sessions.delete(session.key);
      await closeServer(session.server);
    }
    return { stopped: selected.map(session => session.buildId) };
  }

  async close() {
    for (const session of [...this.sessions.values()]) await this.stop(session);
  }
}

module.exports = { Previews };
