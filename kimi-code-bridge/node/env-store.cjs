'use strict';

/**
 * Validated proxy/network environment variable store for kimi-code-bridge (v0.3.1).
 *
 * Security invariants:
 *  - Separate file (`kimi-code-bridge-env.json`) with monotonic revision (`rev`).
 *  - Strict allowlist matching official Cindy ACP plugins; rejects PATH, HOME,
 *    KIMI_*, CINDY_*, NODE_OPTIONS, LD_*, DYLD_*, etc.
 *  - Strictly parses proxy URLs (rejects malformed URLs, bad ports, and any
 *    embedded userinfo credentials — never falls back to ok:true).
 *  - Never echoes raw corrupted file text back to the UI/BroadcastChannel.
 */

const fs = require('node:fs');
const path = require('node:path');
const { configFilePath } = require('./resolve-kimi.cjs');

const ENV_FILE_NAME = 'kimi-code-bridge-env.json';
const MAX_ENV_BYTES = 64 * 1024;
const MAX_VALUE_LEN = 4096;

const ALLOWED_ENV_NAMES = Object.freeze([
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
]);

const ALLOWED_SET = new Set(ALLOWED_ENV_NAMES);
const PROXY_URL_NAMES = new Set(['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY']);
const VALID_PROXY_SCHEMES = new Set(['http:', 'https:', 'socks:', 'socks4:', 'socks4a:', 'socks5:', 'socks5h:']);
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const VALID_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function envFilePath(env, platform) {
  return path.join(path.dirname(configFilePath(env, platform)), ENV_FILE_NAME);
}

function unquote(val) {
  const s = val.trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    return s.slice(1, -1);
  }
  return s;
}

function validateProxyUrl(rawVal) {
  const val = rawVal.trim();
  if (!val) return { ok: true };
  if (/\s/.test(val)) return { ok: false, error: 'invalid-value' };
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(val);
  const authorityPart = (hasScheme ? val.slice(val.indexOf('://') + 3) : val).split('/')[0] || '';
  if (authorityPart.includes('@')) {
    return { ok: false, error: 'credentials-in-url' };
  }
  const candidate = hasScheme ? val : `http://${val}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: 'invalid-value' };
  }
  if (!VALID_PROXY_SCHEMES.has(parsed.protocol.toLowerCase())) {
    return { ok: false, error: 'invalid-value' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'credentials-in-url' };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'invalid-value' };
  }
  if (parsed.port) {
    const p = Number(parsed.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      return { ok: false, error: 'invalid-value' };
    }
  }
  return { ok: true };
}

function parseEnvText(rawText) {
  const text = typeof rawText === 'string' ? rawText : '';
  if (Buffer.byteLength(text, 'utf8') > MAX_ENV_BYTES) {
    return { ok: false, error: 'too-large' };
  }
  const vars = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#')) continue;
    const body = raw.startsWith('export ') ? raw.slice(7).trim() : raw;
    const eq = body.indexOf('=');
    if (eq === -1) {
      return { ok: false, error: 'missing-equals', line: lineNo };
    }
    const name = body.slice(0, eq).trim();
    if (!VALID_NAME_RE.test(name)) {
      return { ok: false, error: 'invalid-name', line: lineNo };
    }
    const canonical = name.toUpperCase();
    if (!ALLOWED_SET.has(canonical)) {
      return { ok: false, error: 'unsupported-name', line: lineNo };
    }
    const value = unquote(body.slice(eq + 1));
    if (value.length > MAX_VALUE_LEN || CONTROL_CHARS.test(value)) {
      return { ok: false, error: 'invalid-value', line: lineNo };
    }
    if (PROXY_URL_NAMES.has(canonical)) {
      const check = validateProxyUrl(value);
      if (!check.ok) {
        return { ok: false, error: check.error, line: lineNo };
      }
    }
    if (value) {
      vars[canonical] = value;
    } else {
      delete vars[canonical];
    }
  }
  return { ok: true, vars };
}

function formatEnvText(vars) {
  if (!vars || typeof vars !== 'object') return '';
  const lines = [];
  for (const name of ALLOWED_ENV_NAMES) {
    const val = typeof vars[name] === 'string' ? vars[name].trim() : '';
    if (val) lines.push(`${name}=${val}`);
  }
  return lines.join('\n');
}

function readEnvSettings(options) {
  const opts = options || {};
  const file = envFilePath(opts.env, opts.platform);
  if (!fs.existsSync(file)) {
    return { ok: true, text: '', vars: {}, rev: 0 };
  }
  try {
    const raw = fs.readFileSync(file, 'utf8');
    if (Buffer.byteLength(raw, 'utf8') > MAX_ENV_BYTES) {
      return { ok: false, invalid: true, text: '', vars: {}, rev: 0, error: 'too-large' };
    }
    const data = JSON.parse(raw);
    const rev = data && typeof data.rev === 'number' && Number.isInteger(data.rev) && data.rev >= 0 ? data.rev : 0;
    const text = data && typeof data.text === 'string' ? data.text : '';
    const parsed = parseEnvText(text);
    if (!parsed.ok) {
      // Never echo raw corrupt text back (may contain accidentally pasted credentials).
      return { ok: false, invalid: true, text: '', vars: {}, rev, error: parsed.error, ...(parsed.line ? { line: parsed.line } : {}) };
    }
    return { ok: true, text: formatEnvText(parsed.vars), vars: parsed.vars, rev };
  } catch {
    return { ok: false, invalid: true, text: '', vars: {}, rev: 0, error: 'invalid-file' };
  }
}

function writeEnvSettings(rawText, options) {
  const opts = options || {};
  const parsed = parseEnvText(rawText);
  if (!parsed.ok) return parsed;
  const current = readEnvSettings(opts);
  const currentRev = typeof current.rev === 'number' ? current.rev : 0;
  if (typeof opts.expectedRev === 'number' && current.ok && opts.expectedRev !== currentRev) {
    return { ok: false, error: 'conflict', rev: currentRev, text: current.text };
  }
  const nextRev = currentRev + 1;
  const canonicalText = formatEnvText(parsed.vars);
  const file = envFilePath(opts.env, opts.platform);
  const dir = path.dirname(file);
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, rev: nextRev, text: canonicalText }, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    fs.renameSync(tmp, file);
    return { ok: true, text: canonicalText, vars: parsed.vars, rev: nextRev };
  } catch {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    return { ok: false, error: 'write-failed' };
  }
}

function applyConfiguredEnv(baseEnv, options) {
  const out = { ...(baseEnv || process.env) };
  const opts = options || {};
  const loaded = opts.vars ? { ok: true, vars: opts.vars } : readEnvSettings(opts);
  if (!loaded.ok || !loaded.vars) return out;
  for (const name of ALLOWED_ENV_NAMES) {
    const val = loaded.vars[name];
    if (typeof val === 'string' && val.length > 0 && !CONTROL_CHARS.test(val)) {
      if (PROXY_URL_NAMES.has(name) && !validateProxyUrl(val).ok) continue;
      out[name] = val;
      if (PROXY_URL_NAMES.has(name) || name === 'NO_PROXY') {
        out[name.toLowerCase()] = val;
      }
    }
  }
  return out;
}

module.exports = {
  ALLOWED_ENV_NAMES,
  ENV_FILE_NAME,
  envFilePath,
  validateProxyUrl,
  parseEnvText,
  formatEnvText,
  readEnvSettings,
  writeEnvSettings,
  applyConfiguredEnv,
};
