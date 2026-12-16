/* ═══ MODULE:follow —— 企业微信事件驱动任务跟进卡片与按需 WS 监听 ═══════════
 * - 平时不占用企微智能机器人 WebSocket 长连接；仅在有活跃跟进卡片时按需连接；
 * - 复用宿主 routineEvents (im.message.received) 与 scheduler (maxRuns 熔断 + 降级)；
 * - 感知企微单连接冲突 (disconnected_event)，立即停止重连并在卡片与通知明确提示用户；
 * - 组织共享机器人的长连接由组织服务器占用，永不为它启动长连接；
 * - 本地有界缓存入站回复，供唤醒后的 Agent 通过 follow_read_replies 读取回复原文。
 * ══════════════════════════════════════════════════════════════════════════ */

const WecomFollow = (() => {
  const TOOL_CARD = 'follow_card';
  const TOOL_GET_SETTINGS = 'follow_settings';
  const TOOL_SET_SETTINGS = 'set_follow_settings';
  const TOOL_READ_REPLIES = 'follow_read_replies';
  const FOLLOW_TOOLS = new Set([TOOL_CARD, TOOL_GET_SETTINGS, TOOL_SET_SETTINGS, TOOL_READ_REPLIES]);
  const EVENT_TYPE = 'im.message.received';

  const DEFAULT_SETTINGS = {
    autoStart: true,
    maxTurns: 5,
    durationHours: 72,
    autoReply: false,
    pauseOnSelfReply: false,
  };
  const MIN_TURNS = 1;
  const MAX_TURNS = 50;
  const MIN_DURATION_HOURS = 1;
  const MAX_DURATION_HOURS = 168;
  const TURN_PRESETS = [3, 5, 10, 20];
  const DURATION_PRESETS = [24, 72, 168];
  const WS_POLL_INTERVAL_MS = 2500;
  const CARD_MIN_INTERVAL_MS = 1050;
  const MAX_REPLIES_PER_CHAT = 50;
  const MAX_CHATS_STORED = 40;

  const CONFLICT_NOTE = '检测到同机器人长连接冲突，已停止重连。可能被组织的企业微信机器人、Cindy 桌面端个人企微 IM 或其他设备占用：停用占用方后点「重试连接」，或换用你自己的机器人重新发起跟进。';
  const ORG_BOT_NOTE = '当前连接的是组织共享的企业微信机器人，它的长连接由组织服务器占用，这里不会为它启动任务跟进。请在插件设置中断开它并扫码连接你自己的机器人，再重新发起跟进。';

  const SETTINGS_PATH = 'follow/settings.json';
  const INDEX_PATH = 'follow/index.json';
  const REPLIES_PATH = 'follow/replies.json';
  const CARD_DIR = 'follow/cards/';

  const GREEN = 'light-dark(#1a7f37,#3fb950)';
  const AMBER = 'light-dark(#b45309,#f59e0b)';
  const BLUE = 'light-dark(#0969da,#58a6ff)';
  const PILL = 'display:inline-flex;align-items:center;justify-content:center;height:30px;padding:0 12px;border-radius:9999px;font-size:12.5px;font-weight:500;white-space:nowrap;';
  const CARD_CSS = '<style>' +
    '*{box-sizing:border-box}' +
    'button{font:inherit;color:inherit;margin:0;padding:0;border:0;background:var(--bg,transparent);cursor:pointer;user-select:none}' +
    'button:disabled{cursor:default;opacity:.5}' +
    'button:focus-visible{outline:2px solid var(--focus-ring,#417cdd);outline-offset:2px}' +
    '</style>';

  const cardLocks = Object.create(null);
  const lastDeliveredAt = Object.create(null);
  let cardMinIntervalMs = CARD_MIN_INTERVAL_MS;
  let wsPollIntervalMs = WS_POLL_INTERVAL_MS;
  let pollTimer = null;
  let polling = false;
  let wsState = { status: 'idle', binding: '', conflictAt: null, errorCode: null };
  let notifiedConflictAt = null;
  let notifiedOrgBot = '';
  let lastReportedStatus = null;
  let selfIdentity = { binding: '', userId: '', checkedAt: 0 };
  let bootScheduled = false;

  const esc = (v) => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const clamp = (n, min, max, fallback) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
  };
  const cleanText = (v, max) => typeof v === 'string'
    ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim().slice(0, max)
    : '';
  const delayMs = (ms) => typeof setTimeout === 'function' ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

  function withCardLock(id, fn) {
    const prev = cardLocks[id] || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    cardLocks[id] = next.catch(() => {});
    return next;
  }

  async function readJson(path, fallback) {
    try {
      const res = await cindy.fs({ op: 'read', root: 'data', path });
      if (!res?.ok || typeof res.content !== 'string') return fallback;
      const parsed = JSON.parse(res.content);
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  async function writeJson(path, data) {
    try {
      const res = await cindy.fs({ op: 'write', root: 'data', path, content: JSON.stringify(data) });
      return !!res?.ok;
    } catch {
      return false;
    }
  }

  function normalizeSettings(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      autoStart: typeof src.autoStart === 'boolean' ? src.autoStart : DEFAULT_SETTINGS.autoStart,
      maxTurns: clamp(src.maxTurns, MIN_TURNS, MAX_TURNS, DEFAULT_SETTINGS.maxTurns),
      durationHours: clamp(src.durationHours, MIN_DURATION_HOURS, MAX_DURATION_HOURS, DEFAULT_SETTINGS.durationHours),
      autoReply: typeof src.autoReply === 'boolean' ? src.autoReply : DEFAULT_SETTINGS.autoReply,
      pauseOnSelfReply: typeof src.pauseOnSelfReply === 'boolean' ? src.pauseOnSelfReply : DEFAULT_SETTINGS.pauseOnSelfReply,
    };
  }

  async function loadSettings() {
    return normalizeSettings(await readJson(SETTINGS_PATH, DEFAULT_SETTINGS));
  }

  async function saveSettings(patch) {
    const current = await loadSettings();
    const next = normalizeSettings({ ...current, ...(patch || {}) });
    const ok = await writeJson(SETTINGS_PATH, next);
    return { ok, settings: ok ? next : current };
  }

  function cardPath(id) {
    return CARD_DIR + id.replace(/[^a-zA-Z0-9_-]/g, '_') + '.json';
  }

  async function loadIndex() {
    const idx = await readJson(INDEX_PATH, { ids: [] });
    return Array.isArray(idx.ids) ? idx.ids.filter((id) => typeof id === 'string') : [];
  }

  async function addToIndex(id) {
    const ids = await loadIndex();
    if (!ids.includes(id)) {
      ids.push(id);
      if (ids.length > 60) ids.splice(0, ids.length - 60);
      await writeJson(INDEX_PATH, { ids });
    }
  }

  async function loadCard(id) {
    if (!id || typeof id !== 'string') return null;
    const card = await readJson(cardPath(id), null);
    return card && card.id === id ? card : null;
  }

  async function saveCard(card) {
    if (!await writeJson(cardPath(card.id), card)) return false;
    await withCardLock(INDEX_PATH, () => addToIndex(card.id));
    return true;
  }

  // An event may arrive after a pause, finish or restart. Only update the
  // same run, and preserve any user edits made while the event was in flight.
  function updateCurrentCard(snapshot, update) {
    return withCardLock(snapshot.id, async () => {
      const latest = await loadCard(snapshot.id);
      if (!latest || latest.stage !== snapshot.stage || latest.scheduleId !== snapshot.scheduleId ||
          latest.binding !== snapshot.binding || latest.startedAt !== snapshot.startedAt) return;
      await update(latest);
      Object.assign(snapshot, latest);
    });
  }

  async function listAllCards() {
    const ids = await loadIndex();
    const cards = [];
    for (const id of ids) {
      const card = await loadCard(id);
      if (card) cards.push(card);
    }
    return cards;
  }

  async function appendReply(card, msg) {
    const store = await readJson(REPLIES_PATH, { cards: {} });
    const cards = store.cards || {};
    const list = cards[card.id] || [];
    if (list.some((item) => item.msgId === msg.msgId)) return false;
    list.push(msg);
    delete cards[card.id];
    cards[card.id] = list.slice(-MAX_REPLIES_PER_CHAT);
    const keys = Object.keys(cards);
    if (keys.length > MAX_CHATS_STORED) delete cards[keys[0]];
    return writeJson(REPLIES_PATH, { cards });
  }

  function parseHostMcpResult(raw) {
    const payload = raw?.result ?? raw;
    const part = payload?.content?.find((item) => item.type === 'text');
    const parsed = part ? jsonBody(part.text) : payload?.structuredContent ?? payload;
    if (!parsed || raw?.ok === false || payload?.isError || parsed.ok === false) {
      throw new Error(parsed?.message || parsed?.error || part?.text || 'Scheduler call failed');
    }
    return parsed.ok === true ? parsed.data : parsed;
  }

  async function callScheduler(tool, args) {
    if (typeof cindy === 'undefined' || !cindy?.host || typeof cindy.host.call !== 'function') {
      const err = new Error('当前 Cindy 版本不支持从卡片直接管理自动跟进，请更新 Cindy 客户端');
      err.errorCode = 'UNSUPPORTED_CAPABILITY';
      throw err;
    }
    const payload = tool === 'schedule_list_event_sources'
      ? { ...(args || {}) }
      : { device: 'local', ...(args || {}) };
    return parseHostMcpResult(await cindy.host.call('cindy_scheduler', tool, payload));
  }

  async function routineReq(req) {
    try {
      if (typeof cindy !== 'undefined' && cindy?.routines && typeof cindy.routines.request === 'function') {
        return await Promise.resolve(cindy.routines.request(req));
      }
      if (typeof cindy !== 'undefined' && cindy && typeof cindy.send === 'function') {
        return await Promise.resolve(cindy.send({ type: 'routine-request', ...req }));
      }
    } catch (error) {
      return { ok: false, message: error?.message || String(error) };
    }
    return { ok: false, message: 'routines unavailable' };
  }

  async function reportListenStatus(status) {
    if (lastReportedStatus === status) return;
    const res = await routineReq({ action: 'status', status });
    if (res?.ok === true) lastReportedStatus = status;
  }

  async function resolveOwnPluginId() {
    const own = typeof channel !== 'undefined' && typeof channel.name === 'string' ? channel.name.trim() : 'wecom';
    const res = await callScheduler('schedule_list_event_sources', {});
    const sources = Array.isArray(res?.sources) ? res.sources : [];
    for (const s of sources) {
      if (!s || typeof s.plugin !== 'string') continue;
      const events = Array.isArray(s.events) ? s.events : [];
      if (!events.some((ev) => ev?.type === EVENT_TYPE)) continue;
      const at = s.plugin.length - own.length;
      if (s.plugin === own || (at > 0 && s.plugin.slice(at) === own && /(__|\/)$/.test(s.plugin.slice(0, at)))) {
        return s.plugin;
      }
    }
    const err = new Error('当前宿主尚未注册企业微信插件的消息事件源，请确认插件已启用并更新 Cindy 客户端');
    err.errorCode = 'EVENT_SOURCE_MISSING';
    throw err;
  }

  function buildScheduleWebhookTrigger(pluginId, card, includeMaxRuns) {
    const filters = [
      { field: 'chat_id', operator: 'equals', value: card.chatId },
    ];
    if (card.pauseOnSelfReply === true) {
      filters.push({ field: 'from_self', operator: 'not-equals', value: 'true' });
    }
    const trigger = {
      source: {
        preset: 'plugin',
        sources: [{ plugin: pluginId, events: [EVENT_TYPE], filters }],
      },
    };
    if (includeMaxRuns !== false) trigger.maxRuns = card.maxTurns;
    return trigger;
  }

  function isUnsupportedMaxRunsError(err) {
    return /maxRuns|additionalProperties|unknown.*property/i.test(String(err?.message || ''));
  }

  function buildFollowPrompt(card) {
    return [
      '企业微信任务跟进已收到「' + (card.targetName || '该会话') + '」的新回复。',
      '跟进目标：' + card.goal,
      '请先调用 wecom 插件的 follow_read_replies({ card_id: ' + JSON.stringify(card.id) + ' }) 读取刚刚收到的回复原文（企业微信无远程聊天历史接口，回复由插件实时缓存）。',
      '拿到所需信息后直接继续推进原任务，无需客套闲聊；',
      card.autoReply
        ? '若推进受阻确实需要补充追问，可在目标范围内直接通过 message/aibot/send（confirmed: true）简短追问。'
        : '若需要向对方追问，先汇报现状和拟发内容并请用户确认，勿擅自发消息。',
      '目标达成后调用 follow_card({ card_id: ' + JSON.stringify(card.id) + ', finish: true, to_latest: true, status_note: "<最终结论>" }) 自动结束跟进并通知用户。',
    ].join('\n');
  }

  async function resolveSelfUserId(account, callId) {
    if (!account) return '';
    if (selfIdentity.binding === account.binding && Date.now() - selfIdentity.checkedAt < 10 * 60 * 1000) {
      return selfIdentity.userId;
    }
    try {
      const data = await officeOperation('office_call', { tool: 'identity/whoami', arguments: {} }, callId);
      let userId = typeof data?.userid === 'string' ? data.userid : '';
      if (!userId && typeof data?.extra_identity_context === 'string') {
        const match = /授权真人用户身份[：:][\s\S]*?ID[：:]\s*([^\s<]+)/.exec(data.extra_identity_context);
        if (match) userId = match[1];
      }
      selfIdentity = { binding: account.binding, userId, checkedAt: Date.now() };
      return userId;
    } catch {
      return selfIdentity.binding === account.binding ? selfIdentity.userId : '';
    }
  }

  async function ensureWsStarted(force = false) {
    const account = await officeAccount();
    if (!account) {
      wsState = { status: 'not_configured', binding: '', conflictAt: null, errorCode: 'OFFICE_REQUIRED' };
      return wsState;
    }
    // Starting a second long connection would disconnect the organization's bot for everyone.
    if (await sharedOrgBot(account)) {
      wsState = { status: 'org_bot', binding: account.binding, conflictAt: null, errorCode: 'WS_ORG_BOT' };
      return wsState;
    }
    if (!force && wsState.status === 'conflict' && wsState.binding === account.binding) {
      return wsState;
    }
    try {
      const res = await officeRequest('ws/start' + account.slot, { binding: account.binding, force });
      if (res?.ok) {
        wsState = {
          status: res.status || 'connecting',
          binding: account.binding,
          conflictAt: res.conflictAt || null,
          errorCode: res.errorCode || null,
        };
      } else {
        wsState = {
          status: res?.errorCode === 'OFFICE_REQUIRED' ? 'auth_failed' : 'disconnected',
          binding: account.binding,
          conflictAt: null,
          errorCode: res?.errorCode || 'WS_UNAVAILABLE',
        };
      }
    } catch {
      wsState = { status: 'disconnected', binding: account.binding, conflictAt: null, errorCode: 'WS_UNAVAILABLE' };
    }
    return wsState;
  }

  async function stopWsListener() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    try { await officeRequest('ws/stop', {}); } catch { /* Worker may already be stopped. */ }
    wsState = { status: 'idle', binding: '', conflictAt: null, errorCode: null };
    await reportListenStatus('disconnected');
  }

  function hasActiveTargets(cards) {
    return cards.some((c) => c.stage === 'active');
  }

  function ensurePollTimer() {
    if (pollTimer || typeof setInterval !== 'function') return;
    pollTimer = setInterval(() => { void pollOnce(false); }, wsPollIntervalMs);
    pollTimer.unref?.();
  }

  async function syncSchedule(card) {
    if (!card.scheduleId || card.stage !== 'active') return;
    let schedule;
    try {
      schedule = await callScheduler('schedule_get', { id: card.scheduleId });
    } catch { return; }
    const status = schedule?.webhookStatus;
    if (Number.isInteger(status?.dispatched)) card.turnsUsed = status.dispatched;
    if (status?.limitReachedAt || card.turnsUsed >= card.maxTurns) {
      card.stage = 'limit_reached';
      card.note = '已达到最大跟进轮次上限，自动停止。';
    } else if (!schedule || schedule.status === 'paused' || schedule.status === 'expired') {
      card.stage = schedule?.status === 'expired' ? 'expired' : 'paused';
      card.note = '本机自动化已停止。';
    }
    if (!schedule) card.scheduleId = null;
  }

  async function disconnectBot() {
    await stopWsListener();
    for (const id of await loadIndex()) {
      await withCardLock(id, async () => {
        const card = await loadCard(id);
        if (!card?.scheduleId) return;
        card.stage = 'done';
        card.note = '机器人连接已变更，请重新发起跟进。';
        await stopCardSchedule(card);
        await saveCard(card);
      });
    }
  }

  async function reconcileListener(forceStart = false) {
    const account = await officeAccount();
    const cards = (await listAllCards()).filter((c) => account && c.binding === account.binding);
    if (!hasActiveTargets(cards)) {
      if (wsState.status !== 'idle' || pollTimer) await stopWsListener();
      return;
    }
    const state = await ensureWsStarted(forceStart);
    if (state.status === 'org_bot') {
      await handleOrgBotState(cards, account);
      return;
    }
    if (state.status === 'conflict') {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      await handleConflictState(cards, state.conflictAt || Date.now());
      return;
    }
    ensurePollTimer();
    await reportListenStatus(state.status === 'connected' ? 'listening' : 'disconnected');
  }

  async function handleConflictState(cards, at) {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    await reportListenStatus('error');
    const affected = cards.filter((c) => c.stage === 'active' || c.stage === 'conflict');
    for (const snapshot of affected) {
      await updateCurrentCard(snapshot, async (card) => {
        card.stage = 'conflict';
        card.conflictAt = at;
        card.note = CONFLICT_NOTE;
        await saveCard(card);
        await deliverCard(card);
      });
    }
    if (notifiedConflictAt !== at) {
      notifiedConflictAt = at;
      try {
        await cindy.send({
          type: 'notify',
          tone: 'warning',
          text: '企业微信自动跟进检测到机器人长连接冲突（可能被组织的企业微信机器人、Cindy 桌面端个人企微 IM 或其他设备占用），已停止重连，请在跟进卡片处理。',
        });
      } catch { /* Best-effort toast. */ }
    }
  }

  // The saved bot is the organization's shared bot: stop listening and keep it stopped.
  async function handleOrgBotState(cards, account) {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    try { await officeRequest('ws/stop', {}); } catch { /* Worker may already be stopped. */ }
    const binding = account?.binding || '';
    wsState = { status: 'org_bot', binding, conflictAt: null, errorCode: 'WS_ORG_BOT' };
    await reportListenStatus('error');
    const affected = cards.filter((c) => c.stage === 'active' || c.stage === 'conflict');
    for (const snapshot of affected) {
      await updateCurrentCard(snapshot, async (card) => {
        card.stage = 'paused';
        card.note = ORG_BOT_NOTE;
        await stopCardSchedule(card);
        await saveCard(card);
        await deliverCard(card);
      });
    }
    if (affected.length && notifiedOrgBot !== binding) {
      notifiedOrgBot = binding;
      try {
        await cindy.send({ type: 'notify', tone: 'warning', text: '企业微信任务跟进已暂停：' + ORG_BOT_NOTE });
      } catch { /* Best-effort toast. */ }
    }
  }

  async function pollOnce(forceRefresh = false) {
    if (polling) return { ok: true, skipped: true };
    polling = true;
    try {
      const account = await officeAccount();
      const cards = (await listAllCards()).filter((c) => account && c.binding === account.binding);
      const activeCards = cards.filter((c) => c.stage === 'active');
      const now = Date.now();
      for (const snapshot of activeCards) {
        if (!snapshot.expireAt || now < snapshot.expireAt) continue;
        await updateCurrentCard(snapshot, async (card) => {
          card.stage = 'expired';
          card.note = '已到达等待有效期，自动停止跟进。';
          await stopCardSchedule(card);
          await saveCard(card);
          await deliverCard(card);
        });
      }
      const remainingActive = cards.filter((c) => c.stage === 'active');
      if (!remainingActive.length) {
        await stopWsListener();
        return { ok: true, status: 'idle', delivered: 0 };
      }
      // Discovery is cached, so a newly announced organization bot is still caught while listening.
      if (await sharedOrgBot(account)) {
        await handleOrgBotState(cards, account);
        return { ok: true, status: 'org_bot', delivered: 0 };
      }
      let res = await officeRequest('ws/poll', {});
      if (!res?.ok) return { ok: false, status: wsState.status };
      if (res.status === 'idle' || (forceRefresh && res.status === 'disconnected')) {
        await ensureWsStarted(false);
        res = await officeRequest('ws/poll', {});
        if (!res?.ok) return { ok: false, status: wsState.status };
      }
      if (res.binding && res.binding !== account.binding) {
        await stopWsListener();
        return { ok: false, status: 'idle' };
      }
      wsState = {
        status: res.status || wsState.status,
        binding: res.binding || wsState.binding,
        conflictAt: res.conflictAt || null,
        errorCode: res.errorCode || null,
      };
      if (wsState.status === 'conflict') {
        await handleConflictState(cards, wsState.conflictAt || Date.now());
        return { ok: true, status: 'conflict', delivered: 0 };
      }
      if (wsState.status === 'auth_failed') {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        await reportListenStatus('error');
        for (const snapshot of remainingActive) {
          await updateCurrentCard(snapshot, async (card) => {
            card.stage = 'paused';
            card.note = '机器人凭证鉴权失败，请在插件设置重新验证 Bot ID / Secret 后重试。';
            await saveCard(card);
            await deliverCard(card);
          });
        }
        return { ok: true, status: 'auth_failed', delivered: 0 };
      }
      await reportListenStatus(wsState.status === 'connected' ? 'listening' : 'disconnected');
      const selfId = await resolveSelfUserId(account);
      const messages = Array.isArray(res.messages) ? res.messages : [];
      let delivered = 0;
      for (const msg of messages) {
        const fromSelf = !!(selfId && msg.senderId && msg.senderId === selfId);
        const matched = remainingActive.filter((c) => c.stage === 'active' && c.chatId === msg.chatId && msg.receivedAt >= c.startedAt);
        if (!matched.length) continue;
        const ready = [];
        for (const snapshot of matched) {
          await updateCurrentCard(snapshot, async (card) => {
            if (!fromSelf || !card.pauseOnSelfReply) {
              if (await appendReply(card, { ...msg, fromSelf })) ready.push(snapshot);
              return;
            }
            card.stage = 'paused';
            card.note = '检测到你本人在企微回复了该会话，已自动暂停跟进。';
            await stopCardSchedule(card);
            await saveCard(card);
            await deliverCard(card);
            try {
              await cindy.send({
                type: 'notify',
                tone: 'info',
                text: '检测到你在企业微信亲自回复了「' + (card.targetName || '该会话') + '」，已自动暂停自动跟进。',
              });
            } catch { /* Best-effort toast. */ }
          });
        }
        if (!ready.length) continue;
        const published = await routineReq({
          action: 'publish',
          event: {
            id: 'wecom-im:' + msg.msgId,
            type: EVENT_TYPE,
            occurredAt: msg.receivedAt,
            subject: cleanText((fromSelf ? '我' : '企微回复') + '：' + (msg.text || '[消息]'), 200),
            data: {
              chat_id: msg.chatId,
              message_id: msg.msgId,
              sender_id: msg.senderId,
              chat_type: msg.chatType,
              from_self: fromSelf,
              msg_type: msg.msgType,
            },
          },
        });
        if (!published?.ok || published.duplicate || published.accepted === 0) continue;
        delivered++;
        for (const snapshot of ready) {
          await updateCurrentCard(snapshot, async (card) => {
            card.lastReplyAt = msg.receivedAt;
            if (card.hostMaxRunsSupported) {
              await syncSchedule(card);
            } else if (++card.turnsUsed >= card.maxTurns) {
              card.stage = 'limit_reached';
              card.note = '已达到最大跟进轮次上限（' + card.maxTurns + ' 轮），自动停止。';
              await stopCardSchedule(card);
            }
            await saveCard(card);
            await deliverCard(card);
          });
        }
      }
      if (!hasActiveTargets(cards)) await reconcileListener(false);
      return { ok: true, status: wsState.status, delivered };
    } finally {
      polling = false;
    }
  }

  async function startCardSchedule(card, forceWs = false) {
    const account = await officeAccount();
    if (!account || card.binding !== account.binding) {
      throw problem('OFFICE_REQUIRED', '请先在插件设置中连接企业微信智能机器人，再开启自动跟进。');
    }
    const ws = await ensureWsStarted(forceWs);
    if (ws.status === 'org_bot') {
      throw problem('WS_ORG_BOT', ORG_BOT_NOTE, { outcome: 'not_executed' });
    }
    if (ws.status === 'conflict') {
      card.stage = 'conflict';
      card.conflictAt = ws.conflictAt || Date.now();
      card.note = CONFLICT_NOTE;
      return card;
    }
    if (!['connected', 'connecting'].includes(ws.status)) {
      throw problem('WS_UNAVAILABLE', '机器人未连接，请检查插件设置后重试。');
    }
    if (card.scheduleId && card.stage !== 'conflict') await stopCardSchedule(card);
    let scheduleId = card.scheduleId || null;
    let hostMaxRunsSupported = card.hostMaxRunsSupported !== false;
    const expireAt = Date.now() + card.durationHours * 3600 * 1000;
    try {
      const pluginId = card.pluginId || await resolveOwnPluginId();
      card.pluginId = pluginId;
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
      const payload = {
        name: '企微跟进 · ' + (card.targetName || card.chatId),
        targetSessionId: card.sessionId,
        agentKind: 'claude-code',
        prompt: buildFollowPrompt(card),
        recurring: true,
        manual: true,
        cronExpr: '0 * * * *',
        timezone: tz,
        expireAt,
        silentWhenIdle: true,
        webhookTrigger: buildScheduleWebhookTrigger(pluginId, card, hostMaxRunsSupported),
      };
      let res;
      try {
        res = scheduleId
          ? await callScheduler('schedule_update', { id: scheduleId, prompt: payload.prompt, expireAt, webhookTrigger: payload.webhookTrigger })
          : await callScheduler('schedule_create', payload);
      } catch (err) {
        if (!isUnsupportedMaxRunsError(err)) throw err;
        hostMaxRunsSupported = false;
        payload.webhookTrigger = buildScheduleWebhookTrigger(pluginId, card, false);
        res = scheduleId
          ? await callScheduler('schedule_update', { id: scheduleId, prompt: payload.prompt, expireAt, webhookTrigger: payload.webhookTrigger })
          : await callScheduler('schedule_create', payload);
      }
      const sched = res?.schedule || res;
      if (!sched?.id) throw new Error('Missing schedule id');
      scheduleId = sched.id;
    } catch {
      if (!hasActiveTargets(await listAllCards())) await stopWsListener();
      throw problem('FOLLOW_SCHEDULE_FAILED', '跟进调度未能确认，请检查本机自动化列表和插件事件权限。');
    }
    card.scheduleId = scheduleId;
    card.hostMaxRunsSupported = hostMaxRunsSupported;
    card.expireAt = expireAt;
    card.startedAt = Date.now();
    card.turnsUsed = 0;
    card.stage = 'active';
    card.note = null;
    ensurePollTimer();
    await reportListenStatus(ws.status === 'connected' ? 'listening' : 'disconnected');
    return card;
  }

  async function stopCardSchedule(card) {
    if (!card.scheduleId) return;
    try { await callScheduler('schedule_delete', { id: card.scheduleId }); } catch { /* Already deleted or unsupported. */ }
    card.scheduleId = null;
  }

  function stageBadge(card) {
    const map = {
      pending: ['待开启', BLUE],
      active: [wsState.status === 'connected' ? '监听中' : '连接中', GREEN],
      paused: ['已暂停', AMBER],
      conflict: ['长连接冲突', AMBER],
      limit_reached: ['已达轮次上限', AMBER],
      expired: ['已到期', AMBER],
      done: ['已完成', GREEN],
    };
    const [label, color] = map[card.stage] || ['未知', BLUE];
    return '<span style="display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:500;color:' + color + ';background:color-mix(in srgb,' + color + ' 12%,transparent)">● ' + esc(label) + '</span>';
  }

  function renderFollowCard(card, settings) {
    const cfg = settings || DEFAULT_SETTINGS;
    const target = esc(card.targetName || '企业微信会话');
    const goal = esc(card.goal || '');
    const turns = (card.turnsUsed || 0) + '/' + card.maxTurns + ' 轮';
    const meta = turns + ' · 有效期 ' + card.durationHours + 'h' + (card.autoReply ? ' · 允许追问' : '');
    const conflictBanner = card.stage === 'conflict'
      ? '<div style="margin-top:8px;padding:9px 11px;border-radius:9px;border:1px solid color-mix(in srgb,' + AMBER + ' 35%,transparent);background:color-mix(in srgb,' + AMBER + ' 10%,transparent);font-size:12px;line-height:1.5;color:var(--text-primary)">' +
        '<strong style="color:' + AMBER + '">检测到企微机器人长连接冲突</strong><br>' +
        '同一机器人全网只允许一条长连接，可能已被组织的企业微信机器人、Cindy 桌面端「设置 → IM 机器人 → 企业微信」中的个人企微 IM 或其他设备占用。若是桌面端个人企微 IM，先停用再点「重试连接」；若是组织机器人，请在插件设置扫码连接你自己的机器人后重新发起跟进。</div>'
      : '';
    const noteLine = card.note && card.stage !== 'conflict'
      ? '<div style="margin-top:6px;font-size:12px;color:var(--text-secondary)">' + esc(card.note) + '</div>'
      : '';

    const actions = [];
    const btn = (id, label, primary) => '<button data-ghost-action="' + id + '" style="' + PILL +
      (primary
        ? 'background:var(--accent-cta-bg,#1f1f1e);color:var(--accent-pure-cta-fg,#fff)'
        : 'border:1px solid var(--border-default,#d8d8d4);color:var(--text-primary)') +
      '">' + esc(label) + '</button>';
    if (card.stage === 'pending') actions.push(btn('wflw:start', '开启跟进', true));
    else if (card.stage === 'active') {
      actions.push(btn('wflw:pause', '暂停', false));
      actions.push(btn('wflw:finish', '标记完成', false));
      actions.push(btn('wflw:refresh', '刷新状态', false));
    } else if (card.stage === 'conflict') {
      actions.push(btn('wflw:retry', '重试连接', true));
      actions.push(btn('wflw:finish', '结束跟进', false));
    } else if (card.stage === 'paused' || card.stage === 'limit_reached' || card.stage === 'expired') {
      actions.push(btn('wflw:resume', '继续跟进', true));
      actions.push(btn('wflw:finish', '结束', false));
    }
    actions.push(btn('wflw:settings', card.settingsOpen ? '收起设置' : '默认设置', false));

    let drawer = '';
    if (card.settingsOpen) {
      const toggle = (id, label, on) => '<button data-ghost-action="' + id + '" style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:8px;font-size:12px;border:1px solid var(--border-default,#d8d8d4);background:' +
        (on ? 'color-mix(in srgb,' + GREEN + ' 12%,transparent)' : 'transparent') + '">' +
        (on ? '✓ ' : '') + esc(label) + '</button>';
      drawer = '<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border-default,#e5e5e0);display:flex;flex-wrap:wrap;gap:6px">' +
        toggle('wflw:toggle:autoStart', '发卡自动开启', cfg.autoStart) +
        toggle('wflw:toggle:autoReply', '受阻自动追问', cfg.autoReply) +
        toggle('wflw:toggle:pauseOnSelfReply', '本人回复时暂停', cfg.pauseOnSelfReply) +
        TURN_PRESETS.map((n) => toggle('wflw:turns:' + n, n + ' 轮', cfg.maxTurns === n)).join('') +
        DURATION_PRESETS.map((h) => toggle('wflw:hours:' + h, h + 'h', cfg.durationHours === h)).join('') +
        '</div>';
    }

    return CARD_CSS +
      '<div style="padding:12px 14px;border-radius:12px;border:1px solid var(--border-default,#e2e2dd);background:var(--surface,#fff);color:var(--text-primary,#1f1f1e);font:13px/1.45 -apple-system,BlinkMacSystemFont,sans-serif">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><strong>企微跟进 · ' + target + '</strong>' + stageBadge(card) + '</div>' +
      '<span style="font-size:11.5px;color:var(--text-secondary)">' + esc(meta) + '</span></div>' +
      '<div style="margin-top:6px;color:var(--text-secondary)">' + goal + '</div>' +
      conflictBanner + noteLine +
      '<div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:6px">' + actions.join('') + '</div>' +
      drawer + '</div>';
  }

  function estimateCardHeight(card) {
    let h = 136;
    if (card.stage === 'conflict') h += 96;
    else if (card.note) h += card.note.length > 50 ? 44 : 24;
    if (card.settingsOpen) h += 78;
    return h;
  }

  async function deliverCard(card, settings, sourceCallId) {
    const callId = card.callId;
    if (!callId || typeof cindy?.send !== 'function') return false;
    if (cardMinIntervalMs > 0 && lastDeliveredAt[callId]) {
      const wait = lastDeliveredAt[callId] + cardMinIntervalMs - Date.now();
      if (wait > 0) await delayMs(wait);
    }
    const cfg = settings || await loadSettings();
    try {
      await Promise.resolve(cindy.send({
        type: 'card-update',
        callId,
        ...(sourceCallId && sourceCallId !== callId ? { sourceCallId } : {}),
        v: 2,
        state: 'done',
        html: renderFollowCard(card, cfg),
        height: estimateCardHeight(card),
      }));
      lastDeliveredAt[callId] = Date.now();
      return true;
    } catch {
      return false;
    }
  }

  async function handleFollowCardTool(msg) {
    const args = requireObject(msg.args ?? {});
    const settings = await loadSettings();
    const sessionId = textField(args.session_context?.session_id, '当前 Cindy 会话', 160);
    const account = await officeAccount();
    if (!account) throw problem('OFFICE_REQUIRED', officeErrors.OFFICE_REQUIRED);
    let card = args.card_id ? await loadCard(args.card_id) : null;
    if (card && (card.sessionId !== sessionId || card.binding !== account.binding)) card = null;

    if (!card) {
      if (args.card_id) return { ok: false, errorCode: 'FOLLOW_NOT_FOUND', message: '未找到对应的跟进卡片。' };
      const chatId = textField(args.chat_id, 'chat_id', 128);
      const goal = textField(args.goal, 'goal', 240);
      card = {
        id: crypto.randomUUID(),
        callId: msg.callId,
        sessionId,
        binding: account.binding,
        chatId,
        targetName: cleanText(args.target_name, 60) || '企业微信会话',
        goal,
        stage: 'pending',
        maxTurns: clamp(args.max_turns, MIN_TURNS, MAX_TURNS, settings.maxTurns),
        durationHours: clamp(args.duration_hours, MIN_DURATION_HOURS, MAX_DURATION_HOURS, settings.durationHours),
        autoReply: typeof args.auto_reply === 'boolean' ? args.auto_reply : settings.autoReply,
        pauseOnSelfReply: typeof args.pause_on_self_reply === 'boolean' ? args.pause_on_self_reply : settings.pauseOnSelfReply,
        turnsUsed: 0,
        note: cleanText(args.status_note, 200) || null,
        settingsOpen: false,
        createdAt: Date.now(),
      };
      const shouldStart = typeof args.auto_start === 'boolean' ? args.auto_start : settings.autoStart;
      if (shouldStart) await startCardSchedule(card, false);
      await saveCard(card);
      await deliverCard(card, settings, msg.callId);
      return {
        card_id: card.id,
        stage: card.stage,
        ws_status: wsState.status,
        max_turns: card.maxTurns,
        duration_hours: card.durationHours,
        ...(card.stage === 'conflict' ? { errorCode: 'WS_CONFLICT', message: card.note } : {}),
      };
    }

    return withCardLock(card.id, async () => {
      const latest = await loadCard(card.id);
      if (!latest) return { ok: false, errorCode: 'FOLLOW_NOT_FOUND', message: '未找到对应的跟进卡片。' };
      if (typeof args.status_note === 'string') latest.note = cleanText(args.status_note, 200) || null;
      if (args.to_latest === true && msg.callId) latest.callId = msg.callId;
      if (args.finish === true) {
        latest.stage = 'done';
        await stopCardSchedule(latest);
        await saveCard(latest);
        await reconcileListener(false);
      } else if (args.auto_start === true && latest.stage !== 'active') {
        await startCardSchedule(latest, latest.stage === 'conflict');
        await saveCard(latest);
      } else {
        await saveCard(latest);
      }
      await deliverCard(latest, settings, msg.callId);
      return {
        card_id: latest.id,
        stage: latest.stage,
        turns_used: latest.turnsUsed || 0,
        max_turns: latest.maxTurns,
        ws_status: wsState.status,
      };
    });
  }

  async function handleFollowSettingsRead(msg) {
    const settings = await loadSettings();
    const sessionId = typeof msg.args?.session_context?.session_id === 'string' ? msg.args.session_context.session_id : '';
    const account = await officeAccount();
    const all = await listAllCards();
    const cards = all.filter((c) => sessionId && c.sessionId === sessionId && account && c.binding === account.binding)
      .map((c) => ({
        card_id: c.id, target_name: c.targetName, goal: c.goal, stage: c.stage,
        turns_used: c.turnsUsed || 0, max_turns: c.maxTurns, duration_hours: c.durationHours,
      }));
    return {
      defaults: {
        auto_start: settings.autoStart,
        max_turns: settings.maxTurns,
        duration_hours: settings.durationHours,
        auto_reply: settings.autoReply,
        pause_on_self_reply: settings.pauseOnSelfReply,
      },
      ws_status: wsState.status,
      ...(wsState.conflictAt ? { conflict_at: wsState.conflictAt } : {}),
      cards,
    };
  }

  async function handleFollowSettingsWrite(msg) {
    const args = requireObject(msg.args ?? {});
    const patch = {};
    if (typeof args.auto_start === 'boolean') patch.autoStart = args.auto_start;
    if (args.max_turns !== undefined) patch.maxTurns = clamp(args.max_turns, MIN_TURNS, MAX_TURNS, DEFAULT_SETTINGS.maxTurns);
    if (args.duration_hours !== undefined) patch.durationHours = clamp(args.duration_hours, MIN_DURATION_HOURS, MAX_DURATION_HOURS, DEFAULT_SETTINGS.durationHours);
    if (typeof args.auto_reply === 'boolean') patch.autoReply = args.auto_reply;
    if (typeof args.pause_on_self_reply === 'boolean') patch.pauseOnSelfReply = args.pause_on_self_reply;
    const saved = await saveSettings(patch);
    return {
      ok: saved.ok,
      defaults: {
        auto_start: saved.settings.autoStart,
        max_turns: saved.settings.maxTurns,
        duration_hours: saved.settings.durationHours,
        auto_reply: saved.settings.autoReply,
        pause_on_self_reply: saved.settings.pauseOnSelfReply,
      },
    };
  }

  async function handleReadReplies(msg) {
    const args = requireObject(msg.args ?? {});
    const sessionId = textField(args.session_context?.session_id, '当前 Cindy 会话', 160);
    const account = await officeAccount();
    const cards = args.card_id ? [await loadCard(args.card_id)] : (await listAllCards()).reverse();
    const card = cards.find((c) => c && c.sessionId === sessionId && account && c.binding === account.binding &&
      (args.card_id || c.chatId === args.chat_id));
    if (!card) throw problem('FOLLOW_NOT_FOUND', '当前任务和机器人下未找到对应跟进卡片。');
    const chatId = card.chatId;
    if (wsState.status === 'connected' || wsState.status === 'connecting') await pollOnce(false);
    const store = await readJson(REPLIES_PATH, {});
    const replies = (store.cards?.[card.id] || []).filter((r) => r.receivedAt >= (args.since_ms || 0))
      .slice(-clamp(args.limit, 1, MAX_REPLIES_PER_CHAT, 20));
    return {
      chat_id: chatId,
      ws_status: wsState.status,
      count: replies.length,
      replies: replies.map((r) => ({
        message_id: r.msgId,
        chat_type: r.chatType,
        msg_type: r.msgType,
        from_self: r.fromSelf,
        text: r.text,
        received_at: r.receivedAt,
      })),
    };
  }

  async function handleCardAction(msg) {
    const action = typeof msg?.actionId === 'string' ? msg.actionId : '';
    if (!action.startsWith('wflw:')) return false;
    const all = await listAllCards();
    const card = all.find((c) => c.callId === msg.callId) || await loadCard(msg.callId);
    if (!card || card.binding !== (await officeAccount())?.binding) return true;
    // Polling takes the same per-card lock when applying incoming events.
    if (action === 'wflw:refresh') await pollOnce(true);
    return withCardLock(card.id, async () => {
      const latest = await loadCard(card.id);
      if (!latest) return true;
      let settings = await loadSettings();
      if (action === 'wflw:settings') {
        latest.settingsOpen = !latest.settingsOpen;
      } else if (action === 'wflw:start' || action === 'wflw:resume' || action === 'wflw:retry') {
        try {
          await startCardSchedule(latest, action === 'wflw:retry');
        } catch (error) {
          if (error?.code !== 'WS_ORG_BOT') throw error;
          await stopCardSchedule(latest);
          if (latest.stage !== 'pending') latest.stage = 'paused';
          latest.note = ORG_BOT_NOTE;
        }
      } else if (action === 'wflw:pause') {
        latest.stage = 'paused';
        latest.note = '已手动暂停跟进。';
        await stopCardSchedule(latest);
        await saveCard(latest);
        await reconcileListener(false);
      } else if (action === 'wflw:finish') {
        latest.stage = 'done';
        latest.note = '已结束跟进。';
        await stopCardSchedule(latest);
        await saveCard(latest);
        await reconcileListener(false);
      } else if (action === 'wflw:refresh') {
        await deliverCard(latest, settings);
        return true;
      } else if (action === 'wflw:toggle:autoStart') {
        settings = (await saveSettings({ autoStart: !settings.autoStart })).settings;
      } else if (action === 'wflw:toggle:autoReply') {
        settings = (await saveSettings({ autoReply: !settings.autoReply })).settings;
      } else if (action === 'wflw:toggle:pauseOnSelfReply') {
        settings = (await saveSettings({ pauseOnSelfReply: !settings.pauseOnSelfReply })).settings;
      } else if (action.startsWith('wflw:turns:')) {
        settings = (await saveSettings({ maxTurns: Number(action.slice('wflw:turns:'.length)) })).settings;
      } else if (action.startsWith('wflw:hours:')) {
        settings = (await saveSettings({ durationHours: Number(action.slice('wflw:hours:'.length)) })).settings;
      }
      await saveCard(latest);
      await deliverCard(latest, settings);
      return true;
    });
  }

  async function applySubscriptions() {
    for (const snapshot of await listAllCards()) {
      if (snapshot.stage !== 'active') continue;
      await updateCurrentCard(snapshot, async (card) => {
        await syncSchedule(card);
        await saveCard(card);
        if (card.stage !== 'active') await deliverCard(card);
      });
    }
    await reconcileListener(false);
  }

  async function onHostMessage(msg) {
    if (!msg || typeof msg !== 'object') return false;
    if (msg.type === 'routine-subscriptions') {
      await applySubscriptions(msg.subscriptions);
      return true;
    }
    if (msg.type === 'event' && msg.name === 'card-action') {
      return handleCardAction(msg);
    }
    return false;
  }

  async function bootstrapSubscriptions() {
    if (typeof cindy === 'undefined' || !cindy) return;
    if (!cindy.routines && typeof cindy.send !== 'function') return;
    try {
      const res = await routineReq({ action: 'subscriptions' });
      if (res?.ok && Array.isArray(res.subscriptions)) await applySubscriptions(res.subscriptions);
    } catch { /* Host may not support routines yet. */ }
  }

  if (!bootScheduled && typeof setTimeout === 'function') {
    bootScheduled = true;
    const t = setTimeout(() => { void bootstrapSubscriptions(); }, 200);
    t.unref?.();
  }

  return {
    handles: (tool) => FOLLOW_TOOLS.has(tool),
    handleTool(msg) {
      if (msg.tool === TOOL_GET_SETTINGS) return handleFollowSettingsRead(msg);
      if (msg.tool === TOOL_SET_SETTINGS) return handleFollowSettingsWrite(msg);
      if (msg.tool === TOOL_READ_REPLIES) return handleReadReplies(msg);
      return handleFollowCardTool(msg);
    },
    onHostMessage,
    getWsStatus: () => ({ ...wsState }),
    _pollOnce: pollOnce,
    _stop: disconnectBot,
    _reconcile: () => reconcileListener(false),
    _applySubscriptions: applySubscriptions,
    _setTiming: (cardMs, pollMs) => {
      if (typeof cardMs === 'number') cardMinIntervalMs = cardMs;
      if (typeof pollMs === 'number') wsPollIntervalMs = pollMs;
    },
  };
})();
