(function () {
  'use strict';

  const CHANNEL = 'mcp-approval-ui';
  const bc = new BroadcastChannel(CHANNEL);
  const rpcPending = new Map();
  const TAB_META = {
    overview: ['概览', '本机 MCP 服务总览'],
    pending: ['待审批', '需要你确认的外部调用'],
    clients: ['客户端与连接', '外部 agent 令牌与接入指引'],
    rules: ['工具与规则', '按服务与工具配置审批策略'],
    tunnel: ['隧道', 'Cloudflare 隧道初始化、登录与运行'],
    config: ['配置', '网关运行参数与插件数据'],
    history: ['审计日志', '所有外部调用与审批决定'],
  };

  const state = {
    tab: 'overview',
    snap: null,
    connected: false,
    pendingSig: '',
    lastRenderedPendingSig: '',
    overviewSig: '',
    lastRenderedOverviewSig: '',
    reasonDrafts: {},
    busyKeys: new Set(),
    config: null,
    configLoading: false,
    configLoadedAt: 0,
    configError: '',
    service: null,
    serviceLoading: false,
    serviceLoadedAt: 0,
    serviceError: '',
    statsData: null,
    statsLoading: false,
    statsLoadedAt: 0,
    statsError: '',
    tools: null,
    toolsLoading: false,
    toolsLoadedAt: 0,
    toolsError: '',
    toolsQuery: '',
    toolsServer: 'all',
    toolsShowLimit: 80,
    audit: null,
    auditLoading: false,
    auditLoadedAt: 0,
    auditSig: '',
    historyQuery: '',
    historyDecision: 'all',
    clientNameDraft: '',
    namedNameDraft: 'mcp-console',
    namedHostnameDraft: '',
    lastRenderedTunnelSig: '',
    bypassSig: '',
    modalToken: '',
  };

  // ---------- helpers ----------
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const pad2 = (n) => String(n).padStart(2, '0');
  function fmtTime(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }
  function fmtShortTime(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }
  function fmtRelative(ts) {
    if (!ts) return '从未连接';
    const diff = Date.now() - Number(ts);
    if (diff < 60000) return '刚刚';
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
    return fmtTime(ts);
  }
  function fmtDuration(ms) {
    const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (s < 60) return `${s} 秒`;
    if (s < 3600) return `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
    return `${Math.floor(s / 3600)} 小时 ${Math.floor((s % 3600) / 60)} 分`;
  }
  function timeLeftText(expiresAt) {
    const left = Number(expiresAt) - Date.now();
    if (!Number.isFinite(left) || left <= 0) return '已过期';
    const sec = Math.ceil(left / 1000);
    if (sec < 60) return `剩余 ${sec} 秒`;
    return `剩余 ${Math.ceil(sec / 60)} 分钟`;
  }
  function initialOf(name) {
    const s = String(name || '?').trim();
    return (s[0] || '?').toUpperCase();
  }
  function serverColor(name) {
    let h = 0;
    for (const ch of String(name || '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return 'sv-' + (h % 6);
  }
  function showToast(text, tone) {
    const el = document.getElementById('toast');
    el.textContent = String(text || '');
    el.classList.toggle('error', tone === 'error');
    el.classList.add('show');
    clearTimeout(el._timer);
    el._timer = setTimeout(() => el.classList.remove('show'), 2400);
  }
  function setBusy(button, busy) { if (button) button.disabled = Boolean(busy); }
  async function copyText(text, label) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text);
      else {
        const ta = document.createElement('textarea');
        ta.value = text; document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); ta.remove();
      }
      showToast(label ? `${label}已复制` : '已复制');
    } catch {
      showToast('复制失败，请长按手动复制', 'error');
    }
  }

  function isMobileClient() {
    return Boolean(window.cindyMobile) || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '') || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches && window.innerWidth < 900);
  }

  // ---------- RPC over BroadcastChannel ----------
  function newReqId() { return 'r_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8); }
  async function wakeBrain() {
    if (window.cindyMobile) return; // mobile host blocks /wake; the computer-side logic page is resident
    try { await fetch('/wake'); } catch {}
  }
  function rpc(action, payload, opts) {
    opts = opts || {};
    const requestId = opts.requestId || newReqId();
    const timeoutMs = opts.timeoutMs || 30000;
    return new Promise((resolve, reject) => {
      let settled = false;
      let attempts = 0;
      let retryTimer = null;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (retryTimer) clearInterval(retryTimer);
        rpcPending.delete(requestId);
        reject(new Error('请求超时，请确认运行 Cindy 的电脑端审批网关与插件逻辑页正在运行'));
      }, timeoutMs);
      rpcPending.set(requestId, (msg) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (retryTimer) clearInterval(retryTimer);
        rpcPending.delete(requestId);
        if (msg.ok) resolve(msg.data);
        else reject(new Error(msg.error || '操作失败'));
      });
      const sendOnce = () => {
        if (settled) return;
        attempts += 1;
        try { bc.postMessage({ type: 'req', requestId, action, payload: payload || {} }); } catch {}
        if (attempts >= 5 && retryTimer) clearInterval(retryTimer);
      };
      wakeBrain().finally(sendOnce);
      retryTimer = setInterval(sendOnce, 700);
    });
  }
  bc.onmessage = (ev) => {
    const msg = ev.data;
    if (!msg || msg.type !== 'res' || !msg.requestId) return;
    const fn = rpcPending.get(msg.requestId);
    if (fn) fn(msg);
  };

  // Ensure the host vault holds a random key used to encrypt Cloudflare CLI credentials at rest.
  async function ensureCloudflareVaultKey() {
    try {
      const res = await fetch('/secrets', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      const list = Array.isArray(data) ? data : (data && Array.isArray(data.secrets) ? data.secrets : []);
      const existing = list.find((item) => item && item.key === 'cloudflare_key');
      if (existing && existing.saved) return;
      const bytes = new Uint8Array(32);
      crypto.getRandomValues(bytes);
      let bin = '';
      for (const b of bytes) bin += String.fromCharCode(b);
      const value = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const put = await fetch('/secrets/cloudflare_key', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value }),
      });
      if (put.ok) bc.postMessage({ type: 'settings-changed', key: 'cloudflare_key' });
    } catch {}
  }

  // ---------- data loaders ----------
  let snapshotPromise = null;
  function fetchSnapshot() {
    if (snapshotPromise) return snapshotPromise;
    snapshotPromise = (async () => {
      try {
        const snap = await rpc('snapshot', {}, { timeoutMs: 12000 });
        state.connected = true;
        applySnapshot(snap);
      } catch (err) {
        state.connected = false;
        renderTop();
      }
    })().finally(() => { snapshotPromise = null; });
    return snapshotPromise;
  }
  async function refreshAfterAction() {
    await fetchSnapshot();
    await fetchSnapshot();
    if (state.tab === 'overview') loadStats(true);
  }
  function pendingSignature(snap) {
    if (!snap) return '';
    return JSON.stringify({
      p: (snap.pending || []).map((p) => [
        p.id, p.tool, p.argsHash, p.createdAt, p.expiresAt, p.waiting,
        p.rule && p.rule.allowLease, p.rule && p.rule.allowPermanent,
      ]),
      o: (snap.oauthPending || []).map((o) => [o.id, o.clientName, o.redirectUri, o.createdAt, o.expiresAt]),
    });
  }
  function overviewSignature(snap) {
    if (!snap) return '';
    return JSON.stringify([
      snap.paused, snap.stats, snap.globalBypass && [snap.globalBypass.active, snap.globalBypass.until],
      (snap.clients || []).map((c) => [c.id, c.name, c.enabled, c.callCount, c.lastSeenAt, Boolean(c.oauth)]),
      (snap.pending || []).map((p) => [p.id, p.createdAt]),
      (snap.oauthPending || []).map((o) => [o.id, o.createdAt]),
      (snap.recentAudit || []).slice(0, 6).map((a) => [a.id, a.status, a.decision]),
      (snap.grants || []).length,
    ]);
  }
  function applySnapshot(snap) {
    state.snap = snap;
    state.pendingSig = pendingSignature(snap);
    state.overviewSig = overviewSignature(snap);
    const bypassSig = JSON.stringify(snap.globalBypass || null);
    const bypassChanged = bypassSig !== state.bypassSig;
    state.bypassSig = bypassSig;
    renderTop();
    if (bypassChanged) {
      if (state.tab === 'config') renderConfigPane();
      else if (state.tab === 'rules') renderRulesPane();
      else if (state.tab === 'pending') renderPending();
      else if (state.tab === 'overview') renderOverview();
    }
    if (state.tab === 'pending' && state.pendingSig !== state.lastRenderedPendingSig) {
      renderPending();
    }
    if (state.tab === 'overview' && state.overviewSig !== state.lastRenderedOverviewSig) {
      renderOverview();
    }
    if (state.tab === 'history') loadAudit(false);
  }
  async function loadConfig(force) {
    if (state.configLoading) return;
    if (!force && state.config && Date.now() - state.configLoadedAt < 15000) return;
    state.configLoading = true;
    try {
      state.config = await rpc('config_get', {}, { timeoutMs: 15000 });
      state.configLoadedAt = Date.now();
      state.configError = '';
    } catch (err) {
      state.configError = String((err && err.message) || err);
    } finally {
      state.configLoading = false;
      if (state.tab === 'config') renderConfigPane();
      else if (state.tab === 'overview') renderOverview();
      else if (state.tab === 'clients') renderClients();
    }
  }
  async function loadTools(force) {
    if (state.toolsLoading) return;
    if (!force && state.tools && Date.now() - state.toolsLoadedAt < 60000) return;
    state.toolsLoading = true;
    state.toolsError = '';
    if (state.tab === 'rules') renderRulesPane();
    try {
      const res = await rpc('tools', {}, { timeoutMs: 25000 });
      state.tools = res;
      state.toolsLoadedAt = Date.now();
      state.toolsError = res && res.error ? String(res.error) : '';
    } catch (err) {
      state.toolsError = String((err && err.message) || err);
    } finally {
      state.toolsLoading = false;
      if (state.tab === 'rules') renderRulesPane();
      else if (state.tab === 'overview') renderOverview();
    }
  }
  async function loadStats(force) {
    if (state.statsLoading) return;
    if (!force && state.statsData && Date.now() - state.statsLoadedAt < 10000) return;
    state.statsLoading = true;
    try {
      state.statsData = await rpc('stats', {}, { timeoutMs: 15000 });
      state.statsLoadedAt = Date.now();
      state.statsError = '';
    } catch (err) {
      state.statsError = String((err && err.message) || err);
    } finally {
      state.statsLoading = false;
      if (state.tab === 'overview') renderOverview();
    }
  }
  function serviceInfo(key) {
    if (!state.service) return null;
    if (state.service.services) return state.service.services[key] || null;
    return state.service[key] || null;
  }
  function serviceStateText(svc) {
    if (!svc) return state.serviceLoading ? '检查中…' : '未知';
    if (svc.running) return svc.pid ? `运行中 · PID ${svc.pid}` : '运行中';
    if (svc.starting) return '正在启动…';
    return '已停止';
  }
  function tunnelStateText(tun) {
    if (!tun) return state.serviceLoading ? '检查中…' : '未知';
    if (tun.running) return tun.mode === 'quick' ? '快速隧道运行中' : '命名隧道运行中';
    if (tun.configured) return '已配置 · 未运行';
    if (tun.loginState === 'waiting') return '等待 Cloudflare 登录';
    return '未配置';
  }
  async function loadServiceStatus(force) {
    if (state.serviceLoading) return;
    if (!force && state.service && Date.now() - state.serviceLoadedAt < 3000) return;
    state.serviceLoading = true;
    try {
      state.service = await rpc('service_status', {}, { timeoutMs: 15000 });
      state.serviceError = '';
    } catch (err) {
      state.serviceError = String((err && err.message) || err);
    } finally {
      state.serviceLoading = false;
      state.serviceLoadedAt = Date.now();
      renderTop();
      if (state.tab === 'config') renderConfigPane();
      else if (state.tab === 'tunnel') {
        const sig = tunnelSignature(state.service);
        if (sig !== state.lastRenderedTunnelSig) renderTunnelPane();
      } else if (state.tab === 'overview') renderOverview();
    }
  }
  async function loadAudit(force) {
    if (state.auditLoading) return;
    if (!force && state.audit && Date.now() - state.auditLoadedAt < 4000) return;
    state.auditLoading = true;
    try {
      const res = await rpc('audit', { limit: 300 }, { timeoutMs: 15000 });
      state.audit = res;
      state.auditLoadedAt = Date.now();
      const sig = JSON.stringify((res.entries || []).slice(0, 15));
      if (state.tab === 'history' && (force || sig !== state.auditSig || !state.auditSig)) {
        state.auditSig = sig;
        renderHistoryList();
      }
    } catch (err) {
      if (state.tab === 'history') showToast(String((err && err.message) || err), 'error');
    } finally {
      state.auditLoading = false;
    }
  }

  // ---------- top / nav ----------
  function syncBypassModal() {
    const modal = document.getElementById('bypassModal');
    if (!modal || modal.classList.contains('hidden')) return;
    const snap = state.snap;
    const bypass = Boolean(snap && snap.globalBypass && snap.globalBypass.active);
    const status = document.getElementById('bypassModalStatus');
    if (status) {
      status.textContent = bypass
        ? `全局临时放行中 · 剩余 ${timeLeftText(snap.globalBypass.until)}。可延长时间或立即关闭。`
        : '开启后，所有工具调用直接放行，无需逐条审批。';
    }
    const offRow = document.getElementById('bypassModalOffRow');
    if (offRow) offRow.classList.toggle('hidden', !bypass);
  }
  function openBypassModal() {
    const modal = document.getElementById('bypassModal');
    const input = document.getElementById('bypassModalCustom');
    if (input) input.value = '';
    if (modal) modal.classList.remove('hidden');
    syncBypassModal();
  }
  function closeBypassModal() {
    const modal = document.getElementById('bypassModal');
    if (modal) modal.classList.add('hidden');
  }
  function renderTop() {
    const snap = state.snap;
    const meta = TAB_META[state.tab] || TAB_META.overview;
    document.getElementById('pageTitle').textContent = meta[0];
    document.getElementById('pageSub').textContent = meta[1];
    const dot = document.getElementById('connDot');
    dot.classList.toggle('online', state.connected);
    dot.classList.toggle('offline', !state.connected);
    const paused = !!(snap && snap.paused);
    const bypass = !!(snap && snap.globalBypass && snap.globalBypass.active);
    const bypassPill = document.getElementById('bypassPill');
    if (bypassPill) {
      bypassPill.classList.toggle('hidden', !bypass);
      bypassPill.textContent = bypass ? `全部放行 · ${timeLeftText(snap.globalBypass.until)}` : '';
    }
    const sideBypassCard = document.getElementById('sideBypassCard');
    const sideBypassToggle = document.getElementById('sideBypassToggle');
    if (sideBypassCard) sideBypassCard.classList.toggle('active', bypass);
    if (sideBypassToggle) {
      sideBypassToggle.classList.toggle('on', bypass);
      sideBypassToggle.setAttribute('aria-checked', bypass ? 'true' : 'false');
      sideBypassToggle.disabled = !state.connected || !snap;
    }
    const sideBypassSub = document.getElementById('sideBypassSub');
    if (sideBypassSub) {
      sideBypassSub.textContent = !state.connected || !snap
        ? '网关未连接'
        : (bypass ? `放行中 · 剩余 ${timeLeftText(snap.globalBypass.until)}` : '已关闭 · 工具调用按规则审批');
    }
    syncBypassModal();
    document.getElementById('pausedPill').classList.toggle('hidden', !paused);
    document.getElementById('sidePaused').classList.toggle('hidden', !paused);
    const gwSvc = serviceInfo('gateway');
    let sideTitle;
    let sideSub;
    if (state.connected) {
      sideTitle = paused ? '网关运行中 · 已暂停' : '网关运行中';
      sideSub = '本机审批网关';
    } else if (gwSvc && !gwSvc.running) {
      sideTitle = '网关已停止';
      sideSub = '配置 → 服务控制可启动';
    } else {
      sideTitle = '未连接网关';
      sideSub = gwSvc && gwSvc.running ? '网关运行中，正在连接…' : '正在检查服务状态…';
    }
    document.getElementById('sideStatusTitle').textContent = sideTitle;
    document.getElementById('sideStatusSub').textContent = sideSub;
    const count = snap ? ((Array.isArray(snap.pending) ? snap.pending.length : 0) + (Array.isArray(snap.oauthPending) ? snap.oauthPending.length : 0)) : 0;
    const badge = document.getElementById('navPendingCount');
    badge.textContent = String(count);
    badge.classList.toggle('hidden', count === 0);
    document.querySelectorAll('.nav-btn').forEach((el) => el.classList.toggle('active', el.dataset.tab === state.tab));
  }

  // ---------- shared derivations ----------
  function clientLookup() {
    const map = {};
    for (const c of (state.snap && state.snap.clients) || []) map[c.id] = c;
    return map;
  }
  function serverStats() {
    const tools = (state.tools && Array.isArray(state.tools.tools)) ? state.tools.tools : [];
    const map = new Map();
    for (const t of tools) {
      const key = t.server || 'magpie';
      if (!map.has(key)) map.set(key, { name: key, total: 0, auto: 0, ask: 0, block: 0, hard: 0 });
      const s = map.get(key);
      s.total += 1;
      if (t.hardBlocked) s.hard += 1;
      else {
        const mode = (t.effective && t.effective.mode) || 'ask';
        if (mode === 'auto') s.auto += 1;
        else if (mode === 'block') s.block += 1;
        else s.ask += 1;
      }
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  }
  function decisionLabel(d) {
    const map = { auto: '自动放行', bypass: '全局放行', once: '仅本次', lease: '时间租约', permanent: '永久允许', denied: '已拒绝', blocked: '已禁止', paused: '已暂停', expired: '已过期', pending_full: '队列已满' };
    return map[d] || d || '—';
  }
  function decisionClass(d) {
    if (d === 'auto' || d === 'permanent') return 'chip-auto';
    if (d === 'bypass') return 'chip-perm';
    if (d === 'once') return 'chip-once';
    if (d === 'lease') return 'chip-lease';
    if (d === 'blocked' || d === 'denied' || d === 'paused' || d === 'pending_full') return 'chip-block';
    return 'chip-neutral';
  }
  function statusLabel(s) {
    const map = { ok: '成功', tool_error: '工具返回错误', error: '调用失败', denied: '已拒绝', blocked: '已禁止', paused: '已暂停', expired: '已过期', pending_full: '队列已满' };
    return map[s] || s || '—';
  }
  function modeLabel(mode) {
    return mode === 'auto' ? '自动放行' : mode === 'block' ? '禁止' : '需审批';
  }
  function endpointUrl() {
    return (state.config && state.config.config && state.config.config.publicEndpoint) || '';
  }

  // ---------- Overview ----------
  function renderOverview() {
    const pane = document.getElementById('pane-overview');
    state.lastRenderedOverviewSig = state.overviewSig;
    const snap = state.snap;
    if (!snap) {
      if (!state.service && !state.serviceLoading && !state.serviceError) loadServiceStatus(false);
      const gw = serviceInfo('gateway');
      const stopped = gw && !gw.running;
      const title = stopped ? '网关已停止' : (state.service ? '正在连接本机网关…' : '正在检查网关服务…');
      const sub = stopped
        ? '外部访问当前已断开。可直接在这里重新启动网关，或在「配置 → 网关服务」启停网关。'
        : (gw && gw.running ? '网关进程正在运行，正在唤醒电子脑并读取数据…' : (state.serviceError ? `读取服务状态失败：${esc(state.serviceError)}` : '正在通过插件 Node 进程读取网关服务状态。'));
      pane.innerHTML = `<div class="card">
        <div class="card-head"><h3>${esc(title)}</h3><span class="chip ${stopped ? 'chip-block' : 'chip-ask'}">${stopped ? '已停止' : '检查中'}</span></div>
        <div class="card-sub" style="margin-bottom:12px">${sub}</div>
        <div class="btn-row">
          ${stopped ? '<button class="btn btn-primary" data-action="service-action" data-service="gateway" data-op="start">启动审批网关</button>' : ''}
          <button class="btn btn-soft" data-action="goto-tab" data-tab="config">服务控制与配置</button>
          <button class="btn btn-soft" data-action="service-refresh">重新检查服务</button>
        </div>
      </div>`;
      return;
    }
    const gwSvc = serviceInfo('gateway');
    const gatewayUp = !gwSvc || gwSvc.running;
    if (!state.tools && !state.toolsLoading && !state.toolsError && gatewayUp) loadTools(false);
    if (!state.config && !state.configLoading && !state.configError && gatewayUp) loadConfig(false);
    if (!state.statsData && !state.statsLoading && !state.statsError && gatewayUp) loadStats(false);

    const stats = snap.stats || {};
    const pending = snap.pending || [];
    const oauthPending = Array.isArray(snap.oauthPending) ? snap.oauthPending : [];
    const pendingTotal = pending.length + oauthPending.length;
    const clients = snap.clients || [];
    const cfg = state.config;
    const upstream = cfg && cfg.upstream ? cfg.upstream : null;
    const tunnel = serviceInfo('tunnel');
    const endpoint = endpointUrl();
    const servers = serverStats();
    const toolCount = servers.reduce((n, s) => n + s.total, 0);
    const autoCount = servers.reduce((n, s) => n + s.auto, 0);
    const askCount = servers.reduce((n, s) => n + s.ask, 0);
    const blockCount = servers.reduce((n, s) => n + s.block + s.hard, 0);
    const totalForBar = Math.max(1, toolCount);
    const deniedCount = (Number(stats.denied) || 0) + (Number(stats.blocked) || 0);

    const tunnelLabel = tunnel && tunnel.running
      ? `隧道运行中${tunnel.quickUrl || tunnel.hostname ? ` → ${esc(tunnel.quickUrl || tunnel.hostname)}` : ''}`
      : (tunnel && tunnel.configured ? '隧道已配置 · 未运行' : '隧道未配置');
    const bypassActive = Boolean(snap.globalBypass && snap.globalBypass.active);
    const statusChips = `
      <span class="status-chip"><span class="conn-dot ${state.connected ? 'online' : 'offline'}"></span>网关${state.connected ? '运行中' : '未连接'}</span>
      <span class="status-chip"><span class="conn-dot ${upstream ? (upstream.ok ? 'online' : 'offline') : ''}"></span>Magpie 上游${upstream ? (upstream.ok ? `在线 ${upstream.latencyMs}ms` : '离线') : '检查中'}</span>
      <span class="status-chip">${tunnelLabel}</span>
      ${bypassActive ? `<span class="status-chip" style="color:var(--g-ok)">全部放行中 · ${esc(timeLeftText(snap.globalBypass.until))}</span>` : ''}
      <span class="status-chip">${snap.paused ? '外部访问已暂停' : '外部访问正常'}</span>`;

    const oauthMini = oauthPending.slice(0, 3).map((o) => `<div class="mini-row">
          <div class="avatar">${esc(initialOf(o.clientName))}</div>
          <div class="mini-main"><div class="mini-title">${esc(o.clientName || 'OAuth 客户端')} · OAuth 接入</div><div class="mini-sub">${esc(o.redirectUri)}</div></div>
          <button class="btn btn-primary btn-mini" data-action="goto-tab" data-tab="pending">审核</button>
        </div>`).join('');
    const pendingPreview = pendingTotal
      ? `<div class="mini-list">${oauthMini}${pending.slice(0, Math.max(1, 3 - oauthPending.length)).map((p) => `<div class="mini-row">
          <div class="avatar">${esc(initialOf(p.clientName))}</div>
          <div class="mini-main"><div class="mini-title">${esc(p.clientName)} · ${esc(p.tool)}</div><div class="mini-sub">${esc(timeLeftText(p.expiresAt))} · 等待你确认</div></div>
          <button class="btn btn-primary btn-mini" data-action="goto-tab" data-tab="pending">处理</button>
        </div>`).join('')}</div>`
      : `<div class="empty" style="padding:18px"><strong>没有等待审批的请求</strong><span>外部 agent 调用需要审批的工具或发起 OAuth 接入时会停在这里等你决定。</span></div>`;

    const clientsPreview = clients.length
      ? `<div class="mini-list">${clients.slice(0, 4).map((c) => `<div class="mini-row">
          <div class="avatar">${esc(initialOf(c.name))}</div>
          <div class="mini-main"><div class="mini-title">${esc(c.name)}</div><div class="mini-sub">${c.enabled !== false ? '已启用' : '已暂停'} · ${Number(c.callCount) || 0} 次调用 · ${esc(fmtRelative(c.lastSeenAt))}</div></div>
          <span class="chip ${c.enabled !== false ? 'chip-auto' : 'chip-block'}">${c.enabled !== false ? '启用' : '暂停'}</span>
        </div>`).join('')}</div>`
      : `<div class="empty" style="padding:18px"><strong>还没有外部客户端</strong><span>创建令牌后配置到 ChatGPT / Gemini 等 MCP 连接器。</span></div>`;

    const serverModes = snap.serverModes || {};
    const serverCards = servers.length
      ? `<div class="server-grid">${servers.map((s) => {
          const sm = serverModes[s.name];
          const modeText = sm ? ` · 服务策略：${modeLabel(sm)}` : '';
          return `<button class="server-card" data-action="open-server-rules" data-server="${esc(s.name)}" title="配置 ${esc(s.name)} 的规则">
          <span class="server-badge ${serverColor(s.name)}">${esc(initialOf(s.name))}</span>
          <span class="server-meta"><span class="server-name">${esc(s.name)}</span><span class="server-sub">${s.total} 个工具 · 自动 ${s.auto} · 审批 ${s.ask} · 禁止 ${s.block + s.hard}${esc(modeText)}</span></span>
          <span class="server-go">配置</span>
        </button>`;
        }).join('')}</div>`
      : state.toolsLoading
        ? `<div class="empty" style="padding:18px"><span class="spinner"></span>正在读取 MCP 服务与工具目录…</div>`
        : `<div class="empty" style="padding:18px"><strong>尚未读取到工具目录</strong>${state.toolsError ? `<span>${esc(state.toolsError)}</span>` : ''}<button class="btn btn-soft btn-mini" data-action="reload-tools">重试</button></div>`;

    const usage = state.statsData;
    const trendHtml = !usage
      ? `<div class="empty" style="padding:18px"><strong>${state.statsLoading ? '正在统计…' : '暂无统计数据'}</strong>${state.statsError ? `<span>${esc(state.statsError)}</span>` : ''}</div>`
      : (() => {
          const days = Array.isArray(usage.days) ? usage.days : [];
          const max = Math.max(1, ...days.map((d) => Number(d.total) || 0));
          const cols = days.map((d) => {
            const total = Number(d.total) || 0;
            const pct = total > 0 ? Math.max(5, Math.round(total / max * 100)) : 0;
            return `<div class="chart-col" title="${esc(d.date)}：共 ${total} 次，允许 ${Number(d.allowed) || 0}，拒绝/禁止 ${Number(d.denied) || 0}">
              <div class="chart-val">${total || ''}</div>
              <div class="chart-bar-wrap"><div class="chart-bar ${total ? '' : 'zero'}" style="height:${pct}%"></div></div>
              <div class="chart-label">${esc(d.label || d.date)}</div>
            </div>`;
          }).join('');
          return `<div class="chart">${cols}</div><div class="legend" style="margin-top:6px"><span>统计最近 ${Number(usage.historyCount) || 0} 条审计记录；柱高为每日总调用</span></div>`;
        })();
    const byServer = usage && Array.isArray(usage.byServer) ? usage.byServer.slice(0, 7) : [];
    const maxServer = Math.max(1, ...byServer.map((s) => Number(s.total) || 0));
    const byServerHtml = byServer.length
      ? `<div class="hbar-list">${byServer.map((s) => `<div class="hbar-row">
          <span class="hbar-name" title="${esc(s.server)}">${esc(s.server)}</span>
          <span class="hbar-track"><span class="hbar-fill" style="width:${Math.max(4, Math.round((Number(s.total) || 0) / maxServer * 100))}%"></span></span>
          <span class="hbar-val">${Number(s.total) || 0}</span>
        </div>`).join('')}</div>`
      : `<div class="empty" style="padding:18px"><strong>暂无服务调用统计</strong><span>外部调用经过网关后会按 MCP 服务汇总在这里。</span></div>`;

    const recent = Array.isArray(snap.recentAudit) ? snap.recentAudit.slice(0, 6) : [];
    const recentHtml = recent.length
      ? `<div class="mini-list">${recent.map((e) => `<div class="mini-row">
          <span class="chip ${decisionClass(e.decision)}">${esc(decisionLabel(e.decision))}</span>
          <div class="mini-main"><div class="mini-title">${esc(e.tool)}</div><div class="mini-sub">${esc(e.clientName || '未知客户端')} · ${esc(statusLabel(e.status))} · ${esc(fmtDuration(e.durationMs))}</div></div>
          <span class="mini-time">${esc(fmtShortTime(e.ts))}</span>
        </div>`).join('')}</div>`
      : `<div class="empty" style="padding:18px"><strong>还没有调用记录</strong><span>外部客户端调用通过网关后会记录在这里。</span></div>`;

    pane.innerHTML = `
      <div class="hero">
        <div class="hero-top">
          <div>
            <div class="hero-title">Magpie MCP Hub</div>
            <h2>${snap.paused ? '外部访问已暂停' : '本机 MCP 服务运行中'}</h2>
          </div>
          <div class="hero-chips">${statusChips}</div>
        </div>
        <div class="hero-url-row">
          <div class="url-box"><span>${endpoint ? esc(endpoint) : '尚未配置公网地址，请在「隧道」页完成配置'}</span></div>
          <button class="btn btn-soft" data-action="copy" data-copy="${esc(endpoint)}" data-copy-label="MCP URL " ${endpoint ? '' : 'disabled'}>复制 URL</button>
        </div>
        <div class="hero-actions">
          <button class="btn btn-primary" data-action="goto-tab" data-tab="pending">${pendingTotal ? `处理待审批（${pendingTotal}）` : '打开待审批'}</button>
          <button class="btn ${bypassActive ? 'btn-ok' : 'btn-soft'}" data-action="bypass-open">${bypassActive ? `全部放行中 · ${esc(timeLeftText(snap.globalBypass.until))}` : '全局临时放行'}</button>
          <button class="btn btn-soft" data-action="goto-tab" data-tab="tunnel">隧道设置</button>
          <button class="btn btn-soft" data-action="goto-tab" data-tab="config">网关与配置</button>
          <button class="btn ${snap.paused ? 'btn-ok' : 'btn-danger'}" data-action="pause-toggle">${snap.paused ? '恢复外部调用' : '暂停外部调用'}</button>
        </div>
      </div>

      <div class="stat-grid">
        <div class="stat-card"><div class="stat-label">总调用</div><div class="stat-value">${Number(stats.total) || 0}</div><div class="stat-foot">经网关的外部调用</div></div>
        <div class="stat-card"><div class="stat-label">已允许</div><div class="stat-value">${Number(stats.allowed) || 0}</div><div class="stat-foot">自动放行 ${Number(stats.autoAllowed) || 0} 次</div></div>
        <div class="stat-card"><div class="stat-label">拒绝 / 禁止</div><div class="stat-value">${deniedCount}</div><div class="stat-foot">含暂停与队列已满</div></div>
        <div class="stat-card"><div class="stat-label">待审批</div><div class="stat-value" style="color:${pendingTotal ? 'var(--g-warn)' : 'inherit'}">${pendingTotal}</div><div class="stat-foot">工具审批 ${pending.length}${oauthPending.length ? ` · OAuth ${oauthPending.length}` : ''}</div></div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head"><h3>待审批</h3><button class="btn btn-ghost btn-mini" data-action="goto-tab" data-tab="pending">全部 ${pendingTotal ? `(${pendingTotal})` : ''}</button></div>
          ${pendingPreview}
        </div>
        <div class="card">
          <div class="card-head"><h3>客户端</h3><button class="btn btn-ghost btn-mini" data-action="goto-tab" data-tab="clients">管理客户端</button></div>
          ${clientsPreview}
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <h3>MCP 服务与工具（${servers.length} 个服务 · ${toolCount} 个工具）</h3>
          <button class="btn btn-soft btn-mini" data-action="goto-tab" data-tab="rules">配置规则</button>
        </div>
        <div class="bar-track">
          <div class="bar-seg bar-auto" style="width:${(autoCount / totalForBar * 100).toFixed(1)}%"></div>
          <div class="bar-seg bar-ask" style="width:${(askCount / totalForBar * 100).toFixed(1)}%"></div>
          <div class="bar-seg bar-block" style="width:${(blockCount / totalForBar * 100).toFixed(1)}%"></div>
        </div>
        <div class="legend">
          <span><i class="legend-dot bar-auto"></i>自动放行 <b>${autoCount}</b></span>
          <span><i class="legend-dot bar-ask"></i>需审批 <b>${askCount}</b></span>
          <span><i class="legend-dot bar-block"></i>禁止 / 硬禁止 <b>${blockCount}</b></span>
          <span>默认策略：<b>${esc(modeLabel(snap.defaultMode || 'ask'))}</b></span>
        </div>
        <div style="margin-top:10px">${serverCards}</div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head"><h3>近 7 日调用</h3><span class="card-sub">每日调用量</span></div>
          ${trendHtml}
        </div>
        <div class="card">
          <div class="card-head"><h3>按 MCP 服务</h3><span class="card-sub">调用次数</span></div>
          ${byServerHtml}
        </div>
      </div>

      <div class="card">
        <div class="card-head"><h3>最近调用</h3><button class="btn btn-ghost btn-mini" data-action="goto-tab" data-tab="history">全部审计日志</button></div>
        ${recentHtml}
      </div>`;
  }

  // ---------- Pending ----------
  function renderPending() {
    const pane = document.getElementById('pane-pending');
    const snap = state.snap;
    state.lastRenderedPendingSig = state.pendingSig;
    if (!snap) {
      pane.innerHTML = `<div class="empty"><strong>正在连接审批网关…</strong></div>`;
      return;
    }
    const pending = Array.isArray(snap.pending) ? snap.pending : [];
    const oauthPending = Array.isArray(snap.oauthPending) ? snap.oauthPending : [];
    const clients = clientLookup();
    const cards = pending.length ? pending.map((p) => {
      const c = clients[p.clientId] || {};
      const info = c.lastClientInfo && c.lastClientInfo.name ? `${c.lastClientInfo.name}${c.lastClientInfo.version ? ' ' + c.lastClientInfo.version : ''}` : '';
      const metaParts = [];
      if (info) metaParts.push(info);
      if (c.lastIp) metaParts.push(c.lastIp);
      metaParts.push(fmtShortTime(p.createdAt));
      const server = p.tool.includes('__') ? p.tool.split('__')[0] : 'magpie';
      const rule = p.rule || { allowLease: true, allowPermanent: true };
      const busy = state.busyKeys.has(p.id);
      const draftReason = state.reasonDrafts[p.id] || '';
      const leaseButtons = rule.allowLease === false ? '' : `
        <button class="btn btn-soft" data-action="approve" data-kind="lease" data-minutes="10" data-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>允许 10 分钟</button>
        <button class="btn btn-soft" data-action="approve" data-kind="lease" data-minutes="60" data-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>允许 1 小时</button>`;
      const permButton = rule.allowPermanent === false ? '' : `
        <button class="btn btn-warn" data-action="approve" data-kind="permanent" data-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>永久允许</button>`;
      return `<article class="card pending-card" data-pending-id="${esc(p.id)}">
        <div class="pending-head">
          <div class="avatar" aria-hidden="true">${esc(initialOf(p.clientName))}</div>
          <div class="pending-who">
            <div class="who-line"><strong>${esc(p.clientName || '未知客户端')}</strong><span class="chip chip-ask">需审批</span></div>
            <div class="who-meta">${esc(metaParts.join(' · '))}</div>
          </div>
          <span class="countdown" data-expires="${Number(p.expiresAt) || 0}">${esc(timeLeftText(p.expiresAt))}</span>
        </div>
        <div class="tool-line"><code class="tool-name">${esc(p.tool)}</code><span class="chip chip-neutral">${esc(server)}</span></div>
        ${p.toolDescription ? `<p class="tool-desc">${esc(p.toolDescription)}</p>` : ''}
        <div><div class="args-label">调用参数</div><pre class="args-pre">${esc(p.argsText || '{}')}</pre></div>
        <div class="approval-actions">
          <input class="reason-input" data-reason-id="${esc(p.id)}" type="text" maxlength="200" placeholder="拒绝原因（可选）" value="${esc(draftReason)}" aria-label="拒绝原因">
          <div class="btn-row">
            <button class="btn btn-danger" data-action="deny" data-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>拒绝</button>
            <button class="btn btn-primary" data-action="approve" data-kind="once" data-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>仅本次允许</button>
            ${leaseButtons}${permButton}
          </div>
        </div>
      </article>`;
    }).join('') : `<div class="empty"><strong>一切安静</strong><span>当前没有等待审批的外部调用。外部 agent 调用需要审批的工具时会实时出现在这里。</span></div>`;

    const bypassActive = Boolean(snap.globalBypass && snap.globalBypass.active);
    const bypassNote = bypassActive ? `<div class="note info"><span><strong>全局临时放行中</strong>（剩余 ${esc(timeLeftText(snap.globalBypass.until))}）：所有工具调用直接放行，不再需要审批；run_code 仍禁止，紧急暂停仍优先。OAuth 接入申请仍需批准。</span></div>` : '';
    const grants = Array.isArray(snap.grants) ? snap.grants : [];
    const grantsHtml = grants.length ? `<div class="card">
      <div class="card-head"><h3>生效中的授权</h3><span class="card-sub">${grants.length} 项 · 可随时撤销</span></div>
      ${grants.map((g) => {
        const kindClass = g.kind === 'permanent' ? 'chip-perm' : 'chip-lease';
        const kindLabel = g.kind === 'permanent' ? '永久允许' : '时间租约';
        const expireText = g.kind === 'permanent' ? '永久有效' : timeLeftText(g.expiresAt);
        return `<div class="grant-row">
          <div class="grant-info"><div class="grant-tool">${esc(g.tool)}</div><div class="grant-meta">${esc(clientNameById(g.clientId))} · <span class="chip ${kindClass}">${kindLabel}</span> · <span data-grant-expires="${Number(g.expiresAt) || 0}">${esc(expireText)}</span></div></div>
          <button class="btn btn-soft btn-mini" data-action="grant-revoke" data-id="${esc(g.id)}">撤销授权</button>
        </div>`;
      }).join('')}
    </div>` : '';

    const oauthCards = oauthPending.length ? `<div class="card">
      <div class="card-head"><h3>OAuth 接入申请</h3><span class="card-sub">${oauthPending.length} 个客户端等待授权接入</span></div>
      <div class="note info" style="margin-bottom:10px"><span>ChatGPT / Gemini 等只支持 OAuth 的 MCP 客户端会发起此申请。批准后会自动创建或关联对应客户端，之后它的工具调用仍按下方工具审批规则处理。</span></div>
      <div class="section-gap">${oauthPending.map((o) => {
        const busy = state.busyKeys.has('oauth:' + o.id);
        return `<div class="card flat" data-oauth-id="${esc(o.id)}" style="box-shadow:none;background:var(--g-surface-2)">
          <div class="pending-head">
            <div class="avatar">${esc(initialOf(o.clientName))}</div>
            <div class="pending-who">
              <div class="who-line"><strong>${esc(o.clientName || 'OAuth 客户端')}</strong><span class="chip chip-once">OAuth 接入</span></div>
              <div class="who-meta">范围：${esc(o.scope || 'mcp')} · ${esc(fmtShortTime(o.createdAt))}</div>
            </div>
            <span class="countdown" data-expires="${Number(o.expiresAt) || 0}">${esc(timeLeftText(o.expiresAt))}</span>
          </div>
          <div><div class="args-label">回调地址 (redirect_uri)</div><pre class="args-pre">${esc(o.redirectUri)}</pre></div>
          <div class="btn-row" style="margin-top:10px">
            <button class="btn btn-danger" data-action="oauth-deny" data-id="${esc(o.id)}" ${busy ? 'disabled' : ''}>拒绝接入</button>
            <button class="btn btn-primary" data-action="oauth-approve" data-id="${esc(o.id)}" data-name="${esc(o.clientName || 'OAuth 客户端')}" ${busy ? 'disabled' : ''}>批准接入</button>
          </div>
        </div>`;
      }).join('')}</div>
    </div>` : '';
    const emptyAll = !pending.length && !oauthPending.length;
    pane.innerHTML = `${bypassNote}<div class="note warn"><span><strong>只批准你预期的请求。</strong>请以页面显示的客户端、工具与参数为准；调用方自己的文字说明不可信。永久允许仅建议用于低中风险工具，可随时撤销。</span></div>${oauthCards}${pending.length || !oauthCards ? cards : ''}${grantsHtml}`;
  }
  function clientNameById(id) {
    const found = ((state.snap && state.snap.clients) || []).find((c) => c.id === id);
    return found ? found.name : id;
  }

  // ---------- Clients / connection ----------
  function renderClients() {
    const pane = document.getElementById('pane-clients');
    const snap = state.snap;
    if (!snap) { pane.innerHTML = `<div class="empty"><strong>正在连接审批网关…</strong></div>`; return; }
    const gw = serviceInfo('gateway');
    if ((!gw || gw.running) && !state.config && !state.configLoading && !state.configError) loadConfig(false);
    const endpoint = endpointUrl();
    const endpointDisplay = endpoint || '未配置公网地址（请先到「隧道」页完成隧道初始化）';
    const headerExample = 'Authorization: Bearer <客户端令牌>';
    const curlExample = `curl -sS "${endpoint || '<公网 MCP 地址>'}" \\\n  -H "Authorization: Bearer <客户端令牌>" \\\n  -H "Content-Type: application/json" \\\n  -H "Accept: application/json, text/event-stream" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'`;
    const clients = Array.isArray(snap.clients) ? snap.clients : [];
    const listHtml = clients.length ? clients.map((c) => {
      const info = c.lastClientInfo && c.lastClientInfo.name ? `${c.lastClientInfo.name}${c.lastClientInfo.version ? ' ' + c.lastClientInfo.version : ''}` : '';
      const enabled = c.enabled !== false;
      return `<article class="card client-card">
        <div class="client-head">
          <div class="avatar" aria-hidden="true">${esc(initialOf(c.name))}</div>
          <div style="min-width:0">
            <div class="client-name">${esc(c.name)}</div>
            <div class="client-meta"><span class="chip ${enabled ? 'chip-auto' : 'chip-block'}">${enabled ? '已启用' : '已暂停'}</span>${c.oauth ? '<span class="chip chip-once">OAuth 接入</span>' : ''}<span>调用 ${Number(c.callCount) || 0} 次</span></div>
          </div>
        </div>
        <div class="client-meta">
          <span>最近连接：${esc(fmtRelative(c.lastSeenAt))}</span>
          ${c.lastIp ? `<span>来源 IP：${esc(c.lastIp)}</span>` : ''}
          ${info ? `<span>客户端标识：${esc(info)}</span>` : ''}
          <span>创建：${esc(fmtTime(Date.parse(c.createdAt) || 0))}</span>
        </div>
        <div class="client-actions">
          <button class="btn btn-soft btn-mini" data-action="client-toggle" data-id="${esc(c.id)}" data-enabled="${enabled ? 'false' : 'true'}">${enabled ? '暂停此客户端' : '重新启用'}</button>
          ${c.hasToken === false ? '' : `<button class="btn btn-soft btn-mini" data-action="client-rotate" data-id="${esc(c.id)}" data-name="${esc(c.name)}">轮换令牌</button>`}
          <button class="btn btn-danger btn-mini" data-action="client-delete" data-id="${esc(c.id)}" data-name="${esc(c.name)}">删除客户端</button>
        </div>
      </article>`;
    }).join('') : `<div class="empty"><strong>还没有外部客户端</strong><span>创建一个令牌后，把它配置到 ChatGPT / Gemini 的 MCP 连接器里。</span></div>`;

    pane.innerHTML = `<div class="card">
      <div class="card-head"><h3>连接信息</h3><span class="card-sub">外部 agent 接入本机 MCP 服务</span></div>
      <div class="connect-row">
        <div class="connect-box">
          <div class="connect-label">MCP URL（Streamable HTTP）</div>
          <div class="connect-code">${esc(endpointDisplay)}</div>
        </div>
        <div class="connect-box">
          <div class="connect-label">认证请求头</div>
          <div class="connect-code">${esc(headerExample)}</div>
        </div>
      </div>
      <div class="connect-box" style="margin-top:8px">
        <div class="connect-label">curl 自检模板（将 &lt;客户端令牌&gt; 替换为实际令牌）</div>
        <div class="connect-code curl">${esc(curlExample)}</div>
      </div>
      <div class="btn-row" style="margin-top:10px">
        <button class="btn btn-soft btn-mini" data-action="copy" data-copy="${esc(endpoint)}" data-copy-label="MCP URL " ${endpoint ? '' : 'disabled'}>复制 URL</button>
        <button class="btn btn-soft btn-mini" data-action="copy" data-copy="${esc(headerExample)}" data-copy-label="请求头模板">复制请求头模板</button>
        <button class="btn btn-soft btn-mini" data-action="copy" data-copy="${esc(curlExample)}" data-copy-label="curl 模板">复制 curl 自检命令</button>
        <button class="btn btn-ghost btn-mini" data-action="goto-tab" data-tab="tunnel">隧道设置</button>
      </div>
      <div class="note info" style="margin-top:10px"><span><strong>OAuth 接入（ChatGPT / Gemini 等）</strong>：只填上面的 MCP URL，无需令牌；客户端会自动发现 OAuth 并打开授权页，你在本插件「待审批」页点击「批准接入」即可。<br><strong>静态令牌接入</strong>：其他 MCP 客户端可在下方创建客户端令牌并填入请求头（<code>Authorization: Bearer &lt;令牌&gt;</code> 或 <code>x-api-key: &lt;令牌&gt;</code>）。</span></div>
    </div>
    <div class="card">
      <div class="card-head"><h3>新建客户端</h3><span class="card-sub">例如 ChatGPT、Gemini</span></div>
      <div class="form-row">
        <input class="text-input" id="clientNameInput" type="text" maxlength="60" placeholder="客户端名称" value="${esc(state.clientNameDraft)}" aria-label="客户端名称">
        <button class="btn btn-primary" data-action="client-create" id="clientCreateBtn">创建并生成令牌</button>
      </div>
    </div>
    <div class="section-gap">${listHtml}</div>`;
  }
  function showTokenModal(title, clientName, token) {
    state.modalToken = String(token || '');
    document.getElementById('modalTitle').textContent = title || '客户端令牌';
    document.getElementById('modalHint').textContent = `客户端「${clientName}」的访问令牌。把它填入客户端的 MCP 连接器请求头：Authorization: Bearer <令牌>（或 x-api-key: <令牌>）。`;
    document.getElementById('modalToken').textContent = state.modalToken;
    document.getElementById('tokenModal').classList.remove('hidden');
  }
  async function copyModalToken() {
    if (!state.modalToken) return;
    await copyText(state.modalToken, '令牌');
  }

  // ---------- Rules ----------
  function renderRulesPane() {
    const pane = document.getElementById('pane-rules');
    const snap = state.snap;
    if (!state.tools) {
      pane.innerHTML = `<div class="empty"><strong>${state.toolsLoading ? '正在读取工具目录…' : '还没有工具目录'}</strong><span>${esc(state.toolsError || '点击下方按钮从本机 Magpie 读取 MCP 服务与工具。')}</span><div style="margin-top:10px"><button class="btn btn-primary" data-action="reload-tools">${state.toolsLoading ? '加载中…' : '重新加载工具目录'}</button></div></div>`;
      return;
    }
    if (state.toolsError) {
      pane.innerHTML = `<div class="note warn"><span>工具目录加载失败：${esc(state.toolsError)}</span></div><div class="empty"><strong>无法读取规则列表</strong><button class="btn btn-primary" data-action="reload-tools">重试</button></div>`;
      return;
    }
    const defaultMode = (snap && snap.defaultMode) || 'ask';
    const tools = Array.isArray(state.tools.tools) ? state.tools.tools : [];
    const servers = serverStats();
    const pills = `<button class="pill-btn ${state.toolsServer === 'all' ? 'active' : ''}" data-action="rules-server" data-server="all">全部 <b>${tools.length}</b></button>` +
      servers.map((s) => `<button class="pill-btn ${state.toolsServer === s.name ? 'active' : ''}" data-action="rules-server" data-server="${esc(s.name)}">${esc(s.name)} <b>${s.total}</b></button>`).join('');
    const selected = state.toolsServer !== 'all' ? servers.find((s) => s.name === state.toolsServer) : null;
    const serverMode = selected && snap && snap.serverModes ? (snap.serverModes[selected.name] || null) : null;
    const serverStrategyBar = selected ? `<div class="bulk-bar">
      <div class="bulk-title"><strong>${esc(selected.name)}</strong> · 服务默认策略（无单工具规则的成员跟随）</div>
      <div class="seg">
        <button class="seg-btn ${!serverMode ? 'active' : ''}" data-action="server-mode" data-server="${esc(selected.name)}" data-mode="default">跟随全局默认</button>
        <button class="seg-btn ${serverMode === 'auto' ? 'active' : ''}" data-action="server-mode" data-server="${esc(selected.name)}" data-mode="auto">自动放行</button>
        <button class="seg-btn ${serverMode === 'ask' ? 'active' : ''}" data-action="server-mode" data-server="${esc(selected.name)}" data-mode="ask">需审批</button>
        <button class="seg-btn ${serverMode === 'block' ? 'active' : ''}" data-action="server-mode" data-server="${esc(selected.name)}" data-mode="block">禁止</button>
      </div>
    </div>` : '';
    const bulkBar = selected ? `<div class="bulk-bar">
      <div class="bulk-title"><strong>${esc(selected.name)}</strong> · ${selected.total} 个工具批量写入单工具规则</div>
      <button class="btn btn-soft btn-mini" data-action="server-bulk" data-server="${esc(selected.name)}" data-mode="ask">全部需审批</button>
      <button class="btn btn-soft btn-mini" data-action="server-bulk" data-server="${esc(selected.name)}" data-mode="auto">全部自动放行</button>
      <button class="btn btn-soft btn-mini" data-action="server-bulk" data-server="${esc(selected.name)}" data-mode="block">全部禁止</button>
      <button class="btn btn-ghost btn-mini" data-action="server-bulk" data-server="${esc(selected.name)}" data-mode="reset">清除单工具覆盖</button>
    </div>` : '';
    const bypassActive = Boolean(snap && snap.globalBypass && snap.globalBypass.active);
    const bypassNote = bypassActive ? `<div class="note warn"><span><strong>全局临时放行中</strong>（剩余 ${esc(timeLeftText(snap.globalBypass.until))}）：以下所有工具规则暂时不生效，全部直接放行（除 <code>run_code</code> 硬禁止、紧急暂停仍优先）；到期后恢复这些规则，修改会在到期后生效。</span></div>` : '';
    pane.innerHTML = `${bypassNote}<div class="note info"><span>规则实时生效：默认策略作用于所有未单独配置的工具；可按服务批量设置，也可逐工具覆盖。审批时是否提供「10 分钟 / 1 小时 / 永久允许」由每个工具的开关决定；<code>run_code</code> 永久禁止。</span></div>
      <div class="card">
        <div class="card-head"><h3>默认策略（未单独配置的工具）</h3></div>
        <div class="seg" role="group" aria-label="默认策略">
          <button class="seg-btn ${defaultMode === 'ask' ? 'active' : ''}" data-action="default-mode" data-mode="ask">需审批</button>
          <button class="seg-btn ${defaultMode === 'auto' ? 'active' : ''}" data-action="default-mode" data-mode="auto">自动放行</button>
          <button class="seg-btn ${defaultMode === 'block' ? 'active' : ''}" data-action="default-mode" data-mode="block">禁止</button>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>按服务与工具配置</h3><span class="card-sub">${servers.length} 个服务 · ${tools.length} 个工具</span></div>
        <div class="server-pills">${pills}</div>
        <div class="filters">
          <input class="search-input" id="rulesSearch" type="search" placeholder="搜索工具名或说明…" value="${esc(state.toolsQuery)}" aria-label="搜索工具">
        </div>
        ${serverStrategyBar}
        ${bulkBar}
        <div id="rulesList" class="rules-list"></div>
      </div>`;
    renderRulesList();
  }
  function renderRulesList() {
    const listEl = document.getElementById('rulesList');
    if (!listEl || !state.tools) return;
    const tools = Array.isArray(state.tools.tools) ? state.tools.tools : [];
    const q = state.toolsQuery.trim().toLowerCase();
    const filtered = tools.filter((t) => {
      if (state.toolsServer !== 'all' && t.server !== state.toolsServer) return false;
      if (!q) return true;
      return (t.name + ' ' + (t.description || '')).toLowerCase().includes(q);
    });
    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty"><strong>没有匹配的工具</strong><span>换个关键词或服务筛选试试。</span></div>`;
      return;
    }
    const shown = filtered.slice(0, state.toolsShowLimit);
    const rows = shown.map((t) => {
      const eff = t.effective || { mode: 'ask', allowLease: true, allowPermanent: true };
      const name = esc(t.name);
      if (t.hardBlocked) {
        return `<div class="rule-row">
          <div class="rule-main"><div class="rule-name-line"><span class="rule-name">${name}</span><span class="chip chip-block">永久禁止</span></div><div class="rule-desc">${esc(t.description || '')}</div></div>
          <div class="rule-controls"><span class="card-sub">网关强制禁止（会绕过逐工具审批的元工具）</span></div>
        </div>`;
      }
      const isOverride = !!t.override;
      const serverMode = t.serverMode || null;
      const mode = eff.mode || 'ask';
      const scopeChip = isOverride
        ? '<span class="chip chip-once">已单独配置</span>'
        : serverMode
          ? `<span class="chip chip-once">跟随服务：${esc(modeLabel(serverMode))}</span>`
          : '<span class="chip chip-neutral">跟随默认</span>';
      const flags = mode === 'ask' ? `<div class="rule-flags">
          <label><input type="checkbox" class="rule-lease" data-tool="${name}" ${eff.allowLease !== false ? 'checked' : ''}> 允许 10 分钟 / 1 小时租约</label>
          <label><input type="checkbox" class="rule-perm" data-tool="${name}" ${eff.allowPermanent !== false ? 'checked' : ''}> 允许永久允许</label>
        </div>` : '';
      return `<div class="rule-row" data-rule-tool="${name}">
        <div class="rule-main">
          <div class="rule-name-line"><span class="rule-name">${name}</span><span class="chip chip-neutral">${esc(t.server)}</span><span class="chip ${mode === 'auto' ? 'chip-auto' : mode === 'block' ? 'chip-block' : 'chip-ask'}">${esc(modeLabel(mode))}</span>${scopeChip}</div>
          <div class="rule-desc">${esc(t.description || '')}</div>
        </div>
        <div class="rule-controls">
          <select class="rule-mode" data-tool="${name}" aria-label="${name} 的规则">
            <option value="auto" ${mode === 'auto' ? 'selected' : ''}>自动放行（不询问）</option>
            <option value="ask" ${mode === 'ask' ? 'selected' : ''}>需审批</option>
            <option value="block" ${mode === 'block' ? 'selected' : ''}>禁止调用</option>
          </select>
          ${flags}
          ${isOverride ? `<button class="btn btn-ghost btn-mini" data-action="rule-reset" data-tool="${name}">清除单工具覆盖</button>` : ''}
        </div>
      </div>`;
    }).join('');
    const more = filtered.length > shown.length ? `<div style="text-align:center;padding-top:10px"><button class="btn btn-soft" data-action="rules-more">显示更多（还有 ${filtered.length - shown.length} 个）</button></div>` : '';
    listEl.innerHTML = rows + more;
  }
  async function saveRule(toolName, rule) {
    const res = await rpc('policy_set', { tool: toolName, rule });
    if (state.tools && Array.isArray(state.tools.tools)) {
      const item = state.tools.tools.find((t) => t.name === toolName);
      if (item) {
        item.override = (res.policy && res.policy[toolName]) || null;
        item.effective = res.effective || item.effective;
      }
    }
    showToast('规则已保存');
    renderRulesList();
  }
  async function handleRuleModeChange(selectEl) {
    const toolName = selectEl.dataset.tool;
    const row = selectEl.closest('.rule-row');
    const newMode = selectEl.value;
    const prevItem = state.tools && state.tools.tools ? state.tools.tools.find((t) => t.name === toolName) : null;
    const prevRule = prevItem && prevItem.override ? prevItem.override : null;
    let rule;
    if (newMode === 'ask') {
      const leaseBox = row && row.querySelector('.rule-lease');
      const permBox = row && row.querySelector('.rule-perm');
      const allowLease = leaseBox ? leaseBox.checked : (prevRule && prevRule.mode === 'ask' ? prevRule.allowLease !== false : true);
      const allowPermanent = permBox ? permBox.checked : (prevRule && prevRule.mode === 'ask' ? prevRule.allowPermanent !== false : true);
      rule = { mode: 'ask', allowLease, allowPermanent };
    } else rule = { mode: newMode };
    try { await saveRule(toolName, rule); }
    catch (err) { showToast(String((err && err.message) || err), 'error'); renderRulesPane(); }
  }
  async function handleRuleFlagsChange(boxEl) {
    const toolName = boxEl.dataset.tool;
    const row = boxEl.closest('.rule-row');
    if (!row) return;
    const modeEl = row.querySelector('.rule-mode');
    const leaseBox = row.querySelector('.rule-lease');
    const permBox = row.querySelector('.rule-perm');
    const mode = modeEl ? modeEl.value : 'ask';
    const rule = mode === 'ask' ? { mode: 'ask', allowLease: leaseBox ? leaseBox.checked : true, allowPermanent: permBox ? permBox.checked : true } : { mode };
    try { await saveRule(toolName, rule); }
    catch (err) { showToast(String((err && err.message) || err), 'error'); renderRulesPane(); }
  }
  async function reloadToolsPreserve(query, server, showLimit) {
    state.tools = null;
    await loadTools(true);
    state.toolsQuery = query || '';
    state.toolsServer = server || 'all';
    state.toolsShowLimit = showLimit || 80;
    if (state.tab === 'rules') renderRulesPane();
  }

  // ---------- Config ----------
  function serviceControlHtml() {
    const gw = serviceInfo('gateway');
    const running = gw && gw.running;
    return `<div class="card">
      <div class="card-head"><h3>网关服务</h3><span class="chip ${running ? 'chip-auto' : (gw ? 'chip-block' : 'chip-neutral')}">${esc(serviceStateText(gw))}</span></div>
      <div class="service-row">
        <div class="service-info">
          <div class="service-title">审批网关（插件托管）${gw && gw.port ? ` · 127.0.0.1:${esc(gw.port)}` : ''}</div>
          <div class="service-meta">网关由 Cindy 插件的 Node 子进程启动，不需要系统服务或 root 权限；停用/卸载插件时由 Cindy 自动停止，临时运行文件在进程退出时清理，状态数据保存在插件私有数据目录并在卸载时自动回收。</div>
        </div>
        <div class="btn-row">
          <button class="btn btn-ok btn-mini" data-action="service-action" data-service="gateway" data-op="start" ${!gw || running || gw.starting ? 'disabled' : ''}>启动</button>
          <button class="btn btn-danger btn-mini" data-action="service-action" data-service="gateway" data-op="stop" ${!gw || !running ? 'disabled' : ''}>停止</button>
          <button class="btn btn-soft btn-mini" data-action="service-action" data-service="gateway" data-op="restart" ${!gw ? 'disabled' : ''}>重启</button>
        </div>
      </div>
      ${gw && gw.error && !running ? `<div class="note warn" style="margin-top:8px"><span>${esc(gw.error)}</span></div>` : ''}
      <div class="btn-row" style="margin-top:10px">
        <button class="btn btn-soft btn-mini" data-action="goto-tab" data-tab="tunnel">Cloudflare 隧道设置</button>
        <button class="btn btn-soft btn-mini" data-action="refresh">刷新状态</button>
      </div>
    </div>`;
  }

  function tunnelSignature(svc) {
    if (!svc) return '';
    const tun = svc.tunnel || {};
    const cf = svc.cloudflared || {};
    const inst = cf.install || tun.install || {};
    return JSON.stringify([tun.installed, tun.source, tun.version, tun.running, tun.mode, tun.quickUrl, tun.configured, tun.tunnelName, tun.hostname, tun.loggedIn, tun.loginState, tun.loginUrl, tun.loginError, tun.lastError, inst.state, inst.received, inst.total, inst.savedChunks, inst.totalChunks, inst.error]);
  }

  function renderTunnelPane() {
    const pane = document.getElementById('pane-tunnel');
    if (!pane) return;
    if (!state.service) {
      pane.innerHTML = `<div class="empty"><strong>${state.serviceLoading ? '正在读取隧道与服务状态…' : '正在检查 Cloudflare 隧道环境…'}</strong>${state.serviceError ? `<span>${esc(state.serviceError)}</span>` : ''}<div style="margin-top:10px"><button class="btn btn-primary" data-action="service-refresh">重新检查</button></div></div>`;
      if (!state.serviceLoading) loadServiceStatus(false);
      return;
    }
    state.lastRenderedTunnelSig = tunnelSignature(state.service);
    const svc = state.service;
    const gw = svc.gateway || {};
    const cf = svc.cloudflared || {};
    const tun = svc.tunnel || {};
    const install = cf.install || tun.install || {};
    const installing = ['downloading', 'extracting', 'saving'].includes(install.state);
    const installed = Boolean(cf.installed || tun.installed);
    const sourceText = (tun.source || cf.source) === 'system' ? '使用系统已安装的 cloudflared' : ((tun.source || cf.source) === 'plugin' ? '使用插件私有数据中已下载的 cloudflared' : '');
    const cfStatus = installed
      ? `<div class="kv-row"><span class="kv-k">cloudflared 状态</span><span class="kv-v">已安装${tun.version ? ` · ${esc(tun.version)}` : ''}</span></div>
         <div class="kv-row"><span class="kv-k">来源</span><span class="kv-v">${esc(sourceText || '系统/插件已检测到')}</span></div>`
      : `<div class="note warn"><span>尚未检测到 cloudflared。点击下方按钮由插件自动下载官方二进制到插件私有数据（不装 Homebrew、不写系统目录；卸载插件时由 Cindy 自动清除）。</span></div>`;
    const installProgress = installing
      ? `<div class="note info" style="margin-top:8px"><span>${install.state === 'downloading' ? `正在下载 cloudflared… ${install.total ? `${Math.floor((install.received / install.total) * 100)}% (${(install.received / 1048576).toFixed(1)} / ${(install.total / 1048576).toFixed(1)} MB)` : `${(install.received / 1048576).toFixed(1)} MB`}` : install.state === 'extracting' ? '正在解压 cloudflared…' : `正在保存到插件数据… ${install.savedChunks || 0}/${install.totalChunks || '?'}`}</span></div>`
      : '';
    const installError = install.state === 'error' && install.error ? `<div class="note warn" style="margin-top:8px"><span>安装失败：${esc(install.error)}</span></div>` : '';

    const gatewayRunning = Boolean(gw.running);
    const quickEndpoint = tun.quickUrl ? `${tun.quickUrl}/mcp/magpie/hub` : '';
    const quickCard = `<div class="card">
      <div class="card-head"><h3>快速隧道（临时地址）</h3><span class="chip ${tun.running && tun.mode === 'quick' ? 'chip-auto' : 'chip-neutral'}">${tun.running && tun.mode === 'quick' ? '运行中' : '未运行'}</span></div>
      <div class="card-sub" style="margin-bottom:10px">通过 Cloudflare 临时域名（*.trycloudflare.com）把本机网关暴露到公网，无需 Cloudflare 账号；适合快速体验，重启后地址会变化。</div>
      ${tun.running && tun.mode === 'quick' && tun.quickUrl ? `<div class="connect-box">
          <div class="connect-label">公网 MCP 地址</div>
          <div class="connect-code">${esc(quickEndpoint)}</div>
        </div>
        <div class="btn-row" style="margin-top:10px">
          <button class="btn btn-soft btn-mini" data-action="copy" data-copy="${esc(quickEndpoint)}" data-copy-label="快速隧道地址 ">复制地址</button>
          <button class="btn btn-danger btn-mini" data-action="tunnel-action" data-op="quick-stop">停止快速隧道</button>
        </div>` : `<div class="btn-row">
          <button class="btn btn-primary" data-action="tunnel-action" data-op="quick-start" ${!installed || installing || !gatewayRunning ? 'disabled' : ''}>启动快速隧道</button>
          ${!gatewayRunning ? '<span class="card-sub" style="align-self:center">需先启动审批网关</span>' : ''}
          ${!installed ? '<span class="card-sub" style="align-self:center">需先安装 cloudflared</span>' : ''}
        </div>`}
    </div>`;

    let loginSection;
    if (tun.loginState === 'waiting') {
      loginSection = `<div class="note info"><span>正在等待 Cloudflare 授权登录${tun.loginUrl ? '，已尝试在系统浏览器打开授权页' : ''}。如浏览器未打开，请复制下面的授权链接到浏览器完成登录：</span></div>
        ${tun.loginUrl ? `<div class="connect-box" style="margin-top:8px"><div class="connect-label">Cloudflare 授权链接</div><div class="connect-code">${esc(tun.loginUrl)}</div></div>` : ''}
        <div class="btn-row" style="margin-top:10px">
          ${tun.loginUrl ? `<button class="btn btn-soft btn-mini" data-action="copy" data-copy="${esc(tun.loginUrl)}" data-copy-label="授权链接 ">复制授权链接</button>` : ''}
          <button class="btn btn-danger btn-mini" data-action="tunnel-action" data-op="login-cancel">取消登录</button>
        </div>`;
    } else if (tun.loggedIn) {
      loginSection = `<div class="service-row">
        <div class="service-info"><div class="service-title">Cloudflare 账号 <span class="chip chip-auto">已登录</span></div><div class="service-meta">登录证书保存在插件私有数据目录中，不写入 ~/.cloudflared。</div></div>
        <div class="btn-row">
          <button class="btn btn-soft btn-mini" data-action="tunnel-action" data-op="login-start">重新登录</button>
          <button class="btn btn-danger btn-mini" data-action="tunnel-action" data-op="logout">退出登录</button>
        </div>
      </div>`;
    } else {
      loginSection = `<div class="service-row">
        <div class="service-info"><div class="service-title">Cloudflare 账号 <span class="chip chip-neutral">未登录</span></div><div class="service-meta">点击登录后会在系统浏览器打开 Cloudflare 授权页面，授权完成会自动保存登录证书到插件私有数据目录。</div></div>
        <div class="btn-row">
          <button class="btn btn-primary btn-mini" data-action="tunnel-action" data-op="login-start" ${!installed || installing ? 'disabled' : ''}>登录 Cloudflare</button>
        </div>
      </div>`;
    }
    if (tun.loginError) loginSection += `<div class="note warn" style="margin-top:8px"><span>登录失败：${esc(tun.loginError)}</span></div>`;

    const namedConfigured = Boolean(tun.configured && tun.tunnelName);
    let namedBody;
    if (namedConfigured) {
      const isRunning = tun.running && tun.mode === 'named';
      const endpoint = tun.hostname ? `https://${tun.hostname}/mcp/magpie/hub` : '';
      namedBody = `<div class="kv-row"><span class="kv-k">隧道名称</span><span class="kv-v">${esc(tun.tunnelName)}</span></div>
        <div class="kv-row"><span class="kv-k">隧道 ID</span><span class="kv-v">${esc(tun.tunnelId || '—')}</span></div>
        <div class="kv-row"><span class="kv-k">自定义域名</span><span class="kv-v">${esc(tun.hostname || '—')}</span></div>
        <div class="kv-row"><span class="kv-k">运行状态</span><span class="kv-v"><span class="chip ${isRunning ? 'chip-auto' : 'chip-neutral'}">${isRunning ? '运行中' : '未运行'}</span></span></div>
        ${endpoint ? `<div class="connect-box" style="margin-top:8px"><div class="connect-label">公网 MCP 地址</div><div class="connect-code">${esc(endpoint)}</div></div>` : ''}
        <div class="btn-row" style="margin-top:10px">
          ${endpoint ? `<button class="btn btn-soft btn-mini" data-action="copy" data-copy="${esc(endpoint)}" data-copy-label="MCP URL ">复制地址</button>` : ''}
          <button class="btn btn-ok btn-mini" data-action="tunnel-action" data-op="start" ${isRunning || !gatewayRunning || installing ? 'disabled' : ''}>启动隧道</button>
          <button class="btn btn-danger btn-mini" data-action="tunnel-action" data-op="stop" ${!isRunning ? 'disabled' : ''}>停止隧道</button>
          <button class="btn btn-soft btn-mini" data-action="tunnel-action" data-op="restart" ${!isRunning || !gatewayRunning ? 'disabled' : ''}>重启隧道</button>
          <button class="btn btn-danger btn-mini" data-action="tunnel-action" data-op="delete-named" data-remote="true">删除云端隧道</button>
        </div>
        <div class="field-hint" style="margin-top:6px">删除云端隧道会从 Cloudflare 账号删除该隧道并清除本地配置；对应 DNS CNAME 记录如仍在，请在 Cloudflare 控制台手动删除。</div>`;
    } else if (tun.loggedIn) {
      namedBody = `<div class="form-grid">
          <div class="field"><label for="namedTunnelName">隧道名称</label><input class="field-input" id="namedTunnelName" type="text" maxlength="41" placeholder="mcp-console" value="${esc(state.namedNameDraft || 'mcp-console')}"><div class="field-hint">2–41 位字母/数字/连字符/下划线</div></div>
          <div class="field"><label for="namedHostname">自定义域名</label><input class="field-input" id="namedHostname" type="text" maxlength="253" placeholder="mcp.example.com" value="${esc(state.namedHostnameDraft || '')}"><div class="field-hint">该域名需已托管在你的 Cloudflare 账号中，例如 mcp.example.com</div></div>
        </div>
        <div class="btn-row" style="margin-top:10px">
          <button class="btn btn-primary" data-action="tunnel-action" data-op="setup-named" ${installing ? 'disabled' : ''}>创建隧道并配置 DNS</button>
        </div>
        <div class="field-hint" style="margin-top:6px">将自动调用 cloudflared 创建命名隧道、把域名 CNAME 指向隧道（覆盖已有同名记录），并启动隧道指向本机网关 127.0.0.1:${esc(gw.port || 3426)}。所有凭据仅保存在插件私有数据目录。</div>`;
    } else {
      namedBody = `<div class="empty" style="padding:18px"><strong>请先登录 Cloudflare</strong><span>登录后即可在插件内创建命名隧道、绑定自定义域名并启动。</span></div>`;
    }
    const tunnelErrorHtml = tun.lastError ? `<div class="note warn" style="margin-top:8px"><span>${esc(tun.lastError)}</span></div>` : '';
    const logs = tun.logsTail || '';
    pane.innerHTML = `<div class="note info"><span>全部隧道文件（登录证书、隧道凭据、运行配置）只在运行时写入临时目录，持久副本保存在 Cindy 插件私有数据目录；停用/卸载插件时自动停止进程并由 Cindy 清除数据，不在用户主目录创建 <code>~/.cloudflared</code> 或 launchd 服务。</span></div>
      <div class="card">
        <div class="card-head"><h3>cloudflared 运行时</h3><span class="chip ${installed ? 'chip-auto' : 'chip-warn'}">${installed ? '已安装' : '未安装'}</span></div>
        ${cfStatus}
        ${installProgress}${installError}
        <div class="btn-row" style="margin-top:10px">
          <button class="btn ${installed ? 'btn-soft' : 'btn-primary'}" data-action="tunnel-action" data-op="install-cloudflared" ${installed || installing ? 'disabled' : ''}>${installed ? 'cloudflared 已就绪' : leavingInstallLabel(installing, install)}</button>
          <button class="btn btn-soft btn-mini" data-action="service-refresh">刷新状态</button>
        </div>
      </div>
      ${quickCard}
      <div class="card">
        <div class="card-head"><h3>命名隧道（自定义域名）</h3><span class="chip ${namedConfigured ? (tun.running && tun.mode === 'named' ? 'chip-auto' : 'chip-neutral') : 'chip-neutral'}">${namedConfigured ? (tun.running && tun.mode === 'named' ? '运行中' : '已配置') : '未配置'}</span></div>
        ${loginSection}
        <div style="margin-top:10px">${namedBody}</div>
        ${tunnelErrorHtml}
      </div>
      <div class="card">
        <div class="card-head"><h3>隧道日志</h3><span class="card-sub">最近 40 行</span></div>
        <pre class="args-pre log-pre">${esc(logs || '暂无隧道日志')}</pre>
      </div>`;
  }
  function leavingInstallLabel(installing, install) {
    if (install && install.state === 'downloading') return '正在下载…';
    if (install && install.state === 'extracting') return '正在解压…';
    if (install && install.state === 'saving') return '正在保存…';
    return '下载并安装 cloudflared';
  }

  function renderConfigPane() {
    const pane = document.getElementById('pane-config');
    const cfg = state.config;
    const gw = serviceInfo('gateway');
    const gwRunning = Boolean(gw && gw.running);
    if (!cfg) {
      if (!gwRunning && !state.configLoading) state.configError = '';
      const configBody = state.configLoading
        ? `<div class="empty"><strong><span class="spinner"></span>正在读取网关配置…</strong></div>`
        : `<div class="note warn"><span>${!gwRunning ? '网关当前已停止，启动后可读取和修改运行配置。' : `读取配置失败：${esc(state.configError || '未知错误')}`}</span></div><div class="empty"><strong>${!gwRunning ? '先启动网关，再配置运行参数' : '无法读取配置'}</strong><button class="btn btn-primary" data-action="config-reload">${!gwRunning ? '重新检查并读取' : '重试'}</button></div>`;
      const bypass = (state.snap && state.snap.globalBypass) || {};
      const bypassActive = Boolean(bypass.active);
      const bypassCard = `<div class="card">
        <div class="card-head"><h3>全局临时放行（全部放行）</h3><span class="chip ${bypassActive ? 'chip-auto' : 'chip-neutral'}">${bypassActive ? `放行中 · <span data-bypass-expires="${Number(bypass.until) || 0}">${esc(timeLeftText(bypass.until))}</span>` : '未开启'}</span></div>
        <div class="card-sub" style="margin-bottom:8px">开启后，所有外部工具调用在所选时间内直接放行（<code>run_code</code> 仍禁止，紧急暂停仍优先）；到期自动恢复原规则。</div>
        <div class="btn-row" style="align-items:center">
          <button class="btn btn-ok btn-mini" data-action="bypass-set" data-minutes="10">放行 10 分钟</button>
          <button class="btn btn-ok btn-mini" data-action="bypass-set" data-minutes="30">放行 30 分钟</button>
          <button class="btn btn-ok btn-mini" data-action="bypass-set" data-minutes="60">放行 1 小时</button>
          <input class="field-input" id="cfgBypassCustom" type="number" min="1" max="1440" step="1" placeholder="自定义分钟" style="flex:0 1 130px;min-height:32px;padding:5px 8px">
          <button class="btn btn-soft btn-mini" data-action="bypass-custom">自定义</button>
          ${bypassActive ? '<button class="btn btn-danger btn-mini" data-action="bypass-off">关闭全部放行</button>' : ''}
        </div>
      </div>`;
      pane.innerHTML = `${serviceControlHtml()}${bypassCard}<div class="card"><div class="card-head"><h3>运行配置</h3><span class="card-sub">网关运行中时可修改</span></div>${configBody}</div>`;
      return;
    }
    const c = cfg.config || {};
    const up = cfg.upstream || {};
    const snap = state.snap || {};
    const field = (id, label, value, hint, attrs) => `<div class="field"><label for="${id}">${label}</label><input class="field-input" id="${id}" value="${esc(value)}" ${attrs || ''}><div class="field-hint">${hint}</div></div>`;
    const gwLogs = (gw && gw.logsTail) || '';
    const bypass = snap.globalBypass || {};
    const bypassActive = Boolean(bypass.active);
    const bypassCard = `<div class="card">
      <div class="card-head"><h3>全局临时放行（全部放行）</h3><span class="chip ${bypassActive ? 'chip-auto' : 'chip-neutral'}">${bypassActive ? `放行中 · <span data-bypass-expires="${Number(bypass.until) || 0}">${esc(timeLeftText(bypass.until))}</span>` : '未开启'}</span></div>
      <div class="card-sub" style="margin-bottom:8px">开启后，所有外部工具调用在所选时间内直接放行：不弹审批，不受工具规则/服务策略限制；<code>run_code</code> 仍永久禁止，紧急暂停仍优先。到期自动恢复原规则。</div>
      <div class="btn-row" style="align-items:center">
        <button class="btn btn-ok btn-mini" data-action="bypass-set" data-minutes="10">放行 10 分钟</button>
        <button class="btn btn-ok btn-mini" data-action="bypass-set" data-minutes="30">放行 30 分钟</button>
        <button class="btn btn-ok btn-mini" data-action="bypass-set" data-minutes="60">放行 1 小时</button>
        <input class="field-input" id="cfgBypassCustom" type="number" min="1" max="1440" step="1" placeholder="自定义分钟" style="flex:0 1 130px;min-height:32px;padding:5px 8px">
        <button class="btn btn-soft btn-mini" data-action="bypass-custom">自定义</button>
        ${bypassActive ? '<button class="btn btn-danger btn-mini" data-action="bypass-off">关闭全部放行</button>' : ''}
      </div>
      <div class="field-hint" style="margin-top:6px">自定义时长 1–1440 分钟；再次点击时长按钮会从现在起重新计时；关闭后立即恢复按规则审批。</div>
    </div>
    `;
    pane.innerHTML = `${serviceControlHtml()}
    ${bypassCard}
    <div class="card">
      <div class="card-head"><h3>运行配置</h3><span class="card-sub">保存后立即生效，监听端口/上游变更会自动重启网关</span></div>
      <div class="form-grid">
        ${field('cfgPort', '网关监听端口', Number(c.listenPort) || 3426, '仅监听本机 127.0.0.1，设置 1024–65535；修改后网关会自动重启', 'type="number" min="1024" max="65535" step="1"')}
        <div class="field"><label for="cfgAutoStart">随插件自动启动网关</label><select class="field-input" id="cfgAutoStart"><option value="true" ${c.autoStart !== false ? 'selected' : ''}>是（推荐）</option><option value="false" ${c.autoStart === false ? 'selected' : ''}>否（手动启动）</option></select><div class="field-hint">插件被 Cindy 加载或更新后自动启动网关；停止/卸载插件时自动停止</div></div>
        ${field('cfgUpstreamBase', 'Magpie 上游地址', c.upstreamBase || 'http://127.0.0.1:3425', '本机 Magpie Gateway 地址，插件不管理 Magpie，只连接其 MCP Hub', 'type="text" maxlength="300" placeholder="http://127.0.0.1:3425"')}
        ${field('cfgUpstreamPath', '上游 MCP 路径', c.upstreamPath || '/mcp/magpie/hub', 'Magpie MCP Hub 路径，通常为 /mcp/magpie/hub', 'type="text" maxlength="240" placeholder="/mcp/magpie/hub"')}
        <div class="field full"><label>上游访问 key（可选）</label><div class="field-hint">由 Cindy 插件设置页通过加密保险库管理，不再保存在插件配置中；保存后自动注入网关。当前状态：<strong>${cfg.upstreamKey && cfg.upstreamKey.configured ? `已配置 · 指纹 ${esc(cfg.upstreamKey.fingerprint)}` : '未配置'}</strong>。请在 Cindy「插件 → Magpie MCP 网关 → 设置」中填写、替换或清除。</div></div>
        <div class="field full"><label for="cfgEndpoint">公网 MCP 地址（用于显示与复制）</label><input class="field-input" id="cfgEndpoint" type="text" maxlength="300" value="${esc(c.publicEndpoint || '')}" placeholder="配置隧道后自动填写，例如 https://mcp.example.com/mcp/magpie/hub"><div class="field-hint">启动快速隧道或创建命名隧道成功后会由插件自动更新；也可以手动填写</div></div>
        ${field('cfgWait', '等待审批时间（秒）', Math.round((Number(c.waitMs) || 60000) / 1000), '调用挂起等待批准的最长时间，5–600 秒', 'type="number" min="5" max="600" step="1"')}
        ${field('cfgPendingTtl', '待审批申请保留（分钟）', Math.round((Number(c.pendingTtlMs) || 600000) / 60000), '超过时间未处理的申请自动过期，1–60 分钟', 'type="number" min="1" max="60" step="1"')}
        ${field('cfgOnceTtl', '「仅本次」批准有效期（分钟）', Number((Number(c.onceApprovalTtlMs) || 300000) / 60000), '批准后客户端用相同参数重试的有效时间，0.5–60 分钟', 'type="number" min="0.5" max="60" step="0.5"')}
        ${field('cfgDeniedTtl', '拒绝后冷却（秒）', Math.round((Number(c.deniedRetryTtlMs) || 120000) / 1000), '拒绝后相同参数在这段时间内直接拒绝，0–3600 秒', 'type="number" min="0" max="3600" step="1"')}
        ${field('cfgMaxPending', '待审批队列上限（个）', Number(c.maxPending) || 8, '同时挂起的待审批申请上限，1–50 个', 'type="number" min="1" max="50" step="1"')}
        ${field('cfgCatalogCache', '工具目录缓存（分钟）', Math.max(1, Math.round((Number(c.toolCatalogCacheMs) || 300000) / 60000)), '工具列表在网关内缓存的时间，1–60 分钟', 'type="number" min="1" max="60" step="1"')}
        ${field('cfgUpstreamTimeout', '上游调用超时（秒）', Math.round((Number(c.upstreamTimeoutMs) || 240000) / 1000), '等待本机 Magpie 执行工具的最长时间，5–900 秒', 'type="number" min="5" max="900" step="1"')}
      </div>
      <div class="btn-row" style="margin-top:12px">
        <button class="btn btn-primary" data-action="config-save">保存配置</button>
        <button class="btn btn-soft" data-action="config-reload">重新读取</button>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>外部访问紧急开关</h3><span class="chip ${snap.paused ? 'chip-block' : 'chip-auto'}">${snap.paused ? '外部调用已暂停' : '外部调用正常'}</span></div>
      <div class="card-sub" style="margin-bottom:10px">与「停止网关」不同：紧急暂停只拒绝所有外部客户端的调用（包括自动放行工具），网关进程继续运行，插件页面和控制接口仍可用。</div>
      <div class="btn-row">
        <button class="btn ${snap.paused ? 'btn-ok' : 'btn-danger'}" data-action="pause-toggle">${snap.paused ? '恢复外部调用' : '暂停全部外部调用'}</button>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>网关与插件信息</h3></div>
      <div class="kv-row"><span class="kv-k">网关版本 / 进程</span><span class="kv-v">v${esc(cfg.version)} · PID ${esc(cfg.pid)} · 已运行 ${esc(fmtDuration(cfg.uptimeMs))}</span></div>
      <div class="kv-row"><span class="kv-k">网关监听</span><span class="kv-v">${esc(c.listenHost || '127.0.0.1')}:${esc(c.listenPort || 3426)}</span></div>
      <div class="kv-row"><span class="kv-k">Magpie 上游</span><span class="kv-v">${esc(c.upstreamBase || '')}${esc(c.upstreamPath || '')} · <span class="chip ${up.ok ? 'chip-auto' : 'chip-block'}">${up.ok ? `在线 ${esc(up.latencyMs)}ms` : '离线'}</span></span></div>
      <div class="kv-row"><span class="kv-k">上游访问 key</span><span class="kv-v">${cfg.upstreamKey && cfg.upstreamKey.configured ? `已配置 · 指纹 ${esc(cfg.upstreamKey.fingerprint)}` : '未配置'}</span></div>
      <div class="kv-row"><span class="kv-k">公网 MCP 地址</span><span class="kv-v">${esc(c.publicEndpoint || '未配置（前往「隧道」页设置）')}</span></div>
      <div class="kv-row"><span class="kv-k">数据与清理</span><span class="kv-v">状态/审计/隧道凭据存于 Cindy 插件私有数据目录，卸载插件时由 Cindy 自动清除；运行时临时文件在插件退出时清理</span></div>
      <div class="kv-row"><span class="kv-k">托管方式</span><span class="kv-v">Cindy 插件 Node 子进程，不安装 launchd 系统服务，不写固定系统路径</span></div>
    </div>

    <div class="card">
      <div class="card-head"><h3>网关日志</h3><span class="card-sub">最近 50 行</span></div>
      <pre class="args-pre log-pre">${esc(gwLogs || '暂无网关日志')}</pre>
    </div>

    <div class="card">
      <div class="card-head"><h3>当前配置 JSON（已隐藏上游 key）</h3><button class="btn btn-soft btn-mini" data-action="copy" data-copy="${esc(cfg.configView || '')}" data-copy-label="配置 JSON ">复制配置</button></div>
      <pre class="args-pre">${esc(cfg.configView || '{}')}</pre>
    </div>`;
  }

  async function saveConfigFromForm(button) {
    const val = (id) => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
    const checked = (id) => { const el = document.getElementById(id); return Boolean(el && el.checked); };
    const num = (id, label, min, max) => {
      const n = Number(val(id));
      if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label} 需在 ${min}–${max} 之间`);
      return n;
    };
    let patch;
    try {
      const autoEl = document.getElementById('cfgAutoStart');
      patch = {
        listenPort: Math.round(num('cfgPort', '网关监听端口', 1024, 65535)),
        autoStart: autoEl ? autoEl.value !== 'false' : true,
        upstreamBase: val('cfgUpstreamBase'),
        upstreamPath: val('cfgUpstreamPath'),
        publicEndpoint: val('cfgEndpoint'),
        waitMs: Math.round(num('cfgWait', '等待审批时间', 5, 600) * 1000),
        pendingTtlMs: Math.round(num('cfgPendingTtl', '待审批申请保留', 1, 60) * 60000),
        onceApprovalTtlMs: Math.round(num('cfgOnceTtl', '「仅本次」批准有效期', 0.5, 60) * 60000),
        deniedRetryTtlMs: Math.round(num('cfgDeniedTtl', '拒绝后冷却', 0, 3600) * 1000),
        maxPending: Math.round(num('cfgMaxPending', '待审批队列上限', 1, 50)),
        toolCatalogCacheMs: Math.round(num('cfgCatalogCache', '工具目录缓存', 1, 60) * 60000),
        upstreamTimeoutMs: Math.round(num('cfgUpstreamTimeout', '上游调用超时', 5, 900) * 1000),
      };
      if (!/^https?:\/\/[^\s]{3,300}$/.test(patch.upstreamBase)) throw new Error('Magpie 上游地址需为 http:// 或 https:// 开头的地址');
      if (!patch.upstreamPath.startsWith('/')) throw new Error('上游 MCP 路径需以 / 开头');
      if (patch.publicEndpoint && !/^https?:\/\/[^\s]{4,300}$/.test(patch.publicEndpoint)) throw new Error('公网 MCP 地址需留空或为 http(s):// 开头的完整 URL');
    } catch (err) {
      showToast(String((err && err.message) || err), 'error');
      return;
    }
    setBusy(button, true);
    try {
      const res = await rpc('config_set', { patch }, { timeoutMs: 45000 });
      state.config = res;
      state.configLoadedAt = Date.now();
      state.configError = '';
      state.connected = true;
      showToast('配置已保存并生效');
      renderConfigPane();
      await loadServiceStatus(true);
      await fetchSnapshot();
      await fetchSnapshot();
    } catch (err) {
      showToast(String((err && err.message) || err), 'error');
      try { await loadConfig(true); renderConfigPane(); } catch {}
    } finally { setBusy(button, false); }
  }

  // ---------- History ----------
  function filteredHistoryEntries() {
    const entries = (state.audit && Array.isArray(state.audit.entries)) ? state.audit.entries : [];
    const q = state.historyQuery.trim().toLowerCase();
    return entries.filter((e) => {
      if (state.historyDecision !== 'all' && e.decision !== state.historyDecision) return false;
      if (!q) return true;
      return [e.clientName, e.tool, e.decision, e.status, e.argsSummary, e.error].join(' ').toLowerCase().includes(q);
    });
  }
  function historyCsv() {
    const rows = filteredHistoryEntries();
    const quote = (v) => `"${String(v == null ? '' : v).replace(/"/g, '""')}"`;
    const header = ['time', 'client', 'tool', 'decision', 'status', 'durationMs', 'sourceIp', 'argsSummary', 'error'];
    const lines = [header.join(',')];
    for (const e of rows) {
      lines.push([new Date(e.ts).toISOString(), e.clientName, e.tool, e.decision, e.status, e.durationMs, e.sourceIp, e.argsSummary, e.error].map(quote).join(','));
    }
    return lines.join('\n');
  }
  function renderHistory() {
    const pane = document.getElementById('pane-history');
    const decisions = [['all', '全部决定'], ['auto', '自动放行'], ['once', '仅本次'], ['lease', '时间租约'], ['permanent', '永久允许'], ['denied', '已拒绝'], ['blocked', '已禁止'], ['paused', '已暂停'], ['expired', '已过期'], ['pending_full', '队列已满']];
    pane.innerHTML = `<div class="card">
      <div class="card-head"><h3>调用审计</h3><span class="card-sub" id="historyCount"></span></div>
      <div class="filters" style="margin-top:0">
        <input class="search-input" id="historySearch" type="search" placeholder="搜索客户端、工具名、参数、决定或错误…" value="${esc(state.historyQuery)}" aria-label="搜索调用历史">
        <select class="field-input" id="historyDecision" style="flex:0 1 150px;width:auto" aria-label="按决定筛选">${decisions.map(([v, l]) => `<option value="${v}" ${state.historyDecision === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <button class="btn btn-soft btn-mini" data-action="history-refresh">刷新</button>
        <button class="btn btn-soft btn-mini" data-action="history-copy">复制 CSV</button>
        <button class="btn btn-soft btn-mini" data-action="history-copy-json">复制 JSON</button>
      </div>
      <div id="historyList" style="margin-top:6px"></div>
    </div>`;
    renderHistoryList();
  }
  function renderHistoryList() {
    const listEl = document.getElementById('historyList');
    if (!listEl) return;
    const entries = (state.audit && Array.isArray(state.audit.entries)) ? state.audit.entries : [];
    const filtered = filteredHistoryEntries();
    const countEl = document.getElementById('historyCount');
    if (countEl) countEl.textContent = entries.length ? `最近 ${entries.length} 条${(state.historyQuery.trim() || state.historyDecision !== 'all') ? ` · 匹配 ${filtered.length} 条` : ''}` : '';
    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty"><strong>${entries.length ? '没有匹配的记录' : '还没有调用记录'}</strong><span>${state.auditLoading ? '正在加载…' : '外部客户端调用通过审批网关后会记录在这里。'}</span></div>`;
      return;
    }
    listEl.innerHTML = filtered.map((e) => `<div class="hist-item">
      <div class="hist-top">
        <span class="chip ${decisionClass(e.decision)}">${esc(decisionLabel(e.decision))}</span>
        <span class="hist-tool">${esc(e.tool)}</span>
        <span class="hist-time">${esc(fmtTime(e.ts))} · ${esc(fmtDuration(e.durationMs))}</span>
      </div>
      <div class="hist-args">${esc(e.clientName || '未知客户端')} · ${esc(statusLabel(e.status))}${e.sourceIp ? ` · ${esc(e.sourceIp)}` : ''} · ${esc(e.argsSummary || '{}')}</div>
      ${e.error ? `<div class="hist-error">${esc(e.error)}</div>` : ''}
    </div>`).join('');
  }

  // ---------- Navigation ----------
  function switchTab(tab) {
    if (!TAB_META[tab]) tab = 'overview';
    state.tab = tab;
    document.querySelectorAll('.nav-btn').forEach((el) => el.classList.toggle('active', el.dataset.tab === tab));
    ['overview', 'pending', 'clients', 'rules', 'tunnel', 'config', 'history'].forEach((name) => {
      const pane = document.getElementById('pane-' + name);
      if (pane) pane.classList.toggle('hidden', name !== tab);
    });
    renderTop();
    const gwNow = serviceInfo('gateway');
    const gatewayUp = !gwNow || gwNow.running;
    if (tab === 'overview') {
      renderOverview();
      loadServiceStatus(false);
      if (gatewayUp) {
        if (!state.config && !state.configLoading && !state.configError) loadConfig(false);
        if (!state.tools && !state.toolsLoading && !state.toolsError) loadTools(false);
        if (!state.statsData && !state.statsLoading && !state.statsError) loadStats(false);
      }
    } else if (tab === 'pending') {
      renderPending();
    } else if (tab === 'clients') {
      renderClients();
      if (gatewayUp && !state.config && !state.configLoading && !state.configError) loadConfig(false);
    } else if (tab === 'rules') {
      renderRulesPane();
      if (gatewayUp) {
        if (!state.tools) {
          if (!state.toolsLoading && !state.toolsError) loadTools(false);
        } else if (Date.now() - state.toolsLoadedAt > 60000) {
          loadTools(true);
        }
      }
    } else if (tab === 'tunnel') {
      state.lastRenderedTunnelSig = '';
      renderTunnelPane();
      loadServiceStatus(false);
    } else if (tab === 'config') {
      renderConfigPane();
      loadServiceStatus(false);
      if (gwNow && !gwNow.running) {
        // Gateway stopped: do not wait on config reads until it is started.
      } else if (!state.config) {
        if (!state.configLoading) loadConfig(false);
      } else if (Date.now() - state.configLoadedAt > 30000) {
        loadConfig(true);
      }
    } else if (tab === 'history') {
      renderHistory();
      loadAudit(false);
    }
  }
  document.getElementById('nav').addEventListener('click', (ev) => {
    const btn = ev.target.closest('.nav-btn');
    if (!btn) return;
    switchTab(btn.dataset.tab);
  });

  // ---------- actions ----------
  async function approvePending(id, kind, minutes, button) {
    const pending = ((state.snap && state.snap.pending) || []).find((p) => p.id === id);
    if (kind === 'permanent' && pending) {
      if (!window.confirm(`永久允许客户端「${pending.clientName}」调用工具「${pending.tool}」？\n\n之后该客户端调用这个工具将不再询问，可在「待审批」或「概览」对应授权里随时撤销。`)) return;
    }
    state.busyKeys.add(id);
    setBusy(button, true);
    try {
      const body = { id, kind };
      if (kind === 'lease') body.minutes = Number(minutes) || 10;
      await rpc('approve', body);
      showToast(kind === 'permanent' ? '已永久允许该工具' : kind === 'lease' ? '已授权该工具' : '已允许本次调用');
      delete state.reasonDrafts[id];
      state.lastRenderedPendingSig = '';
      await refreshAfterAction();
    } catch (err) {
      showToast(String((err && err.message) || err), 'error');
      if (state.tab === 'pending') renderPending();
    } finally {
      state.busyKeys.delete(id);
      setBusy(button, false);
    }
  }
  async function denyPending(id, button) {
    const reasonEl = Array.from(document.querySelectorAll('[data-reason-id]')).find((node) => node.dataset.reasonId === id) || null;
    const reason = reasonEl ? reasonEl.value.trim() : (state.reasonDrafts[id] || '');
    state.busyKeys.add(id);
    setBusy(button, true);
    try {
      await rpc('deny', { id, reason });
      showToast('已拒绝该调用');
      delete state.reasonDrafts[id];
      state.lastRenderedPendingSig = '';
      await refreshAfterAction();
    } catch (err) {
      showToast(String((err && err.message) || err), 'error');
      if (state.tab === 'pending') renderPending();
    } finally {
      state.busyKeys.delete(id);
      setBusy(button, false);
    }
  }

  document.addEventListener('click', async (ev) => {
    const el = ev.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;
    if (action === 'goto-tab') { switchTab(el.dataset.tab); return; }
    if (action === 'copy') { await copyText(el.dataset.copy || '', el.dataset.copyLabel || ''); return; }
    if (action === 'refresh' || action === 'service-refresh') {
      await loadServiceStatus(true);
      const gwNow = serviceInfo('gateway');
      if (!gwNow || gwNow.running) await fetchSnapshot();
      if (state.tab === 'overview' && (!gwNow || gwNow.running)) { await loadConfig(true); await loadStats(true); }
      if (state.tab === 'clients' && (!gwNow || gwNow.running)) await loadConfig(true);
      if (state.tab === 'config' && (!gwNow || gwNow.running)) await loadConfig(true);
      if (state.tab === 'rules' && (!gwNow || gwNow.running)) await loadTools(true);
      if (state.tab === 'history' && (!gwNow || gwNow.running)) await loadAudit(true);
      if (state.tab === 'tunnel') renderTunnelPane();
      if (state.tab === 'config') renderConfigPane();
      if (state.tab === 'overview') renderOverview();
      showToast('已刷新');
      return;
    }
    if (action === 'oauth-approve' || action === 'oauth-deny') {
      const id = el.dataset.id;
      const busyKey = 'oauth:' + id;
      if (action === 'oauth-deny' && !window.confirm('拒绝这个 OAuth 接入申请？')) return;
      state.busyKeys.add(busyKey);
      setBusy(el, true);
      try {
        if (action === 'oauth-approve') {
          await rpc('oauth_approve', { id });
          showToast('已批准 OAuth 接入');
        } else {
          await rpc('oauth_deny', { id, reason: '' });
          showToast('已拒绝 OAuth 接入');
        }
        state.lastRenderedPendingSig = '';
        await refreshAfterAction();
        if (state.tab === 'pending') renderPending();
        if (state.tab === 'clients') renderClients();
      } catch (err) { showToast(String((err && err.message) || err), 'error'); renderPending(); }
      finally { state.busyKeys.delete(busyKey); setBusy(el, false); }
      return;
    }
    if (action === 'approve') { await approvePending(el.dataset.id, el.dataset.kind, el.dataset.minutes, el); return; }
    if (action === 'deny') { await denyPending(el.dataset.id, el); return; }
    if (action === 'open-server-rules') {
      state.toolsServer = el.dataset.server || 'all';
      state.toolsQuery = '';
      state.toolsShowLimit = 80;
      switchTab('rules');
      return;
    }
    if (action === 'rules-server') {
      state.toolsServer = el.dataset.server || 'all';
      state.toolsShowLimit = 80;
      renderRulesPane();
      return;
    }
    if (action === 'rules-more') { state.toolsShowLimit += 120; renderRulesList(); return; }
    if (action === 'reload-tools') { state.tools = null; state.toolsError = ''; await loadTools(true); return; }
    if (action === 'server-bulk') {
      const server = el.dataset.server;
      const mode = el.dataset.mode;
      const label = mode === 'reset' ? '恢复为跟随默认策略' : mode === 'auto' ? '全部设为自动放行' : mode === 'block' ? '全部设为禁止' : '全部设为需审批';
      if (!window.confirm(`将服务「${server}」下所有工具${label}？`)) return;
      setBusy(el, true);
      try {
        const rule = mode === 'reset' ? null : mode === 'ask' ? { mode: 'ask', allowLease: true, allowPermanent: true } : { mode };
        const res = await rpc('policy_bulk', { server, rule });
        const q = state.toolsQuery, s = state.toolsServer, lim = state.toolsShowLimit;
        await reloadToolsPreserve(q, s, lim);
        await fetchSnapshot();
        showToast(mode === 'reset' ? `已恢复 ${res.count} 个工具跟随默认` : `已更新 ${res.count} 个工具`);
      } catch (err) { showToast(String((err && err.message) || err), 'error'); }
      finally { setBusy(el, false); }
      return;
    }
    if (action === 'server-mode') {
      const server = el.dataset.server;
      const rawMode = el.dataset.mode;
      const mode = rawMode === 'default' ? null : rawMode;
      setBusy(el, true);
      try {
        await rpc('server_set', { server, mode });
        showToast(mode ? `服务「${server}」已设为${modeLabel(mode)}` : `服务「${server}」已跟随全局默认`);
        await refreshAfterAction();
        const q = state.toolsQuery, s = state.toolsServer, lim = state.toolsShowLimit;
        await reloadToolsPreserve(q, s, lim);
      } catch (err) { showToast(String((err && err.message) || err), 'error'); }
      finally { setBusy(el, false); }
      return;
    }
    if (action === 'default-mode') {
      try {
        await rpc('policy_default', { defaultMode: el.dataset.mode });
        showToast('默认策略已更新');
        await refreshAfterAction();
        if (state.tab === 'rules') renderRulesPane();
        if (state.tab === 'overview') renderOverview();
      } catch (err) { showToast(String((err && err.message) || err), 'error'); }
      return;
    }
    if (action === 'rule-reset') {
      try {
        await saveRule(el.dataset.tool, null);
        await fetchSnapshot();
      } catch (err) { showToast(String((err && err.message) || err), 'error'); }
      return;
    }
    if (action === 'client-create') {
      const input = document.getElementById('clientNameInput');
      const name = input ? input.value.trim() : '';
      if (!name) { showToast('请先填写客户端名称', 'error'); return; }
      setBusy(el, true);
      try {
        const res = await rpc('client_create', { name });
        state.clientNameDraft = '';
        state.lastRenderedPendingSig = '';
        showTokenModal('新客户端令牌', res.client ? res.client.name : name, res.token);
        await refreshAfterAction();
        if (state.tab === 'clients') renderClients();
      } catch (err) { showToast(String((err && err.message) || err), 'error'); }
      finally { setBusy(el, false); }
      return;
    }
    if (action === 'client-toggle') {
      const enabled = el.dataset.enabled === 'true';
      setBusy(el, true);
      try {
        await rpc('client_update', { id: el.dataset.id, patch: { enabled } });
        showToast(enabled ? '客户端已启用' : '客户端已暂停');
        await refreshAfterAction();
        if (state.tab === 'clients') renderClients();
      } catch (err) { showToast(String((err && err.message) || err), 'error'); }
      finally { setBusy(el, false); }
      return;
    }
    if (action === 'client-rotate') {
      const name = el.dataset.name || '客户端';
      if (!window.confirm(`轮换客户端「${name}」的令牌？旧令牌会立即失效，需要把新令牌重新配置到客户端。`)) return;
      setBusy(el, true);
      try {
        const res = await rpc('client_rotate', { id: el.dataset.id });
        showTokenModal('已轮换客户端令牌', name, res.token);
        await refreshAfterAction();
        if (state.tab === 'clients') renderClients();
      } catch (err) { showToast(String((err && err.message) || err), 'error'); }
      finally { setBusy(el, false); }
      return;
    }
    if (action === 'client-delete') {
      const name = el.dataset.name || '客户端';
      if (!window.confirm(`删除客户端「${name}」？它的令牌将立即失效，所有已授权规则也会被撤销。`)) return;
      setBusy(el, true);
      try {
        await rpc('client_delete', { id: el.dataset.id });
        showToast('客户端已删除');
        await refreshAfterAction();
        if (state.tab === 'clients') renderClients();
      } catch (err) { showToast(String((err && err.message) || err), 'error'); }
      finally { setBusy(el, false); }
      return;
    }
    if (action === 'grant-revoke') {
      setBusy(el, true);
      try {
        await rpc('grant_revoke', { id: el.dataset.id });
        showToast('已撤销授权');
        state.lastRenderedPendingSig = '';
        await refreshAfterAction();
      } catch (err) { showToast(String((err && err.message) || err), 'error'); }
      finally { setBusy(el, false); }
      return;
    }
    if (action === 'pause-toggle') {
      const next = !(state.snap && state.snap.paused);
      if (next && !window.confirm('暂停全部外部调用？恢复前，所有外部客户端（含自动放行工具）的调用都会被拒绝。')) return;
      setBusy(el, true);
      try {
        await rpc('pause', { paused: next });
        showToast(next ? '已暂停全部外部调用' : '已恢复外部调用');
        state.lastRenderedPendingSig = '';
        await refreshAfterAction();
        if (state.tab === 'config') renderConfigPane();
        if (state.tab === 'overview') renderOverview();
      } catch (err) { showToast(String((err && err.message) || err), 'error'); }
      finally { setBusy(el, false); }
      return;
    }
    if (action === 'config-save') { await saveConfigFromForm(el); return; }
    if (action === 'config-reload') {
      await loadServiceStatus(true);
      const gw = serviceInfo('gateway');
      if (gw && !gw.running) {
        if (state.tab === 'config') renderConfigPane();
        showToast('网关当前已停止，请先启动网关');
        return;
      }
      await loadConfig(true);
      if (state.tab === 'config') renderConfigPane();
      showToast('已重新读取配置');
      return;
    }
    if (action === 'bypass-open') { openBypassModal(); return; }
    if (action === 'bypass-modal-close') { closeBypassModal(); return; }
    if (action === 'bypass-toggle') {
      const active = !!(state.snap && state.snap.globalBypass && state.snap.globalBypass.active);
      if (active) {
        let payload = { off: true };
        setBusy(el, true);
        try {
          await rpc('global_bypass', payload);
          showToast('已关闭全局放行，恢复按规则审批');
          state.bypassSig = '';
          await fetchSnapshot();
          if (state.tab === 'config') renderConfigPane();
          else if (state.tab === 'overview') renderOverview();
          else if (state.tab === 'rules') renderRulesPane();
          else if (state.tab === 'pending') renderPending();
        } catch (err) { showToast(String((err && err.message) || err), 'error'); }
        finally { setBusy(el, false); }
      } else {
        openBypassModal();
      }
      return;
    }
    if (action === 'bypass-set' || action === 'bypass-custom' || action === 'bypass-off') {
      let payload;
      if (action === 'bypass-off') payload = { off: true };
      else if (action === 'bypass-set') payload = { minutes: Number(el.dataset.minutes) || 10 };
      else {
        const modalOpen = !document.getElementById('bypassModal').classList.contains('hidden');
        const inp = document.getElementById(modalOpen ? 'bypassModalCustom' : 'cfgBypassCustom');
        const v = inp ? Number(inp.value) : NaN;
        if (!Number.isFinite(v) || v < 1 || v > 1440) { showToast('自定义放行时长需为 1–1440 分钟', 'error'); return; }
        payload = { minutes: Math.round(v) };
      }
      setBusy(el, true);
      try {
        await rpc('global_bypass', payload);
        showToast(action === 'bypass-off' ? '已关闭全局放行，恢复按规则审批' : `已开启全局临时放行 ${payload.minutes} 分钟`);
        state.bypassSig = '';
        closeBypassModal();
        await fetchSnapshot();
        if (state.tab === 'config') renderConfigPane();
        else if (state.tab === 'overview') renderOverview();
        else if (state.tab === 'rules') renderRulesPane();
        else if (state.tab === 'pending') renderPending();
      } catch (err) { showToast(String((err && err.message) || err), 'error'); }
      finally { setBusy(el, false); }
      return;
    }
    if (action === 'service-action') {
      const op = el.dataset.op || '';
      const opLabel = op === 'start' ? '启动' : op === 'stop' ? '停止' : '重启';
      if (op === 'stop') {
        if (!window.confirm('停止审批网关？\n\n所有外部 MCP 请求将中断；可随时在本插件中重新启动，不会删除配置、客户端令牌或审计记录。')) return;
      }
      setBusy(el, true);
      try {
        const res = await rpc('service_action', { service: 'gateway', op }, { timeoutMs: 30000 });
        if (res && (res.gateway || res.services)) {
          state.service = res;
          state.serviceLoadedAt = Date.now();
          state.serviceError = '';
        }
        showToast(`审批网关已${opLabel}`);
        if (op === 'stop') {
          state.connected = false;
          state.config = null;
          state.configLoadedAt = 0;
          state.configError = '';
          state.tools = null;
          state.statsData = null;
          state.lastRenderedOverviewSig = '';
          renderTop();
        } else {
          state.config = null;
          state.configLoadedAt = 0;
          state.configError = '';
          state.tools = null;
          state.toolsError = '';
          state.statsData = null;
          state.statsError = '';
          await new Promise((resolve) => setTimeout(resolve, 500));
          await loadServiceStatus(true);
          await fetchSnapshot();
          if (state.tab === 'config') await loadConfig(true);
          if (state.tab === 'overview' && (!serviceInfo('gateway') || serviceInfo('gateway').running)) { await loadConfig(true); await loadTools(false); await loadStats(true); }
        }
        if (state.tab === 'config') renderConfigPane();
        else if (state.tab === 'overview') renderOverview();
        else if (state.tab === 'tunnel') renderTunnelPane();
      } catch (err) {
        showToast(String((err && err.message) || err), 'error');
        await loadServiceStatus(true);
      } finally { setBusy(el, false); }
      return;
    }
    if (action === 'tunnel-action') {
      const op = el.dataset.op || '';
      const payload = { op };
      if (op === 'setup-named') {
        const nameInput = document.getElementById('namedTunnelName');
        const hostInput = document.getElementById('namedHostname');
        state.namedNameDraft = nameInput ? nameInput.value.trim() : '';
        state.namedHostnameDraft = hostInput ? hostInput.value.trim() : '';
        payload.name = state.namedNameDraft;
        payload.hostname = state.namedHostnameDraft;
        if (!payload.name || !payload.hostname) { showToast('请填写隧道名称和自定义域名', 'error'); return; }
      }
      if (op === 'delete-named') {
        if (!window.confirm('删除 Cloudflare 云端隧道并清除本地配置？\n\n该操作会从你的 Cloudflare 账号删除这个隧道；如果 DNS 记录仍在，需要到 Cloudflare 控制台手动清理。')) return;
        payload.remote = true;
      }
      const labels = {
        'install-cloudflared': '已开始下载 cloudflared', 'login-start': '已发起 Cloudflare 登录', 'login-cancel': '已取消登录', 'logout': '已退出 Cloudflare 登录',
        'quick-start': '快速隧道已启动', 'quick-stop': '快速隧道已停止', 'setup-named': '命名隧道已创建并启动',
        start: '隧道已启动', stop: '隧道已停止', restart: '隧道已重启', 'delete-named': '云端隧道已删除并清理本地配置',
      };
      setBusy(el, true);
      try {
        const res = await rpc('tunnel_action', payload, { timeoutMs: 120000 });
        if (res && (res.tunnel || res.services)) {
          state.service = res;
          state.serviceLoadedAt = Date.now();
          state.serviceError = '';
        }
        showToast(labels[op] || '操作完成');
        if (op === 'logout') state.namedHostnameDraft = '';
        await loadServiceStatus(true);
        if (state.tab === 'tunnel') renderTunnelPane();
        if (op === 'quick-start' || op === 'quick-stop' || op === 'setup-named' || op === 'delete-named' || op === 'start' || op === 'stop' || op === 'restart') {
          state.config = null;
          state.configLoadedAt = 0;
          if (serviceInfo('gateway') && serviceInfo('gateway').running) await loadConfig(true);
          if (state.tab === 'overview') { await loadConfig(true); await fetchSnapshot(); renderOverview(); }
        }
      } catch (err) {
        showToast(String((err && err.message) || err), 'error');
        await loadServiceStatus(true);
        if (state.tab === 'tunnel') renderTunnelPane();
      } finally { setBusy(el, false); }
      return;
    }
    if (action === 'history-refresh') { await loadAudit(true); showToast('日志已刷新'); return; }
    if (action === 'history-copy') { await copyText(historyCsv() || '暂无记录', 'CSV '); return; }
    if (action === 'history-copy-json') { await copyText(JSON.stringify((state.audit && state.audit.entries) || [], null, 2), 'JSON '); return; }
  });

  document.addEventListener('input', (ev) => {
    const t = ev.target;
    if (!t) return;
    if (t.id === 'historySearch') { state.historyQuery = t.value; renderHistoryList(); return; }
    if (t.id === 'rulesSearch') { state.toolsQuery = t.value; state.toolsShowLimit = 80; renderRulesList(); return; }
    if (t.id === 'clientNameInput') { state.clientNameDraft = t.value; return; }
    if (t.id === 'namedTunnelName') { state.namedNameDraft = t.value; return; }
    if (t.id === 'namedHostname') { state.namedHostnameDraft = t.value; return; }
    if (t.dataset && t.dataset.reasonId) state.reasonDrafts[t.dataset.reasonId] = t.value;
  });
  document.addEventListener('change', (ev) => {
    const t = ev.target;
    if (!t) return;
    if (t.id === 'historyDecision') { state.historyDecision = t.value; renderHistoryList(); return; }
    if (t.classList && t.classList.contains('rule-mode')) { handleRuleModeChange(t); return; }
    if (t.classList && (t.classList.contains('rule-lease') || t.classList.contains('rule-perm'))) { handleRuleChangeFlagsSafe(t); return; }
  });
  function handleRuleChangeFlagsSafe(t) { handleRuleFlagsChange(t); }

  document.getElementById('modalCopyBtn').addEventListener('click', copyModalToken);
  document.getElementById('modalCloseBtn').addEventListener('click', () => {
    document.getElementById('tokenModal').classList.add('hidden');
    state.modalToken = '';
  });
  document.getElementById('tokenModal').addEventListener('click', (ev) => {
    if (ev.target && ev.target.id === 'tokenModal') {
      document.getElementById('tokenModal').classList.add('hidden');
      state.modalToken = '';
    }
  });
  document.getElementById('bypassModal').addEventListener('click', (ev) => {
    if (ev.target && ev.target.id === 'bypassModal') closeBypassModal();
  });

  // ---------- ticker ----------
  setInterval(() => {
    document.querySelectorAll('.countdown[data-expires]').forEach((el) => {
      el.textContent = timeLeftText(Number(el.dataset.expires) || 0);
    });
    document.querySelectorAll('[data-grant-expires]').forEach((el) => {
      const expires = Number(el.dataset.grantExpires) || 0;
      const left = expires - Date.now();
      el.textContent = left > 0 ? `剩余 ${Math.max(1, Math.ceil(left / 60000))} 分钟` : '已过期';
    });
    document.querySelectorAll('[data-bypass-expires]').forEach((el) => {
      el.textContent = timeLeftText(Number(el.dataset.bypassExpires) || 0);
    });
    const bp = document.getElementById('bypassPill');
    const bypassNow = Boolean(state.snap && state.snap.globalBypass && state.snap.globalBypass.active);
    if (bp && !bp.classList.contains('hidden') && bypassNow) {
      bp.textContent = `全部放行 · ${timeLeftText(state.snap.globalBypass.until)}`;
    }
    if (bypassNow) {
      const sideSub = document.getElementById('sideBypassSub');
      if (sideSub && state.connected) sideSub.textContent = `放行中 · 剩余 ${timeLeftText(state.snap.globalBypass.until)}`;
      const heroBtn = document.querySelector('#pane-overview [data-action="bypass-open"]');
      if (heroBtn && state.tab === 'overview') heroBtn.textContent = `全部放行中 · ${timeLeftText(state.snap.globalBypass.until)}`;
      syncBypassModal();
    }
  }, 1000);

  // ---------- init & polling ----------
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') {
      loadServiceStatus(false);
      const gw = serviceInfo('gateway');
      if (!gw || gw.running) fetchSnapshot();
    }
  });
  setInterval(() => {
    if (document.visibilityState === 'hidden') return;
    const gw = serviceInfo('gateway');
    if (!gw || gw.running || Date.now() - state.serviceLoadedAt > 4000) fetchSnapshot();
    if (!state.connected || state.tab === 'tunnel' || !state.service) loadServiceStatus(false);
    if (state.tab === 'history' && state.connected) loadAudit(false);
  }, 1500);

  if (window.cindyMobile && typeof window.cindyMobile.onUnread === 'function') {
    window.cindyMobile.onUnread((version) => {
      fetchSnapshot().finally(() => {
        requestAnimationFrame(() => window.cindyMobile?.contentRendered?.(version));
      });
    });
  }

  ensureCloudflareVaultKey();
  renderTop();
  loadServiceStatus(false);
  switchTab('overview');
  fetchSnapshot();
})();
