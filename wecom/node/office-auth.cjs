'use strict';

const { createECDH, hkdfSync, createHash, randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { matrix } = require('./qr.cjs');
const { MCP_RESPONSE_LIMIT } = require('../modules/mcp-wire.js');

const QR = 'https://work.weixin.qq.com/ai/qc/';
const API = 'https://qyapi.weixin.qq.com';
const sessions = new Map();
const required = { ok: false, errorCode: 'OFFICE_REQUIRED' };
const expiredToken = { ok: false, errorCode: 'OFFICE_REQUIRED', status: 853004 };
const unavailable = { ok: false, errorCode: 'OFFICE_UNAVAILABLE' };
const expired = { status: 'expired' };

// WeCom can include user data, signed URLs and instructions in error text.
// Return only fixed labels for display. Never use them to decide whether a
// request ran, whether it can be retried, or which account to use.
function rejectionHints(detail, help) {
  const text = [detail?.errmsg, detail?.message, detail?.help_message, help]
    .filter((value) => typeof value === 'string').map((value) => value.slice(0, 2048))
    .join('\n').replace(/https?:\/\/\S+/gi, '');
  const hints = [];
  if (/partial no auth|部分未授权/i.test(text)) hints.push('部分权限未获授权');
  else if (/authori[sz]ation (?:has )?expired|授权已?过期/i.test(text)) hints.push('授权已过期');
  else if (/no auth|unauthori[sz]ed|not authori[sz]ed|permission denied|no (?:api )?(?:permission|privilege)|未被?授权|无权限|权限不足/i.test(text)) hints.push('访问权限受限');
  else if (/invalid (?:argument|param|time)|参数(?:无效|错误|有误|不正确)|时间范围错误/i.test(text)) hints.push('请求参数无效');
  if (/not support|unsupported|不支持/i.test(text)) hints.push('不支持该操作');
  if (/未开通/.test(text)) hints.push('服务未开通');
  if (/仅[^。，\n]{0,30}(?:机器人|应用)创建|only[^.,\n]{0,40}created by (?:the )?(?:bot|app)/i.test(text)) hints.push('仅限机器人或应用创建的内容');
  for (const label of ['搜索与获取文档内容', '搜索与获取会议信息', '搜索与获取微盘文件内容', '搜索与获取邮件内容',
    '获取日程', '查询日程', '管理日程', '查看日程', '通讯录', '搜索联系人', '发送消息', '获取会话列表',
    '向管理员申请', '管理员审批']) {
    if (text.includes(label)) hints.push(label);
  }
  return hints;
}

function checkCode(code, detail, help) {
  if (code == null || code === 0) return;
  if (code === 853004) throw expiredToken;
  if (code === 853000 || code === 401) throw required;
  if (code === 403) throw { ok: false, errorCode: 'OFFICE_FORBIDDEN' };
  if (code === 429) throw { ok: false, errorCode: 'OFFICE_BUSY' };
  throw { ok: false, errorCode: 'OFFICE_REJECTED', hints: rejectionHints(detail, help),
    ...(Number.isSafeInteger(code) ? { status: code } : {}) };
}

async function request(send, url, signal, body, headers = {}) {
  const response = await send(url, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal,
    headers: body ? { 'Content-Type': 'application/json', ...headers } : {},
    ...(body && { body: JSON.stringify(body) }),
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    if ([401, 403, 429].includes(response.status)) checkCode(response.status);
    throw unavailable;
  }
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.byteLength;
    if (size > MCP_RESPONSE_LIMIT) throw unavailable;
    parts.push(part);
  }
  const data = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(parts)));
  checkCode(data.errcode, data);
  return data;
}

// WeCom distinguishes an existing bot (1) from a bot created by QR (2).
async function bootstrap(send, { botid, secret, bindSource = 2 }, signal) {
  if (![botid, secret].every((v) => typeof v === 'string' && /^[!-~]{1,512}$/.test(v))) throw required;
  const time = Math.floor(Date.now() / 1000);
  const nonce = 'cli_' + Date.now() + '_' + randomBytes(4).toString('hex');
  const signature = createHash('sha256').update(secret + botid + time + nonce).digest('hex');
  const { token } = await request(send, API + '/cgi-bin/aibot/cli/get_cli_config', signal,
    { bot_id: botid, time, nonce, signature, bind_source: bindSource });
  if (typeof token !== 'string' || !/^[!-~]{1,8192}$/.test(token)) throw required;
  return token;
}

// Settings is the only context that can PUT into Cindy's vault. It sends a
// one-use public key. Only ciphertext crosses the plugin runtime on return.
// The matching private key travels directly from settings into the vault.
function derive(key, other, iv, binding) {
  return hkdfSync('sha256', key.computeSecret(Buffer.from(other, 'hex')), iv, 'wecom-office:' + binding, 32);
}

function seal({ botid, secret }, { binding, publicKey }) {
  const key = createECDH('prime256v1');
  const peer = key.generateKeys('hex');
  const iv = randomBytes(12);
  const box = createCipheriv('aes-256-gcm', derive(key, publicKey, iv, binding), iv);
  const value = Buffer.concat([box.update(JSON.stringify({ botid, secret })), box.final()]);
  return { peer, iv: iv.toString('hex'), value: value.toString('base64'), tag: box.getAuthTag().toString('hex') };
}

function openVault(raw, binding) {
  const saved = JSON.parse(raw);
  if (!binding || saved.binding !== binding) throw required;
  if (saved.existing && !saved.sealed && !saved.entries) {
    const { botid, secret } = saved.existing;
    return { botid, secret, bindSource: 1 };
  }
  const { peer, iv, value, tag } = saved.sealed;
  const key = createECDH('prime256v1');
  key.setPrivateKey(Buffer.from(saved.privateKey, 'base64url'));
  const nonce = Buffer.from(iv, 'hex');
  const box = createDecipheriv('aes-256-gcm', derive(key, peer, nonce, binding), nonce, { authTagLength: 16 });
  box.setAuthTag(Buffer.from(tag, 'hex'));
  return JSON.parse(Buffer.concat([box.update(Buffer.from(value, 'base64')), box.final()]).toString('utf8'));
}

function finish(session) {
  clearTimeout(session.timer);
  sessions.delete(session.binding);
}

async function login(method, params, send) {
  const { binding, publicKey } = params;
  if (typeof binding !== 'string' || !/^[a-f0-9-]{36}$/.test(binding)) return expired;
  if (method === 'office/begin') {
    if (sessions.size >= 4 || sessions.has(binding) || !/^04[a-f0-9]{128}$/.test(publicKey)) return unavailable;
    const session = { binding, publicKey, deadline: Date.now() + 300000 };
    sessions.set(binding, session);
    session.timer = setTimeout(() => finish(session), 300000);
    session.timer.unref();
    try {
      const plat = { darwin: 1, win32: 2, linux: 3 }[process.platform] ?? 0;
      const { data } = await request(send, QR + 'generate?source=wecom_cli_external&plat=' + plat, AbortSignal.timeout(15000));
      const url = new URL(data.auth_url);
      if (url.origin !== 'https://work.weixin.qq.com' || url.username || url.password ||
          typeof data.scode !== 'string' || !data.scode.trim() || data.scode.length > 2048) throw unavailable;
      if (sessions.get(binding) !== session) return expired;
      session.scode = data.scode;
      return { status: 'waiting', matrix: matrix(url.href) };
    } catch {
      finish(session);
      return unavailable;
    }
  }
  const session = sessions.get(binding);
  if (!session) return expired;
  if (method === 'office/cancel' || Date.now() >= session.deadline) {
    finish(session);
    return expired;
  }
  if (method !== 'office/poll' || session.polling || !session.scode) return unavailable;
  session.polling = true;
  try {
    const signal = AbortSignal.timeout(24000);
    const { data } = await request(send, QR + 'query_result?scode=' + encodeURIComponent(session.scode), signal);
    if (!data || sessions.get(binding) !== session || Date.now() >= session.deadline) return expired;
    const state = String(data.status ?? '').toLowerCase();
    if (state === 'scanned' || state === 'scaned') return { status: 'scanned' };
    if (['', 'init', 'waiting', 'pending'].includes(state)) return { status: 'waiting' };
    if (state !== 'success') {
      finish(session);
      return ['denied', 'rejected', 'cancelled', 'canceled'].includes(state) ? { status: 'denied' } : expired;
    }
    if (!data.bot_info?.botid || !data.bot_info?.secret) return { status: 'scanned' };
    // A scan alone is not proof of a usable account.
    const { botid, secret } = data.bot_info;
    await bootstrap(send, { botid, secret }, signal);
    if (sessions.get(binding) !== session || Date.now() >= session.deadline) return expired;
    finish(session);
    return { status: 'connected', sealed: seal(data.bot_info, session) };
  } catch (error) {
    finish(session);
    return error === required || error === expiredToken ? required : unavailable;
  } finally {
    session.polling = false;
  }
}

module.exports = { login, openVault, bootstrap, request, checkCode, required, expiredToken, unavailable, API };
