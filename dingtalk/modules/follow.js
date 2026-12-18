/* ═══ MODULE:follow —— 钉钉个人消息事件驱动的任务跟进卡片 ═══════════════════
 * - 每张活跃卡片对应一条钉钉个人事件订阅（指定群或与指定人的单聊），到期或结束即取消；
 * - 只有存在活跃卡片时才在 Node 进程里保持事件长连接，插件定时拉取；
 * - 收到消息后本地有界缓存原文，并发布 im.message.received 例行事件；
 * - 复用宿主 scheduler（maxRuns 熔断）唤醒原会话继续任务。
 * ══════════════════════════════════════════════════════════════════════════ */

const DingtalkFollow = (() => {
  const TOOLS = new Set(['follow_card', 'follow_settings', 'set_follow_settings', 'follow_read_replies']);
  const EVENT_TYPE = 'im.message.received';
  const DEFAULTS = { autoStart: true, maxTurns: 5, durationHours: 72, autoReply: false, pauseOnSelfReply: false };
  const TURN_PRESETS = [3, 5, 10, 20];
  const DURATION_PRESETS = [24, 72, 168];
  const SETTINGS_PATH = 'follow/settings.json';
  const INDEX_PATH = 'follow/index.json';
  const REPLIES_PATH = 'follow/replies.json';
  const CARD_DIR = 'follow/cards/';
  const MAX_REPLIES = 50;
  const MAX_CARDS_STORED = 40;
  const CHAT_ID = /^[!-~]{1,128}$/;
  const GREEN = 'light-dark(#1a7f37,#3fb950)';
  const AMBER = 'light-dark(#b45309,#f59e0b)';
  const BLUE = 'light-dark(#0969da,#58a6ff)';
  const PILL = 'display:inline-flex;align-items:center;justify-content:center;height:30px;padding:0 12px;border-radius:9999px;font-size:12.5px;font-weight:500;white-space:nowrap;';
  const CARD_CSS = '<style>*{box-sizing:border-box}button{font:inherit;color:inherit;margin:0;padding:0;border:0;background:transparent;cursor:pointer}button:focus-visible{outline:2px solid var(--focus-ring,#417cdd);outline-offset:2px}</style>';

  const locks = new Map();
  let pollMs = 2500;
  let pollTimer = null;
  let polling = false;
  let stream = { status: 'idle', errorCode: null, restartAt: 0, backoff: 5000 };
  let lastStatus = null;
  let self = { id: '', at: 0 };

  const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const clamp = (n, min, max, fallback) => {
    const v = Number(n);
    return Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;
  };
  const lock = (id, work) => serial(locks, id, work);

  function normalizeSettings(raw) {
    const src = object(raw) ? raw : {};
    return {
      autoStart: typeof src.autoStart === 'boolean' ? src.autoStart : DEFAULTS.autoStart,
      maxTurns: clamp(src.maxTurns, 1, 50, DEFAULTS.maxTurns),
      durationHours: clamp(src.durationHours, 1, 168, DEFAULTS.durationHours),
      autoReply: typeof src.autoReply === 'boolean' ? src.autoReply : DEFAULTS.autoReply,
      pauseOnSelfReply: typeof src.pauseOnSelfReply === 'boolean' ? src.pauseOnSelfReply : DEFAULTS.pauseOnSelfReply,
    };
  }
  const loadSettings = async () => normalizeSettings(await readJson(SETTINGS_PATH, DEFAULTS));
  async function saveSettings(patch) {
    const next = normalizeSettings({ ...await loadSettings(), ...patch });
    return { ok: await writeJson(SETTINGS_PATH, next), settings: next };
  }
  const defaultsView = (s) => ({
    auto_start: s.autoStart, max_turns: s.maxTurns, duration_hours: s.durationHours,
    auto_reply: s.autoReply, pause_on_self_reply: s.pauseOnSelfReply,
  });

  const cardPath = (id) => CARD_DIR + id.replace(/[^a-zA-Z0-9_-]/g, '_') + '.json';
  async function loadIndex() {
    const idx = await readJson(INDEX_PATH, { ids: [] });
    return Array.isArray(idx.ids) ? idx.ids.filter((id) => typeof id === 'string') : [];
  }
  async function loadCard(id) {
    if (typeof id !== 'string' || !id) return null;
    const card = await readJson(cardPath(id), null);
    return card?.id === id ? card : null;
  }
  async function saveCard(card) {
    if (!await writeJson(cardPath(card.id), card)) return false;
    await lock(INDEX_PATH, async () => {
      const ids = await loadIndex();
      if (ids.includes(card.id)) return;
      ids.push(card.id);
      await writeJson(INDEX_PATH, { ids: ids.slice(-60) });
    });
    return true;
  }
  async function allCards() {
    const cards = [];
    for (const id of await loadIndex()) {
      const card = await loadCard(id);
      if (card) cards.push(card);
    }
    return cards;
  }
  // Only update the same run; a pause, finish or restart in between wins.
  function updateCard(snapshot, update) {
    return lock(snapshot.id, async () => {
      const latest = await loadCard(snapshot.id);
      if (!latest || latest.stage !== snapshot.stage || latest.startedAt !== snapshot.startedAt) return;
      await update(latest);
      Object.assign(snapshot, latest);
    });
  }

  async function appendReply(card, msg) {
    const store = await readJson(REPLIES_PATH, { cards: {} });
    const cards = object(store.cards) ? store.cards : {};
    const list = Array.isArray(cards[card.id]) ? cards[card.id] : [];
    if (list.some((item) => item.messageId === msg.messageId)) return false;
    list.push(msg);
    delete cards[card.id];
    cards[card.id] = list.slice(-MAX_REPLIES);
    const keys = Object.keys(cards);
    if (keys.length > MAX_CARDS_STORED) delete cards[keys[0]];
    return writeJson(REPLIES_PATH, { cards });
  }

  function hostResult(raw) {
    const payload = raw?.result ?? raw;
    const part = payload?.content?.find?.((item) => item.type === 'text');
    const parsed = part ? jsonBody(part.text) : payload?.structuredContent ?? payload;
    if (!parsed || raw?.ok === false || payload?.isError || parsed.ok === false) {
      // Plain-text errors keep their wording so callers can recognise an unsupported field.
      throw new Error(parsed?.message || parsed?.error || (part && !parsed ? String(part.text).slice(0, 500) : '') || 'Scheduler call failed');
    }
    return parsed.ok === true ? parsed.data : parsed;
  }
  async function scheduler(tool, args) {
    if (typeof cindy?.host?.call !== 'function') throw problem('UNSUPPORTED_CAPABILITY', '当前 Cindy 版本不支持自动跟进，请更新 Cindy。');
    return hostResult(await cindy.host.call('cindy_scheduler', tool, tool === 'schedule_list_event_sources' ? {} : { device: 'local', ...args }));
  }
  async function routines(req) {
    try {
      if (typeof cindy?.routines?.request === 'function') return await cindy.routines.request(req);
      if (typeof cindy?.send === 'function') return await cindy.send({ type: 'routine-request', ...req });
    } catch (error) { return { ok: false, message: String(error?.message ?? error) }; }
    return { ok: false };
  }
  async function reportStatus(status) {
    if (lastStatus === status) return;
    if ((await routines({ action: 'status', status }))?.ok === true) lastStatus = status;
  }

  async function ownPluginId() {
    const own = typeof channel?.name === 'string' ? channel.name : 'dingtalk';
    const res = await scheduler('schedule_list_event_sources', {});
    for (const s of Array.isArray(res?.sources) ? res.sources : []) {
      if (typeof s?.plugin !== 'string' || !(s.events ?? []).some((ev) => ev?.type === EVENT_TYPE)) continue;
      const at = s.plugin.length - own.length;
      if (s.plugin === own || (at > 0 && s.plugin.slice(at) === own && /(__|\/)$/.test(s.plugin.slice(0, at)))) return s.plugin;
    }
    throw problem('EVENT_SOURCE_MISSING', '当前宿主尚未注册钉钉插件的消息事件源，请确认插件已启用并更新 Cindy。');
  }

  function wakeFilters(card) {
    const filters = card.kind === 'group'
      ? [{ field: 'chat_id', operator: 'equals', value: card.chatId }]
      : [{ field: 'sender_id', operator: 'equals', value: card.userId }, { field: 'chat_type', operator: 'equals', value: 'single' }];
    if (card.pauseOnSelfReply) filters.push({ field: 'from_self', operator: 'not-equals', value: 'true' });
    return filters;
  }

  // The scheduler wakes a card by these filters, so the same check decides who must hold the reply.
  const wakes = (card, data) => wakeFilters(card).every(({ field, operator, value }) => (String(data[field]) === value) === (operator === 'equals'));

  function trigger(pluginId, card, withMaxRuns) {
    const filters = wakeFilters(card);
    return {
      source: { preset: 'plugin', sources: [{ plugin: pluginId, events: [EVENT_TYPE], filters }] },
      ...(withMaxRuns ? { maxRuns: card.maxTurns } : {}),
    };
  }

  function prompt(card) {
    return [
      '钉钉任务跟进已收到「' + (card.targetName || '该会话') + '」的新消息。',
      '跟进目标：' + card.goal,
      '请先调用 dingtalk 插件的 follow_read_replies({ card_id: ' + JSON.stringify(card.id) + ' }) 读取刚收到的消息原文；需要更多上下文时可用 im 服务的消息读取工具。',
      '拿到所需信息后直接继续推进原任务，无需客套；',
      card.autoReply
        ? '若推进受阻确需追问，可在目标范围内用 chat 服务的 send_personal_message（confirmed: true）以本人身份简短追问。'
        : '若需要追问对方，先汇报现状和拟发内容并请用户确认，勿擅自发消息。',
      '目标达成后调用 follow_card({ card_id: ' + JSON.stringify(card.id) + ', finish: true, to_latest: true, status_note: "<最终结论>" }) 结束跟进。',
    ].join('\n');
  }

  async function selfId() {
    if (self.id && Date.now() - self.at < 10 * 60 * 1000) return self.id;
    try {
      const data = await mcpData('contact', 'get_current_user_profile', {});
      const find = (value, depth = 0) => {
        if (!object(value) || depth > 3) return '';
        for (const key of ['openDingTalkId', 'openDingtalkId', 'open_dingtalk_id']) if (typeof value[key] === 'string') return value[key];
        for (const nested of Object.values(value)) { const found = find(nested, depth + 1); if (found) return found; }
        return '';
      };
      self = { id: find(data), at: Date.now() };
    } catch { self.at = Date.now(); }
    return self.id;
  }

  async function startStream(force = false) {
    if (!force && Date.now() < stream.restartAt) return stream;
    try {
      const res = await dtRequest('stream/start', { clientId: await eventClientId() }, { timeoutMs: 30000 });
      stream = { status: res.status || 'connecting', errorCode: null, restartAt: 0, backoff: 5000 };
    } catch (error) {
      const backoff = Math.min(stream.backoff * 2, 60000);
      stream = { status: 'disconnected', errorCode: error?.code || 'DINGTALK_STREAM_FAILED', restartAt: Date.now() + stream.backoff, backoff };
    }
    return stream;
  }

  async function stopStream() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (stream.status !== 'idle') {
      try { await dtRequest('stream/stop', {}, { timeoutMs: 5000 }); } catch { /* Worker already stopped. */ }
    }
    stream = { status: 'idle', errorCode: null, restartAt: 0, backoff: 5000 };
    await reportStatus('disconnected');
  }

  function ensurePolling() {
    if (pollTimer || typeof setInterval !== 'function') return;
    pollTimer = setInterval(() => { void poll(); }, pollMs);
    pollTimer.unref?.();
  }

  async function syncSchedule(card) {
    if (!card.scheduleId || card.stage !== 'active') return;
    let schedule;
    try { schedule = await scheduler('schedule_get', { id: card.scheduleId }); } catch { return; }
    const status = schedule?.webhookStatus;
    if (Number.isInteger(status?.dispatched)) card.turnsUsed = status.dispatched;
    if (status?.limitReachedAt || card.turnsUsed >= card.maxTurns) {
      card.stage = 'limit_reached';
      card.note = '已达到最大跟进轮次，自动停止。';
    } else if (!schedule || schedule.status === 'paused' || schedule.status === 'expired') {
      card.stage = schedule?.status === 'expired' ? 'expired' : 'paused';
      card.note = '本机自动化已停止。';
    }
    if (card.stage !== 'active') await stopCard(card);
  }

  async function stopCard(card) {
    if (card.scheduleId) {
      try { await scheduler('schedule_delete', { id: card.scheduleId }); } catch { /* Already deleted. */ }
      card.scheduleId = null;
    }
    if (card.subId) {
      try { await dtRequest('event/cancel', { clientId: await eventClientId(), subId: card.subId }, { timeoutMs: 15000 }); } catch { /* It expires with the card. */ }
      card.subId = null;
    }
  }

  async function startCard(card) {
    const expireAt = Date.now() + card.durationHours * 3600 * 1000;
    await stopCard(card);
    const clientId = await eventClientId();
    // An account shared by another plugin never reaches the worker, so no event stream can run.
    await startStream(true);
    if (stream.errorCode === 'FOLLOW_NEEDS_DIRECT_ACCOUNT') {
      throw problem('FOLLOW_NEEDS_DIRECT_ACCOUNT', '当前钉钉账号由其他插件共享，无法建立事件长连接。请在钉钉插件设置中直接连接账号后再开启跟进。', { outcome: 'not_executed' });
    }
    try {
      const sub = await dtRequest('event/subscribe', {
        clientId, kind: card.kind === 'group' ? 'group' : 'single', target: card.kind === 'group' ? card.chatId : card.userId,
        expiresAt: expireAt, name: 'Cindy · ' + (card.targetName || card.id).slice(0, 40), idempotencyKey: card.id + ':' + expireAt,
      }, { timeoutMs: 30000 });
      card.subId = sub.subId;
    } catch (error) {
      const access = error instanceof DingtalkError && error.code === 'DINGTALK_AUTH_FAILED' ? await accessStatus().catch(() => null) : null;
      throw problem('FOLLOW_SUBSCRIBE_FAILED', '钉钉消息订阅未能建立：' + (access && !access.enabled ? access.guidance : (error?.message || '请稍后重试。')), {
        outcome: error?.outcome === 'unknown' ? 'unknown' : 'not_executed', ...(access ? { access } : {}),
      });
    }
    let withMaxRuns = card.hostMaxRunsSupported !== false;
    try {
      const pluginId = card.pluginId || await ownPluginId();
      card.pluginId = pluginId;
      const payload = {
        name: '钉钉跟进 · ' + (card.targetName || card.chatId || card.userId),
        targetSessionId: card.sessionId, agentKind: 'claude-code', prompt: prompt(card),
        recurring: true, manual: true, cronExpr: '0 * * * *',
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai',
        expireAt, silentWhenIdle: true, webhookTrigger: trigger(pluginId, card, withMaxRuns),
      };
      let res;
      try {
        res = await scheduler('schedule_create', payload);
      } catch (error) {
        if (!/maxRuns|additionalProperties|unknown.*property/i.test(String(error?.message))) throw error;
        withMaxRuns = false;
        res = await scheduler('schedule_create', { ...payload, webhookTrigger: trigger(pluginId, card, false) });
      }
      const id = (res?.schedule || res)?.id;
      if (!id) throw new Error('Missing schedule id');
      card.scheduleId = id;
    } catch {
      await stopCard(card);
      throw problem('FOLLOW_SCHEDULE_FAILED', '跟进调度未能确认，请检查本机自动化列表和插件事件权限。', { outcome: 'not_executed' });
    }
    Object.assign(card, { hostMaxRunsSupported: withMaxRuns, expireAt, startedAt: Date.now(), turnsUsed: 0, stage: 'active', note: null });
    ensurePolling();
    await reportStatus(stream.status === 'connected' ? 'listening' : 'disconnected');
  }

  function matches(card, msg) {
    if (card.stage !== 'active' || msg.receivedAt < card.startedAt) return false;
    if (card.subId && msg.subId) return msg.subId === card.subId;
    return card.kind === 'group' ? msg.chatId === card.chatId : msg.senderId === card.userId;
  }

  async function poll() {
    if (polling) return { ok: true, skipped: true };
    polling = true;
    try {
      const cards = await allCards();
      for (const snapshot of cards.filter((c) => c.stage === 'active' && c.expireAt && Date.now() >= c.expireAt)) {
        await updateCard(snapshot, async (card) => {
          card.stage = 'expired';
          card.note = '已到达等待有效期，自动停止跟进。';
          await stopCard(card);
          await saveCard(card);
          await deliverCard(card);
        });
      }
      const active = cards.filter((c) => c.stage === 'active');
      if (!active.length) { await stopStream(); return { ok: true, status: 'idle', delivered: 0 }; }
      let res;
      try { res = await dtRequest('stream/poll', {}, { timeoutMs: 10000 }); } catch { return { ok: false, status: stream.status }; }
      if (res.status === 'idle' || res.status === 'disconnected') {
        await startStream(false);
      } else {
        stream.status = res.status;
      }
      await reportStatus(stream.status === 'connected' ? 'listening' : 'disconnected');
      const mine = await selfId();
      let delivered = 0;
      for (const msg of Array.isArray(res.messages) ? res.messages : []) {
        if (!object(msg) || typeof msg.messageId !== 'string') continue;
        const fromSelf = !!(mine && msg.senderId === mine);
        const ready = [];
        for (const snapshot of active.filter((card) => matches(card, msg))) {
          await updateCard(snapshot, async (card) => {
            if (fromSelf && card.pauseOnSelfReply) {
              card.stage = 'paused';
              card.note = '检测到你本人在钉钉回复了该会话，已自动暂停跟进。';
              await stopCard(card);
              await saveCard(card);
              await deliverCard(card);
              return;
            }
            if (await appendReply(card, { ...msg, fromSelf })) ready.push(snapshot);
          });
        }
        if (!ready.length) continue;
        const data = {
          chat_id: msg.chatId, message_id: msg.messageId, sender_id: msg.senderId, sender_name: msg.senderName,
          chat_type: msg.chatType, from_self: fromSelf, msg_type: msg.msgType,
        };
        for (const snapshot of active.filter((card) => card.stage === 'active' && !ready.includes(card) && wakes(card, data))) {
          await updateCard(snapshot, async (card) => {
            if (await appendReply(card, { ...msg, fromSelf })) ready.push(snapshot);
          });
        }
        const published = await routines({
          action: 'publish',
          event: {
            id: 'dingtalk-im:' + msg.messageId,
            type: EVENT_TYPE,
            occurredAt: msg.occurredAt || msg.receivedAt,
            subject: cleanText((fromSelf ? '我' : (msg.senderName || '钉钉消息')) + '：' + (msg.text || '[消息]'), 200),
            data,
          },
        });
        if (!published?.ok || published.duplicate || published.accepted === 0) continue;
        delivered++;
        for (const snapshot of ready) {
          await updateCard(snapshot, async (card) => {
            card.lastReplyAt = msg.receivedAt;
            if (card.hostMaxRunsSupported) await syncSchedule(card);
            else if (++card.turnsUsed >= card.maxTurns) {
              card.stage = 'limit_reached';
              card.note = '已达到最大跟进轮次（' + card.maxTurns + ' 轮），自动停止。';
              await stopCard(card);
            }
            await saveCard(card);
            await deliverCard(card);
          });
        }
      }
      return { ok: true, status: stream.status, delivered, more: res.more === true };
    } finally {
      polling = false;
    }
  }

  async function reconcile() {
    const cards = await allCards();
    if (!cards.some((c) => c.stage === 'active')) {
      if (stream.status !== 'idle' || pollTimer) await stopStream();
      return;
    }
    await startStream(false);
    ensurePolling();
  }

  function badge(card) {
    const labels = {
      pending: ['followPending', BLUE], active: [stream.status === 'connected' ? 'followListening' : 'followConnecting', GREEN],
      paused: ['followPaused', AMBER], limit_reached: ['followLimit', AMBER], expired: ['followExpired', AMBER], done: ['followDone', GREEN],
    };
    const [key, color] = labels[card.stage] || ['followPending', BLUE];
    return '<span style="display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font-size:11.5px;font-weight:500;color:' + color + ';background:color-mix(in srgb,' + color + ' 12%,transparent)">● ' + esc(ui(key)) + '</span>';
  }

  function renderCard(card, settings) {
    const btn = (id, key, primary, values) => '<button data-ghost-action="' + id + '" style="' + PILL +
      (primary ? 'background:var(--accent-cta-bg,#1f1f1e);color:var(--accent-pure-cta-fg,#fff)' : 'border:1px solid var(--border-default,#d8d8d4);color:var(--text-primary)') +
      '">' + esc(ui(key, values)) + '</button>';
    const actions = [];
    if (card.stage === 'pending') actions.push(btn('dflw:start', 'followStart', true));
    else if (card.stage === 'active') actions.push(btn('dflw:pause', 'followPause'), btn('dflw:finish', 'followFinish'), btn('dflw:refresh', 'followRefresh'));
    else if (card.stage !== 'done') actions.push(btn('dflw:resume', 'followResume', true), btn('dflw:finish', 'followEnd'));
    actions.push(btn('dflw:settings', card.settingsOpen ? 'followHideSettings' : 'followSettings'));
    let drawer = '';
    if (card.settingsOpen) {
      const toggle = (id, label, on) => '<button data-ghost-action="' + id + '" style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:8px;font-size:12px;border:1px solid var(--border-default,#d8d8d4);background:' +
        (on ? 'color-mix(in srgb,' + GREEN + ' 12%,transparent)' : 'transparent') + '">' + (on ? '✓ ' : '') + esc(label) + '</button>';
      drawer = '<div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border-default,#e5e5e0);display:flex;flex-wrap:wrap;gap:6px">' +
        toggle('dflw:toggle:autoStart', ui('followAutoStart'), settings.autoStart) +
        toggle('dflw:toggle:autoReply', ui('followAutoReply'), settings.autoReply) +
        toggle('dflw:toggle:pauseOnSelfReply', ui('followPauseSelf'), settings.pauseOnSelfReply) +
        TURN_PRESETS.map((n) => toggle('dflw:turns:' + n, ui('followTurns', { n }), settings.maxTurns === n)).join('') +
        DURATION_PRESETS.map((h) => toggle('dflw:hours:' + h, h + 'h', settings.durationHours === h)).join('') + '</div>';
    }
    const meta = ui('followMeta', { used: card.turnsUsed || 0, max: card.maxTurns, hours: card.durationHours }) + (card.autoReply ? ' · ' + ui('followAutoReply') : '');
    return CARD_CSS +
      '<div style="padding:12px 14px;border-radius:12px;border:1px solid var(--border-default,#e2e2dd);background:var(--surface,#fff);color:var(--text-primary,#1f1f1e);font:13px/1.45 -apple-system,BlinkMacSystemFont,sans-serif">' +
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><strong>' + esc(ui('followTitle', { target: card.targetName || ui('followTargetFallback') })) + '</strong>' + badge(card) + '</div>' +
      '<span style="font-size:11.5px;color:var(--text-secondary)">' + esc(meta) + '</span></div>' +
      '<div style="margin-top:6px;color:var(--text-secondary)">' + esc(card.goal) + '</div>' +
      (card.note ? '<div style="margin-top:6px;font-size:12px;color:var(--text-secondary)">' + esc(card.note) + '</div>' : '') +
      '<div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:6px">' + actions.join('') + '</div>' + drawer + '</div>';
  }

  async function deliverCard(card, settings, sourceCallId) {
    if (!card.callId || typeof cindy?.send !== 'function') return false;
    await refreshLocale();
    try {
      await cindy.send({
        type: 'card-update', callId: card.callId, ...(sourceCallId && sourceCallId !== card.callId ? { sourceCallId } : {}),
        v: 2, state: 'done', html: renderCard(card, settings || await loadSettings()),
        height: 136 + (card.note ? (card.note.length > 50 ? 44 : 24) : 0) + (card.settingsOpen ? 78 : 0),
      });
      return true;
    } catch { return false; }
  }

  function target(args) {
    const chatId = args.chat_id === undefined ? '' : textField(args.chat_id, 'chat_id', 128);
    const userId = args.user_open_id === undefined ? '' : textField(args.user_open_id, 'user_open_id', 128);
    if (!!chatId === !!userId || !CHAT_ID.test(chatId || userId)) {
      throw problem('INVALID_ARGUMENT', '请只传一个目标：群聊传 chat_id（openConversationId），单聊传 user_open_id（对方 openDingTalkId）。');
    }
    return chatId ? { kind: 'group', chatId, userId: '' } : { kind: 'single', chatId: '', userId };
  }

  async function followCard(msg) {
    const args = requireObject(msg.args ?? {});
    const settings = await loadSettings();
    const sessionId = textField(args.session_context?.session_id, '当前 Cindy 会话', 160);
    let card = args.card_id ? await loadCard(args.card_id) : null;
    if (card && card.sessionId !== sessionId) card = null;
    if (!card) {
      if (args.card_id) return { ok: false, errorCode: 'FOLLOW_NOT_FOUND', message: '未找到对应的跟进卡片。' };
      card = {
        id: crypto.randomUUID(), callId: msg.callId, sessionId, ...target(args),
        targetName: cleanText(args.target_name, 60), goal: textField(args.goal, 'goal', 240), stage: 'pending',
        maxTurns: clamp(args.max_turns, 1, 50, settings.maxTurns),
        durationHours: clamp(args.duration_hours, 1, 168, settings.durationHours),
        autoReply: typeof args.auto_reply === 'boolean' ? args.auto_reply : settings.autoReply,
        pauseOnSelfReply: typeof args.pause_on_self_reply === 'boolean' ? args.pause_on_self_reply : settings.pauseOnSelfReply,
        turnsUsed: 0, note: cleanText(args.status_note, 200) || null, settingsOpen: false, createdAt: Date.now(),
      };
      let failure = null;
      if (typeof args.auto_start === 'boolean' ? args.auto_start : settings.autoStart) {
        try { await startCard(card); } catch (error) { failure = error; card.note = error?.message || null; }
      }
      await saveCard(card);
      if (failure) await reconcile();
      await deliverCard(card, settings, msg.callId);
      return {
        card_id: card.id, stage: card.stage, stream_status: stream.status, max_turns: card.maxTurns, duration_hours: card.durationHours,
        ...(failure ? failureResult(failure) : {}),
      };
    }
    return lock(card.id, async () => {
      const latest = await loadCard(card.id);
      if (!latest) return { ok: false, errorCode: 'FOLLOW_NOT_FOUND', message: '未找到对应的跟进卡片。' };
      if (typeof args.status_note === 'string') latest.note = cleanText(args.status_note, 200) || null;
      if (args.to_latest === true && msg.callId) latest.callId = msg.callId;
      if (args.finish === true) {
        latest.stage = 'done';
        await stopCard(latest);
      } else if (args.auto_start === true && latest.stage !== 'active') {
        await startCard(latest);
      }
      await saveCard(latest);
      if (args.finish === true) await reconcile();
      await deliverCard(latest, settings, msg.callId);
      return { card_id: latest.id, stage: latest.stage, turns_used: latest.turnsUsed || 0, max_turns: latest.maxTurns, stream_status: stream.status };
    });
  }

  async function readSettings(msg) {
    const settings = await loadSettings();
    const sessionId = typeof msg.args?.session_context?.session_id === 'string' ? msg.args.session_context.session_id : '';
    const cards = (await allCards()).filter((c) => sessionId && c.sessionId === sessionId).map((c) => ({
      card_id: c.id, target_name: c.targetName, goal: c.goal, stage: c.stage,
      turns_used: c.turnsUsed || 0, max_turns: c.maxTurns, duration_hours: c.durationHours,
    }));
    return { defaults: defaultsView(settings), stream_status: stream.status, ...(stream.errorCode ? { stream_error: stream.errorCode } : {}), cards };
  }

  async function writeSettings(msg) {
    const args = requireObject(msg.args ?? {});
    const patch = {};
    if (typeof args.auto_start === 'boolean') patch.autoStart = args.auto_start;
    if (args.max_turns !== undefined) patch.maxTurns = args.max_turns;
    if (args.duration_hours !== undefined) patch.durationHours = args.duration_hours;
    if (typeof args.auto_reply === 'boolean') patch.autoReply = args.auto_reply;
    if (typeof args.pause_on_self_reply === 'boolean') patch.pauseOnSelfReply = args.pause_on_self_reply;
    const saved = await saveSettings(patch);
    return { ok: saved.ok, defaults: defaultsView(saved.settings) };
  }

  async function readReplies(msg) {
    const args = requireObject(msg.args ?? {});
    const sessionId = textField(args.session_context?.session_id, '当前 Cindy 会话', 160);
    const cards = args.card_id ? [await loadCard(args.card_id)] : (await allCards()).reverse();
    const card = cards.find((c) => c && c.sessionId === sessionId && (args.card_id || (args.chat_id && (c.chatId === args.chat_id || c.userId === args.chat_id))));
    if (!card) throw problem('FOLLOW_NOT_FOUND', '当前任务下未找到对应跟进卡片。');
    if (card.stage === 'active') await poll();
    const store = await readJson(REPLIES_PATH, {});
    const replies = (store.cards?.[card.id] || []).filter((r) => r.receivedAt >= (args.since_ms || 0)).slice(-clamp(args.limit, 1, MAX_REPLIES, 20));
    return {
      card_id: card.id, stream_status: stream.status, count: replies.length,
      replies: replies.map((r) => ({
        chat_id: r.chatId, message_id: r.messageId, sender_name: r.senderName, chat_type: r.chatType,
        msg_type: r.msgType, from_self: r.fromSelf, text: r.text, received_at: r.receivedAt,
      })),
    };
  }

  async function cardAction(msg) {
    const action = typeof msg?.actionId === 'string' ? msg.actionId : '';
    if (!action.startsWith('dflw:')) return false;
    const card = (await allCards()).find((c) => c.callId === msg.callId);
    if (!card) return true;
    if (action === 'dflw:refresh') await poll();
    return lock(card.id, async () => {
      const latest = await loadCard(card.id);
      if (!latest) return true;
      let settings = await loadSettings();
      if (action === 'dflw:settings') latest.settingsOpen = !latest.settingsOpen;
      else if (action === 'dflw:start' || action === 'dflw:resume') {
        try { await startCard(latest); } catch (error) { latest.note = error?.message || null; if (latest.stage === 'active') latest.stage = 'paused'; }
      } else if (action === 'dflw:pause' || action === 'dflw:finish') {
        latest.stage = action === 'dflw:pause' ? 'paused' : 'done';
        latest.note = action === 'dflw:pause' ? '已手动暂停跟进。' : '已结束跟进。';
        await stopCard(latest);
      } else if (action === 'dflw:toggle:autoStart') settings = (await saveSettings({ autoStart: !settings.autoStart })).settings;
      else if (action === 'dflw:toggle:autoReply') settings = (await saveSettings({ autoReply: !settings.autoReply })).settings;
      else if (action === 'dflw:toggle:pauseOnSelfReply') settings = (await saveSettings({ pauseOnSelfReply: !settings.pauseOnSelfReply })).settings;
      else if (action.startsWith('dflw:turns:')) settings = (await saveSettings({ maxTurns: Number(action.slice(11)) })).settings;
      else if (action.startsWith('dflw:hours:')) settings = (await saveSettings({ durationHours: Number(action.slice(11)) })).settings;
      await saveCard(latest);
      if (latest.stage !== 'active') await reconcile();
      await deliverCard(latest, settings);
      return true;
    });
  }

  async function applySubscriptions() {
    for (const snapshot of await allCards()) {
      if (snapshot.stage !== 'active') continue;
      await updateCard(snapshot, async (card) => {
        await syncSchedule(card);
        await saveCard(card);
        if (card.stage !== 'active') await deliverCard(card);
      });
    }
    await reconcile();
  }

  async function onHostMessage(msg) {
    if (msg?.type === 'routine-subscriptions') { await applySubscriptions(); return true; }
    if (msg?.type === 'event' && msg.name === 'card-action') return cardAction(msg);
    return false;
  }

  if (typeof setTimeout === 'function') {
    const boot = setTimeout(() => {
      void routines({ action: 'subscriptions' }).then((res) => (res?.ok ? applySubscriptions() : undefined)).catch(() => {});
    }, 200);
    boot.unref?.();
  }

  return {
    handles: (tool) => TOOLS.has(tool),
    handleTool(msg) {
      if (msg.tool === 'follow_settings') return readSettings(msg);
      if (msg.tool === 'set_follow_settings') return writeSettings(msg);
      if (msg.tool === 'follow_read_replies') return readReplies(msg);
      return followCard(msg);
    },
    onHostMessage,
    status: () => ({ ...stream }),
    stopAll: async () => {
      for (const id of await loadIndex()) {
        await lock(id, async () => {
          const card = await loadCard(id);
          if (!card || card.stage !== 'active') return;
          card.stage = 'paused';
          card.note = '钉钉账号已变更，请重新开启跟进。';
          await stopCard(card);
          await saveCard(card);
        });
      }
      await stopStream();
      self = { id: '', at: 0 };
    },
    _poll: poll,
    _setPollMs: (ms) => { pollMs = ms; },
  };
})();
