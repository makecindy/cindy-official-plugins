const PROBE_PROMPT = 'Reply with OK only.';
const DIRECT_PROBE_AGENTS = new Set(['claude-code', 'codex', 'pi']);
const POLL_INTERVAL_MS = 600;
const TASK_PROBE_TIMEOUT_MS = 45000;
const TERMINAL_RUN_STATUSES = new Set(['completed', 'failed', 'cancelled', 'canceled', 'error', 'interrupted', 'stopped']);

let sequence = 0;

const COPY = {
  en: {
    connected: 'Connected',
    connectedWithLatency: 'Connected · {latency}',
    failed: 'Connection failed',
    unsupported: 'Unsupported',
    invalidTarget: 'Missing required model target (providerId, modelId, agent).',
    remoteUnsupported: 'This Cindy version does not support testing remote or shared models from plugins. Update Cindy and try again.',
    tasksUnavailable: 'Unable to run a background verification task on this Cindy version.',
    timeout: 'Timed out waiting for the model to respond. Check your network or provider status and retry.',
    cancelled: 'Connection test was cancelled.',
    directOkDetail: 'Verified with a minimal direct probe request.',
    taskOkDetail: 'Verified with an isolated background short turn.',
    archiveWarning: 'Background test task could not be archived.',
    unknownTool: 'Unknown tool: {tool}',
    err_AUTH_INVALID: 'Authentication failed. Check or update your API key / login credentials.',
    err_MODEL_NOT_FOUND: 'Model was not found or is not enabled for this connection.',
    err_RATE_LIMITED: 'Rate limited or quota exhausted. Try again later or check your plan.',
    err_TIMEOUT: 'Request timed out before the upstream responded.',
    err_NETWORK: 'Network connection failed. Check your network or proxy settings.',
    err_UPSTREAM_ERROR: 'Upstream returned a server error. Try again later.',
    err_PROBE_REFUSED: 'The model refused the probe prompt.',
    err_PROBE_NO_OUTPUT: 'The upstream responded without generating output text.',
    err_INVALID_PROBE_RESPONSE: 'The upstream returned an unexpected response format.',
  },
  'zh-CN': {
    connected: '连接成功',
    connectedWithLatency: '连接成功 · {latency}',
    failed: '连接失败',
    unsupported: '暂不支持',
    invalidTarget: '缺少必填的模型参数（providerId、modelId、agent）。',
    remoteUnsupported: '当前 Cindy 版本不支持通过插件测试远程电脑或他人分享的模型，请更新 Cindy 后重试。',
    tasksUnavailable: '当前 Cindy 版本无法发起后台验证任务，请更新 Cindy 后重试。',
    timeout: '等待模型响应超时，请检查网络或供应商状态后重试。',
    cancelled: '本次连接测试已取消。',
    directOkDetail: '已通过极短直连探活验证，模型可正常响应。',
    taskOkDetail: '已通过后台隐藏短对话验证，模型可正常响应。',
    archiveWarning: '后台测试任务未能归档。',
    unknownTool: '未知工具：{tool}',
    err_AUTH_INVALID: '鉴权失败，请检查或更新当前连接的 API Key 或登录状态。',
    err_MODEL_NOT_FOUND: '当前连接未开通该模型或模型 ID 不存在，请核对模型权限。',
    err_RATE_LIMITED: '触发限流或额度不足，请稍后重试或检查套餐余额。',
    err_TIMEOUT: '请求超时，请检查网络连接或代理设置后重试。',
    err_NETWORK: '网络连接失败，无法到达上游接口，请检查网络或代理设置。',
    err_UPSTREAM_ERROR: '上游服务返回异常，请稍后重试。',
    err_PROBE_REFUSED: '模型拒绝了测试请求。',
    err_PROBE_NO_OUTPUT: '上游已响应但未返回有效输出内容。',
    err_INVALID_PROBE_RESPONSE: '上游返回了无法解析的响应格式。',
  },
  ja: {
    connected: '接続成功',
    connectedWithLatency: '接続成功 · {latency}',
    failed: '接続失敗',
    unsupported: '未対応',
    invalidTarget: '必要なモデル情報（providerId、modelId、agent）が不足しています。',
    remoteUnsupported: '現在の Cindy ではリモートまたは共有モデルのプラグイン検証に対応していません。Cindy を更新してください。',
    tasksUnavailable: '現在の Cindy ではバックグラウンド検証タスクを開始できません。',
    timeout: 'モデルの応答がタイムアウトしました。ネットワークやプロバイダーの状態を確認して再試行してください。',
    cancelled: '接続テストはキャンセルされました。',
    directOkDetail: '最小限の直接プローブで応答を確認しました。',
    taskOkDetail: '隔離されたバックグラウンドの短いターンで応答を確認しました。',
    archiveWarning: 'バックグラウンドのテストタスクをアーカイブできませんでした。',
    unknownTool: '不明なツール：{tool}',
    err_AUTH_INVALID: '認証に失敗しました。API キーまたはログイン状態を確認してください。',
    err_MODEL_NOT_FOUND: 'この接続では対象モデルが利用できないか、モデル ID が見つかりません。',
    err_RATE_LIMITED: 'レート制限またはクォータ上限に達しました。しばらくしてから再試行してください。',
    err_TIMEOUT: 'アップストリームの応答がタイムアウトしました。',
    err_NETWORK: 'ネットワーク接続に失敗しました。接続やプロキシ設定を確認してください。',
    err_UPSTREAM_ERROR: 'アップストリーム側でエラーが発生しました。しばらくしてから再試行してください。',
    err_PROBE_REFUSED: 'モデルがプローブ要求を拒否しました。',
    err_PROBE_NO_OUTPUT: 'アップストリームから出力テキストが返されませんでした。',
    err_INVALID_PROBE_RESPONSE: 'アップストリームの応答形式を解釈できませんでした。',
  },
  ko: {
    connected: '연결 성공',
    connectedWithLatency: '연결 성공 · {latency}',
    failed: '연결 실패',
    unsupported: '지원되지 않음',
    invalidTarget: '필수 모델 정보(providerId, modelId, agent)가 누락되었습니다.',
    remoteUnsupported: '현재 Cindy 버전에서는 플러그인으로 원격 또는 공유 모델을 테스트할 수 없습니다. Cindy를 업데이트해 주세요.',
    tasksUnavailable: '현재 Cindy 버전에서는 백그라운드 확인 작업을 시작할 수 없습니다.',
    timeout: '모델 응답 대기 시간이 초과되었습니다. 네트워크 또는 공급자 상태를 확인한 뒤 다시 시도하세요.',
    cancelled: '연결 테스트가 취소되었습니다.',
    directOkDetail: '최소 직접 프로브 요청으로 정상 응답을 확인했습니다.',
    taskOkDetail: '격리된 백그라운드 짧은 대화로 정상 응답을 확인했습니다.',
    archiveWarning: '백그라운드 테스트 작업을 보관하지 못했습니다.',
    unknownTool: '알 수 없는 도구: {tool}',
    err_AUTH_INVALID: '인증에 실패했습니다. API 키 또는 로그인 상태를 확인하세요.',
    err_MODEL_NOT_FOUND: '현재 연결에서 해당 모델을 찾을 수 없거나 권한이 활성화되지 않았습니다.',
    err_RATE_LIMITED: '요청 한도 또는 할당량에 도달했습니다. 잠시 후 다시 시도하거나 요금제를 확인하세요.',
    err_TIMEOUT: '업스트림 응답 시간이 초과되었습니다.',
    err_NETWORK: '네트워크 연결에 실패했습니다. 네트워크 또는 프록시 설정을 확인하세요.',
    err_UPSTREAM_ERROR: '업스트림 서버 오류가 발생했습니다. 잠시 후 다시 시도하세요.',
    err_PROBE_REFUSED: '모델이 프로브 요청을 거부했습니다.',
    err_PROBE_NO_OUTPUT: '업스트림이 유효한 출력 없이 응답했습니다.',
    err_INVALID_PROBE_RESPONSE: '업스트림 응답 형식을 해석할 수 없습니다.',
  },
};

function normalizeLocale(raw) {
  if (typeof raw !== 'string') return 'en';
  const value = raw.trim().toLowerCase();
  if (value.startsWith('zh')) return 'zh-CN';
  if (value.startsWith('ja')) return 'ja';
  if (value.startsWith('ko')) return 'ko';
  return 'en';
}

function formatCopy(locale, key, vars) {
  const table = COPY[locale] || COPY.en;
  let text = table[key] || COPY.en[key] || key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}

function formatLatency(ms) {
  const rounded = Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : 0;
  return rounded >= 1000 ? `${(rounded / 1000).toFixed(1)} s` : `${rounded} ms`;
}

function nextProbeId() {
  sequence += 1;
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `probe-${Date.now()}-${sequence}`;
}

async function resolveLocale(runtime) {
  try {
    const ctx = await runtime.request({ kind: 'app-context' });
    const context = ctx?.context ?? ctx;
    return normalizeLocale(context?.uiLocale ?? context?.locale);
  } catch {
    return 'en';
  }
}

function normalizeTarget(args) {
  if (!args || typeof args !== 'object') return null;
  const source = args.model && typeof args.model === 'object' ? args.model : args;
  const providerId = typeof source.providerId === 'string' ? source.providerId.trim() : '';
  const modelId = typeof source.modelId === 'string' ? source.modelId.trim() : '';
  const agent = typeof source.agent === 'string' ? source.agent.trim() : '';
  if (!providerId || !modelId || !['claude-code', 'codex', 'pi', 'acp'].includes(agent)) {
    return null;
  }
  return {
    providerId,
    modelId,
    agent,
    providerName: typeof source.providerName === 'string' ? source.providerName.trim() : undefined,
    modelName: typeof source.modelName === 'string' ? source.modelName.trim() : undefined,
    agentDeviceId: typeof source.agentDeviceId === 'string' && source.agentDeviceId.trim()
      ? source.agentDeviceId.trim()
      : undefined,
    effort: typeof source.effort === 'string' && source.effort.trim() ? source.effort.trim() : undefined,
    fast: typeof source.fast === 'boolean' || source.fast === 'ultrafast' ? source.fast : undefined,
  };
}

function parseMcpJsonResult(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.structuredContent && typeof raw.structuredContent === 'object') {
    return raw.structuredContent;
  }
  if (Array.isArray(raw.content)) {
    for (const block of raw.content) {
      if (block && block.type === 'text' && typeof block.text === 'string') {
        try {
          return JSON.parse(block.text);
        } catch {
          continue;
        }
      }
    }
  }
  return raw;
}

function failure(locale, method, key = 'failed') {
  return { status: 'error', method, summary: formatCopy(locale, 'failed'), detail: formatCopy(locale, key) };
}

function success(locale, method, latencyMs) {
  return {
    status: 'ok', method, latencyMs,
    summary: formatCopy(locale, 'connectedWithLatency', { latency: formatLatency(latencyMs) }),
    detail: formatCopy(locale, method === 'direct-probe' ? 'directOkDetail' : 'taskOkDetail'),
  };
}

async function directProbe(runtime, target, locale, callId) {
  const raw = await runtime.host.call('model-probe', 'probe', {
    providerId: target.providerId, modelId: target.modelId, agent: target.agent,
  }, { callId });
  const result = parseMcpJsonResult(raw);
  const error = failure(locale, 'direct-probe');
  if (raw?.isError === true || !result) return error;
  if (result.ok === false && result.supported === false && result.code === 'UNSUPPORTED_PROVIDER') return null;
  if (result.supported !== true || !Number.isFinite(result.latencyMs) || result.latencyMs < 0) return error;
  if (result.ok === true) return success(locale, 'direct-probe', Math.round(result.latencyMs));
  const key = 'err_' + result.code;
  if (Object.hasOwn(COPY.en, key)) {
    error.code = result.code;
    error.detail = formatCopy(locale, key);
  }
  return error;
}

function sameTarget(config, route) {
  return config && ['agentKind', 'providerId', 'model', 'agentDeviceId'].every(key => config[key] === route[key]);
}

function interruptible(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function cleanupTask(tasks, taskId, probeId, runId, pending) {
  for (let attempt = 0; ; attempt++) {
    if (pending) {
      try {
        if (!runId) {
          const runs = await tasks.listRuns({ taskId });
          runId = runs.items.find(run => !TERMINAL_RUN_STATUSES.has(run.status))?.runId;
        }
        if (runId) {
          await tasks.cancel({ runId, requestKey: 'model-probe:cancel:' + probeId });
          pending = false;
        }
      } catch {
        // A run may already have ended. Only an idle task can be archived.
      }
    }
    try {
      await tasks.archive({ taskId });
      return;
    } catch (error) {
      if (attempt >= 20 || (error.code !== 'TASK_BUSY' && !error.retryable)) throw error;
      await wait(250);
    }
  }
}

async function hiddenProbe(runtime, target, locale, signal, callId) {
  const tasks = runtime.tasks;
  const method = 'hidden-task';
  const error = failure(locale, method);
  const caps = await tasks?.capabilities?.().catch(() => null);
  if (caps?.hiddenTasks !== true || (target.agentDeviceId && caps.remoteRoutes !== true) ||
      !['create', 'send', 'getRun', 'cancel', 'archive', 'listRuns'].every(key => typeof tasks[key] === 'function')) {
    return {
      status: 'unsupported', method, summary: formatCopy(locale, 'unsupported'),
      detail: formatCopy(locale, target.agentDeviceId && caps?.remoteRoutes !== true ? 'remoteUnsupported' : 'tasksUnavailable'),
    };
  }
  signal.throwIfAborted();
  const probeId = nextProbeId();
  const route = {
    providerId: target.providerId, model: target.modelId,
    agentKind: target.agent === 'claude-code' ? 'cc' : target.agent,
    effort: target.effort ?? '', fastMode: target.agent === 'acp' ? false : target.fast ?? false,
    ...(target.agentDeviceId ? { agentDeviceId: target.agentDeviceId } : {}),
  };
  const started = Date.now();
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), TASK_PROBE_TIMEOUT_MS);
  const stop = AbortSignal.any([signal, deadline.signal]);
  let taskId;
  let runId;
  let pending = false;
  const runProbe = async () => {
    try {
      const created = await tasks.create({
        requestKey: 'model-probe:create:' + probeId,
        title: ('Model Probe · ' + (target.modelName || target.modelId)).slice(0, 100),
        route, isolatedWorkspace: true, hidden: true, callId,
      });
      taskId = created?.taskId;
      stop.throwIfAborted();
      if (!taskId || created.hidden !== true || !Number.isSafeInteger(created.revision) ||
          !sameTarget(created.resolvedConfig, route)) return error;
      pending = true;
      const sent = await tasks.send({
        taskId, expectedRevision: created.revision,
        requestKey: 'model-probe:send:' + probeId, text: PROBE_PROMPT,
      });
      runId = sent?.runId;
      if (!runId || sent.taskId !== taskId || !sameTarget(sent.acceptedConfig, route)) return error;
      for (;;) {
        stop.throwIfAborted();
        const run = await interruptible(tasks.getRun({ runId }), stop);
        stop.throwIfAborted();
        if (run?.runId !== runId || run.taskId !== taskId || !sameTarget(run.acceptedConfig, route)) return error;
        if (TERMINAL_RUN_STATUSES.has(run.status)) {
          pending = false;
          return run.status === 'completed' && !run.error
            ? success(locale, method, Math.max(0, Date.now() - started)) : error;
        }
        if (!['queued', 'running', 'stopping', 'reconciling'].includes(run.status)) return error;
        await interruptible(wait(POLL_INTERVAL_MS), stop);
      }
    } catch {
      return deadline.signal.aborted ? { ...failure(locale, method, 'timeout'), code: 'TIMEOUT' } : error;
    }
  };

  let outcome;
  try {
    outcome = await runProbe();
  } finally {
    clearTimeout(timer);
  }
  if (taskId) {
    try {
      await cleanupTask(tasks, taskId, probeId, runId, pending);
    } catch {
      return { ...outcome, detail: outcome.detail + '\n' + formatCopy(locale, 'archiveWarning') };
    }
  }
  return outcome;
}

async function handleListModels(args) {
  if (typeof fetch !== 'function') {
    return { ok: false, errorCode: 'HOST_NOT_READY', models: [] };
  }
  const deviceId = typeof args?.agentDeviceId === 'string' && args.agentDeviceId.trim()
    ? args.agentDeviceId.trim()
    : '';
  const url = deviceId
    ? `/agent-models?agent_device_id=${encodeURIComponent(deviceId)}`
    : '/agent-models';
  const response = await fetch(url);
  if (!response?.ok) {
    return { ok: false, status: response?.status ?? 0, models: [] };
  }
  const data = await response.json();
  if (!Array.isArray(data?.models) || (deviceId && data.agentDeviceId !== deviceId)) {
    return { ok: false, errorCode: 'INVALID_CATALOG', models: [] };
  }
  const includeHidden = args?.includeHidden === true;
  const query = typeof args?.query === 'string' ? args.query.trim().toLowerCase() : '';
  const providerFilter = typeof args?.providerId === 'string' ? args.providerId.trim() : '';

  const models = (Array.isArray(data?.models) ? data.models : [])
    .filter((item) => {
      if (!includeHidden && item.visible === false) return false;
      if (providerFilter && item.providerId !== providerFilter) return false;
      if (query) {
        const hay = `${item.name || ''} ${item.id || ''} ${item.providerName || ''} ${item.providerId || ''}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    })
    .map((item) => ({
      providerId: item.providerId,
      providerName: item.providerName,
      modelId: item.id,
      modelName: item.name,
      agent: item.agent,
      ...(deviceId ? { agentDeviceId: deviceId } : {}),
      ...(item.defaultEffort ? { defaultEffort: item.defaultEffort } : {}),
    }));

  return {
    ok: true,
    models,
    ...(Array.isArray(data?.locations) ? { locations: data.locations } : {}),
    ...(data?.supportsRemoteRoutes === true ? { supportsRemoteRoutes: true } : {}),
  };
}

const activeCalls = new Map();
const activeTargets = new Set();

async function probe(runtime, msg, signal) {
  const target = normalizeTarget(msg.args);
  const locale = await resolveLocale(runtime);
  signal.throwIfAborted();
  if (!target) return failure(locale, undefined, 'invalidTarget');
  const key = JSON.stringify([target.agentDeviceId, target.providerId, target.modelId, target.agent]);
  if (activeTargets.has(key)) return failure(locale);
  activeTargets.add(key);
  try {
    if (!target.agentDeviceId && DIRECT_PROBE_AGENTS.has(target.agent)) {
      const result = await directProbe(runtime, target, locale, msg.callId);
      if (result) return result;
    }
    signal.throwIfAborted();
    return await hiddenProbe(runtime, target, locale, signal, msg.callId);
  } catch {
    return failure(locale);
  } finally {
    activeTargets.delete(key);
  }
}

cindy.onHostMessage(async msg => {
  if (msg?.type === 'tool-cancel') {
    activeCalls.get(msg.callId)?.abort();
    return;
  }
  if (msg?.type !== 'tool-call') return;
  const { callId, tool } = msg;
  const controller = new AbortController();
  activeCalls.set(callId, controller);
  let reply;
  try {
    if (tool !== 'list_models' && tool !== 'test_model_connection') throw new Error('UNKNOWN_TOOL');
    const result = tool === 'list_models'
      ? await handleListModels(msg.args)
      : await probe(cindy, msg, controller.signal);
    reply = { ok: true, result };
  } catch {
    reply = { ok: false, errorCode: 'MODEL_PROBE_ERROR', message: COPY.en.failed };
  } finally {
    activeCalls.delete(callId);
  }
  if (!controller.signal.aborted) await cindy.send({ type: 'tool-result', callId, ...reply });
});
