'use strict';

const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { OFFICE_READS, OFFICE_WRITES, OFFICE_MODULES, OFFICE_CONFIRM } = require('../modules/office-wire.js');
const { MCP_RESPONSE_LIMIT } = require('../modules/mcp-wire.js');
const { login, openVault, bootstrap, request, checkCode, required, expiredToken, unavailable, API } = require('./office-auth.cjs');

const invalid = { ok: false, errorCode: 'INVALID_ARGUMENT' };
const unknown = { ok: false, errorCode: 'OUTCOME_UNKNOWN' };
const blocked = { ok: false, errorCode: 'OFFICE_RESULT_BLOCKED' };
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const parse = (v) => typeof v === 'string' ? JSON.parse(v) : v;
const PROBE_TARGETS = [
  { module: 'contact', tool: 'contact/users/search', args: { keywords: ['a'] } },
  { module: 'message', tool: 'message/aibot/sessions/list', args: {} },
  { module: 'todo', tool: 'todo/list', args: { limit: 1 } },
  { module: 'calendar', tool: 'calendar/schedules/list', args: {} },
  { module: 'doc', tool: 'doc/search', args: { keywords: ['a'], limit: 1 } },
  { module: 'meeting', tool: 'meeting/list', args: { limit: 1 } },
  { module: 'disk', tool: 'disk/files/list', args: { limit: 1 } },
  { module: 'mail', tool: 'mail/search', args: { limit: 1, only_subject: true } },
];
const GRANT_LABELS = new Set([
  '搜索与获取文档内容', '搜索与获取会议信息', '搜索与获取微盘文件内容', '搜索与获取邮件内容',
  '获取日程', '查询日程', '管理日程', '查看日程', '通讯录', '搜索联系人', '发送消息', '获取会话列表',
]);

function cleanDisplayName(value) {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > 64 || /https?:\/\/|[?&](?:uaKey|apikey|access_token|scode)=/i.test(cleaned)) {
    return undefined;
  }
  return cleaned;
}

// Extract only human-readable bot and operator display names from identity/whoami;
// never return internal bot/user IDs, prompt text, or raw provider strings.
function parseIdentity(data) {
  if (!isRecord(data)) return null;
  let botName = cleanDisplayName(data.bot_name ?? data.bot?.name);
  let userName = cleanDisplayName(data.user_name ?? data.operator_name ?? data.user?.name);
  if (typeof data.extra_identity_context === 'string') {
    let section = '';
    for (const rawLine of data.extra_identity_context.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (/^机器人身份[：:]/.test(line)) { section = 'bot'; continue; }
      if (/^授权真人用户身份[：:]/.test(line)) { section = 'user'; continue; }
      const match = /^名字[：:]\s*(.+)$/.exec(line);
      if (!match) continue;
      if (section === 'bot' && !botName) botName = cleanDisplayName(match[1]);
      else if (section === 'user' && !userName) userName = cleanDisplayName(match[1]);
    }
  }
  if (!botName && !userName) return null;
  return { ...(botName ? { botName } : {}), ...(userName ? { userName } : {}) };
}

// Documents can quote signed links. Mask the whole credential value so the rest of
// the result stays readable. `body` is JSON text: a value runs until a character
// that ends a URL query value (& # quote, angle bracket, space, non-ASCII) or a JSON
// escape other than an escaped backslash, so the JSON stays valid. Punctuation right
// after a link may be masked too; leaving part of a credential visible is worse.
// scode is the share code in ordinary WeCom document links and is left alone.
function maskLinkCredentials(body) {
  return body.replace(/([?&](?:uaKey|apikey|access_token)=)(?:[^\s&#"<>\\\u007f-\uffff]|\\\\)+/gi, '$1[redacted]');
}

async function probeIdentity(send, token) {
  try {
    return parseIdentity(await gateway(send, token, 'identity/whoami', {}, AbortSignal.timeout(10000)));
  } catch {
    return null;
  }
}

// Run minimal read-only checks to classify real module permissions without
// returning any user content, raw provider error text, or credentials.
async function probeCapabilities(send, token) {
  return Promise.all(PROBE_TARGETS.map(async ({ module: name, tool, args }) => {
    try {
      await gateway(send, token, tool, args, AbortSignal.timeout(12000));
      return { module: name, state: 'ok' };
    } catch (error) {
      if (error === required || error === expiredToken || error?.errorCode === 'OFFICE_REQUIRED') {
        return { module: name, state: 'auth_failed' };
      }
      if (error?.errorCode === 'OFFICE_FORBIDDEN') return { module: name, state: 'restricted' };
      if (error?.errorCode === 'OFFICE_REJECTED') {
        const hints = Array.isArray(error.hints) ? error.hints : [];
        const grant = hints.find((item) => GRANT_LABELS.has(item));
        const code = Number.isSafeInteger(error.status) ? error.status : undefined;
        let state = 'restricted';
        if (hints.includes('授权已过期')) state = 'expired';
        else if (hints.includes('向管理员申请') || hints.includes('管理员审批')) state = 'approval';
        else if (hints.includes('服务未开通')) state = 'unopened';
        // WeCom only lets a member authorize contacts through an administrator, and
        // its refusal (850002) does not say so.
        else if (name === 'contact' && code === 850002) state = 'approval';
        return { module: name, state, ...(grant ? { grant } : {}), ...(code !== undefined ? { code } : {}) };
      }
      return { module: name, state: 'unavailable' };
    }
  }));
}

function directory(service, name, selected) {
  if (service?.name !== name || !isRecord(service.schemas)) throw unavailable;
  const tools = [];
  // Materialize request fields only, excluding unrelated response schemas
  // and avoiding repeated expansion of shared or recursive definitions.
  const definitions = {};
  function schema(value) {
    if (Array.isArray(value)) return value.map(schema);
    if (!isRecord(value)) return value;
    const ref = value.$ref;
    if (typeof ref === 'string') {
      if (!/^[A-Za-z0-9_]+$/.test(ref) || !Object.hasOwn(service.schemas, ref)) throw unavailable;
      if (!Object.hasOwn(definitions, ref)) {
        definitions[ref] = {};
        definitions[ref] = schema(service.schemas[ref]);
      }
      return { $ref: '#/definitions/' + ref };
    }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, schema(item)]));
  }
  function visit(resource) {
    for (const method of Object.values(resource.methods ?? {})) {
      if (method.hidden || method.http_method !== 'POST' || !method.path?.startsWith('/' + name + '/')) continue;
      const tool = method.path.slice(1);
      if (selected && tool !== selected) continue;
      if (!OFFICE_READS.has(tool) && !OFFICE_WRITES.has(tool)) continue;
      const ref = method.request?.$ref;
      if (!ref || !Object.hasOwn(service.schemas, ref)) continue;
      tools.push({ name: tool, description: method.description, readOnly: OFFICE_READS.has(tool),
        ...(OFFICE_CONFIRM.has(tool) ? { confirmationRequired: true } : {}), inputSchema: schema(service.schemas[ref]) });
    }
    for (const child of Object.values(resource.resources ?? {})) visit(child);
  }
  visit(service);
  if (!tools.length) throw selected ? invalid : unavailable;
  return { module: name, tools, ...(Object.keys(definitions).length ? { definitions } : {}) };
}

async function gateway(send, token, tool, input, signal) {
  async function post(path, body, headers = {}) {
    const data = await request(send, API + '/cli/' + path, signal, body, { Authorization: 'Bearer ' + token, ...headers });
    const envelope = parse(data.results_json);
    if (!isRecord(envelope)) throw unavailable;
    checkCode(envelope.error?.code, envelope.error, envelope.help_message ?? data.help_message);
    return envelope;
  }
  // Only an explicit refusal of the initial POST proves a write was not
  // executed. A later polling failure cannot establish that.
  let response;
  try { response = await post(tool, { payload: JSON.stringify(input) }); }
  catch (error) {
    if (OFFICE_WRITES.has(tool) && !['OFFICE_REQUIRED', 'OFFICE_FORBIDDEN', 'OFFICE_BUSY'].includes(error?.errorCode)) {
      throw unknown;
    }
    throw error;
  }
  if (response.taskid) {
    try {
      const { taskid, poll_mode = 0 } = response;
      if (!/^[!-~]{1,512}$/.test(taskid) || ![0, 1].includes(poll_mode)) throw unavailable;
      // Never submit the original arguments twice, even for writes.
      do {
        if (response.long_task_poll?.done === false) {
          const ms = Number(response.long_task_poll.polling_interval_ms) || 1000;
          await delay(Math.min(5000, Math.max(500, ms)), undefined, { signal });
        }
        response = poll_mode === 1
          ? await post(tool, {}, { 'X-Long-Poll-TaskId': taskid })
          : await post('task/query', { method: 'PollClawLongTask', payload: JSON.stringify({ taskid }) });
        if (typeof response.long_task_poll?.done !== 'boolean') throw unavailable;
      } while (!response.long_task_poll.done);
    } catch (error) {
      if (OFFICE_WRITES.has(tool)) throw unknown;
      throw error;
    }
  }
  const result = parse(response.result);
  if (!isRecord(result) && !Array.isArray(result)) throw unavailable;
  if (OFFICE_WRITES.has(tool) && result.errcode) throw unknown;
  checkCode(result.errcode, result, response.help_message);
  return result;
}

async function office(request, send, chunk) {
  const { method, params = {} } = request;
  if (['office/begin', 'office/poll', 'office/cancel'].includes(method)) return login(method, params, send);
  const slot = /^office\/run([1-4])$/.exec(method)?.[1];
  const { binding, operation, tool, module: name, arguments: args } = params;
  const write = operation === 'call' && OFFICE_WRITES.has(tool);
  if (!slot || !['list', 'check', 'probe', 'call', 'fingerprint'].includes(operation)) return invalid;
  if (operation === 'list' && !OFFICE_MODULES.includes(name)) return invalid;
  if (operation === 'call' && (!OFFICE_READS.has(tool) && !write || !isRecord(args))) return invalid;
  if (write && OFFICE_CONFIRM.has(tool) && params.confirmed !== true) return invalid;
  let account;
  try { account = openVault(request.cindy.secrets['wecom_mcp_' + slot], binding); } catch { return required; }
  // Only a hash of the BotID leaves the worker. It recognizes an organization's
  // shared bot without a network request or exposing any credential.
  if (operation === 'fingerprint') {
    if (typeof account.botid !== 'string' || !/^[!-~]{1,512}$/.test(account.botid)) return required;
    return { status: 'ok', botIdSha256: createHash('sha256').update(account.botid).digest('hex') };
  }
  let submitted = false;
  try {
    const signal = AbortSignal.timeout(25000);
    let token = await bootstrap(send, account, signal);
    if (operation === 'check') return { status: 'connected' };
    if (operation === 'probe') {
      const [capabilities, identity] = await Promise.all([probeCapabilities(send, token), probeIdentity(send, token)]);
      return { status: 'connected', checkedAt: Date.now(), ...(identity ? { identity } : {}), capabilities };
    }
    const read = () => operation === 'list'
      ? gateway(send, token, 'service/discovery', { service: name }, signal)
      : gateway(send, token, tool, args, signal);
    let response;
    submitted = write;
    try { response = await read(); }
    catch (error) {
      if (error !== expiredToken || write) throw error;
      token = await bootstrap(send, account, signal);
      response = await read();
    }
    const result = operation === 'list' ? directory(response, name, tool) : response;
    const raw = JSON.stringify(result);
    // An echo of this connection's own credentials is never passed on, even masked.
    if ([account.secret, token].some((key) => raw.includes(JSON.stringify(key).slice(1, -1)) ||
        raw.includes(encodeURIComponent(key)))) throw blocked;
    const body = maskLinkCredentials(raw);
    if (Buffer.byteLength(body) > MCP_RESPONSE_LIMIT) throw unavailable;
    const packaged = chunk(body);
    return packaged.ok ? packaged : submitted ? unknown : unavailable;
  } catch (error) {
    // Never pass through raw provider exceptions, headers or credential data.
    if (submitted && !['OFFICE_REQUIRED', 'OFFICE_FORBIDDEN', 'OFFICE_BUSY'].includes(error?.errorCode)) return unknown;
    return error?.ok === false && error.errorCode ? error : unavailable;
  }
}

module.exports = { office };
