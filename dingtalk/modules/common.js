// Shared runtime helpers. Agent-facing messages stay in Chinese like the other
// official IM plugins; user-facing UI text comes from locales/ui.js.
const DT_ACCOUNT = 'dingtalk_account';
const RESULT_LIMIT = 50 * 1024;

class DingtalkError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.code = code;
    Object.assign(this, options);
  }
}

function problem(code, message, options) {
  return new DingtalkError(code, message, options);
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireObject(value) {
  if (!object(value)) throw problem('INVALID_ARGUMENT', '请传入 JSON 对象。');
  return value;
}

function textField(value, field, max, optional = false) {
  if ((value === undefined || value === '') && optional) return '';
  if (typeof value !== 'string' || !value.trim() || value.length > max ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    throw problem('INVALID_ARGUMENT', `${field} 需要有效文本，最长 ${max} 字符。`);
  }
  return value.trim();
}

function cleanText(value, max) {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim().slice(0, max)
    : '';
}

function bytes(text) {
  return new TextEncoder().encode(text).byteLength;
}

function jsonBody(value) {
  try { return JSON.parse(value); } catch { return null; }
}

async function hostContext() {
  const result = await cindy.request({ kind: 'app-context' });
  if (!result?.ok || !object(result.context)) throw problem('HOST_UNAVAILABLE', '无法读取当前 Cindy 身份。');
  return result.context;
}

let currentLocale = 'en';
async function refreshLocale() {
  try { currentLocale = dtLocale((await hostContext()).locale); } catch { /* Keep the last known locale. */ }
  return currentLocale;
}

function ui(key, values) {
  return dtText(currentLocale, key, values);
}

async function readKv() {
  try {
    const response = await fetch('/kv');
    if (!response.ok) return {};
    const data = await response.json();
    return object(data) ? data : {};
  } catch { return {}; }
}

function outcomeUnknown(operation) {
  return problem('OUTCOME_UNKNOWN', '请求可能已在钉钉执行。请先在钉钉核对结果，禁止自动重试。', {
    outcome: 'unknown', retry_prohibited: true, operation,
  });
}

function failureResult(error) {
  if (!(error instanceof DingtalkError)) {
    return { ok: false, errorCode: 'DINGTALK_OPERATION_FAILED', message: '钉钉操作未完成，请核对当前状态。' };
  }
  const { code, message, outcome, retry_prohibited, operation, status, access, detail } = error;
  return {
    ok: false, errorCode: code, message,
    ...(outcome ? { outcome } : {}), ...(retry_prohibited ? { retry_prohibited } : {}),
    ...(operation ? { operation } : {}), ...(status ? { status } : {}),
    ...(access ? { access } : {}), ...(detail ? { detail } : {}),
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

// Large results go to the task workspace instead of the model context.
async function deliver(data, callId, outFile) {
  const content = JSON.stringify(data);
  const size = bytes(content);
  if (!outFile && size <= RESULT_LIMIT) return { data };
  const outcome = data?.outcome ? { outcome: data.outcome } : {};
  try {
    const response = await cindy.fs({
      op: 'write', root: 'workdir', callId, content,
      path: outFile ?? `dingtalk-result-${crypto.randomUUID()}.json`,
    });
    if (response?.ok) return { ...outcome, saved_to: response.path, bytes: response.bytes ?? size };
  } catch { /* Some workspaces cannot receive local files. */ }
  const note = '完整结果未能写入工作目录。可缩小读取范围后再查询。';
  if (size <= RESULT_LIMIT) return { data, note };
  return { ...outcome, truncated: true, bytes: size, note, preview: content.slice(0, 1800) };
}

async function readJson(path, fallback) {
  try {
    const res = await cindy.fs({ op: 'read', root: 'data', path });
    if (!res?.ok || typeof res.content !== 'string') return fallback;
    const parsed = JSON.parse(res.content);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

async function writeJson(path, data) {
  try {
    const res = await cindy.fs({ op: 'write', root: 'data', path, content: JSON.stringify(data) });
    return !!res?.ok;
  } catch {
    return false;
  }
}

function serial(queue, key, work) {
  const prior = queue.get(key) ?? Promise.resolve();
  const current = prior.catch(() => {}).then(work);
  queue.set(key, current);
  const release = () => { if (queue.get(key) === current) queue.delete(key); };
  current.then(release, release);
  return current;
}
