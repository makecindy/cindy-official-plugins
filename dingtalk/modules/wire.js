// DingTalk wire format, shared by the plugin runtime (dist/plugin.js) and the
// Node worker (node/transport.cjs). Nothing here holds a credential: callers
// pass a `post` function that adds the user's token on the way out.
//
// The MCP endpoint table, the read-only tool naming rule, the CLI access
// denial reasons and the personal event wire format are derived from
// DingTalk Workspace CLI (dws), https://github.com/DingTalk-Real-AI/dingtalk-workspace-cli
// commit 6bd3419 (internal/syncdata/endpoints.go, internal/helpers,
// internal/auth, internal/event). Copyright 2026 Alibaba Group, Apache-2.0.
// See THIRD-PARTY-LICENSES.txt. No dws code or binary is bundled.

const DT_MCP_BASE = 'https://mcp-gw.dingtalk.com/server/';
const DT_CONTROL_BASE = 'https://mcp.dingtalk.com';
// Hosts a ticket may point the event stream at. Anything else is refused.
const DT_STREAM_HOSTS = ['wss-open-connection.dingtalk.com'];
const DT_MCP_VERSIONS = ['2025-03-26', '2024-11-05', '2024-06-18'];
const DT_RESPONSE_LIMIT = 4 * 1024 * 1024;
const DT_SOURCE_ID = 'open';
// Optional DingTalk channel code (x-dws-channel). Cindy has none registered yet.
const DT_CHANNEL = '';

// id: [display name, endpoint path, what it covers]
const DT_SERVERS = {
  agoal: ['Agoal', '1db49ea94ffe74c25a7079a68b4df6629c79130fb9095d1b499f507015d847a9', '目标与 OKR'],
  aisearch: ['AI 搜问', 'ai-search', '企业知识与全局搜索'],
  aitable: ['AI 多维表', '5f0d121611f14e878f7d42c3e32bf6c4a790d433066adae38c062a657c397047', '多维表的表、记录、字段、视图、仪表盘、导入导出'],
  'aitable-helper': ['AI 多维表(辅助)', 'bb2984ee6b10c1560b4fe943ca620f646bed31f215c551a53abf040b52591a95', '多维表表单与分享表单'],
  attendance: ['考勤打卡', '72c8e63fa17cae0ea5bf507e2594d56c7b286122a747a9a28d4c30ac430cc774', '考勤记录与排班'],
  'attendance-wukong': ['考勤打卡-悟空侧', '6108af5ad4a429685416e98148a1d25b52ab88ffb680b12a7b3782c25b1a1150', '考勤打卡（悟空侧）'],
  bot: ['机器人消息', '4717d5cbb92ecdebd89c174e4331dc17207208a97622e2004cac49c0fbedc9d1', '以机器人身份发消息'],
  calendar: ['日历', '3cb83d4ac411227c44c1abde4e4bfbae0ea2c172b83a78a33ffc3821d0d1be47', '日程与会议室'],
  chat: ['群聊/会话', '0a1609437385696b77fc4771c3ddaf5656b487f809966c0cc8d4755e7b1d3b74', '以本人身份私聊或发群、建群、群成员'],
  contact: ['通讯录', 'db4b26cb38ea6a8739ad55d1997fa1da608cd36b33a6cf0f77884f70c49382fe', '本人资料、搜人、部门'],
  devdoc: ['开放平台文档', '47ec90fc0db1e68d84fdd2280129c219873b51e81a23adf9fe7fa29ee9b579b3', '钉钉开放平台文档检索'],
  ding: ['DING', '404106cbb828de22de78bd390e7af4b2b24ec0cdc5088440ce10a41614fa328d', 'DING 提醒'],
  doc: ['文档', '91e17caf44f6ca1ed9c6ce614221a518ac93300ece63ca8d7e9b133f912e0607', '钉钉文档读写'],
  'doc-comment': ['文档评论', 'doc-comment', '文档评论'],
  drive: ['钉盘', '536f3b329ee774322b14361c666d6e9471e5bbb281b91ded8ca033b3ce7189af', '钉盘文件'],
  hrbrain: ['组织大脑', '377efb1093f09206cea6ccd030880d274668fb2e7a4b1bb7b96996a4fe7bb619', '组织大脑'],
  hrmregister: ['智能人事', '2494acfc37317871865c9c715664792200a52a89aeab58fee61cfc7262463c39', '智能人事'],
  im: ['消息', '450eede6b54d83e030140e66ec77c98a2e89a0869ef4db481f8217a98a42f821', '搜索消息、@我的消息、单聊与群消息、搜索群'],
  live: ['直播', '57fb66889659c56df8f0a1838026b9004d8f4257fbef54fd04a028426253a033', '直播'],
  mail: ['邮箱', '81395b96cfd92fd40858094064c1ed2f7f36eca3d7229d22aae426f74261a286', '钉钉邮箱'],
  minutes: ['AI 听记', '1e798e16a79e82eb7933050fbd58ed3ba8934170efb7c92565e39a1fb1c888e1', '会议纪要与听记'],
  oa: ['审批', '8faff71bdfc3cb5437894ada5305b48214eb56408ca31e378f4be2773ba4500c', 'OA 审批'],
  pat: ['行为授权', 'abc3c880fb90f04b52d1426aaf093766e5fc9ec38411688cbb74df42a584d374', '行为授权（PAT）'],
  report: ['钉钉日志', '01d5a7b815babb03626bf3e505bad4c1e36ecf66876eaf6a7a466d9d5ccc9900', '日志（日报周报）'],
  sheet: ['钉钉表格', 'f7340bef5170f3baf97815989fc2bff68f4c293be82b2106c5d3e9cbbb14a17f', '表格读写'],
  todo: ['待办', '0f51140eddcd913106c5821a4d0cd577b2d1a0b6cb452dd0e51ab41facf3a83c', '待办任务'],
  wiki: ['知识库', 'wiki', '知识库'],
};

const DT_AUTH_ERRORS = new Set(['DWS_SERVICE_UNAUTHORIZED', 'DWS_AUTH_SERVICE_FAILED', 'TOKEN_VERIFIED_FAILED', 'USER_TOKEN_ILLEGAL']);
const DT_PAT_ERRORS = new Set(['PAT_NO_PERMISSION', 'PAT_LOW_RISK_NO_PERMISSION', 'PAT_MEDIUM_RISK_NO_PERMISSION', 'PAT_HIGH_RISK_NO_PERMISSION']);
const DT_EVENT_KEYS = {
  at: 'user_im_message_receive_at',
  single: 'user_im_message_receive_o2o',
  group: 'user_im_message_receive_group',
  sender: 'user_im_message_receive_user',
};

class DtWireError extends Error {
  // sent: false = DingTalk never received the request; true = it may have run.
  constructor(code, sent, extra = {}) {
    super(code);
    this.code = code;
    this.sent = sent;
    Object.assign(this, extra);
  }
}

function dtPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function dtServerUrl(id) {
  const entry = typeof id === 'string' && Object.hasOwn(DT_SERVERS, id) ? DT_SERVERS[id] : null;
  return entry ? DT_MCP_BASE + entry[1] : '';
}

// dws helpers.IsReadToolName: everything else is treated as a write.
function dtIsReadTool(name) {
  return typeof name === 'string' && (/^(?:get|list|query|search|unread)_/.test(name) ||
    name === 'enterprise_person_search' || name === 'read_whiteboard_content');
}

function dtJson(text) {
  try { return JSON.parse(text); } catch { return undefined; }
}

// A JSON value that may have been wrapped in up to two JSON strings.
function dtUnwrap(value) {
  let current = value;
  for (let i = 0; i < 3 && typeof current === 'string'; i++) {
    const parsed = dtJson(current);
    if (parsed === undefined) return current;
    current = parsed;
  }
  return current;
}

function dtErrorCode(value) {
  if (!dtPlain(value)) return '';
  for (const key of ['errorCode', 'error_code', 'code']) {
    if (typeof value[key] === 'string' && value[key]) return value[key];
  }
  return '';
}

// Gateway-level refusals carried inside an otherwise successful response.
function dtGatewayRefusal(value) {
  const code = dtErrorCode(value);
  if (DT_AUTH_ERRORS.has(code)) return 'DINGTALK_AUTH_FAILED';
  if (DT_PAT_ERRORS.has(code)) return 'DINGTALK_PAT_REQUIRED';
  if (dtPlain(value) && typeof value.error === 'string' && value.error.includes('Missing service_id or access_key')) return 'DINGTALK_AUTH_FAILED';
  return '';
}

// tools/call result → plain data. Text parts that hold JSON are parsed.
function dtToolPayload(result) {
  if (!dtPlain(result)) return { isError: true, data: null };
  if (result.structuredContent !== undefined) return { isError: result.isError === true, data: result.structuredContent };
  const parts = Array.isArray(result.content) ? result.content.filter((part) => part?.type === 'text' && typeof part.text === 'string') : [];
  const values = parts.map((part) => { const parsed = dtJson(part.text); return parsed === undefined ? part.text : dtUnwrap(parsed); });
  return { isError: result.isError === true, data: values.length === 1 ? values[0] : values };
}

// dws classifyDenialReason over GET /cli/cliAuthEnabled. '' = allowed.
function dtDenialReason(body, channel = DT_CHANNEL) {
  const code = dtPlain(body) && typeof body.errorCode === 'string' ? body.errorCode : '';
  if (code === 'CHANNEL_REQUIRED') return 'channel_required';
  if (code === 'ENTERPRISE_NOT_AUTHORIZED') return 'enterprise_not_authorized';
  if (code === 'NO_AUTH') return 'no_auth';
  const result = dtPlain(body) ? body.result : null;
  if (!dtPlain(result) || body.success === false) return 'unknown';
  if (result.cliAuthEnabled === true) return '';
  if (result.userScope === 'forbidden') return 'user_forbidden';
  if (result.channelScope === 'specified') {
    if (!channel) return 'channel_required';
    const allowed = Array.isArray(result.allowedChannels) ? result.allowedChannels : [];
    if (!allowed.includes(channel)) return 'channel_not_allowed';
  }
  if (result.userScope === 'specified') return 'user_not_allowed';
  return 'cli_not_enabled';
}

function dtCommonHeaders() {
  return { 'Content-Type': 'application/json', Accept: 'application/json', ...(DT_CHANNEL ? { 'x-dws-channel': DT_CHANNEL } : {}) };
}

// One JSON-RPC exchange. `post(url, headers, body)` resolves to
// { status, headers: { lowercase: value }, text } or throws DtWireError.
async function dtRpc(post, url, message, session) {
  const headers = { ...dtCommonHeaders(), Accept: 'application/json, text/event-stream' };
  if (session?.version) headers['MCP-Protocol-Version'] = session.version;
  if (session?.id) headers['Mcp-Session-Id'] = session.id;
  const response = await post(url, headers, JSON.stringify(message));
  if (message.id === undefined) return { status: response.status };
  if (response.status === 401 || response.status === 403) throw new DtWireError('DINGTALK_AUTH_FAILED', false, { status: response.status });
  if (response.status === 404) throw new DtWireError('DINGTALK_SERVER_NOT_FOUND', false, { status: 404 });
  if (response.status === 429) throw new DtWireError('DINGTALK_RATE_LIMITED', false, { status: 429 });
  if (response.status < 200 || response.status >= 300) {
    throw new DtWireError('DINGTALK_HTTP_ERROR', message.method === 'tools/call', { status: response.status });
  }
  const type = String(response.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  const reply = type === 'text/event-stream' ? dtSseMessage(response.text, message.id) : dtJson(response.text);
  if (!dtPlain(reply)) {
    const refusal = dtGatewayRefusal(dtJson(response.text));
    if (refusal) throw new DtWireError(refusal, false);
    throw new DtWireError('DINGTALK_BAD_RESPONSE', message.method === 'tools/call');
  }
  const refusal = dtGatewayRefusal(reply);
  if (refusal) throw new DtWireError(refusal, false);
  if (reply.jsonrpc !== '2.0' || reply.id !== message.id) throw new DtWireError('DINGTALK_BAD_RESPONSE', message.method === 'tools/call');
  const sessionId = response.headers?.['mcp-session-id'];
  return { status: response.status, reply, sessionId: typeof sessionId === 'string' && /^[!-~]{1,512}$/.test(sessionId) ? sessionId : '' };
}

function dtSseMessage(text, id) {
  for (const block of String(text).split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
    const message = data ? dtJson(data) : undefined;
    if (dtPlain(message) && message.id === id) return message;
  }
  return undefined;
}

let dtRpcSequence = 0;
function dtRpcMessage(method, params) {
  dtRpcSequence = (dtRpcSequence % 1000000) + 1;
  return { jsonrpc: '2.0', id: dtRpcSequence, method, params };
}

// initialize → notifications/initialized. Only a JSON-RPC level error moves on to
// an older protocol version, as dws does.
async function dtInitialize(post, url) {
  let last;
  for (const version of DT_MCP_VERSIONS) {
    const message = dtRpcMessage('initialize', {
      protocolVersion: version, capabilities: {}, clientInfo: { name: 'cindy-dingtalk', version: '1.0.0' },
    });
    const { reply, sessionId } = await dtRpc(post, url, message);
    if (reply.error) { last = reply.error; continue; }
    const negotiated = typeof reply.result?.protocolVersion === 'string' && DT_MCP_VERSIONS.includes(reply.result.protocolVersion)
      ? reply.result.protocolVersion : version;
    const session = { version: negotiated, id: sessionId };
    await dtRpc(post, url, { jsonrpc: '2.0', method: 'notifications/initialized' }, session).catch(() => {});
    return session;
  }
  throw new DtWireError('DINGTALK_INITIALIZE_FAILED', false, { detail: typeof last?.message === 'string' ? last.message.slice(0, 200) : '' });
}

async function dtOpenSession(post, sessions, url) {
  try {
    const session = await dtInitialize(post, url);
    sessions.set(url, session);
    return session;
  } catch (error) {
    // Nothing has run yet when the session cannot even start.
    if (error instanceof DtWireError) { error.sent = false; throw error; }
    throw new DtWireError('DINGTALK_NETWORK', false);
  }
}

// sessions: Map of server url → session, kept by the caller for reuse.
async function dtMcpRequest(post, sessions, server, method, params) {
  const url = dtServerUrl(server);
  if (!url) throw new DtWireError('UNKNOWN_SERVER', false);
  let session = sessions.get(url) ?? await dtOpenSession(post, sessions, url);
  try {
    return (await dtRpc(post, url, dtRpcMessage(method, params), session)).reply;
  } catch (error) {
    // A server that forgot the session answers 404 before running anything; start one new session once.
    if (!(error instanceof DtWireError) || error.code !== 'DINGTALK_SERVER_NOT_FOUND' || !session.id) throw error;
    sessions.delete(url);
    session = await dtOpenSession(post, sessions, url);
    return (await dtRpc(post, url, dtRpcMessage(method, params), session)).reply;
  }
}

async function dtListTools(post, sessions, server) {
  const tools = [];
  let cursor;
  for (let page = 0; page < 10; page++) {
    const reply = await dtMcpRequest(post, sessions, server, 'tools/list', cursor ? { cursor } : {});
    if (reply.error || !Array.isArray(reply.result?.tools)) throw new DtWireError('DINGTALK_BAD_RESPONSE', false);
    for (const tool of reply.result.tools.slice(0, 500)) {
      if (!dtPlain(tool) || typeof tool.name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(tool.name)) continue;
      tools.push({
        name: tool.name,
        description: typeof tool.description === 'string' ? tool.description.slice(0, 2000) : '',
        inputSchema: dtPlain(tool.inputSchema) ? tool.inputSchema : { type: 'object' },
        readOnly: dtIsReadTool(tool.name),
      });
    }
    cursor = typeof reply.result.nextCursor === 'string' && reply.result.nextCursor ? reply.result.nextCursor : undefined;
    if (!cursor) break;
  }
  return { server, tools };
}

async function dtCallTool(post, sessions, server, name, args) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(name)) throw new DtWireError('INVALID_ARGUMENT', false);
  const reply = await dtMcpRequest(post, sessions, server, 'tools/call', { name, arguments: dtPlain(args) ? args : {} });
  if (reply.error) {
    const code = Number.isInteger(reply.error.code) ? reply.error.code : 0;
    // -32602 invalid params / -32601 unknown method or tool: rejected before running.
    throw new DtWireError(code === -32602 || code === -32601 ? 'DINGTALK_REJECTED' : 'DINGTALK_TOOL_ERROR', !(code === -32602 || code === -32601), {
      detail: typeof reply.error.message === 'string' ? reply.error.message.slice(0, 500) : '',
    });
  }
  const payload = dtToolPayload(reply.result);
  const refusal = dtGatewayRefusal(payload.data);
  if (refusal) throw new DtWireError(refusal, false);
  return payload;
}

async function dtControl(post, method, path, body, extraHeaders = {}) {
  const url = DT_CONTROL_BASE + path;
  const response = await post(url, { ...dtCommonHeaders(), ...extraHeaders }, body === undefined ? undefined : JSON.stringify(body), method);
  const data = dtJson(response.text);
  if (response.status === 401 || response.status === 403) throw new DtWireError('DINGTALK_AUTH_FAILED', false, { status: response.status });
  if (response.status < 200 || response.status >= 300 || !dtPlain(data)) {
    throw new DtWireError('DINGTALK_HTTP_ERROR', method !== 'GET', { status: response.status });
  }
  return data;
}

async function dtAccessStatus(post) {
  const body = await dtControl(post, 'GET', '/cli/cliAuthEnabled');
  const result = dtPlain(body.result) ? body.result : {};
  return {
    reason: dtDenialReason(body),
    errorCode: typeof body.errorCode === 'string' ? body.errorCode.slice(0, 64) : '',
    applied: result.hasDwsApply === true,
    userScope: typeof result.userScope === 'string' ? result.userScope.slice(0, 32) : '',
  };
}

async function dtAccessAdmins(post) {
  const body = await dtControl(post, 'GET', '/cli/superAdmin');
  const list = Array.isArray(body.result) ? body.result : [];
  return list.filter((item) => dtPlain(item) && typeof item.staffId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(item.staffId))
    .slice(0, 20).map((item) => ({ staffId: item.staffId, name: typeof item.name === 'string' ? item.name.slice(0, 64) : '' }));
}

async function dtAccessApply(post, adminStaffId) {
  if (typeof adminStaffId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(adminStaffId)) throw new DtWireError('INVALID_ARGUMENT', false);
  const body = await dtControl(post, 'GET', '/cli/sendCliAuthApply?adminStaffId=' + encodeURIComponent(adminStaffId));
  if (body.errorCode === 'DWS_USE_APPLY_DUPLICATE') return { applied: true, duplicate: true };
  if (body.success === true && body.result !== false) return { applied: true, duplicate: false };
  throw new DtWireError('DINGTALK_APPLY_FAILED', true, { detail: typeof body.errorMsg === 'string' ? body.errorMsg.slice(0, 200) : '' });
}

function dtEventHeaders(clientId) {
  return {
    'X-DWS-Source-Id': DT_SOURCE_ID,
    ...(typeof clientId === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(clientId) ? { 'X-DWS-Client-Id': clientId } : {}),
  };
}

function dtFilterRule(kind, target) {
  if (kind === 'at') return {};
  if (kind === 'group') return { openConversationId: target };
  // A staff (user) ID is plain; an openDingTalkId carries a '$:' style prefix.
  return { targetUid: target, targetUidType: /^[A-Za-z0-9_-]{1,64}$/.test(target) ? 'staffId' : 'openDingtalkId' };
}

async function dtSubscribe(post, { clientId, kind, target, expiresAt, name, idempotencyKey }) {
  if (!Object.hasOwn(DT_EVENT_KEYS, kind) || (kind !== 'at' && (typeof target !== 'string' || !/^[!-~]{1,256}$/.test(target)))) {
    throw new DtWireError('INVALID_ARGUMENT', false);
  }
  const body = {
    clientId: typeof clientId === 'string' ? clientId : '',
    sourceId: DT_SOURCE_ID,
    eventKey: DT_EVENT_KEYS[kind],
    filterRule: JSON.stringify(dtFilterRule(kind, target)),
    deliveryPref: 'realtime',
    ...(Number.isFinite(expiresAt) ? { expiresAt: new Date(expiresAt).toISOString().replace(/\.\d{3}Z$/, 'Z') } : {}),
    ext: {
      ruleType: kind === 'single' ? 'singleChat' : kind,
      ...(typeof name === 'string' && name ? { name: name.slice(0, 60) } : {}),
      ...(typeof idempotencyKey === 'string' && idempotencyKey ? { idempotencyKey } : {}),
    },
  };
  const data = await dtControl(post, 'POST', '/dws/subscription/user', body, dtEventHeaders(clientId));
  const result = dtPlain(data.result) ? data.result : data;
  const subId = [result.subId, result.subscribe_id, result.subscribeId].find((value) => typeof value === 'string' && /^[!-~]{1,128}$/.test(value));
  if (data.success === false || !subId) {
    throw new DtWireError(data.errorCode === 'NO_AUTH' ? 'DINGTALK_ACCESS_DENIED' : 'DINGTALK_SUBSCRIBE_FAILED', true, {
      detail: typeof data.errorMsg === 'string' ? data.errorMsg.slice(0, 200) : '',
    });
  }
  return { subId };
}

async function dtUnsubscribe(post, { clientId, subId }) {
  if (typeof subId !== 'string' || !/^[!-~]{1,128}$/.test(subId)) throw new DtWireError('INVALID_ARGUMENT', false);
  const data = await dtControl(post, 'POST', '/dws/subscription/cancel', { subId }, dtEventHeaders(clientId));
  return { cancelled: data.success !== false };
}

async function dtStreamTicket(post, clientId) {
  const data = await dtControl(post, 'POST', '/stream/connections/ticket', { sourceId: DT_SOURCE_ID, mode: 'normal' }, dtEventHeaders(clientId));
  const source = [data.result, data.data, data].find((value) => dtPlain(value) && typeof value.endpoint === 'string');
  if (!source || typeof source.ticket !== 'string' || !/^[!-~]{1,2048}$/.test(source.ticket)) throw new DtWireError('DINGTALK_STREAM_FAILED', false);
  let url;
  try { url = new URL(source.endpoint); } catch { throw new DtWireError('DINGTALK_STREAM_FAILED', false); }
  if (url.protocol !== 'wss:' || url.username || url.password || !DT_STREAM_HOSTS.includes(url.hostname)) {
    throw new DtWireError('DINGTALK_STREAM_UNTRUSTED', false);
  }
  url.searchParams.set('ticket', source.ticket);
  return url.href;
}

// DingTalk Stream data frame → what the worker must do with it.
function dtStreamFrame(text) {
  const frame = dtJson(text);
  if (!dtPlain(frame) || !dtPlain(frame.headers)) return null;
  const messageId = typeof frame.headers.messageId === 'string' ? frame.headers.messageId : '';
  const topic = typeof frame.headers.topic === 'string' ? frame.headers.topic : '';
  if (frame.type === 'SYSTEM') return { kind: topic === 'disconnect' ? 'disconnect' : 'ping', messageId, data: typeof frame.data === 'string' ? frame.data : '' };
  if (frame.type === 'EVENT' || frame.type === 'CALLBACK') return { kind: 'event', messageId, topic, data: frame.data };
  return { kind: 'other', messageId };
}

function dtStreamAck(frame) {
  const data = frame.kind === 'ping' ? frame.data : JSON.stringify({ status: 'SUCCESS', message: 'success' });
  return JSON.stringify({ code: 200, headers: { messageId: frame.messageId, contentType: 'application/json' }, message: 'OK', data });
}

function dtClean(value, max) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';
}

// Personal event envelope → the fields routines and follow-up use.
function dtEventMessage(raw) {
  const event = dtUnwrap(raw);
  if (!dtPlain(event)) return null;
  const payload = dtUnwrap(event.payload);
  const body = dtUnwrap(dtPlain(payload) ? payload.body ?? payload : null);
  if (!dtPlain(body)) return null;
  const eventKey = typeof event.eventKey === 'string' ? event.eventKey : '';
  const messageId = dtClean(body.openMessageId ?? body.msgId ?? event.eventId, 128);
  const chatId = dtClean(body.openConversationId, 128);
  if (!messageId || !chatId) return null;
  const content = dtUnwrap(body.content);
  const text = typeof content === 'string' ? content : dtPlain(content)
    ? [content.text, content.content, content.title, content.markdown].find((value) => typeof value === 'string') ?? ''
    : '';
  const sender = dtPlain(body.sender) ? body.sender : {};
  const msgType = dtClean(body.msgType ?? body.messageType ?? (dtPlain(content) ? content.msgType ?? content.type : ''), 32) || 'text';
  const occurredAt = [body.createTime, event.occurredAtMs, dtPlain(payload) ? payload.event_time : undefined]
    .map(Number).find((value) => Number.isFinite(value) && value > 0) ?? Date.now();
  return {
    eventId: dtClean(event.eventId, 128) || messageId,
    eventKey,
    subId: dtClean(event.subId, 128),
    chatId,
    messageId,
    senderId: dtClean(body.senderOpenDingTalkId ?? sender.openDingTalkId, 128),
    senderName: dtClean(typeof body.sender === 'string' ? body.sender : sender.name ?? sender.nick ?? body.senderNick, 60),
    chatType: eventKey.endsWith('_group') || eventKey.endsWith('_group_all') ? 'group'
      : eventKey.endsWith('_o2o') || eventKey.endsWith('_o2o_all') ? 'single'
        : dtClean(String(body.conversationType ?? ''), 8) === '2' ? 'group' : 'single',
    msgType,
    text: dtClean(text, 4000),
    occurredAt,
  };
}

if (typeof module !== 'undefined') {
  module.exports = {
    DT_SERVERS, DT_RESPONSE_LIMIT, DT_STREAM_HOSTS, DT_EVENT_KEYS, DtWireError,
    dtServerUrl, dtIsReadTool, dtDenialReason, dtToolPayload, dtGatewayRefusal, dtUnwrap,
    dtListTools, dtCallTool, dtAccessStatus, dtAccessAdmins, dtAccessApply,
    dtSubscribe, dtUnsubscribe, dtStreamTicket, dtStreamFrame, dtStreamAck, dtEventMessage,
  };
}
