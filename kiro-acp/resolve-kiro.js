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
const { randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const INSTALL_COMMAND = 'curl -fsSL https://cli.kiro.dev/install | bash';
const LOGIN_COMMAND = 'kiro-cli login';
const VERSION_TIMEOUT_MS = 10_000;
const AUTH_TIMEOUT_MS = 10_000;
const MAX_CAPTURE_BYTES = 64 * 1024;
const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat'];
const CHOSEN_FILE = 'kiro-path.json';
const MAX_CHOSEN_PATH = 1024;
const MAX_CHOSEN_FILE_BYTES = 16 * 1024;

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

function findKiroCandidates(options) {
  const ctx = context(options);
  const names = kiroNames(ctx);
  const found = [];
  for (const dir of candidateDirs(options)) {
    for (const name of names) {
      const file = ctx.p.join(dir, name);
      if (isExecutable(file, ctx.win)) found.push(file);
    }
  }
  return found;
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

function runKiroCommand(kiroPath, args, options) {
  const timeoutMs = (options && options.timeoutMs) || VERSION_TIMEOUT_MS;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnKiro(kiroPath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: options && options.env,
        platform: options && options.platform,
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
    child.stdout.on('data', (chunk) => {
      if (outSize < MAX_CAPTURE_BYTES) {
        outChunks.push(chunk);
        outSize += chunk.length;
      }
    });
    child.stderr.on('data', (chunk) => {
      if (errSize < MAX_CAPTURE_BYTES) {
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
      (account && (account.email || account.username || account.name || account.user || account.label || account.provider))
      || (typeof parsed.account === 'string' ? parsed.account : undefined)
      || parsed.email
      || parsed.username
      || parsed.user
      || parsed.identity
      || parsed.profile
      || parsed.provider,
      120,
    );
    if (exitCode === 0) {
      return { state: 'signed-in', method: 'cli', ...(identity ? { identity } : {}) };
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
  return { state: 'signed-in', method: 'cli', ...(firstLine ? { identity: firstLine } : {}) };
}

async function probeAuthStatus(kiroPath, options) {
  const ctx = context(options);
  const apiKey = envGet(ctx.env, 'KIRO_API_KEY', ctx.win);
  if (apiKey && apiKey.trim()) {
    return { state: 'signed-in', method: 'api-key' };
  }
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

async function resolveKiroChoice(options) {
  const ctx = context(options);
  const chosen = readChosenKiro(options);
  if (chosen) {
    if (!isExecutable(chosen, ctx.win)) {
      return {
        path: null,
        source: 'chosen',
        chosen,
        reason: 'not-runnable',
        detail: `Chosen executable is missing or not executable: ${chosen}`,
      };
    }
    const probe = await probeVersion(chosen, options);
    if (probe.ok) {
      return { path: chosen, source: 'chosen', chosen, version: probe.version };
    }
    return {
      path: null,
      source: 'chosen',
      chosen,
      reason: 'not-runnable',
      detail: probe.detail,
    };
  }

  const candidates = findKiroCandidates(options);
  if (candidates.length === 0) {
    return { path: null, source: 'auto', reason: 'not-installed' };
  }

  let lastDetail;
  for (const candidate of candidates) {
    const probe = await probeVersion(candidate, options);
    if (probe.ok) {
      return { path: candidate, source: 'auto', version: probe.version };
    }
    lastDetail = probe.detail;
  }

  return {
    path: null,
    source: 'auto',
    failedPath: candidates[0],
    reason: 'not-runnable',
    ...(lastDetail ? { detail: lastDetail } : {}),
  };
}

async function detectKiro(options) {
  const locale = options && typeof options.locale === 'string' ? options.locale : 'en';
  const choice = await resolveKiroChoice(options);
  if (choice.path) {
    const auth = options && options.skipAuth ? { state: 'unknown' } : await probeAuthStatus(choice.path, options);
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
  const tmp = path.join(dir, `.kiro-path-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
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
  const probe = await probeVersion(raw, options);
  if (!probe.ok) {
    return { ok: false, error: 'not-runnable', path: raw, detail: probe.detail };
  }
  try {
    writeJsonAtomic(chosenKiroFile(options), { path: raw });
  } catch (error) {
    return { ok: false, error: 'store-failed', detail: String((error && error.message) || error).slice(0, 300) };
  }
  return { ok: true, path: raw, version: probe.version };
}

function clearChosenKiro(options) {
  try {
    fs.rmSync(chosenKiroFile(options), { force: true });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: 'store-failed', detail: String((error && error.message) || error).slice(0, 300) };
  }
}

module.exports = {
  INSTALL_COMMAND,
  LOGIN_COMMAND,
  MESSAGES,
  candidateDirs,
  chooseKiro,
  chosenKiroFile,
  clearChosenKiro,
  detectKiro,
  findKiroCandidates,
  isKiroBinaryName,
  killTree,
  parseKiroVersion,
  parseWhoamiOutput,
  probeAuthStatus,
  probeVersion,
  readChosenKiro,
  resolveKiroChoice,
  resolveKiroLaunchChoice,
  spawnKiro,
};
