'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const DEVICES = {
  phone: { id: 'phone', name: 'iPhone', width: 390, height: 844, touch: true, preset: 'iphone' },
  se: { id: 'se', name: '小屏手机', width: 320, height: 568, touch: true, preset: 'se' },
  pro: { id: 'pro', name: '大屏手机', width: 430, height: 932, touch: true, preset: 'pro-max' },
  ipad: { id: 'ipad', name: 'iPad', width: 768, height: 1024, touch: true, preset: 'ipad-p' },
  desktop: { id: 'desktop', name: '桌面', width: 1280, height: 720, touch: false, preset: 'desktop' },
};

const DEFAULT_LAYOUT = {
  original: 'none',
  itch: 'none',
  taptap: 'none',
  bilibili: 'immersive',
  xiaohongshu: 'capsule',
  douyin: 'feed',
};

const ALLOWED_LAYOUTS = {
  original: ['none'],
  itch: ['none'],
  taptap: ['none'],
  bilibili: ['immersive', 'normal', 'video'],
  xiaohongshu: ['capsule', 'legacy', 'creator', 'half'],
  douyin: ['feed', 'detail'],
};

let viewportHelper = null;
function loadViewport() {
  if (!viewportHelper) {
    const src = fs.readFileSync(path.join(__dirname, '../ui/viewport.js'), 'utf8');
    viewportHelper = vm.runInNewContext(`${src}\n;trialViewport`, {});
  }
  return viewportHelper;
}

function pushUnique(list, seen, candidate) {
  if (!candidate || typeof candidate !== 'string') return;
  const normalized = path.resolve(candidate);
  if (seen.has(normalized)) return;
  seen.add(normalized);
  list.push(normalized);
}

function playwrightCandidates(home, override, gameDir) {
  const list = [];
  const seen = new Set();
  const addPkg = (dir) => {
    if (!dir) return;
    pushUnique(list, seen, path.join(dir, 'playwright-core'));
    pushUnique(list, seen, path.join(dir, 'playwright'));
  };
  if (typeof override === 'string') pushUnique(list, seen, override);
  pushUnique(list, seen, process.env.GAME_PUBLISHER_PLAYWRIGHT);
  pushUnique(list, seen, process.env.XD_QUALITY_PLAYWRIGHT);
  if (home) addPkg(path.join(home, 'tools', 'node_modules'));
  const pluginRoot = path.resolve(__dirname, '..');
  pushUnique(list, seen, path.join(__dirname, 'play', 'vendor', 'playwright-core'));
  pushUnique(list, seen, path.join(pluginRoot, 'vendor', 'playwright-core'));
  pushUnique(list, seen, path.resolve(pluginRoot, '..', 'taptap-play', 'vendor', 'playwright-core'));
  pushUnique(list, seen, path.resolve(pluginRoot, '..', '..', '_root', 'taptap-play', 'vendor', 'playwright-core'));
  pushUnique(list, seen, path.resolve(pluginRoot, '..', '..', 'local', 'taptap-play', 'vendor', 'playwright-core'));
  if (gameDir) {
    let cur = path.resolve(gameDir);
    for (let depth = 0; depth < 5; depth += 1) {
      addPkg(path.join(cur, 'node_modules'));
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  if (process.env.NODE_PATH) {
    for (const entry of process.env.NODE_PATH.split(path.delimiter)) addPkg(entry);
  }
  if (process.platform === 'darwin') {
    addPkg('/opt/homebrew/lib/node_modules');
    addPkg('/usr/local/lib/node_modules');
  } else if (process.platform === 'win32') {
    if (process.env.APPDATA) addPkg(path.join(process.env.APPDATA, 'npm', 'node_modules'));
  } else {
    addPkg('/usr/local/lib/node_modules');
    addPkg('/usr/lib/node_modules');
  }
  return list;
}

function isLoadableModulePath(target) {
  try {
    const stat = fs.statSync(target);
    if (stat.isFile()) return true;
    if (stat.isDirectory()) return fs.existsSync(path.join(target, 'index.js')) || fs.existsSync(path.join(target, 'package.json'));
  } catch {}
  return false;
}

function resolvePlaywrightPath(home, override, gameDir) {
  if (override === false) return null;
  for (const target of playwrightCandidates(home, override, gameDir)) {
    if (isLoadableModulePath(target)) return target;
  }
  for (const pkg of ['playwright-core', 'playwright']) {
    try {
      return require.resolve(pkg);
    } catch {}
  }
  return null;
}

function resolvePlaywright(home, override, gameDir) {
  if (override === false) return null;
  for (const target of playwrightCandidates(home, override, gameDir)) {
    if (!isLoadableModulePath(target)) continue;
    try {
      const mod = require(target);
      if (mod?.chromium) return mod;
    } catch {}
  }
  for (const pkg of ['playwright-core', 'playwright']) {
    try {
      const mod = require(pkg);
      if (mod?.chromium) return mod;
    } catch {}
  }
  return null;
}

function resolveBrowserExecutable(chromium) {
  const envBrowser = process.env.XD_QUALITY_BROWSER || process.env.CHROME;
  if (envBrowser && fs.existsSync(envBrowser)) return envBrowser;
  try {
    const bundled = chromium.executablePath();
    if (bundled && fs.existsSync(bundled)) return bundled;
  } catch {}
  const candidates = process.platform === 'darwin'
    ? [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      path.join(os.homedir(), 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
    ]
    : process.platform === 'win32'
      ? [
        path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env.ProgramW6432 || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ]
      : [
        '/usr/bin/google-chrome',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/usr/bin/microsoft-edge',
      ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

function resolveLayout(platform, requested) {
  const allowed = ALLOWED_LAYOUTS[platform] || ['none'];
  if (!requested) return DEFAULT_LAYOUT[platform] || 'none';
  return allowed.includes(requested) ? requested : null;
}

function buildUrls(preview, gameKey, platform, dev, layout) {
  if (platform === 'taptap') {
    const q = new URLSearchParams({ frame: 'agent', preset: dev.preset, device: dev.id, width: String(dev.width), height: String(dev.height) });
    if (dev.touch) q.set('touch', '1');
    const interactiveUrl = `${preview.origin}/${preview.token}/play/${gameKey}/taptap/?${q.toString()}`;
    const checkQ = new URLSearchParams({ frame: 'agent', play: 'sandbox', device: dev.id, width: String(dev.width), height: String(dev.height), check: '1' });
    if (dev.touch) checkQ.set('touch', '1');
    const checkUrl = `${preview.base(gameKey, 'taptap')}index.html?${checkQ.toString()}`;
    return { previewUrl: interactiveUrl, checkUrl };
  }
  const base = `${preview.base(gameKey, platform)}index.html`;
  const q = new URLSearchParams({ frame: 'agent', device: dev.id, width: String(dev.width), height: String(dev.height), layout });
  if (dev.touch) q.set('touch', '1');
  const previewUrl = `${base}?${q.toString()}`;
  q.set('check', '1');
  const checkUrl = `${base}?${q.toString()}`;
  return { previewUrl, checkUrl };
}

async function runRuntimeCheck({ preview, gameKey, gameDir, platform, layout, device = 'phone', home, playwrightOverride, timeoutMs = 15_000 }) {
  const dev = DEVICES[device] || DEVICES.phone;
  const resolvedLayout = resolveLayout(platform, layout) || DEFAULT_LAYOUT[platform] || 'none';
  const { previewUrl, checkUrl } = buildUrls(preview, gameKey, platform, dev, resolvedLayout);
  const baseInfo = {
    platform,
    layout: resolvedLayout,
    device: { id: dev.id, name: dev.name, width: dev.width, height: dev.height },
    previewUrl,
  };
  const pw = resolvePlaywright(home, playwrightOverride, gameDir);
  if (!pw?.chromium) {
    return {
      ...baseInfo,
      runtime: {
        executed: false,
        reason: 'no-playwright',
        message: '本机未找到 playwright-core，无法自动启动无头浏览器。可直接打开 previewUrl 或使用外部脚本访问它（已内置平台 CSP 与 SDK 模拟）。',
      },
    };
  }
  const executablePath = resolveBrowserExecutable(pw.chromium);
  if (!executablePath) {
    return {
      ...baseInfo,
      runtime: {
        executed: false,
        reason: 'no-browser',
        message: '本机未找到可用的 Chrome/Chromium 可执行文件，已返回可直接访问的 previewUrl（含平台 CSP 与 SDK 模拟）。',
      },
    };
  }

  const browser = await pw.chromium.launch({ headless: true, executablePath });
  try {
    const context = await browser.newContext({
      viewport: { width: dev.width, height: dev.height },
      hasTouch: dev.touch,
      isMobile: dev.touch && dev.id !== 'ipad',
      locale: 'zh-CN',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);

    const httpErrors = [];
    const pageErrors = [];
    const consoleErrors = [];
    page.on('response', (res) => {
      if (res.status() >= 400) {
        const cleanUrl = res.url().replace(/^https?:\/\/127\.0\.0\.1:\d+\/[^/]+\//, './');
        if (cleanUrl === './favicon.ico' || cleanUrl.endsWith('/favicon.ico')) return;
        httpErrors.push({ status: res.status(), url: cleanUrl });
      }
    });
    page.on('pageerror', (err) => pageErrors.push(String(err.message || err).slice(0, 300)));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(String(msg.text()).slice(0, 300));
    });

    const hostHtml = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden}iframe{display:block;width:${dev.width}px;height:${dev.height}px;border:0}</style><body><iframe id="f" allow="autoplay; fullscreen" sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms"></iframe><script>
      window.__gp = { report: null, geometry: null, readyMs: null, btnVisibility: null, playProtocol: false, taptapReady: false, taptapState: null, logs: [], layouts: [] };
      window.addEventListener('message', (e) => {
        const d = e.data;
        if (!d || typeof d !== 'object') return;
        if (d.__g === 1) {
          window.__gp.playProtocol = true;
          if (d.type === 'ready') window.__gp.taptapReady = true;
          if (d.type === 'state') window.__gp.taptapState = d;
          return;
        }
        if (d.__gamePublisher !== 1) return;
        if (d.type === 'report') window.__gp.report = d;
        else if (d.type === 'geometry') window.__gp.geometry = d.data;
        else if (d.type === 'ready') window.__gp.readyMs = d.data?.ms ?? 0;
        else if (d.type === 'btnVisibility') window.__gp.btnVisibility = Boolean(d.data);
        else if (d.type === 'layout' && d.data?.layout) window.__gp.layouts.push(d.data.layout);
        else if (d.type === 'log' && typeof d.data === 'string' && window.__gp.logs.length < 40) window.__gp.logs.push(d.data);
      });
    </script></body>`;

    await page.route(`${preview.origin}/__runtime-host__`, (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: hostHtml }));
    await page.goto(`${preview.origin}/__runtime-host__`, { waitUntil: 'domcontentloaded' });
    await page.evaluate((src) => {
      const frame = document.getElementById('f');
      frame.src = src;
    }, checkUrl);

    if (platform === 'taptap') {
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        const frame = document.getElementById('f');
        frame.contentWindow?.postMessage({ __h: 1, type: 'run', run: true, mode: 'ai', muted: true }, '*');
      });
    }

    try {
      await page.waitForFunction(() => Boolean(window.__gp?.report), { timeout: Math.min(timeoutMs, 8000) });
    } catch {}

    const collected = await page.evaluate(() => window.__gp);
    const report = collected?.report || null;
    const view = report?.view || null;
    const probeFindings = Array.isArray(report?.found) ? report.found : [];
    const geometry = collected?.geometry || null;

    let overlaps = [];
    if (geometry && Array.isArray(view?.controls) && view.controls.length && ['bilibili', 'xiaohongshu', 'douyin'].includes(platform)) {
      try {
        overlaps = [...loadViewport().overlaps(platform, geometry, view.controls)];
      } catch {}
    }

    const nativeChannel = ['bilibili', 'xiaohongshu', 'douyin'].includes(platform);
    const playProtocolBlocked = Boolean(nativeChannel && collected?.playProtocol);
    const warnings = [];
    if (playProtocolBlocked) warnings.push('检测到 TapTap Play 协议消息（__g），当前平台不会下发启动信号，游戏可能卡在起点');
    if (overlaps.length) warnings.push(`检测到界面控件与安全区/平台组件重叠：${overlaps.join('、')}`);
    if (view?.overflowX > 2) warnings.push(`横向溢出 ${view.overflowX}px`);
    if (view?.overflowY > 2) warnings.push(`纵向溢出 ${view.overflowY}px`);
    if (platform === 'douyin' && resolvedLayout === 'feed' && collected?.readyMs == null) warnings.push('未检测到 dy.deferFeedReady() 就绪上报');
    if (platform === 'taptap' && !collected?.taptapReady) warnings.push('未收到 TapTap Play ready（__g: 1）上报');

    const ok = Boolean(
      report
      && !view?.blank
      && !view?.collapsed
      && !playProtocolBlocked
      && httpErrors.length === 0
      && pageErrors.length === 0
      && probeFindings.length === 0,
    );

    return {
      ...baseInfo,
      runtime: {
        executed: true,
        ok,
        blank: Boolean(view?.blank),
        collapsed: Boolean(view?.collapsed),
        unsure: Boolean(view?.unsure),
        overflowX: view?.overflowX ?? 0,
        overflowY: view?.overflowY ?? 0,
        readyMs: collected?.readyMs ?? null,
        playProtocolDetected: Boolean(collected?.playProtocol),
        ...(platform === 'douyin' ? { customDetailEntryButton: collected?.btnVisibility === false } : {}),
        ...(geometry?.safeArea ? { safeArea: geometry.safeArea } : {}),
        overlaps,
        warnings,
        httpErrors: httpErrors.slice(0, 20),
        pageErrors: pageErrors.slice(0, 20),
        consoleErrors: consoleErrors.slice(0, 20),
        probeFindings: probeFindings.slice(0, 20),
        sdkLogs: (collected?.logs || []).slice(0, 20),
      },
    };
  } finally {
    await browser.close();
  }
}

module.exports = {
  DEVICES, DEFAULT_LAYOUT, ALLOWED_LAYOUTS, resolveLayout,
  resolvePlaywrightPath, resolvePlaywright, resolveBrowserExecutable, runRuntimeCheck,
};
