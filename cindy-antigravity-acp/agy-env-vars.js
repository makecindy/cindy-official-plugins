'use strict';

/**
 * User-configured environment variables for every agy process this plugin starts.
 *
 * Only a fixed set of non-sensitive runtime settings is accepted (proxy, certificates, Go runtime
 * switches), and proxy URLs must not carry credentials: the plugin has no secure channel to hand
 * secrets to the engine process, so none are stored. The settings page edits them as dotenv-style
 * text (one KEY=VALUE per line, `#` comments, blank lines ignored). They are stored as JSON next to
 * the custom-path config, in `<config dir>/env.json`, readable only by the user (0600). childEnv()
 * in resolve-agy.js merges them into the inherited environment before applying the values the
 * plugin itself must control (PATH, host model routing, isolated accounts).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ENV_FILE_NAME = 'env.json';
const MAX_ENV_FILE_BYTES = 64 * 1024;
const MAX_NAME_LENGTH = 128;
const MAX_VALUE_LENGTH = 4096;
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The only names users can set, matched case-insensitively. None of them holds a secret. */
const ALLOWED_NAMES = ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'GODEBUG', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];
const ALLOWED_NAME_SET = new Set(ALLOWED_NAMES);
/** Proxy settings that programs read in either case; Cindy itself injects lowercase ones. */
const PROXY_NAMES = new Set(['http_proxy', 'https_proxy', 'no_proxy']);
const OUTBOUND_PROXY_NAMES = new Set(['http_proxy', 'https_proxy']);
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const LOOPBACK_NO_PROXY = ['localhost', '127.0.0.1', '::1'];

/** True when a proxy value names a user or password before the host, with or without a scheme. */
function hasCredentials(value) {
  const authority = value.trim().replace(URL_SCHEME, '').split(/[/?#]/)[0];
  return authority.includes('@');
}

function stripQuotes(value) {
  const quoted = /^(["'])(.*)\1$/.exec(value);
  return quoted ? quoted[2] : value;
}

/**
 * Parses settings-page text into `{ ok: true, env }` or `{ ok: false, error, line }`, where
 * `line` is the 1-based line number of the first problem. An optional leading `export ` is
 * accepted so lines can be pasted from a shell profile. Later duplicates win, matching a shell.
 */
function parseEnvText(text) {
  if (typeof text !== 'string') return { ok: false, error: 'invalid', line: 0 };
  const env = {};
  const lines = text.split(/\r\n|\n|\r/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || line.startsWith('#')) continue;
    const body = line.startsWith('export ') ? line.slice(7).trimStart() : line;
    const eq = body.indexOf('=');
    if (eq <= 0) return { ok: false, error: 'missing-equals', line: index + 1 };
    const name = body.slice(0, eq).trim();
    const value = stripQuotes(body.slice(eq + 1).trim());
    const problem = entryProblem(name, value);
    if (problem) return { ok: false, error: problem, line: index + 1 };
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === name.toUpperCase()) delete env[key];
    }
    env[name] = value;
  }
  return { ok: true, env };
}

function entryProblem(name, value) {
  if (!NAME_PATTERN.test(name) || name.length > MAX_NAME_LENGTH) return 'invalid-name';
  if (!ALLOWED_NAME_SET.has(name.toUpperCase())) return 'unsupported-name';
  // eslint-disable-next-line no-control-regex
  if (typeof value !== 'string' || value.length > MAX_VALUE_LENGTH || /[\u0000-\u001f\u007f]/.test(value)) {
    return 'invalid-value';
  }
  if (OUTBOUND_PROXY_NAMES.has(name.toLowerCase()) && hasCredentials(value)) return 'credentials-in-url';
  return null;
}

/**
 * Renders stored variables back into the text the settings page shows. A value that parsing would
 * change (surrounding whitespace or quotes) is wrapped in double quotes so saving again keeps it.
 */
function formatEnvText(env) {
  return Object.entries(env || {}).map(([name, value]) => name + '=' + formatValue(value)).join('\n');
}

function formatValue(value) {
  return value.trim() === value && stripQuotes(value) === value ? value : '"' + value + '"';
}

function envFilePath(configFile) {
  return configFile ? path.join(path.dirname(configFile), ENV_FILE_NAME) : null;
}

/**
 * Reads the saved variables: `{ kind: 'none' }`, `{ kind: 'configured', env }`, or
 * `{ kind: 'invalid' }` for a file that is unreadable, too large or no longer valid.
 */
function readEnvConfig(configFile) {
  const file = envFilePath(configFile);
  if (!file) return { kind: 'none' };
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    return error && error.code === 'ENOENT' ? { kind: 'none' } : { kind: 'invalid' };
  }
  if (!stat.isFile() || stat.size > MAX_ENV_FILE_BYTES) return { kind: 'invalid' };
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { kind: 'invalid' };
  }
  if (!data || typeof data !== 'object' || !data.env || typeof data.env !== 'object' || Array.isArray(data.env)) {
    return { kind: 'invalid' };
  }
  const entries = Object.entries(data.env);
  if (entries.length > ALLOWED_NAMES.length || entries.some(([name, value]) => entryProblem(name, value))) {
    return { kind: 'invalid' };
  }
  return { kind: 'configured', env: Object.fromEntries(entries) };
}

/** The saved variables, or an empty object when none or invalid ones are saved. */
function readUserEnv(configFile) {
  const config = readEnvConfig(configFile);
  return config.kind === 'configured' ? config.env : {};
}

/**
 * Validates and atomically saves the settings-page text, or removes the file when it holds no
 * variables. Returns `{ ok: true, env }`, the parse error, `{ ok: false, error: 'too-large' }` when the
 * file would exceed what readEnvConfig() accepts, or `{ ok: false, error: 'write-failed' }`.
 */
function writeEnvText(configFile, text) {
  const parsed = parseEnvText(text);
  if (!parsed.ok) return parsed;
  const file = envFilePath(configFile);
  if (!file) return { ok: false, error: 'write-failed' };
  if (!Object.keys(parsed.env).length) {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      return { ok: false, error: 'write-failed' };
    }
    return { ok: true, env: {} };
  }
  const payload = JSON.stringify({ env: parsed.env }, null, 2) + '\n';
  if (Buffer.byteLength(payload, 'utf8') > MAX_ENV_FILE_BYTES) return { ok: false, error: 'too-large' };
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
    return { ok: true, env: parsed.env };
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore cleanup error */ }
    return { ok: false, error: 'write-failed' };
  }
}

function withLoopbackNoProxy(raw) {
  const parts = [];
  const seen = new Set();
  for (const item of String(raw || '').split(',')) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(trimmed);
  }
  if (parts.includes('*')) return '*';
  for (const host of LOOPBACK_NO_PROXY) {
    if (!seen.has(host)) {
      parts.push(host);
      seen.add(host);
    }
  }
  return parts.join(',');
}

/**
 * Copies `userEnv` into `target` in place. An inherited variable whose name differs only in case is
 * replaced, not left next to the new one: Cindy starts engines with a lowercase `https_proxy` (its own
 * bridge, which goes direct when no system proxy is set), and agy reads that one too. On macOS and
 * Linux proxy settings are written in both cases so every program sees the same value; Windows
 * names are case-insensitive, so one entry is enough there. Whenever the user sets an outbound proxy
 * or NO_PROXY, loopback hosts stay bypassed so local MCP, OAuth callbacks and host-routed loopback
 * proxies never leak through the proxy.
 */
function mergeUserEnv(target, userEnv, win) {
  let touchedProxy = false;
  for (const [name, value] of Object.entries(userEnv || {})) {
    if (entryProblem(name, value)) continue;
    const upper = name.toUpperCase();
    for (const key of Object.keys(target)) {
      if (key.toUpperCase() === upper) delete target[key];
    }
    const lower = name.toLowerCase();
    if (!win && PROXY_NAMES.has(lower)) {
      target[upper] = value;
      target[lower] = value;
    } else {
      target[name] = value;
    }
    if (OUTBOUND_PROXY_NAMES.has(lower) && value.trim()) touchedProxy = true;
    if (lower === 'no_proxy') touchedProxy = true;
  }
  if (touchedProxy) {
    const existing = [];
    for (const key of Object.keys(target)) {
      if (key.toUpperCase() === 'NO_PROXY') {
        if (target[key]) existing.push(target[key]);
        delete target[key];
      }
    }
    const merged = withLoopbackNoProxy(existing.join(','));
    target.NO_PROXY = merged;
    if (!win) target.no_proxy = merged;
  }
  return target;
}

module.exports = {
  ALLOWED_NAMES,
  ENV_FILE_NAME,
  envFilePath,
  formatEnvText,
  mergeUserEnv,
  parseEnvText,
  readEnvConfig,
  readUserEnv,
  writeEnvText,
};
