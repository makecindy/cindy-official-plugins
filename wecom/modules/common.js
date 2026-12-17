// Shared by the plugin runtime and, where needed, the settings page.
const MCP_SECRET = 'wecom_mcp_token';
const RESULT_LIMIT = 50 * 1024;

class WecomError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.code = code;
    Object.assign(this, options);
  }
}

function problem(code, message, options) {
  return new WecomError(code, message, options);
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireObject(value) {
  if (!object(value)) throw problem('INVALID_ARGUMENT', '请传入 JSON 对象。');
  return value;
}

function textField(value, field, max, optional = false) {
  if (value === undefined && optional) return '';
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.length > max) {
    throw problem('INVALID_ARGUMENT', `${field} 需要有效文本，最长 ${max} 字符。`);
  }
  return value.trim();
}

function intField(value, field, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw problem('INVALID_ARGUMENT', `${field} 需要 ${min} 至 ${max} 的整数。`);
  }
  return value;
}

function bytes(text) {
  return new TextEncoder().encode(text).byteLength;
}

function jsonBody(value) {
  try { return JSON.parse(value); } catch { return null; }
}

async function readLocal(path) {
  const result = await fetch(path);
  if (!result.ok) throw problem('HOST_UNAVAILABLE', '无法读取 Cindy 插件设置，请重新打开插件。');
  return result.json();
}

async function hostContext() {
  const result = await cindy.request({ kind: 'app-context' });
  if (!result?.ok || !object(result.context)) throw problem('HOST_UNAVAILABLE', '无法读取当前 Cindy 身份。');
  return result.context;
}

const PRE_NETWORK_ERRORS = new Set([
  'DNS_FAILED', 'CONNECTION_REFUSED', 'PERMISSION_DENIED', 'NETWORK_INVALID_REQUEST',
  'NETWORK_INSECURE_ORIGIN', 'NETWORK_CREDENTIAL_UNAVAILABLE',
]);

function notSent(response) {
  return PRE_NETWORK_ERRORS.has(response?.errorCode) || /^凭证「/.test(response?.message ?? '');
}

function outcomeUnknown(operation) {
  return problem('OUTCOME_UNKNOWN', '远端可能已执行。请先在企业微信核对结果，禁止自动重试。', {
    outcome: 'unknown', retry_prohibited: true, operation,
  });
}

function failureResult(error) {
  if (!(error instanceof WecomError)) {
    return { ok: false, errorCode: 'WECOM_OPERATION_FAILED', message: '企业微信操作未完成，请核对当前状态。' };
  }
  const { code, message, outcome, retry_prohibited, operation, status } = error;
  return {
    ok: false, errorCode: code, message,
    ...(outcome ? { outcome } : {}), ...(retry_prohibited ? { retry_prohibited } : {}),
    ...(operation ? { operation } : {}), ...(status ? { status } : {}),
  };
}

function resultPath(value) {
  if (value === undefined) return undefined;
  const path = textField(value, 'out_file', 240);
  if (!/^(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_.-]+\.json$/.test(path) ||
      path.split('/').some((part) => part === '.' || part === '..')) {
    throw problem('INVALID_ARGUMENT', 'out_file 需要会话工作目录内的 .json 相对路径。');
  }
  return path;
}

async function deliver(data, callId, outFile) {
  const content = JSON.stringify(data);
  const size = bytes(content);
  if (!outFile && size <= RESULT_LIMIT) return { data };
  const outcome = data?.outcome ? { outcome: data.outcome, ...(data.partial ? { partial: true } : {}) } : {};
  try {
    const response = await cindy.fs({
      op: 'write', root: 'workdir', callId, content,
      path: outFile ?? `wecom-result-${crypto.randomUUID()}.json`,
    });
    if (response?.ok) return { ...outcome, saved_to: response.path, bytes: response.bytes ?? size };
  } catch { /* Some workspaces cannot receive local files. */ }
  const note = '完整结果未能写入工作目录。可缩小读取范围后再查询。';
  if (size <= RESULT_LIMIT) return { data, note };
  return { ...outcome, truncated: true, bytes: size, note, preview: content.slice(0, 1800) };
}

async function serial(queue, key, work) {
  const prior = queue.get(key) ?? Promise.resolve();
  const current = prior.catch(() => {}).then(work);
  queue.set(key, current);
  try { return await current; }
  finally { if (queue.get(key) === current) queue.delete(key); }
}
