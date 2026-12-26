'use strict';

const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { createRemoteBridges, bridgeAvailable } = require('./remote-bridge.cjs');
const { createRemoteWatch } = require('./remote-watch.cjs');
const readline = require('node:readline');
const { defaultSocketPath, socketEndpoint } = require('./socket-path.cjs');
const { createRemoteCli, MachineError } = require('./remote-cli.cjs');

const DEFAULT_TIMEOUT_MS = 120000;
// Herdr 自己的等待（参数里的 timeout_ms）先到点并返回 timeout；worker 的 socket
// 计时要比它晚一截，否则同一时刻超时会抢先把错误定成「结果未知」。
const WORKER_TIMEOUT_MARGIN_MS = 15000;
const WORKER_TIMEOUT_MAX_MS = 120000;

function socketPath() {
  return defaultSocketPath();
}

function reply(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

function notify(method, params) {
  reply({ jsonrpc: '2.0', method: method, params: params });
}

// Herdr 没起来、socket 不存在或没权限：换成带错误码的可行动描述，
// 主进程再按宿主语言给出提示，而不是把 ENOENT 这种底层消息直接丢给用户。
function describeConnectionError(error) {
  const code = error && error.code;
  const path = socketPath();
  if (code === 'ENOENT' || code === 'ECONNREFUSED') {
    const wrapped = new Error('HERDR_NOT_RUNNING: 找不到或连不上 Herdr 的 socket（' + path + '）。');
    wrapped.code = 'HERDR_NOT_RUNNING';
    return wrapped;
  }
  if (code === 'EACCES' || code === 'EPERM') {
    const wrapped = new Error('HERDR_SOCKET_DENIED: 没有权限访问 Herdr 的 socket（' + path + '）。');
    wrapped.code = 'HERDR_SOCKET_DENIED';
    return wrapped;
  }
  return error;
}

function fail(id, code, message) {
  reply({ jsonrpc: '2.0', id: id, error: { code: code, message: message } });
}

// 写操作「已发出但结果未知」的错误：调用方必须先核对终端实际状态，
// 不要盲目重试（重试可能重复发送输入、任务或关闭操作）。
// 「写入后等待」的超时：提示词已经发出去了，只是没等到目标状态。
function outcomeUnknownWait(method) {
  // 同时带上英文 timeout 标记：专用等待路径（herdr_prompt/wait_until）
  // 据此继续分段等待；原始 herdr_call 的调用方看到的仍是结果未知。
  const error = new Error(
    'HERDR_OUTCOME_UNKNOWN: timeout: ' + method + ' 已提交，但等待目标状态超时。'
    + '请先读取画面确认实际状态，再决定是否重发，避免重复执行。'
  );
  error.code = 'HERDR_OUTCOME_UNKNOWN';
  return error;
}

function outcomeUnknown(method) {
  const error = new Error(
    'HERDR_OUTCOME_UNKNOWN: 请求已发出但未收到回包（' + method
    + '）。操作可能已经生效，请先读取终端/分屏确认实际状态，再决定是否重试。'
  );
  error.code = 'HERDR_OUTCOME_UNKNOWN';
  return error;
}

const crypto = require('node:crypto');

// 请求 id 不用可预测的序号：一次连接里 id 要能唯一对应请求，
// 用随机 id 顺带避免不同会话/进程撞号。
function nextId() {
  return 'w_' + crypto.randomUUID();
}

function sendLine(socket, payload) {
  socket.write(JSON.stringify(payload) + '\n');
}

// 只读方法：写入 socket 后收不到回包也只是一次失败读取，
// 不能报「结果未知」吓调用方停止重试。
const READ_ONLY_METHODS = {
  ping: true, 'session.snapshot': true, 'pane.read': true, 'pane.list': true,
  'pane.get': true, 'pane.current': true, 'agent.read': true, 'agent.list': true,
  'agent.get': true, 'workspace.list': true, 'workspace.get': true,
  'tab.list': true, 'tab.get': true, 'worktree.list': true, 'events.wait': true,
  'agent.wait': true, 'pane.wait_for_output': true
};

function sentOutcome(method) {
  return READ_ONLY_METHODS[method]
    ? new Error('herdr 请求失败（未收到回包）：' + method)
    : outcomeUnknown(method);
}

// The Herdr server answers one request per connection and then closes it,
// so every ordinary call needs its own socket.
function callOnce(method, params, timeoutMs) {
  return new Promise(function (resolve, reject) {
    const id = nextId();
    const socket = net.createConnection(socketEndpoint(socketPath()));
    // setEncoding 让流按 UTF-8 字符边界解码：中文/emoji 跨 chunk 时
    // 逐块 toString 会在边界插入替换字符（「中」变 ���）。
    socket.setEncoding('utf8');
    let buffer = '';
    let settled = false;
    // sent 表示请求已经写进 socket。写进去之后超时或断线，就不能断言
    // 「没执行」——写操作可能已经生效，只是回包没回来。这种情况必须报
    // 「结果未知」，让调用方先核对实际状态再决定是否重试。
    let sent = false;
    const timer = setTimeout(function () {
      finish(reject, sent
        ? sentOutcome(method)
        : new Error('herdr 请求超时（未发出）：' + method));
    }, timeoutMs || DEFAULT_TIMEOUT_MS);

    function finish(fn, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch (error) { void error; }
      fn(value);
    }

    socket.on('connect', function () {
      sendLine(socket, { id: id, method: method, params: params || {} });
      sent = true;
    });

    socket.on('data', function (chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch (error) {
          // 请求已经发出去了：回包解析不了不能报「没执行」。
          finish(reject, sent
            ? sentOutcome(method)
            : new Error('herdr 返回了无法解析的响应'));
          return;
        }
        if (message.id && message.id !== id) continue;
        if (message.error) {
          // agent.prompt 带 wait 的 timeout = 提示已发送、只是没等到状态：
          // 必须报「结果未知」，否则调用方重试会重复发提示。
          if (message.error.code === 'timeout' && method === 'agent.prompt' && params && params.wait) {
            finish(reject, outcomeUnknownWait('agent.prompt'));
            return;
          }
          // 保留 Herdr 的错误码（例如 timeout）：上层据此判断「继续等」还是「失败」。
          const error = new Error(message.error.code + ': ' + message.error.message);
          error.code = message.error.code;
          finish(reject, error);
          return;
        }
        if (message.result !== undefined) {
          finish(resolve, message.result);
          return;
        }
      }
    });

    socket.on('error', function (error) {
      finish(reject, sent ? sentOutcome(method) : describeConnectionError(error));
    });
    socket.on('close', function () {
      if (!settled) {
        finish(reject, sent
          ? sentOutcome(method)
          : new Error('herdr 连接在返回前关闭（未发出）：' + method));
      }
    });
  });
}

// 每个 herdr pane 一条写队列：跨面板的文本/按键不会在队列里交错。
const herdrSendQueues = {};

// 会改动 pane 输入的方法：必须走按 pane 队列，复合发送才不会与纯按键交错。
const HERDR_PANE_WRITE_METHODS = {
  'pane.send_text': true, 'pane.send_keys': true, 'pane.send_input': true
};

// 上一次写操作结果未知时冻结该 pane 的写队列（与 tmux 队列同语义）：
// 只有显式取消/补发回车/面板恢复才解冻。
const herdrQueueHolds = {};

function herdrHeldError() {
  const held = new Error('HERDR_QUEUE_HELD: 这个 pane 上一次写操作结果未知，'
    + '请先核对终端，用 Ctrl+C 取消那行或补发回车后再写入。');
  held.code = 'HERDR_QUEUE_HELD';
  return held;
}

function enqueueHerdrSend(paneId, task, allowHeld, timeoutMs) {
  if (herdrQueueHolds[paneId] && !allowHeld) {
    return Promise.reject(herdrHeldError());
  }
  // 排队与发送共用调用方的截止时间：过期还没发出的任务不得再执行，
  // 否则调用方已经按「结果未知/未发送」报完之后，旧提交还会写进终端。
  const deadline = Date.now() + (timeoutMs || 60000);
  async function dequeued() {
    if (herdrQueueHolds[paneId] && !allowHeld) throw herdrHeldError();
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      const expired = new Error('herdr 写入排队超时（尚未发出）：该请求未执行，可以重新提交。');
      expired.code = 'HERDR_QUEUE_EXPIRED';
      throw expired;
    }
    return task(remaining, deadline);
  }
  const run = (herdrSendQueues[paneId] || Promise.resolve()).then(dequeued, dequeued);
  herdrSendQueues[paneId] = run.then(
    function () { if (allowHeld) delete herdrQueueHolds[paneId]; },
    function (error) {
      const detail = String(error && error.message ? error.message : error);
      // 排队超时（没发出）是确定失败，不冻结；结果未知才冻结。
      if (/HERDR_OUTCOME_UNKNOWN/.test(detail)) herdrQueueHolds[paneId] = detail;
    }
  );
  return run;
}

// 面板/Agent 直接发的取消/回车键可以解冻该 pane 的写队列。
function isHerdrRecoveryKey(method, params) {
  if (method !== 'pane.send_keys') return false;
  const keys = params && Array.isArray(params.keys) ? params.keys : [];
  return keys.length === 1 && /^(C-c|ctrl\+c|Enter|enter)$/.test(String(keys[0]));
}

// --- Event subscription -------------------------------------------------

// 订阅要守住三件事：① 同一时刻只有一条订阅连接（并发订阅会重复投递同一个事件，
// 让自动化跑两遍）；② 连接断开后自己回来（Herdr 重启不能让通知永久停摆）；
// ③ 分屏增减后重新订阅（状态事件按 pane_id 订阅，新分屏不在旧列表里；而且引用
// 已经消失的分屏会让整条订阅请求被 Herdr 拒绝）。
const subscription = {
  socket: null,
  paneIds: [],
  running: false,
  desired: false,
  attempts: 0,
  retryTimer: null,
  refreshTimer: null,
  // 每次订阅建立/断开都递增：换订阅期间做长等待时用它判断快照是否还有效。
  generation: 0
};

const SUBSCRIPTION_RETRY_MIN_MS = 2000;
const SUBSCRIPTION_RETRY_MAX_MS = 30000;
const PANE_REFRESH_DEBOUNCE_MS = 300;

// 订阅的建立与替换串行执行：两个请求同时进来时，后一个不能覆盖前一个的连接，
// 否则前一条连接还在收事件，同一个 blocked/done 会触发两次自动化。
let subscriptionLock = Promise.resolve();

function withSubscriptionLock(task) {
  const result = subscriptionLock.then(task, task);
  subscriptionLock = result.then(function () {}, function () {});
  return result;
}

async function listPaneIds() {
  const result = await callOnce('pane.list', {}, 15000);
  const panes = (result && result.panes) || [];
  return panes.map(function (pane) { return pane.pane_id; }).filter(Boolean);
}

function buildEntries(paneIds) {
  const entries = [
    { type: 'pane.created' },
    { type: 'pane.closed' },
    { type: 'pane.focused' },
    { type: 'pane.updated' },
    { type: 'pane.exited' },
    { type: 'pane.agent_detected' },
    { type: 'workspace.created' },
    { type: 'workspace.closed' },
    { type: 'workspace.focused' },
    { type: 'tab.created' },
    { type: 'tab.closed' },
    { type: 'tab.focused' }
  ];
  for (const paneId of paneIds) {
    entries.push({ type: 'pane.agent_status_changed', pane_id: paneId });
  }
  return entries;
}

function isStatusEvent(event) {
  return event === 'pane_agent_status_changed' || event === 'pane.agent_status_changed';
}

// 订阅时用点号命名，推送出来是下划线，两种写法都要认。
function isPaneLifecycleEvent(event) {
  return ['pane.created', 'pane.closed', 'pane.exited'].some(function (name) {
    return event === name || event === name.replace(/\./g, '_');
  });
}

// 事件等待：在已有的订阅流上等一个事件名（点号与下划线两种写法都认），
// 可选按 pane_id 过滤。不用 events.wait：那个接口要求完整的内部标签结构，
// 调用方很难拼对，而在订阅流上等语义更直接。
const eventWaiters = [];

function matchesEvent(waiter, event, data) {
  const wanted = String(waiter.event || '');
  if (wanted) {
    const normalized = wanted.replace(/\./g, '_');
    const actual = String(event || '');
    if (actual !== wanted
      && actual.replace(/\./g, '_') !== normalized
      && actual !== normalized) {
      return false;
    }
  }
  if (waiter.pane_id) {
    // 指定了 pane：事件没带 pane_id（workspace/tab 等全局事件）也算不匹配。
    if (!data || data.pane_id !== waiter.pane_id) return false;
  }
  return true;
}

// 分段等待的间隙里到达的事件不能丢：留一小段回看缓冲，
// 续段（带 since_ms）先回放匹配的，再挂新的 waiter。
const recentEvents = [];
const RECENT_EVENTS_MAX = 200;
const RECENT_EVENTS_WINDOW_MS = 60000;

function rememberEvent(event, data) {
  recentEvents.push({ t: Date.now(), event: event, data: data });
  if (recentEvents.length > RECENT_EVENTS_MAX) recentEvents.shift();
}

function notifyEventWaiters(event, data) {
  for (let index = eventWaiters.length - 1; index >= 0; index -= 1) {
    const waiter = eventWaiters[index];
    if (!matchesEvent(waiter, event, data)) continue;
    eventWaiters.splice(index, 1);
    clearTimeout(waiter.timer);
    waiter.resolve({ event: event, data: data });
  }
}

// 每个 pane 最近已投递给主进程的状态：断线后补查用它去重，
// 避免把断线前已通知过的 blocked/done 再通知一遍。
const lastDeliveredStatus = {};
// 交接窗口：旧连接投递过的状态，新连接可能在 ACK 同一段里再投递一次。
// 按 pane+status 两秒去重，避免同一状态转换通知两遍、自动化连跑两次。
const lastDeliveredAt = {};
const HANDOVER_DEDUPE_MS = 2000;

function handleEvent(message) {
  const data = message.data || {};
  if (data.pane_id && data.agent_status) {
    const prev = lastDeliveredStatus[data.pane_id];
    const at = lastDeliveredAt[data.pane_id] || 0;
    lastDeliveredStatus[data.pane_id] = data.agent_status;
    if (prev === data.agent_status && Date.now() - at < HANDOVER_DEDUPE_MS) {
      return;   // 交接期重复投递：不再通知第二遍。
    }
    lastDeliveredAt[data.pane_id] = Date.now();
  }
  notify('herdr/event', { event: message.event, data: data });
  rememberEvent(message.event, data);
  notifyEventWaiters(message.event, data);
  // 分屏变了就重新订阅：新分屏的状态事件否则收不到，已关闭的分屏还会让整条
  // 订阅请求被 Herdr 拒绝。
  if (isPaneLifecycleEvent(message.event)) schedulePaneRefresh();
}

async function openSubscription() {
  // 先留着旧连接：新的订阅确认之后再关，切换期间的 blocked/done 不会漏。
  // 新的失败时旧连接继续服务，不会出现没人收事件的空窗。
  const previous = subscription.socket;

  const generationAtStart = subscription.generation;
  const previousPaneIds = subscription.paneIds.slice();
  const paneIds = await listPaneIds();
  // 等待期间连接代次变了（旧连接在这时被动断开）：基线快照作废，
  // 否则断线窗口里进入 blocked/done 的现有 pane 会被当成「旧成员」跳过。
  let baseline = previousPaneIds;
  if (subscription.generation !== generationAtStart) baseline = [];
  // paneIds 基线要在新订阅确认后再推进：握手失败时旧连接仍在服务，
  // 提前覆盖会让下一次重试把新 pane 当旧成员、跳过对账。
  const entries = buildEntries(paneIds);
  const id = nextId();
  const socket = net.createConnection(socketEndpoint(socketPath()));
  socket.setEncoding('utf8');   // 事件里的中文/emoji 可能跨 chunk
  // 确认（ACK）之前不把它设成 current：这段时间旧连接仍是 current，
  // 旧连接被动断开时 close 回调要能正常作废基线并触发重连。
  subscription.pendingSocket = socket;
  // 握手期间连接代次变过（旧连接断开）：基线要作废。
  let handoverStale = false;

  try {
    await new Promise(function (resolve, reject) {
    let buffer = '';
    let settled = false;
    const timer = setTimeout(function () { finish(reject, new Error('订阅连接超时')); }, 15000);

    function finish(fn, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    }

    socket.on('connect', function () {
      sendLine(socket, {
        id: id,
        method: 'events.subscribe',
        params: { subscriptions: entries }
      });
    });
    socket.on('data', function (chunk) {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch (error) {
          continue;
        }
        if (message.id === id) {
          if (message.error) {
            finish(reject, new Error(message.error.code + ': ' + message.error.message));
          } else {
            // 订阅确认的同一段数据里就开始以新连接为准，避免交接期间
            // 新旧两条连接各转发一次事件。
            socket.isCurrentSubscription = true;
            if (previous) previous.isCurrentSubscription = false;
            // 确认之后才切换 current 身份。
            subscription.socket = socket;
            subscription.pendingSocket = null;
            // 等 ACK 的这段时间里旧连接可能已经断开：代次变了就作废基线，
            // 否则这些 pane 会被当成旧成员、永远不做对账。
            if (subscription.generation !== generationAtStart) handoverStale = true;
            finish(resolve);
          }
          continue;
        }
        if (message.event && socket.isCurrentSubscription) handleEvent(message);
      }
    });
    socket.on('error', function (error) {
      finish(reject, error);
    });
      socket.on('close', function () {
        if (socket.herdrIntentionalClose) return;
        // 还没确认就断开的连接：本轮交接作废，基线不能再用。
        if (subscription.pendingSocket === socket) {
          subscription.pendingSocket = null;
          subscription.generation += 1;
          subscription.paneIds = [];
        }
        // 只清理属于自己的状态：旧连接的 close 不能抹掉新连接。
        if (subscription.socket === socket) {
          subscription.socket = null;
          subscription.running = false;
          subscription.generation += 1;
          // 被动断线：paneIds 基线失效。留着它会让下一次订阅把仍在的
          // pane 当「旧成员」跳过对账，断线窗口里进入 blocked/done 的
          // 状态就永远补不回来（实时事件也接不到了）。
          subscription.paneIds = [];
        }
        if (!settled) finish(reject, new Error('订阅连接在确认前关闭'));
        scheduleReconnect();
      });
    });
  } catch (error) {
    // 新订阅没成：无论 close 回调有没有先把记录清掉，都要把旧连接
    // 接回来（还活着）或排一次重连（已经死了），不能让它失管。
    try { socket.destroy(); } catch (destroyError) { void destroyError; }
    if (subscription.pendingSocket === socket) subscription.pendingSocket = null;
    if (previous && previous !== socket && !previous.destroyed) {
      subscription.socket = previous;
      subscription.running = true;
      previous.isCurrentSubscription = true;
    } else {
      subscription.socket = null;
      subscription.running = false;
      if (subscription.desired) scheduleReconnect();
    }
    throw error;
  }
  if (handoverStale) baseline = [];
  subscription.running = true;
  subscription.attempts = 0;
  subscription.generation += 1;
  // 确认后才推进 paneIds 基线（见上面的说明）。
  subscription.paneIds = paneIds;
  // 新连接已经确认，再关旧的（主动关不触发重连，也不清新连接的状态）。
  if (previous && previous !== socket) {
    previous.herdrIntentionalClose = true;
    try { previous.destroy(); } catch (error) { void error; }
  }
  // 对账：握手与去抖期间新建的 pane，可能已经把 blocked/done 错过了
  // （旧连接的订阅项里没有它）。只核对这次新出现的 pane；
  // 上一轮被新订阅打断的补查也一并接着做。
  const backlog = subscription.reconcileBacklog || [];
  subscription.reconcileBacklog = [];
  reconcileNewPanes(paneIds, baseline, socket, backlog);
}

// 只对「这次订阅里新出现」的 pane 查一次当前状态：旧 pane 的状态
// 旧连接一直在收，重发会重复通知；新 pane 的变化在间隙里没人收。
// 单个 pane 的对账重试次数（有界）：临时失败可以重试，不能无限重试。
const reconcileRetries = {};

async function reconcileNewPanes(paneIds, previousPaneIds, socket, backlog, sinceOverride) {
  const fresh = paneIds.filter(function (id) { return previousPaneIds.indexOf(id) < 0; });
  for (const id of backlog || []) {
    if (paneIds.indexOf(id) >= 0 && fresh.indexOf(id) < 0) fresh.push(id);
  }
  // 重试/交接要保留原补查起点：这段时间里实时到达的状态已经通知过，
  // 重新计时会把它们再补发一遍。
  const since = sinceOverride || Date.now();
  // 对账是 fire-and-forget：agent.get 返回前用户可能已退订或换了订阅，
  // 那时补发事件会在退订后再触发一次通知与自动化。
  const stillCurrent = function () {
    return subscription.desired && subscription.socket === socket;
  };
  // 补查期间到达的实时事件优先：已经在缓冲里的就不再补发，
  // 否则同一次 blocked/done 会通知两遍、自动化也可能多跑一次。
  const liveArrived = function (paneId) {
    return recentEvents.some(function (entry) {
      return entry.t >= since && entry.data && entry.data.pane_id === paneId
        && isStatusEvent(entry.event);
    });
  };
  for (const paneId of fresh) {
    if (liveArrived(paneId)) continue;
    try {
      // callOnce 已解开 result。普通 shell 分屏没有 agent，不需要反复补查。
      const result = await callOnce('agent.get', { target: paneId }, 15000).catch(function (error) {
        if (error.code === 'agent_not_found') return { agent: null };
        throw error;
      });
      const status = result.agent && result.agent.agent_status;
      reconcileRetries[paneId] = 0;
      if (!stillCurrent()) {
        // 主动退订：到此为止。连接被新订阅替换：把还没核对的 pane
        // 交给下一轮补查，否则它的 blocked/done 就永远漏了。
        if (subscription.desired) {
          const rest = fresh.slice(fresh.indexOf(paneId));
          // 新订阅可能已经把 backlog 取走并清空：余量直接交给当前代次，
          // 不能留在那里等下一次未必会来的换订阅。
          if (subscription.socket && subscription.running) {
            const current = subscription.socket;
            const currentPanes = subscription.paneIds.slice();
            reconcileNewPanes(currentPanes, currentPanes, current, rest, since);
          } else {
            subscription.reconcileBacklog = (subscription.reconcileBacklog || []).concat(rest);
          }
        }
        return;
      }
      // 断线前已投递过同一状态的不再补：基线的代价只是多查一次，
      // 不是多发一次通知（30 秒限流只是延后，不是去重）。
      if (lastDeliveredStatus[paneId] !== status) {
        if ((status === 'blocked' || status === 'done') && !liveArrived(paneId)) {
          // 字段名与正常状态事件一致（agent_status）：主脚本只认这个键。
          handleEvent({
            event: 'pane_agent_status_changed',
            data: { pane_id: paneId, agent_status: status, reconciled: true }
          });
        }
        // 补查读到的任何状态都更新去重依据：只更新 blocked/done 的话，
        // 中间态（working/idle）不刷新基线，下次重新 blocked 会被误判重复。
        // 但这期间已经有实时状态到达过：实时事件已把基线更新为更新的值，
        // 不能用补查读到的旧状态把它覆盖回去。
        if (!liveArrived(paneId)) lastDeliveredStatus[paneId] = status;
      }
    } catch (error) {
      // 临时失败（超时、Herdr 重启）：pane 还活着就排有界重试，
      // 不能就此丢掉——paneIds 已提交，后续换订阅会把它当旧成员跳过对账。
      const attempts = (reconcileRetries[paneId] || 0) + 1;
      reconcileRetries[paneId] = attempts;
      if (subscription.desired && attempts <= 3) {
        if (subscription.socket === socket) {
          setTimeout(function () {
            if (!subscription.desired) return;
            if (subscription.socket === socket) {
              reconcileNewPanes([paneId], [], socket, [], since);
              return;
            }
            // 重试计时期间订阅换代：交给当前代次，不能让旧 timer 静默退出。
            if (subscription.socket && subscription.running) {
              const current = subscription.socket;
              const currentPanes = subscription.paneIds.slice();
              reconcileNewPanes(currentPanes, currentPanes, current, [paneId], since);
            } else {
              subscription.reconcileBacklog = (subscription.reconcileBacklog || []).concat([paneId]);
            }
          }, 5000).unref();
        } else if (subscription.socket && subscription.running) {
          // 换代之后才失败的：直接交给当前订阅，别等不会来的下一次换代。
          const current = subscription.socket;
          const currentPanes = subscription.paneIds.slice();
          reconcileNewPanes(currentPanes, currentPanes, current, [paneId], since);
        }
      }
      void error;
    }
  }
}

async function closeSubscription() {
  const socket = subscription.socket;
  subscription.socket = null;
  subscription.running = false;
  // 主动退订也要作废 pane 基线：退订窗口里某个 pane 进入 blocked/done 时
  // 没有实时事件可补，重新订阅后必须把它当成新 pane 做对账。
  subscription.generation += 1;
  subscription.paneIds = [];
  if (socket) {
    socket.herdrIntentionalClose = true;
    try { socket.destroy(); } catch (error) { void error; }
  }
}

// 断线后自己回来（间隔重试，封顶 30 秒）。只有用户主动退订时才不再重连。
function scheduleReconnect() {
  if (!subscription.desired) return;
  if (subscription.retryTimer) return;
  subscription.attempts += 1;
  const delay = Math.min(
    SUBSCRIPTION_RETRY_MAX_MS,
    SUBSCRIPTION_RETRY_MIN_MS * subscription.attempts
  );
  subscription.retryTimer = setTimeout(function () {
    subscription.retryTimer = null;
    withSubscriptionLock(async function () {
      if (!subscription.desired) return;
      try {
        await openSubscription();
      } catch (error) {
        scheduleReconnect();
      }
    });
  }, delay);
  if (subscription.retryTimer.unref) subscription.retryTimer.unref();
}

// 分屏增减后重建订阅（去抖，避免连续事件触发多次重连）。
function schedulePaneRefresh() {
  if (subscription.refreshTimer) return;
  subscription.refreshTimer = setTimeout(function () {
    subscription.refreshTimer = null;
    withSubscriptionLock(async function () {
      if (!subscription.desired) return;
      try {
        await openSubscription();
      } catch (error) {
        scheduleReconnect();
      }
    });
  }, PANE_REFRESH_DEBOUNCE_MS);
  if (subscription.refreshTimer.unref) subscription.refreshTimer.unref();
}

// --- tmux backend --------------------------------------------------------
// tmux 不是 shell：参数一律作为 argv 元素直传 spawn，不经 shell，没有注入面。
const { spawn } = require('node:child_process');

// tmux 3.5a 即便在 UTF-8 模式也会把 0x1f 转义为字面量 \037。
// 每个 worker 用随机可打印分隔符，字段碰撞仍由 parseTmuxRows 的列数检查拒绝。
const TMUX_FIELD_SEP = randomUUID();
const TMUX_TIMEOUT_MS = 8000;
const TMUX_CAPTURE_TIMEOUT_MS = 15000;
const TMUX_CAPTURE_MAX_CHARS = 120000;
const TMUX_SESSION_FIELDS = ['name', 'windows', 'attached', 'created'];
const TMUX_PANE_FIELDS = [
  'target', 'pane_id', 'session', 'window', 'pane', 'window_name', 'command', 'path',
  'active', 'dead', 'width', 'height', 'pid', 'title'
];
const TMUX_SESSION_FORMAT = TMUX_SESSION_FIELDS.map(function (field) {
  return {
    name: '#{session_name}',
    windows: '#{session_windows}',
    attached: '#{session_attached}',
    created: '#{session_created}'
  }[field];
}).join(TMUX_FIELD_SEP);
const TMUX_PANE_FORMAT = TMUX_PANE_FIELDS.map(function (field) {
  return {
    target: '#{session_name}:#{window_index}.#{pane_index}',
    pane_id: '#{pane_id}',
    session: '#{session_name}',
    window: '#{window_index}',
    pane: '#{pane_index}',
    window_name: '#{window_name}',
    command: '#{pane_current_command}',
    path: '#{pane_current_path}',
    active: '#{pane_active}',
    dead: '#{pane_dead}',
    width: '#{pane_width}',
    height: '#{pane_height}',
    pid: '#{pane_pid}',
    title: '#{pane_title}'
  }[field];
}).join(TMUX_FIELD_SEP);

function tmuxError(message, code, stderr) {
  const error = new Error(message);
  error.code = code;
  if (stderr) error.stderr = stderr;
  return error;
}

function isNoTmuxServer(error) {
  if (!error || error.code !== 'TMUX_FAILED') return false;
  const text = String(error.stderr || error.message || '');
  // tmux 3.x 在没有 server 时说「error connecting to <socket> (No such
  // file or directory)」或「failed to connect to server」：这才是「没开
  // server」。Permission denied 等其它连接错误必须照原样抛出，否则面板会把
  // 仍在运行的分屏的草稿与恢复记录当成「分屏消失」清掉。
  return text.indexOf('no server running') >= 0
    || text.indexOf('no sessions') >= 0
    || text.indexOf('No such file or directory') >= 0
    || text.indexOf('failed to connect to server') >= 0;
}

// 指定了 session 而它不在时，tmux 非零退出并说 can't find session/window。
// 「列 pane」是总量操作：session 刚退出与「从没有过」对调用方是同一种答案——
// 空列表。面板靠这个把已消失的 filter 自动退回全部 session；agent 也不会因为
// 一次竞态就只拿到一个错误。注意只有带 session 过滤时才这么算，`-a` 全列不
// 存在这个问题，它的失败必须照原样抛出。
function isMissingTmuxTarget(error) {
  if (!error || error.code !== 'TMUX_FAILED') return false;
  const text = String(error.stderr || error.message || '');
  return text.indexOf("can't find session") >= 0 || text.indexOf("can't find window") >= 0;
}

function runTmux(args, timeoutMs, input) {
  return new Promise(function (resolve, reject) {
    let child;
    try {
      // worker 可能没有 LANG 或继承 LC_ALL=C。让 tmux 客户端保留 UTF-8 输出。
      child = spawn('tmux', ['-u', ...args], {
        // 有 stdin 内容时必须开管道：字面文本经 stdin 进 load-buffer，
        // 不经过 argv，单独的 ';' 也就不会被 tmux 当成命令分隔符。
        stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
      });
    } catch (error) {
      reject(error && error.code === 'ENOENT'
        ? tmuxError('这台电脑上没有 tmux（命令未找到）', 'TMUX_NOT_INSTALLED')
        : error);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const limit = timeoutMs || TMUX_TIMEOUT_MS;
    const timer = setTimeout(function () {
      finish(reject, tmuxError('tmux 命令超时（' + limit + 'ms）', 'TMUX_TIMEOUT', stderr));
      try { child.kill('SIGKILL'); } catch (error) { void error; }
    }, limit);

    function finish(fn, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    }

    if (input !== undefined) {
      child.stdin.on('error', function () { /* tmux 提前退出时忽略 EPIPE */ });
      child.stdin.end(String(input));
    }
    // 同样按字符边界解码：tmux 输出里的中文也可能跨 chunk。
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', function (chunk) { stdout += chunk; });
    child.stderr.on('data', function (chunk) { stderr += chunk; });
    child.on('error', function (error) {
      finish(reject, error && error.code === 'ENOENT'
        ? tmuxError('这台电脑上没有 tmux（命令未找到）', 'TMUX_NOT_INSTALLED')
        : error);
    });
    child.on('close', function (code, signal) {
      if (code === 0) {
        finish(resolve, stdout);
        return;
      }
      // 被信号终止（SIGTERM/SIGKILL…）：命令可能已交给 server 执行、也可能没有，
      // 不能按确定失败报——重试会重复写入。
      if (code === null && signal) {
        finish(reject, tmuxError(
          'HERDR_OUTCOME_UNKNOWN: tmux 子进程被信号终止（' + signal + '），'
            + '写入可能已生效；请先核对终端再决定是否重试。',
          'TMUX_TIMEOUT',
          stderr
        ));
        return;
      }
      // tmux 用非 0 退出码表达「没有 server / 没有匹配 target」，正文在 stderr。
      finish(reject, tmuxError(
        (stderr || stdout || '').trim() || ('tmux 退出码 ' + code),
        'TMUX_FAILED',
        stderr
      ));
    });
  });
}

function parseTmuxRows(output, fields) {
  const rows = [];
  const lines = String(output || '').split('\n');
  for (const line of lines) {
    if (!line) continue;
    const parts = line.split(TMUX_FIELD_SEP);
    if (parts.length !== fields.length) {
      throw tmuxError(
        'tmux 输出列数不符（期望 ' + fields.length + '，实际 ' + parts.length + '）',
        'TMUX_PARSE_FAILED',
        line
      );
    }
    const row = {};
    fields.forEach(function (field, index) { row[field] = parts[index]; });
    rows.push(row);
  }
  return rows;
}

// tmux server 的进程号：server 重启后 pane id 会被复用（%0…），
// 只有 server pid 能区分「同一个 pane id，不同的 server」。
// 不缓存：pid 用于写入隔离与换代安全，3 秒缓存会跨过快速重启窗口。
async function tmuxServerPid(timeoutMs) {
  try {
    const output = await runTmux(['list-sessions', '-F', '#{pid}'], timeoutMs);
    const first = String(output || '').split('\n').map(function (line) { return line.trim(); })
      .filter(Boolean)[0];
    const parsed = Number(first);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch (error) {
    return null;
  }
}

async function tmuxSessions() {
  let output;
  try {
    output = await runTmux(['list-sessions', '-F', TMUX_SESSION_FORMAT]);
  } catch (error) {
    if (isNoTmuxServer(error)) return [];
    throw error;
  }
  return parseTmuxRows(output, TMUX_SESSION_FIELDS).map(function (row) {
    return {
      name: row.name,
      windows: Number(row.windows) || 0,
      attached: row.attached === '1',
      created: Number(row.created) || null
    };
  });
}

async function tmuxPanes(session) {
  // -s 让 list-panes 列出整个 session 的所有窗口，而不是只看目标窗口。
  const args = session
    ? ['list-panes', '-s', '-t', String(session), '-F', TMUX_PANE_FORMAT]
    : ['list-panes', '-a', '-F', TMUX_PANE_FORMAT];
  let output;
  try {
    output = await runTmux(args);
  } catch (error) {
    if (isNoTmuxServer(error)) return [];
    if (session && isMissingTmuxTarget(error)) return [];
    throw error;
  }
  return parseTmuxRows(output, TMUX_PANE_FIELDS).map(function (row) {
    return {
      target: row.target,
      pane_id: row.pane_id || null,
      session: row.session,
      window: Number(row.window) || 0,
      pane: Number(row.pane) || 0,
      window_name: row.window_name || null,
      command: row.command || null,
      path: row.path || null,
      active: row.active === '1',
      dead: row.dead === '1',
      width: Number(row.width) || 0,
      height: Number(row.height) || 0,
      pid: Number(row.pid) || null,
      title: row.title || null
    };
  });
}

async function tmuxPaneHeight(target) {
  try {
    const output = await runTmux(['display-message', '-p', '-t', String(target), '-F', '#{pane_height}']);
    const height = parseInt(String(output).trim(), 10);
    return Number.isFinite(height) && height > 0 ? height : 24;
  } catch (error) {
    void error;
    return 24;
  }
}

async function tmuxCapture(target, lines) {
  const dest = String(target || '');
  if (!dest) throw tmuxError('缺少 target', 'TMUX_BAD_TARGET');
  const args = ['capture-pane', '-p', '-t', dest];
  const count = Number(lines);
  const requested = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const want = Math.min(requested, 5000);   // tmux 历史区一次最多取 5000 行
  if (want > 0) {
    // tmux 的行号语义（man capture-pane）：0 是可见屏第一行，负数只数 history，
    // 「-」到 -E 是可见屏末行。所以「最近 N 行」不能写成 -S -N -E -1 —— 那样
    // history 为空时会整个塌回 history 区，只回一行。正确拆法：
    //   N <= 可见屏高  → 抓整屏，在 JS 里取尾部 N 行；
    //   N >  可见屏高  → -S -(N-高度) -E -，正好 N 行；history 不够时 tmux 自行夹到顶。
    const height = await tmuxPaneHeight(dest);
    args.push('-S', want > height ? '-' + String(want - height) : '0', '-E', '-');
  }
  const output = await runTmux(args, TMUX_CAPTURE_TIMEOUT_MS);
  let rows = String(output).replace(/\n$/, '').split('\n');
  if (want > 0 && rows.length > want) rows = rows.slice(rows.length - want);
  let text = rows.join('\n');
  let truncated = false;
  if (text.length > TMUX_CAPTURE_MAX_CHARS) {
    text = text.slice(text.length - TMUX_CAPTURE_MAX_CHARS);
    truncated = true;
  }
  return {
    target: dest,
    text: text,
    lines: text ? text.split('\n').length : 0,
    // 请求超过 5000 行时行数被封顶：必须如实标记，否则调用方分不清
    // 「历史只有这么多」和「更早的行没取」。
    truncated: truncated || requested > want,
    requested_lines: requested || null,
    max_lines: 5000,
    // 字符上限也要披露：行数没超、合计字符超了同样会切掉更早的内容。
    char_limit: TMUX_CAPTURE_MAX_CHARS
  };
}

// tmux 自己的命令行解析就是一层注入面：spawn 不经 shell，但 tmux 仍会把独立的
// `;` 当命令分隔符，把以 `-` 开头的值当选项。所以按键只允许「键名」形态，
// 并且用 `--` 结束选项解析。
// tmux(1) 对无法识别的键名会「当作一系列字符发出去」——拼错的 Entter 会变成
// 字面文本。所以只接受 tmux 真正认识的键名：单字符字面量，或「修饰键前缀 +
// tmux 键名」。修饰键只允许 tmux 文档里的 C- / M- / S-。
const TMUX_NAMED_KEY = /^(Escape|BSpace|BTab|DC|Down|End|F[1-9]|F1[0-2]|Home|IC|Left|NPage|PPage|Right|Up|Tab|Enter|Space)$/;

function isTmuxKeyName(value) {
  // tmux 的命令列表用分号或换行分隔（tmux(1) COMMANDS）：`--` 只结束选项解析，
  // 挡不住它们。含分号、换行或空白控制字符的键一律拒绝，
  // 避免把后续 argv 变成另一条 tmux 命令。
  if (/[;\s]/.test(value)) return false;
  if (value.length === 1) return true;               // 单字符（含标点、'-'）
  const parts = value.split('-');
  let index = 0;
  while (index < parts.length - 1) {
    if (!/^[CMS]$/.test(parts[index])) return false; // 只认 C- / M- / S-
    index += 1;
  }
  const base = parts.slice(index).join('-');
  return TMUX_NAMED_KEY.test(base) || base.length === 1;
}

function validateTmuxKeys(keys) {
  return keys.map(function (key) {
    const value = String(key);
    if (!isTmuxKeyName(value)) {
      throw tmuxError(
        '不支持的按键：' + value
        + '（只接受 tmux 认识的键名，如 Enter、Escape、F1、C-c、M-x、S-Tab）',
        'TMUX_BAD_KEY'
      );
    }
    return value;
  });
}

// 写操作的超时不是「没执行」：命令可能已经交给 tmux server，
// 只是客户端没在时限内退出。必须报「结果未知」，让调用方先看画面。
function tmuxOutcomeUnknown(target, what) {
  const error = new Error(
    'HERDR_OUTCOME_UNKNOWN: tmux 命令已交给 ' + target + '，但超时没有回执（' + what
    + '）。可能已经生效，请先读取画面确认，再决定是否重试。'
  );
  error.code = 'HERDR_OUTCOME_UNKNOWN';
  return error;
}

async function tmuxWrite(args, what, timeoutMs) {
  try {
    await runTmux(args, timeoutMs);
  } catch (error) {
    if (error && error.code === 'TMUX_TIMEOUT') throw tmuxOutcomeUnknown(args[args.indexOf('-t') + 1], what);
    throw error;
  }
}

function tmuxStepBudget(deadline) {
  if (!deadline) return TMUX_TIMEOUT_MS;
  const left = Math.floor(deadline - Date.now());
  if (!(left > 0)) throw tmuxQueueExpired();
  return Math.min(TMUX_TIMEOUT_MS, left);
}

async function tmuxSend(target, params, deadline) {
  const dest = String(target || '');
  if (!dest) throw tmuxError('缺少 target', 'TMUX_BAD_TARGET');
  const keys = Array.isArray(params.keys) && params.keys.length
    ? validateTmuxKeys(params.keys)
    : null;
  const hasText = params.text !== undefined && params.text !== null;
  if (!hasText && !keys) {
    throw tmuxError('缺少 text 或 keys', 'TMUX_BAD_TARGET');
  }
  // text + keys 同一次调用按顺序执行：两个面板的「草稿 + 按键」不会交错成
  // A文本、B文本、A键、B键（每个写请求在 worker 队列里独占一个任务）。
  if (!hasText) {
    await tmuxWrite(['send-keys', '-t', dest, '--'].concat(keys), '按键', tmuxStepBudget(deadline));
    return { target: dest, mode: 'keys', keys: keys };
  }
  // 文本不走 argv：单独的 ';' 会被 tmux(1) COMMANDS 当命令分隔符（实测会静默丢失）。
  // 改成 load-buffer(stdin) + paste-buffer -d，内容原样粘进目标 pane。
  const text = String(params.text);
  // 缓冲区名是交给 tmux 服务的标识：用 crypto 生成，不用计数器/时间戳。
  const buffer = 'herdr-' + crypto.randomUUID();
  // load 与 paste 都在清理范围内：load 超时（结果未知，server 可能已收下）
  // 或 paste 失败时，都要按已知名字尽力删掉，否则这段文本（可能含敏感
  // 参数）会永久留在全局 tmux buffer 列表里。
  try {
    await runTmux(['load-buffer', '-b', buffer, '-'], tmuxStepBudget(deadline), text);
    await tmuxWrite(['paste-buffer', '-d', '-t', dest, '-b', buffer], '文本', tmuxStepBudget(deadline));
  } catch (error) {
    try { await runTmux(['delete-buffer', '-b', buffer]); } catch (cleanupError) { void cleanupError; }
    throw error;
  }
  if (keys) {
    try {
      await tmuxWrite(['send-keys', '-t', dest, '--'].concat(keys), '按键', tmuxStepBudget(deadline));
    } catch (error) {
      // 文本已粘进终端、按键失败：必须带阶段标记，面板按「只差按键」处理，
      // 不能把整段文本当成没发送又粘一遍。
      const wrapped = new Error('TMUX_STAGE=keys '
        + String(error && error.message ? error.message : error));
      wrapped.code = 'TMUX_STAGE_KEYS';
      wrapped.textSent = true;
      throw wrapped;
    }
    return { target: dest, mode: 'text+keys', text: text, keys: keys };
  }
  return { target: dest, mode: 'text', text: text };
}

// --- RPC ----------------------------------------------------------------

// Remote observation grants are intentionally scoped to this worker lifetime. An
// opaque binding identifies a single enabled catalog entry, not a display name.
const grants = new Map();
const pendingGrants = new Map();
// Read-only panel cache, populated only by a currently authorized watch.
// At most 32 x 128 KiB of serialized metadata, expiring after five minutes.
// Never cache terminal text, titles, commands, cwd, or arbitrary response keys.
const panelCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_BYTES = 128 * 1024;
let cacheTimer, snapshotVersion = 0;
function expireCache() {
  clearTimeout(cacheTimer);
  const now = Date.now();
  let next = Infinity;
  for (const [id, value] of panelCache) {
    if (now - value.capturedAt >= CACHE_TTL_MS) panelCache.delete(id);
    else next = Math.min(next, value.capturedAt + CACHE_TTL_MS);
  }
  if (next !== Infinity) {
    cacheTimer = setTimeout(expireCache, Math.max(1, next - now));
    cacheTimer.unref();
  }
}
function scopedCache(id) {
  const cached = panelCache.get(id);
  const grant = grants.get(id);
  if (!cached || !grant || cached.binding !== grant.binding || cached.session !== grant.session ||
      Date.now() - cached.capturedAt >= CACHE_TTL_MS) return null;
  return cached;
}
const cacheFields = {
  workspaces: ['workspace_id','label','focused','pane_count','tab_count','active_tab_id','agent_status'],
  tabs: ['workspace_id','tab_id','label','focused','pane_count'],
  panes: ['workspace_id','tab_id','pane_id','terminal_id','label','agent','agent_status','focused'],
  agents: ['workspace_id','tab_id','pane_id','terminal_id','name','agent','agent_status']
};
function retainPanelSnapshot(result) {
  const snapshot = {};
  for (const [key, fields] of Object.entries(cacheFields)) {
    if (!Array.isArray(result.snapshot?.[key])) return;
    snapshot[key] = result.snapshot[key].map(row => {
      const projected = {};
      for (const field of fields) {
        if (['string','boolean','number'].includes(typeof row[field])) projected[field] = row[field];
      }
      return projected;
    });
  }
  const cached = { machine: result.machine, session: result.session, binding: result.binding,
    capturedAt: result.capturedAt, version: result.version, truncated: result.truncated, snapshot };
  if (Buffer.byteLength(JSON.stringify(cached)) > CACHE_MAX_BYTES) {
    // A large snapshot remains available on explicit refresh; do not present a
    // partial change as a complete list or keep an indefinitely stale cache.
    panelCache.delete(result.machine);
  } else panelCache.set(result.machine, cached);
  expireCache();
}
async function cachedSnapshot(params) {
  // Even a cache-only request must detect disabled/deleted/rebound profiles.
  await remote.boundProfile(params);
  const cached = scopedCache(params.machine);
  return cached?.binding === params.binding && cached.session === params.session ? cached : null;
}

let recent = [];
const MAX_CHANGES = 128;
const CHANGE_TTL = 60 * 60 * 1000;
let expiryTimer;
function scheduleExpiry() {
  clearTimeout(expiryTimer);
  if (!recent.length) return;
  expiryTimer = setTimeout(() => {
    recent = recent.filter(row => Date.now() - row.at < CHANGE_TTL);
    scheduleExpiry();
  }, Math.max(1, recent[0].at + CHANGE_TTL - Date.now()));
  expiryTimer.unref();
}
function revoke(id) {
  bridges.stop(id);
  panelCache.delete(id);
  expireCache();
  pendingGrants.delete(id);
  grants.delete(id);
  recent = recent.filter(item => item.machine !== id);
  scheduleExpiry();
  watch.remove(id);
}
// A profile binding outlives subscriptions. Version grants independently so
// a stale view cannot restore a revoked subscription or undo a newer choice.
const revisions = new Map();
const remote = createRemoteCli(30000, id => {
  revoke(id);
  revisions.delete(id);
});
const visiblePanels = new Map();
let presenceTimer;
function syncPresence() {
  clearTimeout(presenceTimer);
  const now = Date.now();
  for (const [id, until] of visiblePanels) if (until <= now) visiblePanels.delete(id);
  for (const grant of grants.values()) {
    if (watch.status(grant.machine).enabled) {
      watch.set({ ...grant, enabled: true, foreground: visiblePanels.size > 0 });
    }
  }
  if (visiblePanels.size) {
    presenceTimer = setTimeout(syncPresence, Math.max(1, Math.min(...visiblePanels.values()) - now));
    presenceTimer.unref();
  }
}
function presence({ panelId, visible }) {
  if (typeof panelId !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(panelId) || typeof visible !== 'boolean') return false;
  if (!visible) visiblePanels.delete(panelId);
  else if (visiblePanels.size < 64 || visiblePanels.has(panelId)) visiblePanels.set(panelId, Date.now() + 35000);
  syncPresence();
  return true;
}
function stopAllWatches() {
  for (const id of new Set([...grants.keys(), ...pendingGrants.keys()])) revoke(id);
  revisions.clear();
  return { stopped: true };
}
function bridgeGrant(machine, session, binding) {
  const grant = grants.get(machine);
  return grant?.realtime && grant.session === session && grant.binding === binding ? grant : null;
}
const bridges = createRemoteBridges({
  resolveProfile: async (machine, session, binding) => {
    if (!bridgeGrant(machine, session, binding)) return null;
    const profile = await remote.boundProfile({ machine, session, binding });
    return bridgeGrant(machine, session, binding) ? profile : null;
  },
  onHint(machine, session, binding) {
    if (bridgeGrant(machine, session, binding)) watch.hint(machine);
  },
  onStatus(machine, session, binding, state, code) {
    const grant = bridgeGrant(machine, session, binding);
    if (!grant) return;
    grant.transport = state; grant.transportCode = code || null;
    watch.streaming(machine, state === 'live');
    if (code === 'MACHINE_AUTH_REQUIRED' || code === 'MACHINE_HOST_KEY') watch.pause(machine, code);
    else if (state === 'live') watch.hint(machine); // confirm the baseline *after* subscribe ACK
  }
});
const watch = createRemoteWatch({
  snapshot: async (params, { signal }) => {
    let result;
    try {
      result = await remote.snapshot(params, { signal, bound: true });
    } catch (e) {
      // Failure in the polling direction also pauses the live transport.
      if (!signal.aborted && ['MACHINE_AUTH_REQUIRED','MACHINE_HOST_KEY'].includes(e.code)) {
        bridges.stop(params.machine);
        const grant = bridgeGrant(params.machine, params.session, params.binding);
        if (grant) { grant.transport = 'polling'; grant.transportCode = e.code; }
        watch.streaming(params.machine, false);
      }
      throw e;
    }
    if (!signal.aborted && bridgeGrant(params.machine, params.session, params.binding)) {
      // No partial list of subscriptions; fallback polling handles large sessions.
      bridges.reconcile(params.machine, params.session, params.binding,
        result.truncated ? null : result.snapshot.panes.map(row => row.pane_id));
    }
    const grant = grants.get(params.machine);
    if (!signal.aborted && grant?.binding === params.binding && grant.session === params.session &&
        result.binding === params.binding && result.session === params.session && result.machine === params.machine) {
      result.capturedAt = Date.now();
      result.version = ++snapshotVersion;
      retainPanelSnapshot(result);
    }
    const view = viewRequests.get(params.machine);
    if (view && grants.get(params.machine) === view.grant && !signal.aborted) view.snapshot = result;
    return result;
  },
  onChanges(batch) {
    const grant = grants.get(batch.machine);
    if (!grant || grant.binding !== batch.binding || grant.session !== batch.session) return;
    const at = Date.now();
    const receipt = randomUUID();
    const rows = batch.changes.slice(0, 32).map(change => ({
      machine: grant.machine, session: grant.session, machineLabel: batch.machineLabel, at, kind: change.kind,
      workspace_id: change.workspace_id, workspaceLabel: change.workspaceLabel,
      pane_id: change.pane_id, tab_id: change.tab_id, terminal_id: change.terminal_id,
      agentLabel: change.agentLabel, receipt, grantId: grant.grantId
    }));
    if (!rows.length) return;
    recent = recent.filter(item => at - item.at < CHANGE_TTL).concat(rows).slice(-MAX_CHANGES);
    scheduleExpiry();
    notify('herdr/remote-change', { receipt });
  }
});
function watchStatus(id) {
  const grant = grants.get(id);
  if (!revisions.has(id)) revisions.set(id, randomUUID());
  return { ...watch.status(id), revision: revisions.get(id), snapshotVersion: scopedCache(id)?.version || null, automation: grant?.automation === true,
    realtime: grant?.realtime === true, transport: grant?.transport || 'polling', transportCode: grant?.transportCode || null };
}
async function profiles(params) {
  presence(params);
  const list = await remote.machines(true);
  const available = bridgeAvailable();
  return { machines: list.machines.map(row => ({ ...row, bridgeAvailable: available, watch: watchStatus(row.id) })) };
}
async function setWatch(params) {
  const { machine, session, binding, enabled, automation, realtime } = params;
  if (typeof machine !== 'string' || machine === 'local' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,511}$/.test(machine)
      || typeof session !== 'string' || !session || session.length > 512
      || typeof binding !== 'string' || !binding || binding.length > 512) throw new MachineError('MACHINE_TARGET_INVALID');
  const grant = grants.get(machine);
  const edit = enabled === undefined;
  // Only a dedicated start action creates a grant. Edits change one flag.
  if (edit ? !((typeof automation === 'boolean' && realtime === undefined) ||
               (typeof realtime === 'boolean' && automation === undefined))
           : typeof enabled !== 'boolean' || automation !== undefined || realtime !== undefined) {
    throw new MachineError('MACHINE_TARGET_INVALID');
  }
  if (typeof params.revision !== 'string' || revisions.get(machine) !== params.revision ||
      (grant && (grant.binding !== binding || grant.session !== session)) ||
      (edit && !grant) || (enabled === true && grant)) throw new MachineError('MACHINE_STALE_WATCH');
  if (enabled === false) {
    // Local revocation works even when discovery and SSH are both down.
    revoke(machine);
    revisions.set(machine, randomUUID());
    return watchStatus(machine);
  }
  if (realtime && !bridgeAvailable()) throw new MachineError('MACHINE_BRIDGE_UNAVAILABLE');
  if (!grant && grants.size + pendingGrants.size >= 32) throw new MachineError('MACHINE_OUTPUT_LIMIT');
  const pending = { binding };
  pendingGrants.set(machine, pending);
  try {
    const profile = await remote.boundProfile(params);
    if (pendingGrants.get(machine) !== pending || revisions.get(machine) !== params.revision) throw new MachineError('MACHINE_STALE_WATCH');
    const current = grants.get(machine);
    const next = { machine, session, binding, label: profile.label,
      realtime: realtime ?? current?.realtime ?? false, transport: current?.transport || 'polling',
      transportCode: current?.transportCode || null, automation: automation ?? current?.automation ?? false, grantId: current?.grantId || randomUUID() };
    if (current && next.automation !== current.automation) next.grantId = randomUUID();
    if (next.realtime && !current?.realtime && [...grants.values()].filter(g => g.realtime).length >= 16)
      throw new MachineError('MACHINE_OUTPUT_LIMIT');
    if (current?.realtime && !next.realtime) {
      bridges.stop(machine); watch.streaming(machine, false);
      next.transport = 'polling'; next.transportCode = null;
    }
    watch.set({ ...next, enabled: true, foreground: visiblePanels.size > 0 });
    revisions.set(machine, randomUUID());
    grants.set(machine, next);
    if (next.realtime && !current?.realtime) watch.hint(machine);
    return watchStatus(machine);
  } finally {
    if (pendingGrants.get(machine) === pending) pendingGrants.delete(machine);
  }
}
async function remoteChanges(params) {
  if (!grants.size || !recent.length) return { changes: [] };
  await remote.machines(); // local CLI only: revoked/rebound grants cease to disclose records
  const at = Date.now();
  recent = recent.filter(row => at - row.at < CHANGE_TTL && grants.has(row.machine));
  let selected = recent;
  if (params.receipt !== undefined) selected = selected.filter(row => row.receipt === params.receipt);
  return {
    automation: params.receipt !== undefined && selected.some(row => {
      const grant = grants.get(row.machine);
      return grant?.automation === true && grant.grantId === row.grantId;
    }),
    changes: selected.map(({ receipt, grantId, ...change }) => change)
  };
}

// Full manual snapshots are retained only while their request is in flight.
const viewRequests = new Map();
async function panelSnapshot(params) {
  await remote.boundProfile(params);
  const { machine, binding } = params;
  const grant = grants.get(machine);
  if (params.watchedOnly === true && (!grant || grant.binding !== binding)) throw new MachineError('MACHINE_NOT_FOUND');
  if (!grant) {
    const snapshot = await remote.snapshot(params, { bound: true });
    return { ...snapshot, capturedAt: Date.now(), version: ++snapshotVersion };
  }
  const codes = { auth_required: 'MACHINE_AUTH_REQUIRED', host_key: 'MACHINE_HOST_KEY',
    incompatible: 'MACHINE_INCOMPATIBLE', offline: 'MACHINE_OFFLINE', timeout: 'MACHINE_TIMEOUT',
    invalid: 'MACHINE_INVALID_RESPONSE', disabled: 'MACHINE_NOT_FOUND' };
  if (params.watchedOnly === true && ['auth_required','host_key','incompatible'].includes(watch.status(machine).state)) {
    throw new MachineError(codes[watch.status(machine).state]);
  }
  if (params.watchedOnly !== true && grant.realtime && grant.transportCode) {
    // An individual retry permits a fresh capability check. Global refresh and
    // background hint callbacks never reset authentication/host-key stops.
    bridges.stop(machine); grant.transport = 'polling'; grant.transportCode = null;
    watch.streaming(machine, false);
  }
  const active = viewRequests.get(machine);
  if (active?.grant === grant) return active.promise;
  const view = { grant };
  viewRequests.set(machine, view);
  view.promise = watch.refresh(machine).then(status => {
    if (grants.get(machine) !== grant || status.binding !== binding) throw new MachineError('MACHINE_NOT_FOUND');
    if (!view.snapshot || status.state !== 'online') throw new MachineError(codes[status.state] || 'MACHINE_CLI_FAILED');
    return view.snapshot;
  }).finally(() => { if (viewRequests.get(machine) === view) viewRequests.delete(machine); });
  return view.promise;
}
async function panelRead(params) {
  const { machine, session, binding, pane_id, terminal_id } = params;
  if (typeof pane_id !== 'string' || !pane_id || typeof terminal_id !== 'string' || !terminal_id) {
    throw new MachineError('MACHINE_TARGET_INVALID');
  }
  const identity = { machine, session, binding };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 95000);
  const options = { bound: true, signal: ctrl.signal };
  async function stillSame(fresh) {
    const result = await remote.snapshot(identity, { ...options, fresh });
    if (!result.snapshot.panes.some(p => p.pane_id === pane_id && p.terminal_id === terminal_id)) {
      throw new MachineError('MACHINE_TARGET_INVALID');
    }
  }
  try {
    await stillSame(false);
    const result = await remote.read({ ...identity, pane_id, lines: params.lines, source: 'visible' }, options);
    await stillSame(true);
    return { ...result, terminal_id };
  } catch (e) {
    if (ctrl.signal.aborted) throw new MachineError('MACHINE_TIMEOUT');
    throw e;
  } finally { clearTimeout(timer); }
}

const remoteReads = new Map([
  ['herdr/remote-snapshot', remote.snapshot],
  ['herdr/remote-read', remote.read],
  ['herdr/watch-set', setWatch],
  ['herdr/watch-snapshot', panelSnapshot],
  ['herdr/watch-cache', cachedSnapshot],
  ['herdr/watch-read', panelRead]
]);

const handlers = {
  'herdr/machines': () => remote.machines(),
  'herdr/watch-profiles': profiles,
  'herdr/watch-presence': presence,
  'herdr/watch-stop-all': stopAllWatches,
  'herdr/remote-changes': () => remoteChanges({}),
  'herdr/watch-wake': async params => {
    if (!Array.isArray(params.receipts) || params.receipts.length > 128) return { authorized: false };
    await remoteChanges({}); // purge expired/revoked
    return { authorized: recent.some(row => {
      const grant = grants.get(row.machine);
      return grant?.automation === true && row.grantId === grant.grantId && params.receipts.includes(row.receipt);
    }) };
  },
  'herdr/watch-receipt': params => typeof params.receipt === 'string' ? remoteChanges(params) : { changes: [] },

  async ping() {
    return callOnce('ping', {}, 10000);
  },

  // 面板的「草稿 + 按键」一次调用：按 pane 排队、顺序执行，跨面板不会交错。
  async 'herdr/compose_send'(params) {
    const paneId = String(params && params.pane_id || '');
    if (!paneId) throw new Error('缺少 pane_id');
    const hasText = params && params.text !== undefined && params.text !== null;
    const hasKeys = Boolean(params && Array.isArray(params.keys) && params.keys.length);
    if (!hasText && !hasKeys) throw new Error('缺少 text 或 keys');
    const allowHeld = Boolean(params.allow_held)
      || isHerdrRecoveryKey('pane.send_keys', { keys: params.keys || [] });
    return enqueueHerdrSend(paneId, async function (remaining, deadline) {
      let textSent = false;
      if (hasText) {
        await callOnce('pane.send_text', { pane_id: paneId, text: String(params.text) }, remaining);
        textSent = true;
      }
      if (hasKeys) {
        // 第二段只能用「绝对 deadline 减去第一段耗时」的剩余预算：
        // 不能用出队时的总预算，否则主进程已报结果未知、worker 还在等。
        const left = deadline - Date.now();
        if (left <= 0) {
          const unknown = new Error('HERDR_STAGE=keys HERDR_OUTCOME_UNKNOWN: '
            + '文本已写入，按键阶段预算已耗尽；请先核对终端再决定是否重试。');
          unknown.code = 'HERDR_STAGE_KEYS';
          unknown.textSent = textSent;
          throw unknown;
        }
        try {
          await callOnce('pane.send_keys', { pane_id: paneId, keys: params.keys }, left);
        } catch (error) {
          // 文本已送达但按键失败：必须带阶段标记，面板按「只差按键」处理，
          // 不能把整段草稿当成没发送又粘一遍。
          const detail = String(error && error.message ? error.message : error);
          const wrapped = new Error('HERDR_STAGE=keys ' + detail);
          wrapped.code = 'HERDR_STAGE_KEYS';
          wrapped.textSent = textSent;
          throw wrapped;
        }
      }
      return { pane_id: paneId, mode: hasText && hasKeys ? 'text+keys' : (hasText ? 'text' : 'keys') };
    }, allowHeld, params.timeout_ms);
  },

  async 'herdr/request'(params) {
    const method = String(params.method || '');
    if (!method) throw new Error('缺少 method');
    // 同一 pane 的所有写操作共用一条队列：复合发送与纯按键/提交不会交错。
    if (HERDR_PANE_WRITE_METHODS[method]) {
      const paneId = String((params.params || {}).pane_id || '');
      if (paneId) {
        const allowHeld = isHerdrRecoveryKey(method, params.params || {})
          || Boolean(params.allow_held);
        return enqueueHerdrSend(paneId, function (remaining) {
          return callOnce(method, params.params || {}, remaining);
        }, allowHeld, params.timeout_ms);
      }
    }
    const inner = params.params || {};
    // 除 params.timeout_ms 外，agent.prompt 的等待还挂在 wait.timeout_ms 上
    // （提交提示词 + 等待是一个请求），两处都要算进余量。
    const innerWait = Math.max(
      Number(inner.timeout_ms || 0),
      Number((inner.wait && inner.wait.timeout_ms) || 0)
    );
    // 外层 = 调用方给的上限，但至少比 Herdr 内层等待多留一点余量。
    const requested = Math.max(
      Number(params.timeout_ms || 0),
      innerWait > 0 ? innerWait + WORKER_TIMEOUT_MARGIN_MS : 0
    );
    const timeout = requested > 0 ? Math.min(requested, WORKER_TIMEOUT_MAX_MS) : 0;
    return callOnce(method, inner, timeout || undefined);
  },

  async 'herdr/snapshot'() {
    return callOnce('session.snapshot', {}, 30000);
  },

  async 'herdr/subscribe'() {
    subscription.desired = true;
    try {
      await withSubscriptionLock(async function () {
        await openSubscription();
      });
    } catch (error) {
      scheduleReconnect();
      throw error;
    }
    return { subscribed: true, panes: subscription.paneIds.length };
  },

  async 'herdr/configure'() {
    subscription.desired = true;
    try {
      await withSubscriptionLock(async function () {
        await openSubscription();
      });
    } catch (error) {
      scheduleReconnect();
      throw error;
    }
    return { ok: true };
  },

  async 'herdr/wait-event'(params) {
    const requested = Number(params.timeout_ms || 0);
    const timeoutMs = requested > 0 ? Math.min(requested, 60000) : 60000;
    // timeout_ms 是整次等待的上限，握手重连的耗时也算进去。
    const deadline = Date.now() + timeoutMs;
    // 用户退订过就不能借 wait 把长连接重新打开（否则通知和自动化会自己回来）。
    if (!subscription.desired) {
      const error = new Error('HERDR_UNSUBSCRIBED: 已退订，事件等待需要先订阅（herdr_events mode=subscribe）。');
      error.code = 'HERDR_UNSUBSCRIBED';
      throw error;
    }
    if (!subscription.running) {
      const handshake = withSubscriptionLock(async function () {
        await openSubscription();
      }).catch(function (error) { return { herdrHandshakeError: error }; });
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('timeout: 等待事件超时：' + (params.event || '任意事件'));
      const outcome = await new Promise(function (resolve, reject) {
        const timer = setTimeout(function () {
          reject(new Error('timeout: 等待事件超时：' + (params.event || '任意事件')));
        }, left);
        handshake.then(function (value) { clearTimeout(timer); resolve(value); }, function (error) {
          clearTimeout(timer); reject(error);
        });
      });
      if (outcome && outcome.herdrHandshakeError) throw outcome.herdrHandshakeError;
    }
    const remainingWait = deadline - Date.now();
    if (remainingWait <= 0) {
      throw new Error('timeout: 等待事件超时：' + (params.event || '任意事件'));
    }
    // 续段先回放：上一段超时到这次注册之间的间隙里到达的匹配事件。
    const since = Number(params.since_ms || 0);
    if (since > 0) {
      const cutoff = Date.now() - RECENT_EVENTS_WINDOW_MS;
      for (const entry of recentEvents) {
        if (entry.t < since || entry.t < cutoff) continue;
        const probe = { event: params.event || '', pane_id: params.pane_id || null };
        if (matchesEvent(probe, entry.event, entry.data)) {
          return { event: entry.event, data: entry.data, replayed: true };
        }
      }
    }
    return new Promise(function (resolve, reject) {
      const waiter = {
        event: params.event || '',
        pane_id: params.pane_id || null,
        resolve: resolve,
        reject: reject,
        timer: null
      };
      waiter.timer = setTimeout(function () {
        const index = eventWaiters.indexOf(waiter);
        if (index >= 0) eventWaiters.splice(index, 1);
        // 消息里带 timeout 前缀，上层据此判断「接着等下一段」而不是当失败。
        reject(new Error('timeout: 等待事件超时：' + (waiter.event || '任意事件')));
      }, remainingWait);
      eventWaiters.push(waiter);
    });
  },

  async 'herdr/status'() {
    return {
      subscribed: subscription.running,
      panes: subscription.paneIds.length,
      socket: socketPath()
    };
  },

  async 'herdr/unsubscribe'() {
    subscription.desired = false;
    subscription.attempts = 0;
    if (subscription.retryTimer) {
      clearTimeout(subscription.retryTimer);
      subscription.retryTimer = null;
    }
    if (subscription.refreshTimer) {
      clearTimeout(subscription.refreshTimer);
      subscription.refreshTimer = null;
    }
    await withSubscriptionLock(async function () {
      await closeSubscription();
    });
    return { subscribed: false };
  },

  async 'tmux/available'() {
    try {
      const output = await runTmux(['-V'], 5000);
      return { available: true, version: String(output).trim(), reason: null, message: null };
    } catch (error) {
      if (error.code === 'TMUX_NOT_INSTALLED') {
        return { available: false, version: null, reason: 'not-installed', message: null };
      }
      return {
        available: false,
        version: null,
        reason: 'error',
        message: error && error.message ? error.message : String(error)
      };
    }
  },

  async 'tmux/sessions'() {
    const sessions = await tmuxSessions();
    return { available: true, sessions: sessions };
  },

  async 'tmux/server_pid'() {
    return { server_pid: await tmuxServerPid() };
  },

  async 'tmux/panes'(params) {
    const panes = await tmuxPanes(params && params.session ? String(params.session) : null);
    return { available: true, panes: panes };
  },

  async 'tmux/capture'(params) {
    return tmuxCapture(params && params.target, params && params.lines);
  },

  async 'tmux/send'(params) {
    // 先做廉价的键名校验：不合法的键不该先去查 pane 身份
    // （查不到目标会盖掉真正的原因）。
    if (params && params.keys !== undefined) validateTmuxKeys(params.keys);
    const writeDeadline = Date.now() + (Number(params && params.timeout_ms) > 0 ? Number(params.timeout_ms) : 90000);
    // 同一目标的「文本 + Enter」要串行：面板队列只在各自实例里，
    // 两个窗口/面板同时提交时会 paste(A), paste(B), Enter(A)，
    // 把两条命令拼成一条。锁要放在所有调用方共享的这一层。
    const dest = String((params && params.target) || '');
    const identity = await tmuxQueueKey(dest, params && params.server_pid, writeDeadline);
    const key = identity.key;
    // 发送也用解析后的 pane id：队列等待期间当前 pane 若变了，
    // 原始 session/window 名会写进另一个 pane。
    const sendParams = Object.assign({}, params || {}, { target: identity.paneId });
    // Agent 工具直接发的取消/回车键也要能解冻（它不带面板的 allow_held 标记）。
    const keys = params && Array.isArray(params.keys) ? params.keys : [];
    const recoveryKey = keys.length === 1 && /^(C-c|ctrl\+c|Enter|enter)$/.test(String(keys[0]));
    const allowHeld = Boolean(params && params.allow_held) || recoveryKey;
    return enqueueTmuxSend(key, identity.serverPid, function () {
      return tmuxSend(identity.paneId, sendParams, writeDeadline);
    }, allowHeld, writeDeadline);
  },

  // 提交一行 = 文本 + Enter 的原子任务：两个 RPC 各自排队的话，
  // B 的文本仍可能插到 A 的 Enter 前面。这里把两步放进同一个队列项。
  async 'tmux/submit'(params) {
    const writeDeadline = Date.now() + (Number(params && params.timeout_ms) > 0 ? Number(params.timeout_ms) : 90000);
    const dest = String((params && params.target) || '');
    const identity = await tmuxQueueKey(dest, params && params.server_pid, writeDeadline);
    const key = identity.key;
    const allowHeld = Boolean(params && params.allow_held);
    return enqueueTmuxSend(key, identity.serverPid, async function () {
      try {
        await tmuxSend(identity.paneId, { text: String(params.text) }, writeDeadline);
      } catch (error) {
        // 阶段标记留在 message 里：面板据此区分「文字没进」和「只差回车」。
        const detail = String(error && error.message ? error.message : error);
        // 明确失败（文字没写进去）不冻结：这个 pane 没有未完成的写入，
        // 冻结它会让之后的普通重试被 TMUX_QUEUE_HELD 挡住。
        // 只有结果未知才需要 hold。
        if (/HERDR_OUTCOME_UNKNOWN/.test(detail)) {
          throw new Error('TMUX_STAGE=text ' + detail);
        }
        throw new Error('TMUX_STAGE=text_failed ' + detail);
      }
      if (writeDeadline - Date.now() <= 0) {
        throw new Error('TMUX_STAGE=enter HERDR_OUTCOME_UNKNOWN: 文本已写入，回车阶段预算已耗尽；请先核对终端再决定是否重试。');
      }
      try {
        await tmuxSend(identity.paneId, { keys: ['Enter'] }, writeDeadline);
      } catch (error) {
        throw new Error('TMUX_STAGE=enter ' + String(error && error.message ? error.message : error));
      }
      return { target: dest, mode: 'submitted' };
    }, allowHeld);
  }
};

// 队列键带 tmux server pid：%0 在新 server 中与旧 server 的 %0 不是同一 pane。
// 旧 Promise 不尝试删除（Promise 链已被旧调用捕获），而是在出队时验证代次。
const tmuxSendQueues = {};

async function tmuxQueueKey(dest, expectedServerPid, deadline) {
  const serverPid = await tmuxServerPid(deadline ? tmuxStepBudget(deadline) : undefined);
  if (!serverPid) {
    const wrapped = new Error('TMUX_TARGET_UNRESOLVED: 无法确认 tmux server 代次。');
    wrapped.code = 'TMUX_TARGET_UNRESOLVED';
    throw wrapped;
  }
  // 面板把它选中 pane 时的 server 代次一起带来：server 重启复用 %N 之后，
  // 面板还没刷新出来的这次写入不能打到新 server 的同名 pane 上。
  if (expectedServerPid !== undefined && expectedServerPid !== null
      && String(expectedServerPid) !== String(serverPid)) {
    const wrapped = new Error('TMUX_TARGET_UNRESOLVED: tmux server 已更换，'
      + '面板当前选中的 pane 已不存在，请刷新后重新选择。');
    wrapped.code = 'TMUX_TARGET_UNRESOLVED';
    throw wrapped;
  }
  let paneId = '';
  try {
    const stdout = await runTmux(['display-message', '-p', '-t', dest, '#{pane_id}'], deadline ? tmuxStepBudget(deadline) : undefined);
    paneId = String(stdout || '').trim();
  } catch (error) {
    // 解析失败时不能退回原始 target：那样同一 pane 会被分到两条队列，
    // 另一个写入就能插进本次「文本 + Enter」之间。宁可停止写入。
    const wrapped = new Error('TMUX_TARGET_UNRESOLVED: 无法确认写入目标的 pane 身份（'
      + dest + '）：' + String(error && error.message ? error.message : error));
    wrapped.code = 'TMUX_TARGET_UNRESOLVED';
    throw wrapped;
  }
  if (!paneId) {
    const wrapped = new Error('TMUX_TARGET_UNRESOLVED: 写入目标没有返回 pane id（' + dest + '）。');
    wrapped.code = 'TMUX_TARGET_UNRESOLVED';
    throw wrapped;
  }
  return { paneId: paneId, serverPid: serverPid, key: String(serverPid) + ':' + paneId };
}

// 上一次写操作结果未知时，同一 pane 的后续写必须停住：
// 文本可能已经粘进终端，继续写入会拼出错误命令。只有用户显式取消
// （Ctrl+C）或补发回车（allowHeld）才放行，成功后解冻。
const tmuxQueueHolds = {};

function tmuxQueueExpired() {
  const expired = new Error('TMUX_QUEUE_EXPIRED: 这次写入还在排队时预算已用完，尚未发出，可以重新提交。');
  expired.code = 'TMUX_QUEUE_EXPIRED';
  return expired;
}

function enqueueTmuxSend(dest, serverPid, task, allowHeld, writeDeadline) {
  if (tmuxQueueHolds[dest] && !allowHeld) {
    const held = new Error('TMUX_QUEUE_HELD: 这个 pane 上一次写操作结果未知，'
      + '请先核对终端，用 Ctrl+C 取消那行或补发回车后再写入。');
    held.code = 'TMUX_QUEUE_HELD';
    return Promise.reject(held);
  }
  // 出队时再检查一次冻结：入队时的检查发生在前一个请求完成之前，
  // 前一个请求随后以「结果未知」结束的话，这一项不能接着写。
  async function dequeued() {
    if (writeDeadline - Date.now() <= 0) throw tmuxQueueExpired();
    // 旧 server 上排队的 Promise 即使仍被引用，出队时也不得向新 server
    // 复用的 pane id 写入。
    const currentServerPid = await tmuxServerPid();
    if (!currentServerPid || currentServerPid !== serverPid) {
      const stale = new Error('TMUX_TARGET_UNRESOLVED: tmux server 已更换，旧写入已取消。');
      stale.code = 'TMUX_TARGET_UNRESOLVED';
      throw stale;
    }
    if (tmuxQueueHolds[dest] && !allowHeld) {
      const held = new Error('TMUX_QUEUE_HELD: 这个 pane 上一次写操作结果未知，'
        + '请先核对终端，用 Ctrl+C 取消那行或补发回车后再写入。');
      held.code = 'TMUX_QUEUE_HELD';
      throw held;
    }
    return task();
  }
  const run = (tmuxSendQueues[dest] || Promise.resolve()).then(dequeued, dequeued);
  tmuxSendQueues[dest] = run.then(
    function () { if (allowHeld) delete tmuxQueueHolds[dest]; },
    function (error) {
      const detail = String(error && error.message ? error.message : error);
      // TMUX_STAGE=text_failed 是明确失败，不冻结；keys 阶段文本已在终端，要冻结。
      if (/HERDR_OUTCOME_UNKNOWN|TMUX_STAGE=enter|TMUX_STAGE=text( |$)|TMUX_STAGE=keys/.test(detail)) {
        tmuxQueueHolds[dest] = detail;
      }
    }
  );
  return run;
}

const input = readline.createInterface({ input: process.stdin });
input.on('line', async function (line) {
  let request;
  try {
    request = JSON.parse(line);
  } catch (error) {
    fail(null, -32700, 'Parse error');
    return;
  }
  const params = request.params || {};
  const remoteRead = remoteReads.get(request.method);
  // A selector must never reach the generic socket RPC, local write queues or tmux.
  const foreignIdentity = obj => obj && (obj.machineId !== undefined || obj.binding !== undefined || obj.sessionId !== undefined);
  if ((!remoteRead && foreignIdentity(params)) || foreignIdentity(params.params)
      || (!remoteRead && params.machine !== undefined && params.machine !== 'local')
      || (params.params?.machine !== undefined && params.params.machine !== 'local')) {
    fail(request.id, -32602, 'MACHINE_NOT_SUPPORTED');
    return;
  }
  const handler = remoteRead || (Object.hasOwn(handlers, request.method) && handlers[request.method]);
  if (!handler) {
    fail(request.id, -32601, 'Method not found: ' + request.method);
    return;
  }
  try {
    const result = await handler(params);
    reply({ jsonrpc: '2.0', id: request.id, result: result });
  } catch (error) {
    if (remoteRead || ['herdr/machines', 'herdr/watch-profiles', 'herdr/remote-changes', 'herdr/watch-receipt'].includes(request.method)) {
      fail(request.id, -32000, error instanceof MachineError ? error.code : 'MACHINE_CLI_FAILED');
      return;
    }
    fail(request.id, -32000, error && error.message ? error.message : String(error));
  }
});

function stopRemote() {
  clearTimeout(presenceTimer);
  visiblePanels.clear(); revisions.clear();
  clearTimeout(expiryTimer);
  clearTimeout(cacheTimer);
  panelCache.clear();
  void bridges.close();
  watch.close();
  viewRequests.clear();
  remote.close();
  grants.clear(); pendingGrants.clear(); recent = [];
}
input.on('close', stopRemote);
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { stopRemote(); process.exit(0); });
process.on('exit', function () {
  stopRemote();
  if (subscription.socket) {
    try { subscription.socket.destroy(); } catch (error) { void error; }
  }
});
