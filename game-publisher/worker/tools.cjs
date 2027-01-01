'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const WINDOWS = process.platform === 'win32';
const MAX_OUTPUT = 4 * 1024 * 1024;

const dataHome = () => process.env.GAME_PUBLISHER_HOME || path.join(os.homedir(), '.cindy-game-publisher');

function searchDirs(extra = []) {
  const fromPath = (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  if (!fromPath.length && !extra.length) return [];
  const home = os.homedir();
  const common = WINDOWS
    ? []
    : [
      path.dirname(process.execPath),
      path.join(home, '.local', 'bin'),
      '/opt/homebrew/bin',
      '/usr/local/bin',
      ...(process.platform === 'darwin' ? [path.join(home, 'Library', 'pnpm')] : []),
      path.join(home, '.npm-global', 'bin'),
      path.join(home, '.volta', 'bin'),
      ...(process.env.npm_config_prefix ? [path.join(process.env.npm_config_prefix, 'bin')] : []),
    ];
  return [...new Set([...fromPath, ...extra, ...common])];
}

function which(name, extra) {
  const suffixes = WINDOWS ? ['.exe', '.cmd'] : [''];
  for (const dir of searchDirs(extra)) {
    for (const suffix of suffixes) {
      const file = path.join(dir, name + suffix);
      try {
        if (!fs.statSync(file).isFile()) continue;
        if (!WINDOWS) fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {
        continue;
      }
    }
  }
  return null;
}

function nodeTool(script) {
  const node = which('node');
  return node && !/\.cmd$/i.test(node) ? { command: node, prefix: [script], path: script } : null;
}

function resolveTool(name, extra) {
  const file = which(name, extra);
  if (!file) return null;
  if (!/\.cmd$/i.test(file)) return { command: file, prefix: [], path: file };
  const target = /"%(?:~dp0|dp0%)\\?([^"]+\.[cm]?js)"/i.exec(fs.readFileSync(file, 'utf8'));
  return target ? nodeTool(path.join(path.dirname(file), target[1])) : null;
}

function killTree(child) {
  if (WINDOWS && child.pid) {
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    if (spawnSync(taskkill, ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }).status === 0) return;
  }
  child.kill('SIGKILL');
}

function run(tool, args, { cwd, timeoutMs = 25_000, playwright, browser } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const extraEnv = {
      ...(playwright ? { XD_QUALITY_PLAYWRIGHT: playwright } : {}),
      ...(browser ? { XD_QUALITY_BROWSER: browser } : {}),
    };
    const child = spawn(tool.command, [...tool.prefix, ...args], {
      cwd, ...(Object.keys(extraEnv).length ? { env: { ...process.env, ...extraEnv } } : {}), windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const finish = (extra) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, timedOut, json: parseJson(stdout) ?? parseJson(stderr), ...extra });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
      setTimeout(() => finish({ code: null }), 2000).unref();
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (text) => { if (stdout.length < MAX_OUTPUT) stdout += text; });
    child.stderr.setEncoding('utf8').on('data', (text) => { if (stderr.length < MAX_OUTPUT) stderr += text; });
    child.on('error', (error) => finish({ code: null, spawnError: error.code || 'SPAWN_FAILED' }));
    child.on('close', (code) => finish({ code }));
  });
}

function parseJson(text) {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const candidates = [trimmed, ...trimmed.split(/\r?\n/).reverse()];
  const brace = trimmed.indexOf('\n{');
  if (brace >= 0) candidates.push(trimmed.slice(brace + 1));
  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === 'object') return value;
    } catch {
      continue;
    }
  }
  return null;
}

function redact(text) {
  return String(text ?? '')
    .replace(/(authorization|cookie|token|secret|password|session)(["'\s:=]+)[^\s"',}]+/gi, '$1$2***')
    .replace(/[A-Za-z0-9_-]{40,}/g, '***');
}

function messageOf(result) {
  const json = result.json;
  const fromJson = json && [json.message, json.error?.message, json.msg, json.status_msg, json.error].find((v) => typeof v === 'string' && v);
  const text = fromJson || result.stderr.trim() || result.stdout.trim();
  return redact(text).replace(/\u001b\[[0-9;]*m/g, '').slice(0, 400);
}

const UNCERTAIN = /超时|网络|连接|中断|timed?.?out|timeout|network|socket|ECONN|EPIPE|ENOTFOUND|EAI_AGAIN|OUTCOME_UNKNOWN|fetch failed|50[234]/i;

function hasUncertainError(json) {
  const error = json?.error;
  const errorCode = typeof error === 'string' ? error : error?.code;
  const status = Number(json?.status ?? error?.status);
  return status === 408 || (status >= 500 && status < 600)
    || /^(?:http_(?:408|5\d{2})|internal_error|server_error|network_error|outcome_unknown)$/i.test(errorCode || '');
}

function failureKind(result) {
  if (result.spawnError) return 'failed';
  if (result.timedOut || hasUncertainError(result.json)) return 'unknown';
  const message = messageOf(result);
  return !message || UNCERTAIN.test(message) ? 'unknown' : 'failed';
}

function accountName(json) {
  const seen = [json, json?.data, json?.user, json?.account, json?.identitySnapshot, json?.data?.user].filter((v) => v && typeof v === 'object');
  for (const item of seen) {
    for (const key of ['displayName', 'nickname', 'nick_name', 'uname', 'name', 'username', 'user_name']) {
      if (typeof item[key] === 'string' && item[key]) return item[key].slice(0, 40);
    }
  }
  return null;
}

module.exports = { WINDOWS, dataHome, which, resolveTool, nodeTool, run, messageOf, failureKind, hasUncertainError, accountName, redact, parseJson };
