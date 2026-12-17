const MCP_PROTOCOL = '2025-06-18';
const MCP_TIMEOUT = 25000;
const mcpSessions = new Map();
const mcpQueue = new Map();
const expiryNotices = new Map();

function hasSecret(secrets, key) {
  return Array.isArray(secrets) && secrets.some((entry) => entry.key === key && entry.saved);
}

async function postWithLink(endpoint, session, rpc, callId) {
  if (!cindy.node?.request || !hasSecret(await readLocal('/secrets'), slotKey(endpoint.slot))) {
    throw problem('MCP_AUTH_REQUIRED', '请在企业微信插件设置中重新粘贴授权链接。', { outcome: 'not_executed' });
  }
  async function request(method, params) {
    const response = await cindy.node.request({
      method, params, timeoutMs: MCP_TIMEOUT + 3000, ...(callId ? { callId, cancelWithCall: true } : {}),
    });
    if (response?.ok) return response.result;
    // A denied continuation says nothing about the already completed POST.
    if (method !== 'mcp/read' && response?.errorCode === 'PERMISSION_DENIED') {
      throw problem('MCP_AUTH_REQUIRED', '请在插件设置中检查本地连接权限。', { outcome: 'not_executed' });
    }
    throw problem('MCP_UNAVAILABLE', '企业微信本地连接未取得响应。');
  }
  const response = await request('mcp/post' + endpoint.slot, {
    endpoint, rpc, session: session && { version: session.version, id: session.id },
  });
  if (response?.rejected) {
    throw problem('MCP_AUTH_REQUIRED', '授权链接已失效，请重新导入。', { outcome: 'not_executed' });
  }
  if (!response?.next) return response;
  const chunks = [response.body];
  let next = response.next;
  while (next) {
    const part = await request('mcp/read', { next });
    if (!part?.ok) throw problem('MCP_BAD_RESPONSE', '企业微信响应不完整。');
    chunks.push(part.body);
    next = part.next;
  }
  return { ...response, body: chunks.join('') };
}

function header(response, name) {
  const headers = response.headers ?? {};
  return headers[name] ?? Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
}

async function readRpc(response, id, deadline) {
  const type = (header(response, 'content-type') ?? '').split(';')[0].trim().toLowerCase();
  const sse = type === 'text/event-stream';
  if (!sse && type && type !== 'application/json' && !type.endsWith('+json')) {
    throw problem('MCP_BAD_RESPONSE', 'MCP 响应类型无效。');
  }
  const reader = sse ? sseReader(id) : null;
  // The bounded text form also supports responses from sandbox test hosts.
  if (!response.connectionId) {
    if (response.truncated || typeof response.body !== 'string' || bytes(response.body) > MCP_RESPONSE_LIMIT) {
      throw problem('MCP_BAD_RESPONSE', 'MCP 响应不完整或过大。');
    }
    const message = reader ? reader(response.body, true) : jsonBody(response.body);
    if (rpcResponse(message, id)) return message;
    throw problem('MCP_BAD_RESPONSE', 'MCP 未返回与本次请求对应的结果。');
  }
  let cursor = 0;
  let size = 0;
  const chunks = [];
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw problem('MCP_TIMEOUT', '等待 MCP 响应超时。');
    const part = await cindy.network.read({ connectionId: response.connectionId, cursor, waitMs: Math.min(remaining, 5000) });
    if (!part?.ok || part.resetRequired) throw problem('MCP_BAD_RESPONSE', 'MCP 响应流中断。');
    for (const event of part.events ?? []) {
      if (event.type === 'error') throw problem('MCP_BAD_RESPONSE', 'MCP 响应流中断。');
      if (event.type !== 'text' || typeof event.data !== 'string') continue;
      size += bytes(event.data);
      if (size > MCP_RESPONSE_LIMIT) throw problem('MCP_BAD_RESPONSE', 'MCP 响应超过大小上限，请缩小查询范围。');
      if (reader) {
        const message = reader(event.data);
        if (message) return message;
      } else {
        chunks.push(event.data);
      }
    }
    if (part.closed) break;
    cursor = part.nextCursor;
  }
  const message = reader ? reader('', true) : jsonBody(chunks.join(''));
  if (!rpcResponse(message, id)) throw problem('MCP_BAD_RESPONSE', 'MCP 未返回与本次请求对应的结果。');
  return message;
}

async function rpc(endpoint, session, method, params, callId) {
  const notification = method === 'notifications/initialized';
  const write = method === 'tools/call';
  const id = notification ? undefined : crypto.randomUUID();
  const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
  if (session) {
    headers['MCP-Protocol-Version'] = session.version;
    if (session.id) headers['Mcp-Session-Id'] = session.id;
  }
  const deadline = Date.now() + MCP_TIMEOUT;
  let response;
  try {
    const messageBody = { jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) };
    response = endpoint.auth === 'query'
      ? await postWithLink(endpoint, session, messageBody, callId)
      : await cindy.fetch({
        auth: endpoint.auth === 'bearer' ? 'auto' : 'none', url: endpoint.url, callId,
        method: 'POST', as: 'stream', timeoutMs: MCP_TIMEOUT, headers, body: JSON.stringify(messageBody),
      });
    if (!response?.ok) {
      if (notSent(response)) {
        throw problem(/^凭证「/.test(response?.message ?? '') ? 'MCP_AUTH_REQUIRED' : 'MCP_UNAVAILABLE',
          'MCP 请求未发出，请在插件设置中检查连接。', { outcome: 'not_executed' });
      }
      throw problem('MCP_UNAVAILABLE', 'MCP 请求未取得响应。');
    }
    const status = response.status;
    if (status === 404 && session?.id) {
      throw problem('MCP_SESSION_ENDED', 'MCP 会话已失效，请重新读取工具目录后操作。', { outcome: 'not_executed' });
    }
    if (status === 401 || status === 403) {
      throw problem('MCP_AUTH_REQUIRED', 'MCP 授权已失效或权限不足，请在企业微信核对并重新授权。', { outcome: 'not_executed' });
    }
    if (!Number.isInteger(status) || status < 200 || status >= 300) {
      const rejected = [400, 404, 405, 406, 413, 415, 429].includes(status);
      throw problem('MCP_HTTP_ERROR', '企业微信 MCP 未接受该请求。', { status, ...(rejected ? { outcome: 'not_executed' } : {}) });
    }
    if (notification) return null;
    const message = await readRpc(response, id, deadline);
    if (Object.hasOwn(message, 'error')) {
      // A protocol-level invalid method or arguments is a definitive rejection.
      const rejected = [-32600, -32601, -32602].includes(message.error?.code);
      throw problem('MCP_RPC_ERROR', '企业微信 MCP 返回错误，请核对工具说明和权限。', {
        ...(rejected ? { outcome: 'not_executed' } : {}),
      });
    }
    return { result: message.result, sessionId: header(response, 'mcp-session-id') };
  } catch (error) {
    if (write && error?.outcome !== 'not_executed') throw outcomeUnknown('mcp_call');
    throw error;
  } finally {
    if (response?.connectionId) {
      try { await cindy.network.close({ connectionId: response.connectionId }); } catch { /* already closed */ }
    }
  }
}

async function newMcpSession(endpoint, callId) {
  const { result, sessionId } = await rpc(endpoint, null, 'initialize', {
    protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo: { name: 'Cindy WeCom', version: '1.0.0' },
  }, callId);
  if (!MCP_VERSIONS.has(result?.protocolVersion) ||
      (sessionId !== undefined && (typeof sessionId !== 'string' || !/^[!-~]{1,512}$/.test(sessionId)))) {
    throw problem('MCP_BAD_RESPONSE', '企业微信 MCP 返回了不受支持的协议或会话标识。');
  }
  const session = { version: result.protocolVersion, id: sessionId };
  await rpc(endpoint, session, 'notifications/initialized', undefined, callId);
  return session;
}

async function mcpRequest(config, endpoint, method, params, callId) {
  const key = endpoint.module;
  async function checkConfig() {
    if ((await getMcpConfig()).revision !== config.revision) {
      throw problem('MCP_CONFIG_CHANGED', '连接配置已变更，请重新核对 MCP 模块和权限。', { outcome: 'not_executed' });
    }
    if (mcpExpiry(endpoint).expiry === 'expired') {
      throw problem('MCP_EXPIRED', '此企业微信 MCP 授权已过期，请在企业微信续期后导入新配置。', { outcome: 'not_executed' });
    }
  }
  return serial(mcpQueue, key, async () => {
    const signature = JSON.stringify([config.revision, endpoint.url, endpoint.auth]);
    for (let attempt = 0; ; attempt++) {
      await checkConfig();
      let session = mcpSessions.get(key);
      if (session?.signature !== signature) {
        session = { ...await newMcpSession(endpoint, callId), signature };
        await checkConfig();
      }
      try {
        const { result } = await rpc(endpoint, session, method, params, callId);
        if (method === 'tools/list' && !Array.isArray(result?.tools)) {
          throw problem('MCP_BAD_RESPONSE', 'MCP 工具列表无效。');
        }
        mcpSessions.set(key, session);
        return result;
      } catch (error) {
        if (method === 'tools/list' || error.code === 'MCP_SESSION_ENDED' || error.code === 'MCP_AUTH_REQUIRED') {
          mcpSessions.delete(key);
        }
        if (attempt || method !== 'tools/list' || error.code !== 'MCP_SESSION_ENDED') throw error;
      }
    }
  });
}

async function getMcpConfig() {
  return storedMcpConfig(await readLocal('/kv'));
}

function mcpEndpoint(config, requested) {
  const module = textField(requested, 'module', 32);
  const endpoint = config.endpoints.find((entry) => entry.module === module);
  if (!endpoint) throw problem('MCP_NOT_CONFIGURED', '请先在企业微信插件设置中添加此 MCP 模块。');
  return endpoint;
}

async function mcpModuleStatus(callId, testModule) {
  const config = await getMcpConfig();
  const secrets = await readLocal('/secrets');
  const hasToken = hasSecret(secrets, MCP_SECRET);
  if (testModule) mcpEndpoint(config, testModule);
  const statuses = [];
  for (const endpoint of config.endpoints) {
    const entry = { module: endpoint.module, ...mcpExpiry(endpoint) };
    if (entry.expiry === 'expired') entry.status = 'expired';
    else if (endpoint.auth === 'query' && !hasSecret(secrets, slotKey(endpoint.slot))) entry.status = 'link_required';
    else if (endpoint.auth === 'bearer' && !hasToken) entry.status = 'token_required';
    else {
      const cached = mcpSessions.get(endpoint.module);
      entry.status = cached?.signature === JSON.stringify([config.revision, endpoint.url, endpoint.auth]) ? 'connected' : 'configured';
      if (testModule === endpoint.module) {
        try {
          const result = await mcpRequest(config, endpoint, 'tools/list', undefined, callId);
          entry.status = 'connected';
          entry.toolCount = result.tools.length;
        } catch (error) {
          entry.status = error.code === 'MCP_AUTH_REQUIRED' ? 'authorization_failed' : 'connection_failed';
          entry.errorCode = error.code ?? 'MCP_UNAVAILABLE';
        }
      }
    }
    statuses.push(entry);
  }
  return { modules: statuses };
}

async function mcpOperation(name, input, callId) {
  const config = await getMcpConfig();
  const endpoint = mcpEndpoint(config, input.module);
  const isCall = name === 'mcp_call';
  let result;
  if (isCall) {
    const tool = textField(input.tool, 'tool', 128);
    const args = requireObject(input.arguments ?? {});
    if (bytes(JSON.stringify(args)) > 240 * 1024) throw problem('INVALID_ARGUMENT', 'MCP 参数超过大小上限。');
    result = await mcpRequest(config, endpoint, 'tools/call', { name: tool, arguments: args }, callId);
    if (!Array.isArray(result?.content) || (result.isError !== undefined && result.isError !== false)) {
      throw outcomeUnknown('mcp_call');
    }
  } else {
    const cursor = textField(input.cursor, 'cursor', 1024, true);
    result = await mcpRequest(config, endpoint, 'tools/list', cursor ? { cursor } : undefined, callId);
  }
  const expiry = mcpExpiry(endpoint);
  if (expiry.expiry === 'expiring' && expiryNotices.get(endpoint.module) !== endpoint.expiresAt) {
    expiryNotices.set(endpoint.module, endpoint.expiresAt);
    try {
      const context = await hostContext().catch(() => ({}));
      const locale = context.uiLocale ?? context.locale;
      const module = wecomText(locale, endpoint.module) ?? endpoint.module;
      await cindy.send({ type: 'notify', text: wecomText(locale, 'mcpRenewNotice', { module }), tone: 'info' });
    } catch { /* A notification cannot change a completed MCP operation. */ }
  }
  return { ...result, module: endpoint.module, ...expiry, ...(isCall ? { outcome: 'executed' } : {}) };
}
