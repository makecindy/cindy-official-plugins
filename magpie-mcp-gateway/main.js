'use strict';

const UI_CHANNEL_NAME = 'mcp-approval-ui';
const MOBILE_CHANNEL_NAME = 'mcp-approval-mobile';
const uiChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(UI_CHANNEL_NAME) : null;
const mobileChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(MOBILE_CHANNEL_NAME) : null;
const recentUiRequests = new Map();
let lastSecretSyncAt = 0;
let secretSyncPromise = null;

const seenPendingIds = new Set();
let lastNotifyAt = 0;
let lastBadgeSig = '';
let lastBadgeAt = 0;

async function callNode(action, payload) {
  const res = await cindy.node.request({
    method: 'gate/call',
    params: { action, payload: payload || {} },
    timeoutMs: 30000,
  });
  if (!res || !res.ok) {
    throw new Error((res && res.message) || `Approval gate RPC failed: ${action}`);
  }
  return res.result;
}

async function callService(method, params, timeoutMs) {
  const res = await cindy.node.request({
    method,
    params: params || {},
    timeoutMs: timeoutMs || 20000,
  });
  if (!res || !res.ok) {
    throw new Error((res && res.message) || `Service RPC failed: ${method}`);
  }
  return res.result;
}

async function refreshNotices(snap) {
  if (!snap || !Array.isArray(snap.pending)) return;
  const oauthIds = Array.isArray(snap.oauthPending) ? snap.oauthPending.map((p) => `oauth:${p.id}`) : [];
  const ids = snap.pending.map((p) => String(p.id)).concat(oauthIds);
  const count = ids.length;
  const now = Date.now();

  // Badge: persistently show unread while pending approvals exist.
  const summary = count > 0 ? `${count} 个外部调用等待批准`.slice(0, 75) : '';
  const sig = count > 0 ? `u:${summary}` : 'c';
  if (sig !== lastBadgeSig && now - lastBadgeAt > 1200) {
    lastBadgeSig = sig;
    lastBadgeAt = now;
    try {
      if (count > 0) await cindy.send({ type: 'badge', unread: true, summary });
      else await cindy.send({ type: 'badge', unread: false });
    } catch {}
  }

  // Light toast for newly arrived requests (host rate-limits to one per 5 seconds).
  const fresh = ids.filter((id) => !seenPendingIds.has(id));
  for (const id of ids) seenPendingIds.add(id);
  while (seenPendingIds.size > 200) {
    const first = seenPendingIds.values().next().value;
    seenPendingIds.delete(first);
  }
  if (fresh.length && now - lastNotifyAt > 5200) {
    lastNotifyAt = now;
    try {
      await cindy.send({
        type: 'notify',
        text: `有新的外部调用等待批准（共 ${count} 个）。打开 Magpie MCP 网关查看并处理。`.slice(0, 195),
        tone: 'warning',
      });
    } catch {}
  }
}

function sendUiResult(channel, reqId, ok, data, error) {
  if (!channel) return;
  const message = ok
    ? { type: 'res', requestId: reqId, ok: true, data }
    : { type: 'res', requestId: reqId, ok: false, error: String(error || '操作失败') };
  try { channel.postMessage(message); } catch {}
}

// Ask the host to inject the vault-held upstream secret into the worker for this RPC.
// The value never passes through main.js, page BroadcastChannel, or storage.
async function syncUpstreamSecret(force, clear) {
  if (!cindy || !cindy.node || typeof cindy.node.request !== 'function') return;
  const now = Date.now();
  if (!force && (secretSyncPromise || now - lastSecretSyncAt < 4000)) return secretSyncPromise || undefined;
  lastSecretSyncAt = now;
  const params = clear ? { clear: true } : {};
  secretSyncPromise = cindy.node.request({ method: 'gateway/apply-secret', params, timeoutMs: 8000 })
    .catch(() => {})
    .finally(() => { secretSyncPromise = null; });
  return secretSyncPromise;
}

const MOBILE_ACTIONS = new Set(['mobile_pending', 'approve', 'deny', 'oauth_approve', 'oauth_deny', 'global_bypass']);

function mobilePendingView(snap) {
  const pending = Array.isArray(snap.pending) ? snap.pending : [];
  const oauthPending = Array.isArray(snap.oauthPending) ? snap.oauthPending : [];
  return {
    paused: Boolean(snap.paused),
    globalBypass: snap.globalBypass ? { active: Boolean(snap.globalBypass.active), until: Number(snap.globalBypass.until) || 0 } : { active: false, until: 0 },
    pending: pending.slice(0, 12).map((p) => ({
      id: p.id,
      clientName: p.clientName || '未知客户端',
      tool: p.tool,
      argsText: (() => { const t = String(p.argsText || '{}'); return t.length > 1200 ? t.slice(0, 1200) + '\n…（参数过长已截断，完整内容请在电脑端查看）' : t; })(),
      createdAt: Number(p.createdAt) || 0,
      expiresAt: Number(p.expiresAt) || 0,
      waiting: Boolean(p.waiting),
      rule: { allowLease: !p.rule || p.rule.allowLease !== false, allowPermanent: !p.rule || p.rule.allowPermanent !== false },
    })),
    oauthPending: oauthPending.slice(0, 8).map((o) => ({
      id: o.id,
      clientName: o.clientName || 'OAuth 客户端',
      redirectUri: String(o.redirectUri || '').slice(0, 500),
      scope: String(o.scope || 'mcp').slice(0, 200),
      createdAt: Number(o.createdAt) || 0,
      expiresAt: Number(o.expiresAt) || 0,
    })),
  };
}

async function handleUiRequest(msg, source) {
  if (!msg || msg.type !== 'req' || !msg.requestId) return;
  const channel = source === 'mobile' ? mobileChannel : uiChannel;
  const reqId = String(msg.requestId);
  const action = String(msg.action || '');
  const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
  if ((source === 'mobile' || msg.mobilePageId) && !MOBILE_ACTIONS.has(action)) {
    sendUiResult(channel, reqId, false, undefined, '移动端仅支持处理待审批申请与全局放行开关');
    return;
  }
  const now = Date.now();
  for (const [k, v] of recentUiRequests.entries()) {
    if (now - v.ts > 60000) recentUiRequests.delete(k);
  }
  const cacheKey = `${source || 'desktop'}:${reqId}`;
  let promise;
  if (recentUiRequests.has(cacheKey)) {
    promise = recentUiRequests.get(cacheKey).promise;
  } else {
    promise = (async () => {
      await syncUpstreamSecret(false);
      if (action === 'mobile_pending') {
        const snap = await callNode('snapshot', {});
        await refreshNotices(snap);
        return mobilePendingView(snap);
      }
      if (action === 'snapshot') {
        const snap = await callNode('snapshot', payload);
        await refreshNotices(snap);
        return snap;
      }
      if (action === 'tools') return await callNode('tools', payload);
      if (action === 'audit') return await callNode('audit', payload);
      if (action === 'config_get') return await callNode('config_get', payload);
      if (action === 'config_set') return await callNode('config_set', payload);
      if (action === 'stats') return await callNode('stats', payload);
      if (action === 'server_set') return await callNode('server_set', payload);
      if (action === 'service_status') return await callService('service/status', {}, 15000);
      if (action === 'service_action') return await callService('service/action', payload, 30000);
      if (action === 'tunnel_action') return await callService('tunnel/action', payload, 120000);
      if (action === 'approve') {
        const r = await callNode('approve', payload);
        return r;
      }
      if (action === 'deny') return await callNode('deny', payload);
      if (action === 'client_create') return await callNode('client_create', payload);
      if (action === 'client_rotate') return await callNode('client_rotate', payload);
      if (action === 'client_update') return await callNode('client_update', payload);
      if (action === 'client_delete') return await callNode('client_delete', payload);
      if (action === 'policy_set') return await callNode('policy_set', payload);
      if (action === 'policy_bulk') return await callNode('policy_bulk', payload);
      if (action === 'policy_default') return await callNode('policy_default', payload);
      if (action === 'grant_revoke') return await callNode('grant_revoke', payload);
      if (action === 'pause') return await callNode('pause', payload);
      if (action === 'global_bypass') return await callNode('global_bypass', payload);
      if (action === 'pending_cancel') return await callNode('pending_cancel', payload);
      if (action === 'oauth_approve') return await callNode('oauth_approve', payload);
      if (action === 'oauth_deny') return await callNode('oauth_deny', payload);
      if (action === 'clear_badge') {
        try { await cindy.send({ type: 'badge', unread: false }); } catch {}
        lastBadgeSig = 'c';
        return { ok: true };
      }
      throw new Error(`未知操作：${action}`);
    })();
    recentUiRequests.set(cacheKey, { ts: now, promise });
  }
  try {
    const data = await promise;
    sendUiResult(channel, reqId, true, data);
  } catch (err) {
    sendUiResult(channel, reqId, false, undefined, String((err && err.message) || err));
  }
}

if (uiChannel) {
  uiChannel.onmessage = (event) => {
    const data = event.data;
    if (data && data.type === 'settings-changed') {
      syncUpstreamSecret(true, Boolean(data.cleared));
      return;
    }
    handleUiRequest(data, 'desktop');
  };
}
if (mobileChannel) {
  mobileChannel.onmessage = (event) => {
    handleUiRequest(event.data, 'mobile');
  };
}

async function handleStorageNotification(msg) {
  const params = msg && msg.params && typeof msg.params === 'object' ? msg.params : {};
  const id = params.id ? String(params.id) : '';
  if (!id) return;
  const request = params.request && typeof params.request === 'object' ? params.request : {};
  let value;
  try {
    if (!cindy.host || typeof cindy.host.call !== 'function') throw new Error('宿主存储接口不可用');
    const res = await cindy.host.call('cindy_helper', 'storage_request', { op: 'call', provider: 'data', request });
    let parsed = null;
    try {
      const text = res && Array.isArray(res.content) ? ((res.content.find((item) => item.type === 'text') || {}).text || '') : '';
      if (text) parsed = JSON.parse(text);
    } catch {}
    if (res && res.isError) {
      value = {
        ok: false,
        errorCode: (parsed && (parsed.errorCode || parsed.error)) || 'HOST_ERROR',
        message: (parsed && (parsed.message || parsed.errorCode)) || '插件存储调用失败',
      };
    } else {
      value = parsed || { ok: false, errorCode: 'INVALID_STORAGE_RESPONSE', message: '插件存储返回无法解析的数据' };
    }
  } catch (err) {
    value = { ok: false, errorCode: 'STORAGE_UNAVAILABLE', message: String((err && err.message) || err) };
  }
  try {
    await cindy.node.request({ method: 'storage/reply', params: { id, value }, timeoutMs: 15000 });
  } catch {}
}

cindy.onHostMessage(async function (msg) {
  if (!msg) return;
  if (msg.type === 'event' && msg.name === 'node-notification' && msg.method === 'storage/call') {
    await handleStorageNotification(msg);
    return;
  }
  if (msg.type === 'event' && msg.name === 'node-status' && msg.state === 'running') {
    syncUpstreamSecret(true).catch(() => {});
    return;
  }
  if (msg.type === 'tool-call') {
    try {
      await syncUpstreamSecret(true);
      let svc = null;
      try { svc = await callService('service/status', {}, 10000); } catch {}
      let snap = null;
      let gatewayError = '';
      try {
        snap = await callNode('snapshot', {});
        await refreshNotices(snap);
      } catch (err) {
        gatewayError = String((err && err.message) || err);
      }
      if (!snap && !svc) throw new Error(gatewayError || '无法读取网关与服务状态');
      const gw = svc && svc.gateway;
      const tun = svc && svc.tunnel;
      const svcText = gw ? `审批网关${gw.running ? '运行中' : '已停止'}${gw.pid ? `（PID ${gw.pid}）` : ''}` : '';
      const tunnelText = tun ? `隧道${tun.running ? `运行中${tun.quickUrl || tun.hostname ? `（${tun.quickUrl || tun.hostname}）` : ''}` : (tun.configured ? '已配置未运行' : '未配置')}` : '';
      const oauthCount = snap && Array.isArray(snap.oauthPending) ? snap.oauthPending.length : 0;
      const bypass = snap && snap.globalBypass && snap.globalBypass.active;
      const bypassText = bypass ? `，全局临时放行中（剩余约 ${Math.max(1, Math.ceil((snap.globalBypass.remainingMs || 0) / 60000))} 分钟）` : '';
      const dataText = snap
        ? `外部访问${snap.paused ? '已暂停' : '正常'}${bypassText}，当前有 ${(snap.pending || []).length} 个待审批申请${oauthCount ? `、${oauthCount} 个 OAuth 接入申请` : ''}，${Array.isArray(snap.clients) ? snap.clients.length : 0} 个客户端。${((snap.pending || []).length || oauthCount) ? '批准或拒绝请在控制台页面中操作。' : ''}`
        : '网关未运行，无法读取审批与客户端数据；可在控制台「配置 → 网关服务」启动。';
      cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: true,
        result: {
          content: [{ type: 'text', text: `Magpie MCP 网关：${[svcText, tunnelText].filter(Boolean).join('；')}${svcText || tunnelText ? '；' : ''}${dataText}` }],
        },
      });
    } catch (err) {
      cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: true,
        result: { isError: true, content: [{ type: 'text', text: String((err && err.message) || err) }] },
      });
    }
  }
});

// Sync vault-held secrets on plugin load so restarted workers decrypt credentials and resume tunnels.
syncUpstreamSecret(true).catch(() => {});
