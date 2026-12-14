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
    if (typeof runtime.request === 'function') {
      const ctx = await runtime.request({ kind: 'app-context' });
      const locale = ctx?.context?.locale || ctx?.locale;
      if (locale) return normalizeLocale(locale);
    }
  } catch {
    // Fall through to HTTP /app-context lookup.
  }
  try {
    const fetchImpl = runtime.fetch || (typeof fetch === 'function' ? fetch : null);
    if (fetchImpl) {
      const response = await fetchImpl('/app-context');
      if (response?.ok) {
        const ctx = await response.json();
        const locale = ctx?.context?.locale || ctx?.locale;
        if (locale) return normalizeLocale(locale);
      }
    }
  } catch {
    // Fall back to English when host context is unavailable.
  }
  return 'en';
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

function describeProbeError(locale, code, detail, status) {
  const mapped = code ? formatCopy(locale, `err_${code}`) : '';
  const hasMapped = code && mapped !== `err_${code}`;
  const cleanDetail = typeof detail === 'string' ? detail.trim() : '';
  if (hasMapped && cleanDetail && cleanDetail !== code) {
    return `${mapped} (${cleanDetail})`;
  }
  if (hasMapped) return mapped;
  if (cleanDetail) return cleanDetail;
  if (typeof status === 'number' && Number.isFinite(status)) {
    return `HTTP ${status}`;
  }
  return formatCopy(locale, 'failed');
}

async function tryDirectHostProbe(runtime, target, locale) {
  if (target.agentDeviceId || !DIRECT_PROBE_AGENTS.has(target.agent)) {
    return { attempted: false };
  }
  if (typeof runtime.host?.call !== 'function') {
    return { attempted: false };
  }
  const started = Date.now();
  let raw;
  try {
    raw = await runtime.host.call('model-probe', 'probe', {
      providerId: target.providerId,
      modelId: target.modelId,
      agent: target.agent,
    });
  } catch {
    return { attempted: false };
  }
  const parsed = parseMcpJsonResult(raw);
  if (!parsed || typeof parsed !== 'object') {
    return { attempted: false };
  }
  if (raw?.isError === true) {
    const code = parsed.errorCode;
    if (
      code === 'HOST_NOT_READY' ||
      code === 'PERMISSION_DENIED' ||
      code === 'UNKNOWN_TOOL' ||
      code === 'UNSUPPORTED_CAPABILITY'
    ) {
      return { attempted: false };
    }
  }
  if (parsed.supported === false) {
    return { attempted: false };
  }
  if (typeof parsed.ok !== 'boolean') {
    return { attempted: false };
  }
  const latencyMs = typeof parsed.latencyMs === 'number' && Number.isFinite(parsed.latencyMs)
    ? Math.max(0, Math.round(parsed.latencyMs))
    : Math.max(0, Date.now() - started);

  if (parsed.ok) {
    return {
      attempted: true,
      result: {
        status: 'ok',
        method: 'direct-probe',
        latencyMs,
        summary: formatCopy(locale, 'connectedWithLatency', { latency: formatLatency(latencyMs) }),
        detail: formatCopy(locale, 'directOkDetail'),
      },
    };
  }
  const detail = describeProbeError(locale, parsed.code, parsed.detail, parsed.status);
  return {
    attempted: true,
    result: {
      status: 'error',
      method: 'direct-probe',
      latencyMs,
      ...(typeof parsed.code === 'string' ? { code: parsed.code } : {}),
      ...(typeof parsed.status === 'number' ? { httpStatus: parsed.status } : {}),
      summary: formatCopy(locale, 'failed'),
      detail,
    },
  };
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractRunError(run, locale) {
  if (!run || typeof run !== 'object') return formatCopy(locale, 'failed');
  const raw = [run.error, run.errorMessage, run.message, run.reason]
    .find((item) => typeof item === 'string' && item.trim());
  if (raw) return raw.trim();
  if (run.error && typeof run.error === 'object' && typeof run.error.message === 'string' && run.error.message.trim()) {
    return run.error.message.trim();
  }
  return formatCopy(locale, 'failed');
}

async function runHiddenTaskProbe(runtime, target, locale, options = {}) {
  const pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? TASK_PROBE_TIMEOUT_MS;
  const sleep = options.sleep ?? waitMs;
  const tasks = runtime.tasks;
  if (!tasks || typeof tasks.create !== 'function' || typeof tasks.send !== 'function' || typeof tasks.getRun !== 'function') {
    return {
      status: 'unsupported',
      method: 'hidden-task',
      summary: formatCopy(locale, 'unsupported'),
      detail: formatCopy(locale, 'tasksUnavailable'),
    };
  }

  let caps = {};
  if (typeof tasks.capabilities === 'function') {
    try {
      caps = (await tasks.capabilities()) || {};
    } catch {
      caps = {};
    }
  }
  if (target.agentDeviceId && caps.remoteRoutes !== true) {
    return {
      status: 'unsupported',
      method: 'hidden-task',
      summary: formatCopy(locale, 'unsupported'),
      detail: formatCopy(locale, 'remoteUnsupported'),
    };
  }

  const probeId = nextProbeId();
  const route = {
    providerId: target.providerId,
    model: target.modelId,
    agent: target.agent,
    ...(target.effort ? { effort: target.effort } : {}),
    ...(target.fast !== undefined ? { fast: target.fast } : {}),
    ...(target.agentDeviceId ? { agentDeviceId: target.agentDeviceId } : {}),
  };

  const started = Date.now();
  let taskId = null;
  let runId = null;
  let reachedTerminal = false;
  try {
    const created = await tasks.create({
      requestKey: `model-probe:create:${probeId}`,
      title: `Model Probe · ${target.modelName || target.modelId}`,
      route,
      isolatedWorkspace: true,
      ...(caps.hiddenTasks === true ? { hidden: true } : {}),
    });
    if (!created || !created.taskId) {
      return {
        status: 'error',
        method: 'hidden-task',
        latencyMs: Math.max(0, Date.now() - started),
        summary: formatCopy(locale, 'failed'),
        detail: extractRunError(created, locale),
      };
    }
    taskId = created.taskId;

    const sent = await tasks.send({
      taskId,
      ...(Number.isSafeInteger(created.revision) ? { expectedRevision: created.revision } : {}),
      requestKey: `model-probe:send:${probeId}`,
      text: PROBE_PROMPT,
    });
    runId = sent?.runId || null;
    if (!runId) {
      reachedTerminal = true;
      return {
        status: 'error',
        method: 'hidden-task',
        latencyMs: Math.max(0, Date.now() - started),
        summary: formatCopy(locale, 'failed'),
        detail: extractRunError(sent, locale),
      };
    }

    const deadline = started + timeoutMs;
    while (Date.now() < deadline) {
      const run = await tasks.getRun({ runId });
      const status = typeof run?.status === 'string' ? run.status.toLowerCase() : '';
      if (TERMINAL_RUN_STATUSES.has(status)) {
        reachedTerminal = true;
        const latencyMs = Math.max(0, Date.now() - started);
        if (status === 'completed') {
          return {
            status: 'ok',
            method: 'hidden-task',
            latencyMs,
            summary: formatCopy(locale, 'connectedWithLatency', { latency: formatLatency(latencyMs) }),
            detail: formatCopy(locale, 'taskOkDetail'),
          };
        }
        if (status === 'cancelled' || status === 'canceled') {
          return {
            status: 'error',
            method: 'hidden-task',
            latencyMs,
            code: 'CANCELLED',
            summary: formatCopy(locale, 'failed'),
            detail: formatCopy(locale, 'cancelled'),
          };
        }
        return {
          status: 'error',
          method: 'hidden-task',
          latencyMs,
          summary: formatCopy(locale, 'failed'),
          detail: extractRunError(run, locale),
        };
      }
      await sleep(pollIntervalMs);
    }

    if (typeof tasks.cancel === 'function') {
      try {
        await tasks.cancel({ runId, requestKey: `model-probe:cancel:${probeId}` });
      } catch {
        // Best-effort cancellation on timeout.
      }
    }
    return {
      status: 'error',
      method: 'hidden-task',
      latencyMs: Math.max(0, Date.now() - started),
      code: 'TIMEOUT',
      summary: formatCopy(locale, 'failed'),
      detail: formatCopy(locale, 'timeout'),
    };
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - started);
    if (runId && typeof tasks.cancel === 'function') {
      try {
        await tasks.cancel({ runId, requestKey: `model-probe:cancel:${probeId}` });
      } catch {
        // Best-effort cleanup.
      }
    }
    return {
      status: 'error',
      method: 'hidden-task',
      latencyMs,
      summary: formatCopy(locale, 'failed'),
      detail: error instanceof Error && error.message ? error.message : formatCopy(locale, 'failed'),
    };
  } finally {
    if (taskId && reachedTerminal && typeof tasks.archive === 'function') {
      try {
        await tasks.archive({ taskId });
      } catch {
        // Best-effort cleanup of completed temporary probe task.
      }
    }
  }
}

async function handleListModels(runtime, args) {
  const fetchImpl = runtime.fetch || (typeof fetch === 'function' ? fetch : null);
  if (!fetchImpl) {
    return { ok: false, errorCode: 'HOST_NOT_READY', models: [] };
  }
  const deviceId = typeof args?.agentDeviceId === 'string' && args.agentDeviceId.trim()
    ? args.agentDeviceId.trim()
    : '';
  const url = deviceId
    ? `/agent-models?agent_device_id=${encodeURIComponent(deviceId)}`
    : '/agent-models';
  const response = await fetchImpl(url);
  if (!response?.ok) {
    return { ok: false, status: response?.status ?? 0, models: [] };
  }
  const data = await response.json();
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

async function handleToolCall(runtime, name, args, options = {}) {
  const locale = await resolveLocale(runtime);
  if (name === 'list_models') {
    return handleListModels(runtime, args);
  }
  if (name === 'test_model_connection') {
    const target = normalizeTarget(args);
    if (!target) {
      return {
        status: 'error',
        summary: formatCopy(locale, 'failed'),
        detail: formatCopy(locale, 'invalidTarget'),
      };
    }
    const direct = await tryDirectHostProbe(runtime, target, locale);
    if (direct.attempted) {
      return direct.result;
    }
    return runHiddenTaskProbe(runtime, target, locale, options);
  }
  return {
    status: 'error',
    summary: formatCopy(locale, 'failed'),
    detail: formatCopy(locale, 'unknownTool', { tool: name }),
  };
}

if (typeof cindy !== 'undefined' && typeof cindy.onHostMessage === 'function') {
  cindy.onHostMessage(async (msg) => {
    if (!msg || msg.type !== 'tool-call') return;
    try {
      const result = await handleToolCall(cindy, msg.tool, msg.args ?? {});
      await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result });
    } catch (error) {
      await cindy.send({
        type: 'tool-result',
        callId: msg.callId,
        ok: false,
        errorCode: 'MODEL_PROBE_ERROR',
        message: error instanceof Error && error.message ? error.message : String(error),
      });
    }
  });
}
