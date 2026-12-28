'use strict';

/**
 * Locate and launch the DeepSeek Harness CLI (`dsh`) installed on this computer.
 *
 * Shared by worker.js (availability detection) and dsh-acp.js (the ACP entry), so
 * both always agree on which executable is used. Order:
 *   1. the dsh the user chose in the plugin settings (dsh-path.json, see chooseDsh);
 *   2. the copy installed from the official source by the settings page (managedDsh);
 *   3. the first match in a fixed, documented list of directories (candidateDirs).
 * A chosen dsh that stops working is reported as such; it never silently falls back.
 *
 * Safety: the executable path comes only from the file system or from the user's own
 * entry in the settings page (checked to be an existing executable named dsh that
 * answers `--version`), every argument is a constant from this package (checked
 * against SAFE_ARG), and a shell is used only where Windows requires it for
 * `.cmd` / `.bat` shims.
 */

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const INSTALL_COMMAND = 'npm i -g @deepseek-ai/dsh';
const VERSION_TIMEOUT_MS = 10_000;
const MAX_CAPTURE_BYTES = 64 * 1024;
const SAFE_ARG = /^[A-Za-z0-9._=-]+$/;
const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat'];
const MAX_NVM_VERSIONS = 16;
const MAX_NODE_FALLBACKS = 4;
/** Where the settings page keeps the user's choice, next to the official install's `cli` folder. */
const CHOSEN_FILE = 'dsh-path.json';
const MAX_CHOSEN_PATH = 1024;
const MAX_CHOSEN_FILE_BYTES = 16 * 1024;

const MESSAGES = Object.freeze({
  'not-installed': Object.freeze({
    'zh-CN': '未找到 DeepSeek Harness。请先安装：npm i -g @deepseek-ai/dsh（需要 Node.js ^24.22.3 或 >=26.13.1）',
    en: 'DeepSeek Harness was not found. Install it first: npm i -g @deepseek-ai/dsh (requires Node.js ^24.22.3 or >=26.13.1)',
  }),
  'not-runnable': Object.freeze({
    'zh-CN': '找到了 DeepSeek Harness，但无法运行。请确认已安装 Node.js ^24.22.3 或 >=26.13.1，然后重新安装：npm i -g @deepseek-ai/dsh',
    en: 'DeepSeek Harness was found but could not run. Make sure Node.js ^24.22.3 or >=26.13.1 is installed, then reinstall: npm i -g @deepseek-ai/dsh',
  }),
  // Published with reason 'not-runnable': the dsh chosen in the settings page stopped working.
  'chosen-unavailable': Object.freeze({
    'zh-CN': '你在插件设置里指定的 DeepSeek Harness（dsh）现在无法使用。请在设置里重新指定，或恢复自动查找。',
    en: 'The DeepSeek Harness (dsh) you chose in the plugin settings can’t be used right now. Choose it again in the settings, or switch back to finding it automatically.',
    ja: 'プラグイン設定で指定した DeepSeek Harness（dsh）を現在使用できません。設定で指定し直すか、自動検出に戻してください。',
    ko: '플러그인 설정에서 지정한 DeepSeek Harness(dsh)를 지금 사용할 수 없습니다. 설정에서 다시 지정하거나 자동 검색으로 되돌리세요.',
  }),
});

/** zh-CN has its own text everywhere; ja / ko where a message provides them; English otherwise. */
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

/** Environment lookup; names are case-insensitive on Windows. */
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

/** `prefix=` from the user's ~/.npmrc (where `npm i -g` puts executables). */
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

/** bin directories of nvm-managed Node versions, newest first. */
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

/** Well-known global-install locations that a GUI-launched Cindy may not have on PATH. */
function classicDirs(ctx) {
  const home = homeDir(ctx);
  const dirs = [];
  const prefix = npmPrefixFromRc(ctx, home);
  if (prefix) dirs.push(ctx.win ? prefix : ctx.p.join(prefix, 'bin'));
  if (ctx.win) {
    const appData = envGet(ctx.env, 'APPDATA', true);
    if (appData) dirs.push(ctx.p.join(appData, 'npm'));
    const localAppData = envGet(ctx.env, 'LOCALAPPDATA', true);
    if (localAppData) {
      dirs.push(ctx.p.join(localAppData, 'Volta', 'bin'));
      dirs.push(ctx.p.join(localAppData, 'pnpm'));
    }
    return dirs;
  }
  if (home) {
    dirs.push(ctx.p.join(home, '.npm-global', 'bin'));
    dirs.push(ctx.p.join(home, '.local', 'bin'));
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

/** Folders named for a Node.js version (`v24.9.0` or `24.9.0`) in `parent`, newest first, plus `tail`. */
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

/** An absolute directory from the environment (Cindy may have been started from a terminal). */
function envDir(ctx, name) {
  const value = envGet(ctx.env, name, ctx.win);
  return value && ctx.p.isAbsolute(value.trim()) ? value.trim() : undefined;
}

/**
 * Where Node.js version managers, and npm settings normally made in shell start-up files, put
 * npm's global executables (npm puts them beside the `node` that runs it: <prefix>/bin on POSIX,
 * <prefix> itself on Windows). A GUI-launched Cindy never reads those start-up files, so dsh
 * installed this way was not found before. Searched after every older location, so a dsh that
 * was found before is still the one used. Layouts, from each project's own source and docs:
 *   npm:   NPM_CONFIG_PREFIX (any case) → <prefix>/bin
 *   fnm:   FNM_DIR, <data>/fnm, ~/.fnm, ~/Library/Application Support/fnm (macOS, fnm ≤ 1.36)
 *          → aliases/default, node-versions/v<version>/installation (+ /bin on POSIX)
 *          <data> = XDG_DATA_HOME or ~/.local/share (macOS too since fnm 1.37), %APPDATA% on Windows
 *   mise:  MISE_INSTALLS_DIR, else (MISE_DATA_DIR, else XDG_DATA_HOME/mise, ~/.local/share/mise,
 *          %LOCALAPPDATA%\mise)/installs → node/global, node/<version> (+ /bin on POSIX)
 *   asdf:  ASDF_DATA_DIR, else ~/.asdf → installs/nodejs/<version>/bin (no Windows release)
 *   n:     N_PREFIX, else ~/n (n-install's default) → bin
 *   Volta: VOLTA_HOME/bin · pnpm: PNPM_HOME and <pnpm home>/bin (pnpm 11+) · Bun: BUN_INSTALL_BIN,
 *          BUN_INSTALL/bin · nvm-windows: NVM_SYMLINK (C:\nvm4w\nodejs, or Program Files\nodejs
 *          before 1.2), NVM_HOME\v<version>
 * Version-manager shims are not searched: asdf 0.16+ shims need `asdf` on PATH, which Cindy
 * started from the GUI does not have, and every shim points into the install folders above.
 */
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

function extraDirs(ctx) {
  return [...classicDirs(ctx), ...versionManagerDirs(ctx)];
}

function uniqueAbsolute(ctx, dirs) {
  const seen = new Set();
  const out = [];
  for (const dir of dirs) {
    // Relative PATH entries would resolve against the temp working directory: skip them.
    if (typeof dir !== 'string' || !ctx.p.isAbsolute(dir)) continue;
    const normalized = ctx.p.normalize(dir).replace(/[\\/]+$/, '') || ctx.p.sep;
    const key = ctx.win ? normalized.toLowerCase() : normalized;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalized);
  }
  return out;
}

function managedDshRoot(options) {
  const ctx = context(options);
  const home = homeDir(ctx);
  const local = ctx.win && envGet(ctx.env, 'LOCALAPPDATA', true);
  return ctx.p.join(local || (ctx.win ? ctx.p.join(home, 'AppData', 'Local') : ctx.p.join(home, '.local', 'share')), 'cindy-dsh', 'cli');
}

function managedDsh(options) {
  const ctx = context(options);
  try {
    const root = managedDshRoot(options);
    const active = JSON.parse(fs.readFileSync(ctx.p.join(root, 'current.json'), 'utf8'));
    if (!/^[a-f0-9-]{36}$/.test(active.id) || typeof active.node !== 'string' || !ctx.p.isAbsolute(active.node)) return null;
    const entry = ctx.p.join(root, active.id, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js');
    return isFile(entry) && isExecutable(active.node, ctx.win) ? { entry, node: active.node } : null;
  } catch { return null; }
}

/** Directories searched for dsh, in order: PATH first, then well-known install locations. */
function candidateDirs(options) {
  const ctx = context(options);
  return uniqueAbsolute(ctx, [...splitPathList(envGet(ctx.env, 'PATH', ctx.win), ctx.win), ...extraDirs(ctx)]);
}

function windowsExtensions(ctx) {
  const declared = splitPathList(envGet(ctx.env, 'PATHEXT', true), true).map((ext) => ext.toLowerCase());
  const ordered = declared.filter((ext) => WINDOWS_EXTENSIONS.includes(ext));
  for (const ext of WINDOWS_EXTENSIONS) if (!ordered.includes(ext)) ordered.push(ext);
  return ordered;
}

function dshNames(ctx) {
  return ctx.win ? windowsExtensions(ctx).map((ext) => 'dsh' + ext) : ['dsh'];
}

/** All existing dsh executables in search order. */
function findDshCandidates(options) {
  const ctx = context(options);
  const names = dshNames(ctx);
  const found = [];
  for (const dir of candidateDirs(options)) {
    for (const name of names) {
      const file = ctx.p.join(dir, name);
      if (isExecutable(file, ctx.win)) found.push(file);
    }
  }
  return found;
}

function chosenDshFile(options) {
  const ctx = context(options);
  return ctx.p.join(ctx.p.dirname(managedDshRoot(options)), CHOSEN_FILE);
}

/** The dsh path the user chose in the settings page, or null when dsh is found automatically. */
function readChosenDsh(options) {
  const ctx = context(options);
  try {
    const file = chosenDshFile(options);
    if (fs.statSync(file).size > MAX_CHOSEN_FILE_BYTES) return null;
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    const chosen = saved && typeof saved.path === 'string' ? saved.path : '';
    return chosen && chosen.length <= MAX_CHOSEN_PATH && ctx.p.isAbsolute(chosen) ? chosen : null;
  } catch {
    return null;
  }
}

/**
 * Which dsh Cindy uses and why: { path, source: 'chosen' | 'managed' | 'auto' }.
 * A chosen dsh that is gone or no longer executable gives { path: null, source: 'chosen', chosen }.
 */
function resolveDshChoice(options) {
  const ctx = context(options);
  const chosen = readChosenDsh(options);
  if (chosen) return isExecutable(chosen, ctx.win) ? { path: chosen, source: 'chosen' } : { path: null, source: 'chosen', chosen };
  const managed = managedDsh(options);
  if (managed) return { path: managed.entry, source: 'managed' };
  const found = findDshCandidates(options)[0];
  return found ? { path: found, source: 'auto' } : { path: null, source: 'auto' };
}

/** The dsh executable Cindy will use, or null when none is installed (or the chosen one is gone). */
function resolveDsh(options) {
  return resolveDshChoice(options).path;
}

/**
 * Environment for dsh: the inherited one, with the directory that holds dsh first on
 * PATH. npm puts `node` next to global bins (Homebrew, nvm, the official installers),
 * so `#!/usr/bin/env node` and the Windows `.cmd` shim can find it even when Cindy was
 * launched from the GUI with a minimal PATH. Existing well-known Node locations are
 * appended as a last resort.
 */
function childEnv(dshPath, options) {
  const ctx = context(options);
  const out = {};
  for (const [key, value] of Object.entries(ctx.env)) {
    if (value === undefined) continue;
    if (ctx.win ? key.toUpperCase() === 'PATH' : key === 'PATH') continue;
    out[key] = value;
  }
  const parts = [ctx.p.dirname(dshPath), ...splitPathList(envGet(ctx.env, 'PATH', ctx.win), ctx.win)];
  if (!ctx.win) {
    const home = homeDir(ctx);
    const fallbacks = ['/usr/local/bin', '/opt/homebrew/bin'];
    if (home) fallbacks.push(ctx.p.join(home, '.volta', 'bin'), ...nvmBinDirs(ctx, home).slice(0, 1));
    // dsh from a version manager or a custom npm prefix: that manager's own Node.js, newest first.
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
 * Start dsh with constant arguments. Windows `.cmd` / `.bat` shims (what npm creates)
 * can only run through cmd.exe; the path is quoted and rejected if it contains
 * characters cmd.exe would still expand inside quotes.
 */
function spawnDsh(dshPath, args, options) {
  const ctx = context(options);
  for (const arg of args) {
    if (typeof arg !== 'string' || !SAFE_ARG.test(arg)) throw new Error('Refusing to pass a non-constant argument to dsh');
  }
  const base = {
    env: childEnv(dshPath, options),
    stdio: (options && options.stdio) || 'pipe',
    windowsHide: true,
  };
  // A working directory chosen by this package (never by a caller outside it).
  if (options && typeof options.cwd === 'string' && options.cwd) base.cwd = options.cwd;
  const managed = managedDsh(options);
  if (managed?.entry === dshPath) return spawn(managed.node, [dshPath, ...args], base);
  if (ctx.win && /\.(?:cmd|bat)$/i.test(dshPath)) {
    if (/["%!\r\n]/.test(dshPath)) {
      const error = new Error('The dsh path contains characters that cmd.exe cannot run safely');
      error.code = 'UNSAFE_PATH';
      throw error;
    }
    const shell = windowsSystemExe(ctx.env, 'cmd.exe') || true;
    return spawn(['"' + dshPath + '"', ...args].join(' '), { ...base, shell });
  }
  return spawn(dshPath, args, base);
}

function isRunning(child) {
  return Boolean(child) && child.exitCode === null && child.signalCode === null;
}

/**
 * Stop dsh. On Windows the whole tree goes (cmd.exe shim -> node -> tools), since
 * killing only the shim would orphan dsh. On POSIX the signal goes to dsh itself.
 */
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
        // fall through to a direct kill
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

/** Run `dsh --version` (10 s limit) and report whether it works. */
function runVersion(dshPath, options) {
  const timeoutMs = (options && options.timeoutMs) || VERSION_TIMEOUT_MS;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnDsh(dshPath, ['--version'], { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ ok: false, detail: cleanText(error.message, 200) });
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
      settle({ ok: false, detail: `dsh --version did not finish within ${Math.round(timeoutMs / 1000)} s` });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      if (outBytes < MAX_CAPTURE_BYTES) out.push(chunk);
      outBytes += chunk.length;
    });
    child.stderr.on('data', (chunk) => {
      if (errBytes < MAX_CAPTURE_BYTES) err.push(chunk);
      errBytes += chunk.length;
    });
    child.on('error', (error) => {
      settle({ ok: false, detail: cleanText(`could not start dsh (${error.code || error.message})`, 200) });
    });
    child.on('close', (code, signal) => {
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = Buffer.concat(err).toString('utf8');
      if (code !== 0) {
        const reason = signal ? `signal ${signal}` : `exit code ${code}`;
        const line = firstLine(stderr) || firstLine(stdout);
        settle({ ok: false, detail: cleanText(line ? `${reason}: ${line}` : reason, 200) });
        return;
      }
      const text = firstLine(stdout) || firstLine(stderr);
      const match = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(text);
      settle({ ok: true, version: match ? match[1].slice(0, 32) : undefined });
    });
  });
}

function unavailable(reason, locale, messageKey) {
  const messages = MESSAGES[messageKey || reason];
  return { available: false, reason, message: messages[pickLocale(locale, messages)], messages: { ...messages } };
}

/**
 * Detection result for the logic page:
 * { available, path?, version?, source: 'chosen' | 'managed' | 'auto',
 *   reason?: 'not-installed' | 'not-runnable', message?, messages?: { 'zh-CN', en, ja?, ko? }, detail? }
 * A chosen dsh that stopped working is 'not-runnable' (never 'not-installed'), so the settings
 * page does not offer an official install that the user's choice would hide anyway.
 */
async function detectDsh(options) {
  const locale = options && options.locale;
  const choice = resolveDshChoice(options);
  const chosen = choice.source === 'chosen';
  if (chosen && !choice.path) {
    return {
      ...unavailable('not-runnable', locale, 'chosen-unavailable'),
      source: 'chosen',
      path: choice.chosen,
      detail: isFile(choice.chosen) ? 'the file is not executable' : 'the file no longer exists',
    };
  }
  if (!choice.path) return { ...unavailable('not-installed', locale), source: choice.source };
  const run = await runVersion(choice.path, options);
  if (!run.ok) {
    return { ...unavailable('not-runnable', locale, chosen ? 'chosen-unavailable' : undefined), source: choice.source, path: choice.path, detail: run.detail };
  }
  return { available: true, path: choice.path, source: choice.source, ...(run.version ? { version: run.version } : {}) };
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** The user's entry as an absolute path: quotes from a copied path removed, `~` expanded. */
function parseChosenPath(input, ctx) {
  if (typeof input !== 'string') return null;
  let value = input.trim().replace(/^(["'])(.*)\1$/s, '$2').trim();
  if (!value || value.length > MAX_CHOSEN_PATH || CONTROL_CHARS.test(value)) return null;
  const home = homeDir(ctx);
  if (home && (value === '~' || value.startsWith('~/') || (ctx.win && value.startsWith('~\\')))) value = home + value.slice(1);
  // Windows: a drive path only (no UNC share or drive-relative path).
  if (ctx.win ? !/^[A-Za-z]:[\\/]/.test(value) : !ctx.p.isAbsolute(value)) return null;
  return ctx.p.normalize(value).replace(ctx.win ? /([^\\/:])[\\/]+$/ : /([^/])\/+$/, '$1');
}

/** The dsh file named by an entry: the file itself, or dsh inside a pasted folder. */
function locateChosen(file, ctx) {
  const names = dshNames(ctx);
  if (isDirectory(file)) {
    const inside = names.map((name) => ctx.p.join(file, name)).find(isFile);
    return inside ? { path: inside } : { error: 'not-found' };
  }
  if (!isFile(file)) return { error: 'not-found' };
  const base = ctx.p.basename(file);
  if (names.some((name) => (ctx.win ? name.toLowerCase() === base.toLowerCase() : name === base))) return { path: file };
  // `where dsh` on Windows also lists npm's sh script and PowerShell shim: use the .cmd beside them.
  if (ctx.win && /^dsh(?:\.ps1)?$/i.test(base)) {
    const sibling = names.map((name) => ctx.p.join(ctx.p.dirname(file), name)).find(isFile);
    if (sibling) return { path: sibling };
  }
  return { error: 'not-dsh' };
}

function writeChosenDsh(dshPath, options) {
  const ctx = context(options);
  const file = chosenDshFile(options);
  fs.mkdirSync(ctx.p.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify({ path: dshPath }) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/**
 * Use the dsh the user entered in the settings page. It is saved only after it proves to be an
 * existing executable named dsh that answers `dsh --version` (the same constant-argument check
 * as detection). Result: { ok: true, path, version? } | { ok: false, error, path?, detail? } with
 * error 'invalid-path' | 'not-found' | 'not-dsh' | 'not-executable' | 'not-runnable' | 'store-failed'.
 */
async function chooseDsh(input, options) {
  const ctx = context(options);
  const requested = parseChosenPath(input, ctx);
  if (!requested) return { ok: false, error: 'invalid-path' };
  const located = locateChosen(requested, ctx);
  if (located.error) return { ok: false, error: located.error, path: requested };
  if (!isExecutable(located.path, ctx.win)) return { ok: false, error: 'not-executable', path: located.path };
  const run = await runVersion(located.path, options);
  if (!run.ok) return { ok: false, error: 'not-runnable', path: located.path, detail: run.detail };
  try {
    writeChosenDsh(located.path, options);
  } catch (error) {
    return { ok: false, error: 'store-failed', detail: cleanText(error.message, 200) };
  }
  return { ok: true, path: located.path, ...(run.version ? { version: run.version } : {}) };
}

/** Back to automatic: the official install first, then the directory search. */
function clearChosenDsh(options) {
  try {
    fs.rmSync(chosenDshFile(options), { force: true });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: 'store-failed', detail: cleanText(error.message, 200) };
  }
}

module.exports = {
  INSTALL_COMMAND,
  MESSAGES,
  candidateDirs,
  childEnv,
  chooseDsh,
  chosenDshFile,
  clearChosenDsh,
  detectDsh,
  findDshCandidates,
  killTree,
  managedDshRoot,
  pickLocale,
  readChosenDsh,
  resolveDsh,
  resolveDshChoice,
  spawnDsh,
};
