'use strict';

/**
 * Locate and launch the official Grok CLI (`grok`) installed on this computer.
 *
 * Shared by worker.js (availability detection) and grok-acp.js (the ACP entry), so
 * both always agree on which executable is used. Order:
 *   1. the grok binary the user chose in plugin settings (grok-path.json, see chooseGrok);
 *   2. the copy installed from the official xAI release source by this plugin (managedGrokRoot);
 *   3. the first runnable match in PATH and well-known install directories (candidateDirs).
 * A chosen grok that stops working is reported explicitly; it never silently falls back.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const INSTALL_COMMAND = 'curl -fsSL https://x.ai/cli/install.sh | bash';
const VERSION_TIMEOUT_MS = 10_000;
const MAX_CAPTURE_BYTES = 64 * 1024;
const WINDOWS_EXTENSIONS = ['.exe', '.cmd', '.bat'];
const MAX_NVM_VERSIONS = 16;
const CHOSEN_FILE = 'grok-path.json';
const MAX_CHOSEN_PATH = 1024;
const MAX_CHOSEN_FILE_BYTES = 16 * 1024;
const MANAGED_ID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

const MESSAGES = Object.freeze({
  'not-installed': Object.freeze({
    'zh-CN': '未找到 Grok CLI。请在插件设置中自动安装，或运行：curl -fsSL https://x.ai/cli/install.sh | bash',
    en: 'Grok CLI was not found. Install it from plugin settings or run: curl -fsSL https://x.ai/cli/install.sh | bash',
    ja: 'Grok CLI が見つかりませんでした。プラグイン設定からインストールするか、次を実行してください: curl -fsSL https://x.ai/cli/install.sh | bash',
    ko: 'Grok CLI를 찾을 수 없습니다. 플러그인 설정에서 설치하거나 다음을 실행하세요: curl -fsSL https://x.ai/cli/install.sh | bash',
  }),
  'not-runnable': Object.freeze({
    'zh-CN': '找到了 Grok CLI，但无法运行。请在插件设置中重新安装，或运行：curl -fsSL https://x.ai/cli/install.sh | bash',
    en: 'Grok CLI was found but could not run. Reinstall it from plugin settings or run: curl -fsSL https://x.ai/cli/install.sh | bash',
    ja: 'Grok CLI は見つかりましたが実行できませんでした。プラグイン設定から再インストールするか、次を実行してください: curl -fsSL https://x.ai/cli/install.sh | bash',
    ko: 'Grok CLI를 찾았지만 실행할 수 없습니다. 플러그인 설정에서 다시 설치하거나 다음을 실행하세요: curl -fsSL https://x.ai/cli/install.sh | bash',
  }),
  'chosen-unavailable': Object.freeze({
    'zh-CN': '你在插件设置里指定的 Grok CLI 现在无法使用。请在设置里重新指定，或恢复自动查找。',
    en: 'The Grok CLI you chose in plugin settings cannot be used right now. Choose it again in settings or switch back to automatic search.',
    ja: 'プラグイン設定で指定した Grok CLI を現在使用できません。設定で指定し直すか、自動検出に戻してください。',
    ko: '플러그인 설정에서 지정한 Grok CLI를 지금 사용할 수 없습니다. 설정에서 다시 지정하거나 자동 검색으로 되돌리세요.',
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
    return drive && homePath ? drive + homePath : os.homedir();
  }
  return envGet(ctx.env, 'HOME', false) || os.homedir();
}

function storeRoot(options) {
  const ctx = context(options);
  const home = homeDir(ctx);
  if (ctx.win) {
    const local = envGet(ctx.env, 'LOCALAPPDATA', true) || ctx.p.join(home, 'AppData', 'Local');
    return ctx.p.join(local, 'cindy-grok');
  }
  return ctx.p.join(home, '.local', 'share', 'cindy-grok');
}

function chosenGrokFile(options) {
  const ctx = context(options);
  return ctx.p.join(storeRoot(options), CHOSEN_FILE);
}

function managedGrokRoot(options) {
  const ctx = context(options);
  return ctx.p.join(storeRoot(options), 'cli');
}

function readManagedGrok(options) {
  const ctx = context(options);
  const root = managedGrokRoot(options);
  try {
    const marker = ctx.p.join(root, 'current.json');
    if (fs.statSync(marker).size > MAX_CHOSEN_FILE_BYTES) return null;
    const saved = JSON.parse(fs.readFileSync(marker, 'utf8'));
    const id = saved && typeof saved.id === 'string' ? saved.id : '';
    if (!MANAGED_ID_RE.test(id)) return null;
    return ctx.p.join(root, id, ctx.win ? 'grok.exe' : 'grok');
  } catch {
    return null;
  }
}

function readChosenGrok(options) {
  const ctx = context(options);
  try {
    const file = chosenGrokFile(options);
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

function nvmBinDirs(ctx, home) {
  if (ctx.win || !home) return [];
  const root = envGet(ctx.env, 'NVM_DIR', false) || ctx.p.join(home, '.nvm');
  const versionsDir = ctx.p.join(root, 'versions', 'node');
  if (!isDirectory(versionsDir)) return [];
  try {
    return fs.readdirSync(versionsDir)
      .filter((name) => name.startsWith('v'))
      .sort()
      .reverse()
      .slice(0, MAX_NVM_VERSIONS)
      .map((name) => ctx.p.join(versionsDir, name, 'bin'));
  } catch {
    return [];
  }
}

function extraDirs(ctx) {
  const home = homeDir(ctx);
  if (ctx.win) {
    const dirs = [];
    const localAppData = envGet(ctx.env, 'LOCALAPPDATA', true);
    const appData = envGet(ctx.env, 'APPDATA', true);
    if (home) {
      dirs.push(ctx.p.join(home, '.local', 'bin'));
      dirs.push(ctx.p.join(home, '.grok', 'bin'));
      dirs.push(ctx.p.join(home, '.cargo', 'bin'));
      dirs.push(ctx.p.join(home, '.bun', 'bin'));
      dirs.push(ctx.p.join(home, '.volta', 'bin'));
    }
    if (localAppData) {
      dirs.push(ctx.p.join(localAppData, 'Programs', 'grok'));
      dirs.push(ctx.p.join(localAppData, 'grok', 'bin'));
      dirs.push(ctx.p.join(localAppData, 'pnpm'));
    }
    if (appData) dirs.push(ctx.p.join(appData, 'npm'));
    return dirs;
  }
  const dirs = [];
  if (home) {
    dirs.push(ctx.p.join(home, '.local', 'bin'));
    dirs.push(ctx.p.join(home, '.grok', 'bin'));
    dirs.push(ctx.p.join(home, '.cargo', 'bin'));
    dirs.push(ctx.p.join(home, '.bun', 'bin'));
    dirs.push(ctx.p.join(home, '.volta', 'bin'));
    dirs.push(ctx.p.join(home, '.local', 'share', 'pnpm'));
    dirs.push(ctx.p.join(home, '.local', 'share', 'mise', 'shims'));
    dirs.push(ctx.p.join(home, '.asdf', 'shims'));
    dirs.push(ctx.p.join(home, '.npm-global', 'bin'));
    dirs.push(...nvmBinDirs(ctx, home));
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

function grokNames(ctx) {
  return ctx.win ? windowsExtensions(ctx).map((ext) => 'grok' + ext) : ['grok'];
}

function isGrokBinaryName(filePath, ctx) {
  const base = ctx.p.basename(filePath);
  const lower = base.toLowerCase();
  if (ctx.win) {
    return lower === 'grok' || WINDOWS_EXTENSIONS.some((ext) => lower === 'grok' + ext);
  }
  return base === 'grok';
}

function findGrokCandidates(options) {
  const ctx = context(options);
  const names = grokNames(ctx);
  const found = [];
  for (const dir of candidateDirs(options)) {
    for (const name of names) {
      const file = ctx.p.join(dir, name);
      if (isExecutable(file, ctx.win)) found.push(file);
    }
  }
  return found;
}

async function resolveGrokChoice(options) {
  const ctx = context(options);
  const chosen = readChosenGrok(options);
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

  const managed = readManagedGrok(options);
  let managedFailure;
  if (managed && isExecutable(managed, ctx.win)) {
    const probe = await probeVersion(managed, options);
    if (probe.ok) {
      return { path: managed, source: 'managed', version: probe.version };
    }
    managedFailure = { path: managed, detail: probe.detail };
  }

  const candidates = findGrokCandidates(options);
  if (candidates.length === 0) {
    if (managedFailure) {
      return {
        path: null,
        source: 'managed',
        failedPath: managedFailure.path,
        reason: 'not-runnable',
        ...(managedFailure.detail ? { detail: managedFailure.detail } : {}),
      };
    }
    return { path: null, source: 'auto', reason: 'not-installed' };
  }

  let lastDetail = managedFailure ? managedFailure.detail : undefined;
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

function isWindowsShellShim(filePath, platform) {
  return (platform || process.platform) === 'win32' && /\.(cmd|bat)$/i.test(filePath);
}

function spawnGrok(grokPath, args, options) {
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
  if (isWindowsShellShim(grokPath, platform)) {
    const comspec = envGet(env, 'ComSpec', true) || 'cmd.exe';
    return spawn(comspec, ['/d', '/s', '/c', grokPath, ...args], spawnOpts);
  }
  return spawn(grokPath, args, spawnOpts);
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

function parseGrokVersion(output) {
  const text = String(output || '').trim();
  const match = /\bgrok\s+v?(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)/i.exec(text)
    || /\bv?(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)\b/.exec(text);
  return match ? match[1] : undefined;
}

function probeVersion(grokPath, options) {
  const timeoutMs = (options && options.timeoutMs) || VERSION_TIMEOUT_MS;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnGrok(grokPath, ['--version'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: options && options.env,
        platform: options && options.platform,
      });
    } catch (error) {
      resolve({ ok: false, detail: String((error && error.message) || error).slice(0, 300) });
      return;
    }
    if (options && typeof options.onSpawn === 'function') {
      options.onSpawn(child);
    }
    let settled = false;
    const chunks = [];
    const errChunks = [];
    let size = 0;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      killTree(child, 'SIGKILL');
      finish({ ok: false, detail: 'grok --version timed out' });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      if (size < MAX_CAPTURE_BYTES) {
        chunks.push(chunk);
        size += chunk.length;
      }
    });
    child.stderr.on('data', (chunk) => {
      if (errChunks.length < 16) errChunks.push(chunk);
    });
    child.on('error', (error) => {
      finish({ ok: false, detail: String((error && error.message) || error).slice(0, 300) });
    });
    child.on('close', (code) => {
      const stdout = Buffer.concat(chunks).toString('utf8').trim();
      const stderr = Buffer.concat(errChunks).toString('utf8').trim();
      if (code !== 0) {
        finish({ ok: false, detail: (stderr || stdout || `exit code ${code}`).slice(0, 300) });
        return;
      }
      const version = parseGrokVersion(stdout || stderr);
      if (!version) {
        finish({ ok: false, detail: `unexpected --version output: ${(stdout || stderr).slice(0, 120)}` });
        return;
      }
      finish({ ok: true, version });
    });
  });
}

async function detectGrok(options) {
  const locale = options && typeof options.locale === 'string' ? options.locale : 'en';
  const choice = await resolveGrokChoice(options);
  if (choice.path) {
    return { available: true, source: choice.source, path: choice.path, version: choice.version };
  }
  if (choice.source === 'chosen') {
    const msgs = MESSAGES['chosen-unavailable'];
    return {
      available: false,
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
      source: 'auto',
      reason: 'not-installed',
      message: msgs[pickLocale(locale, msgs)],
      messages: msgs,
    };
  }
  const msgs = MESSAGES['not-runnable'];
  return {
    available: false,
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
  const tmp = path.join(dir, `.grok-path-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw error;
  }
}

async function chooseGrok(input, options) {
  const ctx = context(options);
  const raw = typeof input === 'string' ? input.trim().replace(/^"(.*)"$/, '$1') : '';
  if (!raw || raw.length > MAX_CHOSEN_PATH || !ctx.p.isAbsolute(raw)) {
    return { ok: false, error: 'invalid-path' };
  }
  if (!isGrokBinaryName(raw, ctx)) {
    return { ok: false, error: 'not-grok', path: raw };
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
    writeJsonAtomic(chosenGrokFile(options), { path: raw });
  } catch (error) {
    return { ok: false, error: 'store-failed', detail: String((error && error.message) || error).slice(0, 300) };
  }
  return { ok: true, path: raw, version: probe.version };
}

function clearChosenGrok(options) {
  try {
    fs.rmSync(chosenGrokFile(options), { force: true });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: 'store-failed', detail: String((error && error.message) || error).slice(0, 300) };
  }
}

module.exports = {
  INSTALL_COMMAND,
  MESSAGES,
  candidateDirs,
  chooseGrok,
  chosenGrokFile,
  clearChosenGrok,
  detectGrok,
  findGrokCandidates,
  killTree,
  managedGrokRoot,
  parseGrokVersion,
  probeVersion,
  readChosenGrok,
  readManagedGrok,
  resolveGrokChoice,
  spawnGrok,
};
