'use strict';

/**
 * Kimi Code CLI discovery, atomic config persistence, and safe process helpers.
 *
 * Security invariants:
 *  - Config JSON stores only non-secret preferences (cliPath, kapAutoStart,
 *    defaultPermissionMode, defaultModel, defaultCwd).
 *  - Never reads, parses, copies, logs, or returns Kimi credential files.
 *    Local auth presence is checked strictly with statSync().
 *  - Never spawns via a shell; executable paths are invoked directly with
 *    constant or validated argv arrays.
 *  - Windows taskkill.exe is resolved via SystemRoot/System32 with status check
 *    and fallback; POSIX spawns can be cleaned up by process group.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const CONFIG_FILE_NAME = 'kimi-code-bridge.json';
const VALID_PERMISSION_MODES = Object.freeze(['manual', 'auto', 'yolo']);
const PERMISSION_RANK = Object.freeze({ manual: 0, auto: 1, yolo: 2 });
const DEFAULT_CONFIG = Object.freeze({
  cliPath: '',
  kapToolsEnabled: false,
  kapAutoStart: true,
  defaultPermissionMode: 'manual',
  defaultModel: '',
  defaultCwd: '',
  kapAccountDir: '',
  isolatedAccountProbeEnabled: false,
});

const MESSAGES = Object.freeze({
  'not-installed': Object.freeze({
    'zh-CN': '未找到 Kimi Code CLI（kimi）。点击下方「一键安装」，或指定已有的 kimi 可执行文件 / dist/main.mjs 路径。',
    en: 'Kimi Code CLI (kimi) was not found. Click Install below, or choose an existing kimi executable / dist/main.mjs path.',
  }),
  'chosen-missing': Object.freeze({
    'zh-CN': '设置中指定的 kimi 路径不可用，请在插件设置中重新选择或恢复自动查找。',
    en: 'The kimi path configured in plugin settings is unavailable. Choose another path or switch back to automatic discovery.',
  }),
  'not-runnable': Object.freeze({
    'zh-CN': '找到了 kimi，但无法运行。请确认版本兼容（建议 ≥ 2.11.0）。',
    en: 'kimi was found but could not run. Please check the installation (version ≥ 2.11.0 recommended).',
  }),
  'not-signed-in': Object.freeze({
    'zh-CN': '未检测到本机 Kimi 登录态，请在「设置 → 模型供应商 → Kimi Code」登录或运行 kimi login。',
    en: 'No local Kimi login was found. Sign in under Settings → Model Providers → Kimi Code or run kimi login.',
  }),
});

function redactText(raw, limit = 300) {
  const s = String(raw || '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/(--(?:token|api[-_]?key|access[-_]?token|refresh[-_]?token|secret|password|auth(?:orization)?)(?:\s+|=))(?:"[^"]*"|'[^']*'|[^\s'"]+)/gi, '$1[REDACTED]')
    .replace(/\b(?:sk|kimi|pk|rk)-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/("(?:token|api_?key|access_?token|refresh_?token|secret|password|authorization|user_?id|phone|email)"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"')
    .replace(/((?:token|api_?key|access_?token|refresh_?token|secret|password|user_?id)\s*=\s*)[^\s&'"]+/gi, '$1[REDACTED]')
    .trim();
  return limit ? s.slice(0, limit) : s;
}

function homeDir(env) {
  const e = env || process.env;
  return e.HOME || e.USERPROFILE || os.homedir();
}

function expandHome(raw, env) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s === '~') return homeDir(env);
  if (s.startsWith('~/') || s.startsWith('~\\')) return path.join(homeDir(env), s.slice(2));
  return s;
}

function kimiHomeDir(env) {
  const e = env || process.env;
  const custom = typeof e.KIMI_CODE_HOME === 'string' ? e.KIMI_CODE_HOME.trim() : '';
  if (custom) return path.resolve(expandHome(custom, e));
  return path.join(homeDir(e), '.kimi-code');
}

function credentialFileExists(env) {
  const cred = path.join(kimiHomeDir(env), 'credentials', 'kimi-code.json');
  try {
    return fs.statSync(cred).isFile();
  } catch {
    return false;
  }
}

function configFilePath(env, platform) {
  const e = env || process.env;
  const p = platform || process.platform;
  if (p === 'win32') {
    const appData = e.APPDATA || path.join(homeDir(e), 'AppData', 'Roaming');
    return path.join(appData, 'Cindy', CONFIG_FILE_NAME);
  }
  const xdg = e.XDG_CONFIG_HOME || path.join(homeDir(e), '.config');
  return path.join(xdg, 'cindy', CONFIG_FILE_NAME);
}

function isAbsoluteLocalPath(rawPath, platform) {
  const p = platform || process.platform;
  const s = String(rawPath || '').trim();
  if (!s || /[\u0000-\u001f\u007f]/.test(s)) return false;
  if (p === 'win32') {
    if (/^[\\/]{2}/.test(s)) return false;
    return /^[A-Za-z]:[\\/]/.test(s);
  }
  return path.posix.isAbsolute(s);
}

function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const cliPath = typeof src.cliPath === 'string' ? src.cliPath.trim().slice(0, 1024) : '';
  const kapToolsEnabled = typeof src.kapToolsEnabled === 'boolean' ? src.kapToolsEnabled : DEFAULT_CONFIG.kapToolsEnabled;
  const kapAutoStart = typeof src.kapAutoStart === 'boolean' ? src.kapAutoStart : DEFAULT_CONFIG.kapAutoStart;
  const perm = typeof src.defaultPermissionMode === 'string' ? src.defaultPermissionMode.trim() : '';
  const defaultPermissionMode = VALID_PERMISSION_MODES.includes(perm) ? perm : DEFAULT_CONFIG.defaultPermissionMode;
  const defaultModel = typeof src.defaultModel === 'string' ? src.defaultModel.trim().slice(0, 256) : '';
  const rawCwd = typeof src.defaultCwd === 'string' ? src.defaultCwd.trim().slice(0, 1024) : '';
  const defaultCwd = rawCwd && isAbsoluteLocalPath(rawCwd) ? rawCwd : '';
  // Preserve non-empty invalid kapAccountDir (or prior invalid flag) via kapAccountDirInvalid
  // so callers fail closed instead of silently redirecting isolated KAP operations to default home.
  const hasRawKapDir = src.kapAccountDir !== undefined && src.kapAccountDir !== '';
  const rawKapDir = typeof src.kapAccountDir === 'string' ? src.kapAccountDir.trim() : '';
  const kapDirTooLong = rawKapDir.length > 1024;
  const kapAccountDirInvalid = Boolean(
    src.kapAccountDirInvalid === true
    || (hasRawKapDir && (typeof src.kapAccountDir !== 'string' || !rawKapDir || kapDirTooLong || !isAbsoluteLocalPath(rawKapDir))),
  );
  const kapAccountDir = !kapAccountDirInvalid && rawKapDir ? rawKapDir : '';
  const isolatedAccountProbeEnabled = typeof src.isolatedAccountProbeEnabled === 'boolean'
    ? src.isolatedAccountProbeEnabled
    : DEFAULT_CONFIG.isolatedAccountProbeEnabled;
  return {
    cliPath,
    kapToolsEnabled,
    kapAutoStart,
    defaultPermissionMode,
    defaultModel,
    defaultCwd,
    kapAccountDir,
    isolatedAccountProbeEnabled,
    ...(kapAccountDirInvalid ? { kapAccountDirInvalid: true } : {}),
  };
}

function readConfig(env, platform) {
  const file = configFilePath(env, platform);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ...DEFAULT_CONFIG };
    // Unreadable config must fail closed rather than silently falling back to the default CLI home.
    return { ...DEFAULT_CONFIG, kapAccountDirInvalid: true, configReadError: true };
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_CONFIG, kapAccountDirInvalid: true, configReadError: true };
    }
    return normalizeConfig(parsed);
  } catch {
    return { ...DEFAULT_CONFIG, kapAccountDirInvalid: true, configReadError: true };
  }
}

function writeConfig(nextConfig, env, platform) {
  const file = configFilePath(env, platform);
  const dir = path.dirname(file);
  const normalized = normalizeConfig(nextConfig);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const suffix = crypto.randomBytes(6).toString('hex');
  const tmp = path.join(dir, `${CONFIG_FILE_NAME}.${process.pid}.${suffix}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    try { fs.chmodSync(tmp, 0o600); } catch { /* Windows ACLs apply */ }
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch { /* best effort cleanup */ }
    throw error;
  }
  return normalized;
}

function updateConfig(patch, env, platform) {
  const current = readConfig(env, platform);
  const merged = { ...current };
  if (patch && typeof patch === 'object') {
    if (typeof patch.kapToolsEnabled === 'boolean') merged.kapToolsEnabled = patch.kapToolsEnabled;
    if (typeof patch.kapAutoStart === 'boolean') merged.kapAutoStart = patch.kapAutoStart;
    if (typeof patch.isolatedAccountProbeEnabled === 'boolean') merged.isolatedAccountProbeEnabled = patch.isolatedAccountProbeEnabled;
    if (typeof patch.defaultPermissionMode === 'string') {
      if (!VALID_PERMISSION_MODES.includes(patch.defaultPermissionMode)) {
        throw Object.assign(new Error('defaultPermissionMode must be manual, auto, or yolo.'), { code: 'INVALID_PARAMS' });
      }
      merged.defaultPermissionMode = patch.defaultPermissionMode;
    }
    if (typeof patch.defaultModel === 'string') merged.defaultModel = patch.defaultModel.trim().slice(0, 256);
    if (typeof patch.defaultCwd === 'string') {
      const nextCwd = patch.defaultCwd.trim().slice(0, 1024);
      if (nextCwd && !isAbsoluteLocalPath(nextCwd, platform)) {
        throw Object.assign(new Error('defaultCwd must be an absolute local directory path (or empty).'), { code: 'INVALID_PARAMS' });
      }
      merged.defaultCwd = nextCwd;
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'kapAccountDir')) {
      if (typeof patch.kapAccountDir !== 'string') {
        throw Object.assign(new Error('kapAccountDir must be an absolute local directory path string (or empty).'), { code: 'INVALID_PARAMS' });
      }
      const nextKapDir = patch.kapAccountDir.trim();
      if (nextKapDir.length > 1024) {
        throw Object.assign(new Error('kapAccountDir exceeds maximum length (1024).'), { code: 'INVALID_PARAMS' });
      }
      if (nextKapDir && !isAbsoluteLocalPath(nextKapDir, platform)) {
        throw Object.assign(new Error('kapAccountDir must be an absolute local directory path (or empty).'), { code: 'INVALID_PARAMS' });
      }
      merged.kapAccountDir = nextKapDir;
      delete merged.kapAccountDirInvalid;
      delete merged.configReadError;
    }
  }
  return writeConfig(merged, env, platform);
}

function isVerifiedNpmScript(filePath) {
  if (!filePath) return false;
  const resolved = path.resolve(String(filePath));
  if (path.basename(resolved).toLowerCase() !== 'main.mjs') return false;
  if (path.basename(path.dirname(resolved)).toLowerCase() !== 'dist') return false;
  try {
    if (!fs.statSync(resolved).isFile()) return false;
    const pkgPath = path.resolve(path.dirname(resolved), '..', 'package.json');
    if (!fs.statSync(pkgPath).isFile()) return false;
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (!pkg || pkg.name !== '@moonshot-ai/kimi-code') return false;
    const binEntry = typeof pkg.bin === 'string'
      ? pkg.bin
      : (pkg.bin && typeof pkg.bin === 'object' ? pkg.bin.kimi : null);
    if (typeof binEntry !== 'string') return false;
    const normBin = binEntry.trim().replace(/^[.][\\/]+/, '').replace(/\\/g, '/').toLowerCase();
    return normBin === 'dist/main.mjs';
  } catch {
    return false;
  }
}

function resolveNpmWrapper(wrapperPath) {
  const ext = path.extname(String(wrapperPath || '')).toLowerCase();
  if (ext !== '.cmd' && ext !== '.bat' && ext !== '.ps1') return null;
  const dir = path.dirname(wrapperPath);
  const direct = path.join(dir, 'node_modules', '@moonshot-ai', 'kimi-code', 'dist', 'main.mjs');
  if (isVerifiedNpmScript(direct)) return direct;
  try {
    const st = fs.statSync(wrapperPath);
    if (!st.isFile() || st.size > 16 * 1024) return null;
    const text = fs.readFileSync(wrapperPath, 'utf8');
    const relMatch = /node_modules[\\/]+@moonshot-ai[\\/]+kimi-code[\\/]+dist[\\/]+main\.mjs/i.exec(text);
    if (relMatch) {
      const candidate = path.resolve(dir, relMatch[0]);
      if (isVerifiedNpmScript(candidate)) return candidate;
    }
  } catch { /* ignore unreadable wrapper */ }
  return null;
}

function isRunnableFile(filePath, platform) {
  const p = platform || process.platform;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    if (path.extname(filePath).toLowerCase() === '.mjs') {
      return isVerifiedNpmScript(filePath);
    }
    if (p === 'win32') {
      return path.extname(filePath).toLowerCase() === '.exe';
    }
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function windowsSystemExe(env, name) {
  const e = env || process.env;
  const root = String(e.SystemRoot || e.windir || 'C:\\Windows').trim();
  if (!isAbsoluteLocalPath(root, 'win32')) return null;
  const file = path.win32.join(root, 'System32', name);
  try {
    return fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

function candidatePaths(env, platform) {
  const e = env || process.env;
  const p = platform || process.platform;
  const home = homeDir(e);
  const exe = p === 'win32' ? 'kimi.exe' : 'kimi';
  const list = [];

  if (typeof e.CINDY_KIMI_CLI === 'string' && e.CINDY_KIMI_CLI.trim()) {
    list.push({ path: path.resolve(expandHome(e.CINDY_KIMI_CLI, e)), source: 'env' });
  }

  list.push({ path: path.join(kimiHomeDir(e), 'bin', exe), source: 'auto' });
  list.push({ path: path.join(home, '.kimi-code', 'bin', exe), source: 'auto' });
  list.push({ path: path.join(home, '.local', 'bin', exe), source: 'auto' });
  list.push({ path: path.join(home, '.bun', 'bin', exe), source: 'auto' });

  if (p === 'win32') {
    const localApp = e.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const appData = e.APPDATA || path.join(home, 'AppData', 'Roaming');
    list.push({ path: path.join(localApp, 'Programs', 'kimi-code', 'kimi.exe'), source: 'auto' });
    list.push({ path: path.join(localApp, 'mise', 'shims', 'kimi.exe'), source: 'auto' });
    list.push({ path: path.join(appData, 'npm', 'node_modules', '@moonshot-ai', 'kimi-code', 'dist', 'main.mjs'), source: 'auto' });
    list.push({ path: path.join(localApp, 'npm', 'node_modules', '@moonshot-ai', 'kimi-code', 'dist', 'main.mjs'), source: 'auto' });
  } else {
    list.push({ path: '/opt/homebrew/bin/kimi', source: 'auto' });
    list.push({ path: '/usr/local/bin/kimi', source: 'auto' });
    list.push({ path: '/opt/homebrew/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs', source: 'auto' });
    list.push({ path: '/usr/local/lib/node_modules/@moonshot-ai/kimi-code/dist/main.mjs', source: 'auto' });
  }

  const rawPath = e.PATH || e.Path || '';
  const sep = p === 'win32' ? ';' : ':';
  for (const dir of rawPath.split(sep)) {
    const trimmed = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!trimmed) continue;
    list.push({ path: path.join(trimmed, exe), source: 'auto' });
    if (p === 'win32') {
      const siblingMjs = path.join(trimmed, 'node_modules', '@moonshot-ai', 'kimi-code', 'dist', 'main.mjs');
      list.push({ path: siblingMjs, source: 'auto' });
      const cmdWrapper = resolveNpmWrapper(path.join(trimmed, 'kimi.cmd'));
      if (cmdWrapper) list.push({ path: cmdWrapper, source: 'auto' });
    } else {
      list.push({ path: path.resolve(trimmed, '..', 'lib', 'node_modules', '@moonshot-ai', 'kimi-code', 'dist', 'main.mjs'), source: 'auto' });
    }
  }

  const seen = new Set();
  return list.filter((item) => {
    const key = p === 'win32' ? item.path.toLowerCase() : item.path;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function parseVersion(output) {
  const m = String(output || '').match(/(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/);
  return m ? m[1] : undefined;
}

function probeVersion(cliPath, timeoutMs = 8000) {
  try {
    const isNpm = isVerifiedNpmScript(cliPath);
    const cmd = isNpm ? process.execPath : cliPath;
    const argv = isNpm ? [cliPath, '--version'] : ['--version'];
    const res = spawnSync(cmd, argv, {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (res.error) {
      return { ok: false, error: redactText(res.error.code || res.error.message || 'spawn-failed', 120) };
    }
    if (res.status !== 0) {
      const detail = redactText(res.stderr || res.stdout || '', 160);
      return { ok: false, error: detail || `exit ${res.status}` };
    }
    const version = parseVersion(res.stdout) || parseVersion(res.stderr);
    return { ok: true, version };
  } catch (error) {
    return { ok: false, error: redactText((error && error.message) || error, 160) };
  }
}

function resolveKimiChoice(options) {
  const opts = options || {};
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const config = readConfig(env, platform);

  if (config.cliPath) {
    const resolved = path.resolve(expandHome(config.cliPath, env));
    if (isRunnableFile(resolved, platform)) {
      return { path: resolved, source: 'chosen', chosen: config.cliPath, config };
    }
    const unwrapped = resolveNpmWrapper(resolved);
    if (unwrapped) {
      return { path: unwrapped, source: 'chosen', chosen: config.cliPath, config };
    }
    return { path: null, source: 'chosen', chosen: config.cliPath, config };
  }

  for (const item of candidatePaths(env, platform)) {
    if (isRunnableFile(item.path, platform)) {
      return { path: item.path, source: item.source, config };
    }
  }
  return { path: null, source: 'auto', config };
}

function resolveKimi(options) {
  return resolveKimiChoice(options).path;
}

function chooseCliPath(rawPath, options) {
  const opts = options || {};
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const input = String(rawPath || '').trim().replace(/^"(.*)"$/, '$1');
  if (!input) return { ok: false, error: 'empty' };
  let resolved = path.resolve(expandHome(input, env));
  if (!isRunnableFile(resolved, platform)) {
    const ext = platform === 'win32' ? path.extname(resolved).toLowerCase() : '';
    const unwrapped = resolveNpmWrapper(resolved);
    if (unwrapped) {
      resolved = unwrapped;
    } else {
      return {
        ok: false,
        error: ext === '.cmd' || ext === '.bat' || ext === '.ps1' ? 'shim-unsupported' : 'not-found',
        path: resolved,
      };
    }
  }
  const check = probeVersion(resolved);
  if (!check.ok) {
    return { ok: false, error: 'not-runnable', path: resolved, detail: check.error };
  }
  const current = readConfig(env, platform);
  writeConfig({ ...current, cliPath: resolved }, env, platform);
  return {
    ok: true,
    path: resolved,
    kind: isVerifiedNpmScript(resolved) ? 'npm-mjs' : 'binary',
    ...(check.version ? { version: check.version } : {}),
  };
}

function clearChosenCliPath(options) {
  const opts = options || {};
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const current = readConfig(env, platform);
  writeConfig({ ...current, cliPath: '' }, env, platform);
  return { ok: true };
}

function spawnKimi(cliPath, args, options) {
  const opts = options || {};
  const isNpm = isVerifiedNpmScript(cliPath);
  const cmd = isNpm ? process.execPath : cliPath;
  const argv = isNpm ? [cliPath, ...args] : args;
  return spawn(cmd, argv, {
    windowsHide: true,
    ...opts,
  });
}

function isRunning(child) {
  return Boolean(child) && child.exitCode === null && child.signalCode === null;
}

function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function killTree(child, options) {
  const opts = options || {};
  const force = opts.force !== false;
  const detachedGroup = Boolean(opts.detachedGroup);
  if (!isRunning(child)) return false;

  if (process.platform === 'win32' && child.pid) {
    const taskkill = windowsSystemExe(process.env, 'taskkill.exe');
    if (taskkill) {
      try {
        const res = spawnSync(taskkill, ['/pid', String(child.pid), '/T', ...(force ? ['/F'] : [])], {
          stdio: 'ignore',
          windowsHide: true,
          timeout: 5000,
        });
        if (res.status === 0) return true;
      } catch {
        // fall through to direct kill
      }
    }
    try {
      return Boolean(child.kill(force ? 'SIGKILL' : 'SIGTERM'));
    } catch {
      return false;
    }
  }

  const sig = force ? 'SIGKILL' : 'SIGTERM';
  if (detachedGroup && child.pid) {
    try {
      process.kill(-child.pid, sig);
      return true;
    } catch {
      // fall through to direct child kill
    }
  }
  try {
    return Boolean(child.kill(sig));
  } catch {
    return false;
  }
}

function pickLocaleMessage(key, locale) {
  const table = MESSAGES[key] || MESSAGES['not-installed'];
  const l = String(locale || 'en');
  if (l.startsWith('zh')) return table['zh-CN'];
  return table.en;
}

function detectKimi(options) {
  const opts = options || {};
  const env = opts.env || process.env;
  const platform = opts.platform || process.platform;
  const locale = opts.locale || 'en';
  const choice = resolveKimiChoice({ env, platform });
  const hasLocalCredentials = credentialFileExists(env);

  if (!choice.path) {
    const key = choice.source === 'chosen' ? 'chosen-missing' : 'not-installed';
    return {
      available: false,
      source: choice.source,
      ...(choice.chosen ? { chosen: choice.chosen } : {}),
      hasLocalCredentials,
      reason: 'not-installed',
      message: pickLocaleMessage(key, locale),
      messages: MESSAGES[key],
      config: choice.config,
    };
  }

  const probe = probeVersion(choice.path);
  if (!probe.ok) {
    return {
      available: false,
      path: choice.path,
      source: choice.source,
      hasLocalCredentials,
      reason: 'not-runnable',
      message: pickLocaleMessage('not-runnable', locale),
      messages: MESSAGES['not-runnable'],
      detail: probe.error,
      config: choice.config,
    };
  }

  return {
    available: true,
    path: choice.path,
    kind: isVerifiedNpmScript(choice.path) ? 'npm-mjs' : 'binary',
    ...(probe.version ? { version: probe.version } : {}),
    source: choice.source,
    hasLocalCredentials,
    ...(choice.source === 'chosen' ? { chosen: choice.chosen } : {}),
    config: choice.config,
  };
}

function targetAccountLabel(accountDir) {
  const s = typeof accountDir === 'string' ? accountDir.trim() : '';
  if (!s) return 'default';
  const digest = crypto.createHash('sha256').update(process.platform === 'win32' ? s.toLowerCase() : s).digest('hex').slice(0, 8);
  return `isolated:${digest}`;
}

module.exports = {
  MESSAGES,
  DEFAULT_CONFIG,
  VALID_PERMISSION_MODES,
  PERMISSION_RANK,
  redactText,
  targetAccountLabel,
  kimiHomeDir,
  credentialFileExists,
  isAbsoluteLocalPath,
  isVerifiedNpmScript,
  isRunnableFile,
  resolveNpmWrapper,
  configFilePath,
  readConfig,
  writeConfig,
  updateConfig,
  resolveKimiChoice,
  resolveKimi,
  chooseCliPath,
  clearChosenCliPath,
  probeVersion,
  spawnKimi,
  windowsSystemExe,
  isPidAlive,
  killTree,
  detectKimi,
};
