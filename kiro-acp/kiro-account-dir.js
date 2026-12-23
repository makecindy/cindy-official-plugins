'use strict';

/**
 * Isolated per-account directory layout for Kiro accounts managed by Cindy.
 *
 * When Cindy runs a task or account operation for an added account, it passes
 * `--cindy-account-dir <dir>` to `kiro-acp.js` (or `accountDir` to worker methods).
 * Verified against kiro-cli 3.11.1 on macOS: changing HOME moves Kiro's SQLite store
 * (`data.sqlite3`, holding `auth_kv`, `conversations`, `conversations_v2`, `history`,
 * and `state`), while `KIRO_HOME` moves settings/agents/themes and `KIRO_DAEMON_DIR`
 * moves daemon sockets. We also redirect `KIRO_DATA_DIR`, XDG directories (Linux),
 * and `USERPROFILE`/`APPDATA`/`LOCALAPPDATA` (Windows), and strip ambient
 * `KIRO_API_KEY` / `KIRO_TEST_DB_PATH` so nothing leaks from or falls back to the
 * host's default login.
 *
 * The default login (no `accountDir`) keeps kiro-cli's standard paths untouched.
 *
 * This module never opens or reads kiro-cli's credential files. Isolation checks
 * use directory metadata (`readdirSync` + `lstatSync`) and `kiro-cli whoami` only.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ACCOUNT_DIR_ARG = '--cindy-account-dir';
/** Account directory was missing, invalid, or unverified; never falls back to default login. */
const ACCOUNT_DIR_EXIT_CODE = 77;
const ISOLATION_UNVERIFIED_FILE_NAME = 'cindy-isolation-unverified';
const CINDY_STORE_DIR_NAME = 'cindy-kiro';

const MAX_DIR_LENGTH = 1024;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
const NON_STORE_NAMES = new Set([
  'cli.json',
  'cli.json.lock',
  'telemetry-export-drops.lock',
  '.ds_store',
  'thumbs.db',
  'desktop.ini',
]);
const IGNORED_SUBDIRS = new Set([
  CINDY_STORE_DIR_NAME,
  'daemon',
  'xdg-cache',
  'run-receipts',
]);

function isWinPlatform(options) {
  return (options && options.platform) === 'win32' || (!options?.platform && process.platform === 'win32');
}

function pathLib(options) {
  return isWinPlatform(options) ? path.win32 : path.posix;
}

/**
 * Parses `--cindy-account-dir <path>` from an entry's `process.argv`.
 * @returns {{ present: false } | { present: true, accountDir: string } | { present: true, error: string }}
 */
function parseAccountDirArg(argv) {
  const args = Array.isArray(argv) ? argv.slice(2) : [];
  let found;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== ACCOUNT_DIR_ARG) continue;
    if (found !== undefined) {
      return { present: true, error: `${ACCOUNT_DIR_ARG} was passed more than once` };
    }
    const next = args[index + 1];
    if (typeof next !== 'string' || !next.trim()) {
      return { present: true, error: `${ACCOUNT_DIR_ARG} requires an absolute directory path` };
    }
    found = next;
    index += 1;
  }
  return found === undefined ? { present: false } : { present: true, accountDir: found };
}

/**
 * Validates an account directory Cindy provided. Returns null when usable, or a short reason.
 */
function accountDirProblem(dir, options) {
  if (typeof dir !== 'string' || !dir.trim()) return 'account directory path is empty';
  if (dir.length > MAX_DIR_LENGTH || CONTROL_CHARS.test(dir)) return 'account directory path is invalid';
  const p = pathLib(options);
  if (!p.isAbsolute(dir)) return 'account directory must be an absolute path';
  if (options && options.skipFsCheck) return null;
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch (error) {
    return `account directory is not accessible (${error && error.code ? error.code : 'stat failed'})`;
  }
  if (!stat.isDirectory()) return 'account directory path is not a directory';
  try {
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
  } catch (error) {
    return `account directory is not readable and writable (${error && error.code ? error.code : 'access denied'})`;
  }
  return null;
}

function kiroHomeOf(accountDir, options) {
  return pathLib(options).join(accountDir, '.kiro');
}

function kiroDataDirOf(accountDir, options) {
  return pathLib(options).join(accountDir, 'kiro-data');
}

function daemonDirOf(accountDir, options) {
  return pathLib(options).join(accountDir, 'daemon');
}

function cindyStoreDirOf(accountDir, options) {
  return pathLib(options).join(accountDir, CINDY_STORE_DIR_NAME);
}

function xdgDirOf(accountDir, name, options) {
  return pathLib(options).join(accountDir, name);
}

function envValueOf(env, name, options) {
  if (!env || typeof env !== 'object') return '';
  if (isWinPlatform(options)) {
    const upper = name.toUpperCase();
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === upper && typeof env[key] === 'string') return env[key];
    }
    return '';
  }
  return typeof env[name] === 'string' ? env[name] : '';
}

/**
 * Resolves kiro-cli's per-user auth/data store directory from an environment shape.
 * Used by guest workspaces to locate and seed an auth-only credential store into an isolated HOME.
 */
function kiroAuthDataDirForEnv(env, options) {
  const source = env && typeof env === 'object' ? env : process.env;
  const win = isWinPlatform(options);
  const p = pathLib(options);
  const platform = options && options.platform ? options.platform : process.platform;
  const homeDir = envValueOf(source, win ? 'USERPROFILE' : 'HOME', options)
    || envValueOf(source, 'HOME', options)
    || os.homedir();
  if (!homeDir) return null;
  if (win) {
    const localAppData = envValueOf(source, 'LOCALAPPDATA', options) || p.join(homeDir, 'AppData', 'Local');
    return p.join(localAppData, 'kiro-cli');
  }
  if (platform === 'darwin') {
    return p.join(homeDir, 'Library', 'Application Support', 'kiro-cli');
  }
  const dataDir = envValueOf(source, 'XDG_DATA_HOME', options) || p.join(homeDir, '.local', 'share');
  return p.join(dataDir, 'kiro-cli');
}

function isolationUnverifiedFileOf(accountDir, options) {
  return pathLib(options).join(accountDir, ISOLATION_UNVERIFIED_FILE_NAME);
}

function ensureAccountSubdirs(accountDir, options) {
  const p = pathLib(options);
  const dirs = [
    kiroHomeOf(accountDir, options),
    kiroDataDirOf(accountDir, options),
    daemonDirOf(accountDir, options),
    cindyStoreDirOf(accountDir, options),
    xdgDirOf(accountDir, 'xdg-data', options),
    xdgDirOf(accountDir, 'xdg-config', options),
    xdgDirOf(accountDir, 'xdg-state', options),
    xdgDirOf(accountDir, 'xdg-cache', options),
  ];
  if (isWinPlatform(options)) {
    dirs.push(
      p.join(accountDir, 'AppData', 'Roaming'),
      p.join(accountDir, 'AppData', 'Local'),
    );
  }
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

/**
 * Builds a child environment isolated to `accountDir`.
 * Removes ambient credential overrides (`KIRO_API_KEY`, `KIRO_TEST_DB_PATH`) so
 * the child cannot authenticate against or write into the host's default store.
 */
function buildAccountEnv(accountDir, baseEnv, options) {
  const env = { ...(baseEnv || process.env) };
  const win = isWinPlatform(options);
  const p = pathLib(options);

  const deleteCaseInsensitive = (name) => {
    if (!win) {
      delete env[name];
      return;
    }
    const upper = name.toUpperCase();
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === upper) delete env[key];
    }
  };

  deleteCaseInsensitive('KIRO_API_KEY');
  deleteCaseInsensitive('KIRO_TEST_DB_PATH');

  env.HOME = accountDir;
  env.KIRO_HOME = kiroHomeOf(accountDir, options);
  env.KIRO_DATA_DIR = kiroDataDirOf(accountDir, options);
  env.KIRO_DAEMON_DIR = daemonDirOf(accountDir, options);
  env.XDG_DATA_HOME = xdgDirOf(accountDir, 'xdg-data', options);
  env.XDG_CONFIG_HOME = xdgDirOf(accountDir, 'xdg-config', options);
  env.XDG_STATE_HOME = xdgDirOf(accountDir, 'xdg-state', options);
  env.XDG_CACHE_HOME = xdgDirOf(accountDir, 'xdg-cache', options);

  if (win) {
    deleteCaseInsensitive('HOMEDRIVE');
    deleteCaseInsensitive('HOMEPATH');
    deleteCaseInsensitive('USERPROFILE');
    deleteCaseInsensitive('APPDATA');
    deleteCaseInsensitive('LOCALAPPDATA');
    env.USERPROFILE = accountDir;
    env.APPDATA = p.join(accountDir, 'AppData', 'Roaming');
    env.LOCALAPPDATA = p.join(accountDir, 'AppData', 'Local');
  }

  return env;
}

/** Whether the last sign-in left isolation unproven. Any doubt counts as unproven. */
function isIsolationUnverified(accountDir, options) {
  try {
    fs.lstatSync(isolationUnverifiedFileOf(accountDir, options));
    return true;
  } catch (error) {
    return !(error && error.code === 'ENOENT');
  }
}

function markIsolationUnverified(accountDir, options) {
  fs.writeFileSync(
    isolationUnverifiedFileOf(accountDir, options),
    `${new Date().toISOString()}\n`,
    { mode: 0o600 },
  );
}

function clearIsolationUnverified(accountDir, options) {
  fs.rmSync(isolationUnverifiedFileOf(accountDir, options), { force: true });
}

function isIgnoredStoreName(name) {
  const lower = name.toLowerCase();
  return NON_STORE_NAMES.has(lower)
    || lower.endsWith('.log')
    || lower.endsWith('.lock')
    || lower.startsWith('cindy-');
}

/**
 * Metadata-only recursive snapshot (`readdirSync` + `lstatSync`, never reading file contents)
 * of non-empty regular files inside `accountDir` where kiro-cli stores isolated account state
 * (`data.sqlite3`, WAL files, auth files, etc.).
 */
function snapshotIsolatedStoreFiles(accountDir, options) {
  const files = new Map();
  const p = pathLib(options);
  const walk = (dir, rel, depth) => {
    if (depth > 6) return;
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (isIgnoredStoreName(name)) continue;
      const full = p.join(dir, name);
      const nextRel = rel ? `${rel}/${name}` : name;
      let stat;
      try {
        stat = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (IGNORED_SUBDIRS.has(name.toLowerCase())) continue;
        walk(full, nextRel, depth + 1);
      } else if (stat.isFile() && stat.size > 0) {
        files.set(nextRel, { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, ino: stat.ino });
      }
    }
  };
  walk(accountDir, '', 0);
  return files;
}

function hasIsolatedStoreFile(accountDir, options) {
  return snapshotIsolatedStoreFiles(accountDir, options).size > 0;
}

function hasVerifiedIsolatedSignIn(accountDir, options) {
  return hasIsolatedStoreFile(accountDir, options) && !isIsolationUnverified(accountDir, options);
}

function hasUpdatedIsolatedStoreFile(before, after) {
  for (const [name, stat] of after.entries()) {
    const prev = before.get(name);
    if (!prev || prev.size !== stat.size || prev.mtimeMs !== stat.mtimeMs
      || prev.ctimeMs !== stat.ctimeMs || prev.ino !== stat.ino) {
      return true;
    }
  }
  return false;
}

module.exports = {
  ACCOUNT_DIR_ARG,
  ACCOUNT_DIR_EXIT_CODE,
  CINDY_STORE_DIR_NAME,
  ISOLATION_UNVERIFIED_FILE_NAME,
  accountDirProblem,
  buildAccountEnv,
  cindyStoreDirOf,
  clearIsolationUnverified,
  daemonDirOf,
  ensureAccountSubdirs,
  hasIsolatedStoreFile,
  hasUpdatedIsolatedStoreFile,
  hasVerifiedIsolatedSignIn,
  isIsolationUnverified,
  kiroAuthDataDirForEnv,
  kiroDataDirOf,
  kiroHomeOf,
  markIsolationUnverified,
  parseAccountDirArg,
  snapshotIsolatedStoreFiles,
};
