'use strict';
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const T = require('./tools.cjs');
const { UserError } = require('./files.cjs');
const douyin = require('../platforms/douyin.cjs');

const LOGIN_TIMEOUT_MS = 300_000;
const START_URL_TIMEOUT_MS = 25_000;
const TAPTAP_POLL_MS = 2_500;
const DOUYIN_WAIT_ROUNDS = 5;

const ALLOWED_HOSTS = {
  bilibili: (host) => host === 'account.bilibili.com' || host.endsWith('.bilibili.com'),
  douyin: (host) => host === 'creator.douyin.com' || host.endsWith('.douyin.com'),
  taptap: (host) => host === 'play.taptap.com' || host === 'accounts.taptap.com' || host.endsWith('.taptap.com') || host.endsWith('.taptap.cn'),
};

function stripAnsi(text) {
  return String(text || '')
    .replace(/\x1b]8;;[^\x1b\x07]*(?:\x1b\\|\x07)/g, ' ')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ' ');
}

function validateOAuthUrl(platform, raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 2048 || /[\x00-\x1f\x7f\s]/.test(raw)) return null;
  const check = ALLOWED_HOSTS[platform];
  if (!check) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    if (!check(u.hostname.toLowerCase())) return null;
    return u.href;
  } catch {
    return null;
  }
}

function extractOAuthUrl(platform, text) {
  const clean = stripAnsi(text);
  const matches = clean.match(/https:\/\/[^\s"'<>\\`\x00-\x1f\x7f]+/g) || [];
  for (const raw of matches) {
    const trimmed = raw.replace(/[),.;\]]+$/, '');
    const valid = validateOAuthUrl(platform, trimmed);
    if (valid) return valid;
  }
  return null;
}

function openUrlInSystem(url) {
  if (typeof url !== 'string' || !/^https:\/\//.test(url) || /[\r\n\0]/.test(url)) return false;
  const [command, args] = T.WINDOWS
    ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin'
      ? ['open', [url]]
      : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function parseExpiry(raw, fallbackMs = LOGIN_TIMEOUT_MS) {
  const now = Date.now();
  const parsed = typeof raw === 'number' ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(raw || '');
  if (!Number.isFinite(parsed) || parsed <= now) return now + fallbackMs;
  return Math.min(parsed, now + 600_000);
}

function safeUserCode(raw) {
  const s = String(raw || '').trim();
  return /^[A-Za-z0-9-]{3,32}$/.test(s) ? s : null;
}

function killChild(child) {
  if (!child || child.killed || child.exitCode !== null) return;
  try { child.kill('SIGTERM'); } catch {}
  const killer = setTimeout(() => {
    try { if (child.exitCode === null) child.kill('SIGKILL'); } catch {}
  }, 2000);
  killer.unref?.();
}

function startBilibiliLogin(tool, { onStateChange } = {}) {
  const id = crypto.randomBytes(12).toString('hex');
  let settledStart = false;
  let cancelled = false;
  let resolveStart;
  let rejectStart;
  const started = new Promise((resolve, reject) => {
    resolveStart = resolve;
    rejectStart = reject;
  });

  const child = spawn(tool.command, [...tool.prefix, 'login', '--no-open'], {
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const job = {
    id,
    platform: 'bilibili',
    state: 'starting',
    url: null,
    userCode: null,
    expiresAt: null,
    error: null,
    started,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      clearTimeout(startTimer);
      clearTimeout(overallTimer);
      killChild(child);
      if (job.state === 'starting' || job.state === 'pending') {
        job.state = 'failed';
        job.error = '已取消登录。';
      }
      if (!settledStart) {
        settledStart = true;
        rejectStart(new UserError('已取消 B 站登录。', 'CANCELLED'));
      }
    },
  };

  let buf = '';
  const BILI_DENIED = /TOY_AUTH_DENIED|白名单|未开通|无权限|准入校验/;
  const handleChunk = (chunk) => {
    if (cancelled) return;
    buf = (buf + chunk).slice(-32_768);
    if (job.url) return;
    const url = extractOAuthUrl('bilibili', buf);
    if (url) {
      clearTimeout(startTimer);
      job.url = url;
      job.state = 'pending';
      job.expiresAt = Date.now() + LOGIN_TIMEOUT_MS;
      if (!settledStart) {
        settledStart = true;
        resolveStart(job);
      }
      onStateChange?.('pending');
    }
  };

  child.stdout?.setEncoding('utf8').on('data', handleChunk);
  child.stderr?.setEncoding('utf8').on('data', handleChunk);

  const startTimer = setTimeout(() => {
    if (settledStart || cancelled) return;
    cancelled = true;
    clearTimeout(overallTimer);
    killChild(child);
    job.state = 'failed';
    job.error = '获取 B 站授权链接超时，请重试。';
    settledStart = true;
    rejectStart(new UserError(job.error, 'AUTH'));
  }, START_URL_TIMEOUT_MS);
  startTimer.unref?.();

  const overallTimer = setTimeout(() => {
    if (cancelled || job.state === 'done' || job.state === 'failed') return;
    cancelled = true;
    killChild(child);
    job.state = 'failed';
    job.error = 'B 站授权已超时，请重新点击登录。';
    onStateChange?.('failed');
  }, LOGIN_TIMEOUT_MS);
  overallTimer.unref?.();

  child.on('error', () => {
    clearTimeout(startTimer);
    clearTimeout(overallTimer);
    if (cancelled) return;
    job.state = 'failed';
    job.error = '未能启动 B 站官方工具 toy。';
    if (!settledStart) {
      settledStart = true;
      rejectStart(new UserError(job.error, 'AUTH'));
    } else {
      onStateChange?.('failed');
    }
  });

  child.on('close', (code) => {
    clearTimeout(startTimer);
    clearTimeout(overallTimer);
    if (cancelled) return;
    if (code === 0) {
      job.state = 'done';
      job.error = null;
      if (!settledStart) {
        settledStart = true;
        resolveStart(job);
      }
      onStateChange?.('done');
    } else {
      const raw = stripAnsi(buf);
      if (BILI_DENIED.test(raw)) {
        job.state = 'blocked';
        job.code = 'TOY_AUTH_DENIED';
        job.applyUrl = 'https://www.bilibili.com/toy/intro';
        job.applyLabel = '申请 B 站 Toy 权限';
        job.error = '当前 B 站账号未在 Toy CLI 白名单内（TOY_AUTH_DENIED），无法保存 CLI 登录态。请先申请权限、切换已开通账号，或直接导出 Toy ZIP 手动上传。';
      } else {
        const msg = T.redact(raw).trim().slice(0, 180);
        job.state = 'failed';
        job.error = job.url ? 'B 站授权未完成或已过期，请重新登录。' : (msg || '未能获取 B 站授权链接，请重试。');
      }
      if (!settledStart) {
        settledStart = true;
        rejectStart(new UserError(job.error, job.code || 'AUTH'));
      } else {
        onStateChange?.(job.state);
      }
    }
  });

  return job;
}

function startDouyinLogin(tool, { force = false, onStateChange } = {}) {
  const id = crypto.randomBytes(12).toString('hex');
  let cancelled = false;
  let activeChild = null;
  let overallTimer = null;

  const job = {
    id,
    platform: 'douyin',
    state: 'starting',
    url: null,
    userCode: null,
    expiresAt: null,
    error: null,
    started: null,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      clearTimeout(overallTimer);
      killChild(activeChild);
      if (job.state === 'starting' || job.state === 'pending') {
        job.state = 'failed';
        job.error = '已取消登录。';
      }
    },
  };

  const runWaitOnce = () => new Promise((resolve) => {
    if (cancelled) return resolve({ cancelled: true });
    const child = spawn(tool.command, [...tool.prefix, 'auth', 'wait', '--json'], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChild = child;
    let out = '';
    let err = '';
    child.stdout?.setEncoding('utf8').on('data', (d) => { out = (out + d).slice(-16_384); });
    child.stderr?.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-16_384); });
    child.on('error', () => {
      if (activeChild === child) activeChild = null;
      resolve({ code: -1, out, err });
    });
    child.on('close', (code) => {
      if (activeChild === child) activeChild = null;
      let json = null;
      try { json = JSON.parse(out.trim()); } catch {}
      resolve({ code: code ?? -1, out, err, json });
    });
  });

  const pollWait = async () => {
    for (let round = 0; round < DOUYIN_WAIT_ROUNDS; round += 1) {
      if (cancelled || Date.now() >= (job.expiresAt || 0)) break;
      const r = await runWaitOnce();
      if (cancelled || r.cancelled) return;
      const codeStr = String(r.json?.status_code ?? r.json?.code ?? '');
      if (r.code === 0 || r.json?.ok === true || r.json?.logged_in === true || codeStr === '40380') {
        clearTimeout(overallTimer);
        job.state = 'done';
        job.error = null;
        onStateChange?.('done');
        return;
      }
      if (r.code === 7 || r.json?.status === 'pending' || douyin.isSelfUpdated({ code: r.code, stdout: r.out, stderr: r.err, json: r.json })) continue;
      const check = await douyin.runCli(tool, ['auth', 'status', '--require-access', '--json'], { timeoutMs: 90_000 });
      const data = check.json?.data || check.json;
      if (data?.logged_in === true || String(check.json?.status_code ?? check.json?.code ?? '') === '40380') {
        clearTimeout(overallTimer);
        job.state = 'done';
        job.error = null;
        onStateChange?.('done');
        return;
      }
      clearTimeout(overallTimer);
      job.state = 'failed';
      job.error = douyin.isUpdateStalled(check)
        ? '抖音小站官方工具刚触发自更新，请点击「一键升级官方工具」或重新登录。'
        : (T.messageOf(r) || '抖音小站授权未完成或已过期，请重新登录。');
      onStateChange?.('failed');
      return;
    }
    if (!cancelled && job.state === 'pending') {
      job.state = 'failed';
      job.error = '抖音小站授权等待超时，请点击重新登录或刷新状态。';
      onStateChange?.('failed');
    }
  };

  job.started = (async () => {
    const args = ['login', '--no-open', '--json', ...(force ? ['--force'] : [])];
    const res = await douyin.runCli(tool, args, { timeoutMs: 90_000 });
    if (cancelled) throw new UserError('已取消抖音小站登录。', 'CANCELLED');
    if (douyin.isUpdateStalled(res)) {
      job.state = 'failed';
      job.error = '抖音小站官方工具刚触发自更新或版本未同步，请点击「一键升级官方工具」或稍后重试。';
      throw new UserError(job.error, 'NEEDS_UPGRADE');
    }
    const data = res.json?.data || res.json;
    if (res.code === 0 && (data?.ok === true || data?.logged_in === true) && data?.status !== 'pending') {
      job.state = 'done';
      onStateChange?.('done');
      return job;
    }
    const url = validateOAuthUrl('douyin', data?.url) || extractOAuthUrl('douyin', `${res.stdout || ''}\n${res.stderr || ''}`);
    if (!url) {
      job.state = 'failed';
      job.error = T.messageOf(res) || '未能获取抖音小站授权链接，请稍后重试。';
      throw new UserError(job.error, 'AUTH');
    }
    job.url = url;
    job.state = 'pending';
    job.expiresAt = parseExpiry(data?.expires_at || data?.expiresAt);
    overallTimer = setTimeout(() => {
      if (cancelled || job.state !== 'pending') return;
      cancelled = true;
      killChild(activeChild);
      job.state = 'failed';
      job.error = '抖音小站授权已过期，请重新登录。';
      onStateChange?.('failed');
    }, Math.max(10_000, job.expiresAt - Date.now()));
    overallTimer.unref?.();
    onStateChange?.('pending');
    pollWait().catch(() => {});
    return job;
  })();

  return job;
}

function startTapTapLogin(tool, { onStateChange } = {}) {
  const id = crypto.randomBytes(12).toString('hex');
  let cancelled = false;
  let pollTimer = null;

  const job = {
    id,
    platform: 'taptap',
    state: 'starting',
    url: null,
    userCode: null,
    expiresAt: null,
    error: null,
    started: null,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      clearTimeout(pollTimer);
      if (job.state === 'starting' || job.state === 'pending') {
        job.state = 'failed';
        job.error = '已取消登录。';
      }
    },
  };

  const schedulePoll = () => {
    if (cancelled || job.state !== 'pending') return;
    if (Date.now() >= (job.expiresAt || 0)) {
      job.state = 'failed';
      job.error = 'TapTap Play 授权链接已过期，请重新登录。';
      onStateChange?.('failed');
      return;
    }
    pollTimer = setTimeout(async () => {
      if (cancelled || job.state !== 'pending') return;
      try {
        const who = await T.run(tool, ['whoami', '--if-signed-in', '--json'], { timeoutMs: 15_000 });
        if (cancelled || job.state !== 'pending') return;
        if (who.code === 0 && who.json && who.json.signedIn !== false) {
          job.state = 'done';
          job.error = null;
          onStateChange?.('done');
          return;
        }
      } catch {}
      schedulePoll();
    }, TAPTAP_POLL_MS);
    pollTimer.unref?.();
  };

  job.started = (async () => {
    const res = await T.run(tool, ['login', '--start', '--json'], { timeoutMs: 30_000 });
    if (cancelled) throw new UserError('已取消 TapTap Play 登录。', 'CANCELLED');
    const data = res.json?.data || res.json;
    if (res.code === 0 && data?.status === 'approved') {
      job.state = 'done';
      onStateChange?.('done');
      return job;
    }
    const url = validateOAuthUrl('taptap', data?.verifyUrl || data?.url) || extractOAuthUrl('taptap', `${res.stdout || ''}\n${res.stderr || ''}`);
    if (!url) {
      job.state = 'failed';
      job.error = T.messageOf(res) || '未能获取 TapTap Play 授权链接，请重试。';
      throw new UserError(job.error, 'AUTH');
    }
    job.url = url;
    job.userCode = safeUserCode(data?.userCode || data?.user_code);
    job.state = 'pending';
    job.expiresAt = parseExpiry(data?.expiresAt || data?.expires_at);
    onStateChange?.('pending');
    schedulePoll();
    return job;
  })();

  return job;
}

function startPlatformLogin(platformId, tool, opts = {}) {
  if (platformId === 'bilibili') return startBilibiliLogin(tool, opts);
  if (platformId === 'douyin') return startDouyinLogin(tool, opts);
  if (platformId === 'taptap') return startTapTapLogin(tool, opts);
  throw new UserError('该平台暂不支持此直连登录方式。', 'BAD_PLATFORM');
}

module.exports = {
  stripAnsi,
  validateOAuthUrl,
  extractOAuthUrl,
  openUrlInSystem,
  startPlatformLogin,
};
