'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { openInLauncher } = require('./launcher.cjs');
const { regularFile, safeEntry, fail } = require('./project.cjs');

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function renderStudioHtml({ token, title, mode, platform, buildId, previewUrl }) {
  const isWin = platform === 'win32';
  const initialMode = mode === 'sim-xr' ? 'sim-xr' : 'desktop';
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(title)} · WebXR Studio</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0f1419;
      --bar: #161d24;
      --border: rgba(255,255,255,.1);
      --text: #e8f0f6;
      --muted: #93a7b8;
      --accent: #6cd4dc;
      --danger: #f58a7a;
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; background: var(--bg); color: var(--text); font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Microsoft YaHei", sans-serif; }
    body { display: flex; flex-direction: column; overflow: hidden; }
    header {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 8px 10px; background: var(--bar); border-bottom: 1px solid var(--border); flex-wrap: wrap;
    }
    @media (prefers-color-scheme: light) {
      :root { color-scheme: light; --bg:#f6f8fa; --bar:#fff; --border:#d5dde4; --text:#203340; --muted:#4e6374; --accent:#77d8df; --danger:#a02e22; }
    }
    button:focus-visible { outline: 2px solid #269ea8; outline-offset: 2px; }
    .group { flex-wrap: wrap; display: flex; align-items: center; gap: 6px; min-width: 0; }
    .title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 180px; }
    .badge { font-size: 11px; color: var(--muted); padding: 2px 6px; border-radius: 999px; background: rgba(255,255,255,.06); }
    button {
      font: inherit; color: var(--text); background: rgba(255,255,255,.07);
      border: 1px solid var(--border); border-radius: 6px; padding: 4px 9px; cursor: pointer; white-space: nowrap;
    }
    button:hover:not(:disabled):not(.active) { background: var(--border); }
    button.active { background: var(--accent); color: #081218; border-color: transparent; font-weight: 600; }
    button.warn { border-color: rgba(245,138,122,.5); color: var(--danger); }
    button:disabled { opacity: .45; cursor: default; }
    .viewport {
      flex: 1; position: relative; display: flex; align-items: center; justify-content: center;
      overflow: hidden; background: #090e12; padding: 0;
    }
    .viewport.sim-xr { padding: 12px; container-type: size; flex-direction: column; gap: 8px; }
    .frame-wrap { width: 100%; height: 100%; position: relative; display: flex; align-items: center; justify-content: center; }
    .viewport.sim-xr .frame-wrap {
      width: min(640px, 100cqw, max(0px, 100cqh - 32px)); height: auto; aspect-ratio: 1;
      border: 1px solid rgba(108,212,220,.45); border-radius: 14px; overflow: hidden;
      box-shadow: 0 0 0 1px rgba(108,212,220,.15), 0 16px 40px rgba(0,0,0,.45);
    }
    .sim-tag {
      display: none; pointer-events: none;
      font-size: 12px; padding: 2px 8px; border-radius: 999px; background: rgba(9,18,24,.82); color: var(--accent);
      border: 1px solid rgba(108,212,220,.35);
    }
    .viewport.sim-xr .sim-tag { display: inline-block; }
    iframe { width: 100%; height: 100%; border: 0; background: #0d1720; }
    .drawer {
      display: none; max-height: 180px; overflow: auto; padding: 8px 12px;
      background: var(--bar); border-top: 1px solid var(--border); font-size: 12px;
    }
    .drawer.open { display: block; }
    .diag-item { padding: 4px 0; border-bottom: 1px solid rgba(255,255,255,.06); color: var(--danger); word-break: break-word; }
    .status-line { padding: 4px 10px; font-size: 12px; color: var(--muted); background: var(--bar); border-top: 1px solid var(--border); display: flex; justify-content: space-between; gap: 8px; }
  </style>
</head>
<body>
  <header>
    <div class="group">
      <span class="title" id="sceneTitle">${esc(title)}</span>
      <span class="badge" id="buildBadge">${esc(buildId.slice(0, 8))}</span>
    </div>
    <div class="group">
      <button id="modeDesktop" class="${initialMode === 'desktop' ? 'active' : ''}">桌面</button>
      <button id="modeSimXr" class="${initialMode === 'sim-xr' ? 'active' : ''}">模拟 XR</button>
      <button id="btnRebuild">重建</button>
      <button id="btnDiag">诊断 0</button>
      ${isWin ? '<button id="btnGlasses">眼镜试玩</button>' : ''}
    </div>
  </header>
  <div class="viewport ${initialMode === 'sim-xr' ? 'sim-xr' : ''}" id="viewport">
    <span class="sim-tag" role="status">方形视口 · 未确认投影</span>
    <div class="frame-wrap">
      <iframe id="previewFrame" src="about:blank" allow="xr-spatial-tracking; fullscreen"></iframe>
    </div>
  </div>
  <div class="drawer" id="diagDrawer"></div>
  <div class="status-line">
    <span id="statusText" role="status">就绪</span>
    <span>WebXR Studio</span>
  </div>
  <script>
    const TOKEN = ${JSON.stringify(token)};
    const viewport = document.getElementById('viewport');
    const frame = document.getElementById('previewFrame');
    const buildBadge = document.getElementById('buildBadge');
    const statusText = document.getElementById('statusText');
    const btnDiag = document.getElementById('btnDiag');
    const diagDrawer = document.getElementById('diagDrawer');
    const modeDesktop = document.getElementById('modeDesktop');
    const modeSimXr = document.getElementById('modeSimXr');
    let currentBuildId = ${JSON.stringify(buildId)};

    let previewUrl = ${JSON.stringify(previewUrl)};
    let mode;
    const tag = document.querySelector('.sim-tag');
    function loadPreview() {
      if (!previewUrl) return; // An evicted preview needs a fresh URL from the state request.
      const target = new URL(previewUrl);
      if (mode === 'sim-xr') target.searchParams.set('webxrSimulation', '45');
      tag.textContent = '方形视口 · 未确认投影';
      frame.src = target.href;
    }
    addEventListener('message', event => {
      if (!previewUrl || event.source !== frame.contentWindow || event.origin !== new URL(previewUrl).origin ||
          event.data?.type !== 'webxr-simulation' || mode !== 'sim-xr') return;
      const result = event.data.result;
      tag.textContent = !result?.active ? '方形视口 · 未确认投影' :
        result.verticalFov === 45 && result.fits ? '模拟垂直视野 45° · 双眼范围通过' : '模拟视野检查失败';
    });
    function setMode(next) {
      if (mode === next) return;
      mode = next;
      const sim = mode === 'sim-xr';
      viewport.classList.toggle('sim-xr', sim);
      modeDesktop.classList.toggle('active', !sim);
      modeSimXr.classList.toggle('active', sim);
      modeDesktop.setAttribute('aria-pressed', String(!sim));
      modeSimXr.setAttribute('aria-pressed', String(sim));
      loadPreview();
    }
    setMode(${JSON.stringify(initialMode)});
    modeDesktop.onclick = () => setMode('desktop');
    modeSimXr.onclick = () => setMode('sim-xr');
    btnDiag.onclick = () => diagDrawer.classList.toggle('open');

    async function api(path, method = 'GET') {
      const res = await fetch(path, { method, headers: { 'X-Studio-Token': TOKEN } });
      return res.json();
    }

    function renderDiag(list) {
      btnDiag.textContent = '诊断 ' + list.length;
      btnDiag.classList.toggle('warn', list.length > 0);
      diagDrawer.replaceChildren();
      if (!list.length) diagDrawer.textContent = '当前构建暂无错误。';
      for (const item of list.slice(-30).reverse()) {
        const line = document.createElement('div');
        line.className = 'diag-item';
        line.textContent = [item.kind || item.code, item.source || item.file, item.line, item.message || item.text]
          .filter(Boolean).join(' · ');
        diagDrawer.append(line);
      }
    }
    let generation = 0;
    let polling = false;
    const rebuild = document.getElementById('btnRebuild');
    function showError(error) {
      statusText.textContent = 'Studio 请求失败 · ' + error.message;
      renderDiag([{ kind: error.code || 'STUDIO', message: error.message }]);
    }
    function display(result) {
      currentBuildId = result.buildId;
      previewUrl = result.previewUrl;
      buildBadge.textContent = currentBuildId.slice(0, 8);
      loadPreview();
    }
    async function refreshState() {
      if (polling || rebuild.disabled) return;
      polling = true;
      const start = generation;
      try {
        const data = await api('/__studio/state');
        if (start !== generation) return;
        if (!data.ok) return showError(data);
        const { buildId, attempt, runtime } = data.result;
        const list = [...runtime];
        if (attempt?.status === 'failed') {
          list.push(...(attempt.diagnostics || []), { kind: attempt.code, message: attempt.message });
          statusText.textContent = '构建失败 · 仍显示 ' + currentBuildId.slice(0, 8);
        } else if (attempt?.status === 'building') {
          statusText.textContent = '正在构建…';
        } else if (buildId !== currentBuildId || previewUrl !== data.result.previewUrl) {
          display(data.result);
          statusText.textContent = '已同步新构建 ' + buildId.slice(0, 8);
        } else if (/^(Studio 请求失败|正在构建|构建失败)/.test(statusText.textContent)) {
          statusText.textContent = '当前构建 ' + buildId.slice(0, 8);
        }
        renderDiag(list);
      } catch (error) {
        if (start === generation) showError(error);
      } finally { polling = false; }
    }
    rebuild.onclick = async () => {
      generation++;
      rebuild.disabled = true;
      statusText.textContent = '正在重新构建…';
      try {
        const res = await api('/__studio/rebuild', 'POST');
        if (res.ok) {
          display(res.result);
          statusText.textContent = '构建完成 ' + currentBuildId.slice(0, 8);
        } else showError(res);
      } catch (error) { showError(error); }
      finally { rebuild.disabled = false; refreshState(); }
    };

    const btnGlasses = document.getElementById('btnGlasses');
    if (btnGlasses) {
      btnGlasses.onclick = async () => {
        btnGlasses.disabled = true;
        statusText.textContent = '正在发送到妙趣象 XR 浏览器…';
        try {
          const res = await api('/__studio/glasses', 'POST');
          statusText.textContent = res.ok ? '已发送到妙趣象 XR 浏览器，请在网页点击「进入 XR」' : ('发送失败：' + res.message);
        } catch (error) { showError(error); }
        finally { btnGlasses.disabled = false; }
      };
    }

    setInterval(refreshState, 1800);
    refreshState();
  </script>
</body>
</html>`;
}

function menuProject(root, previous) {
  if (previous) {
    const relative = path.relative(root, previous).split(path.sep).join('/');
    if (relative && safeEntry(root, relative)?.isDirectory() && regularFile(previous, 'index.html')) {
      return previous;
    }
  }
  if (regularFile(root, 'index.html')) return root;
  let candidate;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const child = path.join(root, entry.name);
    if (!regularFile(child, '.webxr/state.json') || !regularFile(child, 'index.html')) continue;
    if (candidate) {
      fail('MULTIPLE_SCENES', '这个文件夹里有多个 WebXR 作品。请在对话里指定要预览的作品，或打开它所在的文件夹。');
    }
    candidate = child;
  }
  if (!candidate) {
    fail('ENTRY_MISSING', '当前目录和直属子目录里未找到可预览的 WebXR 作品。请在对话里新建作品，或打开作品所在的文件夹。');
  }
  return candidate;
}

class StudioHost {
  constructor(tools) {
    this.tools = tools;
    this.sessions = new Map();
    this.lastPreview = new Map();
  }

  async open({ dir, workdir = dir, sessionId, mode = 'desktop', fromMenu = false, reuseBuild = false }) {
    const root = fs.realpathSync(workdir);
    const taskFolder = JSON.stringify([sessionId, root]);
    const previous = this.lastPreview.get(taskFolder);
    const canonical = fromMenu
      ? menuProject(root, previous?.root === root ? previous.dir : undefined)
      : fs.realpathSync(dir);
    const relative = path.relative(root, canonical);
    if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') {
      fail('INVALID_RELATIVE_DIR', '作品目录超出当前任务的工作目录。');
    }
    if (!fs.lstatSync(path.join(canonical, 'index.html'), { throwIfNoEntry: false })) {
      return {
        ok: false,
        code: 'ENTRY_MISSING',
        message: '当前目录缺少 WebXR 作品入口 index.html。请先创建作品，或切换到作品所在的任务目录。',
        details: { dir: canonical },
      };
    }
    // A card click has no fresh workdir write permission. Only reopen a
    // successful build for which preview/start validates the source hashes.
    if (!reuseBuild) {
      const built = await this.tools.call('project/build', { dir: canonical });
      if (!built.ok) return built;
    }
    const preview = await this.tools.call('preview/start', { dir: canonical });
    if (!preview.ok) return preview;
    if (sessionId) this.lastPreview.set(taskFolder, { root, dir: canonical });

    const existing = this.sessions.get(canonical);
    if (existing && existing.server.listening) {
      existing.buildId = preview.result.buildId;
      existing.previewUrl = preview.result.url;
      existing.mode = mode === 'sim-xr' ? 'sim-xr' : 'desktop';
      return {
        ok: true,
        result: {
          dir: canonical,
          buildId: existing.buildId,
          previewUrl: existing.previewUrl,
          studioUrl: `${existing.origin}/?mode=${existing.mode}`,
        },
      };
    }

    const token = crypto.randomBytes(16).toString('hex');
    const session = {
      dir: canonical,
      token,
      title: path.basename(canonical),
      mode: mode === 'sim-xr' ? 'sim-xr' : 'desktop',
      buildId: preview.result.buildId,
      previewUrl: preview.result.url,
      origin: '',
      server: null,
    };

    // Handle a missing Host here too, so every rejected authority gets the same 403.
    const server = http.createServer({ requireHostHeader: false }, async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (req.headersDistinct.host?.length !== 1 || 'http://' + req.headers.host !== session.origin) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: 'STUDIO_HOST_INVALID', message: 'Studio 请求地址与当前预览地址不匹配。' }));
        return;
      }
      let url;
      try {
        url = new URL(req.url, session.origin);
      } catch (error) {
        console.warn('STUDIO_INVALID_REQUEST_URL', error.code);
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, code: 'STUDIO_INVALID_REQUEST_URL', message: 'Studio 请求地址无效。' }));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/') {
        const reqMode = url.searchParams.get('mode') || session.mode;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(renderStudioHtml({
          token: session.token,
          title: session.title,
          mode: reqMode,
          platform: process.platform,
          buildId: session.buildId,
          previewUrl: this.tools.previews.current(session.dir, session.buildId)?.url ?? null,
        }));
        return;
      }
      if (url.pathname.startsWith('/__studio/')) {
        if (req.headers['x-studio-token'] !== session.token) {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, code: 'FORBIDDEN', message: 'Studio token 无效' }));
          return;
        }
        if (url.pathname === '/__studio/state' && req.method === 'GET') {
          const state = await this.state(session);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(state));
          return;
        }
        if (url.pathname === '/__studio/rebuild' && req.method === 'POST') {
          const nextBuild = await this.tools.call('project/build', { dir: session.dir });
          if (!nextBuild.ok) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(nextBuild));
            return;
          }
          const nextPreview = await this.tools.call('preview/start', { dir: session.dir });
          if (nextPreview.ok) {
            session.buildId = nextPreview.result.buildId;
            session.previewUrl = nextPreview.result.url;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(nextPreview.ok
            ? { ok: true, result: { buildId: session.buildId, previewUrl: session.previewUrl } }
            : nextPreview));
          return;
        }
        if (url.pathname === '/__studio/glasses' && req.method === 'POST') {
          if (process.platform !== 'win32') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, code: 'LAUNCHER_UNSUPPORTED', message: '本机眼镜试玩需要 Windows 版妙趣象 XR 浏览器。' }));
            return;
          }
          try {
            const preview = await this.ensurePreview(session);
            if (!preview.ok) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(preview));
              return;
            }
            const opened = await openInLauncher({ url: preview.result.url, buildId: preview.result.buildId, requestId: crypto.randomUUID() });
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, result: opened }));
          } catch (error) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, code: error.code || 'LAUNCHER_FAILED', message: error.message }));
          }
          return;
        }
      }
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    session.server = server;
    session.origin = 'http://127.0.0.1:' + server.address().port;
    this.sessions.set(canonical, session);
    return {
      ok: true,
      result: {
        dir: canonical,
        buildId: session.buildId,
        previewUrl: session.previewUrl,
        studioUrl: `${session.origin}/?mode=${session.mode}`,
      },
    };
  }

  async ensurePreview(session, buildId = session.buildId) {
    const current = this.tools.previews.current(session.dir, buildId);
    if (current && buildId === session.buildId) {
      session.previewUrl = current.url;
      return { ok: true, result: current };
    }
    // Refresh and concurrent state requests must share one validated restart.
    if (!session.starting) {
      session.starting = this.tools.call('preview/start', { dir: session.dir })
        .finally(() => { session.starting = null; });
    }
    const next = await session.starting;
    if (next.ok) {
      session.buildId = next.result.buildId;
      session.previewUrl = next.result.url;
    }
    return next;
  }

  async state(session) {
    const { dir } = session;
    const read = () => this.tools.call('project/diagnostics', { dir, buildId: session.buildId });
    let diag = await read();
    if (!diag.ok) return diag;
    const latest = diag.result.attempt;
    // Only switch to a validated snapshot. Keep the last good preview and its
    // runtime log visible while the next build is in progress or has failed.
    const next = await this.ensurePreview(session, latest?.status === 'succeeded' ? latest.buildId : session.buildId);
    if (!next.ok) return next;
    if (diag.result.buildId !== session.buildId) {
      diag = await read();
      if (!diag.ok) return diag;
    }
    const { attempt, runtime, buildId } = diag.result;
    return { ok: true, result: { buildId, previewUrl: session.previewUrl, attempt, runtime } };
  }

  async stop({ dir, all = false } = {}) {
    const targets = all
      ? [...this.sessions.values()]
      : [...this.sessions.values()].filter(s => dir && s.dir === fs.realpathSync(dir));
    for (const session of targets) {
      this.sessions.delete(session.dir);
      for (const [sessionId, previous] of this.lastPreview) {
        if (previous.dir === session.dir) this.lastPreview.delete(sessionId);
      }
      if (session.server?.listening) {
        await new Promise(resolve => {
          session.server.close(() => resolve());
          session.server.closeAllConnections();
        });
      }
      // Finish any pending restart before the worker stops this project's previews.
      if (session.starting) await session.starting;
    }
    return { ok: true, result: { stopped: targets.map(t => t.dir) } };
  }

  async close() {
    await this.stop({ all: true });
  }
}

module.exports = { StudioHost };
