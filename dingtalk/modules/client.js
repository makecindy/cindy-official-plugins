// Every DingTalk request goes through the Node worker, which receives the
// user's OAuth token from Cindy and sets both headers the MCP gateway needs.
// An account Cindy reuses from another plugin cannot be handed to a worker
// (HOST_INJECTION_REQUIRED); those requests run through cindy.fetch instead,
// where Cindy injects the single header declared in ghost.json.
const dtFallbackSessions = new Map();
const SIDE_EFFECT_METHODS = new Set(['mcp/call', 'access/apply', 'event/subscribe']);
const PRE_NETWORK_ERRORS = new Set([
  'DNS_FAILED', 'CONNECTION_REFUSED', 'PERMISSION_DENIED', 'NETWORK_INVALID_REQUEST',
  'NETWORK_INSECURE_ORIGIN', 'NETWORK_CREDENTIAL_UNAVAILABLE',
]);

const DT_ERRORS = {
  AUTH_REQUIRED: '请先在钉钉插件设置中连接钉钉账号（组织已开启时点「连接账号」）。',
  DINGTALK_AUTH_FAILED: '钉钉拒绝了当前授权：令牌失效、组织未开启 CLI 访问，或该应用未获准调用钉钉 MCP。先调用 call_tool({ name: "access_status" }) 查看原因；需要时请用户在插件设置重新连接账号。',
  DINGTALK_PAT_REQUIRED: '该操作需要钉钉「行为授权」。请用户按钉钉客户端提示完成授权后再继续。',
  DINGTALK_RATE_LIMITED: '钉钉限流，请稍后再试。',
  DINGTALK_TIMEOUT: '钉钉响应超时。',
  DINGTALK_NETWORK: '无法连接钉钉，请检查网络或代理。',
  DINGTALK_REDIRECT: '钉钉返回了重定向，已停止请求以保护凭证。',
  DINGTALK_HTTP_ERROR: '钉钉服务返回错误。',
  DINGTALK_BAD_RESPONSE: '钉钉返回的内容无法识别。',
  DINGTALK_RESPONSE_TOO_LARGE: '钉钉返回的内容过大，请缩小查询范围。',
  DINGTALK_SERVER_NOT_FOUND: '钉钉 MCP 服务不可用：该能力可能未对当前企业开放。',
  DINGTALK_INITIALIZE_FAILED: '钉钉 MCP 会话未能建立。',
  DINGTALK_REJECTED: '钉钉拒绝了该调用：工具名或参数不正确。请先用 list_tools 读取真实参数。',
  DINGTALK_TOOL_ERROR: '钉钉工具返回错误。',
  DINGTALK_APPLY_FAILED: '开通申请未能发出。',
  DINGTALK_ACCESS_DENIED: '组织未允许当前账号订阅消息事件。',
  DINGTALK_SUBSCRIBE_FAILED: '钉钉未能建立消息订阅。',
  DINGTALK_STREAM_FAILED: '钉钉事件连接未能建立。',
  DINGTALK_STREAM_UNTRUSTED: '钉钉事件连接地址不在插件允许范围内，已拒绝连接。',
  UNKNOWN_SERVER: '未知的钉钉 MCP 服务，请用 list_tools 查看可用服务。',
  INVALID_ARGUMENT: '参数无效。',
  NODE_UNAVAILABLE: '插件本地进程不可用，请重新启用插件后再试。',
  WS_UNSUPPORTED: '当前 Cindy 的本地运行环境不支持事件长连接，请更新 Cindy。',
};

const DT_ACCESS_GUIDE = {
  cli_not_enabled: '组织尚未开启钉钉「CLI 访问」。请组织管理员登录钉钉开发者后台（https://open-dev.dingtalk.com/fe/old#/developerSettings）在「CLI 访问管理」中开启；也可以调用 call_tool({ name: "request_access" }) 或在插件设置点「申请开通」通知管理员。',
  user_not_allowed: '组织只允许指定成员通过 CLI 访问钉钉，当前账号不在名单内。请联系管理员在「CLI 访问管理」中加入你，或点「申请开通」。',
  user_forbidden: '组织已禁止成员通过 CLI 访问钉钉数据，请联系组织管理员。',
  channel_required: '组织只允许指定渠道通过 CLI 访问钉钉；Cindy 暂无钉钉登记的渠道码。请联系管理员放开渠道限制。',
  channel_not_allowed: '组织只允许指定渠道通过 CLI 访问钉钉，Cindy 不在名单内。请联系管理员放开渠道限制。',
  enterprise_not_authorized: '当前企业暂未获准使用钉钉官方 MCP（企业版本或开放名单限制）。',
  no_auth: '钉钉未识别当前授权，请在插件设置重新连接钉钉账号。',
  unknown: '暂时无法确认组织的 CLI 访问状态，请稍后在插件设置点「测试连接」。',
};

function runtimePost(callId) {
  return async (url, headers, body, method = 'POST') => {
    let response;
    try {
      response = await cindy.fetch({
        url, method, headers, timeoutMs: 30000,
        ...(body === undefined ? {} : { body }), ...(callId ? { callId } : {}),
      });
    } catch {
      throw new DtWireError('DINGTALK_NETWORK', method !== 'GET');
    }
    if (!Number.isInteger(response?.status)) {
      const timedOut = /TIMEOUT/i.test(String(response?.errorCode ?? ''));
      throw new DtWireError(timedOut ? 'DINGTALK_TIMEOUT' : 'DINGTALK_NETWORK',
        PRE_NETWORK_ERRORS.has(response?.errorCode) ? false : method !== 'GET');
    }
    const plain = {};
    for (const [key, value] of Object.entries(object(response.headers) ? response.headers : {})) plain[key.toLowerCase()] = String(value);
    return { status: response.status, headers: plain, text: typeof response.body === 'string' ? response.body : '' };
  };
}

const DT_FALLBACK = {
  'mcp/list': (post, p) => dtListTools(post, dtFallbackSessions, p.server),
  'mcp/call': (post, p) => dtCallTool(post, dtFallbackSessions, p.server, p.name, p.arguments),
  'access/status': (post) => dtAccessStatus(post),
  'access/admins': async (post) => ({ admins: await dtAccessAdmins(post) }),
  'access/apply': (post, p) => dtAccessApply(post, p.adminStaffId),
  'event/subscribe': (post, p) => dtSubscribe(post, p),
  'event/cancel': (post, p) => dtUnsubscribe(post, p),
};

function wireProblem(code, sent, method, extra = {}) {
  if (sent && SIDE_EFFECT_METHODS.has(method)) return outcomeUnknown(method);
  return problem(code, DT_ERRORS[code] ?? DT_ERRORS.DINGTALK_HTTP_ERROR, {
    ...(SIDE_EFFECT_METHODS.has(method) ? { outcome: 'not_executed' } : {}), ...extra,
  });
}

async function readContinuation(first) {
  let text = first.body;
  let next = first.next;
  for (let i = 0; next && i < 40; i++) {
    const part = await cindy.node.request({ method: 'mcp/read', params: { next }, timeoutMs: 10000 });
    if (!part?.ok || !part.result?.ok || typeof part.result.body !== 'string') throw problem('DINGTALK_BAD_RESPONSE', DT_ERRORS.DINGTALK_BAD_RESPONSE);
    text += part.result.body;
    next = part.result.next;
  }
  if (next) throw problem('DINGTALK_RESPONSE_TOO_LARGE', DT_ERRORS.DINGTALK_RESPONSE_TOO_LARGE);
  return text;
}

// Worker results without a body (stream control) are returned as they are.
async function dtRequest(method, params = {}, { callId, timeoutMs = 60000 } = {}) {
  let response;
  try {
    response = await cindy.node.request({ method, params, timeoutMs, ...(callId ? { callId } : {}) });
  } catch {
    throw wireProblem('NODE_UNAVAILABLE', true, method);
  }
  if (response?.ok === false) {
    if (response.errorCode === 'HOST_INJECTION_REQUIRED' && Object.hasOwn(DT_FALLBACK, method)) {
      try { return await DT_FALLBACK[method](runtimePost(callId), params); } catch (error) {
        if (error instanceof DtWireError) throw wireProblem(error.code, error.sent, method, error.detail ? { detail: error.detail } : {});
        throw wireProblem('DINGTALK_NETWORK', true, method);
      }
    }
    if (response.errorCode === 'HOST_INJECTION_REQUIRED') throw problem('FOLLOW_NEEDS_DIRECT_ACCOUNT', '当前钉钉账号由其他插件共享，无法建立事件长连接。请在钉钉插件设置中直接连接账号。');
    // The worker may have been running when it timed out, was cancelled or exited.
    if (['TIMEOUT', 'CANCELLED', 'PROCESS_EXITED', 'PROTOCOL_ERROR'].includes(response.errorCode)) throw wireProblem('NODE_UNAVAILABLE', true, method);
    if (response.errorCode === 'RATE_LIMITED') throw wireProblem('DINGTALK_RATE_LIMITED', false, method);
    // Cindy could not refresh or read the token; nothing was sent.
    if (response.errorCode === 'INTERNAL') throw wireProblem('DINGTALK_NETWORK', false, method);
    // The worker never ran: the account is missing, expired or refreshing failed.
    throw problem('AUTH_REQUIRED', DT_ERRORS.AUTH_REQUIRED, SIDE_EFFECT_METHODS.has(method) ? { outcome: 'not_executed' } : {});
  }
  const result = response?.result;
  if (!object(result)) throw wireProblem('DINGTALK_BAD_RESPONSE', true, method);
  if (result.ok !== true) {
    if (result.rejected) throw wireProblem('INVALID_ARGUMENT', false, method);
    throw wireProblem(typeof result.errorCode === 'string' ? result.errorCode : 'DINGTALK_HTTP_ERROR', result.sent !== false, method, {
      ...(result.status ? { status: result.status } : {}), ...(typeof result.detail === 'string' ? { detail: result.detail.slice(0, 500) } : {}),
    });
  }
  if (typeof result.body !== 'string') return result;
  let text = result.body;
  if (result.next) {
    try { text = await readContinuation(result); } catch (error) {
      // The remote call already finished; only the rest of its result is missing.
      if (SIDE_EFFECT_METHODS.has(method)) throw outcomeUnknown(method);
      throw error;
    }
  }
  const data = jsonBody(text);
  if (data === null) throw wireProblem('DINGTALK_BAD_RESPONSE', true, method);
  return data;
}

function accessView(status) {
  const reason = typeof status?.reason === 'string' ? status.reason : 'unknown';
  return {
    enabled: reason === '',
    reason: reason || 'enabled',
    applied: status?.applied === true,
    ...(reason ? { guidance: DT_ACCESS_GUIDE[reason] ?? DT_ACCESS_GUIDE.unknown } : {}),
    canApply: reason === 'cli_not_enabled' || reason === 'user_not_allowed',
  };
}

async function accessStatus(callId) {
  return accessView(await dtRequest('access/status', {}, { callId }));
}

// Attach the organization's CLI access state to an authorization failure.
async function explainAuthFailure(error, callId) {
  if (!(error instanceof DingtalkError) || error.code !== 'DINGTALK_AUTH_FAILED') return error;
  try {
    const access = await accessStatus(callId);
    if (!access.enabled) {
      error.access = access;
      error.code = 'DINGTALK_CLI_ACCESS_DENIED';
      error.message = access.guidance;
    }
  } catch { /* Keep the original authorization error. */ }
  return error;
}
