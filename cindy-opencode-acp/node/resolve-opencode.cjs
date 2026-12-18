'use strict';

/**
 * Locate and launch the OpenCode CLI (`opencode`) installed on this computer.
 *
 * Shared by node/worker.cjs (availability + model discovery) and node/opencode-acp.cjs
 * (the ACP task entry), so both always agree on which executable is used.
 *
 * Search order:
 *   1. `CINDY_OPENCODE_PATH` environment variable (if non-empty; fails explicitly if invalid);
 *   2. `PATH` directories (absolute entries only);
 *   3. Common install locations (`~/.opencode/bin`, `~/.local/bin`, `%APPDATA%\npm`,
 *      nvm/fnm/mise/asdf/n/Volta/pnpm/Bun/npm-prefix directories).
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const VERSION_TIMEOUT_MS = 10_000;
const MAX_CAPTURE_BYTES = 64 * 1024;
const SAFE_ARG = /^[A-Za-z0-9._=-]+$/;
const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat'];
const MAX_NVM_VERSIONS = 16;
const MAX_NODE_FALLBACKS = 4;
const MAX_ENV_PATH = 1024;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const MESSAGES = Object.freeze({
  'not-installed': Object.freeze({
    'zh-CN': '未找到 OpenCode CLI。请先安装（如 curl -fsSL https://opencode.ai/install | bash 或 npm i -g opencode-ai），或设置 CINDY_OPENCODE_PATH。',
    en: 'OpenCode CLI was not found. Install it first (e.g. curl -fsSL https://opencode.ai/install | bash or npm i -g opencode-ai), or set CINDY_OPENCODE_PATH.',
    ja: 'OpenCode CLI が見つかりません。先にインストールするか（例: curl -fsSL https://opencode.ai/install | bash / npm i -g opencode-ai）、CINDY_OPENCODE_PATH を設定してください。',
    ko: 'OpenCode CLI를 찾을 수 없습니다. 먼저 설치하거나(예: curl -fsSL https://opencode.ai/install | bash 또는 npm i -g opencode-ai) CINDY_OPENCODE_PATH를 설정하세요.',
  }),
  'not-runnable': Object.freeze({
    'zh-CN': '找到了 OpenCode CLI，但无法运行（opencode --version 失败）。请检查安装或重新安装后重试。',
    en: 'OpenCode CLI was found, but could not run (opencode --version failed). Check or reinstall OpenCode and try again.',
    ja: 'OpenCode CLI は見つかりましたが実行できません（opencode --version に失敗しました）。インストールを確認または再インストールしてください。',
    ko: 'OpenCode CLI를 찾았지만 실행할 수 없습니다(opencode --version 실패). 설치 상태를 확인하거나 재설치한 뒤 다시 시도하세요.',
  }),
  'env-unavailable': Object.freeze({
    'zh-CN': '环境变量 CINDY_OPENCODE_PATH 指定的 OpenCode CLI 无法使用。请检查该路径，或取消该环境变量以恢复自动查找。',
    en: 'The OpenCode CLI specified by CINDY_OPENCODE_PATH cannot be used. Check that path or unset the variable to search automatically.',
    ja: '環境変数 CINDY_OPENCODE_PATH で指定された OpenCode CLI を使用できません。パスを確認するか、環境変数を解除して自動検索に戻してください。',
    ko: '환경 변수 CINDY_OPENCODE_PATH로 지정한 OpenCode CLI를 사용할 수 없습니다. 경로를 확인하거나 변수를 해제하여 자동 검색으로 되돌리세요.',
  }),
});

function pickLocale(locale, messages) {
  if (messages && typeof messages[locale] === 'string') return locale;
  return 'en';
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

function isDirectory(dir) {
  try {
    return fs.statSync(dir).isDirectory();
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
    return drive && homePath ? drive + homePath : undefined;
  }
  return envGet(ctx.env, 'HOME', false);
}

function npmPrefixFromRc(ctx, home) {
  if (!home) return undefined;
  let text;
  try {
    const file = ctx.p.join(home, '.npmrc');
    if (fs.statSync(file).size > 64 * 1024) return undefined;
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  const match = /^[ \t]*prefix[ \t]*=[ \t]*(.+?)[ \t]*$/m.exec(text);
  if (!match) return undefined;
  let value = match[1].replace(/^(["'])(.*)\1$/, '$2');
  value = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => envGet(ctx.env, name, ctx.win) || '');
  if (value === '~' || value.startsWith('~/') || value.startsWith('~\\')) value = home + value.slice(1);
  return ctx.p.isAbsolute(value) ? value : undefined;
}

function compareVersionNamesDesc(a, b) {
  const pa = a.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
  }
  return 0;
}

function nvmBinDirs(ctx, home) {
  const nvmDir = envGet(ctx.env, 'NVM_DIR', false) || (home ? ctx.p.join(home, '.nvm') : undefined);
  if (!nvmDir) return [];
  const versionsDir = ctx.p.join(nvmDir, 'versions', 'node');
  let names;
  try {
    names = fs.readdirSync(versionsDir).filter((name) => /^v\d+\.\d+\.\d+$/.test(name));
  } catch {
    return [];
  }
  return names
    .sort(compareVersionNamesDesc)
    .slice(0, MAX_NVM_VERSIONS)
    .map((name) => ctx.p.join(versionsDir, name, 'bin'));
}

function versionDirs(ctx, parent, tail) {
  if (!parent) return [];
  let names;
  try {
    names = fs.readdirSync(parent).filter((name) => /^v?\d+\.\d+\.\d+$/.test(name));
  } catch {
    return [];
  }
  return names
    .sort(compareVersionNamesDesc)
    .slice(0, MAX_NVM_VERSIONS)
    .map((name) => ctx.p.join(parent, name, ...tail));
}

function envDir(ctx, name) {
  const value = envGet(ctx.env, name, ctx.win);
  return value && ctx.p.isAbsolute(value.trim()) ? value.trim() : undefined;
}

function classicDirs(ctx) {
  const home = homeDir(ctx);
  const dirs = [];
  if (home) {
    dirs.push(ctx.p.join(home, '.opencode', 'bin'));
  }
  const prefix = npmPrefixFromRc(ctx, home);
  if (prefix) dirs.push(ctx.win ? prefix : ctx.p.join(prefix, 'bin'));
  if (ctx.win) {
    const localAppData = envGet(ctx.env, 'LOCALAPPDATA', true);
    if (localAppData) {
      dirs.push(ctx.p.join(localAppData, 'opencode'));
      dirs.push(ctx.p.join(localAppData, 'Programs', 'opencode'));
    }
    const appData = envGet(ctx.env, 'APPDATA', true);
    if (appData) dirs.push(ctx.p.join(appData, 'npm'));
    if (localAppData) {
      dirs.push(ctx.p.join(localAppData, 'Volta', 'bin'));
      dirs.push(ctx.p.join(localAppData, 'pnpm'));
    }
    return dirs;
  }
  if (home) {
    dirs.push(ctx.p.join(home, '.local', 'bin'));
    dirs.push(ctx.p.join(home, '.npm-global', 'bin'));
    dirs.push(ctx.p.join(home, '.volta', 'bin'));
  }
  dirs.push('/usr/local/bin', '/opt/homebrew/bin');
  if (home) {
    dirs.push(...nvmBinDirs(ctx, home));
    dirs.push(ctx.p.join(home, 'Library', 'pnpm'));
    dirs.push(ctx.p.join(home, '.local', 'share', 'pnpm'));
    dirs.push(ctx.p.join(home, '.bun', 'bin'));
  }
  return dirs;
}

function versionManagerDirs(ctx) {
  const home = homeDir(ctx);
  const j = (...parts) => (parts.every(Boolean) ? ctx.p.join(...parts) : undefined);
  const bin = (dir) => (!dir ? undefined : ctx.win ? dir : ctx.p.join(dir, 'bin'));
  const nodeTail = ctx.win ? [] : ['bin'];
  const dirs = [];
  dirs.push(bin(envDir(ctx, 'NPM_CONFIG_PREFIX') || envDir(ctx, 'npm_config_prefix')));

  const xdgData = envDir(ctx, 'XDG_DATA_HOME');
  const appData = ctx.win ? envDir(ctx, 'APPDATA') || j(home, 'AppData', 'Roaming') : undefined;
  const localAppData = ctx.win ? envDir(ctx, 'LOCALAPPDATA') || j(home, 'AppData', 'Local') : undefined;

  const fnmBases = ctx.win
    ? [envDir(ctx, 'FNM_DIR'), j(appData, 'fnm'), j(home, '.fnm')]
    : [envDir(ctx, 'FNM_DIR'), j(xdgData, 'fnm'), j(home, '.local', 'share', 'fnm'), j(home, '.fnm'),
        j(home, 'Library', 'Application Support', 'fnm')];
  for (const base of fnmBases.filter(Boolean)) {
    dirs.push(bin(ctx.p.join(base, 'aliases', 'default')));
    dirs.push(...versionDirs(ctx, ctx.p.join(base, 'node-versions'), ['installation', ...nodeTail]));
  }

  const miseData = envDir(ctx, 'MISE_DATA_DIR') || j(xdgData, 'mise') ||
    (ctx.win ? j(localAppData, 'mise') : j(home, '.local', 'share', 'mise'));
  const miseNode = j(envDir(ctx, 'MISE_INSTALLS_DIR') || j(miseData, 'installs'), 'node');
  if (miseNode) {
    dirs.push(ctx.p.join(miseNode, 'global', ...nodeTail));
    dirs.push(...versionDirs(ctx, miseNode, nodeTail));
  }

  if (!ctx.win) {
    dirs.push(...versionDirs(ctx, j(envDir(ctx, 'ASDF_DATA_DIR') || j(home, '.asdf'), 'installs', 'nodejs'), ['bin']));
    dirs.push(bin(envDir(ctx, 'N_PREFIX')), j(home, 'n', 'bin'));
  }

  const pnpmHome = envDir(ctx, 'PNPM_HOME');
  dirs.push(j(envDir(ctx, 'VOLTA_HOME'), 'bin'), pnpmHome, j(pnpmHome, 'bin'));
  if (ctx.win) dirs.push(j(localAppData, 'pnpm', 'bin'));
  else dirs.push(j(xdgData, 'pnpm'), j(xdgData, 'pnpm', 'bin'), j(home, 'Library', 'pnpm', 'bin'), j(home, '.local', 'share', 'pnpm', 'bin'));
  dirs.push(envDir(ctx, 'BUN_INSTALL_BIN'), j(envDir(ctx, 'BUN_INSTALL'), 'bin'));
  if (ctx.win) {
    dirs.push(j(home, '.bun', 'bin'), envDir(ctx, 'NVM_SYMLINK'), 'C:\\nvm4w\\nodejs', j(envDir(ctx, 'ProgramFiles'), 'nodejs'));
    dirs.push(...versionDirs(ctx, envDir(ctx, 'NVM_HOME'), []));
  }
  return dirs.filter(Boolean);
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

function candidateDirs(options) {
  const ctx = context(options);
  return uniqueAbsolute(ctx, [
    ...splitPathList(envGet(ctx.env, 'PATH', ctx.win), ctx.win),
    ...classicDirs(ctx),
    ...versionManagerDirs(ctx),
  ]);
}

function windowsExtensions(ctx) {
  const declared = splitPathList(envGet(ctx.env, 'PATHEXT', true), true).map((ext) => ext.toLowerCase());
  const ordered = declared.filter((ext) => WINDOWS_EXTENSIONS.includes(ext));
  for (const ext of WINDOWS_EXTENSIONS) if (!ordered.includes(ext)) ordered.push(ext);
  // Prefer native .exe over .cmd/.bat shims if both live in the same directory
  if (ordered.includes('.exe')) {
    return ['.exe', ...ordered.filter((ext) => ext !== '.exe')];
  }
  return ordered;
}

function opencodeNames(ctxOrOptions) {
  const ctx = typeof ctxOrOptions?.win === 'boolean' ? ctxOrOptions : context(ctxOrOptions);
  return ctx.win ? windowsExtensions(ctx).map((ext) => 'opencode' + ext) : ['opencode'];
}

function findOpencodeCandidates(options) {
  const ctx = context(options);
  const names = opencodeNames(ctx);
  const found = [];
  for (const dir of candidateDirs(options)) {
    for (const name of names) {
      const file = ctx.p.join(dir, name);
      if (isExecutable(file, ctx.win)) found.push(file);
    }
  }
  return found;
}

function parseExplicitPath(input, ctx) {
  if (typeof input !== 'string') return null;
  let value = input.trim().replace(/^(["'])(.*)\1$/s, '$2').trim();
  if (!value || value.length > MAX_ENV_PATH || CONTROL_CHARS.test(value)) return null;
  const home = homeDir(ctx);
  if (home && (value === '~' || value.startsWith('~/') || (ctx.win && value.startsWith('~\\')))) {
    value = home + value.slice(1);
  }
  if (ctx.win ? !/^[A-Za-z]:[\\/]/.test(value) : !ctx.p.isAbsolute(value)) return null;
  return ctx.p.normalize(value).replace(ctx.win ? /([^\\/:])[\\/]+$/ : /([^/])\/+$/, '$1');
}

function locateExplicit(target, ctx) {
  const names = opencodeNames(ctx);
  if (isDirectory(target)) {
    const inside = names.map((name) => ctx.p.join(target, name)).find((file) => isExecutable(file, ctx.win));
    return inside ? { path: inside } : { error: 'not-found' };
  }
  if (!isFile(target)) return { error: 'not-found' };
  const base = ctx.p.basename(target);
  if (ctx.win && /^opencode(?:\.ps1)?$/i.test(base)) {
    const sibling = names.map((name) => ctx.p.join(ctx.p.dirname(target), name)).find((file) => isExecutable(file, true));
    if (sibling) return { path: sibling };
  }
  if (!isExecutable(target, ctx.win)) return { error: 'not-executable' };
  return { path: target };
}

function resolveOpencodeChoice(options) {
  const ctx = context(options);
  const envRaw = envGet(ctx.env, 'CINDY_OPENCODE_PATH', ctx.win);
  if (typeof envRaw === 'string' && envRaw.trim()) {
    const parsed = parseExplicitPath(envRaw, ctx);
    if (!parsed) return { path: null, source: 'env', chosen: envRaw.trim(), error: 'invalid-path' };
    const located = locateExplicit(parsed, ctx);
    if (located.error) return { path: null, source: 'env', chosen: parsed, error: located.error };
    return { path: located.path, source: 'env' };
  }
  const found = findOpencodeCandidates(options)[0];
  return found ? { path: found, source: 'auto' } : { path: null, source: 'auto' };
}

function resolveOpencode(options) {
  return resolveOpencodeChoice(options).path;
}

function childEnv(opencodePath, options) {
  const ctx = context(options);
  const out = {};
  for (const [key, value] of Object.entries(ctx.env)) {
    if (value === undefined) continue;
    if (ctx.win ? key.toUpperCase() === 'PATH' : key === 'PATH') continue;
    out[key] = value;
  }
  const parts = [ctx.p.dirname(opencodePath), ...splitPathList(envGet(ctx.env, 'PATH', ctx.win), ctx.win)];
  if (!ctx.win) {
    const home = homeDir(ctx);
    const fallbacks = ['/usr/local/bin', '/opt/homebrew/bin'];
    if (home) fallbacks.push(ctx.p.join(home, '.volta', 'bin'), ...nvmBinDirs(ctx, home).slice(0, 1));
    fallbacks.push(...versionManagerDirs(ctx).filter((dir) => isExecutable(ctx.p.join(dir, 'node'), false)).slice(0, MAX_NODE_FALLBACKS));
    parts.push(...fallbacks.filter(isDirectory));
  }
  out.PATH = uniqueAbsolute(ctx, parts).join(ctx.win ? ';' : ':');
  return out;
}

function windowsSystemExe(env, name) {
  const root = envGet(env, 'SystemRoot', true) || envGet(env, 'windir', true) || 'C:\\Windows';
  const file = path.win32.join(root, 'System32', name);
  return isFile(file) ? file : null;
}

/**
 * Resolve a Windows npm `.cmd` shim to its underlying JS entry if it follows the
 * standard npm-cmd-shim layout (`"%dp0%\node_modules\...\..." %*`) and a Node binary exists.
 * Returns null if not a standard npm JS shim (caller falls back to cmd.exe).
 */
function resolveWindowsNpmCmdTarget(cmdPath, ctx) {
  let content;
  try {
    if (fs.statSync(cmdPath).size > 16 * 1024) return null;
    content = fs.readFileSync(cmdPath, 'utf8');
  } catch {
    return null;
  }
  const match = /"%dp0%\\([^"\r\n]+\.(?:js|cjs|mjs))"\s+%\*/i.exec(content);
  if (!match) return null;
  const dir = ctx.p.dirname(cmdPath);
  const rel = match[1].replace(/\\/g, ctx.p.sep);
  const script = ctx.p.normalize(ctx.p.join(dir, rel));
  if (!isFile(script)) return null;
  const localNode = ctx.p.join(dir, 'node.exe');
  if (isFile(localNode)) return { node: localNode, script };
  return null;
}

function spawnOpencode(opencodePath, args, options) {
  const ctx = context(options);
  for (const arg of args) {
    if (typeof arg !== 'string' || !SAFE_ARG.test(arg)) {
      throw new Error('Refusing to pass a non-constant argument to opencode');
    }
  }
  const base = {
    env: childEnv(opencodePath, options),
    stdio: (options && options.stdio) || 'pipe',
    windowsHide: true,
  };
  if (options && typeof options.cwd === 'string' && options.cwd) base.cwd = options.cwd;
  if (ctx.win && /\.(?:cmd|bat)$/i.test(opencodePath)) {
    const resolved = resolveWindowsNpmCmdTarget(opencodePath, ctx);
    if (resolved) {
      return spawn(resolved.node, [resolved.script, ...args], base);
    }
    if (/["%!\r\n]/.test(opencodePath)) {
      const error = new Error('The opencode path contains characters that cmd.exe cannot run safely');
      error.code = 'UNSAFE_PATH';
      throw error;
    }
    const shell = windowsSystemExe(ctx.env, 'cmd.exe') || true;
    return spawn(['"' + opencodePath + '"', ...args].join(' '), { ...base, shell });
  }
  return spawn(opencodePath, args, base);
}

function isRunning(child) {
  return Boolean(child) && child.exitCode === null && child.signalCode === null;
}

function killTree(child, signal) {
  if (!isRunning(child)) return;
  if (process.platform === 'win32' && child.pid) {
    const taskkill = windowsSystemExe(process.env, 'taskkill.exe');
    if (taskkill) {
      try {
        const result = spawnSync(taskkill, ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
          timeout: 5_000,
        });
        if (result.status === 0) return;
      } catch {
        // fall through to direct kill
      }
    }
    try {
      child.kill();
    } catch {
      // already gone
    }
    return;
  }
  try {
    child.kill(signal || 'SIGTERM');
  } catch {
    // already gone
  }
}

function cleanText(text, max) {
  // eslint-disable-next-line no-control-regex
  const flat = String(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}

function firstLine(text) {
  return String(text).split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';
}

function runOpencodeCommand(opencodePath, args, options) {
  const timeoutMs = (options && options.timeoutMs) || VERSION_TIMEOUT_MS;
  const maxBytes = (options && options.maxBytes) || MAX_CAPTURE_BYTES;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnOpencode(opencodePath, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ ok: false, detail: cleanText(error.message, 200), stdout: '', stderr: '' });
      return;
    }
    const out = [];
    const err = [];
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    const onProcessExit = () => killTree(child, 'SIGKILL');
    process.once('exit', onProcessExit);
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.removeListener('exit', onProcessExit);
      resolve(result);
    };
    const timer = setTimeout(() => {
      killTree(child, 'SIGKILL');
      settle({
        ok: false,
        detail: `opencode ${args.join(' ')} did not finish within ${Math.round(timeoutMs / 1000)} s`,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      if (outBytes < maxBytes) out.push(chunk);
      outBytes += chunk.length;
    });
    child.stderr.on('data', (chunk) => {
      if (errBytes < MAX_CAPTURE_BYTES) err.push(chunk);
      errBytes += chunk.length;
    });
    child.on('error', (error) => {
      settle({
        ok: false,
        detail: cleanText(`could not start opencode (${error.code || error.message})`, 200),
        stdout: '',
        stderr: '',
      });
    });
    child.on('close', (code, signal) => {
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (code !== 0) {
        const reason = signal ? `signal ${signal}` : `exit code ${code}`;
        const line = firstLine(stderr) || firstLine(stdout);
        settle({ ok: false, detail: cleanText(line ? `${reason}: ${line}` : reason, 200), stdout, stderr });
        return;
      }
      settle({ ok: true, stdout, stderr });
    });
  });
}

async function runVersion(opencodePath, options) {
  const res = await runOpencodeCommand(opencodePath, ['--version'], options);
  if (!res.ok) return { ok: false, detail: res.detail };
  const text = firstLine(res.stdout) || firstLine(res.stderr);
  const match = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(text);
  return { ok: true, version: match ? match[1].slice(0, 32) : undefined };
}

function unavailable(reason, locale, messageKey) {
  const messages = MESSAGES[messageKey || reason];
  return {
    available: false,
    reason,
    message: messages[pickLocale(locale, messages)],
    messages: { ...messages },
  };
}

async function detectOpencode(options) {
  const locale = options && options.locale;
  const choice = resolveOpencodeChoice(options);
  const fromEnv = choice.source === 'env';
  if (fromEnv && !choice.path) {
    const detail = choice.error === 'invalid-path'
      ? 'invalid CINDY_OPENCODE_PATH'
      : choice.error === 'not-executable'
        ? 'the file is not executable'
        : 'the file does not exist';
    return {
      ...unavailable('not-runnable', locale, 'env-unavailable'),
      source: 'env',
      path: choice.chosen,
      detail,
    };
  }
  if (!choice.path) {
    return { ...unavailable('not-installed', locale), source: choice.source };
  }
  const run = await runVersion(choice.path, options);
  if (!run.ok) {
    return {
      ...unavailable('not-runnable', locale, fromEnv ? 'env-unavailable' : undefined),
      source: choice.source,
      path: choice.path,
      detail: run.detail,
    };
  }
  return {
    available: true,
    path: choice.path,
    source: choice.source,
    ...(run.version ? { version: run.version } : {}),
  };
}

module.exports = {
  MESSAGES,
  candidateDirs,
  childEnv,
  cleanText,
  detectOpencode,
  findOpencodeCandidates,
  killTree,
  opencodeNames,
  pickLocale,
  resolveOpencode,
  resolveOpencodeChoice,
  resolveWindowsNpmCmdTarget,
  runOpencodeCommand,
  runVersion,
  spawnOpencode,
};
