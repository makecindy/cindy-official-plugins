/* ═══ MODULE:follow-up —— 飞书授权跟进卡片与消息事件监听 ═══════════════
 * 挂载点:main.js 组装时追加到末尾。
 * 依赖全局:api / qs / fail / fetchConnectedAccount / imResolveP2pChatId /
 *          imResolveThreadId / imStampSenderNames / API / cindy。
 *
 * 定位:
 * - 让用户在对话中通过一张轻卡片(或固化默认设置)授权 Agent 限时、限轮次自动跟进飞书对话;
 * - 本机默认偏好持久化在 follow/settings.json,用户在卡片设置里或经 set_follow_settings
 *   调整后自动固化到后续所有对话(含「发卡时默认自动开启跟进」开关);
 * - 复用宿主插件事件触发(routineEvents: im.message.received)与通用次数熔断(maxRuns);
 *   对尚未支持 webhookTrigger.maxRuns 的旧宿主自动降级为插件本地计数熔断;
 * - 对同一卡位的 card-update 内置 1050ms 最小间隔节流,防止触发宿主 1 秒限速被静默丢弃。
 * ══════════════════════════════════════════════════════════════════════ */

var FeishuFollow = (function () {
  var TOOL_CARD = 'follow_card';
  var TOOL_GET_SETTINGS = 'follow_settings';
  var TOOL_SET_SETTINGS = 'set_follow_settings';
  var EVENT_TYPE = 'im.message.received';
  var DEFAULT_SETTINGS = {
    autoStart: true,
    maxTurns: 5,
    durationHours: 72,
    autoReply: false,
    pauseOnSelfReply: false,
  };
  var MIN_TURNS = 1;
  var MAX_TURNS = 50;
  var MIN_DURATION_HOURS = 1;
  var MAX_DURATION_HOURS = 168;
  var TURN_PRESETS = [3, 5, 10, 20];
  var DURATION_PRESETS = [24, 72, 168];
  var POLL_INTERVAL_MS = 15000;
  var MINUTE_MS = 60000;
  var MAX_DISCOVERED_THREADS = 4;
  var THREAD_DISCOVERY_INTERVAL_MS = 5 * MINUTE_MS;
  var CARD_MIN_INTERVAL_MS = 1050;
  var IDENTITY_CACHE_TTL_MS = 10 * 60 * 1000;
  var SENT_TTL_MS = MAX_DURATION_HOURS * 3600 * 1000;
  var SENT_MAX_ENTRIES = 500;
  var POLL_PAGE_SIZE = 50;
  var MAX_POLL_PAGES = 10;
  var SEEN_IDS_MAX = 2 * POLL_PAGE_SIZE * MAX_POLL_PAGES;
  var MAX_FALLBACK_CHATS = 5;
  var SETTINGS_PATH = 'follow/settings.json';
  var INDEX_PATH = 'follow/index.json';
  var CURSORS_PATH = 'follow/cursors.json';
  var SENT_PATH = 'follow/sent.json';

  var GREEN = 'light-dark(#1a7f37,#3fb950)';
  var BLUE = 'light-dark(#0969da,#58a6ff)';
  var AMBER = 'light-dark(#b45309,#f59e0b)';
  var HOVER = 'color-mix(in srgb,var(--text-primary) 7%,transparent)';
  var BASE_CSS =
    '*{box-sizing:border-box}' +
    'button{font:inherit;color:inherit;margin:0;padding:0;border:0;background:var(--bg,transparent);cursor:pointer;' +
    '-webkit-user-select:none;user-select:none;transition:background-color var(--motion-fast,120ms) var(--motion-ease-out,ease-out)}' +
    'button:hover:not(:disabled){background:var(--hover,var(--bg,transparent))}' +
    'button:disabled{cursor:default;opacity:.5}' +
    'button:focus-visible{outline:2px solid var(--focus-ring,#417cdd);outline-offset:2px}' +
    '@keyframes xdfspin{to{transform:rotate(360deg)}}';
  var CARD_CSS = '<style>' + BASE_CSS + '</style>';
  var PILL = 'display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 12px;border-radius:9999px;font-size:13px;font-weight:500;white-space:nowrap;';
  var SEP = '<span style="color:var(--text-tertiary)"> · </span>';

  /* ── 内存运行态 ── */
  var cardLocks = Object.create(null);
  var storeLocks = Object.create(null);
  var lastDeliveredAt = Object.create(null);
  var cardMinIntervalMs = CARD_MIN_INTERVAL_MS;
  var sentIds = Object.create(null);
  var sentLoaded = false;
  var sentLoadPromise = null;
  var cachedIdentity = null;
  var cachedIdentityAt = 0;
  var cachedIdentityAccountId = '';
  var activeSubscriptions = [];
  var subscribedChatKeys = Object.create(null);
  var pollTimer = null;
  var polling = false;
  var activePollPromise = null;
  var lastReportedStatus = null;
  var pollStates = Object.create(null);
  var bootScheduled = false;

  /* ── 基础工具 ── */

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cleanText(value, maxLen) {
    if (typeof value !== 'string') return '';
    var s = value.replace(/\s+/g, ' ').trim();
    if (maxLen && s.length > maxLen) s = s.slice(0, maxLen).trim();
    return s;
  }

  function clampInt(value, min, max, fallback) {
    var n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    n = Math.round(n);
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function safeId(raw) {
    return String(raw || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 96);
  }

  function cardPath(id) {
    return 'follow/cards/' + safeId(id) + '.json';
  }

  function anchorId(card) {
    return card.anchor || card.id;
  }

  function delayMs(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function withKeyLock(lockMap, id, fn) {
    var key = String(id || 'default');
    var prev = lockMap[key] || Promise.resolve();
    var result = prev.then(fn, fn);
    var tail;
    var cleanup = function () {
      if (lockMap[key] === tail) delete lockMap[key];
    };
    tail = result.then(cleanup, cleanup);
    lockMap[key] = tail;
    return result;
  }

  function withCardLock(id, fn) {
    return withKeyLock(cardLocks, id, fn);
  }

  function withStoreLock(name, fn) {
    return withKeyLock(storeLocks, name, fn);
  }

  /* ── 私有存储(兼容 cindy.fs 与 fs-request) ── */

  async function fsReq(req) {
    try {
      if (typeof cindy !== 'undefined' && cindy && typeof cindy.fs === 'function') {
        return await Promise.resolve(cindy.fs(req));
      }
      if (typeof cindy !== 'undefined' && cindy && typeof cindy.send === 'function') {
        return await Promise.resolve(cindy.send(Object.assign({ type: 'fs-request' }, req)));
      }
    } catch (e) {
      return { ok: false, message: e && e.message ? e.message : String(e) };
    }
    return { ok: false, message: 'fs unavailable' };
  }

  // 只有文件不存在才算首次使用。读取失败或内容损坏时报错,不能当成空数据再写回去,
  // 否则会覆盖已有的跟进索引、设置、游标与发送记录。
  async function readJson(path) {
    var r = await fsReq({ root: 'data', op: 'read', path: path });
    if (r && r.ok && typeof r.content === 'string') {
      try {
        return JSON.parse(r.content);
      } catch (e) {
        throw storeReadError(path, '内容已损坏');
      }
    }
    if (r && r.errorCode === 'NOT_FOUND') return null;
    throw storeReadError(path, r && r.message ? r.message : '读取失败');
  }

  function storeReadError(path, reason) {
    var err = new Error('读取跟进数据失败(' + path + '):' + reason);
    err.errorCode = 'STORE_READ_FAILED';
    return err;
  }

  async function writeJson(path, value) {
    var r = await fsReq({ root: 'data', op: 'write', path: path, content: JSON.stringify(value) });
    return !!(r && r.ok);
  }

  /* ── 本机持久化默认设置 ── */

  function normalizeSettings(raw) {
    var src = raw && typeof raw === 'object' ? raw : {};
    return {
      autoStart: src.autoStart !== false,
      maxTurns: clampInt(src.maxTurns, MIN_TURNS, MAX_TURNS, DEFAULT_SETTINGS.maxTurns),
      durationHours: clampInt(src.durationHours, MIN_DURATION_HOURS, MAX_DURATION_HOURS, DEFAULT_SETTINGS.durationHours),
      autoReply: src.autoReply === true,
      pauseOnSelfReply: src.pauseOnSelfReply === true,
    };
  }

  // 默认设置读不出来时的保守值:不自动开始跟进、不自动追问、本人回复即暂停,不会把
  // 用户可能已关闭的行为打开;暂停、停止、完成与展示照常进行。保守值只用于读,不写回。
  function unreadableSettings() {
    var s = normalizeSettings({ autoStart: false, autoReply: false, pauseOnSelfReply: true });
    s.unreadable = true;
    return s;
  }

  async function loadSettings() {
    try {
      return normalizeSettings(await readJson(SETTINGS_PATH));
    } catch (e) {
      return unreadableSettings();
    }
  }

  // 写入前严格读取:文件损坏或读取失败时返回保存失败,不用任何默认值覆盖它;
  // 调用方按原有的保存失败处理(提示并保持卡片与后台一致)。
  async function saveSettings(patch) {
    return withStoreLock('settings', async function () {
      var current;
      try {
        current = normalizeSettings(await readJson(SETTINGS_PATH));
      } catch (e) {
        return { ok: false, settings: unreadableSettings() };
      }
      var next = normalizeSettings(Object.assign({}, current, patch || {}));
      var ok = await writeJson(SETTINGS_PATH, next);
      return { ok: ok, settings: ok ? next : current };
    });
  }

  function settingsForAgent(s) {
    var out = {
      auto_start: !!s.autoStart,
      max_turns: s.maxTurns,
      duration_hours: s.durationHours,
      auto_reply: !!s.autoReply,
      pause_on_self_reply: s.pauseOnSelfReply === true,
    };
    if (s.unreadable) out.settings_unreadable = '本机跟进默认设置读取失败，已按保守值处理：不自动开始跟进、不自动追问；需要跟进请让用户在卡片上确认。';
    return out;
  }

  async function loadCard(id) {
    if (!id) return null;
    var data = await readJson(cardPath(id));
    if (!data || typeof data !== 'object') return null;
    if (data.alias && data.alias !== id) {
      return loadCard(data.alias);
    }
    return data;
  }

  async function saveCard(card) {
    card.updatedAt = Date.now();
    var cardOk = await writeJson(cardPath(card.id), card);
    if (!cardOk) return false;
    var indexOk;
    try {
      indexOk = await upsertIndex(card);
    } catch (e) {
      // 索引读不出来时不写入,按保存失败走调用方原有的回滚。
      return false;
    }
    return !!indexOk;
  }

  async function loadIndex() {
    var idx = await readJson(INDEX_PATH);
    return idx && typeof idx === 'object' && Array.isArray(idx.cards) ? idx.cards : [];
  }

  function isLiveIndexEntry(item) {
    if (!item) return false;
    if (item.scheduleId) return true;
    return item.stage === 'active' || item.stage === 'paused' || item.stage === 'limit_reached' || item.stage === 'ask';
  }

  async function upsertIndex(card) {
    return withStoreLock('index', async function () {
      var list = await loadIndex();
      var next = [indexEntry(card)];
      for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (!item || !item.id || item.id === card.id) continue;
        next.push(item);
      }
      if (next.length > 60) {
        var live = [];
        var history = [];
        for (var j = 0; j < next.length; j++) {
          if (isLiveIndexEntry(next[j])) live.push(next[j]);
          else history.push(next[j]);
        }
        var historyQuota = Math.max(0, 60 - live.length);
        if (history.length > historyQuota) {
          history.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
          history = history.slice(0, historyQuota);
        }
        next = live.concat(history);
        next.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
      }
      return writeJson(INDEX_PATH, { cards: next });
    });
  }

  function indexEntry(card) {
    return {
      id: card.id,
      sessionId: card.sessionId,
      chatId: card.chatId,
      threadId: card.threadId || null,
      targetName: card.targetName || '',
      goal: card.goal || '',
      stage: card.stage,
      scheduleId: card.scheduleId || null,
      pauseOnSelfReply: card.pauseOnSelfReply === true,
      followStartedAt: card.followStartedAt,
      updatedAt: card.updatedAt || Date.now(),
    };
  }

  /* ── 本插件发出消息记录(用于区分人工亲自回复) ── */

  function trimSentEntries() {
    var keys = Object.keys(sentIds);
    if (keys.length <= SENT_MAX_ENTRIES) return 0;
    keys.sort(function (a, b) { return sentIds[a] - sentIds[b]; });
    var removed = keys.length - SENT_MAX_ENTRIES;
    for (var j = 0; j < removed; j++) delete sentIds[keys[j]];
    return removed;
  }

  async function ensureSentLoaded() {
    if (sentLoaded) return;
    if (!sentLoadPromise) {
      sentLoadPromise = (async function () {
        var saved = await readJson(SENT_PATH);
        if (saved && typeof saved === 'object') {
          var keys = Object.keys(saved);
          for (var i = 0; i < keys.length; i++) {
            if (typeof saved[keys[i]] === 'number' && !sentIds[keys[i]]) {
              sentIds[keys[i]] = saved[keys[i]];
            }
          }
          trimSentEntries();
        }
        sentLoaded = true;
      })();
      try {
        await sentLoadPromise;
      } finally {
        sentLoadPromise = null;
      }
      return;
    }
    await sentLoadPromise;
  }

  function bumpFastPoll(chatId, threadId, now) {
    if (!chatId && !threadId) return;
    var ts = now || Date.now();
    var keys = [];
    if (chatId) keys.push(cursorKey(chatId, null));
    if (threadId) keys.push(cursorKey(chatId, threadId));
    for (var i = 0; i < keys.length; i++) {
      var st = pollStates[keys[i]];
      if (!st) continue;
      st.since = Math.max(st.since || 0, ts);
      if (!st.failures && st.next > ts + POLL_INTERVAL_MS) {
        st.next = ts + POLL_INTERVAL_MS;
      }
    }
  }

  async function flushSentIds() {
    if (!Object.keys(sentIds).length) return;
    await ensureSentLoaded();
    trimSentEntries();
    if (Object.keys(sentIds).length) {
      await withStoreLock('sent', function () {
        return writeJson(SENT_PATH, sentIds);
      });
    }
  }

  function noteSentMessage(messageId, scope) {
    if (!messageId || typeof messageId !== 'string') return Promise.resolve();
    var now = Date.now();
    sentIds[messageId] = now;
    trimSentEntries();
    if (scope && typeof scope === 'object') {
      bumpFastPoll(scope.chatId, scope.threadId, now);
    }
    // 仅在存在活跃订阅时持久化,避免普通发消息/邀请协助产生多余磁盘写入。
    if (activeSubscriptions.length > 0) {
      return flushSentIds().catch(function () {});
    }
    return Promise.resolve();
  }

  async function wasSentByPlugin(messageId) {
    if (!messageId) return false;
    await ensureSentLoaded();
    return !!sentIds[messageId];
  }

  async function pruneSentAfterPoll(now, latestCursors, activeKeys, cards) {
    if (!sentLoaded && !Object.keys(sentIds).length) return;
    await ensureSentLoaded();
    var keys = Object.keys(sentIds);
    if (!keys.length) return;
    var oldestUnreadMs = null;
    var activeKeyList = Object.keys(activeKeys || {});
    for (var i = 0; i < activeKeyList.length; i++) {
      var key = activeKeyList[i];
      var cursor = latestCursors && latestCursors[key];
      if (cursor && typeof cursor.lastMs === 'number') {
        oldestUnreadMs = oldestUnreadMs === null ? cursor.lastMs : Math.min(oldestUnreadMs, cursor.lastMs);
      } else {
        // 尚无已落盘游标的活跃监听目标，保守不按时间裁剪发送记录
        oldestUnreadMs = 0;
        break;
      }
    }
    if (oldestUnreadMs !== 0 && Array.isArray(cards)) {
      for (var j = 0; j < cards.length; j++) {
        var card = cards[j];
        if (!card || !card.key) continue;
        var cardCursor = latestCursors && latestCursors[card.key];
        var floor = cardCursor && typeof cardCursor.lastMs === 'number'
          ? cardCursor.lastMs
          : (typeof card.since === 'number' ? card.since : 0);
        oldestUnreadMs = oldestUnreadMs === null ? floor : Math.min(oldestUnreadMs, floor);
      }
    }
    var cutoff = now - SENT_TTL_MS;
    if (oldestUnreadMs !== null && oldestUnreadMs - MINUTE_MS < cutoff) {
      cutoff = oldestUnreadMs - MINUTE_MS;
    }
    var deleted = 0;
    for (var k = 0; k < keys.length; k++) {
      if (sentIds[keys[k]] < cutoff) {
        delete sentIds[keys[k]];
        deleted++;
      }
    }
    deleted += trimSentEntries();
    if (deleted > 0) {
      await withStoreLock('sent', function () {
        return writeJson(SENT_PATH, sentIds);
      });
    }
  }

  /* ── 宿主调度调用(cindy.host.call) ── */

  function parseHostMcpResult(raw) {
    if (!raw || typeof raw !== 'object') throw new Error('宿主未返回有效结果');
    var textPart = '';
    if (Array.isArray(raw.content)) {
      for (var i = 0; i < raw.content.length; i++) {
        if (raw.content[i] && raw.content[i].type === 'text' && typeof raw.content[i].text === 'string') {
          textPart = raw.content[i].text;
          break;
        }
      }
    }
    var parsed = null;
    if (textPart) {
      try { parsed = JSON.parse(textPart); } catch (e) { parsed = null; }
    }
    if (raw.isError || (parsed && parsed.ok === false)) {
      var code = parsed && (parsed.errorCode || parsed.code) ? String(parsed.errorCode || parsed.code) : '';
      var msg = parsed && (parsed.message || parsed.error) ? String(parsed.message || parsed.error) : (textPart || '调度操作失败');
      var err = new Error(msg);
      err.errorCode = code;
      throw err;
    }
    if (parsed !== null && typeof parsed === 'object' && parsed.ok === true && Object.prototype.hasOwnProperty.call(parsed, 'data')) {
      return parsed.data;
    }
    return parsed !== null ? parsed : raw;
  }

  async function callScheduler(tool, args) {
    if (typeof cindy === 'undefined' || !cindy || !cindy.host || typeof cindy.host.call !== 'function') {
      var unsupported = new Error('当前 Cindy 版本不支持从卡片直接管理自动化，请更新 Cindy 客户端');
      unsupported.errorCode = 'UNSUPPORTED_CAPABILITY';
      throw unsupported;
    }
    var payload = tool === 'schedule_list_event_sources'
      ? Object.assign({}, args || {})
      : Object.assign({ device: 'local' }, args || {});
    var raw = await cindy.host.call('cindy_scheduler', tool, payload);
    return parseHostMcpResult(raw);
  }

  function formatSchedulerError(err) {
    var code = err && err.errorCode ? String(err.errorCode) : '';
    var msg = err && err.message ? String(err.message) : String(err || '未知错误');
    if (code === 'UNSUPPORTED_CAPABILITY') {
      return '当前执行端不支持自动跟进调度，请确认已在桌面端 Cindy 中运行并完成授权。';
    }
    if (code === 'NOT_FOUND') {
      return '关联的自动跟进调度不存在，可能已被手动删除。';
    }
    return msg.slice(0, 180);
  }

  // 本插件 ID 取 main.js 里 BroadcastChannel 的名字;宿主可能给事件源加命名空间前缀,
  // 只按整段 ID 匹配,不把其他以同样字样结尾的飞书插件当成自己。
  function ownGhostId() {
    var value = typeof bc !== 'undefined' && bc && typeof bc.name === 'string' ? bc.name.trim() : '';
    return /^[a-z][a-z0-9-]{0,31}$/.test(value) ? value : '';
  }

  async function resolveOwnPluginId() {
    var own = ownGhostId();
    var res = own ? await callScheduler('schedule_list_event_sources', {}) : null;
    var sources = Array.isArray(res && res.sources) ? res.sources : [];
    for (var i = 0; i < sources.length; i++) {
      var s = sources[i];
      if (!s || typeof s.plugin !== 'string') continue;
      var events = Array.isArray(s.events) ? s.events : [];
      var hasEvent = false;
      for (var j = 0; j < events.length; j++) {
        if (events[j] && events[j].type === EVENT_TYPE) { hasEvent = true; break; }
      }
      if (!hasEvent) continue;
      var at = s.plugin.length - own.length;
      if (s.plugin === own || (at > 0 && s.plugin.slice(at) === own && /(__|\/)$/.test(s.plugin.slice(0, at)))) {
        return s.plugin;
      }
    }
    var err = new Error('当前宿主尚未注册本飞书插件的消息事件源，请确认插件已启用并更新至支持插件事件的 Cindy 版本');
    err.errorCode = 'EVENT_SOURCE_MISSING';
    throw err;
  }

  function buildScheduleWebhookTrigger(pluginId, card, includeMaxRuns) {
    var filters = [
      { field: 'chat_id', operator: 'equals', value: card.chatId },
      card.pauseOnSelfReply === true
        ? { field: 'from_self', operator: 'not-equals', value: 'true' }
        : { field: 'from_plugin', operator: 'not-equals', value: 'true' },
    ];
    if (card.threadId) {
      filters.push({ field: 'thread_id', operator: 'equals', value: card.threadId });
    }
    var trigger = {
      source: {
        preset: 'plugin',
        sources: [
          {
            plugin: pluginId,
            events: [EVENT_TYPE],
            filters: filters,
          },
        ],
      },
    };
    if (includeMaxRuns !== false) {
      trigger.maxRuns = card.maxTurns;
    }
    return trigger;
  }

  function isUnsupportedMaxRunsError(err) {
    var msg = err && err.message ? String(err.message) : '';
    return /maxRuns/i.test(msg) && /unrecognized|unknown|invalid|strict/i.test(msg);
  }

  function buildFollowPrompt(card) {
    var scope = card.threadId
      ? 'chat_id: ' + card.chatId + '，thread_id: ' + card.threadId
      : 'chat_id: ' + card.chatId;
    var replyRule = card.autoReply
      ? '不要闲聊；仅在推进受阻且确需对方补充信息时，用户已授权直接调用 im_send_message 在目标范围内追问一句，无需再次确认。'
      : '不要闲聊；收到信息后直接继续推进本地任务，如需再次发飞书追问先向用户确认。';
    var selfHint = card.pauseOnSelfReply === true
      ? ''
      : '触发消息可能是对方回复，也可能是用户本人在飞书里亲自发出的消息；请先阅读最新对话原文，结合用户本人的回复自行判断应继续等待、按新要求调整推进，还是调用 follow_card(finish=true) 收尾。';
    return '「' + card.targetName + '」有新的飞书消息（' + scope + '，卡片: ' + card.id + '）。\n' +
      '继续当前任务目标：' + card.goal + '\n' +
      '先按事件里的 thread_id（若有）读取话题原文，否则读取群聊原文；拿到所需信息后立刻继续任务，达成时调 follow_card(finish=true) 收尾。' + selfHint + replyRule;
  }

  function extractScheduleObject(res) {
    if (!res || typeof res !== 'object') return null;
    if (res.schedule && typeof res.schedule === 'object') return res.schedule;
    if (typeof res.id === 'string') return res;
    return null;
  }

  function applyScheduleSnapshot(card, schedule, now) {
    if (!schedule) {
      if (card.stage === 'active' || card.stage === 'paused' || card.stage === 'limit_reached') {
        card.stage = 'stopped';
        card.scheduleId = null;
      }
      return;
    }
    var ws = schedule.webhookStatus || {};
    if (typeof ws.dispatched === 'number') card.dispatched = ws.dispatched;
    if (typeof ws.maxRuns === 'number') {
      card.maxTurns = ws.maxRuns;
      card.hostMaxRunsSupported = true;
    }
    if (typeof ws.limitReachedAt === 'number') {
      card.limitReachedAt = ws.limitReachedAt;
    } else if (card.hostMaxRunsSupported !== false) {
      card.limitReachedAt = null;
    }
    if (typeof schedule.expireAt === 'number') card.expireAt = schedule.expireAt;

    if (card.stage === 'done') return;

    if (schedule.status === 'expired' || (card.expireAt && card.expireAt <= now)) {
      card.stage = 'expired';
      return;
    }
    if (schedule.status === 'paused') {
      if (card.limitReachedAt || (typeof card.dispatched === 'number' && card.dispatched >= card.maxTurns)) {
        card.stage = 'limit_reached';
      } else {
        card.stage = 'paused';
      }
      return;
    }
    if (schedule.status === 'active') {
      card.stage = 'active';
      card.pauseReason = null;
    }
  }

  async function syncCardFromScheduler(card) {
    if (!card.scheduleId) return card;
    try {
      var res = await callScheduler('schedule_get', { id: card.scheduleId });
      var sched = extractScheduleObject(res);
      applyScheduleSnapshot(card, sched, Date.now());
    } catch (err) {
      if (err && err.errorCode === 'NOT_FOUND') {
        card.scheduleId = null;
        if (card.stage === 'active' || card.stage === 'paused' || card.stage === 'limit_reached') {
          card.stage = 'stopped';
        }
      }
    }
    return card;
  }

  /* ── 卡片渲染(遵循 Cindy 语义 Token + 浅深双模式 + 手机端投影) ── */

  function span(style) {
    return '<span style="position:absolute;' + style + '"></span>';
  }

  function glyphBubble() {
    return '<span style="position:relative;display:block;width:16px;height:16px">' +
      span('left:1.5px;top:2px;width:13px;height:11.5px;border:1.6px solid currentColor;border-radius:4px 4px 4px 1px') +
      span('left:4.5px;top:6px;width:7px;height:1.5px;border-radius:1px;background:currentColor') +
      span('left:4.5px;top:9px;width:4.5px;height:1.5px;border-radius:1px;background:currentColor') +
      '</span>';
  }

  function glyphCheck() {
    return '<span style="position:relative;display:block;width:16px;height:16px">' +
      span('left:4.5px;top:2.5px;width:5.5px;height:9.5px;border-right:1.8px solid currentColor;border-bottom:1.8px solid currentColor;transform:rotate(45deg)') +
      '</span>';
  }

  function glyphPause() {
    return '<span style="position:relative;display:block;width:16px;height:16px">' +
      span('left:4px;top:3px;width:2.4px;height:10px;border-radius:1px;background:currentColor') +
      span('left:9.6px;top:3px;width:2.4px;height:10px;border-radius:1px;background:currentColor') +
      '</span>';
  }

  function glyphLimit() {
    return '<span style="position:relative;display:block;width:16px;height:16px">' +
      span('left:1.5px;top:1.5px;width:13px;height:13px;border:1.6px solid currentColor;border-radius:50%') +
      span('left:7.2px;top:4.5px;width:1.6px;height:4.6px;border-radius:1px;background:currentColor') +
      span('left:7.2px;top:10.4px;width:1.6px;height:1.6px;border-radius:50%;background:currentColor') +
      '</span>';
  }

  function glyphGear() {
    var teeth = '';
    for (var i = 0; i < 8; i++) {
      teeth += span('left:6.8px;top:0.6px;width:2.4px;height:2.8px;border-radius:0.6px;background:currentColor;' +
        'transform-origin:1.2px 7.4px;transform:rotate(' + (i * 45) + 'deg)');
    }
    return '<span data-ghost-icon="settings" style="position:relative;display:block;width:16px;height:16px">' + teeth +
      span('left:2.6px;top:2.6px;width:10.8px;height:10.8px;border:1.6px solid currentColor;border-radius:50%') +
      span('left:5.6px;top:5.6px;width:4.8px;height:4.8px;border:1.6px solid currentColor;border-radius:50%') +
      '</span>';
  }

  function tileHtml(card) {
    var color = 'var(--text-secondary)';
    var bg = 'var(--surface-chip)';
    var glyph = glyphBubble();
    if (card.stage === 'active') {
      color = GREEN;
      bg = 'color-mix(in srgb,' + GREEN + ' 14%,transparent)';
    } else if (card.stage === 'done') {
      color = BLUE;
      bg = 'color-mix(in srgb,' + BLUE + ' 14%,transparent)';
      glyph = glyphCheck();
    } else if (card.stage === 'limit_reached') {
      color = AMBER;
      bg = 'color-mix(in srgb,' + AMBER + ' 14%,transparent)';
      glyph = glyphLimit();
    } else if (card.stage === 'paused') {
      glyph = glyphPause();
    } else if (card.stage === 'stopped' || card.stage === 'expired') {
      color = 'var(--text-tertiary)';
    }
    return '<div style="display:grid;flex:none;place-items:center;width:36px;height:36px;border-radius:8px;color:' + color + ';background:' + bg + '">' +
      glyph + '</div>';
  }

  function buttonHtml(action, label, style, extraAttrs, inner) {
    return '<button data-ghost-action="' + esc(action) + '" aria-label="' + esc(label) + '"' +
      (extraAttrs || '') + ' style="' + style + '">' + (inner !== undefined ? inner : esc(label)) + '</button>';
  }

  function ctaButton(action, label) {
    return buttonHtml(action, label, PILL + 'border:1px solid transparent;color:var(--accent-pure-cta-fg,#fff);' +
      '--bg:var(--accent-cta-bg,#000);--hover:color-mix(in srgb,var(--accent-cta-bg,#000),var(--surface-elevated) 18%)', ' data-ghost-primary');
  }

  function pillButton(action, label) {
    return buttonHtml(action, label, PILL + 'border:1px solid var(--border-default);' +
      '--bg:var(--surface-elevated);--hover:color-mix(in srgb,var(--surface-elevated),var(--text-primary) 8%)');
  }

  function quietButton(action, label) {
    return buttonHtml(action, label, 'display:inline-flex;align-items:center;height:32px;padding:0 10px;border-radius:9999px;' +
      'font-size:12px;font-weight:500;color:var(--text-secondary);--hover:' + HOVER);
  }

  function livePill(label) {
    return '<div data-ghost-live-label="' + esc(label) + '" style="display:inline-flex;align-items:center;gap:7px;height:32px;padding:0 4px;font-size:13px;color:var(--text-secondary);white-space:nowrap">' +
      '<span style="position:relative;flex:none;width:6px;height:6px">' +
      '<span data-ghost-live style="position:absolute;inset:0;border-radius:50%;background:' + GREEN + '"></span>' +
      '<span style="position:absolute;inset:0;border-radius:50%;background:' + GREEN + '"></span></span>' +
      esc(label) + '</div>';
  }

  function statusChip(label, tone) {
    var icon = '';
    if (tone === 'amber') {
      icon = '<span style="flex:none;width:7px;height:7px;margin-right:6px;border-radius:50%;background:' + AMBER + '"></span>';
    } else if (tone === 'done') {
      icon = '<span style="display:inline-block;width:5px;height:9px;margin:-2px 6px 0 2px;border-right:1.6px solid currentColor;border-bottom:1.6px solid currentColor;transform:rotate(45deg)"></span>';
    } else {
      icon = '<span style="flex:none;width:7px;height:7px;margin-right:6px;border-radius:50%;border:1.5px solid var(--text-tertiary)"></span>';
    }
    return '<div style="display:inline-flex;align-items:center;height:32px;padding:0 2px;font-size:13px;color:var(--text-secondary);white-space:nowrap">' +
      icon + '<span>' + esc(label) + '</span></div>';
  }

  function formatRemaining(expireAt, now) {
    if (!expireAt) return '';
    var ms = expireAt - now;
    if (ms <= 0) return '已到期';
    var mins = Math.ceil(ms / 60000);
    if (mins < 60) return '剩余 ' + mins + ' 分钟';
    var hrs = Math.ceil(ms / 3600000);
    if (hrs <= 48) return '剩余 ' + hrs + ' 小时';
    var days = Math.ceil(hrs / 24);
    return '剩余 ' + days + ' 天';
  }

  function gearButton(open) {
    return buttonHtml(
      'flw:settings',
      open ? '收起设置' : '跟进设置',
      'display:grid;flex:none;align-self:flex-start;place-items:center;width:32px;height:32px;border-radius:9999px;' +
        'color:' + (open ? 'var(--text-primary);--bg:' + HOVER : 'var(--text-tertiary)') + ';--hover:' + HOVER,
      '',
      glyphGear()
    );
  }

  function segmentButton(action, label, active) {
    return buttonHtml(
      action,
      active ? label + '（当前）' : label,
      'display:inline-flex;align-items:center;justify-content:center;height:26px;padding:0 10px;border-radius:9999px;' +
        'font-size:12px;font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap;' +
        (active
          ? 'color:var(--text-primary);--bg:var(--surface-elevated);box-shadow:0 0 0 1px var(--border-default)'
          : 'color:var(--text-secondary);--hover:' + HOVER),
      '',
      esc(label)
    );
  }

  function toggleRow(action, label, hint, on) {
    return '<button data-ghost-action="' + esc(action) + '" data-ghost-toggle="' + (on ? 'on' : 'off') + '" aria-label="' + esc((on ? '关闭' : '开启') + label) + '" ' +
      'style="display:flex;width:100%;align-items:center;justify-content:space-between;gap:12px;padding:8px;border-radius:8px;text-align:left;--hover:' + HOVER + '">' +
      '<div style="min-width:0"><div style="font-size:13px;line-height:18px;font-weight:500">' + esc(label) + '</div>' +
      '<div style="font-size:12px;line-height:16px;color:var(--text-secondary)">' + esc(hint) + '</div></div>' +
      '<span style="position:relative;flex:none;width:36px;height:20px;border-radius:9999px;background:' + (on ? BLUE : 'light-dark(#808080,#787878)') + '">' +
      '<span style="position:absolute;top:2px;left:' + (on ? 18 : 2) + 'px;width:16px;height:16px;border-radius:50%;background:#fcfcfc"></span></span></button>';
  }

  function formatDurationLabel(hours) {
    if (hours >= 24 && hours % 24 === 0) return (hours / 24) + ' 天';
    return hours + ' 小时';
  }

  function settingsPanelHtml(card, settings) {
    var cfg = normalizeSettings(settings);
    var activeCard = card.stage !== 'done' && card.stage !== 'stopped';
    var shownTurns = activeCard ? card.maxTurns : cfg.maxTurns;
    var shownHours = activeCard ? card.durationHours : cfg.durationHours;
    var shownAutoReply = activeCard ? !!card.autoReply : !!cfg.autoReply;
    var shownPauseOnSelf = activeCard ? (card.pauseOnSelfReply === true) : (cfg.pauseOnSelfReply === true);

    var turnSegs = '';
    for (var i = 0; i < TURN_PRESETS.length; i++) {
      var n = TURN_PRESETS[i];
      turnSegs += segmentButton('flw:turns:' + n, n + ' 轮', shownTurns === n);
    }
    var durSegs = '';
    for (var j = 0; j < DURATION_PRESETS.length; j++) {
      var h = DURATION_PRESETS[j];
      durSegs += segmentButton('flw:hours:' + h, formatDurationLabel(h), shownHours === h);
    }
    return '<div style="padding:8px 8px 10px;border-top:1px solid var(--border-default)">' +
      '<div style="padding:4px 8px;font-size:12px;line-height:16px;font-weight:600;color:var(--text-tertiary)">本机默认设置（修改会记住并用于后续对话）</div>' +
      toggleRow('flw:toggle:autoStart', '发起飞书请求后自动跟进', 'AI 向他人索要信息或求助后自动等待回复并继续当前任务，无需每次确认', cfg.autoStart !== false) +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:8px">' +
        '<div style="min-width:0"><div style="font-size:13px;line-height:18px;font-weight:500">熔断上限</div>' +
        '<div style="font-size:12px;line-height:16px;color:var(--text-secondary)">收到对方回复自动推进满该轮次后暂停</div></div>' +
        '<div style="display:flex;flex:none;gap:2px;padding:2px;border-radius:9999px;background:var(--surface-chip)">' + turnSegs + '</div>' +
      '</div>' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 12px;padding:8px">' +
        '<div style="min-width:0"><div style="font-size:13px;line-height:18px;font-weight:500">等待有效期</div>' +
        '<div style="font-size:12px;line-height:16px;color:var(--text-secondary)">超过该时长未达成则自动结束等待</div></div>' +
        '<div style="display:flex;flex:none;gap:2px;padding:2px;border-radius:9999px;background:var(--surface-chip)">' + durSegs + '</div>' +
      '</div>' +
      toggleRow('flw:toggle:autoReply', '推进受阻时允许直接追问', '关闭时收到回复会自动继续干活，但再次发飞书前先问你；开启时在目标范围内可直接补充追问', shownAutoReply) +
      toggleRow('flw:toggle:pauseOnSelf', '我亲自回复时自动暂停', '关闭时你在飞书的回复也会同步给 AI 自行判断；开启时检测到你亲自回复会立即暂停跟进', shownPauseOnSelf) +
      '</div>';
  }

  function renderFollowCard(card, settings, now) {
    now = now || Date.now();
    var titlePrefix = card.stage === 'active'
      ? (card.threadId ? '等待飞书话题回复 · ' : '等待飞书回复 · ')
      : (card.threadId ? '跟进飞书话题 · ' : '跟进飞书 · ');
    var title = titlePrefix + (card.targetName || '飞书对话');
    var dispatched = typeof card.dispatched === 'number' ? card.dispatched : 0;
    var replyModeLabel = card.autoReply ? '收到自动推进，受阻可追问' : '收到回复自动继续任务';
    var leftParts = [];
    var actions = '';

    if (card.stage === 'ask') {
      leftParts.push('最多 ' + card.maxTurns + ' 轮');
      leftParts.push(formatDurationLabel(card.durationHours) + '有效');
      leftParts.push(replyModeLabel);
      actions = ctaButton('flw:start', '允许持续跟进');
    } else if (card.stage === 'active') {
      leftParts.push('已跟进 ' + dispatched + '/' + card.maxTurns + ' 轮');
      var rem = formatRemaining(card.expireAt, now);
      if (rem) leftParts.push(rem);
      leftParts.push(replyModeLabel);
      leftParts.push(card.lastCheckAt ? '上次检查 ' + new Date(card.lastCheckAt).toLocaleString() : '等待首次检查');
      actions = quietButton('flw:refresh', '刷新状态') + quietButton('flw:pause', '暂停') + quietButton('flw:stop', '停止') + livePill('跟进中');
    } else if (card.stage === 'limit_reached') {
      leftParts.push('已达 ' + dispatched + '/' + card.maxTurns + ' 轮上限，已自动暂停');
      actions = quietButton('flw:stop', '停止') + ctaButton('flw:resume', '再续 ' + card.maxTurns + ' 轮');
    } else if (card.stage === 'paused') {
      if (card.pauseReason === 'self_reply') {
        leftParts.push('检测到你已亲自回复，已自动暂停');
      } else {
        leftParts.push('已暂停');
      }
      leftParts.push(dispatched + '/' + card.maxTurns + ' 轮');
      actions = quietButton('flw:stop', '停止') + pillButton('flw:resume', '继续跟进');
    } else if (card.stage === 'expired') {
      leftParts.push('已超过有效期，已停止跟进');
      leftParts.push('累计 ' + dispatched + ' 轮');
      actions = pillButton('flw:resume', '重新开启');
    } else if (card.stage === 'done') {
      leftParts.push('跟进已完成');
      if (dispatched > 0) leftParts.push('共跟进 ' + dispatched + ' 轮');
      actions = statusChip('已完成', 'done');
    } else {
      leftParts.push('已停止跟进');
      if (dispatched > 0) leftParts.push('累计 ' + dispatched + ' 轮');
      actions = statusChip('已停止', 'muted');
    }

    var leftHtml = '<div style="font-variant-numeric:tabular-nums">' + leftParts.map(esc).join(SEP) + '</div>';
    if (card.stage === 'active' && card.lastCheckError) {
      leftHtml += '<div style="margin-top:4px;color:var(--error-fg,#d93025);line-height:1.45">上次检查失败：' +
        esc(card.lastCheckError) + '</div>';
    }
    if (card.statusNote) {
      leftHtml += '<div style="margin-top:4px;color:var(--text-primary);line-height:1.45">' + esc(card.statusNote) + '</div>';
    }
    if (card.note) {
      leftHtml += '<div style="margin-top:4px;color:var(--error-fg,#d93025);line-height:1.45">' + esc(card.note) + '</div>';
    }

    var header = '<div style="display:flex;align-items:center;gap:12px;padding:14px 12px 14px 16px">' +
      tileHtml(card) +
      '<div style="flex:1;min-width:0">' +
        '<div style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:14px;line-height:20px;font-weight:500">' + esc(title) + '</div>' +
        '<div style="overflow:hidden;white-space:nowrap;text-overflow:ellipsis;margin-top:2px;font-size:12px;line-height:16px;color:var(--text-secondary)">' + esc(card.goal) + '</div>' +
      '</div>' +
      gearButton(!!card.settingsOpen) +
      '</div>';

    var footer = '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;min-height:52px;padding:10px 16px;border-top:1px solid var(--border-default)">' +
      '<div style="flex:1 1 220px;min-width:0;font-size:12px;line-height:16px;color:var(--text-secondary)">' + leftHtml + '</div>' +
      '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-left:auto">' + actions + '</div>' +
      '</div>';

    var body = header + footer;
    if (card.settingsOpen) body += settingsPanelHtml(card, settings);

    return CARD_CSS +
      '<div data-ghost-placement="turn-end" data-ghost-width="full" style="display:flex;flex-direction:column;justify-content:space-between;' +
      'min-height:118px;overflow:hidden;border:1px solid var(--border-default);border-radius:12px;background:var(--surface-elevated);' +
      'color:var(--text-primary);font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;line-height:1.5">' +
      body + '</div>';
  }

  function estimateCardHeight(card) {
    var h = 122;
    if (card.statusNote) h += 24;
    if (card.stage === 'active' && card.lastCheckError) h += 24;
    if (card.note) h += 24;
    if (card.settingsOpen) h += 296;
    return Math.min(900, h);
  }

  /**
   * 遵守宿主 1000ms 同卡限速(GHOST_CARD_MIN_INTERVAL_MS):若距上一版不足阈值则等待后再发,
   * 杜绝终态卡片被主机 rate-limited 静默吞掉导致界面永远卡在旧状态或转圈。
   */
  async function deliverCard(card, settings, sourceCallId) {
    var targetCallId = anchorId(card);
    if (cardMinIntervalMs > 0 && lastDeliveredAt[targetCallId]) {
      var wait = lastDeliveredAt[targetCallId] + cardMinIntervalMs - Date.now();
      if (wait > 0) await delayMs(wait);
    }
    var cfg = settings || await loadSettings();
    var payload = {
      type: 'card-update',
      callId: targetCallId,
      v: 2,
      state: 'done',
      html: renderFollowCard(card, cfg, Date.now()),
      height: estimateCardHeight(card),
    };
    if (sourceCallId) payload.sourceCallId = sourceCallId;
    try {
      await Promise.resolve(cindy.send(payload));
      lastDeliveredAt[targetCallId] = Date.now();
      return true;
    } catch (e) {
      return false;
    }
  }

  function renderMovedStub(card) {
    var title = (card.threadId ? '跟进飞书话题 · ' : '跟进飞书 · ') + (card.targetName || '飞书对话');
    return '<div data-ghost-placement="turn-end" data-ghost-width="full" style="display:flex;align-items:center;gap:6px;' +
      'padding:10px 14px;border:1px solid var(--border-default);border-radius:12px;color:var(--text-secondary);' +
      'font-family:Inter,system-ui,-apple-system,Segoe UI,sans-serif;font-size:13px;line-height:1.5">' +
      '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(title) + '</span>' +
      '<span style="flex:none"> · 最新状态在下方</span></div>';
  }

  async function moveCardAnchor(card, newCallId) {
    var from = anchorId(card);
    if (from === newCallId) return null;
    var ok = await writeJson(cardPath(newCallId), { id: newCallId, alias: card.id });
    if (!ok) return null;
    card.anchor = newCallId;
    return from;
  }

  async function sendMovedStub(card, fromCallId, newCallId) {
    if (!fromCallId || fromCallId === newCallId) return;
    if (cardMinIntervalMs > 0 && lastDeliveredAt[fromCallId]) {
      var wait = lastDeliveredAt[fromCallId] + cardMinIntervalMs - Date.now();
      if (wait > 0) await delayMs(wait);
    }
    try {
      await Promise.resolve(cindy.send({
        type: 'card-update',
        callId: fromCallId,
        v: 2,
        state: 'done',
        html: renderMovedStub(card),
        height: 44,
        sourceCallId: newCallId,
        supersededBy: newCallId,
      }));
      lastDeliveredAt[fromCallId] = Date.now();
    } catch (e) {}
  }

  /* ── 游标基线 & 后台轮询监听(routineEvents) ── */

  // 宿主本地账号列表里当前默认账号的 ID;读不到时返回空串,此时不复用身份缓存。
  async function defaultAccountId() {
    try {
      if (typeof fetch !== 'function') return '';
      var list = await (await fetch('/oauth')).json();
      var entry = null;
      for (var i = 0; Array.isArray(list) && i < list.length; i++) {
        if (list[i] && list[i].key === 'feishu_account') entry = list[i];
      }
      var accounts = entry && Array.isArray(entry.accounts) ? entry.accounts : [];
      for (var j = 0; j < accounts.length; j++) {
        if (accounts[j] && accounts[j].isDefault && typeof accounts[j].id === 'string') return accounts[j].id;
      }
    } catch (e) {}
    return '';
  }

  // 身份与本轮读消息绑定同一个账号:默认账号切换后缓存随之失效,轮询读消息也固定用
  // 身份所属的账号,避免把新账号本人发的消息当成同事回复而误触发跟进。
  async function getIdentity(callId) {
    var now = Date.now();
    var accountId = await defaultAccountId();
    if (accountId && cachedIdentity && cachedIdentityAccountId === accountId
      && now - cachedIdentityAt < IDENTITY_CACHE_TTL_MS) {
      return { account: cachedIdentity, accountId: accountId };
    }
    var res = await fetchConnectedAccount(callId, accountId ? { authAccount: accountId } : undefined);
    if (!res.err && res.account && res.account.open_id) {
      cachedIdentity = res.account;
      cachedIdentityAt = now;
      cachedIdentityAccountId = accountId;
    }
    return Object.assign({}, res, { accountId: accountId });
  }

  function cursorKey(chatId, threadId) {
    return threadId ? ('thread:' + threadId) : ('chat:' + chatId);
  }

  async function loadCursors() {
    var data = await readJson(CURSORS_PATH);
    return data && typeof data === 'object' ? data : {};
  }

  async function saveCursors(cursors) {
    if (!(await writeJson(CURSORS_PATH, cursors))) throw new Error('cursor-write-failed');
  }

  function parseMsgTimeMs(msg) {
    var raw = msg && (msg.create_time !== undefined ? msg.create_time : msg.createTime);
    var n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return n < 1e12 ? n * 1000 : n;
  }

  function extractMessagePreview(msg) {
    var msgType = (msg && msg.msg_type) || 'text';
    var raw = msg && msg.body && typeof msg.body.content === 'string' ? msg.body.content : '';
    if (msgType === 'text' && raw) {
      try {
        var obj = JSON.parse(raw);
        if (obj && typeof obj.text === 'string') return cleanText(obj.text, 140);
      } catch (e) {}
      return cleanText(raw, 140);
    }
    if (msgType === 'post' && raw) {
      try {
        var post = JSON.parse(raw);
        var title = post && typeof post.title === 'string' ? post.title : '';
        if (title) return cleanText(title, 140);
      } catch (e) {}
      return '[富文本消息]';
    }
    if (msgType === 'image') return '[图片]';
    if (msgType === 'file') return '[文件]';
    if (msgType === 'audio') return '[语音]';
    if (msgType === 'media') return '[视频]';
    if (msgType === 'interactive') return '[卡片消息]';
    if (msgType === 'merge_forward') return '[合并转发]';
    return '[' + msgType + '消息]';
  }

  async function fetchRecentMessages(target, cursor, callId) {
    var catchUp = target.threadId && cursor && typeof cursor.catchUpPage === 'string';
    var baseParams = target.threadId
      ? {
          container_id_type: 'thread',
          container_id: target.threadId,
          page_size: POLL_PAGE_SIZE,
          sort_type: catchUp ? 'ByCreateTimeAsc' : 'ByCreateTimeDesc',
        }
      : {
          container_id_type: 'chat',
          container_id: target.chatId,
          page_size: POLL_PAGE_SIZE,
          sort_type: cursor ? 'ByCreateTimeAsc' : 'ByCreateTimeDesc',
        };
    if (!target.threadId && cursor && cursor.lastMs > 0) {
      baseParams.start_time = String(Math.max(0, Math.floor(cursor.lastMs / 1000) - 2));
    }

    if (!cursor) {
      return api({
        url: API + '/open-apis/im/v1/messages' + qs(baseParams),
        callId: callId,
        authAccount: target.authAccount || undefined,
        requireEnvelope: true, noRetry: true,
      });
    }

    var allItems = [];
    var fetchedIds = Object.create(null);
    var seenTokens = Object.create(null);
    var pageToken = catchUp ? cursor.catchUpPage : '';
    if (pageToken) seenTokens[pageToken] = true;
    var pages = 0;

    while (pages < MAX_POLL_PAGES) {
      pages++;
      var params = Object.assign({}, baseParams);
      if (pageToken) params.page_token = pageToken;
      var res = await api({
        url: API + '/open-apis/im/v1/messages' + qs(params),
        callId: callId,
        authAccount: target.authAccount || undefined,
        requireEnvelope: true, noRetry: true,
      });
      if (res.err) return res;
      if (!res.data || !Array.isArray(res.data.items)) return { err: 'missing-message-list' };
      var pageItems = res.data.items;
      var reachedBoundary = false;
      for (var i = 0; i < pageItems.length; i++) {
        var item = pageItems[i];
        if (!item) continue;
        var mid = item.message_id ? String(item.message_id) : '';
        if (target.threadId && !catchUp) {
          var mt = parseMsgTimeMs(item);
          if (mt > 0 && cursor.lastMs > 0 && mt < cursor.lastMs) {
            reachedBoundary = true;
          }
        }
        if (mid) {
          if (fetchedIds[mid]) continue;
          fetchedIds[mid] = true;
        }
        allItems.push(item);
      }

      if (target.threadId && reachedBoundary) break;

      var hasMore = !!(res.data && res.data.has_more);
      var nextToken = res.data && typeof res.data.page_token === 'string' ? res.data.page_token : '';
      if (!hasMore) break;
      if (!nextToken || seenTokens[nextToken]) return { err: 'invalid-pagination' };
      // A descending scan must reach its old boundary before advancing;
      // a large gap falls back to resumable ascending pagination.
      if (target.threadId && pages === MAX_POLL_PAGES) {
        if (!catchUp) return { beginCatchUp: true };
        return { data: { items: allItems }, nextCatchUpPage: nextToken };
      }
      seenTokens[nextToken] = true;
      pageToken = nextToken;
    }

    return { data: { items: allItems } };
  }

  async function hasOtherActiveFollower(chatId, threadId, excludeCardId) {
    var key = cursorKey(chatId, threadId);
    var parentKey = threadId && chatId ? cursorKey(chatId, null) : null;
    var index = await loadIndex();
    var ownActive = false;
    for (var i = 0; i < index.length; i++) {
      var entry = index[i];
      if (!entry || entry.stage !== 'active') continue;
      var entryKey = cursorKey(entry.chatId, entry.threadId);
      if (entryKey !== key && entryKey !== parentKey) continue;
      if (excludeCardId && entry.id === excludeCardId) ownActive = true;
      else return true;
    }
    var extracted = extractTargetsFromSubscriptions(activeSubscriptions);
    if ((parentKey && subscribedChatKeys[parentKey]) || ((extracted.hasWildcard || subscribedChatKeys[key]) && !ownActive)) {
      return true;
    }
    return false;
  }

  async function seedCursorForTarget(chatId, threadId, callId, excludeCardId, startedAt) {
    var key = cursorKey(chatId, threadId);
    var res = await fetchRecentMessages({ chatId: chatId, threadId: threadId || null }, null, callId);
    var lastMs = 0;
    var seen = [];
    if (!res.err && res.data && Array.isArray(res.data.items)) {
      var items = res.data.items;
      for (var i = 0; i < items.length; i++) {
        var m = items[i];
        if (!m) continue;
        var t = parseMsgTimeMs(m);
        if (t >= startedAt) continue;
        if (t > lastMs) lastMs = t;
        if (m.message_id) seen.push(m.message_id);
      }
    }
    if (!lastMs) lastMs = startedAt;
    var seededSeen = seen.slice(0, SEEN_IDS_MAX);

    await withStoreLock('cursors', async function () {
      var cursors = await loadCursors();
      if (cursors[key] && await hasOtherActiveFollower(chatId, threadId, excludeCardId)) {
        // 已有其他活跃订阅正在使用该共用游标：保留共用读取进度，避免吞掉尚未轮询的回复。
        return;
      }
      var previous = cursors[key];
      cursors[key] = { lastMs: lastMs, seen: seededSeen };
      if (previous && previous.topics) cursors[key].topics = previous.topics;
      await saveCursors(cursors);
    });

    return { sinceMs: lastMs, seenIds: seededSeen };
  }

  async function routineReq(req) {
    try {
      if (typeof cindy !== 'undefined' && cindy && cindy.routines && typeof cindy.routines.request === 'function') {
        return await Promise.resolve(cindy.routines.request(req));
      }
      if (typeof cindy !== 'undefined' && cindy && typeof cindy.send === 'function') {
        return await Promise.resolve(cindy.send(Object.assign({ type: 'routine-request' }, req)));
      }
    } catch (e) {
      return { ok: false, message: e && e.message ? e.message : String(e) };
    }
    return { ok: false, message: 'routines unavailable' };
  }

  async function reportListenStatus(status) {
    if (lastReportedStatus === status) return;
    var res = await routineReq({ action: 'status', status: status });
    if (res && res.ok === true) lastReportedStatus = status;
  }

  function extractTargetsFromSubscriptions(subscriptions) {
    var map = Object.create(null);
    var list = [];
    var hasWildcard = false;
    for (var i = 0; i < subscriptions.length; i++) {
      var sub = subscriptions[i];
      if (!sub || typeof sub !== 'object') continue;
      if (Array.isArray(sub.events) && sub.events.length > 0 && sub.events.indexOf(EVENT_TYPE) < 0) continue;
      var filters = Array.isArray(sub.filters) ? sub.filters : [];
      var chatId = null;
      var threadId = null;
      for (var j = 0; j < filters.length; j++) {
        var f = filters[j];
        if (!f || f.operator !== 'equals' || typeof f.value !== 'string') continue;
        if (f.field === 'chat_id' && f.value) chatId = f.value;
        if (f.field === 'thread_id' && f.value) threadId = f.value;
      }
      if (chatId || threadId) {
        var key = cursorKey(chatId || '', threadId || '');
        if (!map[key]) {
          map[key] = true;
          list.push({ key: key, chatId: chatId, threadId: threadId });
        }
      } else {
        hasWildcard = true;
      }
    }
    return { targets: list, hasWildcard: hasWildcard };
  }

  async function resolveWildcardTargets() {
    var r = await api({
      url: API + '/open-apis/im/v1/chats' + qs({ page_size: MAX_FALLBACK_CHATS }),
    });
    if (r.err || !r.data || !Array.isArray(r.data.items)) return [];
    var out = [];
    for (var i = 0; i < r.data.items.length; i++) {
      var chat = r.data.items[i];
      if (chat && chat.chat_id) {
        out.push({ key: cursorKey(chat.chat_id, null), chatId: chat.chat_id, threadId: null });
      }
    }
    return out;
  }

  function isBeforeCardStart(card, msgMs, msgId) {
    if (!card) return false;
    if (msgId && Array.isArray(card.followBaselineSeen) && card.followBaselineSeen.indexOf(msgId) >= 0) {
      return true;
    }
    if (typeof card.followSinceMs === 'number' && card.followSinceMs > 0 && msgMs > 0 && msgMs < card.followSinceMs) {
      return true;
    }
    return false;
  }

  async function pauseScheduleForAutoStop(card) {
    if (!card.scheduleId) return { ok: true, missing: true };
    try {
      await callScheduler('schedule_pause', { id: card.scheduleId });
      return { ok: true, missing: false };
    } catch (err) {
      if (err && err.errorCode === 'NOT_FOUND') {
        card.scheduleId = null;
        return { ok: true, missing: true };
      }
      return { ok: false, error: formatSchedulerError(err) };
    }
  }

  async function handleFallbackTurnBudget(chatId, threadId, msgMs, msgId, fromSelf) {
    var index = await loadIndex();
    for (var i = 0; i < index.length; i++) {
      var entry = index[i];
      if (!entry || entry.stage !== 'active') continue;
      if (entry.chatId !== chatId) continue;
      if (entry.threadId && entry.threadId !== threadId) continue;
      if (fromSelf && entry.pauseOnSelfReply === true) continue;
      await withCardLock(entry.id, async function () {
        var card = await loadCard(entry.id);
        if (!card || card.stage !== 'active' || card.hostMaxRunsSupported !== false) return;
        if (fromSelf && card.pauseOnSelfReply === true) return;
        if (isBeforeCardStart(card, msgMs, msgId)) return;
        card.dispatched = (typeof card.dispatched === 'number' ? card.dispatched : 0) + 1;
        if (card.dispatched >= card.maxTurns) {
          var pauseRes = await pauseScheduleForAutoStop(card);
          if (!pauseRes.ok) {
            card.note = '已达 ' + card.maxTurns + ' 轮上限，但自动暂停调度失败：' + pauseRes.error;
          } else if (pauseRes.missing) {
            card.stage = 'stopped';
            card.limitReachedAt = Date.now();
            card.note = null;
          } else {
            card.stage = 'limit_reached';
            card.limitReachedAt = Date.now();
            card.note = null;
          }
        }
        await saveCard(card);
        await deliverCard(card);
      });
    }
  }

  async function handleSelfReplyTakeover(chatId, threadId, msgMs, msgId) {
    var index = await loadIndex();
    for (var i = 0; i < index.length; i++) {
      var entry = index[i];
      if (!entry || entry.stage !== 'active' || entry.pauseOnSelfReply !== true) continue;
      if (entry.chatId !== chatId) continue;
      if (entry.threadId && entry.threadId !== threadId) continue;
      await withCardLock(entry.id, async function () {
        var card = await loadCard(entry.id);
        if (!card || card.stage !== 'active' || card.pauseOnSelfReply !== true) return;
        if (isBeforeCardStart(card, msgMs, msgId)) return;
        var pauseRes = await pauseScheduleForAutoStop(card);
        if (!pauseRes.ok) {
          card.note = '检测到你已亲自回复，但自动暂停调度失败：' + pauseRes.error;
          await saveCard(card);
          await deliverCard(card);
          return;
        }
        if (pauseRes.missing) {
          card.stage = 'stopped';
          card.pauseReason = null;
          card.note = null;
          await saveCard(card);
          await deliverCard(card);
          return;
        }
        card.stage = 'paused';
        card.pauseReason = 'self_reply';
        card.note = null;
        await saveCard(card);
        await deliverCard(card);
        try {
          await Promise.resolve(cindy.send({
            type: 'notify',
            text: '检测到你在飞书亲自回复了「' + (card.targetName || '该对话') + '」，已自动暂停该对话的跟进',
            tone: 'info',
          }));
        } catch (e) {}
      });
    }
  }

  async function reconcileActiveCards() {
    var index = await loadIndex();
    for (var i = 0; i < index.length; i++) {
      var entry = index[i];
      if (!entry || !entry.scheduleId) continue;
      if (entry.stage !== 'active' && entry.stage !== 'paused' && entry.stage !== 'limit_reached') continue;
      await withCardLock(entry.id, async function () {
        var card = await loadCard(entry.id);
        if (!card || !card.scheduleId) return;
        var before = JSON.stringify([card.stage, card.dispatched, card.limitReachedAt, card.expireAt]);
        await syncCardFromScheduler(card);
        var after = JSON.stringify([card.stage, card.dispatched, card.limitReachedAt, card.expireAt]);
        if (before !== after) {
          await saveCard(card);
          await deliverCard(card);
        }
      });
    }
  }

  // Legacy cards predate followStartedAt. Recover their boundary from the card,
  // not from the first observed reply.
  async function loadPollCards(targets) {
    var keys = Object.create(null);
    targets.forEach(function (target) { keys[target.key] = true; });
    var index = await loadIndex();
    var cards = [];
    for (var i = 0; i < index.length; i++) {
      var entry = index[i];
      if (!entry || entry.stage !== 'active' || !keys[cursorKey(entry.chatId, entry.threadId)]) continue;
      var card = entry.followStartedAt ? entry : await loadCard(entry.id);
      if (!card || card.stage !== 'active') continue;
      var since = card.followStartedAt || Math.max(card.createdAt || 0, card.followSinceMs || 0);
      cards.push({ id: card.id, key: cursorKey(card.chatId, card.threadId), since: since || Date.now() });
    }
    return cards;
  }

  function pollState(key, now) {
    if (!pollStates[key]) pollStates[key] = { since: now, next: 0, failures: 0, discoverAt: 0, error: null };
    return pollStates[key];
  }

  function pollDelay(since, now) {
    var elapsed = now - since;
    if (elapsed < 3 * MINUTE_MS) return POLL_INTERVAL_MS;
    if (elapsed < 15 * MINUTE_MS) return MINUTE_MS;
    if (elapsed < 60 * MINUTE_MS) return 2 * MINUTE_MS;
    return 5 * MINUTE_MS;
  }

  function pollFailureReason(res) {
    if (res.status === 429 || res.bizCode === 99991400) return '飞书请求限流，正在退避';
    if (res.status === 401 || res.status === 403) return '飞书授权或消息读取权限不足';
    if (res.err === 'invalid-pagination') return '飞书消息分页异常，读取进度已保留';
    if (res.err === 'cursor-write-failed') return '无法保存本地读取进度';
    return '飞书消息读取失败，将重试';
  }

  function finishPoll(state, since, now, error) {
    state.error = error || null;
    state.failures = error ? state.failures + 1 : 0;
    var backoff = state.failures ? Math.min(10 * MINUTE_MS, MINUTE_MS * Math.pow(2, state.failures - 1)) : 0;
    state.next = now + Math.max(pollDelay(since, now), backoff);
  }

  function addTopicRoots(cursor, items) {
    var topics = Object.assign(Object.create(null), cursor.topics);
    items.forEach(function (item) {
      if (!item || item.deleted || !item.thread_id) return;
      // A topic can start at a quoted reply whose root_id and parent_id still refer to the quote.
      if (item.thread_message_position != null) {
        if (item.thread_message_position !== '-1') return;
      } else if (item.message_position === '-3' || item.root_id || item.parent_id) {
        return;
      }
      var rootMs = parseMsgTimeMs(item);
      var existing = topics[item.thread_id];
      if (!existing || existing.rootMs <= rootMs) {
        topics[item.thread_id] = { rootMs: rootMs, rootId: item.message_id, activityMs: (existing && existing.activityMs) || rootMs };
      }
    });
    var ids = Object.keys(topics).sort(function (a, b) {
      return (topics[b].activityMs || topics[b].rootMs) - (topics[a].activityMs || topics[a].rootMs);
    });
    var selected = Object.create(null);
    ids.slice(0, MAX_DISCOVERED_THREADS).forEach(function (id) { selected[id] = topics[id]; });
    cursor.topics = selected;
  }

  async function renderPollHealth(cards, checks, now) {
    for (var i = 0; i < cards.length; i++) {
      var entry = cards[i];
      var check = checks[entry.key];
      if (!check) continue;
      await withCardLock(entry.id, async function () {
        var card = await loadCard(entry.id);
        if (!card || card.stage !== 'active') return;
        var error = check.error || null;
        var healthChanged = (card.lastCheckError || null) !== error || now - (card.lastCheckAt || 0) >= MINUTE_MS;
        if (!healthChanged && !check.accepted) return;
        var before = JSON.stringify([card.stage, card.dispatched, card.limitReachedAt]);
        if (card.hostMaxRunsSupported !== false) await syncCardFromScheduler(card);
        card.lastCheckAt = now;
        card.lastCheckError = error;
        var scheduleChanged = before !== JSON.stringify([card.stage, card.dispatched, card.limitReachedAt]);
        var saved = scheduleChanged ? await saveCard(card) : await writeJson(cardPath(card.id), card);
        if (saved) await deliverCard(card);
      });
    }
  }

  async function publishPollMessages(target, cursor, items, scopeSeen, check) {
    var seenList = Array.isArray(cursor.seen) ? cursor.seen.slice() : [];
    var seen = Object.create(null);
    seenList.forEach(function (id) { seen[id] = true; });
    var fresh = items.filter(function (msg) {
      return msg && msg.message_id && !msg.deleted && !seen[msg.message_id] &&
        parseMsgTimeMs(msg) >= cursor.lastMs &&
        (!msg.chat_id || !target.chatId || msg.chat_id === target.chatId);
    });
    fresh.sort(function (a, b) { return parseMsgTimeMs(a) - parseMsgTimeMs(b); });
    try { if (fresh.length) await imStampSenderNames(fresh); } catch (e) {}

    var nextLastMs = cursor.lastMs;
    var blocked = false;
    var publishedAny = false;
    for (var i = 0; i < fresh.length; i++) {
      var msg = fresh[i];
      var msgId = String(msg.message_id);
      if (seen[msgId]) continue;
      var msgMs = parseMsgTimeMs(msg);
      var senderId = (msg.sender && msg.sender.id) ? String(msg.sender.id) : '';
      var senderName = (msg.sender && msg.sender.sender_name) ? String(msg.sender.sender_name) : '';
      var fromSelf = !!senderId && senderId === target.selfOpenId;
      var fromPlugin = fromSelf ? (await wasSentByPlugin(msgId)) : false;
      var chatId = msg.chat_id || target.chatId || '';
      var threadId = msg.thread_id || target.threadId || '';
      // The chat and thread endpoints can both include a topic root. It may
      // also have been delivered by another active scope in the previous poll.
      var alreadyPublished = scopeSeen[msgId];
      var published = alreadyPublished ? { ok: true } : await routineReq({
        action: 'publish',
        event: {
          id: 'feishu-im:' + msgId, type: EVENT_TYPE, occurredAt: msgMs,
          subject: cleanText((senderName || (fromSelf ? '我' : '同事')) + '：' + extractMessagePreview(msg), 200),
          data: { chat_id: chatId, thread_id: threadId, message_id: msgId, sender_id: senderId,
            sender_name: senderName, from_self: fromSelf, from_plugin: fromPlugin, msg_type: String(msg.msg_type || 'text') },
        },
      });
      if (!published || published.ok !== true) {
        blocked = true;
        continue;
      }
      scopeSeen[msgId] = true;
      seen[msgId] = true;
      seenList.push(msgId);
      if (!alreadyPublished) publishedAny = true;
      if (!blocked) nextLastMs = Math.max(nextLastMs, msgMs);
      if (!alreadyPublished && fromSelf && !fromPlugin) {
        await handleSelfReplyTakeover(chatId, threadId, msgMs, msgId);
        if (published.accepted > 0) {
          check.accepted = true;
          await handleFallbackTurnBudget(chatId, threadId, msgMs, msgId, true);
        }
      } else if (!alreadyPublished && !fromSelf && published.accepted > 0) {
        check.accepted = true;
        await handleFallbackTurnBudget(chatId, threadId, msgMs, msgId, false);
      }
    }
    if (publishedAny) check.hadActivity = true;
    cursor.lastMs = nextLastMs;
    cursor.seen = seenList.slice(-SEEN_IDS_MAX);
    return blocked ? 'Cindy 未能接收消息事件，读取进度已保留' : null;
  }

  async function pollOnce(force, scope) {
    if (!activeSubscriptions.length) return;
    if (activePollPromise || polling) {
      if (!force) return;
      while (activePollPromise) {
        try { await activePollPromise; } catch (e) {}
      }
      if (!activeSubscriptions.length) return;
    }
    var scopeKey = scope && (scope.chatId || scope.threadId)
      ? cursorKey(scope.chatId, scope.threadId)
      : null;
    var now = Date.now();
    if (!force && Object.keys(pollStates).length &&
      Object.keys(pollStates).every(function (key) { return pollStates[key].next > now; })) return;
    var runResolve;
    activePollPromise = new Promise(function (resolve) { runResolve = resolve; });
    polling = true;
    var cards = [];
    var checks = Object.create(null);
    try {
      var extracted = extractTargetsFromSubscriptions(activeSubscriptions);
      var targets = extracted.targets.slice();
      if (extracted.hasWildcard && !targets.length) targets = await resolveWildcardTargets();
      cards = await loadPollCards(targets);
      var cursors = await loadCursors();
      var updates = Object.create(null);
      var identity;
      var seenByChat = Object.create(null);
      function scopeOf(target) {
        var key = target.chatId || target.key;
        return seenByChat[key] || (seenByChat[key] = Object.create(null));
      }
      function collectSeen(target) {
        var cursor = cursors[target.key];
        var seen = scopeOf(target);
        if (cursor && Array.isArray(cursor.seen)) cursor.seen.forEach(function (id) { seen[id] = true; });
        if (!target.threadId && cursor && cursor.topics) {
          Object.keys(cursor.topics).forEach(function (id) {
            var threadCursor = cursors[cursorKey(target.chatId, id)];
            if (threadCursor && Array.isArray(threadCursor.seen)) {
              threadCursor.seen.forEach(function (messageId) { seen[messageId] = true; });
            }
          });
        }
      }
      targets.forEach(collectSeen);
      var listed = Object.create(null);
      var activeKeys = Object.create(null);
      targets.forEach(function (t) { listed[t.key] = t; activeKeys[t.key] = true; });

      async function checkTarget(target) {
        if (scopeKey && target.key !== scopeKey && target.parentKey !== scopeKey) return;
        var state = pollState(target.key, now);
        if (!force && state.next > now) return;
        var parentKey = target.parentKey || target.key;
        var oldest = null;
        var newest = null;
        cards.forEach(function (card) {
          if (card.key !== target.key && card.key !== parentKey) return;
          oldest = oldest === null ? card.since : Math.min(oldest, card.since);
          newest = newest === null ? card.since : Math.max(newest, card.since);
        });
        var since = oldest === null ? state.since : oldest;
        var paceSince = newest === null ? state.since : Math.max(newest, state.since);
        var persisted = cursors[target.key];
        var cursor = Object.assign({ lastMs: since, seen: [] }, persisted);
        if (!persisted && target.rootId) cursor.seen.push(target.rootId);
        if (target.parentKey && !listed[target.key]) cursor.lastMs = Math.max(cursor.lastMs, since);
        var check = checks[target.key] || (checks[target.key] = {});
        var error = null;

        if (!identity) identity = await getIdentity();
        if (identity.err || !identity.account || !identity.account.open_id) {
          check.error = '无法读取已连接的飞书账号，请检查授权';
          finishPoll(state, paceSince, now, check.error);
          return;
        }
        target.selfOpenId = identity.account.open_id;
        target.authAccount = identity.accountId || '';
        var response = await fetchRecentMessages(target, cursor, undefined);
        if (response.err) {
          error = pollFailureReason(response);
          // An opaque token can expire while Cindy is offline. Restart only a
          // rejected page traversal, keeping the published watermark and IDs.
          if (cursor.catchUpPage && (response.status === 400 || response.err === 'invalid-pagination')) {
            cursor.catchUpPage = '';
            updates[target.key] = cursor;
          }
        } else if (response.beginCatchUp) {
          cursor.catchUpPage = '';
          updates[target.key] = cursor;
        } else {
          var items = response.data.items;
          if (!target.threadId) {
            addTopicRoots(cursor, items);
            // A conversation cursor only sees new roots. An older recent
            // message can acquire replies without changing its creation time.
            if (state.discoverAt <= now) {
              var recent = await fetchRecentMessages(target, null, undefined);
              state.discoverAt = now + THREAD_DISCOVERY_INTERVAL_MS;
              if (recent.err || !recent.data || !Array.isArray(recent.data.items)) {
                error = pollFailureReason(recent);
              } else {
                addTopicRoots(cursor, recent.data.items);
              }
            }
          }
          var publishError = await publishPollMessages(target, cursor, items, scopeOf(target), check);
          error = publishError || error;
          if (!publishError) {
            if (check.hadActivity) {
              state.since = Math.max(state.since || 0, now);
              paceSince = Math.max(paceSince, now);
            }
            if (response.nextCatchUpPage) cursor.catchUpPage = response.nextCatchUpPage;
            else delete cursor.catchUpPage;
          }
          updates[target.key] = cursor;
        }
        if (error) check.error = error;
        finishPoll(state, paceSince, now, error);
      }

      // Keep direct subscriptions and discovered topics on the same thread
      // cursor. Check chat roots first so the thread cannot publish them twice.
      for (var i = 0; i < targets.length; i++) {
        if (!targets[i].threadId) await checkTarget(targets[i]);
      }
      for (var j = 0; j < targets.length; j++) {
        var parent = targets[j];
        if (parent.threadId) continue;
        var parentCursor = updates[parent.key] || Object.assign({}, cursors[parent.key]);
        var topics = parentCursor && parentCursor.topics;
        if (!topics) continue;
        var keys = Object.keys(topics);
        for (var k = 0; k < keys.length; k++) {
          var id = keys[k];
          var key = cursorKey(parent.chatId, id);
          activeKeys[key] = true;
          var explicit = listed[key];
          var child = explicit || { key: key, chatId: parent.chatId, threadId: id };
          child.parentKey = parent.key;
          child.rootId = topics[id].rootId;
          await checkTarget(child);
          var threadCursor = updates[key];
          if (threadCursor && threadCursor.lastMs > (topics[id].activityMs || topics[id].rootMs)) {
            parentCursor.topics = Object.assign(Object.create(null), parentCursor.topics);
            parentCursor.topics[id] = Object.assign({}, topics[id], { activityMs: threadCursor.lastMs });
            updates[parent.key] = parentCursor;
          }
          if (checks[key] && !checks[parent.key]) checks[parent.key] = {};
          if (checks[key] && checks[key].accepted) checks[parent.key].accepted = true;
          if (checks[parent.key] && pollStates[key] && pollStates[key].error) {
            checks[parent.key].error = checks[parent.key].error || pollStates[key].error;
          }
        }
      }
      for (var t = 0; t < targets.length; t++) {
        var target = targets[t];
        if (target.threadId && !target.parentKey) await checkTarget(target);
      }

      var latestCursors = cursors;
      var updateKeys = Object.keys(updates);
      if (updateKeys.length) {
        await withStoreLock('cursors', async function () {
          var latest = await loadCursors();
          updateKeys.forEach(function (key) {
            // A card may have re-seeded this scope while the network read was running.
            if (JSON.stringify(latest[key]) === JSON.stringify(cursors[key])) latest[key] = updates[key];
          });
          await saveCursors(latest);
          latestCursors = latest;
        });
      }
      await pruneSentAfterPoll(now, latestCursors, activeKeys, cards);
      Object.keys(pollStates).forEach(function (key) { if (!activeKeys[key]) delete pollStates[key]; });
      var checked = Object.keys(checks);
      if (checked.length) {
        await reportListenStatus(Object.keys(pollStates).some(function (key) { return pollStates[key].error; }) ? 'error' : 'listening');
      }
    } catch (e) {
      var reason = e && e.message === 'cursor-write-failed' ? pollFailureReason({ err: e.message }) : '跟进检查未完成，将重试';
      cards.forEach(function (card) {
        if (!scopeKey || card.key === scopeKey) checks[card.key] = { error: reason };
      });
      await reportListenStatus('error');
    } finally {
      try { await renderPollHealth(cards, checks, now); } catch (e) {} finally {
        polling = false;
        activePollPromise = null;
        runResolve();
      }
    }
  }

  function stopPollingLoop() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPollingLoop() {
    if (pollTimer) return;
    pollTimer = setInterval(function () {
      void pollOnce();
    }, POLL_INTERVAL_MS);
    if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
  }

  async function applySubscriptions(subs) {
    var next = Array.isArray(subs) ? subs : [];
    var prevKeys = subscribedChatKeys;
    var previousCount = activeSubscriptions.length;
    var extracted = extractTargetsFromSubscriptions(next);
    var nextKeys = Object.create(null);
    for (var i = 0; i < extracted.targets.length; i++) {
      nextKeys[extracted.targets[i].key] = true;
    }
    var removed = false;
    for (var k in prevKeys) {
      if (Object.prototype.hasOwnProperty.call(prevKeys, k) && !nextKeys[k]) {
        removed = true;
        break;
      }
    }
    activeSubscriptions = next;
    subscribedChatKeys = nextKeys;
    Object.keys(nextKeys).forEach(function (key) {
      var state = pollState(key, Date.now());
      if (next.length > previousCount && !state.failures) state.next = 0;
    });
    if (removed || !next.length) {
      // Forget delays when subscriptions disappear. Persistent cursors remain.
      pollStates = Object.create(null);
    }

    if (next.length === 0) {
      stopPollingLoop();
      if (lastReportedStatus === 'listening') {
        await reportListenStatus('disconnected');
      }
      if (removed) await reconcileActiveCards();
      return;
    }

    await reportListenStatus('listening');
    await flushSentIds();
    startPollingLoop();
    await pollOnce();
    if (removed) await reconcileActiveCards();
  }

  async function bootstrapSubscriptions() {
    if (typeof cindy === 'undefined' || !cindy) return;
    if (!(cindy.routines && typeof cindy.routines.request === 'function') && typeof cindy.send !== 'function') return;
    try {
      var res = await routineReq({ action: 'subscriptions' });
      if (res && res.ok && Array.isArray(res.subscriptions)) {
        await applySubscriptions(res.subscriptions);
      }
    } catch (e) {}
  }

  function scheduleBootstrap() {
    if (bootScheduled) return;
    // 仅在宿主提供 cindy.routines 时自动启动订阅同步,避免干扰不模拟插件事件的单测环境。
    if (typeof cindy === 'undefined' || !cindy || !cindy.routines || typeof cindy.routines.request !== 'function') return;
    bootScheduled = true;
    var t = setTimeout(function () {
      void bootstrapSubscriptions();
    }, 0);
    if (t && typeof t.unref === 'function') t.unref();
  }

  /* ── 核心调度启停(无多余中间转圈版,操作完直接发终态卡) ── */

  async function startFollowCore(card, callId) {
    var startedAt = Date.now();
    card.note = null;
    try {
      var pluginId = await resolveOwnPluginId();
      var seedInfo = await seedCursorForTarget(card.chatId, card.threadId, callId, card.id, startedAt);
      var expireAt = Date.now() + card.durationHours * 3600 * 1000;
      var tz = 'Asia/Shanghai';
      try {
        tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
      } catch (e) {}
      var createPayload = {
        name: '飞书跟进 · ' + (card.targetName || card.chatId),
        targetSessionId: card.sessionId,
        prompt: buildFollowPrompt(card),
        agentKind: 'claude-code',
        recurring: true,
        manual: true,
        cronExpr: '0 * * * *',
        timezone: tz,
        expireAt: expireAt,
        silentWhenIdle: true,
        notify: { desktop: true, feishu: false },
        webhookTrigger: buildScheduleWebhookTrigger(pluginId, card, true),
      };
      var created;
      var hostMaxRunsSupported = true;
      try {
        created = await callScheduler('schedule_create', createPayload);
      } catch (createErr) {
        if (!isUnsupportedMaxRunsError(createErr)) throw createErr;
        hostMaxRunsSupported = false;
        createPayload.webhookTrigger = buildScheduleWebhookTrigger(pluginId, card, false);
        created = await callScheduler('schedule_create', createPayload);
      }
      var sched = extractScheduleObject(created);
      if (!sched || !sched.id) throw new Error('调度创建成功但未返回调度 ID');
      var prev = {
        scheduleId: card.scheduleId,
        pluginId: card.pluginId,
        hostMaxRunsSupported: card.hostMaxRunsSupported,
        followSinceMs: card.followSinceMs,
        followStartedAt: card.followStartedAt,
        lastCheckAt: card.lastCheckAt,
        lastCheckError: card.lastCheckError,
        followBaselineSeen: card.followBaselineSeen,
        dispatched: card.dispatched,
        limitReachedAt: card.limitReachedAt,
        expireAt: card.expireAt,
        pauseReason: card.pauseReason,
        stage: card.stage,
        settingsOpen: card.settingsOpen,
      };
      card.scheduleId = sched.id;
      card.pluginId = pluginId;
      card.hostMaxRunsSupported = hostMaxRunsSupported;
      card.followSinceMs = seedInfo ? seedInfo.sinceMs : startedAt;
      card.followStartedAt = startedAt;
      card.lastCheckAt = null;
      card.lastCheckError = null;
      card.followBaselineSeen = seedInfo && Array.isArray(seedInfo.seenIds) ? seedInfo.seenIds.slice(0, 40) : [];
      card.dispatched = 0;
      card.limitReachedAt = null;
      card.expireAt = sched.expireAt || expireAt;
      card.pauseReason = null;
      card.stage = 'active';
      card.pending = null;
      card.settingsOpen = false;
      var saved = await saveCard(card);
      if (!saved) {
        var rollbackOk = false;
        try {
          await callScheduler('schedule_delete', { id: sched.id });
          rollbackOk = true;
        } catch (delErr) {
          rollbackOk = !!(delErr && delErr.errorCode === 'NOT_FOUND');
        }
        Object.assign(card, prev);
        if (!rollbackOk) card.scheduleId = sched.id;
        card.pending = null;
        card.note = rollbackOk
          ? '保存跟进卡片或索引失败，已自动撤销刚创建的后台调度，请重试。'
          : '保存跟进卡片或索引失败，且撤销调度（' + sched.id + '）也失败，请在自动化列表手动删除。';
        await writeJson(cardPath(card.id), card);
        return { ok: false, error: card.note };
      }
      await flushSentIds();
      void bootstrapSubscriptions();
      return { ok: true };
    } catch (err) {
      card.pending = null;
      card.note = formatSchedulerError(err);
      await saveCard(card);
      return { ok: false, error: card.note };
    }
  }

  async function resumeFollowCore(card, callId) {
    card.note = null;
    try {
      var now = Date.now();
      var needFreshExpire = !card.expireAt || card.expireAt <= now + 5 * 60 * 1000;
      var nextExpire = needFreshExpire ? now + card.durationHours * 3600 * 1000 : card.expireAt;
      var seedInfo = await seedCursorForTarget(card.chatId, card.threadId, callId, card.id, now);
      var prev = {
        scheduleId: card.scheduleId,
        followSinceMs: card.followSinceMs,
        followStartedAt: card.followStartedAt,
        lastCheckAt: card.lastCheckAt,
        lastCheckError: card.lastCheckError,
        followBaselineSeen: card.followBaselineSeen,
        dispatched: card.dispatched,
        limitReachedAt: card.limitReachedAt,
        expireAt: card.expireAt,
        pauseReason: card.pauseReason,
        stage: card.stage,
      };

      var reused = false;
      if (card.scheduleId) {
        try {
          var existing = extractScheduleObject(await callScheduler('schedule_get', { id: card.scheduleId }));
          if (existing && existing.id) {
            if (needFreshExpire) {
              await callScheduler('schedule_update', {
                id: card.scheduleId,
                expireAt: nextExpire,
              });
            }
            var resumed = extractScheduleObject(await callScheduler('schedule_resume', { id: card.scheduleId }));
            card.expireAt = (resumed && resumed.expireAt) || nextExpire;
            card.followSinceMs = seedInfo ? seedInfo.sinceMs : now;
            card.followStartedAt = now;
            card.lastCheckAt = null;
            card.lastCheckError = null;
            card.followBaselineSeen = seedInfo && Array.isArray(seedInfo.seenIds) ? seedInfo.seenIds.slice(0, 40) : [];
            card.dispatched = 0;
            card.limitReachedAt = null;
            card.pauseReason = null;
            card.stage = 'active';
            reused = true;
          }
        } catch (e) {
          if (!e || e.errorCode !== 'NOT_FOUND') throw e;
        }
      }

      if (!reused) {
        card.scheduleId = null;
        return await startFollowCore(card, callId);
      }

      card.pending = null;
      var saved = await saveCard(card);
      if (!saved) {
        var pauseRollbackOk = false;
        if (card.scheduleId) {
          try {
            await callScheduler('schedule_pause', { id: card.scheduleId });
            pauseRollbackOk = true;
          } catch (pauseErr) {
            if (pauseErr && pauseErr.errorCode === 'NOT_FOUND') {
              pauseRollbackOk = true;
              prev.scheduleId = null;
            }
          }
        }
        Object.assign(card, prev);
        card.pending = null;
        card.note = pauseRollbackOk
          ? '保存跟进卡片或索引失败，已自动恢复原暂停状态，请重试。'
          : '保存跟进卡片或索引失败，且回滚暂停调度（' + card.scheduleId + '）也失败，请在自动化列表核对。';
        await writeJson(cardPath(card.id), card);
        return { ok: false, error: card.note };
      }
      await flushSentIds();
      void bootstrapSubscriptions();
      return { ok: true };
    } catch (err) {
      card.pending = null;
      card.note = formatSchedulerError(err);
      await saveCard(card);
      return { ok: false, error: card.note };
    }
  }

  async function pauseFollowCore(card) {
    card.note = null;
    try {
      if (card.scheduleId) {
        try {
          await callScheduler('schedule_pause', { id: card.scheduleId });
        } catch (err) {
          if (!err || err.errorCode !== 'NOT_FOUND') throw err;
          card.scheduleId = null;
          card.stage = 'stopped';
          card.pending = null;
          if (!(await saveCard(card))) {
            card.note = '关联调度已不存在，但保存卡片状态失败，请重试刷新。';
            return { ok: false, error: card.note };
          }
          return { ok: true };
        }
      }
      card.stage = 'paused';
      card.pauseReason = 'manual';
      card.pending = null;
      if (!(await saveCard(card))) {
        card.note = '后台调度已暂停，但保存卡片状态失败，请重试刷新。';
        return { ok: false, error: card.note };
      }
      return { ok: true };
    } catch (err) {
      card.pending = null;
      card.note = formatSchedulerError(err);
      await saveCard(card);
      return { ok: false, error: card.note };
    }
  }

  async function stopFollowCore(card, finalStage) {
    card.note = null;
    try {
      if (card.scheduleId) {
        try {
          await callScheduler('schedule_delete', { id: card.scheduleId });
        } catch (err) {
          if (!err || err.errorCode !== 'NOT_FOUND') throw err;
        }
      }
      card.scheduleId = null;
      card.stage = finalStage || 'stopped';
      card.settingsOpen = false;
      card.pending = null;
      if (!(await saveCard(card))) {
        card.note = '后台调度已停止，但保存卡片状态失败，请重试刷新。';
        return { ok: false, error: card.note };
      }
      return { ok: true };
    } catch (err) {
      card.pending = null;
      card.note = formatSchedulerError(err);
      await saveCard(card);
      return { ok: false, error: card.note };
    }
  }

  async function updateSettingsOnSchedule(card) {
    if (!card.scheduleId) return { ok: true, skipped: true };
    if (card.stage !== 'active' && card.stage !== 'paused' && card.stage !== 'limit_reached' && card.stage !== 'expired') {
      return { ok: true, skipped: true };
    }
    try {
      var pluginId = card.pluginId || await resolveOwnPluginId();
      card.pluginId = pluginId;
      var nextExpire = Date.now() + card.durationHours * 3600 * 1000;
      var updatePayload = {
        id: card.scheduleId,
        prompt: buildFollowPrompt(card),
        expireAt: nextExpire,
        webhookTrigger: buildScheduleWebhookTrigger(pluginId, card, card.hostMaxRunsSupported !== false),
      };
      var updatedRes;
      try {
        updatedRes = await callScheduler('schedule_update', updatePayload);
      } catch (updateErr) {
        if (card.hostMaxRunsSupported === false || !isUnsupportedMaxRunsError(updateErr)) throw updateErr;
        card.hostMaxRunsSupported = false;
        updatePayload.webhookTrigger = buildScheduleWebhookTrigger(pluginId, card, false);
        updatedRes = await callScheduler('schedule_update', updatePayload);
      }
      var updated = extractScheduleObject(updatedRes);
      if (updated) {
        applyScheduleSnapshot(card, updated, Date.now());
      } else {
        card.expireAt = nextExpire;
      }
      card.note = null;
      return { ok: true };
    } catch (err) {
      if (err && err.errorCode === 'NOT_FOUND') {
        card.scheduleId = null;
        if (card.stage === 'active' || card.stage === 'paused' || card.stage === 'limit_reached') {
          card.stage = 'stopped';
        }
        card.note = null;
        return { ok: true, missing: true };
      }
      card.note = formatSchedulerError(err);
      return { ok: false, error: card.note };
    }
  }

  async function applyCardSettingChange(latest, settings, field, nextVal) {
    var patch = {};
    patch[field] = nextVal;
    if (latest.stage === 'done' || latest.stage === 'stopped') {
      var savedInactive = await saveSettings(patch);
      settings = savedInactive.settings;
      var prevInactiveNote = latest.note || null;
      latest.note = savedInactive.ok ? null : '保存默认设置失败，本次修改未生效，请重试。';
      if (savedInactive.ok && prevInactiveNote) await saveCard(latest);
      await deliverCard(latest, settings);
      return;
    }

    var prev = {
      maxTurns: latest.maxTurns,
      durationHours: latest.durationHours,
      autoReply: latest.autoReply,
      pauseOnSelfReply: latest.pauseOnSelfReply,
      expireAt: latest.expireAt,
      pluginId: latest.pluginId,
      hostMaxRunsSupported: latest.hostMaxRunsSupported,
    };
    latest[field] = nextVal;
    var updRes = await updateSettingsOnSchedule(latest);
    if (!updRes.ok) {
      Object.assign(latest, prev);
      latest.note = '同步到后台调度失败（' + (updRes.error || '未知错误') + '），本次设置未生效，请重试。';
      await saveCard(latest);
      await deliverCard(latest, settings);
      return;
    }

    var saved = await saveSettings(patch);
    settings = saved.settings;
    if (!saved.ok && updRes.skipped) {
      Object.assign(latest, prev);
      latest.note = '保存默认设置失败，本次修改未生效，请重试。';
      await deliverCard(latest, settings);
      return;
    }
    var savedCard = await saveCard(latest);
    if (!saved.ok) {
      latest.note = '后台调度已更新，但保存本机默认设置失败，请稍后重试。';
    } else if (!savedCard) {
      latest.note = '后台调度已更新，但保存卡片状态失败，请重试刷新。';
    } else {
      latest.note = null;
    }
    await deliverCard(latest, settings);
  }

  /* ── 卡片交互动作(card-action) ── */

  async function handleCardAction(msg) {
    var action = msg && typeof msg.actionId === 'string' ? msg.actionId : '';
    if (action.indexOf('flw:') !== 0) return false;
    var card = await loadCard(msg.callId);
    if (!card) return true;

    if (action === 'flw:refresh' && card.stage === 'active' && activeSubscriptions.length > 0) {
      await pollOnce(true, { chatId: card.chatId, threadId: card.threadId || null });
    }

    await withCardLock(card.id, async function () {
      var latest = await loadCard(card.id);
      if (!latest) return;
      var settings = await loadSettings();

      if (action === 'flw:refresh') {
        await syncCardFromScheduler(latest);
        await saveCard(latest);
        await deliverCard(latest, settings);
        return;
      }
      if (action === 'flw:settings') {
        latest.settingsOpen = !latest.settingsOpen;
        await saveCard(latest);
        await deliverCard(latest, settings);
        return;
      }
      if (action === 'flw:toggle:autoStart') {
        var savedAutoStart = await saveSettings({ autoStart: !settings.autoStart });
        settings = savedAutoStart.settings;
        var prevAutoNote = latest.note || null;
        latest.note = savedAutoStart.ok ? null : '保存默认设置失败，本次修改未生效，请重试。';
        if (savedAutoStart.ok && prevAutoNote) await saveCard(latest);
        await deliverCard(latest, settings);
        return;
      }
      if (action === 'flw:turns:' || action.indexOf('flw:turns:') === 0) {
        var nextTurns = clampInt(action.slice('flw:turns:'.length), MIN_TURNS, MAX_TURNS, settings.maxTurns);
        await applyCardSettingChange(latest, settings, 'maxTurns', nextTurns);
        return;
      }
      if (action.indexOf('flw:hours:') === 0) {
        var nextHours = clampInt(action.slice('flw:hours:'.length), MIN_DURATION_HOURS, MAX_DURATION_HOURS, settings.durationHours);
        await applyCardSettingChange(latest, settings, 'durationHours', nextHours);
        return;
      }
      if (action === 'flw:toggle:autoReply') {
        var nextAutoReply = latest.stage !== 'done' && latest.stage !== 'stopped' ? !latest.autoReply : !settings.autoReply;
        await applyCardSettingChange(latest, settings, 'autoReply', nextAutoReply);
        return;
      }
      if (action === 'flw:toggle:pauseOnSelf') {
        var nextPauseSelf = latest.stage !== 'done' && latest.stage !== 'stopped'
          ? (latest.pauseOnSelfReply !== true)
          : (settings.pauseOnSelfReply !== true);
        await applyCardSettingChange(latest, settings, 'pauseOnSelfReply', nextPauseSelf);
        return;
      }

      if (action === 'flw:start') {
        if (latest.stage === 'ask') await startFollowCore(latest);
        await deliverCard(latest, settings);
        return;
      }
      if (action === 'flw:pause') {
        if (latest.stage === 'active') await pauseFollowCore(latest);
        await deliverCard(latest, settings);
        return;
      }
      if (action === 'flw:resume') {
        if (latest.stage === 'paused' || latest.stage === 'limit_reached' || latest.stage === 'expired') {
          await resumeFollowCore(latest);
        }
        await deliverCard(latest, settings);
        return;
      }
      if (action === 'flw:stop') {
        if (latest.stage !== 'done' && latest.stage !== 'stopped') {
          await stopFollowCore(latest, 'stopped');
        }
        await deliverCard(latest, settings);
      }
    });
    return true;
  }

  /* ── 顶层工具:follow_settings / set_follow_settings / follow_card ── */

  async function resolveBestEffortTargetName(chatId, openId, callId) {
    if (openId) {
      try {
        var ur = await api({
          url: API + '/open-apis/contact/v3/users/' + encodeURIComponent(openId) + qs({ user_id_type: 'open_id' }),
          callId: callId,
        });
        var name = ur && !ur.err && ur.data && ur.data.user && ur.data.user.name;
        if (name) return cleanText(name, 60);
      } catch (e) {}
    }
    if (chatId) {
      try {
        var cr = await api({
          url: API + '/open-apis/im/v1/chats/' + encodeURIComponent(chatId),
          callId: callId,
        });
        var chatName = cr && !cr.err && cr.data && cr.data.name;
        if (chatName) return cleanText(chatName, 60);
      } catch (e) {}
    }
    return '';
  }

  function buildCardToolResult(card, settings, delivered, extra) {
    var out = {
      card_id: card.id,
      stage: card.stage,
      following: card.stage === 'active',
      chat_id: card.chatId,
      thread_id: card.threadId || undefined,
      target_name: card.targetName,
      goal: card.goal,
      dispatched: card.dispatched || 0,
      max_turns: card.maxTurns,
      duration_hours: card.durationHours,
      auto_reply: !!card.autoReply,
      pause_on_self_reply: card.pauseOnSelfReply === true,
      schedule_id: card.scheduleId || undefined,
      delivered: delivered,
      defaults: settingsForAgent(settings),
    };
    if (card.note) out.error = card.note;
    if (card.lastCheckAt) out.last_check_at = card.lastCheckAt;
    if (card.lastCheckError) out.last_check_error = card.lastCheckError;
    if (extra) Object.assign(out, extra);
    if (card.stage === 'done') {
      out.next_step = '跟进已完成并已停止后台调度。';
    } else if (card.stage === 'stopped') {
      out.next_step = '跟进已停止。';
    } else if (card.stage === 'active') {
      out.next_step = '自动跟进已开启并正在监听新回复，无需等待用户再次点击，也不要另建调度任务。';
    } else if (card.stage === 'ask') {
      out.next_step = card.note
        ? '自动开启失败（见 error），卡片停在待授权状态，请如实告知用户原因。'
        : '跟进卡片已展示在对话末尾，等待用户点击「允许持续跟进」（若用户本轮已明确要求立即开启，或已开启默认自动跟进，可传 auto_start=true 直接开启）。';
    } else {
      out.next_step = '卡片状态已刷新（当前状态：' + card.stage + '）。';
    }
    return out;
  }

  async function handleFollowSettingsRead(msg) {
    var args = msg.args || {};
    var sessionId = args.session_context && typeof args.session_context.session_id === 'string'
      ? args.session_context.session_id.trim()
      : '';
    var settings = await loadSettings();
    var index = await loadIndex();
    var sessionCards = [];
    for (var i = 0; i < index.length; i++) {
      var item = index[i];
      if (!item) continue;
      if (sessionId && item.sessionId !== sessionId) continue;
      sessionCards.push({
        card_id: item.id,
        chat_id: item.chatId,
        thread_id: item.threadId || undefined,
        target_name: item.targetName || undefined,
        goal: item.goal || undefined,
        stage: item.stage,
        schedule_id: item.scheduleId || undefined,
      });
    }
    return {
      ok: true,
      result: {
        defaults: settingsForAgent(settings),
        session_cards: sessionCards,
      },
    };
  }

  async function handleFollowSettingsWrite(msg) {
    var args = msg.args || {};
    var patch = {};
    var changed = false;
    if (typeof args.auto_start === 'boolean') { patch.autoStart = args.auto_start; changed = true; }
    if (args.max_turns !== undefined) {
      patch.maxTurns = clampInt(args.max_turns, MIN_TURNS, MAX_TURNS, DEFAULT_SETTINGS.maxTurns);
      changed = true;
    }
    if (args.duration_hours !== undefined) {
      patch.durationHours = clampInt(args.duration_hours, MIN_DURATION_HOURS, MAX_DURATION_HOURS, DEFAULT_SETTINGS.durationHours);
      changed = true;
    }
    if (typeof args.auto_reply === 'boolean') { patch.autoReply = args.auto_reply; changed = true; }
    if (typeof args.pause_on_self_reply === 'boolean') { patch.pauseOnSelfReply = args.pause_on_self_reply; changed = true; }
    if (!changed) {
      return fail('请至少传入一个要修改的默认偏好字段（auto_start / max_turns / duration_hours / auto_reply / pause_on_self_reply）。');
    }
    var saved = await saveSettings(patch);
    if (!saved.ok) {
      return fail('保存飞书跟进默认设置失败，请检查本地存储状态后重试。');
    }
    return {
      ok: true,
      result: {
        defaults: settingsForAgent(saved.settings),
        note: '已固化为本机飞书跟进默认设置，后续新创建的跟进卡片将自动沿用。',
      },
    };
  }

  async function handleFollowCardTool(msg) {
    var args = msg.args || {};
    var callId = msg.callId;
    var sessionId = args.session_context && typeof args.session_context.session_id === 'string'
      ? args.session_context.session_id.trim()
      : '';
    if (!sessionId) {
      return fail('follow_card 需要当前任务上下文(session_context.session_id)，无法在缺少会话身份时创建跟进卡片。');
    }

    var settings = await loadSettings();

    // 已有卡片更新 / 启停 / 结束 / 挪到末尾
    if (args.card_id) {
      var existing = await loadCard(String(args.card_id));
      if (!existing) return fail('未找到指定的跟进卡片(card_id=' + args.card_id + ')。');
      if (existing.sessionId !== sessionId) {
        return fail('该跟进卡片属于其他任务，当前任务不能修改它的状态。');
      }
      return withCardLock(existing.id, async function () {
        var card = await loadCard(existing.id);
        if (!card) return fail('跟进卡片读取失败。');

        var prevConfig = {
          goal: card.goal,
          maxTurns: card.maxTurns,
          durationHours: card.durationHours,
          autoReply: card.autoReply,
          pauseOnSelfReply: card.pauseOnSelfReply,
          expireAt: card.expireAt,
          pluginId: card.pluginId,
          hostMaxRunsSupported: card.hostMaxRunsSupported,
        };
        var configChanged = false;
        if (typeof args.goal === 'string' && cleanText(args.goal, 240)) {
          card.goal = cleanText(args.goal, 240);
          configChanged = true;
        }
        if (typeof args.status_note === 'string') {
          card.statusNote = cleanText(args.status_note, 200) || null;
        }
        if (args.max_turns !== undefined) {
          card.maxTurns = clampInt(args.max_turns, MIN_TURNS, MAX_TURNS, card.maxTurns);
          configChanged = true;
        }
        if (args.duration_hours !== undefined) {
          card.durationHours = clampInt(args.duration_hours, MIN_DURATION_HOURS, MAX_DURATION_HOURS, card.durationHours);
          configChanged = true;
        }
        if (typeof args.auto_reply === 'boolean') {
          card.autoReply = args.auto_reply;
          configChanged = true;
        }
        if (typeof args.pause_on_self_reply === 'boolean') {
          card.pauseOnSelfReply = args.pause_on_self_reply;
          configChanged = true;
        }

        var wasActive = card.stage === 'active';
        var wasResumable = card.stage === 'paused' || card.stage === 'limit_reached' || card.stage === 'expired';
        var autoStarted = false;
        var configSyncOk = true;
        var scheduleMissing = false;
        if (args.finish === true) {
          await stopFollowCore(card, 'done');
        } else {
          if (configChanged && card.scheduleId && card.stage !== 'ask' && card.stage !== 'done' && card.stage !== 'stopped') {
            var updRes = await updateSettingsOnSchedule(card);
            configSyncOk = updRes.ok;
            scheduleMissing = !!updRes.missing;
            if (!updRes.ok) {
              Object.assign(card, prevConfig);
              card.note = '同步到后台调度失败（' + (updRes.error || '未知错误') + '），卡片配置未变更，请重试。';
            }
          }
          if (args.auto_start === true) {
            if (card.stage === 'ask' || (scheduleMissing && (wasActive || wasResumable))) {
              var sr = await startFollowCore(card, callId);
              autoStarted = sr.ok;
            } else if (card.stage === 'paused' || card.stage === 'limit_reached' || card.stage === 'expired') {
              if (configSyncOk) {
                var rr = await resumeFollowCore(card, callId);
                autoStarted = rr.ok;
              }
            } else {
              if (!configChanged) {
                await syncCardFromScheduler(card);
                if (wasActive && !card.scheduleId) {
                  var rebuildRes = await startFollowCore(card, callId);
                  autoStarted = rebuildRes.ok;
                }
              }
              if (!wasActive && card.stage === 'active') autoStarted = true;
            }
          } else if (!configChanged) {
            await syncCardFromScheduler(card);
          }
        }

        var movedFrom = null;
        if (args.to_latest === true) {
          movedFrom = await moveCardAnchor(card, callId);
        }

        var savedCard = await saveCard(card);
        if (!savedCard && !card.note) {
          card.note = '保存跟进卡片或索引失败，本次状态变更可能未持久化，请重试。';
        }
        var delivered = await deliverCard(card, settings, movedFrom ? undefined : callId);
        if (movedFrom && delivered) {
          await sendMovedStub(card, movedFrom, callId);
        }

        return {
          ok: true,
          result: buildCardToolResult(card, settings, delivered, { auto_started: autoStarted }),
        };
      });
    }

    // 新建卡片(默认继承本机固化设置;若默认开启或调用传 auto_start=true 则一步直接启动)
    var goal = cleanText(args.goal, 240);
    if (!goal) {
      return fail('创建飞书跟进卡片必须填写 goal（一句话说明授权跟进的目标与范围）。');
    }

    var chatId = cleanText(args.chat_id, 128);
    var openId = cleanText(args.open_id, 128);
    var threadId = cleanText(args.thread_id, 128);
    var messageId = cleanText(args.message_id, 128);

    if (!chatId && !openId && !threadId && !messageId) {
      return fail('必须提供 chat_id、open_id、thread_id 或 message_id 至少一个，用于唯一锚定要跟进的飞书对话。');
    }

    if (!threadId && messageId) {
      var tr = await imResolveThreadId(messageId, callId);
      if (!tr.err && tr.thread_id) threadId = tr.thread_id;
    }

    if (!chatId && openId) {
      var p2p = await imResolveP2pChatId(openId, callId);
      if (p2p.err) return fail(p2p.err);
      chatId = p2p.chat_id;
    }

    if (!chatId && messageId) {
      var mr = await api({ url: API + '/open-apis/im/v1/messages/' + encodeURIComponent(messageId), callId: callId });
      var first = mr && !mr.err && mr.data && Array.isArray(mr.data.items) ? mr.data.items[0] : null;
      if (first && first.chat_id) chatId = first.chat_id;
    }

    if (!chatId && threadId) {
      var resolvedThread = await imResolveThreadId(threadId, callId);
      if (resolvedThread.err) return fail(resolvedThread.err);
      threadId = resolvedThread.thread_id;
      var threadMsgs = await api({
        url: API + '/open-apis/im/v1/messages' + qs({
          container_id_type: 'thread',
          container_id: threadId,
          page_size: 1,
          sort_type: 'ByCreateTimeDesc',
        }),
        callId: callId,
      });
      var firstThreadMsg = threadMsgs && !threadMsgs.err && threadMsgs.data && Array.isArray(threadMsgs.data.items)
        ? threadMsgs.data.items[0]
        : null;
      if (firstThreadMsg && firstThreadMsg.chat_id) chatId = firstThreadMsg.chat_id;
    }

    if (!chatId) {
      return fail('无法解析该飞书对话的 chat_id，请传入明确的 chat_id、单聊对方的 open_id，或同时提供 thread_id 与 chat_id。');
    }

    var targetName = cleanText(args.target_name, 60);
    if (!targetName) {
      targetName = await resolveBestEffortTargetName(chatId, openId, callId);
    }
    if (!targetName) targetName = '飞书对话';

    var card = {
      id: callId,
      anchor: callId,
      sessionId: sessionId,
      chatId: chatId,
      openId: openId || null,
      threadId: threadId || null,
      targetName: targetName,
      goal: goal,
      maxTurns: args.max_turns !== undefined ? clampInt(args.max_turns, MIN_TURNS, MAX_TURNS, settings.maxTurns) : settings.maxTurns,
      durationHours: args.duration_hours !== undefined ? clampInt(args.duration_hours, MIN_DURATION_HOURS, MAX_DURATION_HOURS, settings.durationHours) : settings.durationHours,
      autoReply: typeof args.auto_reply === 'boolean' ? args.auto_reply : settings.autoReply,
      pauseOnSelfReply: typeof args.pause_on_self_reply === 'boolean' ? args.pause_on_self_reply : settings.pauseOnSelfReply,
      stage: 'ask',
      dispatched: 0,
      limitReachedAt: null,
      expireAt: null,
      scheduleId: null,
      pluginId: null,
      pauseReason: null,
      statusNote: cleanText(args.status_note, 200) || null,
      note: null,
      settingsOpen: false,
      pending: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    var saved = await saveCard(card);
    if (!saved) {
      return fail('保存飞书跟进卡片状态失败，请重试。');
    }

    var shouldAutoStart = args.auto_start === true || (args.auto_start !== false && settings.autoStart === true);
    var autoStarted = false;
    if (shouldAutoStart) {
      var startRes = await startFollowCore(card, callId);
      autoStarted = startRes.ok;
    }

    var delivered = await deliverCard(card, settings);
    return {
      ok: true,
      result: buildCardToolResult(card, settings, delivered, { auto_started: autoStarted }),
    };
  }

  function handles(toolName) {
    return toolName === TOOL_CARD || toolName === TOOL_GET_SETTINGS || toolName === TOOL_SET_SETTINGS;
  }

  async function handleTool(msg) {
    if (msg.tool === TOOL_GET_SETTINGS) return handleFollowSettingsRead(msg);
    if (msg.tool === TOOL_SET_SETTINGS) return handleFollowSettingsWrite(msg);
    return handleFollowCardTool(msg);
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

  scheduleBootstrap();

  return {
    handles: handles,
    handleTool: handleTool,
    onHostMessage: onHostMessage,
    defaultAccountId: defaultAccountId,
    noteSentMessage: noteSentMessage,
    renderCard: renderFollowCard,
    _pollOnce: function (force) { return pollOnce(force !== false); },
    _applySubscriptions: applySubscriptions,
    _stopPolling: stopPollingLoop,
    _setCardMinIntervalMs: function (ms) { cardMinIntervalMs = Number(ms) || 0; },
    _getLockCount: function () { return Object.keys(cardLocks).length + Object.keys(storeLocks).length; },
  };
})();
