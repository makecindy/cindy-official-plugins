'use strict';

/**
 * Classifies Antigravity account / quota / capacity / connectivity ACP errors into Cindy's
 * plugin-engine protocol (`error.data._meta.cindy = { kind, resetsAt?, model?, proxy? }`).
 *
 * Also handles `agy acp`'s step-error wire behavior: `agy` reports terminal step
 * failures as a standalone `\n⚠ <message>\n` `agent_message_chunk` followed by a
 * normal `session/prompt` result (`stopReason: "end_turn"`). The relay holds a
 * single candidate warning chunk while a prompt is active, flushes it immediately
 * if real content follows, and converts a terminal warning-only ending into a
 * JSON-RPC error: classified account/quota/capacity warnings carry `_meta.cindy`,
 * while unclassified warnings (such as upstream HTTP 404/500 transport failures)
 * are converted to plain `-32603` errors only when confirmed by a matching agent
 * executor failure in `agy`'s private session log. `⚠ Verification Required` is
 * always passed through so Cindy's host verification recovery can handle it.
 */

const fs = require('node:fs');
const { gatewayLogReader } = require('./agy-probe-log.js');
const { isIP } = require('node:net');
const { isObject, isSessionOpen } = require('./agy-mcp.js');
const { hasIsolatedStoreFile, isIsolationUnverified } = require('./agy-account-dir.js');

const QUOTA_REASONS = new Set([
  'QUOTA_EXHAUSTED',
  'SUBSCRIPTION_QUOTA_EXHAUSTED',
  'MODEL_QUOTA_EXHAUSTED',
  'GEMINI_ENTERPRISE_USER_QUOTA_EXHAUSTED',
  'SPEND_CAP_REACHED',
]);

const OVERLOADED_REASONS = new Set([
  'MODEL_CAPACITY_EXHAUSTED',
  'CAPACITY_EXHAUSTED',
  'PREFILL_QUEUE_OVERLOADED',
  'OVERLOADED',
  'RATE_LIMITED',
  'RATE_LIMIT_EXCEEDED',
  'UNAVAILABLE',
]);

const AUTH_TEXT = /\bauthentication required\b|\bnot logged into antigravity\b|\bUNAUTHENTICATED\b|\bsign[- ]?in required\b/i;
const QUOTA_TEXT = /you have exhausted your quota|prepaid balance is insufficient|\b(?:individual|third[- ]?party|subscription|model|daily|weekly|monthly)\s+quota\s+(?:reached|exhausted|exceeded)\b|\bexceeded\s+(?:the\s+|your\s+)?(?:individual|third[- ]?party|subscription|model|daily|weekly|monthly)\s+quota\b|\busage[\s_-]?limit[\s_-]?(?:reached|exceeded)\b|(?<![A-Z_])QUOTA_EXHAUSTED\b/i;
const OVERLOADED_TEXT = /\bMODEL_CAPACITY_EXHAUSTED\b|\bPREFILL_QUEUE_OVERLOADED\b|\bCAPACITY_EXHAUSTED\b|\b(?:model|server|service)\s+overloaded\b|\brate[- ]?limit(?:ed| exceeded)?\b/i;

const NETWORK_WARNING = 'There was a network issue connecting to the server, please try again.';
const EXECUTOR_POST_EOF_RE = /^agent executor error: .*\bPost "[^"\r\n]+": EOF$/;
const WARNING_CHUNK_RE = /^\r?\n⚠ ([^\r\n]+)\r?\n$/;
/** Handled directly by Cindy host's AcpUpdateTranslator.verificationWarning() on `end_turn`. */
const VERIFICATION_REQUIRED_TEXT = /^Verification Required$/;
const RELATIVE_RESET_RE = /\b(?:resets?|retry(?:\s+after)?|try\s+again)\s+(?:in\s+)?(?:~\s*|about\s+)?(?:(\d+)\s*d(?:ays?)?\s*)?(?:(\d+)\s*h(?:ours?|rs?)?\s*)?(?:(\d+)\s*m(?:in(?:ute)?s?)?\s*)?(?:(\d+)\s*s(?:ec(?:ond)?s?)?)?(?=$|[\s.,;!?)])/i;
const ISO_TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})\b/g;

/** Matches Cindy's USAGE_LIMIT_MAX_WAIT_MS (8 days) so bogus relative durations are ignored. */
const MAX_RELATIVE_RESET_MS = 8 * 24 * 60 * 60 * 1000;
const MAX_TRACKED_REQUESTS = 256;

/** Updates that prove the agent continued doing work/output after a warning chunk. */
const CONTENT_SESSION_UPDATES = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
  'plan_update',
  'user_message_chunk',
]);

/**
 * Updates that open a new model/tool step within the same prompt. After one of these,
 * a standalone `\n⚠ <error>\n` chunk starts a fresh reply rather than continuing earlier text.
 */
const STEP_RESET_UPDATES = new Set([
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
  'plan_update',
  'user_message_chunk',
]);

/** Caps how much of agy's private `--log-file` tail is inspected for a single prompt. */
const MAX_TASK_LOG_DELTA_BYTES = 256 * 1024;
/** glog line prefix written by agy (`I/W/E/FMMDD HH:MM:SS.uuuuuu pid file:line] ...`). */
const AGY_GLOG_LINE_RE = /^[IWEF]\d{4} [\d:.]+\s+\d+ [^:\]\r\n]+:\d+\] /m;
const AGY_ERROR_LOG_LINE_RE = /^E\d{4} [\d:.]+\s+\d+ ([^:\]\r\n]+:\d+)\] (.+)$/gm;
const AGY_WARN_OR_ERROR_LOG_LINE_RE = /^[WE]\d{4} [\d:.]+\s+\d+ ([^:\]\r\n]+:\d+)\] (.+)$/gm;
const AGY_EXECUTOR_ERROR_RE = /\b(?:agent executor error|generating and executing|transport error|streamGenerateContent)\b/i;
/** Tighter executor-failure match for unclassified warnings so background poll/watcher/title errors never match. */
const AGY_EXECUTOR_FAILURE_RE = /\b(?:agent executor error|failed to construct executor|generating and executing)\b/i;
/** agy glog lines recording a failed on-demand available-models / model-config fetch. */
const AGY_MODEL_CATALOG_PRIMARY_FAILURE_RE = /\bCache\(availableModels\):\s*Singleflight refresh failed:|\bfailed to get model config:/;
/** Background poll line — only used before a healthy model catalog has ever been observed. */
const AGY_MODEL_CATALOG_POLL_FAILURE_RE = /\bFailed to poll FetchAvailableModels:/;
/** Executor failures caused when agy could not fetch its model catalog before a prompt. */
const MODEL_CATALOG_EXECUTOR_ERROR_RE = /\bplan model not specified\b|\bunknown model key\b[^\r\n]{0,200}\bmodel not found\b/i;
const HOSTNAME_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*\.?$/i;
const PROXY_AUTHORITY_RE = /^(\[[a-f0-9:.]+\]|[^:\s[\]]+):([1-9]\d{0,4})$/i;
const PROXY_CONNECT_DIAL_RE = /\bproxyconnect tcp[46]?:\s*dial tcp[46]?\s+((?:[a-z0-9.-]+|\[[a-f0-9:.]+\]):\d{1,5}):\s*(.+)$/i;
const SOCKS_CONNECT_DIAL_RE = /\bsocks connect tcp[46]?\s+((?:[a-z0-9.-]+|\[[a-f0-9:.]+\]):\d{1,5})->(?:[a-z0-9.-]+|\[[a-f0-9:.]+\]):\d{1,5}:\s*(.+)$/i;
const SOCKS_CONNECT_BARE_DIAL_RE = /\bsocks connect tcp[46]?\s+((?:[a-z0-9.-]+|\[[a-f0-9:.]+\]):\d{1,5}):\s*(.+)$/i;
const PROXY_CONNECT_GENERIC_RE = /\b(?:proxyconnect|socks connect) tcp[46]?[^:\r\n]{0,120}:\s*(.+)$/i;
const DIRECT_TRANSPORT_ERROR_RE = /\b(?:dial tcp[46]?|read tcp[46]?|TLS handshake timeout|context deadline exceeded|i\/o timeout|timed out|connection refused|actively refused|no such host|network is unreachable|no route to host|host is down|connection reset by peer|unexpected EOF|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|ENETUNREACH|EHOSTUNREACH)\b|:\s*EOF\s*$/i;

function hasModelCatalog(configOptions) {
  if (!Array.isArray(configOptions)) return false;
  const modelOption = configOptions.find((entry) =>
    isObject(entry) && entry.type === 'select' && (entry.category === 'model' || entry.id === 'model'));
  if (!modelOption || !Array.isArray(modelOption.options)) return false;
  for (const item of modelOption.options) {
    if (!isObject(item)) continue;
    if (Array.isArray(item.options)) {
      if (item.options.some((grouped) => isObject(grouped) && typeof grouped.value === 'string' && grouped.value.trim())) {
        return true;
      }
    } else if (typeof item.value === 'string' && item.value.trim()) {
      return true;
    }
  }
  return false;
}

function sanitizeProxyEndpoint(raw) {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  // eslint-disable-next-line no-control-regex
  if (!trimmed || trimmed.length > 256 || /[\u0000-\u001f\u007f\s@]/.test(trimmed)) return undefined;
  const match = PROXY_AUTHORITY_RE.exec(trimmed);
  if (!match) return undefined;
  const hostToken = match[1];
  const port = Number(match[2]);
  if (port < 1 || port > 65535) return undefined;
  if (hostToken.startsWith('[') && hostToken.endsWith(']')) {
    const ipv6 = hostToken.slice(1, -1);
    return isIP(ipv6) === 6 ? `[${ipv6}]:${port}` : undefined;
  }
  if (isIP(hostToken) === 4) return `${hostToken}:${port}`;
  if (HOSTNAME_RE.test(hostToken) && !/^\d+(?:\.\d+)*$/.test(hostToken)) {
    return `${hostToken}:${port}`;
  }
  return undefined;
}

function classifyTransportCause(detail, proxy) {
  const text = typeof detail === 'string' ? detail : '';
  if (/connection refused|actively refused|ECONNREFUSED/i.test(text)) {
    return proxy ? `connect ECONNREFUSED ${proxy}` : 'ECONNREFUSED';
  }
  if (/proxy authentication required|authentication required|\b407\b/i.test(text)) {
    return 'proxy rejected connection (HTTP 407)';
  }
  if (/i\/o timeout|deadline exceeded|TLS handshake timeout|timed out|ETIMEDOUT/i.test(text)) return 'ETIMEDOUT';
  if (/connection reset|ECONNRESET/i.test(text)) return 'ECONNRESET';
  if (/no such host|ENOTFOUND/i.test(text)) return 'ENOTFOUND';
  if (/network is unreachable|ENETUNREACH/i.test(text)) return 'ENETUNREACH';
  if (/no route to host|host is down|EHOSTUNREACH/i.test(text)) return 'EHOSTUNREACH';
  if (/\bEOF\b/i.test(text)) return 'socket hang up (EOF)';
  return null;
}

function formatProxyFailureMessage(proxyFailure) {
  const via = proxyFailure.proxy ? `outbound proxy ${proxyFailure.proxy}` : 'outbound proxy';
  return `upstream unreachable via ${via} (${proxyFailure.causeLabel})`;
}

function parseProxyDialFailure(text) {
  if (typeof text !== 'string' || !text) return null;
  const dial = PROXY_CONNECT_DIAL_RE.exec(text)
    ?? SOCKS_CONNECT_DIAL_RE.exec(text)
    ?? SOCKS_CONNECT_BARE_DIAL_RE.exec(text);
  if (dial) {
    const proxy = sanitizeProxyEndpoint(dial[1]);
    const causeLabel = classifyTransportCause(dial[2], proxy) ?? 'proxy connection failed';
    return {
      viaProxy: true,
      proxy,
      causeLabel,
      info: { kind: 'network-error', ...(proxy ? { proxy } : {}) },
    };
  }
  const generic = PROXY_CONNECT_GENERIC_RE.exec(text);
  if (generic) {
    const causeLabel = classifyTransportCause(generic[1], undefined) ?? 'proxy connection failed';
    return {
      viaProxy: true,
      proxy: undefined,
      causeLabel,
      info: { kind: 'network-error' },
    };
  }
  return null;
}

function parseModelCatalogConnectivityFailure(text) {
  const proxyFailure = parseProxyDialFailure(text);
  if (proxyFailure) {
    return {
      info: proxyFailure.info,
      message: `Antigravity could not load available models: ${formatProxyFailureMessage(proxyFailure)}.`,
    };
  }
  if (typeof text !== 'string' || !DIRECT_TRANSPORT_ERROR_RE.test(text)) return null;
  const causeLabel = classifyTransportCause(text, undefined) ?? 'network error';
  return {
    info: { kind: 'network-error' },
    message: `Antigravity could not load available models: upstream unreachable (${causeLabel}).`,
  };
}

function readTaskLogSlice(taskLog, startOffset) {
  if (!taskLog || typeof startOffset !== 'number' || startOffset < 0) return null;
  let fd;
  try {
    fd = fs.openSync(taskLog, 'r');
    const size = fs.fstatSync(fd).size;
    if (size <= startOffset) return null;
    const length = Math.min(size - startOffset, MAX_TASK_LOG_DELTA_BYTES);
    const readFrom = size - length;
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, readFrom);
    const slice = buf.toString('utf8', 0, bytesRead);
    return AGY_GLOG_LINE_RE.test(slice) ? slice : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function findModelCatalogNetworkFailure(taskLog, startOffset = 0, options) {
  const includeBackgroundPoll = options?.includeBackgroundPoll !== false;
  const slice = readTaskLogSlice(taskLog, startOffset);
  if (!slice) return null;
  AGY_WARN_OR_ERROR_LOG_LINE_RE.lastIndex = 0;
  let match;
  let latest = null;
  while ((match = AGY_WARN_OR_ERROR_LOG_LINE_RE.exec(slice)) !== null) {
    const body = match[2].trimEnd();
    if (
      !AGY_MODEL_CATALOG_PRIMARY_FAILURE_RE.test(body)
      && !(includeBackgroundPoll && AGY_MODEL_CATALOG_POLL_FAILURE_RE.test(body))
    ) {
      continue;
    }
    const parsed = parseModelCatalogConnectivityFailure(body);
    if (parsed) latest = parsed;
  }
  return latest;
}

function matchesExecutorLogError(body, errorText) {
  const trimmed = errorText.trim();
  if (!trimmed) return false;
  return body === trimmed || body.endsWith(`: ${trimmed}`);
}

function readTaskLogSize(file) {
  if (!file) return null;
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/**
 * Verifies a held terminal `⚠ <error>` chunk against bytes agy wrote to its private `--log-file`
 * during this prompt:
 *  - 'confirmed'   : an E-level glog line recorded this failure during the prompt (network errors
 *                    additionally need an execution failure, so background catalog polling cannot
 *                    confirm a warning the model merely quoted);
 *  - 'executor-eof': agy logged the raw POST failure behind its generic network warning;
 *  - 'unconfirmed' : agy actively wrote glog entries during the prompt without a matching error;
 *  - 'unavailable' : no active glog log for this prompt (fall back to wire step state).
 */
function confirmWarningInTaskLog(taskLog, startOffset, errorText, kind, now) {
  if (!taskLog || typeof startOffset !== 'number') return 'unavailable';
  let fd;
  try {
    fd = fs.openSync(taskLog, 'r');
    const size = fs.fstatSync(fd).size;
    if (size <= startOffset) return 'unavailable';
    const length = Math.min(size - startOffset, MAX_TASK_LOG_DELTA_BYTES);
    const readFrom = size - length;
    const buf = Buffer.alloc(length);
    const bytesRead = fs.readSync(fd, buf, 0, length, readFrom);
    const slice = buf.toString('utf8', 0, bytesRead);
    if (!AGY_GLOG_LINE_RE.test(slice)) return 'unavailable';
    AGY_ERROR_LOG_LINE_RE.lastIndex = 0;
    let match;
    while ((match = AGY_ERROR_LOG_LINE_RE.exec(slice)) !== null) {
      const source = match[1];
      const body = match[2].trimEnd();
      if (kind === null && errorText === NETWORK_WARNING && EXECUTOR_POST_EOF_RE.test(body)) {
        return 'executor-eof';
      }
      if (kind !== null) {
        // Background model-catalog polling reports the same `network-error` classification, so it must
        // never confirm a quoted `⚠` chunk on its own: only a real execution failure may fail the turn.
        if (kind === 'network-error' && !AGY_EXECUTOR_FAILURE_RE.test(body)) continue;
        if (body.includes(errorText)) return 'confirmed';
        if (source.startsWith('errorreport.go:') || AGY_EXECUTOR_ERROR_RE.test(body)) {
          const logged = classifyAccountErrorInfo({ text: body, now });
          if (logged && logged.kind === kind) return 'confirmed';
        }
      } else if (AGY_EXECUTOR_FAILURE_RE.test(body) && matchesExecutorLogError(body, errorText)) {
        return 'confirmed';
      }
    }
    return 'unconfirmed';
  } catch {
    return 'unavailable';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function parseRelativeResetMs(text, now) {
  if (typeof text !== 'string' || !text) return undefined;
  const match = RELATIVE_RESET_RE.exec(text);
  if (!match || (match[1] === undefined && match[2] === undefined && match[3] === undefined && match[4] === undefined)) {
    return undefined;
  }
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const minutes = Number(match[3] ?? 0);
  const seconds = Number(match[4] ?? 0);
  const delayMs = (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
  if (!Number.isSafeInteger(delayMs) || delayMs <= 0 || delayMs > MAX_RELATIVE_RESET_MS) return undefined;
  return now + delayMs;
}

function parseTextIsoResetMs(text, now) {
  if (typeof text !== 'string' || !text) return undefined;
  for (const value of text.match(ISO_TIMESTAMP_RE) ?? []) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && Number.isSafeInteger(parsed) && parsed > now) return parsed;
  }
  return undefined;
}

function parseFutureResetMs(data, text, now) {
  if (isObject(data)) {
    for (const field of ['resetsAt', 'resetAtMs', 'resetTime', 'quotaResetTime', 'reset_time', 'quota_reset_time']) {
      const value = data[field];
      if (typeof value === 'number' && Number.isSafeInteger(value) && value > now) return value;
      if (typeof value === 'string' && value.trim()) {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed) && Number.isSafeInteger(parsed) && parsed > now) return parsed;
      }
    }
  }
  return parseTextIsoResetMs(text, now) ?? parseRelativeResetMs(text, now);
}

function normalizeCode(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

const AGY_OAUTH_VALIDATION_FAILURE_RE = /\bValidation failed:\s*(.+)$/;

function isOAuthValidationNetworkError(logText) {
  if (typeof logText !== 'string' || !logText) return false;
  for (const line of logText.split(/\r?\n/)) {
    const match = /^E\d{4} [\d:.]+\s+\d+ server_oauth\.go:\d+\] (.+)$/.exec(line);
    if (!match) continue;
    const detail = AGY_OAUTH_VALIDATION_FAILURE_RE.exec(match[1])?.[1];
    if (!detail) continue;
    if (parseProxyDialFailure(detail) || DIRECT_TRANSPORT_ERROR_RE.test(detail)) return true;
  }
  return false;
}

function isSignInRequired(error) {
  return !!error && (error.code === -32000 || (!parseProxyDialFailure(error.message || '') && AUTH_TEXT.test(error.message || '')));
}

function classifyAccountErrorInfo({ code, data, text, now }) {
  const reason = isObject(data) ? normalizeCode(data.reason) : '';
  const status = isObject(data) ? normalizeCode(data.status) : '';
  const message = typeof text === 'string' ? text : '';

  if (code === -32000 || reason === 'AUTH_REQUIRED' || status === 'UNAUTHENTICATED') {
    return { kind: 'auth-required' };
  }
  if (QUOTA_REASONS.has(reason) || QUOTA_REASONS.has(status)) {
    const info = { kind: 'usage-limit' };
    const resetsAt = parseFutureResetMs(data, message, now);
    if (resetsAt !== undefined) info.resetsAt = resetsAt;
    return info;
  }
  if (OVERLOADED_REASONS.has(reason) || OVERLOADED_REASONS.has(status)) {
    return { kind: 'overloaded' };
  }
  // Proxy transport failures (including HTTP 407 Proxy Authentication Required and SOCKS5
  // authentication required) must win over free-text auth/quota/overload matching.
  const proxyFailure = parseProxyDialFailure(message);
  if (proxyFailure) {
    return proxyFailure.info;
  }
  if (AUTH_TEXT.test(message)) {
    return { kind: 'auth-required' };
  }
  if (QUOTA_TEXT.test(message)) {
    const info = { kind: 'usage-limit' };
    const resetsAt = parseFutureResetMs(data, message, now);
    if (resetsAt !== undefined) info.resetsAt = resetsAt;
    return info;
  }
  if (OVERLOADED_TEXT.test(message)) {
    return { kind: 'overloaded' };
  }
  return null;
}

function attachCindyMeta(message, info, overrideMessage) {
  const error = message.error;
  const data = isObject(error.data) ? error.data : {};
  const meta = isObject(data._meta) ? data._meta : {};
  return {
    ...message,
    error: {
      ...error,
      ...(overrideMessage !== undefined ? { message: overrideMessage } : {}),
      data: {
        ...data,
        _meta: {
          ...meta,
          cindy: info,
        },
      },
    },
  };
}

function classifyAccountErrorResponse(message, now = Date.now()) {
  if (!isObject(message)) return message;
  const error = message.error;
  if (!isObject(error) || (error.data !== undefined && !isObject(error.data))) return message;
  const data = error.data ?? {};
  if (data._meta !== undefined && !isObject(data._meta)) return message;
  const meta = data._meta ?? {};
  if (meta.cindy !== undefined) return message;

  const rawMessage = typeof error.message === 'string' ? error.message : '';
  const info = classifyAccountErrorInfo({
    code: error.code,
    data,
    text: rawMessage,
    now,
  });
  if (!info) return message;
  const proxyFailure = info.kind === 'network-error' ? parseProxyDialFailure(rawMessage) : null;
  return attachCindyMeta(message, info, proxyFailure ? formatProxyFailureMessage(proxyFailure) : undefined);
}

/** The diagnostics line an entry writes before it stops a session the relay refused for `violation`. */
function isolationViolationLine(violation) {
  return violation === 'unverified'
    ? '[agy-acp] This Antigravity account has not passed the isolated sign-in check since its last sign-in; stopping so another account is never used in its place.\n'
    : '[agy-acp] Antigravity opened a session without isolated sign-in files; stopping to prevent default-login fallback.\n';
}

/**
 * Tracks session open / prompt request IDs and agy's warning chunks so both
 * explicit JSON-RPC errors and terminal `⚠ <error>` message chunks carry `_meta.cindy`.
 */
function accountErrorRelay(nowFn = Date.now, options) {
  const accountDir = options && typeof options.accountDir === 'string' && options.accountDir ? options.accountDir : null;
  const onIsolationViolation = options && typeof options.onIsolationViolation === 'function' ? options.onIsolationViolation : null;
  const taskLog = options && typeof options.taskLog === 'string' && options.taskLog ? options.taskLog : null;
  const hostRouted = Boolean(options && options.hostRouted);
  const readGateway = options?.readGateway || gatewayLogReader(taskLog);
  const filterHostRoutedInfo = (info) => (
    hostRouted && info && (info.kind === 'auth-required' || info.kind === 'usage-limit')
      ? null
      : info
  );
  const pending = new Map();
  /** Task-log offset after the most recent valid model catalog was observed on the wire. */
  let catalogBaselineOffset = 0;
  let catalogReady = false;

  function markCatalogReady() {
    catalogReady = true;
    const size = readTaskLogSize(taskLog);
    if (typeof size === 'number' && size > catalogBaselineOffset) catalogBaselineOffset = size;
  }

  function rewriteModelCatalogFailure(id, rawMessage, existingData, promptLogOffset) {
    if (typeof rawMessage !== 'string' || !MODEL_CATALOG_EXECUTOR_ERROR_RE.test(rawMessage)) return null;
    if (existingData !== undefined && !isObject(existingData)) return null;
    const data = existingData ?? {};
    if (data._meta !== undefined && !isObject(data._meta)) return null;
    const meta = data._meta ?? {};
    if (meta.cindy !== undefined) return null;
    const startOffset = catalogReady && typeof promptLogOffset === 'number'
      ? Math.max(catalogBaselineOffset, promptLogOffset)
      : catalogBaselineOffset;
    const failure = findModelCatalogNetworkFailure(taskLog, startOffset, {
      includeBackgroundPoll: !catalogReady,
    });
    if (!failure) return null;
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: failure.message,
        data: {
          ...data,
          _meta: {
            ...meta,
            cindy: failure.info,
          },
        },
      },
    };
  }

  function activePrompt(sessionId) {
    for (const entry of pending.values()) {
      if (entry.sessionId === sessionId) return entry;
    }
  }

  function hasActiveTaskLog() {
    return taskLog !== null && readTaskLogSize(taskLog) > 0;
  }

  function steeringDispatched(sessionId) {
    const prompt = sessionId && activePrompt(sessionId);
    // Steering opens a new user turn inside the active prompt; a warning afterwards starts fresh.
    if (prompt && !prompt.warning) prompt.stepHadText = false;
  }

  return {
    steeringDispatched,

    request(message) {
      if (!isObject(message) || message.id === undefined) return;
      if (message.method === '_session/steering') {
        steeringDispatched(message.params?.sessionId);
        return;
      }
      const sessionOpen = isSessionOpen(message.method);
      if (sessionOpen || message.method === 'session/prompt') {
        if (pending.size >= MAX_TRACKED_REQUESTS) {
          const oldest = pending.keys().next().value;
          pending.delete(oldest);
        }
        const sessionId = message.method === 'session/prompt' && typeof message.params?.sessionId === 'string'
          ? message.params.sessionId
          : undefined;
        // Notifications only identify the session. Overlapping prompts cannot attribute a text warning.
        const previous = sessionId && activePrompt(sessionId);
        if (previous) previous.overlapping = true;
        pending.set(message.id, {
          method: message.method,
          sessionId,
          sessionOpen,
          overlapping: Boolean(previous),
          stepHadText: false,
          warning: null,
          logOffset: message.method === 'session/prompt' ? readTaskLogSize(taskLog) : null,
        });
      }
    },

    notification(message) {
      if (!isObject(message) || message.method !== 'session/update') return null;
      const params = isObject(message.params) ? message.params : null;
      const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : null;
      const update = isObject(params?.update) ? params.update : null;
      if (!sessionId || !update) return null;

      if (update.sessionUpdate === 'config_option_update' && hasModelCatalog(update.configOptions)) {
        markCatalogReady();
      }

      const prompt = activePrompt(sessionId);
      if (!prompt || !CONTENT_SESSION_UPDATES.has(update.sessionUpdate)) return null;

      let flushed = null;
      if (prompt.warning) {
        // More content makes the held chunk part of the visible reply, even if the next chunk is also a warning.
        flushed = [prompt.warning.rawMessage];
        prompt.warning = null;
        prompt.stepHadText = true;
      }

      if (STEP_RESET_UPDATES.has(update.sessionUpdate)) {
        // A tool call, plan, thought, or steer starts a new step; a later standalone warning is not continuing prior prose.
        prompt.stepHadText = false;
        return flushed ? { hold: false, flush: flushed } : null;
      }

      if (update.sessionUpdate !== 'agent_message_chunk') {
        return flushed ? { hold: false, flush: flushed } : null;
      }

      const content = update.content;
      if (content?.type === 'text' && typeof content.text === 'string') {
        if (!content.text.trim()) return flushed ? { hold: false, flush: flushed } : null;
        // ACP puts this CLI fallback on the same channel as model text. Hold a candidate warning
        // until the prompt settles (verified against agy's session log when available, otherwise only
        // when no prose preceded it in the current step). Explicit RPC errors are handled separately.
        if (!prompt.overlapping && (!prompt.stepHadText || hasActiveTaskLog())) {
          const match = WARNING_CHUNK_RE.exec(content.text);
          if (match) {
            const errorText = match[1];
            const trimmedError = errorText.trim();
            if (trimmedError) {
              const info = filterHostRoutedInfo(classifyAccountErrorInfo({ text: errorText, now: nowFn() }));
              const canHoldUnclassified = !info && hasActiveTaskLog() && !VERIFICATION_REQUIRED_TEXT.test(trimmedError);
              if (info || canHoldUnclassified) {
                prompt.warning = { rawMessage: message, errorText, info, hadPriorText: prompt.stepHadText };
                return flushed ? { hold: true, flush: flushed } : { hold: true };
              }
            }
          }
        }
      }
      prompt.stepHadText = true;
      return flushed ? { hold: false, flush: flushed } : null;
    },

    response(message, flush) {
      if (!isObject(message) || message.method !== undefined || message.id === undefined) return message;
      const tracked = pending.get(message.id);
      if (!tracked) return message;
      pending.delete(message.id);
      const held = !tracked.overlapping ? tracked.warning : null;
      if (!held && tracked.warning) flush?.(tracked.warning.rawMessage);

      if (tracked.sessionOpen && accountDir && message.error === undefined && isObject(message.result)) {
        // Unproven isolation first: such a directory can hold agy's files and still not be the account agy used.
        const violation = isIsolationUnverified(accountDir) ? 'unverified'
          : !hasIsolatedStoreFile(accountDir) ? 'missing-store'
            : null;
        if (violation) {
          if (onIsolationViolation) onIsolationViolation(violation);
          return {
            jsonrpc: '2.0',
            id: message.id,
            error: {
              code: -32000,
              message: violation === 'unverified'
                ? 'This Antigravity account has not passed the isolated sign-in check; sign in to it again before using it.'
                : 'Antigravity ignored isolated account storage; refusing to run on the default login.',
              data: { _meta: { cindy: { kind: 'auth-required' } } },
            },
          };
        }
      }

      if (tracked.sessionOpen && message.error === undefined && isObject(message.result)) {
        if (readGateway().blocked) {
          return {
            jsonrpc: '2.0', id: message.id,
            error: {
              code: -32603,
              message: 'Enterprise Gateway model discovery failed. No prompt was sent. Check the connection and retry.',
              data: { _meta: { cindy: { kind: 'network-error' } } },
            },
          };
        }
        if (hasModelCatalog(message.result.configOptions)) {
          markCatalogReady();
        } else if (tracked.method === 'session/new') {
          // Only intercept session/new here: session/resume and session/load may omit configOptions
          // on healthy resumes, and older Cindy Hosts wrap non-account resume errors into
          // AcpResumeUnavailableError. Resumed sessions that lost their model catalog are caught
          // and rewritten on the first session/prompt instead.
          const failure = findModelCatalogNetworkFailure(taskLog, catalogBaselineOffset, {
            includeBackgroundPoll: !catalogReady,
          });
          if (failure) {
            return {
              jsonrpc: '2.0',
              id: message.id,
              error: {
                code: -32603,
                message: failure.message,
                data: {
                  _meta: {
                    cindy: failure.info,
                  },
                },
              },
            };
          }
        }
      }

      if (isObject(message.error)) {
        const normalizeHostRoutedError = (msg) => {
          if (!hostRouted || !isObject(msg?.error)) return msg;
          if (msg.error.code !== -32000) return msg;
          return {
            ...msg,
            error: {
              ...msg.error,
              code: -32603,
            },
          };
        };
        const rawClassified = classifyAccountErrorResponse(message, nowFn());
        const classified = hostRouted && rawClassified !== message
          && (rawClassified.error?.data?._meta?.cindy?.kind === 'auth-required'
            || rawClassified.error?.data?._meta?.cindy?.kind === 'usage-limit')
          ? normalizeHostRoutedError(message)
          : normalizeHostRoutedError(rawClassified);
        const sameAsOriginal = classified === message
          || (hostRouted && classified.error?.message === message.error.message && classified.error?.data === message.error.data);
        if (!sameAsOriginal || !held) {
          if (held) {
            if (held.info) {
              if (held.hadPriorText) flush?.(held.rawMessage);
            } else if (confirmWarningInTaskLog(taskLog, tracked.logOffset, held.errorText, null, nowFn()) !== 'confirmed') {
              flush?.(held.rawMessage);
            }
          }
          if (sameAsOriginal) {
            const rewritten = rewriteModelCatalogFailure(message.id, message.error.message, message.error.data, tracked.logOffset);
            if (rewritten) return rewritten;
          }
          return classified;
        }
        if (!held.info) {
          if (confirmWarningInTaskLog(taskLog, tracked.logOffset, held.errorText, null, nowFn()) !== 'confirmed') {
            flush?.(held.rawMessage);
          }
          const rewritten = rewriteModelCatalogFailure(message.id, message.error.message, message.error.data, tracked.logOffset);
          if (rewritten) return rewritten;
          return normalizeHostRoutedError(message);
        }
        if (message.error.data !== undefined && !isObject(message.error.data)) {
          if (held.hadPriorText) flush?.(held.rawMessage);
          return normalizeHostRoutedError(message);
        }
        if (isObject(message.error.data) && message.error.data._meta !== undefined && !isObject(message.error.data._meta)) {
          if (held.hadPriorText) flush?.(held.rawMessage);
          return normalizeHostRoutedError(message);
        }
        if (isObject(message.error.data?._meta) && message.error.data._meta.cindy !== undefined) {
          if (held.hadPriorText) flush?.(held.rawMessage);
          return normalizeHostRoutedError(message);
        }
        const logVerdict = confirmWarningInTaskLog(taskLog, tracked.logOffset, held.errorText, held.info.kind, nowFn());
        if (logVerdict === 'confirmed' || (logVerdict === 'unavailable' && !held.hadPriorText)) {
          const proxyFailure = held.info.kind === 'network-error' ? parseProxyDialFailure(held.errorText) : null;
          return attachCindyMeta(normalizeHostRoutedError(message), held.info, proxyFailure ? formatProxyFailureMessage(proxyFailure) : undefined);
        }
        flush?.(held.rawMessage);
        return normalizeHostRoutedError(message);
      }

      if (held && message.result?.stopReason === 'end_turn') {
        const logVerdict = confirmWarningInTaskLog(taskLog, tracked.logOffset, held.errorText, held.info?.kind ?? null, nowFn());
        // Only the terminal warning plus a prompt-local executor failure signals exhausted retries.
        // Keep this out of the general classifier, which can fall back to text alone without a log.
        if (logVerdict === 'executor-eof') {
          return {
            jsonrpc: '2.0',
            id: message.id,
            error: {
              code: -32603,
              message: held.errorText,
              data: { _meta: { cindy: { kind: 'network-error' } } },
            },
          };
        }
        if (held.info) {
          if (logVerdict === 'confirmed' || (logVerdict === 'unavailable' && !held.hadPriorText)) {
            const directProxy = held.info.kind === 'network-error' ? parseProxyDialFailure(held.errorText) : null;
            const errorMessage = directProxy ? formatProxyFailureMessage(directProxy) : held.errorText;
            return {
              jsonrpc: '2.0',
              id: message.id,
              error: {
                code: held.info.kind === 'auth-required' ? -32000 : -32603,
                message: errorMessage,
                data: {
                  _meta: {
                    cindy: held.info,
                  },
                },
              },
            };
          }
        } else if (logVerdict === 'confirmed') {
          const rewritten = rewriteModelCatalogFailure(message.id, held.errorText, undefined, tracked.logOffset);
          if (rewritten) return rewritten;
          return {
            jsonrpc: '2.0',
            id: message.id,
            error: {
              code: -32603,
              message: held.errorText,
            },
          };
        }
      }

      if (held) flush?.(held.rawMessage);
      return message;
    },
  };
}

module.exports = { isSignInRequired, isOAuthValidationNetworkError, accountErrorRelay, classifyAccountErrorResponse, isolationViolationLine };
