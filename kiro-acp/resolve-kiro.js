'use strict';

/**
 * Locate, probe, and launch the official Kiro CLI (`kiro-cli`) on this computer.
 *
 * Shared by worker.js (availability & auth detection), kiro-models.js (ACP probing),
 * and kiro-acp.js (the ACP task entry), so all entry points agree on which binary is used.
 *
 * Resolution order:
 *   1. The kiro-cli binary explicitly chosen in plugin settings (kiro-path.json).
 *      If a chosen path stops working, report it explicitly rather than silently falling back.
 *   2. Automatic search across PATH and well-known Kiro CLI installation directories.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const INSTALL_COMMAND = 'curl -fsSL https://cli.kiro.dev/install | bash';
const LOGIN_COMMAND = 'kiro-cli login';
const VERSION_TIMEOUT_MS = 10_000;
const AUTH_TIMEOUT_MS = 10_000;
const MAX_CAPTURE_BYTES = 64 * 1024;
const MAX_COMMAND_OUTPUT_BYTES = 256 * 1024;
const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat'];
const CHOSEN_FILE = 'kiro-path.json';
const ENGINE_MODE_FILE = 'engine-mode.json';
const ENGINE_MODES = Object.freeze(['auto', 'v3', 'v2']);
const MAX_ENGINE_MODE_FILE_BYTES = 4 * 1024;
const USAGE_CACHE_FILE = 'usage-cache.json';
const USAGE_RETRY_FILE = 'usage-retry.json';
const MODEL_CATALOG_FILE = 'model-catalog.json';
const MAX_CHOSEN_PATH = 1024;
const MAX_CHOSEN_FILE_BYTES = 16 * 1024;
const MAX_CACHE_FILE_BYTES = 256 * 1024;
const TOUCH_ACTIVE_MIN_INTERVAL_MS = 30 * 1000;
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[[0-9;]*[A-Za-z]/g;
let lastTouchedActiveMs = 0;

const MESSAGES = Object.freeze({
  'not-installed': Object.freeze({
    'zh-CN': '未找到 Kiro CLI (kiro-cli)。请先在终端安装：curl -fsSL https://cli.kiro.dev/install | bash',
    en: 'Kiro CLI (kiro-cli) was not found. Install it first: curl -fsSL https://cli.kiro.dev/install | bash',
    ja: 'Kiro CLI (kiro-cli) が見つかりませんでした。まずインストールしてください: curl -fsSL https://cli.kiro.dev/install | bash',
    ko: 'Kiro CLI (kiro-cli)를 찾을 수 없습니다. 먼저 설치하세요: curl -fsSL https://cli.kiro.dev/install | bash',
  }),
  'not-runnable': Object.freeze({
    'zh-CN': '找到了 kiro-cli，但无法正常运行。请检查权限或重新安装：curl -fsSL https://cli.kiro.dev/install | bash',
    en: 'kiro-cli was found but could not run. Check permissions or reinstall: curl -fsSL https://cli.kiro.dev/install | bash',
    ja: 'kiro-cli は見つかりましたが実行できませんでした。権限を確認するか再インストールしてください: curl -fsSL https://cli.kiro.dev/install | bash',
    ko: 'kiro-cli를 찾았지만 실행할 수 없습니다. 권한을 확인하거나 다시 설치하세요: curl -fsSL https://cli.kiro.dev/install | bash',
  }),
  'chosen-unavailable': Object.freeze({
    'zh-CN': '你在插件设置里指定的 kiro-cli 路径当前不可用。请重新指定，或恢复自动查找。',
    en: 'The kiro-cli path chosen in plugin settings is unavailable right now. Choose it again or switch back to automatic search.',
    ja: 'プラグイン設定で指定した kiro-cli のパスを現在使用できません。指定し直すか自動検出に戻してください。',
    ko: '플러그인 설정에서 지정한 kiro-cli 경로를 지금 사용할 수 없습니다. 다시 지정하거나 자동 검색으로 되돌리세요.',
  }),
  'not-signed-in': Object.freeze({
    'zh-CN': 'kiro-cli 尚未登录。请先在终端运行 `kiro-cli login`（或 `kiro-cli login --use-device-flow`）完成登录后重新检测。',
    en: 'kiro-cli is not signed in. Run `kiro-cli login` (or `kiro-cli login --use-device-flow`) in a terminal, then check again.',
    ja: 'kiro-cli にサインインしていません。ターミナルで `kiro-cli login`（または `--use-device-flow`）を実行してから再確認してください。',
    ko: 'kiro-cli에 로그인되어 있지 않습니다. 터미널에서 `kiro-cli login`(또는 `--use-device-flow`) 실행 후 다시 확인하세요.',
  }),
});

function pickLocale(locale, messages) {
  if (locale === 'zh-CN') return 'zh-CN';
  return messages && (locale === 'ja' || locale === 'ko') && typeof messages[locale] === 'string' ? locale : 'en';
}

function context(options) {
  const env = (options && options.env) || process.env;
  const platform = (options && options.platform) || process.platform;
  const win = platform === 'win32';
  return { env, platform, win, p: win ? path.win32 : path.posix };
}

function envGet(env, name, win) {
  if (!win) return typeof env[name] === 'string' ? env[name] : undefined;
  const upper = name.toUpperCase();
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === upper && typeof env[key] === 'string') return env[key];
  }
  return undefined;
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function isExecutable(file, win) {
  if (!isFile(file)) return false;
  if (win) return true;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function splitPathList(value, win) {
  if (typeof value !== 'string' || value === '') return [];
  return value
    .split(win ? ';' : ':')
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
}

function homeDir(ctx) {
  if (ctx.win) {
    const profile = envGet(ctx.env, 'USERPROFILE', true);
    if (profile) return profile;
    const drive = envGet(ctx.env, 'HOMEDRIVE', true);
    const homePath = envGet(ctx.env, 'HOMEPATH', true);
    return drive && homePath ? drive + homePath : os.homedir();
  }
  return envGet(ctx.env, 'HOME', false) || os.homedir();
}

function storeRoot(options) {
  const ctx = context(options);
  const home = homeDir(ctx);
  if (ctx.win) {
    const local = envGet(ctx.env, 'LOCALAPPDATA', true) || ctx.p.join(home, 'AppData', 'Local');
    return ctx.p.join(local, 'cindy-kiro');
  }
  return ctx.p.join(home, '.local', 'share', 'cindy-kiro');
}

function chosenKiroFile(options) {
  const ctx = context(options);
  return ctx.p.join(storeRoot(options), CHOSEN_FILE);
}

function readChosenKiro(options) {
  const ctx = context(options);
  try {
    const file = chosenKiroFile(options);
    if (fs.statSync(file).size > MAX_CHOSEN_FILE_BYTES) return null;
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const chosen = saved && typeof saved.path === 'string' ? saved.path : '';
    return chosen && chosen.length <= MAX_CHOSEN_PATH && ctx.p.isAbsolute(chosen) ? chosen : null;
  } catch {
    return null;
  }
}

function engineModeFile(options) {
  const ctx = context(options);
  return ctx.p.join(storeRoot(options), ENGINE_MODE_FILE);
}

/** Returns a supported engine mode; missing, invalid, or oversized files fall back to auto. */
function readEngineMode(options) {
  try {
    const file = engineModeFile(options);
    if (fs.statSync(file).size > MAX_ENGINE_MODE_FILE_BYTES) return 'auto';
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    return saved && ENGINE_MODES.indexOf(saved.mode) !== -1 ? saved.mode : 'auto';
  } catch {
    return 'auto';
  }
}

function writeEngineMode(mode, options) {
  if (ENGINE_MODES.indexOf(mode) === -1) return { ok: false, error: 'invalid-mode' };
  try {
    writeJsonAtomic(engineModeFile(options), { mode });
    return { ok: true, mode };
  } catch (error) {
    return {
      ok: false,
      error: 'store-failed',
      detail: String((error && error.message) || error).slice(0, 300),
    };
  }
}

function uniqueAbsolute(ctx, dirs) {
  const seen = new Set();
  const out = [];
  for (const dir of dirs) {
    if (typeof dir !== 'string' || !ctx.p.isAbsolute(dir)) continue;
    const normalized = ctx.p.normalize(dir).replace(/[\\/]+$/, '') || ctx.p.sep;
    const key = ctx.win ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

function extraDirs(ctx) {
  const home = homeDir(ctx);
  if (ctx.win) {
    const dirs = [];
    const localAppData = envGet(ctx.env, 'LOCALAPPDATA', true);
    const appData = envGet(ctx.env, 'APPDATA', true);
    if (home) {
      dirs.push(ctx.p.join(home, '.local', 'bin'));
      dirs.push(ctx.p.join(home, '.kiro', 'bin'));
      dirs.push(ctx.p.join(home, '.cargo', 'bin'));
    }
    if (localAppData) {
      dirs.push(ctx.p.join(localAppData, 'Programs', 'kiro-cli'));
      dirs.push(ctx.p.join(localAppData, 'Programs', 'Kiro CLI'));
      dirs.push(ctx.p.join(localAppData, 'kiro-cli', 'bin'));
    }
    const localRoot = localAppData || ctx.p.join(home, 'AppData', 'Local');
    dirs.push(ctx.p.join(localRoot, 'Kiro-Cli'));
    if (appData) dirs.push(ctx.p.join(appData, 'kiro-cli', 'bin'));
    return dirs;
  }
  const dirs = [];
  if (home) {
    dirs.push(ctx.p.join(home, '.local', 'bin'));
    dirs.push(ctx.p.join(home, '.kiro', 'bin'));
    dirs.push(ctx.p.join(home, '.cargo', 'bin'));
  }
  if (ctx.platform === 'darwin') {
    dirs.push('/Applications/Kiro CLI.app/Contents/MacOS');
    if (home) dirs.push(ctx.p.join(home, 'Applications', 'Kiro CLI.app', 'Contents', 'MacOS'));
  }
  dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/usr/bin');
  return dirs;
}

function candidateDirs(options) {
  const ctx = context(options);
  return uniqueAbsolute(ctx, [
    ...splitPathList(envGet(ctx.env, 'PATH', ctx.win), ctx.win),
    ...extraDirs(ctx),
  ]);
}

function windowsExtensions(ctx) {
  const declared = splitPathList(envGet(ctx.env, 'PATHEXT', true), true).map((ext) => ext.toLowerCase());
  const ordered = declared.filter((ext) => WINDOWS_EXTENSIONS.includes(ext));
  for (const ext of WINDOWS_EXTENSIONS) if (!ordered.includes(ext)) ordered.push(ext);
  return ordered;
}

function kiroNames(ctx) {
  return ctx.win ? windowsExtensions(ctx).map((ext) => 'kiro-cli' + ext) : ['kiro-cli'];
}

function isKiroBinaryName(filePath, ctx) {
  const base = ctx.p.basename(filePath);
  const lower = base.toLowerCase();
  if (ctx.win) {
    return lower === 'kiro-cli' || WINDOWS_EXTENSIONS.some((ext) => lower === 'kiro-cli' + ext);
  }
  return base === 'kiro-cli';
}

let extraScan;
let confirmedBinary;
let pathGeneration = 0;

function binaryStamp(file) {
  try {
    const stat = fs.statSync(file);
    return JSON.stringify([file, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
  } catch {
    return null;
  }
}

function invalidateDiscovery() {
  extraScan = undefined;
  confirmedBinary = undefined;
  pathGeneration += 1;
}

function findKiroCandidates(options) {
  const ctx = context(options);
  const names = kiroNames(ctx);
  const rawPath = envGet(ctx.env, 'PATH', ctx.win);
  const primary = uniqueAbsolute(ctx, splitPathList(rawPath, ctx.win));
  const extra = uniqueAbsolute(ctx, [...primary, ...extraDirs(ctx)]).slice(primary.length);
  const scan = dirs => dirs.flatMap(dir => names.map(name => ctx.p.join(dir, name)))
    .filter(file => isExecutable(file, ctx.win));
  const found = scan(primary);
  const key = JSON.stringify([ctx.platform, rawPath, names, extra, found.map(binaryStamp)]);
  const now = Date.now();
  if (options?.force || extraScan?.key !== key || now >= extraScan.expires ||
      !extraScan.files.every(({ file, stamp }) => isExecutable(file, ctx.win) && binaryStamp(file) === stamp)) {
    extraScan = { key, expires: now + 30_000, files: scan(extra).map(file => ({ file, stamp: binaryStamp(file) })) };
  }
  return found.concat(extraScan.files.map(entry => entry.file));
}

/**
 * Fast synchronous path resolution for launching `kiro-cli acp` in kiro-acp.js
 * without paying an extra `--version` process spawn on every task start.
 */
function resolveKiroLaunchChoice(options) {
  const ctx = context(options);
  const chosen = readChosenKiro(options);
  if (chosen) {
    if (isExecutable(chosen, ctx.win)) {
      return { path: chosen, source: 'chosen', chosen };
    }
    return { path: null, source: 'chosen', chosen, reason: 'not-runnable' };
  }
  const candidates = findKiroCandidates(options);
  if (candidates.length > 0) {
    return { path: candidates[0], source: 'auto' };
  }
  return { path: null, source: 'auto', reason: 'not-installed' };
}

function isWindowsShellShim(filePath, platform) {
  return (platform || process.platform) === 'win32' && /\.(cmd|bat)$/i.test(filePath);
}

function spawnKiro(kiroPath, args, options) {
  const platform = (options && options.platform) || process.platform;
  const win = platform === 'win32';
  const env = (options && options.env) ? options.env : process.env;
  const spawnOpts = {
    stdio: (options && options.stdio) || ['pipe', 'pipe', 'pipe'],
    env,
    windowsHide: true,
    ...(options && options.cwd ? { cwd: options.cwd } : {}),
    ...(!win ? { detached: true } : {}),
  };
  if (isWindowsShellShim(kiroPath, platform)) {
    const comspec = envGet(env, 'ComSpec', true) || 'cmd.exe';
    return spawn(comspec, ['/d', '/s', '/c', kiroPath, ...args], spawnOpts);
  }
  return spawn(kiroPath, args, spawnOpts);
}

function killTree(child, signal) {
  if (!child || typeof child.pid !== 'number') return;
  const pid = child.pid;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 3_000,
      });
    } catch {
      try { child.kill(); } catch { /* already gone */ }
    }
    return;
  }
  try {
    process.kill(-pid, signal || 'SIGTERM');
  } catch {
    try { child.kill(signal || 'SIGTERM'); } catch { /* already gone */ }
  }
}

function parseKiroVersion(output) {
  const text = String(output || '').trim();
  const match = /\bkiro-cli\s+v?(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)/i.exec(text)
    || /\bv?(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)\b/.exec(text);
  return match ? match[1] : undefined;
}

function runKiroCommand(kiroPath, args, timeoutOrOptions, maybeOptions) {
  const options = typeof timeoutOrOptions === 'object' && timeoutOrOptions !== null
    ? timeoutOrOptions
    : (maybeOptions && typeof maybeOptions === 'object' ? maybeOptions : {});
  const timeoutMs = typeof timeoutOrOptions === 'number' && Number.isFinite(timeoutOrOptions) && timeoutOrOptions > 0
    ? timeoutOrOptions
    : ((options && options.timeoutMs) || VERSION_TIMEOUT_MS);
  const maxCapture = typeof timeoutOrOptions === 'number' ? MAX_COMMAND_OUTPUT_BYTES : MAX_CAPTURE_BYTES;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnKiro(kiroPath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: options && options.env,
        platform: options && options.platform,
        cwd: options && options.cwd,
      });
    } catch (error) {
      resolve({ ok: false, code: null, stdout: '', stderr: String((error && error.message) || error).slice(0, 300) });
      return;
    }
    if (options && typeof options.onSpawn === 'function') {
      options.onSpawn(child);
    }
    let settled = false;
    const outChunks = [];
    const errChunks = [];
    let outSize = 0;
    let errSize = 0;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      killTree(child, 'SIGKILL');
      finish({ ok: false, code: null, timedOut: true, stdout: '', stderr: `kiro-cli ${args[0] || ''} timed out`.trim() });
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    child.stdout.on('data', (chunk) => {
      if (outSize < maxCapture) {
        outChunks.push(chunk);
        outSize += chunk.length;
      }
    });
    child.stderr.on('data', (chunk) => {
      if (errSize < maxCapture) {
        errChunks.push(chunk);
        errSize += chunk.length;
      }
    });
    child.on('error', (error) => {
      finish({ ok: false, code: null, stdout: '', stderr: String((error && error.message) || error).slice(0, 300) });
    });
    child.on('close', (code) => {
      finish({
        ok: code === 0,
        code,
        stdout: Buffer.concat(outChunks).toString('utf8').trim(),
        stderr: Buffer.concat(errChunks).toString('utf8').trim(),
      });
    });
  });
}

async function probeVersion(kiroPath, options) {
  const res = await runKiroCommand(kiroPath, ['--version'], {
    ...options,
    timeoutMs: (options && options.timeoutMs) || VERSION_TIMEOUT_MS,
  });
  if (!res.ok) {
    return { ok: false, detail: (res.stderr || res.stdout || `exit code ${res.code}`).slice(0, 300) };
  }
  const version = parseKiroVersion(res.stdout || res.stderr);
  if (!version) {
    return { ok: false, detail: `unexpected --version output: ${(res.stdout || res.stderr).slice(0, 120)}` };
  }
  if (confirmedBinary?.path === kiroPath && confirmedBinary.version !== version) extraScan = undefined;
  return { ok: true, version };
}

function cleanText(value, max) {
  if (typeof value !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  const flat = value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!flat) return undefined;
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}

function tryParseWhoamiJson(stdout) {
  if (!stdout) return null;
  try {
    return JSON.parse(stdout);
  } catch {
    // kiro-cli whoami --format json may append plain-text "Profile:\n..." lines after the JSON line.
    const firstLine = stdout.split('\n').find((line) => line.trim());
    if (firstLine && firstLine.trim().startsWith('{')) {
      try {
        return JSON.parse(firstLine.trim());
      } catch {
        return null;
      }
    }
    return null;
  }
}

function socialProviderFromWhoami(parsed) {
  for (const value of [parsed.provider, parsed.accountType]) {
    if (typeof value !== 'string') continue;
    const key = value.toLowerCase().replace(/[^a-z]/g, '');
    if (key === 'google' || key === 'socialgoogle') return 'google';
    if (key === 'github' || key === 'socialgithub') return 'github';
  }
  return undefined;
}

/**
 * Parses `kiro-cli whoami` output (JSON or plain text) into safe display metadata.
 * Never returns raw credential values.
 */
function parseWhoamiOutput(stdout, stderr, exitCode) {
  const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
  if (/\bnot\s+logged\s+in\b|\bunauthenticated\b|\bauthentication\s+required\b/i.test(combined)) {
    return { state: 'signed-out' };
  }
  const parsed = tryParseWhoamiJson(stdout);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    if (
      parsed.account === null
      || parsed.logged_in === false
      || parsed.loggedIn === false
      || parsed.authenticated === false
    ) {
      return { state: 'signed-out' };
    }
    const account = parsed.account && typeof parsed.account === 'object' ? parsed.account : null;
    const identity = cleanText(
      (account && (account.email || account.username || account.user))
      || parsed.email
      || parsed.username
      || parsed.user
      || parsed.identity,
      120,
    );
    if (exitCode === 0) {
      const provider = socialProviderFromWhoami(parsed);
      return {
        state: 'signed-in',
        method: 'cli',
        ...(identity ? { identity } : {}),
        ...(provider ? { provider } : {}),
      };
    }
    if (!identity) return { state: 'signed-out' };
  }
  if (exitCode !== 0) {
    return { state: 'unknown', ...(combined ? { detail: cleanText(combined, 200) } : {}) };
  }
  if (!stdout) {
    return { state: 'signed-in', method: 'cli' };
  }
  const firstLine = cleanText(stdout.split('\n').find((line) => line.trim()), 120);
  // A login method or profile label is not an account identity. Only accept
  // an explicit email in legacy text output; other successful logins still work.
  const hasIdentity = firstLine && /^(?:Logged in as\s+)?[^\s@]+@[^\s@]+$/i.test(firstLine);
  return { state: 'signed-in', method: 'cli', ...(hasIdentity ? { identity: firstLine } : {}) };
}

async function probeAuthStatus(kiroPath, options) {
  const res = await runKiroCommand(kiroPath, ['whoami', '--format', 'json'], {
    ...options,
    timeoutMs: (options && options.authTimeoutMs) || AUTH_TIMEOUT_MS,
  });
  // Fallback for older kiro-cli versions that may not accept `--format json`.
  if (!res.ok && /unexpected argument.*--format|unknown option.*--format/i.test(res.stderr || res.stdout)) {
    const plain = await runKiroCommand(kiroPath, ['whoami'], {
      ...options,
      timeoutMs: (options && options.authTimeoutMs) || AUTH_TIMEOUT_MS,
    });
    return parseWhoamiOutput(plain.stdout, plain.stderr, plain.code);
  }
  return parseWhoamiOutput(res.stdout, res.stderr, res.code);
}

function probeTarget(options) {
  const chosen = readChosenKiro(options);
  const candidates = chosen
    ? (isExecutable(chosen, context(options).win) ? [chosen] : [])
    : findKiroCandidates(options);
  return { chosen, candidates, stamps: candidates.map(binaryStamp), generation: pathGeneration };
}

async function resolveKiroChoice(options, target = probeTarget(options), withAuth = false) {
  const { chosen, candidates, stamps } = target;
  const source = chosen ? 'chosen' : 'auto';
  if (!candidates.length) {
    return chosen
      ? { path: null, source, chosen, reason: 'not-runnable',
          detail: `Chosen executable is missing or not executable: ${chosen}` }
      : { path: null, source, reason: 'not-installed' };
  }

  let detail;
  for (const [index, candidate] of candidates.entries()) {
    const stamp = stamps[index];
    // Never speculate on a new candidate. Even a known binary must pass --version again.
    const parallel = withAuth && stamp && confirmedBinary?.stamp === stamp;
    const auth = parallel && probeAuthStatus(candidate, options);
    const probe = await probeVersion(candidate, options);
    if (probe.ok) {
      const unchanged = stamp && target.generation === pathGeneration && binaryStamp(candidate) === stamp;
      if (unchanged) confirmedBinary = { path: candidate, stamp, version: probe.version };
      const choice = { path: candidate, source, ...(chosen ? { chosen } : {}), version: probe.version };
      if (withAuth && unchanged) choice.auth = await (auth || probeAuthStatus(candidate, options));
      return choice;
    }
    if (parallel) await auth;
    if (confirmedBinary?.stamp === stamp) confirmedBinary = undefined;
    detail = probe.detail;
  }
  return { path: null, source, ...(chosen ? { chosen } : { failedPath: candidates[0] }),
    reason: 'not-runnable', ...(detail ? { detail } : {}) };
}

const detections = new Map();

async function detectKiro(options = {}) {
  const { locale, skipAuth, force, timeoutMs, authTimeoutMs, cwd, accountKey, getGeneration } = options;
  const ctx = context(options);
  const { env, platform } = ctx;
  for (let attempt = 0; attempt < 2; attempt++) {
    const target = probeTarget(options);
    const generation = getGeneration?.();
    const key = JSON.stringify([
      target, generation, accountKey, platform, homeDir(ctx), envGet(env, 'PATH', ctx.win),
      env.KIRO_HOME, env.KIRO_DATA_DIR, env.XDG_DATA_HOME, cwd,
      Boolean(skipAuth), Boolean(force), timeoutMs, authTimeoutMs,
    ]);
    let pending = detections.get(key);
    if (!pending) {
      pending = resolveKiroChoice(options, target, !skipAuth).finally(() => detections.delete(key));
      detections.set(key, pending);
    }
    const choice = await pending;
    if (generation === getGeneration?.() &&
        JSON.stringify(target) === JSON.stringify(probeTarget({ ...options, force: false }))) {
      return detectionResult(choice, locale);
    }
  }
  throw new Error('Kiro account or executable changed during detection');
}

function detectionResult(choice, locale) {
  if (choice.path) {
    const auth = choice.auth || { state: 'unknown' };
    if (auth.state === 'signed-out') {
      const msgs = MESSAGES['not-signed-in'];
      return {
        available: false,
        installed: true,
        source: choice.source,
        path: choice.path,
        version: choice.version,
        auth,
        reason: 'not-signed-in',
        message: msgs[pickLocale(locale, msgs)],
        messages: msgs,
      };
    }
    return {
      available: true,
      installed: true,
      source: choice.source,
      path: choice.path,
      version: choice.version,
      auth,
    };
  }
  if (choice.source === 'chosen') {
    const msgs = MESSAGES['chosen-unavailable'];
    return {
      available: false,
      installed: false,
      source: 'chosen',
      path: choice.chosen,
      reason: 'not-runnable',
      message: msgs[pickLocale(locale, msgs)],
      messages: msgs,
      ...(choice.detail ? { detail: choice.detail } : {}),
    };
  }
  if (choice.reason === 'not-installed') {
    const msgs = MESSAGES['not-installed'];
    return {
      available: false,
      installed: false,
      source: 'auto',
      reason: 'not-installed',
      message: msgs[pickLocale(locale, msgs)],
      messages: msgs,
    };
  }
  const msgs = MESSAGES['not-runnable'];
  return {
    available: false,
    installed: false,
    source: 'auto',
    path: choice.failedPath,
    reason: 'not-runnable',
    message: msgs[pickLocale(locale, msgs)],
    messages: msgs,
    ...(choice.detail ? { detail: choice.detail } : {}),
  };
}

function writeJsonAtomic(filePath, value) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.kiro-tmp-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

function readJsonCacheFile(filePath) {
  try {
    if (fs.statSync(filePath).size > MAX_CACHE_FILE_BYTES) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function cacheStoreRoot(options) {
  if (options && typeof options.cacheRoot === 'string' && options.cacheRoot) {
    return options.cacheRoot;
  }
  return storeRoot(options);
}

function usageCacheFile(options) {
  const ctx = context(options);
  return ctx.p.join(cacheStoreRoot(options), USAGE_CACHE_FILE);
}

function usageRetryFile(options) {
  const ctx = context(options);
  return ctx.p.join(cacheStoreRoot(options), USAGE_RETRY_FILE);
}

function modelCatalogFile(options) {
  const ctx = context(options);
  return ctx.p.join(cacheStoreRoot(options), MODEL_CATALOG_FILE);
}

function readUsageCache(options) {
  return readJsonCacheFile(usageCacheFile(options));
}

function writeUsageCache(nextCache, options) {
  try {
    writeJsonAtomic(usageCacheFile(options), nextCache);
  } catch {
    // Ignore cache write errors.
  }
}

function readUsageRetryState(options) {
  return readJsonCacheFile(usageRetryFile(options));
}

function writeUsageRetryState(state, options) {
  try {
    writeJsonAtomic(usageRetryFile(options), state);
  } catch {
    // Ignore retry state write errors.
  }
}

function clearUsageRetryState(options) {
  try {
    fs.rmSync(usageRetryFile(options), { force: true });
  } catch {
    // Ignore retry state cleanup errors.
  }
}

function clearUsageCache(options) {
  try {
    fs.rmSync(usageCacheFile(options), { force: true });
  } catch {
    // Ignore cache cleanup errors.
  }
  clearUsageRetryState(options);
}

function touchActiveTimestamp(nowMs = Date.now(), options) {
  if (nowMs - lastTouchedActiveMs < TOUCH_ACTIVE_MIN_INTERVAL_MS) return;
  lastTouchedActiveMs = nowMs;
  try {
    const existing = readUsageCache(options) || {};
    writeUsageCache({ ...existing, lastActiveAt: nowMs }, options);
  } catch {
    // Ignore activity timestamp errors.
  }
}

function readModelCatalogCache(options) {
  return readJsonCacheFile(modelCatalogFile(options));
}

function writeModelCatalogCache(catalog, options) {
  try {
    writeJsonAtomic(modelCatalogFile(options), catalog);
  } catch {
    // Ignore catalog cache errors.
  }
}

function makeFingerprint(value) {
  if (!value) return null;
  return createHash('sha256').update(String(value).trim().toLowerCase()).digest('hex').slice(0, 12);
}

function formatContextShort(tokens) {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return null;
  if (tokens >= 1000000) {
    const m = tokens / 1000000;
    return `${Number.isInteger(m) ? m : m.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (tokens >= 1000) {
    const k = Math.round(tokens / 1000);
    return `${k}K`;
  }
  return String(Math.round(tokens));
}

function formatNumberCompact(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '0';
  if (Math.abs(value - Math.round(value)) < 0.05) {
    return String(Math.round(value));
  }
  return value.toFixed(1).replace(/\.0$/, '');
}

function classifyModelGroup(modelId) {
  const id = String(modelId || '').toLowerCase();
  if (id === 'auto' || id === 'default') return 'Kiro';
  if (id.startsWith('claude-') || id.startsWith('claude_')) return 'Anthropic';
  if (id.startsWith('gpt-') || id.startsWith('gpt_') || id.startsWith('o1-') || id.startsWith('o3-') || id.startsWith('o4-')) return 'OpenAI';
  if (id.startsWith('amazon-') || id.startsWith('amazon_') || id.startsWith('nova-')) return 'Amazon';
  if (id.startsWith('grok-') || id.startsWith('grok_')) return 'xAI';
  if (id.startsWith('kimi-') || id.startsWith('kimi_')) return 'Moonshot';
  if (id.startsWith('deepseek-') || id.startsWith('deepseek_')) return 'DeepSeek';
  return 'More';
}

function parseListModelsJson(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return { models: [], defaultModel: null, contextWindows: {} };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { models: [], defaultModel: null, contextWindows: {} };
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.models)) {
    return { models: [], defaultModel: null, contextWindows: {} };
  }

  const models = [];
  const contextWindows = {};
  const seen = new Set();
  for (const item of parsed.models) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.model_id === 'string' && item.model_id.trim()
      ? item.model_id.trim()
      : (typeof item.model_name === 'string' && item.model_name.trim() ? item.model_name.trim() : null);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const contextWindowTokens = typeof item.context_window_tokens === 'number' && Number.isFinite(item.context_window_tokens) && item.context_window_tokens > 0
      ? Math.floor(item.context_window_tokens)
      : null;
    if (contextWindowTokens) {
      contextWindows[id] = contextWindowTokens;
    }
    const rateMultiplier = typeof item.rate_multiplier === 'number' && Number.isFinite(item.rate_multiplier) && item.rate_multiplier >= 0
      ? item.rate_multiplier
      : null;
    const rateUnit = typeof item.rate_unit === 'string' && item.rate_unit.trim()
      ? item.rate_unit.trim()
      : null;
    const description = typeof item.description === 'string' && item.description.trim()
      ? item.description.trim()
      : null;
    models.push({
      id,
      name: typeof item.model_name === 'string' && item.model_name.trim() ? item.model_name.trim() : id,
      description,
      contextWindowTokens,
      rateMultiplier,
      rateUnit,
    });
  }

  const defaultModel = typeof parsed.default_model === 'string' && parsed.default_model.trim()
    ? parsed.default_model.trim()
    : null;

  return { models, defaultModel, contextWindows };
}

function parseNumberToken(str) {
  if (typeof str !== 'string') return NaN;
  return Number(str.replace(/,/g, '').trim());
}

function clampPercent(val) {
  if (typeof val !== 'number' || !Number.isFinite(val)) return 0;
  const clamped = Math.min(100, Math.max(0, val));
  return Math.round(clamped * 10) / 10;
}

function parseIsoDateUtcMs(dateStr) {
  const m = String(dateStr || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0);
  return Number.isSafeInteger(ms) && ms > 0 ? ms : null;
}

function parseUsageOutput(stdout, nowMs = Date.now()) {
  const cleaned = String(stdout || '').replace(ANSI_RE, '').trim();
  if (!cleaned) return null;

  const lines = cleaned.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  let plan = null;
  let resetsOn = null;
  let resetsAt = null;
  let planCredits = null;
  const bonusCredits = [];

  for (const line of lines) {
    if (!plan && /estimated usage/i.test(line) && line.includes('|')) {
      const parts = line.split('|').map((p) => p.trim()).filter(Boolean);
      for (const part of parts) {
        const resetMatch = part.match(/^resets?\s+on\s+(\d{4}-\d{2}-\d{2})$/i);
        if (resetMatch) {
          resetsOn = resetMatch[1];
          resetsAt = parseIsoDateUtcMs(resetMatch[1]);
          continue;
        }
        if (!/^estimated usage$/i.test(part)) {
          plan = part.slice(0, 64);
        }
      }
      continue;
    }

    const mainMatch = line.match(/^Credits\s*\(\s*([\d,.]+)\s+of\s+([\d,.]+)\s+covered\s+in\s+plan\s*\)(?:\s*,\s*([\d.]+)%)?/i);
    if (mainMatch) {
      const used = parseNumberToken(mainMatch[1]);
      const total = parseNumberToken(mainMatch[2]);
      const usedPercent = mainMatch[3] !== undefined ? parseNumberToken(mainMatch[3]) : NaN;
      if (Number.isFinite(used) && Number.isFinite(total) && total > 0) {
        const remaining = Math.max(0, total - used);
        const remainingPercent = Number.isFinite(usedPercent)
          ? clampPercent(100 - usedPercent)
          : clampPercent((remaining / total) * 100);
        planCredits = {
          used,
          total,
          remaining,
          usedPercent: clampPercent(100 - remainingPercent),
          remainingPercent,
        };
      }
      continue;
    }

    const bonusMatch = line.match(/^([A-Za-z0-9 _-]+?)\s*:\s*([\d,.]+)\s*\/\s*([\d,.]+)\s*credits?\s+used(?:,\s*expires?\s+in\s+(\d+)\s+days?)?/i);
    if (bonusMatch) {
      const rawTitle = bonusMatch[1].trim();
      const used = parseNumberToken(bonusMatch[2]);
      const total = parseNumberToken(bonusMatch[3]);
      const expiresInDays = bonusMatch[4] !== undefined ? Number(bonusMatch[4]) : null;
      if (Number.isFinite(used) && Number.isFinite(total) && total > 0) {
        const remaining = Math.max(0, total - used);
        const remainingPercent = clampPercent((remaining / total) * 100);
        const expiresAt = Number.isFinite(expiresInDays) && expiresInDays > 0
          ? nowMs + Math.floor(expiresInDays * 86400 * 1000)
          : null;
        bonusCredits.push({
          title: rawTitle.slice(0, 64),
          used,
          total,
          remaining,
          remainingPercent,
          expiresInDays: Number.isFinite(expiresInDays) ? expiresInDays : null,
          expiresAt,
        });
      }
    }
  }

  const windows = [];
  if (planCredits) {
    const prefix = plan || 'Kiro Plan';
    const label = `${prefix} (${formatNumberCompact(planCredits.remaining)}/${formatNumberCompact(planCredits.total)} credits)`.slice(0, 120);
    windows.push({
      label,
      remainingPercent: planCredits.remainingPercent,
      ...(resetsAt ? { resetsAt } : {}),
    });
  }

  for (const bonus of bonusCredits) {
    const label = `${bonus.title} (${formatNumberCompact(bonus.remaining)}/${formatNumberCompact(bonus.total)})`.slice(0, 120);
    windows.push({
      label,
      remainingPercent: bonus.remainingPercent,
      ...(bonus.expiresAt ? { resetsAt: bonus.expiresAt } : {}),
    });
  }

  if (windows.length === 0) return null;

  return {
    usage: {
      updatedAt: nowMs,
      windows,
    },
    detail: {
      plan,
      resetsOn,
      resetsAt,
      planCredits,
      bonusCredits,
      updatedAt: nowMs,
    },
  };
}

async function chooseKiro(input, options) {
  const ctx = context(options);
  const raw = typeof input === 'string' ? input.trim().replace(/^"(.*)"$/, '$1') : '';
  if (!raw || raw.length > MAX_CHOSEN_PATH || !ctx.p.isAbsolute(raw)) {
    return { ok: false, error: 'invalid-path' };
  }
  if (!isKiroBinaryName(raw, ctx)) {
    return { ok: false, error: 'not-kiro', path: raw };
  }
  if (!isFile(raw)) {
    return { ok: false, error: 'not-found', path: raw };
  }
  if (!isExecutable(raw, ctx.win)) {
    return { ok: false, error: 'not-executable', path: raw };
  }
  const stamp = binaryStamp(raw);
  const probe = await probeVersion(raw, options);
  if (!probe.ok) {
    return { ok: false, error: 'not-runnable', path: raw, detail: probe.detail };
  }
  try {
    writeJsonAtomic(chosenKiroFile(options), { path: raw });
    invalidateDiscovery();
    if (stamp && stamp === binaryStamp(raw)) confirmedBinary = { path: raw, stamp, version: probe.version };
  } catch (error) {
    return { ok: false, error: 'store-failed', detail: String((error && error.message) || error).slice(0, 300) };
  }
  return { ok: true, path: raw, version: probe.version };
}

function clearChosenKiro(options) {
  try {
    fs.rmSync(chosenKiroFile(options), { force: true });
    invalidateDiscovery();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: 'store-failed', detail: String((error && error.message) || error).slice(0, 300) };
  }
}

module.exports = {
  invalidateDiscovery,
  INSTALL_COMMAND,
  LOGIN_COMMAND,
  MESSAGES,
  candidateDirs,
  chooseKiro,
  chosenKiroFile,
  classifyModelGroup,
  ENGINE_MODES,
  clearChosenKiro,
  clearUsageCache,
  clearUsageRetryState,
  engineModeFile,
  detectKiro,
  findKiroCandidates,
  formatContextShort,
  formatNumberCompact,
  isKiroBinaryName,
  killTree,
  makeFingerprint,
  modelCatalogFile,
  parseKiroVersion,
  parseListModelsJson,
  parseUsageOutput,
  parseWhoamiOutput,
  probeAuthStatus,
  probeVersion,
  readChosenKiro,
  readEngineMode,
  readModelCatalogCache,
  readUsageCache,
  readUsageRetryState,
  resolveKiroChoice,
  resolveKiroLaunchChoice,
  runKiroCommand,
  spawnKiro,
  storeRoot,
  touchActiveTimestamp,
  usageCacheFile,
  usageRetryFile,
  writeEngineMode,
  writeUsageRetryState,
  writeModelCatalogCache,
  writeUsageCache,
};
