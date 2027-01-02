'use strict';

// 子进程模式：Cindy 正式包关了 RunAsNode，worker 不能用 process.execPath 再起 Node。
// 宿主代启本入口，每个子进程只跑一次 CLI。只有 __taptap_quality 从标准输入接收自检浏览器地址。
if (process.argv[2] === '__taptap_confirm_publish') {
  const [, , , dir, creatorApproval, ...args] = process.argv;
  if (!/^[a-f0-9]{64}$/.test(creatorApproval) || args[0] !== 'publish' || !args.includes('--public')) throw Error('Invalid publish confirmation');
  process.chdir(dir);
  // Pass a card decision directly to the bundled module. It is never a public CLI option.
  import('./taptap-play.mjs').then(cli => cli.main(args, { creatorApproval })).then(code => { process.exitCode = code; });
  return;
}
if (process.argv[2] === '__taptap_cli' || process.argv[2] === '__taptap_quality') {
  const pooled = process.argv[2] === '__taptap_quality';
  if (pooled && process.argv[4] !== 'quality') throw Error('Invalid self-check command');
  const cliDir = process.argv[3];
  const cliBin = require('node:path').join(__dirname, 'taptap-play.mjs');
  try { if (cliDir) process.chdir(cliDir); } catch {}
  // taptap-play quality 用 playwright-core 驱动本机 Chrome / Edge；插件随包带一份，作者不用自己装
  // 打包时按 binary-dependencies.json 从 npm 收进插件根目录的 vendor/
  const pw = require('node:path').join(__dirname, '..', '..', 'vendor', 'playwright-core');
  if (!process.env.XD_QUALITY_PLAYWRIGHT && require('node:fs').existsSync(pw)) process.env.XD_QUALITY_PLAYWRIGHT = pw;
  if (process.argv[4] === 'quality') require('./quality-browser.cjs').applyWindowsBrowserEnv(process.env);
  process.argv = [process.argv[0], cliBin, ...process.argv.slice(4)];
  const ready = pooled ? require('./quality-browser.cjs').connectClient(process.stdin) : Promise.resolve();
  ready.then(() => import(require('node:url').pathToFileURL(cliBin).href)).catch(err => {
    process.stderr.write(String(err && err.stack || err) + '\n');
    process.exit(1);
  });
  return;
}

// TapTap Play Studio 随包 Node 工作进程（JSON-RPC stdio）
// 负责：
// 1. 托管多分辨率 + 双源隔离/虚拟 SDK v2 本地创作工作台服务（/_studio/）
// 2. 驱动同源单文件 CLI（node/taptap-play.mjs --json）完成 init / check / publish / manage
// 3. 驱动 CLI 的 taptap-play quality 本地自检（随包 playwright-core + 本机 Chrome / Edge），只给证据和建议，不当门槛

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const zlib = require('node:zlib');
const { renderQrPng } = require('./qr.cjs');
const { renderFeedHostHtml, renderFirstPartySdk } = require('./mock-sdk.cjs');
const { createAppShell, renderAppFeed, appFeedHeaders } = require('./app-shell.cjs');
const { renderStudioWorkbenchHtml } = require('./studio-html.cjs');
const { renderRemoteWallHtml } = require('./remote-wall.cjs');
const { listGameFiles } = require('./first-screen.cjs');
const follow = require('./follow.cjs');
const wishes = require('./wish-followup.cjs');
const comments = require('./comments.cjs');
const { runGate } = require('./play-gate.cjs');
const cover = require('./cover.cjs');
const categories = require('./categories.json');
function studioLook(key) {
  const look = cover.storeLook(key);
  return { ...look, categoryLabel: categories[look.category] || null };
}
const policy = require('./policy.cjs');
const crypto = require('node:crypto');

// 测试可用环境变量换成桩 CLI 和临时状态文件，不碰用户真实数据
const CLI_BIN = process.env.TAPTAP_PLAY_CLI_BIN || path.join(__dirname, 'taptap-play.mjs');
const VENDOR_PLAYWRIGHT = path.join(__dirname, '..', '..', 'vendor', 'playwright-core');

const CONTENT_TYPES = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  atlas: 'text/plain; charset=utf-8',
  fnt: 'text/plain; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  ico: 'image/x-icon',
  ktx2: 'image/ktx2',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  webm: 'video/webm',
  mp4: 'video/mp4',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  bin: 'application/octet-stream',
  basis: 'application/octet-stream',
};

const ERROR_PROBE = `<script data-tp-probe>(function(){if(window.__tpProbed)return;window.__tpProbed=true;var post=function(m){try{parent.postMessage(m,'*')}catch(e){}};var p=function(x){post({__xdDevErr:1,payload:x})};addEventListener('error',function(e){if(e.target&&e.target!==window&&e.target.tagName){return}p({message:e.message||String(e.error||'Error'),file:e.filename||'',line:e.lineno||0,col:e.colno||0})},true);addEventListener('unhandledrejection',function(e){p({message:'UnhandledRejection: '+((e.reason&&e.reason.message)||String(e.reason||''))})});addEventListener('securitypolicyviolation',function(e){p({message:'CSP 沙盒拦截: '+e.violatedDirective+' '+(e.blockedURI||'')})});try{var ce=console.error;console.error=function(){try{var m=[].slice.call(arguments).map(function(a){return a&&a.message?a.message:(typeof a==='object'?JSON.stringify(a):String(a))}).join(' ');p({message:'console.error: '+String(m).slice(0,300),console:true})}catch(e){}return ce.apply(console,arguments)}}catch(e){}try{if(navigator&&typeof navigator.vibrate==='function'){var orig=navigator.vibrate.bind(navigator);navigator.vibrate=function(pat){var pos=typeof pat==='number'?pat>0:(Array.isArray(pat)&&pat.some(function(n,i){return i%2===0&&Number(n)>0}));post({__xdDevVibrate:1,positive:pos});return orig.apply(navigator,arguments)}}}catch(e){}})();</script>`;

// 同源试玩时额外注入：帧间隔、长任务、WebGL 上下文丢失（对应 dev/check-game.cjs 的探针）
const PERF_PROBE = `<script data-tp-perf>(function(){if(window.__xdProbe)return;var P={webglLost:0,rafFrames:0,maxRafGap:0,longTasks:0,maxLongTask:0},last=0;function tick(t){if(last&&document.visibilityState==='visible'){var g=t-last;if(g>P.maxRafGap)P.maxRafGap=Math.round(g)}last=t;P.rafFrames++;requestAnimationFrame(tick)}requestAnimationFrame(tick);try{new PerformanceObserver(function(l){l.getEntries().forEach(function(e){P.longTasks++;if(e.duration>P.maxLongTask)P.maxLongTask=Math.round(e.duration)})}).observe({type:'longtask',buffered:true})}catch(e){}var lost=function(){P.webglLost++};addEventListener('webglcontextlost',lost,true);window.__xdProbe={get:function(){return Object.assign({},P)},reset:function(){P.maxRafGap=0;P.rafFrames=0;P.longTasks=0;P.maxLongTask=0;last=0}}})();</script>`;

// 电脑上模拟手机：游戏按触屏判断该不该显示屏幕按键，和在 App 里一样。真正的点按仍来自鼠标。
const TOUCH_PROBE = `<script data-tp-touch>(function(){var fix=function(q){return String(q).replace(/\\((?:any-)?pointer:\\s*(coarse|fine)\\)|\\((?:any-)?hover:\\s*hover\\)/g,function(_,k){return k==='coarse'?'(min-width:0px)':'(max-width:0px)'})};var mm=window.matchMedia.bind(window);window.matchMedia=function(q){return mm(fix(q))};try{Object.defineProperty(navigator,'maxTouchPoints',{configurable:true,get:function(){return 5}})}catch(e){}addEventListener('DOMContentLoaded',function(){var walk=function(rules){for(var i=0;i<rules.length;i++){var r=rules[i];if(r.media&&/pointer|hover/.test(r.media.mediaText))r.media.mediaText=fix(r.media.mediaText);if(r.cssRules)walk(r.cssRules)}};for(var i=0;i<document.styleSheets.length;i++){try{walk(document.styleSheets[i].cssRules)}catch(e){}}})})();</script>`;

function injectProbe(buf, extra = '', mobile = false) {
  const html = buf.toString('utf8');
  const m = /<head\b[^>]*>/i.exec(html) || /^\s*<!doctype[^>]*>/i.exec(html);
  const idx = m ? m.index + m[0].length : 0;
  return Buffer.from(html.slice(0, idx) + policy.STUDIO_PREVIEW + (mobile ? '' : ERROR_PROBE) + extra + html.slice(idx), 'utf8');
}

function contentTypeFor(relPath) {
  const name = String(relPath || '').split('/').pop();
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  return CONTENT_TYPES[ext] || 'application/octet-stream';
}

// 随 CLI 打包的 server/shared/open-policy.js。
const sandboxSecurityHeaders = policy.openSecurityHeaders;

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function loadOptionalAchievements(gameDir) {
  const candidates = [
    path.join(gameDir, 'achievements.json'),
    path.join(gameDir, 'dev', 'achievements.json'),
  ];
  for (const p of candidates) {
    const raw = readJsonSafe(p);
    if (!raw) continue;
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw.achievements) ? raw.achievements : (Array.isArray(raw.items) ? raw.items : []));
    if (list.length) {
      return list.slice(0, 24).map((a, idx) => ({
        id: String(a.id || a.key || `ach-${idx + 1}`),
        key: String(a.key || a.metric || a.event || a.id || `ach-${idx + 1}`),
        name: String(a.name || a.title || a.id || `成就 ${idx + 1}`),
        desc: String(a.desc || a.description || ''),
        kind: a.kind || (a.milestone ? 'mark' : (Number(a.target) > 1 ? 'metric' : 'event')),
        target: Math.max(1, Number(a.target) || 1),
        icon: String(a.icon || '🏆'),
      }));
    }
  }
  return [];
}

// Cindy 的任务常在项目的 git worktree 里跑，游戏却放在主目录（如 repos/<游戏>）。返回工作区在主目录里对应的文件夹。
// 只认登记在主仓 .git/worktrees 下、且反向指回本工作区的 worktree，手写的 .git 文件骗不过。
function mainProjectRoot(root) {
  try {
    let top = root;
    while (!fs.lstatSync(path.join(top, '.git'), { throwIfNoEntry: false })) {
      if (path.dirname(top) === top) return null;
      top = path.dirname(top);
    }
    const link = path.join(top, '.git');
    if (!fs.lstatSync(link).isFile()) return null;
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(link, 'utf8'));
    if (!pointer) return null;
    const gitDir = fs.realpathSync(path.resolve(top, pointer[1]));
    const commonDir = path.dirname(path.dirname(gitDir));
    if (path.basename(path.dirname(gitDir)) !== 'worktrees' || path.basename(commonDir) !== '.git') return null;
    if (fs.realpathSync(fs.readFileSync(path.join(gitDir, 'gitdir'), 'utf8').trim()) !== link) return null;
    if (fs.realpathSync(path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim())) !== commonDir) return null;
    // 主目录里对应的文件夹若是指向项目外的链接，不能借它放行项目外目录。
    const mainTop = fs.realpathSync(path.dirname(commonDir));
    const mapped = fs.realpathSync(path.join(mainTop, path.relative(top, root)));
    return isInsideRoot(mainTop, mapped) ? mapped : null;
  } catch {
    return null;
  }
}

function isInsideProject(root, target) {
  if (isInsideRoot(root, target)) return true;
  const main = mainProjectRoot(root);
  return main !== null && isInsideRoot(main, target);
}

// projectExisting：目标已存在时，同一项目主目录里的文件夹也认。创建新游戏（init）传 false，只认工作区；更新已有游戏（pull）传 true。
function resolveGameDir(workdir, dirArg, { allowEmptyTarget = false, projectExisting = !allowEmptyTarget } = {}) {
  // 宿主没给会话工作目录时（远程会话、部分 Agent 引擎），接受绝对路径；有工作目录时仍限定在工作区内
  if (!workdir && dirArg && path.isAbsolute(String(dirArg).trim())) {
    const target = path.resolve(String(dirArg).trim());
    if (!allowEmptyTarget && !fs.existsSync(target)) throw new Error(`找不到游戏目录：${dirArg}`);
    return target;
  }
  const root = fs.realpathSync(workdir || process.cwd());
  const inside = target => isInsideRoot(root, target);
  if (dirArg && String(dirArg).trim()) {
    const target = path.resolve(root, String(dirArg).trim());
    let parent = target;
    if (allowEmptyTarget) {
      // 初始化可以创建新目录，但不能借尚不存在的子目录穿过已有链接。
      while (!fs.lstatSync(parent, { throwIfNoEntry: false }) && path.dirname(parent) !== parent) parent = path.dirname(parent);
    }
    let resolved;
    try { resolved = path.resolve(fs.realpathSync(parent), path.relative(parent, target)); }
    catch { throw new Error(`找不到游戏目录：${dirArg}`); }
    // 同一项目里已有的游戏可以直接用；初始化（含主目录里已有的空文件夹）只在当前工作区
    if (!(projectExisting && parent === target ? isInsideProject(root, resolved) : inside(resolved))) {
      throw new Error(`目录越界：${dirArg} 不在当前项目内`);
    }
    return resolved;
  }
  if (allowEmptyTarget) return root;

  if (fs.existsSync(path.join(root, 'game.json'))) return root;

  // 在工作区下一层或 games/ 下找最近编辑的 game.json
  const candidates = [];
  const scanDir = base => {
    let entries;
    try {
      base = fs.realpathSync(base);
      if (!inside(base)) return;
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch { return; }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.name.startsWith('.') || ent.name === 'node_modules' || ent.name === '_template') continue;
      try {
        const dir = fs.realpathSync(path.join(base, ent.name));
        if (inside(dir)) candidates.push({ dir, mtime: fs.statSync(path.join(dir, 'game.json')).mtimeMs });
      } catch {}
    }
  };
  scanDir(root);
  if (!candidates.length && fs.existsSync(path.join(root, 'games'))) scanDir(path.join(root, 'games'));
  candidates.sort((a, b) => b.mtime - a.mtime);
  if (candidates.length) return candidates[0].dir;
  return root;
}

function resolveStaticFile(baseDir, rawRel, isIgnored = () => false) {
  let decoded;
  try { decoded = decodeURIComponent(String(rawRel || '')); } catch { return null; }
  if (decoded.includes('\0')) return null;
  const clean = decoded.replace(/\\/g, '/').replace(/^\/+/, '');
  const segs = clean ? clean.split('/').filter(Boolean) : [];
  if (segs.some(s => s === '.' || s === '..' || s.startsWith('.') || s === 'node_modules')) return null;
  if (!segs.length) segs.push('index.html');
  let filePath = fs.realpathSync(baseDir);
  let entry;
  for (const [i, seg] of segs.entries()) {
    // Match collectFiles: prune ignored directories and skip symlinks, including internal aliases.
    const rel = segs.slice(0, i + 1).join('/');
    if (isIgnored(rel)) return null;
    filePath = path.join(filePath, seg);
    entry = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (!entry || entry.isSymbolicLink() || (i < segs.length - 1 && !entry.isDirectory())) return null;
  }
  if (entry.isDirectory()) {
    segs.push('index.html');
    if (isIgnored(segs.join('/'))) return null;
    filePath = path.join(filePath, 'index.html');
    entry = fs.lstatSync(filePath, { throwIfNoEntry: false });
  }
  return entry?.isFile() && fs.realpathSync(filePath) === filePath
    ? { filePath, rel: segs.join('/') }
    : null;
}

// 诊断日志：只记命令名、耗时、退出码和 stderr 开头，不记参数里的路径之外的内容，也不记环境变量的值
const DIAG_LOG = path.join(os.homedir(), '.config', 'xd-games', 'game-publisher-play.log');
function diag(line) {
  if (process.env.TAPTAP_PLAY_STATE_FILE) return; // 测试不写用户日志
  try {
    fs.mkdirSync(path.dirname(DIAG_LOG), { recursive: true });
    try { if (fs.statSync(DIAG_LOG).size > 512 * 1024) fs.renameSync(DIAG_LOG, DIAG_LOG + '.1'); } catch {}
    fs.appendFileSync(DIAG_LOG, `${new Date().toISOString()} ${line}\n`);
  } catch {}
}

// 起一个 CLI 子进程：在 Cindy 里走宿主代启（spawnEntry），普通 Node（测试、命令行）直接 spawn
const { QualityBrowsers, applyWindowsBrowserEnv, browserPath } = require('./quality-browser.cjs');
const qualityBrowsers = new QualityBrowsers({ log: diag });

async function spawnCliProcess(cliArgs, dir, timeoutMs, onProgress, creatorApproval) {
  const exe = cliArgs[0] === 'quality' && browserPath();
  if (!exe) return runChild(cliArgs, dir, timeoutMs, null, onProgress, creatorApproval);
  return qualityBrowsers.run(fs.realpathSync(dir), exe, timeoutMs,
    lease => {
      // Queue time counts toward the same deadline. Don't start a run that can't return its report.
      const index = cliArgs.indexOf('--budget');
      const seconds = Math.floor((lease.deadline - Date.now() - 20000) / 1000);
      if (seconds < 1) throw Error('等待浏览器超时，未开始自检。');
      if (index > 0) cliArgs[index + 1] = String(Math.min(Number(cliArgs[index + 1]), seconds));
      return runChild(cliArgs, dir, timeoutMs, lease, onProgress);
    });
}

async function runChild(cliArgs, dir, timeoutMs, lease, onProgress, creatorApproval) {
  const host = globalThis.__CINDY_NODE__;
  const entry = creatorApproval !== undefined ? ['__taptap_confirm_publish', dir, creatorApproval, ...cliArgs]
    : [lease ? '__taptap_quality' : '__taptap_cli', dir, ...cliArgs];
  let child;
  if (host && typeof host.spawnEntry === 'function' && !process.env.TAPTAP_PLAY_CLI_BIN) {
    child = await host.spawnEntry('worker/index.cjs', entry);
  } else {
    const env = { ...process.env };
    if (!env.XD_QUALITY_PLAYWRIGHT && fs.existsSync(VENDOR_PLAYWRIGHT)) env.XD_QUALITY_PLAYWRIGHT = VENDOR_PLAYWRIGHT;
    if (cliArgs[0] === 'quality') applyWindowsBrowserEnv(env);
    const argv = lease || creatorApproval !== undefined ? [__filename, ...entry] : [CLI_BIN, ...cliArgs];
    child = spawn(process.execPath, argv, { cwd: dir, env, stdio: [lease ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  }
  return new Promise(resolve => {
    const out = [], errOut = [];
    let done = false, exitTimer, parsedTimer, timer;
    const kill = () => { try { child.kill('SIGKILL'); } catch {} };
    const finish = (code, signal) => {
      if (done) return;
      done = true;
      clearTimeout(timer); clearTimeout(exitTimer); clearTimeout(parsedTimer);
      lease?.signal.removeEventListener('abort', abort);
      const timedOut = signal === 'timeout';
      resolve({ code: typeof code === 'number' ? code : (timedOut ? 'timeout' : 1), signal: signal || null, timedOut,
        stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(errOut).toString('utf8') });
    };
    const abort = () => { if (!done) { finish(null, 'cancelled'); kill(); } };
    const expire = () => { if (!done) { finish(null, 'timeout'); kill(); } };
    const onOut = b => {
      if (done) return;
      out.push(Buffer.from(b));
      if (parsedTimer) return;
      const t = Buffer.concat(out).toString('utf8').trim();
      if (!t.endsWith('}')) return;
      try { JSON.parse(t); } catch { return; }
      parsedTimer = setTimeout(() => { if (!done) { finish(0, 'json'); try { child.kill(); } catch {} } }, 500);
    };
    if (child.stdout) child.stdout.on('data', onOut);
    let pending = '';
    if (child.stderr) child.stderr.on('data', b => {
      if (done) return;
      if (!onProgress) return errOut.push(Buffer.from(b));
      const lines = (pending + b.toString()).split('\n');
      pending = lines.pop().slice(-1024);
      for (const line of lines) {
        let event;
        try { event = JSON.parse(line).qualityProgress; } catch {}
        // Forward only structured CLI progress, never browser logs or game text.
        if (event && ['start', 'done'].includes(event.phase)
            && ['phone', 'small', 'foldable', 'landscape', 'desktop'].includes(event.size)
            && Number.isInteger(event.total) && event.total > 0 && event.total <= 5
            && Number.isInteger(event.completed) && event.completed >= 0 && event.completed <= event.total) {
          const { size, phase, completed, total } = event;
          onProgress({ size, phase, completed, total });
        } else errOut.push(Buffer.from(line + '\n'));
      }
    });
    child.on('close', (code, signal) => finish(code, signal));
    child.on('exit', (code, signal) => { if (!done) exitTimer = setTimeout(() => finish(code, signal), 400); });
    child.on('error', e => { errOut.push(Buffer.from(String(e && e.message || e))); finish(1); });
    const ms = lease ? lease.deadline - Date.now() : timeoutMs;
    if (ms <= 0) return expire();
    timer = setTimeout(expire, ms);
    if (lease) {
      if (lease.signal.aborted) return abort();
      lease.signal.addEventListener('abort', abort, { once: true });
      child.stdin?.on?.('error', abort);
      try {
        child.stdin.write(JSON.stringify({ endpoint: lease.endpoint, executablePath: lease.executablePath }) + '\n');
        child.stdin.end();
      } catch { abort(); }
    } else {
      try { child.stdin?.end?.(); } catch {}
    }
  });
}

const WRITE_STATUS_CHECKS = {
  'wishes link': '先用 manage_play(command=manage_game) 的 wishes_check 核对原帖、关联和作者回复。',
  'wishes comment': '先用 manage_play(command=manage_game) 的 wishes_check 核对原帖和作者回复。',
  publish: '先用 manage_play(command=manage_game) 的 list 或 status 核对作品和版本。',
  hide: '先用 manage_play(command=manage_game) 的 status 核对作品可见性。',
  show: '先用 manage_play(command=manage_game) 的 status 核对作品可见性。',
  release: '先用 manage_play(command=manage_game) 的 status 核对正式版和更新评审。',
  'publish-now': '先用 manage_play(command=manage_game) 的 status 核对线上版本。',
  rollback: '先用 manage_play(command=manage_game) 的 status 核对线上版本和候选版本。',
  'recommend apply': '先用 manage_play(command=manage_game) 的 recommend_status 核对申请状态。',
  'recommend withdraw': '先用 manage_play(command=manage_game) 的 recommend_status 核对申请状态。',
  'recommend leave': '先用 manage_play(command=manage_game) 的 recommend_status 核对推荐状态。',
  'recommend reply': '先用 manage_play(command=manage_game) 的 recommend_status 核对最新一轮的讨论。',
  'recommend recheck': '先用 manage_play(command=manage_game) 的 recommend_status 核对复核状态。',
  'playtest create': '先用 manage_play(command=manage_game) 的 playtest 核对测试链接。',
  'playtest revoke': '先用 manage_play(command=manage_game) 的 playtest 核对测试链接。',
  'playtest revoke-history': '先在平台核对该版本的测试链接。',
  'playtest history': '先在平台核对该版本的测试链接。',
  'comments reply': '先用 manage_play(command=manage_game) 的 comments_list 核对这条评论。',
  announce: '先在游戏页的评论区核对公告。',
};

async function runCli(args, { cwd, server, timeoutMs = 180000, onProgress, creatorApproval } = {}) {
  const cliArgs = [...args, '--json'];
  if (server) cliArgs.push('--server', String(server));
  const command = ['recommend', 'playtest', 'wishes'].includes(args[0]) || (args[0] === 'comments' && args[1] === 'reply') ? args.slice(0, 2).join(' ') : args[0];
  const preview = cliArgs.includes('--preview');
  const check = preview ? null : WRITE_STATUS_CHECKS[command];
  const unknown = () => ({
    ok: false,
    error: 'write_result_unknown',
    execution: 'unknown',
    message: `平台可能已执行操作，但没有收到可确认的结果。${check}确认平台未执行后才能重试。`,
    next: [check],
  });
  const t0 = Date.now();
  let r;
  try {
    r = await spawnCliProcess(cliArgs, cwd || process.cwd(), timeoutMs, onProgress, creatorApproval);
  } catch (e) {
    if (check) return unknown();
    throw e;
  }
  const text = r.stdout.trim();
  diag(`cli ${args[0]}${args[1] && !String(args[1]).includes('/') ? ' ' + args[1] : ''} ms=${Date.now() - t0} exit=${r.code} out=${text.length} err=${JSON.stringify(r.stderr.slice(0, 300))}`);
  if (command === 'quality' && r.timedOut) throw new Error(`自检超过 ${Math.round(timeoutMs / 1000)} 秒，已结束本轮自检`);
  if (command === 'quality' && r.signal === 'cancelled') throw new Error('自检已取消');
  if (text) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsed._exitCode = r.signal === 'json' ? (parsed.ok === false ? 1 : 0) : (r.code === 0 ? 0 : (typeof r.code === 'number' ? r.code : 1));
        if (!check) return parsed;
        const failed = parsed.ok === false || !!parsed.error;
        if (!failed && parsed.ok !== true) return unknown();
        // The bundled CLI shares read and write error codes. A lost response may follow a successful write.
        if (failed && (['network_error', 'server_error', 'internal_error', 'http_408', 'wish_unconfirmed', 'reply_unknown'].includes(parsed.error)
          || parsed.status === 408 || parsed.status >= 500 || /^http_5\d\d$/.test(parsed.error))) return unknown();
        return { ...parsed, execution: failed ? 'not_executed' : 'executed' };
      }
    } catch {}
  }
  if (check) return unknown();
  if (r.timedOut) throw new Error(`CLI 超过 ${Math.round(timeoutMs / 1000)} 秒没有结束`);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `CLI 执行失败（退出码 ${r.code}）`);
  return { ok: true, raw: text };
}

// =========================================================================
// Managed Studio Servers（按游戏目录复用，热重载，双源隔离）
// =========================================================================
const studios = new Map();
const studioStarts = new Map();
// 每个预览占一对端口，最多 40 对，占满后新游戏就打不开。没人看、文件也没改动的预览闲置够久就关掉，再点「试玩」会重新启动。
const PREVIEW_IDLE_MS = Number(process.env.TAPTAP_PLAY_PREVIEW_IDLE_MS) || 2 * 60 * 60 * 1000;
setInterval(() => {
  for (const s of [...studios.values()]) if (s.idleMs() >= PREVIEW_IDLE_MS) s.close();
}, Math.min(5 * 60 * 1000, PREVIEW_IDLE_MS)).unref();
const GAME_KEY_RE = /^[a-f0-9]{12}$/;
const DEV_PLAY_HINT = '点预览卡片上的「试玩」，在手机上私下体验。';

function gameKeyOf(gameDir) {
  return crypto.createHash('sha256').update(String(gameDir)).digest('hex').slice(0, 12);
}

function isInsideRoot(root, target) {
  const rel = path.relative(root, target);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

function pruneMapTail(obj, max = 200) {
  const entries = Object.entries(obj || {});
  return entries.length > max ? Object.fromEntries(entries.slice(-max)) : { ...(obj || {}) };
}

function rememberGameDir(gameDir) {
  const key = gameKeyOf(gameDir);
  const st = readPluginState();
  if (st.gameDirs?.[key] === gameDir) return key;
  const gameDirs = pruneMapTail(st.gameDirs);
  delete gameDirs[key];
  gameDirs[key] = gameDir;
  writePluginState({ gameDirs });
  return key;
}

function lookupRegisteredGameDir(gameKey) {
  if (!GAME_KEY_RE.test(String(gameKey || ''))) return null;
  const saved = readPluginState().gameDirs?.[gameKey];
  if (typeof saved !== 'string' || !saved) return null;
  try {
    const real = fs.realpathSync(saved);
    if (!fs.statSync(real).isDirectory()) return null;
    if (gameKeyOf(real) !== gameKey) return null;
    return real;
  } catch {
    return null;
  }
}

function rememberSessionGame(sessionId, gameDir) {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!sid || !gameDir) return;
  const st = readPluginState();
  if (st.sessionGames?.[sid] === gameDir) return;
  const sessionGames = pruneMapTail(st.sessionGames);
  delete sessionGames[sid];
  sessionGames[sid] = gameDir;
  writePluginState({ sessionGames });
}

function resolveSessionGameDir(params) {
  if (params.dir && String(params.dir).trim()) {
    return resolveGameDir(params.workdir, params.dir);
  }
  const sid = typeof params.sessionId === 'string' ? params.sessionId.trim() : '';
  if (sid) {
    const saved = readPluginState().sessionGames?.[sid];
    if (typeof saved === 'string' && saved) {
      try {
        const realSaved = fs.realpathSync(saved);
        if (realSaved === saved && fs.statSync(path.join(realSaved, 'game.json')).isFile()
          && (!params.workdir || isInsideProject(fs.realpathSync(params.workdir), realSaved))) {
          return realSaved;
        }
      } catch {}
      throw new Error('此会话绑定的游戏目录已不可用，请指定游戏目录重新打开预览。');
    }
  }
  return resolveGameDir(params.workdir, params.dir);
}

function renderWrongGameHtml(isEn) {
  const title = isEn ? 'Preview moved or stopped' : '预览已切换或停止';
  const heading = isEn ? 'This preview is no longer available' : '这个预览已失效';
  const body = isEn
    ? 'Open the preview again from the original conversation.'
    : '请回到原会话重新打开预览。';
  return `<!doctype html><html lang="${isEn ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>` +
    '<style>body{box-sizing:border-box;margin:0;min-height:100vh;display:grid;place-items:center;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;background:#111318;color:#e5e7eb;padding:24px}' +
    '.card{max-width:420px;padding:20px 22px;border-radius:12px;border:1px solid #27272a;background:#181a20}' +
    '@media(prefers-color-scheme:light){body{background:#f7f7f8;color:#18181b}.card{background:#fff;border-color:#e4e4e7}}' +
    'h1{margin:0 0 8px;font-size:15px;font-weight:600}p{margin:0;font-size:13px;line-height:1.55;opacity:.82}</style></head>' +
    `<body><div class="card"><h1>${heading}</h1><p>${body}</p></div></body></html>`;
}

function listenServer(server, port, host) {
  return new Promise((resolve, reject) => {
    const onErr = e => { server.off('listening', onOk); reject(e); };
    const onOk = () => { server.off('error', onErr); resolve(server.address().port); };
    server.once('error', onErr);
    server.once('listening', onOk);
    server.listen(port, host);
  });
}

async function listenPair(shellSrv, contentSrv, startPort = 8792) {
  for (let p = startPort, tries = 0; tries < 40; p += 2, tries++) {
    try {
      const a = await listenServer(shellSrv, p, '127.0.0.1');
      try {
        const b = await listenServer(contentSrv, p + 1, '127.0.0.1');
        return [a, b];
      } catch (e) {
        await new Promise(r => shellSrv.close(r));
        if (e.code !== 'EADDRINUSE') throw e;
      }
    } catch (e) {
      if (e.code !== 'EADDRINUSE') throw e;
    }
  }
  throw new Error('无可用本地端口启动预览服');
}

// 在另一台电脑上打开时，Cindy 给每个本机地址换一个那台电脑能访问的地址，并在请求头里告诉我们。页面里的链接和安全策略都要用换过的地址。
const REMOTE_ORIGIN_RE = /^http:\/\/cindy-[0-9a-f]{16}\.localhost:\d{1,5}$/;
function pageOrigins(req, own) {
  let linked;
  try { linked = JSON.parse(req.headers['x-cindy-linked-origins']); } catch { return own; }
  const seen = Object.entries(own).map(([name, origin]) => [name, linked?.[origin]]);
  return seen.every(([, origin]) => typeof origin === 'string' && REMOTE_ORIGIN_RE.test(origin)) ? Object.fromEntries(seen) : own;
}

async function ensureStudioServer(gameDir) {
  const key = fs.realpathSync(gameDir);
  if (studios.has(key)) {
    studios.get(key).touch();
    return studios.get(key);
  }
  if (studioStarts.has(key)) return studioStarts.get(key);
  const starting = startStudioServer(key);
  studioStarts.set(key, starting);
  try {
    return await starting;
  } finally {
    studioStarts.delete(key);
  }
}

// 语言文件里的 _meta 是玩家看到的名字和介绍。
function localizedMeta(gameDir, lang) {
  const meta = readJsonSafe(path.join(gameDir, 'locales', `${lang}.json`))?._meta;
  return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
}

async function startStudioServer(key) {
  const gameKey = rememberGameDir(key);
  const { makeIgnore, readProject, DEFAULT_IGNORE, collectFiles } = await loadPlayHost();
  // 路径也带游戏标识，页面内相对路径加载的资源在端口复用后仍属于原游戏。
  const sandboxPath = `/${gameKey}/dev/`;
  const mockPath = `/${gameKey}/sameorigin/`;
  const qualityPath = `/_studio/quality/${gameKey}/`;

  function previewFile(rel) {
    try {
      const ignores = makeIgnore(readProject(key)?.ignore || DEFAULT_IGNORE);
      return resolveStaticFile(key, rel, file => file === 'AGENTS.md' || ignores(file));
    } catch {
      return null;
    }
  }

  // 加载页的封面：按 game.json 的 cover 取（未配置时用 cover.webp），沿用预览的忽略规则和 300 KB 上限，返回实际相对路径
  function previewCoverPath(cfg) {
    const rel = typeof cfg.cover === 'string' && cfg.cover ? cfg.cover : 'cover.webp';
    if (!cover.IMAGE_EXT_RE.test(rel)) return undefined;
    const found = previewFile(rel);
    const size = found && fs.statSync(found.filePath, { throwIfNoEntry: false })?.size;
    return size > 0 && size <= 300 * 1024 ? found.rel : undefined;
  }

  // 手机加载进度的总量：首包（packs/ 以外）经 Cindy 传到手机的字节数，超过 4 KB 的文本按 gzip 3 级压缩计，和宿主一致
  let firstPack = null;
  function mobileBytes() {
    try {
      const files = collectFiles(key, { ignore: readProject(key)?.ignore || DEFAULT_IGNORE, hash: false }).files
        .filter(f => !f.path.startsWith('packs/'));
      const stamp = files.map(f => `${f.path}:${f.bytes}:${fs.statSync(f.abs).mtimeMs}`).join('\n');
      if (firstPack?.stamp !== stamp) {
        const bytes = files.reduce((sum, f) => sum + (f.bytes > 4096 && TEXT_RE.test(f.path)
          ? Math.min(f.bytes, zlib.gzipSync(fs.readFileSync(f.abs), { level: 3 }).length) : f.bytes), 0);
        firstPack = { stamp, bytes };
      }
      return firstPack.bytes || undefined;
    } catch {
      return undefined;
    }
  }

  const sseClients = new Set();
  const sse = (name, data) => { for (const c of sseClients) { try { c.write(`event: ${name}\ndata: ${JSON.stringify(data || {})}\n\n`); } catch {} } };
  const trafficListeners = new Set();
  const studioToken = crypto.randomBytes(32).toString('hex');
  let shellPort = 0;
  let contentPort = 0;
  const TEXT_RE = policy.COMPRESSIBLE_PATH_RE;
  const notifyTraffic = ev => { for (const fn of trafficListeners) { try { fn(ev); } catch {} } };
  let reqSeq = 0;
  // 记录一次请求：开始时先登记，响应发完再补上大小，用来判断 ready 时还有没有没完成的首屏请求
  // headless 标记：预审只统计自己那台无头浏览器发来的请求。Cindy 右侧栏里还开着的旧预览页
  // （比如插件重启后端口被别的游戏占用）也会打到同一端口，不能算进这款游戏的 404 和首屏账单
  const trackRequest = (origin, res, rel, req) => {
    const headless = /HeadlessChrome/.test(String(req?.headers?.['user-agent'] || ''));
    const ev = { id: ++reqSeq, origin, rel, headless, done: false, status: 0, rawBytes: 0, transferBytes: 0, at: Date.now() };
    notifyTraffic({ type: 'start', ...ev });
    return (status, rawBytes = 0, transferBytes = 0) => {
      const fin = () => notifyTraffic({ type: 'end', id: ev.id, origin, rel, status, rawBytes, transferBytes });
      if (res.writableFinished) fin(); else res.once('finish', fin);
      res.once('close', () => { if (!res.writableFinished) notifyTraffic({ type: 'end', id: ev.id, origin, rel, status: 0, aborted: true }); });
    };
  };

  const originsFor = req => pageOrigins(req, {
    studio: `http://localhost:${shellPort}`,
    feed: `http://127.0.0.1:${shellPort}`,
    content: `http://127.0.0.1:${contentPort}`,
  });

  const readGameMeta = () => {
    const cfg = readJsonSafe(path.join(key, 'game.json')) || {};
    return {
      id: cfg.id || path.basename(key),
      title: cfg.title || path.basename(key),
      hint: cfg.hint || '',
      ai: cfg.ai !== false,
      takeover: cfg.takeover === 'fresh' ? 'fresh' : 'continue',
      orientation: cfg.orientation || 'any',
      leaderboards: Array.isArray(cfg.leaderboards) ? cfg.leaderboards : [],
      raw: cfg,
    };
  };

  // 预览界面是真实的 App（app-shell.cjs）。连不上且没存过时才用 mock-sdk.cjs 的简化外壳。
  async function serveFeed(req, res, url, runtimeMode, entryPath) {
    const { studio: studioOrigin, content: contentOrigin } = originsFor(req);
    const q = url.searchParams;
    const meta = readGameMeta();
    const firstParty = runtimeMode === 'mock-sdk';
    const lang = q.get('lang') || 'zh-CN';
    const viewport = q.get('vp') || 'main';
    const guides = q.get('safe') === '1', rail = q.get('rail') !== '0';
    const initialAchievements = loadOptionalAchievements(key);
    const local = firstParty ? '' : await playHostScript(key, meta.id);
    const feed = await appShell.load();
    if (feed) {
      const device = Object.hasOwn(policy.STUDIO_DEVICES, q.get('device')) ? policy.STUDIO_DEVICES[q.get('device')] : {};
      const coverPath = previewCoverPath(meta.raw);
      const config = {
        entry: new URL(entryPath + (device.touch === false ? '' : '?_touch=1'), contentOrigin).href,
        meta: { ...meta.raw, ...localizedMeta(key, lang), title: localizedMeta(key, lang).title || meta.title },
        lang, labels: {}, ...(coverPath ? { cover: contentOrigin + sandboxPath + coverPath.split('/').map(encodeURIComponent).join('/') } : {}),
        workbench: { id: `studio-${gameKey}`, viewport, device, lang, guides, rail, sameOrigin: firstParty, saveMaxBytes: firstParty ? 1024 * 1024 : policy.SAVE_MAX_BYTES },
      };
      const extra = firstParty ? renderFirstPartySdk({ game: meta, lang, initialAchievements }) : local;
      res.writeHead(200, appFeedHeaders({ contentOrigin, studioOrigin }));
      res.end(req.method === 'HEAD' ? undefined : renderAppFeed(feed, config, extra));
      return;
    }
    const html = renderFeedHostHtml({
      game: meta, saveKey: gameKey, entryUrl: contentOrigin + entryPath, runtimeMode, viewportId: viewport, lang,
      showSafe: guides, showRail: rail, keepRail: !!meta.raw.keepRail, initialAchievements,
    });
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(req.method === 'HEAD' ? undefined : html.replace(/<\/body>/i, () => local + '</body>'));
  }

  const shellSrv = http.createServer(async (req, res) => {
    const host = req.headers.host;
    let url;
    try { url = new URL(req.url, `http://${host}`); } catch { res.writeHead(400).end(); return; }
    const readOnly = req.method === 'GET' || req.method === 'HEAD';
    const local = req.socket.remoteAddress === '127.0.0.1';
    const requestedGame = url.searchParams.get('game');

    if (readOnly && url.pathname === '/_studio/feed') {
      if (!local || (host !== `localhost:${shellPort}` && host !== `127.0.0.1:${shellPort}`)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      if (requestedGame !== gameKey) {
        res.writeHead(409, { 'Cache-Control': 'no-store' }).end();
        return;
      }
      if (host === `localhost:${shellPort}`) {
        res.writeHead(302, { Location: `http://127.0.0.1:${shellPort}/_studio/feed${url.search}` }).end();
        return;
      }
      await serveFeed(req, res, url, 'sandbox', sandboxPath + 'index.html');
      return;
    }

    // Cindy 只从本机取手机试玩文件。游戏用数字地址，与 localhost 上的工作台不同源。
    const mobileI18n = url.pathname === '/sdk/i18n.js';
    if (readOnly && local && host === `127.0.0.1:${shellPort}` && (mobileI18n || url.pathname === '/_m' || url.pathname.startsWith('/_m/'))) {
      const rel = url.pathname.slice(4) || 'index.html';
      const found = mobileI18n ? resolveStaticFile(__dirname, 'game-i18n.js') : previewFile(rel);
      if (!found) { res.writeHead(404); res.end('Not found'); return; }
      const source = fs.readFileSync(found.filePath);
      const raw = found.rel === 'index.html' ? injectProbe(source, '', true) : source;
      res.writeHead(200, { 'Content-Type': contentTypeFor(found.rel), 'Content-Length': raw.length, 'Cache-Control': 'private, no-cache' });
      res.end(req.method === 'HEAD' ? undefined : raw);
      return;
    }

    // 远程查看的「评审 5 尺寸」：和 /_m/ 同一地址，Cindy 在另一台设备上经自己的通道取
    if (readOnly && local && host === `127.0.0.1:${shellPort}` && url.pathname === '/_mv/wall.html') {
      const html = renderRemoteWallHtml({ ui: url.searchParams.get('ui'), title: readGameMeta().title });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : html);
      return;
    }

    const origin = `http://localhost:${shellPort}`;
    const fetchSite = req.headers['sec-fetch-site'];
    const api = url.pathname.startsWith('/_studio/api/');
    if (!local || host !== `localhost:${shellPort}`
      || (req.headers.origin && req.headers.origin !== origin)
      || (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none' && req.headers['sec-fetch-mode'] !== 'navigate')
      || (api && req.headers['x-taptap-studio'] !== studioToken)
      || (!readOnly && !(api && req.method === 'POST' && url.pathname.startsWith('/_studio/api/look/')))) {
      res.writeHead(403, { 'Cache-Control': 'no-store' }).end('Forbidden');
      return;
    }
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (url.pathname === '/_studio/events') {
      if (requestedGame !== gameKey) {
        if (GAME_KEY_RE.test(requestedGame || '')) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
          res.end('event: moved\ndata: {}\n\n');
        } else {
          res.writeHead(409, { 'Cache-Control': 'no-store' }).end();
        }
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    if (url.pathname === '/_studio' || url.pathname === '/_studio/' || url.pathname === '/') {
      if (requestedGame !== gameKey) {
        const targetDir = lookupRegisteredGameDir(requestedGame);
        if (targetDir) {
          try {
            const targetSrv = await ensureStudioServer(targetDir);
            if (targetSrv.gameKey === requestedGame) {
              res.writeHead(302, {
                Location: `${targetSrv.shellOrigin}${url.pathname}${url.search}`,
                'Cache-Control': 'no-store',
              }).end();
              return;
            }
          } catch {}
        }
        res.writeHead(409, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "frame-ancestors 'none'" });
        res.end(req.method === 'HEAD' ? undefined : renderWrongGameHtml(url.searchParams.get('ui') === 'en'));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "frame-ancestors 'none'" });
      const origins = originsFor(req);
      res.end(renderStudioWorkbenchHtml({
        ui: url.searchParams.get('ui'),
        gameKey,
        studioToken,
        feedOrigin: origins.feed,
        mockOrigin: origins.content,
      }));
      return;
    }

    if (url.pathname === '/_studio/api/preflight' || url.pathname === '/_studio/api/quality') {
      try {
        if (url.searchParams.get('cached') === '1') {
          const cached = getCachedQuality(key);
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(cached ? { ok: true, cached: true, ...cached.result } : { ok: false, cached: false }));
          return;
        }
        const result = await runQuality(key, { quick: url.searchParams.get('quick') === '1', fresh: true, resume: url.searchParams.get('resume') === '1' });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(result));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, message: e.message }));
      }
      return;
    }

    // 自检报告和截图：只读 <游戏>/.xd-quality 里的 report.html 和 shots/*.jpg|png
    if (url.pathname.startsWith(qualityPath)) {
      const rel = url.pathname.slice(qualityPath.length);
      const ok = rel === 'report.html' || /^shots\/[A-Za-z0-9._-]+\.(jpe?g|png|webp)$/.test(rel);
      const file = path.join(key, '.xd-quality', rel);
      if (!ok || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() || fs.realpathSync(file) !== file) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': contentTypeFor(rel), 'Cache-Control': 'no-store', ...(rel === 'report.html' ? { 'Content-Security-Policy': 'sandbox allow-scripts' } : {}) });
      res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(file));
      return;
    }

    // 版本页：历史、对比、测试链接（都走 CLI，需要登录且作品已发布过）
    if (url.pathname === '/_studio/api/history' || url.pathname === '/_studio/api/diff' || url.pathname === '/_studio/api/playtest') {
      try {
        const q = url.searchParams;
        let args;
        if (url.pathname.endsWith('/history')) args = ['history', '--dir', '.', '--limit', '30'];
        else if (url.pathname.endsWith('/diff')) {
          args = ['diff', '--dir', '.'];
          for (const v of [q.get('from'), q.get('to')]) if (v && SNAP_RE.test(v)) args.push(v);
          if (q.get('summary') === '1') args.push('--summary');
          if (q.get('show')) args.push('--show', String(q.get('show')).slice(0, 300));
        } else {
          const snap = q.get('snapshot');
          args = snap && SNAP_RE.test(snap) ? ['playtest', 'history', snap, '--dir', '.'] : ['playtest', '--dir', '.'];
        }
        const r = await runCli(args, { cwd: key, timeoutMs: 45000 });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(r));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, message: e.message }));
      }
      return;
    }

    if (url.pathname === '/_studio/api/info') {
      const meta = readGameMeta();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({
        gameId: meta.id,
        gameKey,
        title: meta.title,
        dir: key,
        studioUrl: `http://localhost:${shellPort}/_studio/?game=${gameKey}`,
      }));
      return;
    }

    // 上架外观：Studio、卡片和对话都只处理作者看到的那份草稿。
    if (url.pathname === '/_studio/look/cover' || url.pathname === '/_studio/look/draft') {
      if (requestedGame !== gameKey) {
        res.writeHead(409, { 'Cache-Control': 'no-store' }).end();
        return;
      }
      const file = cover.coverFile(key, url.pathname.endsWith('draft') ? 'draft' : 'cover');
      if (!file || !cover.IMAGE_EXT_RE.test(file) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': contentTypeFor(file), 'Cache-Control': 'no-store' });
      res.end(fs.readFileSync(file));
      return;
    }
    if (url.pathname.startsWith('/_studio/api/look')) {
      const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
      const op = url.pathname.slice('/_studio/api/look'.length);
      if (op && req.method !== 'POST') { json(405, { ok: false, error: 'method' }); return; }
      try {
        if (!op) { json(200, { ok: true, ...studioLook(key) }); return; }
        if (op === '/apply' || op === '/discard') {
          const { cardId, ...r } = decideCover(key, op.slice(1), { confirm: url.searchParams.get('draft') });
          if (r.ok) {
            sse('look', {});
            if (cardId) reply({ jsonrpc: '2.0', method: 'look/decided', params: { cardId, action: op.slice(1), applied: r.applied } });
          }
          json(r.ok ? 200 : 409, r);
          return;
        }
        if (op === '/ask') { reply({ jsonrpc: '2.0', method: 'look/ask', params: { gameDir: key, look: studioLook(key) } }); json(200, { ok: true }); return; }
        json(404, { ok: false, error: 'not_found' });
      } catch (e) {
        json(400, { ok: false, error: e.code || 'error', message: e.message });
      }
      return;
    }

    if (url.pathname === '/_studio/api/check' || url.pathname === '/_studio/api/guide') {
      try {
        const args = url.pathname.endsWith('/guide') ? ['guide'] : ['check', '.'];
        const result = await runCli(args, { cwd: key, timeoutMs: 30000 });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(result));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, message: e.message }));
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

  // 双源隔离内容服：与线上 games.tap.dev 同款安全响应头与 CSP
  const contentSrv = http.createServer(async (req, res) => {
    const contentHost = `127.0.0.1:${contentPort}`;
    if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== contentHost) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const origins = originsFor(req);
    const prefix = origins.content + sandboxPath;
    const parents = [origins.studio, origins.feed];
    const sec = sandboxSecurityHeaders(prefix, parents);

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...sec, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }
    let url;
    try { url = new URL(req.url, `http://${contentHost}`); } catch { res.writeHead(400).end(); return; }
    const touchProbe = url.searchParams.get('_touch') === '1' ? TOUCH_PROBE : '';
    // SDK v2 的游戏和模拟外壳需要同源，但这里是内容端口，与工作台管理页面隔离。
    const mockFeed = url.pathname === '/_studio/feed' && url.searchParams.get('mode') === 'mock-sdk';
    const mockGame = url.pathname.startsWith(mockPath);
    const mockI18n = url.pathname === '/sdk/i18n.js';
    if (mockFeed) {
      if (url.searchParams.get('game') !== gameKey) {
        res.writeHead(409, { ...sec, 'Cache-Control': 'no-store' }).end();
        return;
      }
      await serveFeed(req, res, url, 'mock-sdk', mockPath + 'index.html');
      return;
    }
    // 第一方游戏通过 ../../sdk/i18n.js 引用这份随插件发布的共享脚本。
    if (mockGame || mockI18n) {
      const rel = mockI18n ? 'game-i18n.js' : url.pathname.slice(mockPath.length) || 'index.html';
      const found = mockI18n ? resolveStaticFile(__dirname, rel) : previewFile(rel);
      const done = trackRequest('same', res, found ? found.rel : rel, req);
      if (!found) { res.writeHead(404); res.end('Not found'); done(404); return; }
      const raw = fs.readFileSync(found.filePath);
      const body = found.rel === 'index.html' ? injectProbe(raw, PERF_PROBE + touchProbe) : raw;
      res.writeHead(200, { 'Content-Type': contentTypeFor(found.rel), 'Cache-Control': 'no-store' });
      res.end(body);
      done(200, raw.length, TEXT_RE.test(found.rel) ? zlib.gzipSync(raw).length : raw.length);
      return;
    }

    if (!url.pathname.startsWith(sandboxPath)) {
      res.writeHead(404, { ...sec, 'Cache-Control': 'no-store' });
      res.end('Not found');
      return;
    }
    const rel = url.pathname.slice(sandboxPath.length) || 'index.html';
    const found = previewFile(rel);
    const done = trackRequest('content', res, found ? found.rel : rel, req);
    if (!found) {
      res.writeHead(404, { ...sec, 'Cache-Control': 'no-store' });
      res.end('Not found');
      done(404);
      return;
    }
    const rawBuf = fs.readFileSync(found.filePath);
    const body = found.rel === 'index.html' ? injectProbe(rawBuf, touchProbe) : rawBuf;
    const transferBytes = TEXT_RE.test(found.rel) ? zlib.gzipSync(rawBuf).length : rawBuf.length;
    done(200, rawBuf.length, transferBytes);
    res.writeHead(200, {
      ...sec,
      'Content-Type': contentTypeFor(found.rel),
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  });

  // 打开着的工作台一直连着 /_studio/events，所以没传完的响应也算有人在看
  let openResponses = 0;
  let lastActive = Date.now();
  const touch = () => { lastActive = Date.now(); };
  for (const server of [shellSrv, contentSrv]) {
    server.on('request', (_req, res) => {
      openResponses += 1;
      touch();
      res.once('close', () => { openResponses -= 1; touch(); });
    });
  }

  [shellPort, contentPort] = await listenPair(shellSrv, contentSrv, 8792);

  let watcher = null;
  let debounceTimer = null;
  try {
    watcher = fs.watch(key, { recursive: true }, (_ev, file) => {
      if (!file || String(file).startsWith('.')) return;
      touch();
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        for (const c of sseClients) {
          try { c.write(`event: reload\ndata: ${JSON.stringify({ file: String(file) })}\n\n`); } catch {}
        }
      }, 180);
    });
  } catch {}

  const entry = {
    gameDir: key,
    gameKey,
    shellPort,
    contentPort,
    shellOrigin: `http://localhost:${shellPort}`,
    contentOrigin: `http://127.0.0.1:${contentPort}`,
    readGameMeta,
    mobileCoverPath: () => previewCoverPath(readGameMeta().raw),
    mobileBytes,
    sse,
    touch,
    idleMs: () => openResponses > 0 ? 0 : Date.now() - lastActive,
    onContentTraffic(fn) {
      trafficListeners.add(fn);
      return () => trafficListeners.delete(fn);
    },
    // 预审用：记下这段时间里的请求。freeze() 取当时的快照（ready 那一刻），用于首屏账单
    captureTraffic({ origin = 'any' } = {}) {
      const reqs = new Map();
      const fn = ev => {
        if (origin !== 'any' && ev.origin !== origin) return;
        if (ev.type === 'start' && !ev.headless) return;
        if (ev.type === 'end' && !reqs.has(ev.id)) return;
        if (ev.type === 'start') reqs.set(ev.id, { ...ev });
        else if (ev.type === 'end') {
          const r = reqs.get(ev.id) || { id: ev.id, origin: ev.origin, rel: ev.rel };
          Object.assign(r, { done: !ev.aborted, status: ev.status, rawBytes: ev.rawBytes || 0, transferBytes: ev.transferBytes || 0 });
          reqs.set(ev.id, r);
        }
      };
      trafficListeners.add(fn);
      return {
        freeze: () => ({ entries: [...reqs.values()].map(r => ({ ...r })) }),
        httpErrors: () => [...reqs.values()]
          .filter(r => r.done && r.status >= 400)
          .filter(r => !/(^|\/)favicon\.ico$/i.test(r.rel) && !/^locales\/[\w-]+\.json$/i.test(r.rel))
          .map(r => ({ status: r.status, rel: r.rel })),
        stop: () => trafficListeners.delete(fn),
      };
    },
    close() {
      clearTimeout(debounceTimer);
      try { watcher?.close(); } catch {}
      for (const c of sseClients) { try { c.end(); } catch {} }
      sseClients.clear();
      try { shellSrv.close(); } catch {}
      try { contentSrv.close(); } catch {}
      studios.delete(key);
    },
  };
  studios.set(key, entry);
  return entry;
}

function makeQrBase64(url) {
  if (!url) return null;
  try {
    return renderQrPng(url, { scale: 6, margin: 2 }).toString('base64');
  } catch {
    return null;
  }
}

// =========================================================================
// RPC Methods
// =========================================================================
async function handleInit(params) {
  const targetDir = resolveGameDir(params.workdir, params.dir, { allowEmptyTarget: true });
  const args = ['init', targetDir];
  if (params.title) args.push('--title', String(params.title));
  if (params.force) args.push('--force');
  if (params.example === 'play') args.push('--example', 'play');
  if (params.wishId != null) {
    if (typeof params.wishId !== 'string' || !/^[1-9]\d{0,17}$/.test(params.wishId)) return { ok: false, error: 'wish_invalid_id', execution: 'not_executed' };
    if (!wishes.capabilities(await wishHelp()).init) return { ok: false, error: 'wish_cli_unsupported', execution: 'not_executed' };
    args.push('--wish=' + params.wishId);
  }
  const res = await runCli(args, { cwd: params.workdir || process.cwd() });
  return { ...res, dir: targetDir, previewTools };
}

const previewTools = "Cindy 本地试玩可用 window.xdPreview?.panel({ '重试': () => restartLevel() }) 注册本作的调试动作，开玩后才显示。别用它授权或发奖。用 window.name 的 feedStore 读档，开玩时发完整 store，桌面「存档」里备份、清空、恢复复测。详见指南 Preview tools。";

async function handlePreviewStart(params) {
  // Cindy 会收起闲置任务的工作区，任务继续时再恢复。旧卡片在这期间被点到时，说清楚怎么恢复。
  if (params.workdir && !fs.existsSync(params.workdir)) return { ok: false, error: 'workdir_missing' };
  if (params.dir && path.isAbsolute(String(params.dir)) && !fs.existsSync(String(params.dir))) return { ok: false, error: 'game_missing' };
  const gameDir = resolveSessionGameDir(params);
  // 目录菜单里的「Play Studio」：文件夹里没有游戏就不开空工作台
  if (params.requireGame && !fs.existsSync(path.join(gameDir, 'game.json'))) return { ok: false, error: 'no_game', gameDir };
  const srv = await ensureStudioServer(gameDir);
  if (params.sessionId) rememberSessionGame(params.sessionId, srv.gameDir);
  const meta = srv.readGameMeta();
  const view = params.view === 'wall' ? 'wall' : 'single';
  const preset = params.preset || 'iphone';
  const runtimeMode = params.runtimeMode === 'mock-sdk' ? 'mock-sdk' : 'sandbox';
  const gk = encodeURIComponent(srv.gameKey);
  const studioUrl = `${srv.shellOrigin}/_studio/?game=${gk}&view=${encodeURIComponent(view)}&preset=${encodeURIComponent(preset)}&mode=${encodeURIComponent(runtimeMode)}`;
  return {
    ok: true,
    gameDir: srv.gameDir,
    gameKey: srv.gameKey,
    gameId: meta.id,
    title: meta.title,
    view,
    preset,
    runtimeMode,
    studioUrl,
    // Studio 页面里还会用到的本机地址，在另一台电脑上打开时要一起接通
    studioOrigins: [`http://127.0.0.1:${srv.shellPort}`, srv.contentOrigin],
    wallUrl: `${srv.shellOrigin}/_studio/?game=${gk}&view=wall&mode=${encodeURIComponent(runtimeMode)}`,
    mockSdkUrl: `${srv.shellOrigin}/_studio/?game=${gk}&view=${encodeURIComponent(view)}&preset=${encodeURIComponent(preset)}&mode=mock-sdk`,
    // 宿主在电脑上取文件，用 127.0.0.1（localhost 可能先解析到 ::1，而服务只监听 IPv4）
    mobilePreviewUrl: `http://127.0.0.1:${srv.shellPort}/_m/index.html`,
    mobilePoster: srv.mobileCoverPath(),
    mobileBytes: srv.mobileBytes(),
    remoteWallUrl: `http://127.0.0.1:${srv.shellPort}/_mv/wall.html`,
    phoneHint: '用户在手机上时，请他点预览卡片上的「试玩」：Cindy 会经自己的通道把游戏传到手机打开，不需要同一网络，也不用扫码。不要让用户扫码或手动输入本机地址。',
    devPlayHint: DEV_PLAY_HINT,
    previewTools,
  };
}

// 改版时文件夹和名字都会换，没发布过的认不准是不是同一款。只有两边都绑定了作品、编号又不同，才算两款（预览里的 gameId 可能只是文件夹名，不能用）
function differentPublishedGames(a, b) {
  const [x, y] = [a, b].map(d => ['.taptap-play.json', '.xd-games.json'].map(f => readJsonSafe(path.join(d.gameDir, f))?.game).find(Boolean));
  return !!x && !!y && x !== y;
}

function handlePreviewStop(params) {
  if (params.all) {
    const count = studios.size;
    for (const s of [...studios.values()]) s.close();
    return { ok: true, stopped: count };
  }
  const gameDir = resolveSessionGameDir(params);
  const key = fs.existsSync(gameDir) ? fs.realpathSync(gameDir) : gameDir;
  const s = studios.get(key);
  if (s) { s.close(); return { ok: true, stopped: 1, gameDir: key }; }
  return { ok: true, stopped: 0, gameDir: key };
}

// 封面：status 看现状；draft 把图片（游戏目录里的相对路径，或 main.js 分块送来的 uploadId）做成 600×800 webp 草稿；
// 插件交过来的图片：单次请求有 256 KB 上限，main.js 分块送来，拼成一个临时文件
const UPLOAD_MAX = 48 * 1024 * 1024;
function uploadPath(id) {
  if (!/^[a-z0-9-]{8,64}$/i.test(String(id || ''))) throw new Error('bad upload id');
  return path.join(os.tmpdir(), `taptap-play-upload-${id}`);
}
function handleUploadChunk(params) {
  const file = uploadPath(params.id);
  const chunk = Buffer.from(String(params.data || ''), 'base64');
  if (params.seq === 0) fs.writeFileSync(file, chunk);
  else fs.appendFileSync(file, chunk);
  if (fs.statSync(file).size > UPLOAD_MAX) { fs.rmSync(file, { force: true }); throw new Error('image too big'); }
  return { ok: true };
}
function takeUpload(id) {
  const file = uploadPath(id);
  try { return fs.readFileSync(file); } finally { fs.rmSync(file, { force: true }); }
}

// 本地预览的平台能力模拟（node/play-host.mjs，由 sync-cli 从 tools/cli 生成）
let playHostMod = null;
function loadPlayHost() {
  return playHostMod ||= import('./play-host.mjs');
}

async function playHostScript(gameDir, gameId) {
  try {
    const { devPlayHostScript, normalizeOpenPlay, collectFiles, readProject, DEFAULT_IGNORE } = await loadPlayHost();
    const proj = readProject(gameDir) || {};
    const ignore = proj.ignore || DEFAULT_IGNORE; // 和 CLI 一样
    const cfg = readJsonSafe(path.join(gameDir, 'game.json')) || {};
    const { features } = normalizeOpenPlay(cfg, collectFiles(gameDir, { ignore, hash: false }).files);
    return devPlayHostScript(features, gameId, cfg.inputs, cfg.gamepadKeys);
  } catch (err) {
    process.stderr.write(`[taptap-play] play host: ${err?.message || err}\n`);
    return '';
  }
}

function decideCover(key, action, { confirm, legacyDraft, sessionId }) {
  const draft = cover.storeLook(key).draft;
  if (!draft) return { ok: false, error: 'no_draft' };
  // 升级前保存的卡片没有 id，用当时记录的文件信息核对。对话工具只传 confirm。
  const matches = d => d && (d.id ? d.id === draft.id :
    d.mtimeMs === draft.mtimeMs && d.bytes === draft.bytes && d.createdAt === draft.createdAt);
  if (confirm !== draft.id && !matches(legacyDraft)) return { ok: false, error: 'draft_changed' };
  const look = action === 'apply' ? cover.applyDraft(key) : cover.discardDraft(key);
  // 对话确认后原地更新同一任务的草稿卡，重启后也能找到。
  const cards = readPluginState().cards || {};
  const cardId = Object.keys(cards).find(id => {
    const st = cards[id];
    return st.kind === 'cover' && (!sessionId || st.sessionId === sessionId) && st.data?.gameDir === key && matches(st.data.draft);
  });
  // Studio 决定可能发生在插件界面休眠时，先保存结果，供原会话恢复。
  if (cardId && !sessionId) {
    const st = cards[cardId];
    st.done = action === 'apply' ? 'applied' : 'discarded';
    st.data = { ...st.data, draft: null, applied: look.applied };
    st.refreshCover = true;
    writePluginState({ cards });
  }
  return { ok: true, ...look, ...(cardId ? { cardId } : {}) };
}

async function handleCover(params) {
  const gameDir = resolveGameDir(params.workdir, params.dir);
  const key = fs.realpathSync(gameDir);
  const action = params.action || 'status';
  let look;
  if (action === 'status') look = studioLook(key);
  else if (action === 'draft' || action === 'set') {
    const image = params.uploadId ? { data: takeUpload(params.uploadId), name: params.imageName } : params.image;
    look = await (action === 'set' ? cover.setCover : cover.makeDraft)(key, image, { loadBrowser: () => require(VENDOR_PLAYWRIGHT) });
  }
  else if (action === 'apply' || action === 'discard') {
    if (params.coverChoice && params.coverChoice !== coverVersion(key, cover.storeLook(key))) return { ok: false, error: 'cover_changed' };
    look = decideCover(key, action, params);
    if (!look.ok) return look;
    if (params.coverChoice) look.coverChoice = coverVersion(key, look);
  }
  else throw new Error(`unknown cover action: ${action}`);
  if (action === 'draft' && params.sessionId) {
    look.expiredCards = Object.entries(readPluginState().cards || {}).filter(([, st]) =>
      st.kind === 'cover' && st.sessionId === params.sessionId && st.data?.gameDir === key &&
      st.data.draft && st.data.draft.id !== look.draft.id).map(([id]) => id);
  }
  const srv = studios.get(key);
  if (srv && action !== 'status') srv.sse('look', {});
  return { ok: true, action, gameDir: key, ...look, studioUrl: srv ? `${srv.shellOrigin}/_studio/?game=${encodeURIComponent(srv.gameKey)}&tab=look` : null };
}

function devTestHintForCheck(res) {
  if (res && res.ok) {
    return DEV_PLAY_HINT;
  }
  const blocks = Array.isArray(res?.issues) ? res.issues.filter(i => i && i.level === 'block') : [];
  if (blocks.some(i => i.id === 'config.cover') && blocks.every(i => i.id === 'config.cover' || i.id === 'config.devModel')) {
    return '可用 manage_play(command=verify_game) 的实机截图或现有图片调用 manage_play(command=set_cover)，再查看外观。';
  }
  return '';
}

async function handleCheck(params) {
  const gameDir = resolveGameDir(params.workdir, params.dir);
  const res = await runCli(['check', '.'], { cwd: gameDir, timeoutMs: 30000 });
  const devPlayHint = devTestHintForCheck(res);
  return { ...res, gameDir, ...(devPlayHint ? { devPlayHint } : {}) };
}

// 和 ghost.json 里 manage_play(command=game_stats).platform 的取值一致。
const STATS_SCOPES = ['all', 'client', 'app', 'ios', 'android', 'macos', 'web', 'web-mobile', 'web-desktop', 'mobile', 'desktop'];

// 作者自己作品的最新评论和游玩数据（taptap-play stats）。只读：不改文件，也不向平台写入。
async function handleStats(params) {
  const args = ['stats'];
  let cwd = params.workdir || process.cwd();
  if (params.game != null) {
    const game = String(params.game).trim();
    if (!game || game.length > 160 || /[\x00-\x1f]/.test(game) || /^(?:\.\.?[\\/]|[\\/])/.test(game)) throw new Error('请提供作品 ID 或完整标题。');
    args.push('--game=' + game);
  } else if (params.dir) {
    cwd = fs.realpathSync(resolveGameDir(params.workdir, params.dir));
    args.push('.');
  }
  if (params.days != null) {
    if (![1, 7, 30].includes(Number(params.days))) throw new Error('days 只能是 1、7 或 30');
    args.push('--days', String(Number(params.days)));
  }
  if (params.platform != null) {
    if (!STATS_SCOPES.includes(params.platform)) throw new Error('platform 只能是 ' + STATS_SCOPES.join('、'));
    args.push('--platform', params.platform);
  }
  if (params.limit != null) args.push('--limit', posIntArg(params.limit, 'limit'));
  if (params.before != null && params.before !== '') args.push('--before', posIntArg(params.before, 'before'));
  const res = await runCli(args, { cwd, server: params.server, timeoutMs: 45000 });
  if (res.error === 'ambiguous_game') {
    const ids = (res.candidates || []).map(g => g.id).join(', ');
    return { ...res, message: '存在同名作品，请改用作品 ID：' + ids };
  }
  if (res.error === 'work_lookup_unavailable' && res.dashboardUrl) {
    return { ...res, message: '当前服务尚不支持按作品查找，请打开作者看板：' + res.dashboardUrl };
  }
  if (res.error === 'bad_platform') {
    return { ...res, message: '平台服务还不支持单看这个端。可以改用 mobile 或 desktop，或去掉 platform 看全部。' };
  }
  if (res.error === 'token_op_forbidden' || res.error === 'unknown_op') {
    return { ...res, message: '平台还没开放作者数据接口，过一阵再试。' };
  }
  if (['login_required', 'token_invalid', 'authorization_pending'].includes(res.error)) {
    return { ...res, message: '还没登录 TapTap Play：先用 manage_play(command=manage_game) 的 login 授权，再查看评论和数据。' };
  }
  return res;
}

// =========================================================================
// 本地自检（taptap-play quality）与状态文件
// =========================================================================
const qualityCache = new Map();   // realpath → { fingerprint, quick, result }
const qualityRunning = new Map(); // one writer per report directory
const STATE_FILE = process.env.TAPTAP_PLAY_STATE_FILE || path.join(os.homedir(), '.config', 'xd-games', 'game-publisher-play.json');

function readPluginState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) || {}; } catch { return {}; }
}
const appShell = createAppShell(path.join(path.dirname(STATE_FILE), 'app-preview-v1.json'));
function writePluginState(patch) {
  try {
    const cur = readPluginState();
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ ...cur, ...patch }, null, 2));
  } catch {}
}

// 作品跟进（见 follow.cjs / play-gate.cjs）：跟进本身是一条 Cindy 自动化，由 main.js 建；这里只管跟进记录，
// 并盯着前置检查写下的状态文件，有变化就告诉 main.js 更新卡片。测试用临时目录
const FOLLOW_DIR = process.env.TAPTAP_PLAY_FOLLOW_DIR
  || (process.env.TAPTAP_PLAY_STATE_FILE ? path.join(path.dirname(STATE_FILE), 'follow') : follow.defaultFollowDir());
const followStore = follow.createStore(FOLLOW_DIR);
const followStarts = new Map();

// 调度器的 PATH 不一定有 node。Electron 的 execPath 是桌面程序，改用随 remote-daemon 打包的独立 Node。
function followNodeCommand() {
  let bin = process.execPath;
  if (process.versions.electron) {
    if (!process.resourcesPath) return 'node';
    bin = path.join(process.resourcesPath, 'remote-daemon', 'release', 'native', process.platform === 'win32' ? 'node.exe' : 'node');
  }
  // 没有随包运行时或路径无法安全放进双引号时，沿用原来的 PATH 查找。
  if (!path.isAbsolute(bin) || /["$`%\r\n]/.test(bin)) return 'node';
  try {
    if (!fs.statSync(bin).isFile()) return 'node';
    fs.accessSync(bin, fs.constants.X_OK);
  } catch { return 'node'; }
  return `"${bin}"`;
}

function followHookCommand(gameId) {
  if (!follow.isWorkId(gameId)) throw new Error(`不是游戏 ID：${gameId}`);
  const gate = path.join(__dirname, 'play-gate.cjs');
  if (/["$`%\r\n]/.test(gate)) throw new Error(`插件安装目录里有不能放进命令的字符：${gate}`);
  return `${followNodeCommand()} "${gate}" ${gameId}`;
}

// 前置检查写了新状态（<gameId>.gate.json）：告诉 main.js。fs.watch 不可用时每分钟看一眼文件修改时间（只读本机文件，不联网）
// worker 启动时已有的状态只记下、不重发；之后新出现或改过的都发
const followSeen = new Map();
let followBooted = false;
function emitFollowChanges() {
  const boot = !followBooted;
  followBooted = true;
  for (const rec of followStore.list()) {
    let mtime = 0;
    try { mtime = fs.statSync(path.join(FOLLOW_DIR, `${rec.gameId}.gate.json`)).mtimeMs; } catch { continue; }
    if (followSeen.get(rec.gameId) === mtime) continue;
    followSeen.set(rec.gameId, mtime);
    if (boot) continue;
    reply({ jsonrpc: '2.0', method: 'follow/update', params: { gameId: rec.gameId, follow: rec, gate: followStore.gate(rec.gameId) } });
  }
}
function watchFollows() {
  try { fs.mkdirSync(FOLLOW_DIR, { recursive: true }); } catch {}
  emitFollowChanges();
  let timer = null;
  const soon = () => { clearTimeout(timer); timer = setTimeout(emitFollowChanges, 300); };
  try {
    fs.watch(FOLLOW_DIR, (_e, name) => { if (!name || String(name).endsWith('.gate.json')) soon(); }).on('error', () => {});
  } catch {}
  setInterval(emitFollowChanges, 60 * 1000).unref?.();
}

function followOf(gameId) {
  return { follow: followStore.get(gameId), gate: followStore.gate(gameId) };
}

function readPosterFile(file, maxBytes = Infinity) {
  if (!file || file.bytes > maxBytes || fs.realpathSync(file.abs) !== file.abs) return null;
  const bytes = fs.readFileSync(file.abs);
  return bytes.length === file.bytes && crypto.createHash('sha256').update(bytes).digest('hex') === file.sha256 ? bytes : null;
}

const isPosterVersion = (gameId, snapshot) => follow.isWorkId(gameId) && typeof snapshot === 'string' && /^[a-f0-9]{20}$/.test(snapshot);
const posterLook = cfg => ({
  color: typeof cfg.poster === 'string' && /^#[0-9a-f]{6}$/i.test(cfg.poster) ? cfg.poster : null,
  mark: typeof cfg.mark === 'string' && cfg.mark.trim() && Array.from(cfg.mark).length <= 4 ? cfg.mark : null,
});

// 只保存与卡片快照一致的封面。旧作品首次刷新也要核对；目录里的草稿可能已经比线上版本更新。
async function localPoster(gameId, gameDir, snapshot) {
  if (!isPosterVersion(gameId, snapshot)) return null;
  const saved = followStore.poster(gameId);
  if (saved?.verified === true && saved.snapshot === snapshot) return saved;
  try {
    if (typeof gameDir !== 'string') return null;
    const root = fs.realpathSync(gameDir);
    const { collectFiles, readProject, DEFAULT_IGNORE } = await loadPlayHost();
    const project = readProject(root);
    if (project?.game !== gameId) return null;
    const { files } = collectFiles(root, { ignore: project.ignore || DEFAULT_IGNORE });
    // 与 CLI 的 openSnapshotId 一致，collectFiles 已按路径排序。
    const manifest = files.map(f => [f.path, f.sha256]);
    const localSnapshot = crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex').slice(0, 20);
    if (localSnapshot !== snapshot) return null;
    const config = readPosterFile(files.find(f => f.path === 'game.json'));
    if (!config) return null;
    const cfg = JSON.parse(config.toString('utf8'));
    const file = files.find(f => f.path === cfg.cover);
    let bytes = null;
    if (file && file.bytes <= cover.COVER_MAX) {
      const look = cover.storeLook(root);
      if (look.coverPath !== cfg.cover || !look.cover?.type) return null;
      bytes = readPosterFile(file, cover.COVER_MAX);
      if (!bytes) return null;
    }
    return followStore.putPoster(gameId, {
      verified: true, snapshot, ...posterLook(cfg),
      key: bytes ? file.sha256 : null, data: bytes ? bytes.toString('base64') : null,
    });
  } catch { return null; }
}

// 本地已经改过、换了电脑或工作区被收起时，读线上那一版。播放服务按「作品/快照/文件」公开给出，同一地址的内容不会变，也不用登录。
// 卡片要等海报才画：整次读取限时，没取全就过几分钟再试，断网时不会每次刷新都等
const CONTENT_URL = process.env.TAPTAP_PLAY_CONTENT_URL || 'https://games.tap.dev/';
const POSTER_FETCH_MS = 4000;
const POSTER_RETRY_MS = 5 * 60 * 1000;
const POSTER_PATH_RE = /^(?:[a-z0-9_][a-z0-9._-]*\/)*[a-z0-9_][a-z0-9._-]*\.(?:webp|png|jpe?g)$/i;
const onlinePosters = new Map(); // gameId/快照 → { at, result }，只留正在读和没取全的

async function fetchPosterFile(url, type, maxBytes, signal) {
  const res = await fetch(url, { redirect: 'error', signal });
  if (!res.ok || !type.test(res.headers.get('content-type') || '') || Number(res.headers.get('content-length')) > maxBytes) {
    await res.body?.cancel();
    return null;
  }
  if (!res.body) return null;
  const chunks = [];
  let length = 0;
  for await (const chunk of res.body) {
    length += chunk.byteLength;
    // 提前退出会取消响应流，其余内容不用再读。
    if (length > maxBytes) return null;
    chunks.push(chunk);
  }
  return length ? Buffer.concat(chunks, length) : null;
}
async function fetchPoster(gameId, snapshot) {
  const signal = AbortSignal.timeout(POSTER_FETCH_MS);
  const base = new URL(`${gameId}/${snapshot}/`, CONTENT_URL);
  const config = await fetchPosterFile(new URL('game.json', base), /^application\/json\b/, 256 * 1024, signal);
  if (!config) return null;
  const cfg = JSON.parse(config.toString('utf8'));
  const look = posterLook(cfg);
  let bytes = null;
  if (typeof cfg.cover === 'string' && POSTER_PATH_RE.test(cfg.cover)) {
    bytes = await fetchPosterFile(new URL(cfg.cover, base), /^image\/(?:webp|png|jpeg)\b/, cover.COVER_MAX, signal).catch(() => null);
    // 封面没取到：先用这一版的底色和表情，不存盘，下次再取
    if (!bytes) return { snapshot, ...look, key: null, data: null };
  }
  return followStore.putPoster(gameId, {
    verified: true, snapshot, ...look,
    key: bytes ? crypto.createHash('sha256').update(bytes).digest('hex') : null, data: bytes ? bytes.toString('base64') : null,
  });
}
function onlinePoster(gameId, snapshot) {
  if (!isPosterVersion(gameId, snapshot)) return null;
  const id = `${gameId}/${snapshot}`;
  const last = onlinePosters.get(id);
  if (last && Date.now() - last.at < POSTER_RETRY_MS) return last.result;
  const result = fetchPoster(gameId, snapshot).catch(() => null).then(poster => {
    if (poster?.verified) onlinePosters.delete(id);
    return poster;
  });
  onlinePosters.set(id, { at: Date.now(), result });
  return result;
}
async function handlePoster({ gameId, gameDir, snapshot, have }) {
  const saved = await localPoster(gameId, gameDir, snapshot) || await onlinePoster(gameId, snapshot);
  if (!saved) return { ok: true, poster: null };
  const { verified, data, ...poster } = saved;
  return { ok: true, poster: { ...poster, ...(data && poster.key !== have ? { data } : {}) } };
}

function followMeta(gameDir) {
  const cfg = readJsonSafe(path.join(gameDir, 'game.json')) || {};
  const proj = readJsonSafe(path.join(gameDir, '.taptap-play.json')) || readJsonSafe(path.join(gameDir, '.xd-games.json')) || {};
  return { gameId: proj.game || cfg.id || null, url: proj.url || null, title: cfg.title || path.basename(gameDir) };
}

// 作品内容指纹：包含项目配置和文件变更时间，覆盖同大小且还原 mtime 的编辑。内容没变就复用上一次预审结果
function contentFingerprint(gameDir) {
  const h = crypto.createHash('sha256');
  h.update(JSON.stringify(readJsonSafe(path.join(gameDir, '.taptap-play.json'))?.ignore ?? readJsonSafe(path.join(gameDir, '.xd-games.json'))?.ignore ?? null));
  const files = listGameFiles(gameDir).sort((a, b) => (a.rel < b.rel ? -1 : 1));
  for (const f of files) {
    let mt = 0;
    try { const st = fs.statSync(path.join(gameDir, f.rel)); mt = [st.mtimeMs, st.ctimeMs, st.ino]; } catch {}
    h.update(`${f.rel}\0${f.size}\0${mt}\n`);
  }
  return h.digest('hex').slice(0, 16);
}

// 本地自检（taptap-play quality）：按内容指纹缓存。只给证据和建议，不拦发布，也不拦申请推荐
function getCachedQuality(key, { requireFull = false } = {}) {
  // 内存里没有就看落盘的（插件更新、Cindy 重启后文件没变也能复用）
  const c = qualityCache.get(key) || readPluginState().quality?.[key] || null;
  if (!c) return null;
  if (requireFull && c.quick) return null;
  if (c.stamp && c.stamp !== reportStamp(c.result?.files?.report)) return null;
  if (c.fingerprint !== contentFingerprint(key)) return null;
  return c;
}

// CLI 的 quality 结果 → 插件返回给 AI 和 Studio 的形状。绝对路径只留在 files 里
function shapeQuality(q, { key, fingerprint, quick, srv, durationMs }) {
  const obs = Array.isArray(q.observations) ? q.observations : [];
  return {
    ok: q.ok !== false,
    engine: 'taptap-play quality',
    purpose: q.purpose || null,
    quick,
    partial: !!q.partial,
    remaining: q.remaining || [],
    resumed: q.resumed || [],
    ...(q.partial ? { retry: { quick, resume: true } } : {}),
    checkedAt: q.generatedAt || new Date().toISOString(),
    durationMs,
    gameDir: key,
    gameId: q.game?.id || null,
    title: q.game?.title || null,
    fingerprint,
    summary: q.summary || null,
    browser: q.browser || null,
    check: q.check || null,
    transfer: q.transfer || null,
    observations: obs.map(o => ({ id: o.id, area: o.area, level: o.level, title: o.title, finding: o.finding, basis: o.basis, suggestion: o.suggestion, retest: o.retest })),
    sincePrevious: q.sincePrevious || null,
    unverified: (q.unverified || []).map(u => ({ id: u.id, what: u.what, why: u.why, how: u.how })),
    playQuestions: (q.playQuestions || []).map(x => ({ id: x.id, areaLabel: x.areaLabel, title: x.title, ask: x.ask, ifNo: x.ifNo })),
    sizes: (q.sizes || []).map(z => ({ name: z.name, label: z.label, width: z.width, height: z.height, skipped: !!z.skipped, shots: (z.shots || []).map(x => ({ file: x.file, label: x.label })) })),
    nextSteps: q.nextSteps || q.next || [],
    files: q.files || null,
    reportUrl: srv && q.files?.report ? `${srv.shellOrigin}/_studio/quality/${srv.gameKey}/report.html` : null,
    studioUrl: srv ? `${srv.shellOrigin}/_studio/?game=${encodeURIComponent(srv.gameKey)}` : null,
    unpublishedChanges: null,
  };
}

function reportStamp(report) {
  if (!report) return null;
  try {
    const stat = fs.statSync(report);
    return [stat.size, stat.ctimeMs, stat.ino].join(':');
  } catch { return null; }
}

function reusableReport(entry, quick) {
  const r = entry?.result;
  if (!r?.ok || r.partial || !r.browser?.used || !r.sizes.length || r.sizes.some(s => s.skipped)
      || r.quick !== quick || !r.files?.report || !entry.completedAt || Date.now() - entry.completedAt > 600000) return false;
  // 单独看心跳或评审预演没做成（多半是时间用完或某一步失败）：再测一次才有结论，不拿这份结果顶替。快检本来就不做预演。
  // 预演没做完时会写成 review.steps、review.low-end、review.weak-net；review.machine 是每次都有的固定说明，不算。
  if (r.unverified?.some(u => u.id === 'heartbeat' || (!quick && u.id.startsWith('review') && u.id !== 'review.machine'))) return false;
  return entry.stamp && reportStamp(r.files.report) === entry.stamp && r.sizes.every(s => s.shots.every(shot => r.files.shots && fs.existsSync(path.join(r.files.shots, shot.file))));
}

function runQuality(gameDir, { quick = false, fresh = false, resume = false, listener } = {}) {
  const key = fs.realpathSync(gameDir);
  const current = qualityRunning.get(key);
  const fingerprint = contentFingerprint(key);
  if (current) {
    if (current.quick !== quick || current.fingerprint !== fingerprint || current.resume !== resume) {
      return Promise.resolve({ ok: false, error: 'game_busy', message: '另一轮自检正在写入同一份报告，请等待本轮结束再试。' });
    }
    if (listener) current.listeners.add(listener);
    return current.job;
  }
  const previous = qualityCache.get(key);
  if (!fresh && !resume && previous?.fingerprint === fingerprint && reusableReport(previous, quick)) {
    return ensureStudioServer(key).then(srv => ({ ...previous.result, cached: true,
      studioUrl: `${srv.shellOrigin}/_studio/?game=${encodeURIComponent(srv.gameKey)}`,
      reportUrl: `${srv.shellOrigin}/_studio/quality/${srv.gameKey}/report.html` }));
  }
  const listeners = new Set(listener ? [listener] : []);
  const onProgress = progress => {
    studios.get(key)?.sse('quality', progress);
    for (const id of listeners) reply({ jsonrpc: '2.0', method: 'quality/progress', params: { callId: id, ...progress } });
  };
  const job = (async () => {
    const t0 = Date.now();
    // Reserve time for the report, browser cleanup and delivery before Cindy's 330s deadline.
    const args = ['quality', '.', '--progress', '--budget', '270'];
    if (quick) args.push('--quick');
    if (resume) args.push('--resume');
    qualityCache.delete(key);
    const q = await runCli(args, { cwd: key, timeoutMs: 300000, onProgress });
    if (q.ok === false && q.error) return { ...q, engine: 'taptap-play quality', gameDir: key };
    let srv = null;
    try { srv = await ensureStudioServer(key); } catch {}
    const result = shapeQuality(q, { key, fingerprint, quick, srv, durationMs: Date.now() - t0 });
    const published = readPluginState().published?.[key];
    result.unpublishedChanges = published ? published.fingerprint !== fingerprint : null;
    const played = result.browser?.used && result.sizes.some(size => !size.skipped);
    const playStatus = played ? '' : '本次未完成浏览器试玩。';
    const coverHint = played && result.files?.shots ? '尚未设置封面时，可用本次试玩截图调用 manage_play(command=set_cover)。' : '';
    result.devPlayHint = `${playStatus}${DEV_PLAY_HINT}${coverHint}`;
    if (result.partial) result.devPlayHint = '已有部分实测结果。可在原目录按 retry 参数补测。';
    if (fingerprint !== contentFingerprint(key)) return { ...result, stale: true, devPlayHint: '自检期间内容已更改，请对当前版本重测。' };
    const stamp = reportStamp(result.files?.report);
    qualityCache.set(key, { fingerprint, quick, result, stamp, completedAt: Date.now() });
    if (qualityCache.size > 20) qualityCache.delete(qualityCache.keys().next().value);
    try {
      const saved = { ...(readPluginState().quality || {}) };
      saved[key] = { fingerprint, quick, stamp, result: { ...result, playQuestions: [], sizes: result.sizes.map(z => ({ ...z, shots: z.shots.slice(0, 3) })) } };
      const keys = Object.keys(saved);
      for (const k of keys.slice(0, Math.max(0, keys.length - 20))) delete saved[k]; // 只留最近 20 款
      writePluginState({ quality: saved });
    } catch {}
    return result;
  })().finally(() => qualityRunning.delete(key));
  qualityRunning.set(key, { job, quick, fingerprint, resume, listeners });
  return job;
}

// 发布、申请时附带的自检摘要：只是提醒，AI 决定要不要先跟作者说
function qualityHint(key) {
  const c = getCachedQuality(key);
  if (!c) return { ran: false, note: '这一版还没跑过本地自检（manage_play(command=verify_game)）。自检不是门槛，可以先发布；想看实测问题和截图时再跑。' };
  const r = c.result;
  const fix = (r.observations || []).filter(o => o.level === 'fix');
  return {
    ran: !!r.browser?.used,
    blocking: r.check?.blocking || 0,
    partial: !!r.partial,
    remaining: r.remaining || [],
    quick: !!c.quick,
    checkedAt: r.checkedAt,
    summary: r.summary,
    fix: fix.slice(0, 6).map(o => ({ id: o.id, title: o.title, finding: o.finding })),
    note: r.check?.blocking ? '发布前请用 manage_play(command=check_game) 查看并修复阻断项。' : r.partial ? '自检尚未完成，请用 resume 补测剩余尺寸。' : !r.browser?.used ? '未完成浏览器试玩。' : fix.length ? `本地自检实测到 ${fix.length} 个问题。自检不拦发布和申请；值得在继续前告诉作者，由作者决定。` : '本地自检没有实测到必须修的问题。',
  };
}

async function handleVerify(params) {
  const gameDir = resolveGameDir(params.workdir, params.dir);
  return runQuality(gameDir, { quick: !!params.quick, fresh: !!params.fresh, resume: !!params.resume, listener: params.progressCallId });
}

// 跟进查询和发布共用目录锁，前置检查和插件即时查询也走同一入口。
async function handleFollowCheck(gameId, ack = false) {
  const r = await runGate({ gameId, store: followStore, observeOnly: true, ack, runCli: (args, o) => runCli(args, { ...o, timeoutMs: 45000 }) });
  return { ok: r.exit !== 1, observationId: r.observationId, autoFix: r.autoFix, ...(r.busy ? { busy: true } : {}), message: r.exit === 1 ? r.lines.join(' ') : undefined, ...followOf(gameId) };
}

async function runProjectLocked(cwd, budgetMs, minimumWorkMs, fn) {
  const startedAt = Date.now();
  const waitMs = Math.min(120000, Math.max(0, budgetMs - minimumWorkMs));
  const lock = follow.dirLock(FOLLOW_DIR, cwd);
  const deadline = Date.now() + waitMs;
  let release = follow.holdLock(lock);
  while (!release && Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 500));
    release = follow.holdLock(lock);
  }
  if (!release) return { ok: false, error: 'game_busy', execution: 'not_executed', message: '游戏正在发布或查询，这次操作没有执行，请稍后重试。' };
  try {
    return await fn(() => Math.max(0, budgetMs - (Date.now() - startedAt)));
  } finally {
    release();
  }
}

async function runProjectCli(args, options, budgetMs = options.timeoutMs, minimumCliMs = 15000) {
  return runProjectLocked(options.cwd, budgetMs, minimumCliMs, remainingMs => {
    const remaining = Math.min(options.timeoutMs, remainingMs());
    return runCli(args, { ...options, timeoutMs: remaining });
  });
}

const SYNC_BUDGET_MS = 105000;
const MIN_SYNC_MS = 35000;

function coverVersion(key, look) {
  const hash = crypto.createHash('sha256').update(JSON.stringify([look.coverPath, look.cover, look.draft?.id]));
  if (look.cover && look.cover.bytes <= look.limits.bytes) hash.update(fs.readFileSync(cover.coverFile(key, 'cover')));
  return hash.digest('hex').slice(0, 24);
}

function pendingCoverChoice(key, choice) {
  const look = cover.storeLook(key);
  if (!look.draft && !choice) return null;
  const version = coverVersion(key, look);
  if (choice === version) return null;
  if (choice) studios.get(key)?.sse('look', {});
  if (!look.cover && !look.draft) return { ok: false, error: 'cover_changed', execution: 'not_executed', message: '封面有变，请检查后重新发起发布。' };
  return { ok: false, error: 'cover_choice_required', execution: 'not_executed', gameDir: key,
    changed: !!choice, version, draft: look.draft, current: look.cover ? look.coverPath : null };
}

async function handlePublish(params) {
  if (params.public !== true) return { ok: false, error: 'public_required', execution: 'not_executed' };
  const gameDir = resolveGameDir(params.workdir, params.dir);
  const key = fs.realpathSync(gameDir);
  const pending = pendingCoverChoice(key, params.coverChoice);
  if (pending) return pending;
  const waitSec = params.waitSeconds == null ? null : Math.min(180, Math.max(0, Number(params.waitSeconds)));
  const { readProject } = await loadPlayHost();
  if ((readProject(key)?.wishId || params.wishReply != null || params.wishChoice) && !wishes.capabilities(await wishHelp()).publish) {
    return { ok: false, error: 'wish_cli_unsupported', execution: 'not_executed' };
  }
  const args = ['publish', '.', '--ask-wish'];
  if (params.wishReply != null) args.push('--message=' + params.wishReply);
  if (params.wishChoice) {
    args.push('--confirm=' + params.wishChoice.confirm);
    if (params.wishChoice.skip) args.push('--no-wish');
  }
  if (waitSec !== null) args.push('--wait', String(waitSec));
  // 公开授权必须由调用方明确给出：旧调用、旧项目说明和升级前保存的授权卡都没有它，CLI 会在上传前拒绝。
  args.push('--public');
  if (params.submitForReview === true) args.push('--submit-review');
  // 确认过封面时把同步提前，避免 CLI 在核对后又拉取并重建上传清单。
  if (params.autoSync === true && !params.coverChoice) args.push('--auto-sync');
  if (params.force) args.push('--force');
  const timeoutMs = ((waitSec ?? 180) + 45) * 1000;
  // 与 CLI 保持一致，强制发布、愿望或协议已确认时不自动合并。
  const syncFirst = params.autoSync === true && params.coverChoice && !params.force && !params.wishChoice && params.creatorApproval === undefined;
  const res = await runProjectLocked(key, 325000, timeoutMs + (syncFirst ? MIN_SYNC_MS : 0), async remainingMs => {
    if (syncFirst && readProject(key)?.game) {
      const deadline = Date.now() + Math.min(SYNC_BUDGET_MS, remainingMs() - timeoutMs);
      try {
        const synced = await syncProject(key, { server: params.server }, () => deadline - Date.now());
        if (synced.ok === false || synced.error) return { ...synced, execution: 'not_executed' };
      } catch (err) {
        return { ok: false, error: 'sync_failed', execution: 'not_executed', message: err.message };
      }
    }
    // 等待目录锁或同步期间，草稿和正式封面都可能变化。
    const changed = pendingCoverChoice(key, params.coverChoice);
    if (changed) return changed;
    return runCli(args, { cwd: key, server: params.server, timeoutMs: Math.min(timeoutMs, remainingMs()), creatorApproval: params.creatorApproval });
  });
  if (res.error === 'authorization_pending' && res.verifyUrl) {
    res.qrAuthPngBase64 = makeQrBase64(res.verifyUrl);
  }
  const uploaded = res.snapshot?.id || res.snapshot;
  if (uploaded && res.ok === true) await localPoster(res.game?.id, key, uploaded);
  if (uploaded && res.game?.community?.snapshot === uploaded) {
    res.execution = 'executed';
    try {
      const st = readPluginState();
      const fp = contentFingerprint(key);
      writePluginState({ published: { ...(st.published || {}), [key]: { fingerprint: fp, snapshot: uploaded, at: new Date().toISOString() } } });
      // 发布后，缓存里的自检结果不再算「有没发布的改动」（内存和落盘两份都改）
      const mem = qualityCache.get(key);
      if (mem && mem.fingerprint === fp) mem.result = { ...mem.result, unpublishedChanges: false };
      const saved = readPluginState().quality || {};
      if (saved[key] && saved[key].fingerprint === fp) writePluginState({ quality: { ...saved, [key]: { ...saved[key], result: { ...saved[key].result, unpublishedChanges: false } } } });
    } catch {}
  }
  return { ...res, gameDir: key, quality: qualityHint(key) };
}

const SNAP_RE = /^[A-Za-z0-9_-]{4,64}$/;
const THREAD_RE = /^[A-Za-z0-9_-]{1,64}$/;
const posIntArg = (v, name) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`${name} 需要是正整数`);
  return String(n);
};
const snapArg = (v, name = 'snapshot') => {
  if (!v || !SNAP_RE.test(String(v))) throw new Error(`${name} 需要是快照 ID（taptap-play history 里能看到）`);
  return String(v);
};

// One user request, no login or review side effects. Status reconciles the local binding under its usual lock.
async function projectOverview(cwd, server) {
  const { readProject } = await loadPlayHost();
  const project = readProject(cwd);
  const bound = !!project?.game;
  const options = { cwd, server, timeoutMs: 45000 };
  const me = await runCli(['whoami', '--if-signed-in'], { ...options, timeoutMs: 10000 })
    .catch(() => ({ ok: false, error: 'account_unavailable' }));
  const account = me.ok === false || me.error || me.signedIn === false
    ? { available: false, error: me.error || 'login_required', message: me.message, next: me.next }
    : { available: true, user: me.user && { id: me.user.id, nickname: me.user.nickname },
        scopes: me.scopes, termsAccepted: me.termsAccepted, paused: me.paused, suspended: me.suspended, next: me.next };
  const status = !bound ? { ok: true, game: null, next: ['check_game'] }
    : !account.available ? { ok: true, game: null, statusAvailable: false, next: account.next || [] }
    : await runProjectCli(['status', '.'], options);
  const id = status.game?.id;
  const record = follow.isWorkId(id) && followStore.get(id);
  const tracking = record && record.gameDir === cwd ? {
    state: record.state, autoFix: record.autoFix !== false, checkedAt: followStore.gate(id)?.checkedAt,
  } : null;
  if (status.testBuild) delete status.testBuild.qr;
  const syncNotice = status.sync?.behind
    ? (status.sync.reason === 'platform_optimization'
        ? 'The platform published an optimization for this game since your last pull. Run manage_play(command=manage_game)(action="sync") before editing so your changes build on top of it.'
        : 'A newer version exists on TapTap Play. Run manage_play(command=manage_game)(action="sync") before editing so local files stay up to date.')
    : null;
  return {
    ...status,
    request: 'overview',
    dir: cwd,
    bound,
    wishId: project?.wishId,
    account,
    tracking,
    ...(syncNotice ? { syncNotice } : {}),
    quality: qualityHint(cwd),
  };
}

function manageDirectory(params) {
  const { workdir, dir, action, gameId } = params;
  if (action === 'pull' && workdir && dir && follow.isWorkId(gameId)) {
    const target = resolveGameDir(workdir, dir, { allowEmptyTarget: true, projectExisting: true });
    if (!fs.existsSync(target)) fs.mkdirSync(target, { recursive: true });
    // Recheck the actual destination after creation. Existing content still goes through CLI conflict checks.
  }
  return fs.realpathSync(resolveGameDir(workdir, dir));
}

// Capability discovery is offline. Never probe support by trying a write.
let wishHelpText;
async function wishHelp() {
  if (wishHelpText) return wishHelpText;
  const r = await runCli(['help'], { cwd: __dirname, timeoutMs: 5000 }).catch(() => null);
  if (r?.ok && typeof r.raw === 'string') wishHelpText = r.raw;
  return wishHelpText || '';
}
async function projectAt(params) {
  const cwd = manageDirectory(params);
  const { readProject } = await loadPlayHost();
  return { ...readProject(cwd), cwd };
}
const wishFlow = wishes.createWishFlow({ runCli, help: wishHelp, stateDir: FOLLOW_DIR, projectAt });
const commentFlow = comments.createCommentFlow({ runCli, projectAt });

async function syncProject(cwd, params, remainingMs) {
  const minPullMs = 15000;
  const statusTimeout = Math.min(45000, Math.max(15000, remainingMs() - minPullMs));
  const st = await runCli(['status', '.'], { cwd, server: params.server, timeoutMs: statusTimeout });
  if (st.ok === false || st.error) {
    if ((st.error === 'authorization_pending' || st.status === 'pending') && st.verifyUrl) {
      st.qrAuthPngBase64 = makeQrBase64(st.verifyUrl);
    }
    return { ...st, request: 'sync', dir: cwd };
  }
  if (!st.sync?.behind) {
    return { ok: true, request: 'sync', dir: cwd, bound: true, game: st.game, sync: st.sync, synced: false, upToDate: true };
  }
  const pullTimeout = remainingMs();
  if (pullTimeout < minPullMs) {
    return {
      ok: false,
      error: 'sync_timeout',
      execution: 'not_executed',
      request: 'sync',
      dir: cwd,
      message: '同步超时：检查线上状态耗时过长，未开始写入本地文件，请重试。',
    };
  }
  const pullArgs = ['pull', '.'];
  if (params.source && ['auto', 'live', 'author'].includes(params.source)) pullArgs.push('--source', params.source);
  if (params.force) pullArgs.push('--force');
  const pulled = await runCli(pullArgs, { cwd, server: params.server, timeoutMs: pullTimeout });
  if ((pulled.error === 'authorization_pending' || pulled.status === 'pending') && pulled.verifyUrl) {
    pulled.qrAuthPngBase64 = makeQrBase64(pulled.verifyUrl);
  }
  return {
    ...pulled,
    request: 'sync',
    dir: cwd,
    bound: true,
    synced: pulled.ok !== false && !pulled.error,
    previousSync: st.sync,
  };
}

async function handleManage(params) {
  const action = String(params.action || '');
  if (wishes.ACTIONS.has(action)) return wishFlow.preview(params);
  if (comments.ACTIONS.has(action)) return commentFlow.preview(params);
  const needDir = !['whoami', 'login', 'logout', 'list', 'guide', 'wishes_list', 'wishes_show'].includes(action);
  const cwd = needDir ? manageDirectory(params) : (params.workdir || process.cwd());
  if (action === 'overview') return projectOverview(cwd, params.server);
  if (action === 'sync') {
    const { readProject } = await loadPlayHost();
    const project = readProject(cwd);
    if (!project?.game) {
      return { ok: true, request: 'sync', dir: cwd, bound: false, synced: false, behind: false, reason: 'not_bound' };
    }
    return runProjectLocked(cwd, SYNC_BUDGET_MS, MIN_SYNC_MS, remainingMs => syncProject(cwd, params, remainingMs));
  }
  let args;
  let timeoutMs = 60000;
  let extra = {};
  switch (action) {
    case 'whoami': args = ['whoami']; break;
    case 'login': args = ['login', '--start']; if (params.interact === true) args.push('--interact'); if (params.comments === true) args.push('--comments'); break;
    case 'logout': args = ['logout']; break;
    case 'list': args = ['list']; break;
    case 'guide': args = ['guide']; break;
    case 'brief': args = ['brief', '.']; break;
    case 'wishes_list':
      args = ['wishes', 'list'];
      if (params.limit != null) args.push('--limit=' + params.limit);
      if (params.after) args.push('--before=' + params.after);
      break;
    case 'wishes_show':
    case 'wishes_save':
      if (typeof params.wishId !== 'string' || !/^[1-9]\d{0,17}$/.test(params.wishId)) return { ok: false, error: 'wish_invalid_id', execution: 'not_executed' };
      if (!wishes.capabilities(await wishHelp())[action === 'wishes_show' ? 'show' : 'save']) {
        return { ok: false, error: 'wish_cli_unsupported', execution: 'not_executed' };
      }
      args = ['wishes', action === 'wishes_show' ? 'show' : 'save', params.wishId];
      if (action === 'wishes_show') {
        if (params.thread && params.worksBefore) return { ok: false, error: 'wish_invalid_id', execution: 'not_executed' };
        for (const [k, flag] of [['after', 'before'], ['thread', 'thread'], ['worksBefore', 'works-before']]) {
          if (params[k] == null) continue;
          if (typeof params[k] !== 'string' || !/^[1-9]\d{0,17}$/.test(params[k])) return { ok: false, error: 'wish_invalid_id', execution: 'not_executed' };
          args.push('--' + flag + '=' + params[k]);
        }
        if (params.limit != null) args.push('--limit=' + posIntArg(params.limit, 'limit'));
      }
      break;
    case 'sdk': args = ['sdk', '.']; break;
    case 'status': args = ['status', '.']; break;
    case 'hide': args = ['hide', '.']; break;
    case 'show': args = ['show', '.']; break;
    case 'rebase': args = ['rebase', '.']; break;
    case 'pull':
      args = ['pull', '.'];
      if (params.gameId) args.push('--game', String(params.gameId));
      if (params.snapshot) args.push('--snapshot', snapArg(params.snapshot));
      if (params.source && ['auto', 'live', 'author'].includes(params.source)) args.push('--source', params.source);
      if (params.force) args.push('--force');
      break;
    // 版本：历史、对比、测试链接
    case 'history':
      args = ['history', '--dir', '.'];
      if (params.limit) args.push('--limit', posIntArg(params.limit, 'limit'));
      if (params.after) args.push('--after', String(params.after).slice(0, 200));
      break;
    case 'diff':
      args = ['diff', '--dir', '.'];
      if (params.from) args.push(snapArg(params.from, 'from'));
      if (params.to) args.push(snapArg(params.to, 'to'));
      if (params.show) args.push('--show', String(params.show).slice(0, 300));
      if (params.summary) args.push('--summary');
      break;
    case 'playtest':
      args = ['playtest', '--dir', '.'];
      if (params.snapshot) args.push('--snapshot', snapArg(params.snapshot));
      break;
    case 'playtest_create': args = ['playtest', 'create', '--dir', '.']; if (params.snapshot) args.push('--snapshot', snapArg(params.snapshot)); break;
    case 'playtest_revoke': args = ['playtest', 'revoke', '--dir', '.']; if (params.snapshot) args.push('--snapshot', snapArg(params.snapshot)); break;
    case 'playtest_history_revoke': args = ['playtest', 'revoke-history', snapArg(params.snapshot), '--dir', '.']; break;
    case 'playtest_history': args = ['playtest', 'history', snapArg(params.snapshot), '--dir', '.']; break;
    case 'release': {
      const snap = snapArg(params.snapshot);
      args = ['release', snap, '--dir', '.'];
      if (params.submitForReview === true) args.push('--submit-review');
      if (params.expected !== undefined) {
        if (typeof params.expected !== 'string' || !params.expected.startsWith('{')) throw new Error('请使用原发布请求的 expected');
        args.push('--confirm', snap, '--expected', params.expected);
      } else args.push('--execute');
      break;
    }
    // 回退仍须确认完整的目标快照。
    case 'rollback': {
      const snap = snapArg(params.snapshot);
      if (params.confirm) {
        // confirm 填预览结果里的完整快照 ID（effect.to）
        const full = snapArg(params.confirm, 'confirm');
        if (!full.startsWith(snap)) throw new Error('confirm 要是这个版本的完整快照 ID（rollback 预览结果里的 effect.to）');
        args = ['rollback', full, '--dir', '.', '--confirm', full];
        if (params.pauseRecommendation) args.push('--pause-recommendation');
      } else args = ['rollback', snap, '--dir', '.', '--preview'];
      break;
    }
    // 已推荐作品：没过更新评审的新版本立即上线，同时暂停推荐。confirm 必须是作品 ID
    case 'publish_now':
      if (!params.confirm) throw new Error('publish_now 需要作者确认：confirm 填作品 ID（u- 开头），会立即上线并暂停推荐');
      args = ['publish-now', '--dir', '.', '--confirm', String(params.confirm)];
      if (params.snapshot) args.push('--snapshot', snapArg(params.snapshot));
      break;
    case 'recommend_apply':
      args = ['recommend', 'apply', '--dir', '.'];
      if (params.snapshot) args.push('--snapshot', snapArg(params.snapshot));
      if (params.replace) args.push('--replace', snapArg(params.replace));
      extra.quality = qualityHint(cwd);
      break;
    case 'recommend_status': {
      args = ['recommend', 'status', '--dir', '.'];
      const wait = Math.min(600, Math.max(0, Number(params.waitSeconds || 0)));
      if (wait) { args.push('--wait', String(wait)); timeoutMs = (wait + 60) * 1000; }
      break;
    }
    case 'recommend_reply':
    case 'recommend_recheck': {
      if (!params.thread || !THREAD_RE.test(String(params.thread))) throw new Error('thread 需要是评审意见的编号（recommend_status 的 current.blocking[].thread）');
      if (!params.message || !String(params.message).trim()) throw new Error('message 不能为空');
      args = ['recommend', action === 'recommend_recheck' ? 'recheck' : 'reply', String(params.thread), '--round', posIntArg(params.round, 'round'), '--message', String(params.message).slice(0, 4000), '--dir', '.'];
      break;
    }
    case 'recommend_history':
      args = ['recommend', 'history', '--dir', '.'];
      if (params.before) args.push('--before', posIntArg(params.before, 'before'));
      break;
    case 'recommend_shots':
      args = ['recommend', 'shots', '--dir', '.'];
      if (params.round) args.push('--round', posIntArg(params.round, 'round'));
      break;
    case 'recommend_withdraw': args = ['recommend', 'withdraw', '--dir', '.']; break;
    case 'recommend_leave':
      if (!params.gameId) throw new Error('recommend_leave 需要提供 gameId 确认');
      args = ['recommend', 'leave', '--dir', '.', '--confirm', String(params.gameId)];
      break;
    default:
      throw new Error(`不支持的操作：${action}`);
  }
  const options = { cwd, server: params.server, timeoutMs };
  const res = ['status', 'pull', 'recommend_leave', 'release', 'wishes_save'].includes(action)
    ? await runProjectCli(args, options, timeoutMs - 5000) : await runCli(args, options);
  if ((res.error === 'authorization_pending' || res.status === 'pending') && res.verifyUrl) {
    res.qrAuthPngBase64 = makeQrBase64(res.verifyUrl);
  }
  // 二维码只适合终端；卡片和手机上直接给链接
  if (res.testBuild && res.testBuild.qr) delete res.testBuild.qr;
  if (action === 'wishes_list' || action === 'wishes_show') {
    extra.untrusted = wishes.WARN;
    if (res.error === 'usage' && /unknown command|unsupported|unknown option/i.test(res.message || '')) {
      return { ok: false, error: 'wish_cli_unsupported', execution: 'not_executed' };
    }
  }
  // action 留给 CLI（recommend status 的下一步：wait / fix / …），插件收到的操作名放在 request
  return { ...res, ...extra, request: action, dir: cwd };
}


// =========================================================================
// JSON-RPC stdio 循环
// =========================================================================
function reply(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}


diag(`worker start node=${process.version} electron=${process.versions.electron || '-'} exec=${process.execPath} home=${os.homedir()} cwd=${process.cwd()} envKeys=${Object.keys(process.env).filter(k => /proxy|^HOME$|^PATH$|^NODE/i.test(k)).join(',')}`);

async function dispatch(req) {
  // JSON-RPC activity keeps long node requests alive without logging warnings.
  const beat = setInterval(() => reply({ jsonrpc: '2.0', method: 'worker/heartbeat', params: {} }), 15000);
  try {
    let result;
    const p = req.params || {};
    if (req.method === 'fleet/request') result = await require('./fleet.cjs').request(p);
    else if (req.method === 'card/save') {
      // 卡片状态落盘：插件更新、Cindy 重启后，旧卡上的按钮照样能用
      if (p.callId && p.state) {
        const cards = { ...(readPluginState().cards || {}) };
        delete cards[p.callId];
        cards[p.callId] = { ...p.state, savedAt: Date.now() };
        const keys = Object.keys(cards);
        for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete cards[k];
        writePluginState({ cards });
      }
      result = { ok: true };
    } else if (req.method === 'card/delete') {
      const cards = { ...(readPluginState().cards || {}) };
      if (p.callId && cards[p.callId]) { delete cards[p.callId]; writePluginState({ cards }); }
      result = { ok: true };
    } else if (req.method === 'card/get') {
      result = { ok: true, state: (readPluginState().cards || {})[p.callId] || null };
    } else if (req.method === 'follow/get') {
      // 按游戏 ID，或按目录（读 .taptap-play.json 拿游戏 ID）
      let gameId = p.gameId;
      let meta = null;
      if (!gameId && (p.dir || p.workdir)) {
        const key = fs.realpathSync(resolveGameDir(p.workdir, p.dir));
        meta = { ...followMeta(key), gameDir: key };
        gameId = meta.gameId;
      }
      result = { ok: true, gameId: gameId || null, meta, settings: followStore.settings(), ...(follow.isWorkId(gameId) ? followOf(gameId) : { follow: null, gate: null }) };
    } else if (req.method === 'follow/put') {
      const rec = followStore.put(p.gameId, p.patch || {});
      if (p.resetGate) followStore.clearGate(p.gameId);
      result = { ok: true, ...followOf(rec.gameId) };
    } else if (req.method === 'follow/take-review') {
      // Share the start lock so a concurrent publish cannot replace the request being consumed.
      if (!follow.isWorkId(p.gameId)) throw new Error('不是游戏 ID');
      const unlock = follow.holdLock(path.join(FOLLOW_DIR, 'starts', p.gameId));
      result = { ok: true, taken: false };
      if (unlock) try {
        const { follow: rec, gate } = followOf(p.gameId);
        if (rec?.state === 'active' && rec.reviewOnReady && rec.sessionId === p.sessionId &&
            rec.updatedAt === p.updatedAt && p.observationId && gate?.observationId === p.observationId && !gate.errors) {
          followStore.put(p.gameId, { reviewOnReady: null });
          result.taken = true;
        }
      } finally { unlock(); }
    } else if (req.method === 'follow/list') {
      result = { ok: true, follows: followStore.list().map(r => ({ follow: r, gate: followStore.gate(r.gameId) })) };
    } else if (req.method === 'follow/settings') {
      result = { ok: true, settings: p.patch ? (followStore.putSettings(p.patch), followStore.settings()) : followStore.settings() };
    } else if (req.method === 'follow/hook') {
      result = { ok: true, command: followHookCommand(p.gameId) };
    } else if (req.method === 'follow/claim-start') {
      if (!follow.isWorkId(p.gameId)) throw new Error('不是游戏 ID');
      const release = follow.holdLock(path.join(FOLLOW_DIR, 'starts', p.gameId));
      const token = release ? crypto.randomUUID() : null;
      if (token) followStarts.set(token, release);
      result = { ok: true, token };
    } else if (req.method === 'follow/release-start') {
      const release = followStarts.get(p.token);
      followStarts.delete(p.token);
      if (release) release();
      result = { ok: true };
    } else if (req.method === 'follow/legacy') {
      // 已迁移的游戏由新记录接管。保留旧记录，让中断的迁移下次还能继续。
      const old = readPluginState().follows || {};
      const follows = Object.values(old)
        .filter(f => f?.active && follow.GAME_ID_RE.test(String(f.gameId || '')))
        .filter(f => {
          const rec = followStore.get(f.gameId);
          return !rec?.state || rec.state === 'starting';
        })
        .map(f => ({ gameId: f.gameId, gameDir: f.gameDir && fs.existsSync(f.gameDir) ? f.gameDir : null, title: f.title || null, url: f.url || null, server: f.server || null, sessionId: f.sessionId || null, callId: f.callId || null, autoFix: f.autoFix !== false }));
      result = { ok: true, follows };
    } else if (req.method === 'follow/check') {
      result = await handleFollowCheck(p.gameId, p.ack === true);
    } else if (req.method === 'game/init') result = await handleInit(p);
    else if (req.method === 'preview/start' || req.method === 'preview/stop') {
      result = req.method === 'preview/start' ? await handlePreviewStart(p) : handlePreviewStop(p);
      if (p.sessionId) {
        const cards = Object.entries(readPluginState().cards || {})
          .filter(([, st]) => st.kind === 'preview' && st.sessionId === p.sessionId && st.data?.gameDir);
        result.previewCards = cards.filter(([, st]) => st.data.gameDir === result.gameDir || (req.method === 'preview/stop' && p.all))
          .map(([id]) => id);
        // 任务的快捷入口只指向最新打开的试玩，之前的卡留在对话里。确定是另一款已发布的作品才保留它的入口。
        if (req.method === 'preview/start' && result.gameDir) {
          result.olderCards = cards.filter(([, st]) => st.data.gameDir !== result.gameDir && !st.data.hasNewer && !differentPublishedGames(st.data, result))
            .map(([id]) => id);
        }
      }
    } else if (req.method === 'game/check') result = await handleCheck(p);
    else if (req.method === 'game/stats') result = await handleStats(p);
    else if (req.method === 'game/cover') result = await handleCover(p);
    else if (req.method === 'game/poster') result = await handlePoster(p);
    else if (req.method === 'upload/chunk') result = handleUploadChunk(p);
    else if (req.method === 'game/verify') result = await handleVerify(p);
    else if (req.method === 'game/publish') result = await handlePublish(p);
    else if (req.method === 'game/manage') result = await handleManage(p);
    else if (req.method === 'wish/confirm') result = await wishFlow.execute(p.approval);
    else if (req.method === 'comment/confirm') result = await commentFlow.execute(p.approval, { afterUnknown: p.afterUnknown === true });
    else {
      reply({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `Unknown method: ${req.method}` } });
      return;
    }
    if (p.sessionId && ['preview/start', 'game/cover', 'game/publish'].includes(req.method)) {
      const updates = Object.entries(readPluginState().cards || {})
        .filter(([, st]) => st.kind === 'cover' && st.sessionId === p.sessionId && st.refreshCover)
        .map(([id, st]) => ({ id, action: st.done === 'applied' ? 'apply' : 'discard', applied: st.data.applied }));
      if (updates.length) result.coverUpdates = updates;
      else delete result.coverUpdates;
    }
    reply({ jsonrpc: '2.0', id: req.id, result });
  } catch (err) {
    reply({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: err?.message || String(err) } });
  } finally {
    clearInterval(beat);
  }
}

watchFollows();

function cleanup() {
  for (const s of [...studios.values()]) s.close();
  for (const release of followStarts.values()) { try { release(); } catch {} }
}
let stopping = false;
async function stopWorker() {
  if (stopping) return;
  stopping = true;
  try {
    const close = qualityBrowsers.close();
    cleanup();
    await close;
  } finally { stopping = false; }
}
module.exports = {dispatch, stopWorker, closePreview: dir => studios.get(dir)?.close()};
