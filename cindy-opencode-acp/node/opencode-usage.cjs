'use strict';

/**
 * Third-party subscription quota reader for cindy-opencode-acp.
 *
 * Reads local OpenCode credentials read-only in milliseconds via `node:sqlite`
 * (`$XDG_DATA_HOME/opencode/opencode.db` -> `credential` table where `active = 1`),
 * with fallback to `auth.json` and common environment variables (never calling the
 * ~18s `opencode auth export` CLI).
 *
 * Queries enabled providers concurrently via `Promise.allSettled` with an independent
 * 5s timeout per provider, keeps all credentials strictly inside Node memory, and
 * normalizes results into Cindy's `GhostHarnessUsage` contract (`{ updatedAt, windows }`
 * with at most 24 windows, returning `null` when disabled or nothing succeeded).
 */

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MAX_WINDOWS = 24;
const MAX_WINDOW_MODELS = 200;
const MAX_CONFIG_BYTES = 256 * 1024;
const MAX_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_PROVIDER_TIMEOUT_MS = 5_000;
const MIN_VALID_TS = 1;
const MAX_VALID_TS = 8.64e15;

const USAGE_PROVIDER_SPECS = Object.freeze([
  {
    key: 'opencode-go',
    providerIds: ['opencode-go'],
    internal: false,
    envKeys: ['OPENCODE_GO_API_KEY', 'OPENCODE_API_KEY'],
    tokenKind: 'api',
  },
  {
    key: 'kimi-code',
    providerIds: ['kimi-code-plan-cn', 'kimi-code-plan'],
    internal: false,
    envKeys: ['KIMI_CODE_API_KEY', 'KIMI_API_KEY', 'MOONSHOT_API_KEY'],
    tokenKind: 'api',
  },
  {
    key: 'zhipu-glm',
    providerIds: ['zhipuai-coding-plan'],
    internal: false,
    envKeys: ['ZHIPU_API_KEY', 'BIGMODEL_API_KEY', 'ZAI_API_KEY'],
    tokenKind: 'api',
  },
  {
    key: 'minimax',
    providerIds: ['minimax-cn-coding-plan', 'minimax-coding-plan'],
    internal: false,
    envKeys: ['MINIMAX_API_KEY'],
    tokenKind: 'api',
  },
  {
    key: 'github-copilot',
    providerIds: ['github-copilot'],
    internal: true,
    envKeys: ['COPILOT_GITHUB_TOKEN'],
    tokenKind: 'oauth',
  },
]);

const USAGE_PROVIDER_KEYS = Object.freeze(USAGE_PROVIDER_SPECS.map((spec) => spec.key));

const DEFAULT_USAGE_SETTINGS = Object.freeze({
  enabled: true,
  providers: Object.freeze({
    'opencode-go': true,
    'kimi-code': true,
    'zhipu-glm': true,
    'minimax': true,
    'github-copilot': true,
  }),
});

function sanitizeUsageSettings(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const rawProviders = input.providers && typeof input.providers === 'object' ? input.providers : {};
  const providers = {};
  for (const key of USAGE_PROVIDER_KEYS) {
    providers[key] = rawProviders[key] !== false;
  }
  return {
    enabled: input.enabled !== false,
    providers,
  };
}

function envGet(env, name, win) {
  if (!win) return typeof env[name] === 'string' ? env[name] : undefined;
  const upper = name.toUpperCase();
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === upper && typeof env[key] === 'string') return env[key];
  }
  return undefined;
}

function homeDirOf(env, win) {
  if (win) {
    return envGet(env, 'USERPROFILE', true)
      || ((envGet(env, 'HOMEDRIVE', true) || '') + (envGet(env, 'HOMEPATH', true) || ''))
      || os.homedir();
  }
  return envGet(env, 'HOME', false) || os.homedir();
}

function usageConfigPath(options) {
  const env = (options && options.env) || process.env;
  const platform = (options && options.platform) || process.platform;
  const win = platform === 'win32';
  const explicit = (options && typeof options.usageConfigPath === 'string' && options.usageConfigPath)
    || envGet(env, 'CINDY_OPENCODE_USAGE_CONFIG', win);
  if (explicit && path.isAbsolute(explicit)) return explicit;

  const p = win ? path.win32 : path.posix;
  const home = homeDirOf(env, win);
  const configRoot = win
    ? (envGet(env, 'APPDATA', true) || envGet(env, 'XDG_CONFIG_HOME', true) || (home && p.join(home, 'AppData', 'Roaming')))
    : (envGet(env, 'XDG_CONFIG_HOME', false) || (home && p.join(home, '.config')));
  return configRoot ? p.join(configRoot, 'cindy-opencode-acp', 'usage-config.json') : null;
}

function opencodeDataDirs(options) {
  const env = (options && options.env) || process.env;
  const platform = (options && options.platform) || process.platform;
  const win = platform === 'win32';
  const explicit = options && typeof options.opencodeDataDir === 'string' && options.opencodeDataDir;
  if (explicit) return [explicit];

  const p = win ? path.win32 : path.posix;
  const home = homeDirOf(env, win);
  const dirs = [];
  const xdgData = envGet(env, 'XDG_DATA_HOME', win);
  if (xdgData) dirs.push(p.join(xdgData, 'opencode'));
  if (win) {
    const localAppData = envGet(env, 'LOCALAPPDATA', true);
    if (localAppData) dirs.push(p.join(localAppData, 'opencode'));
  }
  if (home) dirs.push(p.join(home, '.local', 'share', 'opencode'));
  return [...new Set(dirs.filter(Boolean))];
}

function sanitizeModelsByProvider(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [pid, list] of Object.entries(raw)) {
    if (typeof pid !== 'string' || !pid || pid.length > 128 || !Array.isArray(list)) continue;
    const ids = [];
    const seen = new Set();
    for (const id of list) {
      if (typeof id !== 'string' || !id || id.length > 256 || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= MAX_WINDOW_MODELS) break;
    }
    if (ids.length) out[pid] = ids;
  }
  return out;
}

function sanitizeProviderHosts(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [pid, host] of Object.entries(raw)) {
    if (typeof pid !== 'string' || !pid || pid.length > 128) continue;
    if (typeof host === 'string' && /^[a-z0-9.-]{1,253}$/i.test(host.trim())) {
      out[pid] = host.trim().toLowerCase();
    }
  }
  return out;
}

function loadUsageConfig(options) {
  const fallback = {
    settings: sanitizeUsageSettings(DEFAULT_USAGE_SETTINGS),
    modelsByProvider: {},
    providerHosts: {},
  };
  const file = usageConfigPath(options);
  if (!file) return fallback;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return fallback;
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      settings: sanitizeUsageSettings(parsed && parsed.settings),
      modelsByProvider: sanitizeModelsByProvider(parsed && parsed.modelsByProvider),
      providerHosts: sanitizeProviderHosts(parsed && parsed.providerHosts),
    };
  } catch {
    return fallback;
  }
}

function saveUsageConfig(patch, options) {
  const file = usageConfigPath(options);
  const current = loadUsageConfig(options);
  const next = {
    settings: patch && patch.settings !== undefined ? sanitizeUsageSettings(patch.settings) : current.settings,
    modelsByProvider: patch && patch.modelsByProvider !== undefined
      ? sanitizeModelsByProvider(patch.modelsByProvider)
      : current.modelsByProvider,
    providerHosts: patch && patch.providerHosts !== undefined
      ? { ...current.providerHosts, ...sanitizeProviderHosts(patch.providerHosts) }
      : current.providerHosts,
  };
  if (!file) return next;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
    try {
      fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  } catch {
    // Non-fatal: keep running with in-memory config when filesystem is read-only.
  }
  return next;
}

function extractSecretFromEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.key === 'string' && entry.key.trim()) {
    return { kind: 'api', token: entry.key.trim() };
  }
  if (typeof entry.access === 'string' && entry.access.trim()) {
    return { kind: 'oauth', token: entry.access.trim() };
  }
  if (typeof entry.token === 'string' && entry.token.trim()) {
    return { kind: entry.type === 'oauth' ? 'oauth' : 'api', token: entry.token.trim() };
  }
  if (typeof entry.refresh === 'string' && entry.refresh.trim()) {
    return { kind: 'oauth', token: entry.refresh.trim() };
  }
  return null;
}

/**
 * Read local OpenCode credentials without ever exposing secrets outside this module.
 * Order per integration_id: SQLite `opencode.db` (`active = 1`) -> `auth.json` -> env vars.
 */
function readOpencodeCredentials(options) {
  const creds = new Map();
  const dataDirs = opencodeDataDirs(options);
  const sqliteMod = (options && options.sqliteModule) || (() => require('node:sqlite'));

  // 1. Read active credentials from opencode.db (SQLite, readOnly)
  for (const dir of dataDirs) {
    const dbPath = path.join(dir, 'opencode.db');
    if (!fs.existsSync(dbPath)) continue;
    let db = null;
    try {
      const { DatabaseSync } = sqliteMod();
      db = new DatabaseSync(dbPath, { readOnly: true });
      const rows = db
        .prepare('SELECT integration_id, value FROM credential WHERE active = 1 ORDER BY time_updated DESC, id ASC')
        .all();
      for (const row of rows) {
        const pid = typeof row?.integration_id === 'string' ? row.integration_id.trim() : '';
        if (!pid || creds.has(pid) || typeof row.value !== 'string') continue;
        let parsed;
        try {
          parsed = JSON.parse(row.value);
        } catch {
          continue;
        }
        const extracted = extractSecretFromEntry(parsed);
        if (extracted) creds.set(pid, { ...extracted, source: 'sqlite', providerId: pid });
      }
      if (creds.size > 0) break;
    } catch {
      // Missing table, locked DB, or unavailable sqlite: fall through cleanly.
    } finally {
      if (db) {
        try { db.close(); } catch { /* ignore */ }
      }
    }
  }

  // 2. Fallback to auth.json for any provider not found in opencode.db
  for (const dir of dataDirs) {
    const authPath = path.join(dir, 'auth.json');
    try {
      const stat = fs.statSync(authPath);
      if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) continue;
      const parsed = JSON.parse(fs.readFileSync(authPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      for (const [pid, value] of Object.entries(parsed)) {
        if (!pid || creds.has(pid)) continue;
        const extracted = extractSecretFromEntry(value);
        if (extracted) creds.set(pid, { ...extracted, source: 'auth.json', providerId: pid });
      }
    } catch {
      // Missing or malformed auth.json
    }
  }

  // 3. Fallback to standard environment variables
  const env = (options && options.env) || process.env;
  const win = ((options && options.platform) || process.platform) === 'win32';
  for (const spec of USAGE_PROVIDER_SPECS) {
    const alreadyHas = spec.providerIds.some((pid) => creds.has(pid));
    if (alreadyHas) continue;
    for (const envName of spec.envKeys) {
      const val = envGet(env, envName, win);
      if (typeof val === 'string' && val.trim()) {
        const pid = spec.providerIds[0];
        creds.set(pid, { kind: spec.tokenKind, token: val.trim(), source: 'env', providerId: pid });
        break;
      }
    }
  }

  return creds;
}

function clampPercent(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const clamped = Math.min(100, Math.max(0, value));
  return Math.round(clamped * 100) / 100;
}

function parseTimestampMs(raw) {
  let ms;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    ms = raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  } else if (typeof raw === 'string' && raw.trim()) {
    const trimmed = raw.trim();
    if (/^\d{9,16}$/.test(trimmed)) {
      const num = Number(trimmed);
      ms = num < 1e12 ? Math.round(num * 1000) : Math.round(num);
    } else {
      const parsed = Date.parse(trimmed);
      if (Number.isFinite(parsed) && parsed > 0) ms = Math.round(parsed);
    }
  }
  return typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= MIN_VALID_TS && ms <= MAX_VALID_TS
    ? ms
    : undefined;
}

function buildWindow(label, remainingPercent, windowMinutes, resetsAt, models) {
  if (typeof remainingPercent !== 'number' || !Number.isFinite(remainingPercent)) return null;
  const out = {
    label,
    remainingPercent: clampPercent(remainingPercent),
  };
  if (Number.isSafeInteger(resetsAt) && resetsAt > 0) out.resetsAt = resetsAt;
  if (Number.isSafeInteger(windowMinutes) && windowMinutes >= 1 && windowMinutes <= 527_040) {
    out.windowMinutes = windowMinutes;
  }
  if (Array.isArray(models) && models.length > 0) out.models = models;
  return out;
}

function parseOpencodeGoUsage(json, models) {
  const usage = json && typeof json === 'object' ? (json.usage || json) : null;
  if (!usage || typeof usage !== 'object') return { ok: false, error: 'parse-error' };
  const windows = [];
  if (usage.rolling && typeof usage.rolling.percent === 'number' && Number.isFinite(usage.rolling.percent)) {
    const win = buildWindow(
      'OpenCode Go · 5h',
      100 - usage.rolling.percent,
      300,
      parseTimestampMs(usage.rolling.resetsAt),
      models,
    );
    if (win) windows.push(win);
  }
  if (usage.weekly && typeof usage.weekly.percent === 'number' && Number.isFinite(usage.weekly.percent)) {
    const win = buildWindow(
      'OpenCode Go · weekly',
      100 - usage.weekly.percent,
      10080,
      parseTimestampMs(usage.weekly.resetsAt),
      models,
    );
    if (win) windows.push(win);
  } else if (usage.monthly && typeof usage.monthly.percent === 'number' && Number.isFinite(usage.monthly.percent)) {
    const win = buildWindow(
      'OpenCode Go · monthly',
      100 - usage.monthly.percent,
      43200,
      parseTimestampMs(usage.monthly.resetsAt),
      models,
    );
    if (win) windows.push(win);
  }
  return windows.length ? { ok: true, windows } : { ok: false, error: 'parse-error' };
}

function remainingFromDetail(detail) {
  if (!detail || typeof detail !== 'object') return undefined;
  const limit = Number(detail.limit);
  const remaining = Number(detail.remaining);
  const used = Number(detail.used);
  if (Number.isFinite(limit) && limit > 0) {
    if (Number.isFinite(remaining)) return (remaining / limit) * 100;
    if (Number.isFinite(used)) return ((limit - used) / limit) * 100;
  }
  if (typeof detail.used_ratio === 'number' && Number.isFinite(detail.used_ratio)) {
    return (1 - detail.used_ratio) * 100;
  }
  return undefined;
}

function parseKimiUsage(json, models) {
  if (!json || typeof json !== 'object') return { ok: false, error: 'parse-error' };
  const windows = [];

  // 1. 5h rolling window (`usages.limit_5h.used_ratio` preferred, else `limits[]`)
  const limit5h = json.usages && json.usages.limit_5h;
  let rem5h;
  let reset5h;
  if (limit5h && typeof limit5h.used_ratio === 'number' && Number.isFinite(limit5h.used_ratio)) {
    rem5h = (1 - limit5h.used_ratio) * 100;
    reset5h = parseTimestampMs(limit5h.reset_time || limit5h.resetTime);
  }
  if (rem5h === undefined && Array.isArray(json.limits) && json.limits.length > 0) {
    const match5h = json.limits.find((item) => item && item.window && Number(item.window.duration) === 300) || json.limits[0];
    if (match5h && match5h.detail) {
      rem5h = remainingFromDetail(match5h.detail);
      reset5h = parseTimestampMs(match5h.detail.resetTime || match5h.detail.reset_time);
    }
  }
  if (rem5h !== undefined) {
    const win = buildWindow('Kimi · 5h', rem5h, 300, reset5h, models);
    if (win) windows.push(win);
  }

  // 2. Weekly quota window (`usages.limit_7d.used_ratio` preferred, else top-level `usage`)
  const limit7d = json.usages && json.usages.limit_7d;
  let remWeekly;
  let resetWeekly;
  if (limit7d && typeof limit7d.used_ratio === 'number' && Number.isFinite(limit7d.used_ratio)) {
    remWeekly = (1 - limit7d.used_ratio) * 100;
    resetWeekly = parseTimestampMs(limit7d.reset_time || limit7d.resetTime);
  }
  if (remWeekly === undefined && json.usage && typeof json.usage === 'object') {
    remWeekly = remainingFromDetail(json.usage);
    resetWeekly = parseTimestampMs(json.usage.resetTime || json.usage.reset_time);
  }
  if (remWeekly !== undefined) {
    const win = buildWindow('Kimi · weekly', remWeekly, 10080, resetWeekly, models);
    if (win) windows.push(win);
  }

  return windows.length ? { ok: true, windows } : { ok: false, error: 'parse-error' };
}

function parseZhipuUsage(json, models) {
  if (!json || typeof json !== 'object') return { ok: false, error: 'parse-error' };
  if (json.success === false || (typeof json.code === 'number' && json.code !== 200 && json.code !== 0)) {
    return { ok: false, error: 'api-error' };
  }
  const limits = json.data && Array.isArray(json.data.limits) ? json.data.limits : null;
  if (!limits) return { ok: false, error: 'parse-error' };

  const tokenLimits = limits.filter((item) => item && item.type === 'TOKENS_LIMIT' && typeof item.percentage === 'number' && Number.isFinite(item.percentage));
  const windows = [];

  const fiveHour = tokenLimits.find((item) => item.unit === 3 && item.number === 5);
  if (fiveHour) {
    const win = buildWindow('Zhipu GLM · 5h', 100 - fiveHour.percentage, 300, parseTimestampMs(fiveHour.nextResetTime), models);
    if (win) windows.push(win);
  }

  const weekly = tokenLimits.find((item) => item.unit === 6 && item.number === 1);
  if (weekly) {
    const win = buildWindow('Zhipu GLM · weekly', 100 - weekly.percentage, 10080, parseTimestampMs(weekly.nextResetTime), models);
    if (win) windows.push(win);
  }

  if (windows.length === 0) {
    for (const item of tokenLimits.slice(0, 2)) {
      const mins = item.unit === 3 && Number.isSafeInteger(item.number) ? item.number * 60 : item.unit === 6 ? 10080 : undefined;
      const period = mins === 10080 ? 'weekly' : mins ? `${Math.round(mins / 60)}h` : 'quota';
      const win = buildWindow(`Zhipu GLM · ${period}`, 100 - item.percentage, mins, parseTimestampMs(item.nextResetTime), models);
      if (win) windows.push(win);
    }
  }

  return windows.length ? { ok: true, windows } : { ok: false, error: 'parse-error' };
}

function pickMinimaxEntry(entries) {
  const valid = entries.filter((item) => item && typeof item === 'object' && typeof item.current_interval_remaining_percent === 'number');
  if (valid.length === 0) return null;
  const general = valid.find((item) => typeof item.model_name === 'string' && /general/i.test(item.model_name));
  if (general) return general;

  // Aggregate tightest interval + weekly entries cleanly without letting unrelated 0-quota media rows mask if text exists.
  let bestInterval = valid[0];
  let bestWeekly = null;
  for (const item of valid) {
    if (item.current_interval_remaining_percent < bestInterval.current_interval_remaining_percent) {
      bestInterval = item;
    }
    if (typeof item.current_weekly_remaining_percent === 'number' && Number.isFinite(item.current_weekly_remaining_percent)) {
      if (!bestWeekly || item.current_weekly_remaining_percent < bestWeekly.current_weekly_remaining_percent) {
        bestWeekly = item;
      }
    }
  }
  return {
    current_interval_remaining_percent: bestInterval.current_interval_remaining_percent,
    end_time: bestInterval.end_time,
    remains_time: bestInterval.remains_time,
    ...(bestWeekly ? {
      current_weekly_remaining_percent: bestWeekly.current_weekly_remaining_percent,
      weekly_end_time: bestWeekly.weekly_end_time,
      weekly_remains_time: bestWeekly.weekly_remains_time,
    } : {}),
  };
}

function parseMinimaxUsage(json, models, nowMs) {
  if (!json || typeof json !== 'object') return { ok: false, error: 'parse-error' };
  if (!json.base_resp || typeof json.base_resp !== 'object' || json.base_resp.status_code !== 0) {
    return { ok: false, error: 'api-error' };
  }
  const remains = Array.isArray(json.model_remains) ? json.model_remains : null;
  if (!remains || remains.length === 0) return { ok: false, error: 'parse-error' };

  const entry = pickMinimaxEntry(remains);
  if (!entry) return { ok: false, error: 'parse-error' };

  const now = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  const windows = [];

  if (typeof entry.current_interval_remaining_percent === 'number' && Number.isFinite(entry.current_interval_remaining_percent)) {
    const reset5h = parseTimestampMs(entry.end_time)
      || (typeof entry.remains_time === 'number' && Number.isFinite(entry.remains_time) && entry.remains_time > 0
        ? Math.round(now + entry.remains_time)
        : undefined);
    const win = buildWindow('MiniMax · 5h', entry.current_interval_remaining_percent, 300, reset5h, models);
    if (win) windows.push(win);
  }

  if (typeof entry.current_weekly_remaining_percent === 'number' && Number.isFinite(entry.current_weekly_remaining_percent)) {
    const resetWeekly = parseTimestampMs(entry.weekly_end_time)
      || (typeof entry.weekly_remains_time === 'number' && Number.isFinite(entry.weekly_remains_time) && entry.weekly_remains_time > 0
        ? Math.round(now + entry.weekly_remains_time)
        : undefined);
    const win = buildWindow('MiniMax · weekly', entry.current_weekly_remaining_percent, 10080, resetWeekly, models);
    if (win) windows.push(win);
  }

  return windows.length ? { ok: true, windows } : { ok: false, error: 'parse-error' };
}

function parseCopilotUsage(json, models) {
  if (!json || typeof json !== 'object') return { ok: false, error: 'parse-error' };
  const snaps = json.quota_snapshots;
  if (!snaps || typeof snaps !== 'object') return { ok: false, error: 'parse-error' };
  const resetsAt = parseTimestampMs(json.quota_reset_date_utc || json.quota_reset_date);

  const premium = snaps.premium_interactions;
  if (premium && typeof premium === 'object' && premium.unlimited !== true && typeof premium.percent_remaining === 'number' && Number.isFinite(premium.percent_remaining)) {
    const win = buildWindow('Copilot · monthly', premium.percent_remaining, 43200, resetsAt, models);
    return win ? { ok: true, windows: [win] } : { ok: false, error: 'parse-error' };
  }

  const chat = snaps.chat && typeof snaps.chat === 'object' ? snaps.chat : null;
  const completions = snaps.completions && typeof snaps.completions === 'object' ? snaps.completions : null;
  const fallbackSnap = chat || completions || premium;
  if (fallbackSnap && typeof fallbackSnap === 'object') {
    const pct = fallbackSnap.unlimited === true ? 100 : fallbackSnap.percent_remaining;
    if (typeof pct === 'number' && Number.isFinite(pct)) {
      const win = buildWindow('Copilot · monthly', pct, 43200, resetsAt, models);
      return win ? { ok: true, windows: [win] } : { ok: false, error: 'parse-error' };
    }
  }
  return { ok: false, error: 'parse-error' };
}

async function readLimitedJson(response) {
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
    return { error: 'parse-error' };
  }
  try {
    return { json: JSON.parse(text) };
  } catch {
    return { error: 'parse-error' };
  }
}

async function fetchJsonWithFallback(urls, headers, fetchFn, timeoutMs, parseFn) {
  const start = Date.now();
  let lastError = { error: 'network-error' };
  for (let i = 0; i < urls.length; i += 1) {
    const remaining = timeoutMs - (Date.now() - start);
    if (remaining <= 0) return { ok: false, error: 'timeout' };
    let response;
    try {
      response = await fetchFn(urls[i], {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(remaining),
      });
    } catch (error) {
      const name = error && error.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        return { ok: false, error: 'timeout' };
      }
      lastError = { error: 'network-error' };
      continue;
    }

    if (response.status === 401) return { ok: false, error: 'http-401', httpStatus: 401 };
    if (response.status === 403) return { ok: false, error: 'http-403', httpStatus: 403 };
    if (!response.ok) {
      lastError = { error: 'http-error', httpStatus: response.status };
      continue;
    }

    const body = await readLimitedJson(response);
    if (body.error) {
      lastError = { error: body.error };
      continue;
    }
    const parsed = parseFn(body.json);
    if (parsed.ok) return parsed;
    lastError = { error: parsed.error || 'parse-error' };
    if (parsed.error === 'api-error' && urls.length > 1 && i === 0) {
      continue;
    }
    if (parsed.error === 'api-error') break;
  }
  return { ok: false, ...lastError };
}

function modelsForSpec(spec, modelsByProvider) {
  const ids = [];
  const seen = new Set();
  for (const pid of spec.providerIds) {
    const list = modelsByProvider[pid];
    if (!Array.isArray(list)) continue;
    for (const id of list) {
      if (typeof id !== 'string' || !id || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
      if (ids.length >= MAX_WINDOW_MODELS) return ids;
    }
  }
  return ids;
}

function hostForSpec(spec, providerHosts) {
  for (const pid of spec.providerIds) {
    if (providerHosts[pid]) return providerHosts[pid];
  }
  return '';
}

function pickCredentialForSpec(spec, creds) {
  for (const pid of spec.providerIds) {
    if (creds.has(pid)) return creds.get(pid);
  }
  return null;
}

function endpointsForSpec(spec, cred, host) {
  if (spec.key === 'opencode-go') {
    return ['https://opencode.ai/inference/go/v1/usage', 'https://opencode.ai/zen/go/v1/usage'];
  }
  if (spec.key === 'kimi-code') {
    const isGlobal = host.includes('kimi.ai') || (!host && cred.providerId === 'kimi-code-plan');
    return [isGlobal ? 'https://api.kimi.ai/coding/v1/usages' : 'https://api.kimi.com/coding/v1/usages'];
  }
  if (spec.key === 'zhipu-glm') {
    const isGlobal = host.includes('z.ai');
    return [isGlobal ? 'https://api.z.ai/api/monitor/usage/quota/limit' : 'https://open.bigmodel.cn/api/monitor/usage/quota/limit'];
  }
  if (spec.key === 'minimax') {
    const isGlobal = host.includes('minimax.io') || (!host && cred.providerId === 'minimax-coding-plan');
    const origin = isGlobal ? 'https://api.minimax.io' : 'https://api.minimaxi.com';
    return [`${origin}/v1/token_plan/remains`, `${origin}/v1/api/openplatform/coding_plan/remains`];
  }
  if (spec.key === 'github-copilot') {
    return ['https://api.github.com/copilot_internal/user'];
  }
  return [];
}

function headersForSpec(spec, cred) {
  if (spec.key === 'github-copilot') {
    return {
      Authorization: `token ${cred.token}`,
      'Editor-Version': 'vscode/1.99.0',
      'User-Agent': 'GitHubCopilotChat/0.26.0',
      Accept: 'application/json',
    };
  }
  return {
    Authorization: `Bearer ${cred.token}`,
    Accept: 'application/json',
  };
}

function parseForSpec(spec, json, models, nowMs) {
  switch (spec.key) {
    case 'opencode-go':
      return parseOpencodeGoUsage(json, models);
    case 'kimi-code':
      return parseKimiUsage(json, models);
    case 'zhipu-glm':
      return parseZhipuUsage(json, models);
    case 'minimax':
      return parseMinimaxUsage(json, models, nowMs);
    case 'github-copilot':
      return parseCopilotUsage(json, models);
    default:
      return { ok: false, error: 'parse-error' };
  }
}

function sanitizeStatusEntry(spec, outcome) {
  const entry = {
    id: spec.key,
    internal: spec.internal,
    status: outcome.ok ? 'ok' : (outcome.error || 'network-error'),
    windows: outcome.ok
      ? outcome.windows.map((w) => ({
        label: w.label,
        remainingPercent: w.remainingPercent,
        ...(w.resetsAt !== undefined ? { resetsAt: w.resetsAt } : {}),
        ...(w.windowMinutes !== undefined ? { windowMinutes: w.windowMinutes } : {}),
      }))
      : [],
  };
  if (!outcome.ok && typeof outcome.httpStatus === 'number') entry.httpStatus = outcome.httpStatus;
  return entry;
}

/**
 * Concurrently query enabled, credentialed subscription providers.
 * Never returns or logs credentials; tolerates individual timeouts/errors without
 * affecting other providers.
 */
async function readUsageReport(options = {}) {
  const nowFn = typeof options.now === 'function' ? options.now : Date.now;
  const updatedAt = Math.round(nowFn());
  const storedConfig = loadUsageConfig(options);
  const settings = options.settings ? sanitizeUsageSettings(options.settings) : storedConfig.settings;
  const modelsByProvider = options.modelsByProvider
    ? sanitizeModelsByProvider(options.modelsByProvider)
    : storedConfig.modelsByProvider;
  const providerHosts = options.providerHosts
    ? { ...storedConfig.providerHosts, ...sanitizeProviderHosts(options.providerHosts) }
    : storedConfig.providerHosts;

  if (!settings.enabled) {
    return {
      updatedAt,
      settings,
      usage: null,
      statuses: USAGE_PROVIDER_SPECS.map((spec) => sanitizeStatusEntry(spec, { ok: false, error: 'disabled' })),
    };
  }

  const creds = options.credentials instanceof Map ? options.credentials : readOpencodeCredentials(options);
  const fetchFn = typeof options.fetchImpl === 'function' ? options.fetchImpl : fetch;
  const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : DEFAULT_PROVIDER_TIMEOUT_MS;

  const settled = await Promise.allSettled(
    USAGE_PROVIDER_SPECS.map(async (spec) => {
      if (!settings.providers[spec.key]) {
        return { spec, outcome: { ok: false, error: 'disabled' } };
      }
      const cred = pickCredentialForSpec(spec, creds);
      if (!cred) {
        return { spec, outcome: { ok: false, error: 'no-credential' } };
      }
      const models = modelsForSpec(spec, modelsByProvider);
      const host = hostForSpec(spec, providerHosts);
      const urls = endpointsForSpec(spec, cred, host);
      const headers = headersForSpec(spec, cred);
      const outcome = await fetchJsonWithFallback(
        urls,
        headers,
        fetchFn,
        timeoutMs,
        (json) => parseForSpec(spec, json, models, nowFn()),
      );
      return { spec, outcome };
    }),
  );

  const windows = [];
  const statuses = [];
  for (let i = 0; i < settled.length; i += 1) {
    const item = settled[i];
    const spec = USAGE_PROVIDER_SPECS[i];
    const outcome = item.status === 'fulfilled' ? item.value.outcome : { ok: false, error: 'network-error' };
    statuses.push(sanitizeStatusEntry(spec, outcome));
    if (outcome.ok && Array.isArray(outcome.windows)) {
      windows.push(...outcome.windows);
    }
  }
  const cappedWindows = capWindows(windows);

  return {
    updatedAt,
    settings,
    usage: cappedWindows.length ? { updatedAt, windows: cappedWindows } : null,
    statuses,
  };
}

function capWindows(windows) {
  return Array.isArray(windows) ? windows.slice(0, MAX_WINDOWS) : [];
}

async function readUsage(options) {
  const report = await readUsageReport(options);
  return report.usage;
}

module.exports = {
  DEFAULT_PROVIDER_TIMEOUT_MS,
  DEFAULT_USAGE_SETTINGS,
  MAX_WINDOWS,
  MAX_WINDOW_MODELS,
  USAGE_PROVIDER_KEYS,
  USAGE_PROVIDER_SPECS,
  capWindows,
  loadUsageConfig,
  parseCopilotUsage,
  parseKimiUsage,
  parseMinimaxUsage,
  parseOpencodeGoUsage,
  parseZhipuUsage,
  readOpencodeCredentials,
  readUsage,
  readUsageReport,
  sanitizeUsageSettings,
  saveUsageConfig,
  usageConfigPath,
};
