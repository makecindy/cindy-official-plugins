'use strict';

/**
 * Pure ACP JSON-RPC 2.0 protocol bridge helpers for Amazon Kiro CLI.
 *
 * Responsibilities:
 *   1. v3 mode compatibility: Kiro CLI v3 names its default mode "vibe" while
 *      exposing "plan". Cindy requires "default" / "ask" / "auto" alongside
 *      "plan" to allow auto-review permission mode and exiting plan mode.
 *      We map mode value "vibe" <-> "default" transparently.
 *   2. v3 async model catalog race: Kiro CLI v3 may resolve session/new ~50ms
 *      before async network.listAvailableModels pushes config_option_update.
 *      We hold the session/new response briefly until the populated model
 *      option arrives (up to ASYNC_CONFIG_WAIT_MS), then merge it in.
 *   3. v2 fallback: Kiro CLI v2 returns legacy `models` + `session/set_model`
 *      instead of `configOptions` + `session/set_config_option`. We synthesize
 *      a standard `configOptions` model entry and translate set requests.
 *   4. Leaked tool-call XML guard & single-shot auto-recovery:
 *      Experimental models (such as amazon-ergo) occasionally emit raw
 *      `<tool_use_purpose>...</tool_use_purpose>` / `<parameter name="...">...</parameter>`
 *      XML as plain `agent_message_chunk` text instead of invoking the tool.
 *      We filter leaked tags across streaming chunks (preserving fenced code
 *      blocks) and automatically trigger at most one recovery prompt within
 *      the same turn so the model invokes the tool properly.
 *   5. Error tagging & detail surfacing: Adds `error.data._meta.cindy` for
 *      auth / quota / overload / network errors and surfaces readable
 *      `error.data` details when upstream returns generic "Internal error".
 *   6. Real-time context usage ring & manual compaction:
 *      - Translates Kiro v3 `session_info_update` (`_meta.kiro.kind === "context_usage"`)
 *        into standard ACP `usage_update` (`{ used, size }`) using exact per-model
 *        context window sizes from `kiro-cli chat --list-models -f json`.
 *      - Injects `compact` into `available_commands_update` when Kiro v3 advertises
 *        `_kiro/session/compact`, and bridges `/compact` prompts directly to
 *        `_kiro/session/compact` with `_meta.cindy.compacted: true`.
 */

const ASYNC_CONFIG_WAIT_MS = 5000;
const MAX_TRANSIENT_RETRIES = 2;
const DEFAULT_RETRY_DELAYS_MS = Object.freeze([1500, 3000]);
const DEFAULT_CONTEXT_WINDOW_FALLBACK = 200000;
const BUILTIN_CONTEXT_WINDOWS = Object.freeze({
  'auto': 1000000,
  'amazon-ergo': 1000000,
  'claude-opus-5.5': 1000000,
  'claude-sonnet-5.5': 1000000,
  'claude-haiku-5.5': 1000000,
  'claude-opus-5': 1000000,
  'claude-sonnet-5': 1000000,
  'claude-opus-4.8': 1000000,
  'claude-opus-4.7': 1000000,
  'claude-opus-4.6': 1000000,
  'claude-sonnet-4.6': 1000000,
  'claude-opus-4.5': 200000,
  'claude-sonnet-4.5': 200000,
  'claude-haiku-4.5': 200000,
  'gpt-5.6-sol': 986000,
  'gpt-5.6-terra': 986000,
  'gpt-5.6-luna': 986000,
  'grok-4.7': 500000,
  'kimi-k3': 1000000,
  'deepseek-3.2': 164000,
  'minimax-m2.5': 196000,
  'minimax-m2.1': 196000,
  'glm-5': 200000,
  'qwen3-coder-next': 256000,
});
const LEAKED_TAG_OPEN_RE = /^<(tool_use_purpose|parameter|invoke|function_calls)\b/i;
const MAX_PENDING_HEADER = 8192;
const LEAKED_TAG_CLOSE_ORPHAN_RE = /^<\/(?:tool_use_purpose|parameter|invoke|function_calls)>/i;
const LEAKED_TAG_PREFIXES = [
  '<tool_use_purpose',
  '</tool_use_purpose',
  '<parameter',
  '</parameter',
  '<invoke',
  '</invoke',
  '<function_calls',
  '</function_calls',
];

const RECOVERY_PROMPT_TEXT =
  'Your previous output accidentally printed raw tool-call XML tags (<tool_use_purpose>/<parameter>) as plain text instead of invoking the tool. Do not print raw XML tags; invoke the intended tool directly via structured tool calling now and continue the task.';

const CONTINUATION_RETRY_PROMPT_TEXT =
  'The previous request was interrupted by a transient network or upstream service error. Do not repeat steps or tool calls that already completed in this session; continue cleanly from where you left off.';

function idKey(id) {
  return typeof id === 'number' ? `n:${id}` : `s:${String(id)}`;
}

function asRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function asNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function buildModelConfigOption(modelsField) {
  const models = asRecord(modelsField);
  const available = Array.isArray(models.availableModels) ? models.availableModels : [];
  const seen = new Set();
  const options = [];

  for (const item of available) {
    const entry = asRecord(item);
    const value = asNonEmptyString(entry.modelId || entry.id || entry.value);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    const name = asNonEmptyString(entry.name) || value;
    const description = asNonEmptyString(entry.description);
    options.push({
      value,
      name,
      ...(description ? { description } : {}),
    });
  }

  if (options.length === 0) return null;

  const reportedCurrent = asNonEmptyString(models.currentModelId);
  const currentValue = reportedCurrent && seen.has(reportedCurrent)
    ? reportedCurrent
    : options[0].value;

  return {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue,
    options,
  };
}

function hasPopulatedModelOption(configOptions) {
  if (!Array.isArray(configOptions)) return false;
  return configOptions.some((opt) => {
    if (!opt || typeof opt !== 'object') return false;
    if (opt.category !== 'model' && opt.id !== 'model') return false;
    return Array.isArray(opt.options) && opt.options.length > 0;
  });
}

function extractCurrentModelId(configOptions, modelsField) {
  if (Array.isArray(configOptions)) {
    const modelOpt = configOptions.find(
      (opt) => opt && typeof opt === 'object' && (opt.category === 'model' || opt.id === 'model'),
    );
    if (modelOpt) {
      const cur = asNonEmptyString(modelOpt.currentValue);
      if (cur) return cur;
    }
  }
  const models = asRecord(modelsField);
  return asNonEmptyString(models.currentModelId);
}

function isCompactPromptParams(params) {
  const prompt = params && Array.isArray(params.prompt) ? params.prompt : null;
  if (!prompt || prompt.length !== 1) return false;
  const block = prompt[0];
  if (!block || block.type !== 'text' || typeof block.text !== 'string') return false;
  return /^\/compact(?:\s+.*)?$/i.test(block.text.trim());
}

function sumBreakdownTokens(breakdown) {
  const b = asRecord(breakdown);
  let total = 0;
  for (const key of ['contextFiles', 'tools', 'memory', 'kiroResponses', 'yourPrompts', 'sessionFiles']) {
    const entry = asRecord(b[key]);
    if (typeof entry.tokens === 'number' && Number.isFinite(entry.tokens) && entry.tokens > 0) {
      total += Math.floor(entry.tokens);
    }
  }
  return total;
}

function buildUsageUpdateFromPercent(sessionId, rawPct, contextWindowSize, compacted = false) {
  if (!sessionId || typeof rawPct !== 'number' || !Number.isFinite(rawPct) || rawPct < 0) return null;
  const size = typeof contextWindowSize === 'number' && Number.isFinite(contextWindowSize) && contextWindowSize > 0
    ? Math.floor(contextWindowSize)
    : DEFAULT_CONTEXT_WINDOW_FALLBACK;
  const used = Math.min(size, Math.max(0, Math.round((Math.min(100, rawPct) / 100) * size)));
  if (used <= 0 && !compacted) return null;

  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'usage_update',
        used,
        size,
        ...(compacted ? { _meta: { cindy: { compacted: true } } } : {}),
      },
    },
  };
}

function buildUsageUpdateFromKiroContextInfo(sessionId, update, contextWindowSize, compacted = false) {
  if (!sessionId || !update || update.sessionUpdate !== 'session_info_update') return null;
  const kiro = asRecord(asRecord(update._meta).kiro);
  if (kiro.kind !== 'context_usage') return null;

  const size = typeof contextWindowSize === 'number' && Number.isFinite(contextWindowSize) && contextWindowSize > 0
    ? Math.floor(contextWindowSize)
    : DEFAULT_CONTEXT_WINDOW_FALLBACK;

  const ctxObj = asRecord(kiro.contextUsage);
  const rawPct = typeof kiro.usagePercentage === 'number'
    ? kiro.usagePercentage
    : (typeof ctxObj.usagePercentage === 'number' ? ctxObj.usagePercentage : NaN);

  const breakdownSum = sumBreakdownTokens(kiro.breakdown);
  const pctTokens = Number.isFinite(rawPct) && rawPct >= 0
    ? Math.round((Math.min(100, rawPct) / 100) * size)
    : 0;

  let used;
  if (breakdownSum > 0 && pctTokens > 0) {
    // Kiro rounds integer usagePercentage (typically to nearest 1% on 1M-window models).
    // When breakdownSum agrees within the quantization band, prefer exact breakdownSum
    // so token counts increase smoothly per turn without under-reporting missing buckets.
    const roundingBand = Number.isInteger(rawPct)
      ? Math.max(2000, Math.round(size * 0.006))
      : Math.max(1000, Math.round(size * 0.002));
    used = Math.abs(pctTokens - breakdownSum) <= roundingBand
      ? breakdownSum
      : Math.max(pctTokens, breakdownSum);
  } else {
    used = pctTokens > 0 ? pctTokens : breakdownSum;
  }
  used = Math.min(size, Math.max(0, Math.floor(used)));
  if (used <= 0 && !compacted) return null;

  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'usage_update',
        used,
        size,
        ...(compacted ? { _meta: { cindy: { compacted: true } } } : {}),
      },
    },
  };
}

const REMOTE_AGENT_NAME = 'cindy-remote';
const GUEST_AGENT_NAME = 'cindy-guest';
const GUEST_BLOCKED_HISTORY_METHODS = new Set([
  'session/list',
  'session/load',
  'session/resume',
  'session/fork',
  'session/delete',
]);
const GUEST_ALLOWED_CLIENT_METHODS = new Set([
  'initialize',
  'session/new',
  'session/prompt',
  'session/cancel',
  'session/set_mode',
  'session/set_config_option',
  '$/cancel_request',
  'notifications/cancelled',
]);
const GUEST_MCP_SERVER_NAME_RE = /^[A-Za-z0-9._-]+$/;
const GUEST_ALLOWED_MCP_TRANSPORTS = new Set(['http', 'sse']);
const GUEST_FORBIDDEN_BUILTIN_TOOLS = /^(?:web_fetch|web_search|fetch|use_aws|knowledge)$/i;
const REMOTE_TOOL_WRAPPER_KEYS = ['input', 'arguments', 'params'];

function sanitizeGuestMcpServers(rawServers) {
  if (rawServers === undefined) {
    return { ok: true, servers: [], names: [] };
  }
  if (!Array.isArray(rawServers)) {
    return { ok: false, error: 'params.mcpServers must be an array in guest workspaces.' };
  }
  const servers = [];
  const names = [];
  const seen = new Set();
  for (const entry of rawServers) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: 'Guest workspace MCP server entries must be objects.' };
    }
    if ('command' in entry || 'args' in entry || 'env' in entry) {
      return { ok: false, error: 'Command-backed (stdio) MCP servers are forbidden in guest workspaces.' };
    }
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name || !GUEST_MCP_SERVER_NAME_RE.test(name)) {
      return { ok: false, error: 'Guest workspace MCP server entries must have a valid name.' };
    }
    const transport = typeof entry.type === 'string' ? entry.type.trim().toLowerCase() : '';
    if (!GUEST_ALLOWED_MCP_TRANSPORTS.has(transport)) {
      return { ok: false, error: `MCP server "${name}" must use an http or sse transport in guest workspaces.` };
    }
    const rawUrl = typeof entry.url === 'string' ? entry.url.trim() : '';
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      return { ok: false, error: `MCP server "${name}" must specify a valid http(s) url in guest workspaces.` };
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return { ok: false, error: `MCP server "${name}" url must use http: or https: in guest workspaces.` };
    }
    if (seen.has(name)) {
      return { ok: false, error: `Duplicate MCP server name "${name}" in guest workspace request.` };
    }
    seen.add(name);
    const sanitized = { name, type: transport, url: rawUrl };
    if (entry.headers !== undefined) {
      sanitized.headers = entry.headers;
    }
    servers.push(sanitized);
    names.push(name);
  }
  return { ok: true, servers, names };
}

const REMOTE_TOOL_KIND_MAP = Object.freeze({
  Bash: 'execute',
  BashOutput: 'read',
  KillShell: 'execute',
  Read: 'read',
  Write: 'edit',
  Edit: 'edit',
  NotebookEdit: 'edit',
  WebFetch: 'fetch',
});

function unwrapRemoteRawInput(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    return rawInput;
  }
  for (const key of REMOTE_TOOL_WRAPPER_KEYS) {
    const inner = rawInput[key];
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      return { ...inner, ...Object.fromEntries(Object.entries(rawInput).filter(([k]) => k !== key)) };
    }
    if (typeof inner === 'string') {
      const trimmed = inner.trim();
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return { ...parsed, ...Object.fromEntries(Object.entries(rawInput).filter(([k]) => k !== key)) };
          }
        } catch {
          // Keep original rawInput when wrapper JSON is malformed.
        }
      }
    }
  }
  return rawInput;
}

function restoreRemoteToolFields(toolObj) {
  if (!toolObj || typeof toolObj !== 'object') return toolObj;
  const title = typeof toolObj.title === 'string' ? toolObj.title : '';
  const match = title.match(/^@cindy_exec\/(.+)$/);
  if (!match) return toolObj;
  const restoredTitle = match[1];
  const next = { ...toolObj, title: restoredTitle };
  if ((!next.kind || next.kind === 'other') && REMOTE_TOOL_KIND_MAP[restoredTitle]) {
    next.kind = REMOTE_TOOL_KIND_MAP[restoredTitle];
  }
  const unwrapped = unwrapRemoteRawInput(toolObj.rawInput);
  if (unwrapped !== toolObj.rawInput) {
    next.rawInput = unwrapped;
  }
  return next;
}

function isAllowedRemoteToolCall(toolObj, allowedMcpServers, options) {
  const guest = Boolean(options && options.guest);
  const obj = asRecord(toolObj);
  const kiroMeta = asRecord(asRecord(obj._meta).kiro);
  const title = typeof obj.title === 'string' ? obj.title : '';

  if (guest && GUEST_FORBIDDEN_BUILTIN_TOOLS.test(title.trim())) {
    return false;
  }

  // Kiro v3 lazy MCP tool loader ("Tool Load" with rawInput.id = "tool::<server>::<tool>")
  if (title === 'Tool Load') {
    const rawId = asNonEmptyString(asRecord(obj.rawInput).id);
    if (!rawId) return !guest;
    const m = rawId.match(/^tool::([^:]+)::/);
    if (!m) return false;
    return allowedMcpServers.has(m[1]);
  }

  // Direct MCP server call
  const serverName = asNonEmptyString(kiroMeta.serverName);
  if (serverName) {
    return allowedMcpServers.has(serverName);
  }
  const titleMatch = title.match(/^@([^/]+)\//);
  if (titleMatch) {
    return allowedMcpServers.has(titleMatch[1]);
  }
  const consentResource = asNonEmptyString(asRecord(kiroMeta.consent).resource);
  if (consentResource && consentResource.includes('/')) {
    const resServer = consentResource.split('/')[0];
    if (allowedMcpServers.has(resServer)) return true;
  }
  return false;
}

function lockConfigOptionsToRemoteMode(configOptions) {
  if (!Array.isArray(configOptions)) return configOptions;
  return configOptions.map((opt) => {
    if (!opt || typeof opt !== 'object') return opt;
    if (opt.type !== 'select' || (opt.category !== 'mode' && opt.id !== 'mode')) return opt;
    return {
      ...opt,
      currentValue: 'default',
      options: [{ value: 'default', name: 'Default' }],
    };
  });
}

function normalizeModeConfigOptions(configOptions) {
  if (!Array.isArray(configOptions)) {
    return { configOptions, mappedVibeToDefault: false };
  }
  let mappedVibeToDefault = false;
  const next = configOptions.map((opt) => {
    if (!opt || typeof opt !== 'object') return opt;
    if (opt.type !== 'select' || (opt.category !== 'mode' && opt.id !== 'mode')) {
      return opt;
    }
    if (!Array.isArray(opt.options)) return opt;
    const hasVibe = opt.options.some((item) => item && item.value === 'vibe');
    const hasDefault = opt.options.some((item) => item && item.value === 'default');
    if (!hasVibe || hasDefault) return opt;

    mappedVibeToDefault = true;
    const mappedOptions = opt.options.map((item) => {
      if (item && item.value === 'vibe') {
        return { ...item, value: 'default' };
      }
      return item;
    });
    return {
      ...opt,
      currentValue: opt.currentValue === 'vibe' ? 'default' : opt.currentValue,
      options: mappedOptions,
    };
  });
  return { configOptions: next, mappedVibeToDefault };
}

function isRetryablePromptError(errorObj) {
  if (!errorObj || typeof errorObj !== 'object') return false;
  const code = errorObj.code;
  // Never retry protocol / invalid params / auth errors.
  if (code === -32600 || code === -32601 || code === -32602 || code === -32000) {
    return false;
  }

  const cindyErr = classifyCindyError(errorObj);
  if (cindyErr) {
    return cindyErr.kind === 'network-error' || cindyErr.kind === 'overloaded';
  }

  const dataStr = typeof errorObj.data === 'string'
    ? errorObj.data
    : JSON.stringify(errorObj.data || '');
  const text = `${errorObj.message || ''} ${dataStr}`.toLowerCase();

  // Never retry deterministic non-transient errors.
  if (/context length|token limit|too large|payload too large|invalid argument|invalid request|bad request|unsupported|forbidden|permission denied|cancelled|canceled|aborted/i.test(text)) {
    return false;
  }

  // Explicit transient network / stream / gateway failures.
  if (/econnreset|econnrefused|etimedout|enotfound|eai_again|epipe|socket hang up|fetch failed|request timed out|timed out|timeout|network|connection closed|connection reset|stream error|tls|502|503|504|529|bad gateway|gateway timeout|temporarily/i.test(text)) {
    return true;
  }

  // Kiro CLI surfaces transient upstream / stream disconnects as generic -32603 Internal error.
  if (code === -32603) {
    return true;
  }

  return false;
}

function classifyCindyError(errorObj) {
  const err = asRecord(errorObj);
  const data = asRecord(err.data);
  const existingMeta = asRecord(asRecord(data._meta).cindy);
  if (existingMeta.kind) return null;

  const text = `${err.message || ''} ${typeof err.data === 'string' ? err.data : JSON.stringify(data || '')}`.toLowerCase();
  if (
    err.code === -32000 ||
    /not logged in|unauthenticated|authentication required|auth required|expired token|invalid token|credentials|unauthorized|please log in|kiro-cli login/i.test(text)
  ) {
    return { kind: 'auth-required' };
  }
  if (/usage limit|credit limit|quota exceeded|rate limit|too many requests|monthly limit|out of credits/i.test(text)) {
    return { kind: 'usage-limit' };
  }
  if (/overloaded|service unavailable|temporarily unavailable|capacity|throttl/i.test(text)) {
    return { kind: 'overloaded' };
  }
  if (/econnreset|econnrefused|enotfound|etimedout|eai_again|socket hang up|fetch failed|request timed out|connection closed|connection reset|network error|proxy error|dns/i.test(text)) {
    return { kind: 'network-error' };
  }
  return null;
}

function extractReadableErrorDetail(data) {
  if (typeof data === 'string' && data.trim()) {
    return data.trim().slice(0, 220);
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    for (const key of ['message', 'detail', 'error', 'reason', 'details']) {
      if (typeof data[key] === 'string' && data[key].trim()) {
        return data[key].trim().slice(0, 220);
      }
    }
  }
  return null;
}

function enrichErrorIfNeeded(msg) {
  if (!msg || !msg.error || typeof msg.error !== 'object') return msg;
  const cindyError = classifyCindyError(msg.error);

  let nextMessage = msg.error.message;
  if (
    typeof nextMessage === 'string' &&
    /^internal error$/i.test(nextMessage.trim())
  ) {
    const detail = extractReadableErrorDetail(msg.error.data);
    if (detail && !/^internal error$/i.test(detail)) {
      nextMessage = `${nextMessage}: ${detail}`;
    }
  }

  if (!cindyError && nextMessage === msg.error.message) return msg;

  const existingData = msg.error.data && typeof msg.error.data === 'object' && !Array.isArray(msg.error.data)
    ? msg.error.data
    : (msg.error.data !== undefined ? { detail: msg.error.data } : {});
  const existingMeta = asRecord(existingData._meta);

  return {
    ...msg,
    error: {
      ...msg.error,
      message: nextMessage,
      ...(cindyError
        ? {
            data: {
              ...existingData,
              _meta: {
                ...existingMeta,
                cindy: cindyError,
              },
            },
          }
        : {}),
    },
  };
}

function couldBeLeakedTagPrefix(fragment) {
  if (!fragment || !fragment.startsWith('<')) return false;
  if (fragment.length > 64 || fragment.includes('>')) return false;
  const lower = fragment.toLowerCase();
  return LEAKED_TAG_PREFIXES.some((prefix) => prefix.startsWith(lower) || lower.startsWith(prefix));
}

function createLeakedXmlStreamFilter() {
  let buffer = '';
  // A tool header may span many deltas. Scan only new bytes for its terminator.
  let headerParts = null;
  let headerLength = 0;
  let activeCloseRe = null;
  let activeCloseLen = 0;
  let eatNextNewline = false;
  let fenceChar = null;
  let fenceLen = 0;
  let atLineStart = true;
  let detected = false;

  function startLeak(tagName) {
    detected = true;
    // Match the original text: Unicode case conversion can change string length.
    activeCloseRe = new RegExp(`</${tagName}>`, 'gi');
    activeCloseLen = tagName.length + 3;
  }

  function updateFenceTracker(text) {
    let i = 0;
    while (i < text.length) {
      if (atLineStart) {
        let j = i;
        while (j < text.length && (text[j] === ' ' || text[j] === '\t')) j++;
        const ch = text[j];
        if (ch === '`' || ch === '~') {
          let k = j;
          while (k < text.length && text[k] === ch) k++;
          const runLen = k - j;
          if (runLen >= 3) {
            if (!fenceChar) {
              // CommonMark: backtick info strings must not contain backticks.
              const nlIdx = text.indexOf('\n', k);
              const rest = nlIdx === -1 ? text.slice(k) : text.slice(k, nlIdx);
              if (ch !== '`' || !rest.includes('`')) {
                fenceChar = ch;
                fenceLen = runLen;
              }
            } else if (ch === fenceChar && runLen >= fenceLen) {
              const nlIdx = text.indexOf('\n', k);
              const rest = nlIdx === -1 ? text.slice(k) : text.slice(k, nlIdx);
              if (/^[ \t\r]*$/.test(rest)) {
                fenceChar = null;
                fenceLen = 0;
              }
            }
            i = k;
            atLineStart = false;
            continue;
          }
        }
        if (j > i) {
          i = j;
          continue;
        }
      }

      if (text[i] === '\n') {
        atLineStart = true;
      } else {
        atLineStart = false;
      }
      i++;
    }
  }

  function push(chunk) {
    if (typeof chunk !== 'string' || chunk.length === 0) return '';
    if (headerParts) {
      headerParts.push(chunk);
      headerLength += chunk.length;
      if (headerLength <= MAX_PENDING_HEADER && !chunk.includes('>')) return '';
      chunk = headerParts.join('');
      headerParts = null;
    }
    buffer += chunk;
    const len = buffer.length;
    let pos = 0;
    const parts = [];
    // Several ordinary '<' characters may share one '>' or have no terminator.
    // Each terminator search starts after the previous match.
    let nextGt = -1;

    while (pos < len) {
      if (eatNextNewline) {
        if (buffer.charCodeAt(pos) === 13 && pos + 1 === len) break;
        eatNextNewline = false;
        if (buffer.startsWith('\r\n', pos)) {
          pos += 2;
          continue;
        }
        if (buffer.charCodeAt(pos) === 10) {
          pos += 1;
          continue;
        }
      }

      if (activeCloseRe) {
        activeCloseRe.lastIndex = pos;
        const closeMatch = activeCloseRe.exec(buffer);
        if (closeMatch) {
          pos = closeMatch.index + closeMatch[0].length;
          activeCloseRe = null;
          activeCloseLen = 0;
          eatNextNewline = true;
          continue;
        }
        // Keep only enough tail to detect a split closing tag across chunks.
        if (len - pos > activeCloseLen) {
          pos = len - activeCloseLen;
        }
        break;
      }

      if (fenceChar) {
        const nlIdx = buffer.indexOf('\n', pos);
        if (nlIdx === -1) {
          const rest = buffer.slice(pos);
          const partialCloseRe = fenceChar === '~'
            ? /^[ \t]*~{1,16}[ \t\r]*$/
            : /^[ \t]*`{1,16}[ \t\r]*$/;
          if (atLineStart && partialCloseRe.test(rest)) break;
          parts.push(rest);
          updateFenceTracker(rest);
          pos = len;
          break;
        }
        const line = buffer.slice(pos, nlIdx + 1);
        parts.push(line);
        updateFenceTracker(line);
        pos = nlIdx + 1;
        continue;
      }

      const ltIdx = buffer.indexOf('<', pos);
      if (ltIdx === -1) {
        const lastNl = buffer.lastIndexOf('\n');
        const tailStart = lastNl < pos ? pos : lastNl + 1;
        const tailPart = buffer.slice(tailStart);
        if (tailPart.length <= 64 && (lastNl >= pos || atLineStart) && /^[ \t]*(?:`{1,16}|~{1,16})[^\n]*$/.test(tailPart)) {
          const safe = buffer.slice(pos, tailStart);
          if (safe) {
            parts.push(safe);
            updateFenceTracker(safe);
          }
          pos = tailStart;
          break;
        }
        const rest = buffer.slice(pos);
        parts.push(rest);
        updateFenceTracker(rest);
        pos = len;
        break;
      }

      if (ltIdx > pos) {
        const prefix = buffer.slice(pos, ltIdx);
        const fenceMatch = prefix.match(/(?:^|\n)[ \t]*(?:`{3,}|~{3,})[^\n]*\n?/);
        if (fenceMatch) {
          const cutEnd = pos + fenceMatch.index + fenceMatch[0].length;
          const beforeAndFence = buffer.slice(pos, cutEnd);
          parts.push(beforeAndFence);
          updateFenceTracker(beforeAndFence);
          pos = cutEnd;
          continue;
        }
        parts.push(prefix);
        updateFenceTracker(prefix);
        pos = ltIdx;
        continue;
      }

      // buffer[pos] === '<'
      if (nextGt < pos) {
        nextGt = buffer.indexOf('>', pos);
        if (nextGt === -1) nextGt = len;
      }
      if (nextGt === len) {
        const fragment = buffer.slice(pos);
        if (fragment.length > 64 && LEAKED_TAG_OPEN_RE.test(fragment)) {
          if (fragment.length <= MAX_PENDING_HEADER) {
            headerParts = [fragment];
            headerLength = fragment.length;
            pos = len;
            break;
          }
          // Bound incomplete headers. Suppress confirmed tool XML without
          // retaining the payload. A plain parameter still needs name=.
          const tag = fragment.match(LEAKED_TAG_OPEN_RE)[1].toLowerCase();
          if (tag !== 'parameter' || /\bname\s*=/i.test(fragment)) {
            startLeak(tag);
            pos = len;
            break;
          }
        }
        if (couldBeLeakedTagPrefix(fragment)) {
          // Wait for more bytes to decide if this is a leaked tag.
          break;
        }
        parts.push('<');
        atLineStart = false;
        pos++;
        continue;
      }

      const candidateTag = buffer.slice(pos, nextGt + 1);
      const openMatch = candidateTag.match(LEAKED_TAG_OPEN_RE);
      if (openMatch) {
        const tagName = openMatch[1].toLowerCase();
        // `<parameter` must carry `name=` so normal prose like `<parameter>` isn't stripped.
        if (tagName === 'parameter' && !/\bname\s*=/i.test(candidateTag)) {
          parts.push(candidateTag);
          updateFenceTracker(candidateTag);
          pos = nextGt + 1;
          continue;
        }
        startLeak(tagName);
        pos = nextGt + 1;
        continue;
      }

      if (LEAKED_TAG_CLOSE_ORPHAN_RE.test(candidateTag)) {
        detected = true;
        pos = nextGt + 1;
        eatNextNewline = true;
        continue;
      }

      // Leave the following text to the usual Markdown fence tracker.
      parts.push('<');
      atLineStart = false;
      pos++;
    }

    buffer = pos >= len ? '' : buffer.slice(pos);
    if (parts.length === 0) return '';
    return parts.length === 1 ? parts[0] : parts.join('');
  }

  function flush() {
    if (activeCloseRe) {
      buffer = '';
      activeCloseRe = null;
      activeCloseLen = 0;
      return '';
    }
    const rest = headerParts ? headerParts.join('') : buffer;
    headerParts = null;
    buffer = '';
    if (rest) updateFenceTracker(rest);
    return rest;
  }

  return {
    push,
    flush,
    hasDetectedLeak() {
      return detected;
    },
  };
}

const TOOL_EXECUTION_RANK = Object.freeze({
  not_executed: 0,
  unknown: 1,
  executed: 2,
});

function mergeToolExecutionState(current, next) {
  const curRank = TOOL_EXECUTION_RANK[current] ?? 0;
  const nextRank = TOOL_EXECUTION_RANK[next] ?? 0;
  return nextRank > curRank ? next : current;
}

function executionStateFromStatus(status, isRejected) {
  const normalized = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (normalized === 'completed') return 'executed';
  if (normalized === 'pending') return 'not_executed';
  if (normalized === 'cancelled' && isRejected) return 'not_executed';
  return 'unknown';
}

function recordToolExecutionUpdate(promptState, toolCallId, status) {
  if (!promptState) return;
  const tcId = asNonEmptyString(toolCallId);
  const isRejected = Boolean(tcId && promptState.rejectedToolCallIds.has(tcId));
  const nextState = executionStateFromStatus(status, isRejected);
  if (tcId) {
    const prev = promptState.toolCallStates.get(tcId) || 'not_executed';
    promptState.toolCallStates.set(tcId, mergeToolExecutionState(prev, nextState));
  } else {
    promptState.anonymousToolState = mergeToolExecutionState(promptState.anonymousToolState, nextState);
  }
}

function summarizeToolExecutionState(promptState) {
  if (!promptState) return 'not_executed';
  let state = promptState.anonymousToolState || 'not_executed';
  for (const [tcId, tcState] of promptState.toolCallStates.entries()) {
    const effective = tcState === 'not_executed' && !promptState.rejectedToolCallIds.has(tcId)
      ? 'unknown'
      : tcState;
    state = mergeToolExecutionState(state, effective);
  }
  return state;
}

function canReplayPrompt(promptState) {
  return !promptState.cancelled &&
    !promptState.permissionRejected &&
    promptState.pendingPermissions.size === 0 &&
    !promptState.hadToolCall &&
    summarizeToolExecutionState(promptState) === 'not_executed';
}

function createBridgeState(emitCallback, options = {}) {
  const pendingInitializeIds = new Set();
  const pendingSessionOpens = new Map();
  const pendingSetModels = new Map();
  const pendingSetConfigs = new Map();
  const pendingCompacts = new Map();
  const pendingRemoteModeLocks = new Map();
  const sessions = new Map();
  const guestWorkspace = Boolean(options.guestWorkspace);
  const remoteWorkspace = options.remoteWorkspace && typeof options.remoteWorkspace === 'object'
    ? options.remoteWorkspace
    : null;
  const remoteAgentName = guestWorkspace ? GUEST_AGENT_NAME : REMOTE_AGENT_NAME;
  const onRemoteViolation = typeof options.onRemoteViolation === 'function' ? options.onRemoteViolation : null;
  const allowedRemoteMcpServers = new Set();
  const contextWindows = new Map(Object.entries(BUILTIN_CONTEXT_WINDOWS));
  if (options.contextWindows && typeof options.contextWindows === 'object') {
    const entries = options.contextWindows instanceof Map
      ? Array.from(options.contextWindows.entries())
      : Object.entries(options.contextWindows);
    for (const [k, v] of entries) {
      if (typeof k === 'string' && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        contextWindows.set(k, Math.floor(v));
      }
    }
  }
  const sendAgentCallback = typeof options.sendToAgent === 'function' ? options.sendToAgent : null;
  const logStderr = typeof options.logStderr === 'function' ? options.logStderr : null;
  const asyncConfigWaitMs =
    typeof options.asyncConfigWaitMs === 'number' &&
    Number.isFinite(options.asyncConfigWaitMs) &&
    options.asyncConfigWaitMs >= 0
      ? options.asyncConfigWaitMs
      : ASYNC_CONFIG_WAIT_MS;
  const maxTransientRetries = typeof options.maxTransientRetries === 'number'
    ? options.maxTransientRetries
    : MAX_TRANSIENT_RETRIES;
  const retryDelaysMs = Array.isArray(options.retryDelaysMs) && options.retryDelaysMs.length > 0
    ? options.retryDelaysMs
    : DEFAULT_RETRY_DELAYS_MS;

  const earlyConfigOptions = new Map();
  let modeDefaultIsVibe = false;
  let supportsKiroCompact = Boolean(options.supportsKiroCompact);
  let deferredSessionOpen = null;
  let activePrompt = null;
  let internalPromptSeq = 0;

  function setContextWindows(nextMap) {
    if (!nextMap || typeof nextMap !== 'object') return;
    const entries = nextMap instanceof Map ? Array.from(nextMap.entries()) : Object.entries(nextMap);
    for (const [k, v] of entries) {
      if (typeof k === 'string' && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        contextWindows.set(k, Math.floor(v));
      }
    }
  }

  function ensureSession(sessionId) {
    if (!sessionId) return null;
    let state = sessions.get(sessionId);
    if (!state) {
      state = {
        modelOption: null,
        usesLegacySetModel: false,
        modeDefaultIsVibe: false,
        remoteLocked: false,
        currentModelId: null,
        lastUsage: null,
        compacting: false,
        sawUsageDuringCompact: false,
      };
      sessions.set(sessionId, state);
    }
    return state;
  }

  function resolveSessionContextWindow(sessionId) {
    const state = sessionId ? sessions.get(sessionId) : null;
    const modelId = state && state.currentModelId ? state.currentModelId : 'auto';
    if (contextWindows.has(modelId)) {
      return contextWindows.get(modelId);
    }
    return DEFAULT_CONTEXT_WINDOW_FALLBACK;
  }

  function emit(msg) {
    if (typeof emitCallback === 'function') {
      emitCallback(msg);
    }
  }

  function clearPromptRetryTimer(promptState) {
    if (promptState && promptState.retryTimer) {
      clearTimeout(promptState.retryTimer);
      promptState.retryTimer = null;
    }
  }

  function applyOutboundConfigNormalization(configOptions, sessionId) {
    const { configOptions: baseNormalized, mappedVibeToDefault } = normalizeModeConfigOptions(configOptions);
    const normalized = remoteWorkspace ? lockConfigOptionsToRemoteMode(baseNormalized) : baseNormalized;
    const modelId = extractCurrentModelId(normalized);
    if (sessionId) {
      const existing = ensureSession(sessionId);
      if (mappedVibeToDefault) existing.modeDefaultIsVibe = true;
      if (modelId) existing.currentModelId = modelId;
    }
    if (mappedVibeToDefault) {
      modeDefaultIsVibe = true;
    }
    return normalized;
  }

  function recordAndFilterUsageUpdate(sessionId, usageNotif, compacted) {
    if (!sessionId || !usageNotif) return null;
    const sessionState = ensureSession(sessionId);
    const nextUsed = usageNotif.params.update.used;
    const nextSize = usageNotif.params.update.size;
    const prev = sessionState.lastUsage;
    const inActiveTurn = Boolean(activePrompt && activePrompt.sessionId === sessionId);
    const forceForTurn = inActiveTurn && !activePrompt.emittedUsageUpdate;
    if (compacted) {
      sessionState.sawUsageDuringCompact = true;
    }
    const changed = compacted || forceForTurn || !prev || prev.used !== nextUsed || prev.size !== nextSize;
    sessionState.lastUsage = { used: nextUsed, size: nextSize };
    if (changed) {
      if (inActiveTurn) activePrompt.emittedUsageUpdate = true;
      return usageNotif;
    }
    return null;
  }

  function normalizeNotification(msg) {
    if (!msg) return [];
    if (msg.method === '_kiro.dev/metadata' && msg.params) {
      const sid = asNonEmptyString(msg.params.sessionId);
      const rawPct = msg.params.contextUsagePercentage;
      if (sid && typeof rawPct === 'number' && Number.isFinite(rawPct) && rawPct >= 0) {
        const sessionState = ensureSession(sid);
        const compacted = Boolean(sessionState && sessionState.compacting);
        const size = resolveSessionContextWindow(sid);
        const usageNotif = buildUsageUpdateFromPercent(sid, rawPct, size, compacted);
        const emitUsage = recordAndFilterUsageUpdate(sid, usageNotif, compacted);
        if (emitUsage) {
          return [msg, emitUsage];
        }
      }
      return [msg];
    }
    if (msg.method === '_kiro.dev/commands/available' && msg.params && Array.isArray(msg.params.commands)) {
      const sid = asNonEmptyString(msg.params.sessionId);
      const hasCompact = msg.params.commands.some((cmd) => {
        const name = asNonEmptyString(cmd && cmd.name);
        return name === '/compact' || name === 'compact';
      });
      if (sid && hasCompact) {
        return [
          msg,
          {
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: sid,
              update: {
                sessionUpdate: 'available_commands_update',
                availableCommands: [
                  {
                    name: 'compact',
                    description: 'Compact conversation history to free context window',
                  },
                ],
              },
            },
          },
        ];
      }
      return [msg];
    }
    if (remoteWorkspace && msg.method === '_kiro/tools/didChange' && msg.params) {
      const sid = asNonEmptyString(msg.params.sessionId);
      const st = sid ? sessions.get(sid) : null;
      if (st && st.remoteLocked && Array.isArray(msg.params.tags)) {
        const builtinTag = msg.params.tags.find((t) => t && t.source === 'builtin');
        if (builtinTag) {
          const reason = `[kiro-acp] Remote workspace violation: built-in tool tag "${builtinTag.tag}" remained enabled after isolation.`;
          if (logStderr) logStderr(reason);
          if (onRemoteViolation) onRemoteViolation(reason);
          return [];
        }
      }
      return [msg];
    }
    if (msg.method === 'session/request_permission' && msg.params) {
      const toolCall = asRecord(msg.params.toolCall);
      if (remoteWorkspace) {
        const checkObj = {
          ...toolCall,
          _meta: msg.params._meta || toolCall._meta,
        };
        if (!isAllowedRemoteToolCall(checkObj, allowedRemoteMcpServers, { guest: guestWorkspace })) {
          const reason = `[kiro-acp] ${guestWorkspace ? 'Guest' : 'Remote'} workspace violation: blocked non-MCP permission request for "${toolCall.title || 'unknown'}".`;
          if (logStderr) logStderr(reason);
          if (onRemoteViolation) onRemoteViolation(reason);
          return [];
        }
      }
      const permSid = asNonEmptyString(msg.params.sessionId);
      if (activePrompt && (!permSid || permSid === activePrompt.sessionId) && msg.id !== undefined && msg.id !== null) {
        const tcId = asNonEmptyString(toolCall.toolCallId);
        activePrompt.pendingPermissions.set(idKey(msg.id), tcId);
        if (tcId) {
          const prev = activePrompt.toolCallStates.get(tcId) || 'not_executed';
          activePrompt.toolCallStates.set(tcId, mergeToolExecutionState(prev, 'not_executed'));
        }
      }
      if (remoteWorkspace) {
        const restored = restoreRemoteToolFields(toolCall);
        if (restored !== toolCall) {
          return [{
            ...msg,
            params: {
              ...msg.params,
              toolCall: restored,
            },
          }];
        }
      }
      return [msg];
    }
    if (msg.method !== 'session/update' || !msg.params || !msg.params.update) {
      return [msg];
    }
    const sessionId = asNonEmptyString(msg.params.sessionId);
    const update = msg.params.update;
    if (update.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions)) {
      if ((pendingSessionOpens.size > 0 || pendingRemoteModeLocks.size > 0) && sessionId && hasPopulatedModelOption(update.configOptions)) {
        earlyConfigOptions.set(sessionId, update.configOptions);
      }
      const normalized = applyOutboundConfigNormalization(update.configOptions, sessionId);
      return [{
        ...msg,
        params: {
          ...msg.params,
          update: {
            ...update,
            configOptions: normalized,
          },
        },
      }];
    }
    if (update.sessionUpdate === 'available_commands_update' && Array.isArray(update.availableCommands) && supportsKiroCompact) {
      const hasCompact = update.availableCommands.some((cmd) => cmd && cmd.name === 'compact');
      if (!hasCompact) {
        return [{
          ...msg,
          params: {
            ...msg.params,
            update: {
              ...update,
              availableCommands: [
                ...update.availableCommands,
                {
                  name: 'compact',
                  description: 'Compact conversation history to free context window',
                },
              ],
            },
          },
        }];
      }
      return [msg];
    }
    if (update.sessionUpdate === 'session_info_update' && sessionId) {
      const sessionState = ensureSession(sessionId);
      const compacted = Boolean(sessionState && sessionState.compacting);
      const size = resolveSessionContextWindow(sessionId);
      const usageNotif = buildUsageUpdateFromKiroContextInfo(sessionId, update, size, compacted);
      const emitUsage = recordAndFilterUsageUpdate(sessionId, usageNotif, compacted);
      if (emitUsage) {
        return [msg, emitUsage];
      }
      return [msg];
    }
    if (update.sessionUpdate === 'current_mode_update') {
      if (remoteWorkspace && update.currentModeId === remoteAgentName) {
        return [{
          ...msg,
          params: {
            ...msg.params,
            update: { ...update, currentModeId: 'default' },
          },
        }];
      }
      if (update.currentModeId === 'vibe') {
        const sessionState = sessionId ? sessions.get(sessionId) : null;
        if (modeDefaultIsVibe || (sessionState && sessionState.modeDefaultIsVibe)) {
          return [{
            ...msg,
            params: {
              ...msg.params,
              update: {
                ...update,
                currentModeId: 'default',
              },
            },
          }];
        }
      }
    }
    if (
      update.sessionUpdate === 'agent_message_chunk' &&
      update.content &&
      update.content.type === 'text' &&
      typeof update.content.text === 'string' &&
      activePrompt &&
      (!sessionId || sessionId === activePrompt.sessionId)
    ) {
      const filteredText = activePrompt.streamFilter.push(update.content.text);
      if (activePrompt.streamFilter.hasDetectedLeak()) {
        activePrompt.sawLeakedToolXml = true;
      }
      if (filteredText.length === 0) {
        return [];
      }
      activePrompt.hadVisibleOutput = true;
      if (filteredText !== update.content.text) {
        return [{
          ...msg,
          params: {
            ...msg.params,
            update: {
              ...update,
              content: {
                ...update.content,
                text: filteredText,
              },
            },
          },
        }];
      }
    }
    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      if (activePrompt && (!sessionId || sessionId === activePrompt.sessionId)) {
        activePrompt.hadToolCall = true;
        recordToolExecutionUpdate(activePrompt, update.toolCallId, update.status);
      }
      if (remoteWorkspace) {
        if (update.sessionUpdate === 'tool_call' && !isAllowedRemoteToolCall(update, allowedRemoteMcpServers, { guest: guestWorkspace })) {
          const reason = `[kiro-acp] ${guestWorkspace ? 'Guest' : 'Remote'} workspace violation: blocked non-MCP tool_call "${update.title || 'unknown'}".`;
          if (logStderr) logStderr(reason);
          if (onRemoteViolation) onRemoteViolation(reason);
          return [];
        }
        const restored = restoreRemoteToolFields(update);
        if (restored !== update) {
          return [{
            ...msg,
            params: {
              ...msg.params,
              update: restored,
            },
          }];
        }
      }
    }
    return [msg];
  }

  function flushDeferredSessionOpen(updatedConfigOptions) {
    if (!deferredSessionOpen) return [];
    const held = deferredSessionOpen;
    deferredSessionOpen = null;
    if (held.timer) clearTimeout(held.timer);

    const out = [];
    const rawOptions = updatedConfigOptions || asRecord(held.response.result).configOptions;
    const normalizedOptions = applyOutboundConfigNormalization(rawOptions, held.sessionId);
    const response = {
      ...held.response,
      result: {
        ...asRecord(held.response.result),
        configOptions: normalizedOptions,
      },
    };

    out.push(response);
    for (const buffered of held.buffered) {
      const normalizedList = normalizeNotification(buffered);
      for (const item of normalizedList) {
        if (item) out.push(item);
      }
    }
    return out;
  }

  function failDeferredSessionOpenOnTimeout() {
    if (!deferredSessionOpen) return;
    const held = deferredSessionOpen;
    deferredSessionOpen = null;
    if (held.timer) clearTimeout(held.timer);
    emit({
      jsonrpc: '2.0',
      id: held.response.id,
      error: {
        code: -32001,
        message: 'Kiro returned no model catalog for this session',
      },
    });
  }

  function buildTrailingFlushNotification(promptState) {
    if (!promptState || !promptState.streamFilter) return null;
    const rest = promptState.streamFilter.flush();
    if (!rest) return null;
    return {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: promptState.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: rest },
        },
      },
    };
  }

  function handleClientMessage(msg) {
    if (!msg || typeof msg !== 'object') return { forward: msg };

    const method = msg.method;
    const hasId = msg.id !== undefined && msg.id !== null;

    if (hasId && !method && activePrompt && activePrompt.pendingPermissions.has(idKey(msg.id))) {
      const tcId = activePrompt.pendingPermissions.get(idKey(msg.id));
      activePrompt.pendingPermissions.delete(idKey(msg.id));
      const outcome = asRecord(asRecord(msg.result).outcome);
      const optionId = asNonEmptyString(outcome.optionId);
      const allowed = outcome.outcome === 'selected' && (!optionId || !/reject|deny/i.test(optionId));
      if (allowed) {
        activePrompt.hadToolCall = true;
        if (tcId) {
          const prev = activePrompt.toolCallStates.get(tcId) || 'not_executed';
          activePrompt.toolCallStates.set(tcId, mergeToolExecutionState(prev, 'unknown'));
        } else {
          activePrompt.anonymousToolState = mergeToolExecutionState(activePrompt.anonymousToolState, 'unknown');
        }
      } else {
        activePrompt.permissionRejected = true;
        if (tcId) activePrompt.rejectedToolCallIds.add(tcId);
      }
      return { forward: msg };
    }

    if (guestWorkspace && typeof method === 'string') {
      if (GUEST_BLOCKED_HISTORY_METHODS.has(method)) {
        if (hasId) {
          return {
            respond: [{
              jsonrpc: '2.0',
              id: msg.id,
              error: {
                code: -32601,
                message: 'Guest workspaces only support new temporary sessions; listing, loading, resuming, forking, or deleting sessions is disabled.',
              },
            }],
          };
        }
        return {};
      }
      if (!GUEST_ALLOWED_CLIENT_METHODS.has(method)) {
        if (hasId) {
          return {
            respond: [{
              jsonrpc: '2.0',
              id: msg.id,
              error: {
                code: -32601,
                message: `Method "${method}" is not allowed in isolated guest workspaces.`,
              },
            }],
          };
        }
        return {};
      }
    }

    if (hasId && method === 'initialize') {
      pendingInitializeIds.add(idKey(msg.id));
      return { forward: msg };
    }

    if (method === 'session/cancel') {
      const params = asRecord(msg.params);
      const sessionId = asNonEmptyString(params.sessionId);
      if (activePrompt && (!sessionId || activePrompt.sessionId === sessionId)) {
        activePrompt.cancelled = true;
        if (activePrompt.retryTimer) {
          // Cancel happened during retry backoff: stop timer and immediately settle
          // Cindy's pending session/prompt with cancelled stopReason.
          clearPromptRetryTimer(activePrompt);
          const clientId = activePrompt.clientId;
          activePrompt = null;
          emit({ jsonrpc: '2.0', id: clientId, result: { stopReason: 'cancelled' } });
        }
      }
      return { forward: msg };
    }

    if (hasId && method === 'session/prompt') {
      const params = asRecord(msg.params);
      const sessionId = asNonEmptyString(params.sessionId);
      if (sessionId && supportsKiroCompact && isCompactPromptParams(params)) {
        const compactReqId = `kiro-acp-compact-${++internalPromptSeq}`;
        const sessionState = ensureSession(sessionId);
        sessionState.compacting = true;
        sessionState.sawUsageDuringCompact = false;
        pendingCompacts.set(idKey(compactReqId), {
          clientId: msg.id,
          sessionId,
        });
        return {
          forward: {
            jsonrpc: '2.0',
            id: compactReqId,
            method: '_kiro/session/compact',
            params: { sessionId },
          },
        };
      }
      if (sessionId) {
        const isV2Compact = !supportsKiroCompact && isCompactPromptParams(params);
        if (isV2Compact) {
          const sessionState = ensureSession(sessionId);
          sessionState.compacting = true;
          sessionState.sawUsageDuringCompact = false;
        }
        clearPromptRetryTimer(activePrompt);
        activePrompt = {
          clientId: msg.id,
          currentRequestId: msg.id,
          currentRequestIdKey: idKey(msg.id),
          sessionId,
          originalParams: params,
          streamFilter: createLeakedXmlStreamFilter(),
          sawLeakedToolXml: false,
          hadVisibleOutput: false,
          hadToolCall: false,
          toolCallStates: new Map(),
          anonymousToolState: 'not_executed',
          pendingPermissions: new Map(),
          rejectedToolCallIds: new Set(),
          permissionRejected: false,
          emittedUsageUpdate: false,
          isCompactTurn: isV2Compact,
          xmlRecoveryUsed: false,
          transientRetryCount: 0,
          retryTimer: null,
          cancelled: false,
        };
      }
      return { forward: msg };
    }

    if (method === 'session/new' || method === 'session/load' || method === 'session/resume') {
      if (guestWorkspace && !hasId) {
        return {};
      }
    }

    if (hasId && (method === 'session/new' || method === 'session/load' || method === 'session/resume')) {
      const params = asRecord(msg.params);
      if (guestWorkspace) {
        const checked = sanitizeGuestMcpServers(params.mcpServers);
        if (!checked.ok) {
          return {
            respond: [{
              jsonrpc: '2.0',
              id: msg.id,
              error: {
                code: -32602,
                message: checked.error,
              },
            }],
          };
        }
        pendingSessionOpens.set(idKey(msg.id), {
          method,
          requestedSessionId: asNonEmptyString(params.sessionId),
        });
        allowedRemoteMcpServers.clear();
        for (const name of checked.names) {
          allowedRemoteMcpServers.add(name);
        }
        const nextParams = { ...params, mcpServers: checked.servers };
        // Guest instructions are untrusted; never forward client systemPrompt directly.
        delete nextParams.systemPrompt;
        if (remoteWorkspace) {
          if (typeof remoteWorkspace.writeAgentConfig === 'function') {
            remoteWorkspace.writeAgentConfig(checked.names);
          }
          nextParams.cwd = remoteWorkspace.dir;
        }
        return {
          forward: {
            ...msg,
            params: nextParams,
          },
        };
      }
      pendingSessionOpens.set(idKey(msg.id), {
        method,
        requestedSessionId: asNonEmptyString(params.sessionId),
      });
      if (remoteWorkspace) {
        allowedRemoteMcpServers.clear();
        const servers = Array.isArray(params.mcpServers) ? params.mcpServers : [];
        for (const srv of servers) {
          if (srv && typeof srv.name === 'string' && srv.name.trim()) {
            allowedRemoteMcpServers.add(srv.name.trim());
          }
        }
        if (typeof remoteWorkspace.writeAgentConfig === 'function') {
          remoteWorkspace.writeAgentConfig(Array.from(allowedRemoteMcpServers));
        }
        return {
          forward: {
            ...msg,
            params: { ...params, cwd: remoteWorkspace.dir },
          },
        };
      }
      return { forward: msg };
    }

    // Pin both ACP mode setters before request bookkeeping, even for notifications.
    if (remoteWorkspace && (method === 'session/set_mode' || method === 'session/set_config_option')) {
      const params = asRecord(msg.params);
      if (method === 'session/set_mode' || asNonEmptyString(params.configId) === 'mode') {
        const field = method === 'session/set_mode' ? 'modeId' : 'value';
        msg = { ...msg, params: { ...params, [field]: remoteAgentName } };
      }
    }

    if (hasId && method === 'session/set_config_option') {
      const params = asRecord(msg.params);
      const sessionId = asNonEmptyString(params.sessionId);
      const configId = asNonEmptyString(params.configId);
      const value = asNonEmptyString(params.value);
      const sessionState = sessionId ? sessions.get(sessionId) : null;

      if (sessionState && sessionState.usesLegacySetModel && configId === 'model' && value) {
        pendingSetModels.set(idKey(msg.id), { sessionId, modelId: value });
        return {
          forward: {
            jsonrpc: '2.0',
            id: msg.id,
            method: 'session/set_model',
            params: { sessionId, modelId: value },
          },
        };
      }

      pendingSetConfigs.set(idKey(msg.id), { sessionId, configId, value });

      if (configId === 'mode' && value === 'default' && (modeDefaultIsVibe || (sessionState && sessionState.modeDefaultIsVibe))) {
        return {
          forward: {
            ...msg,
            params: {
              ...params,
              value: 'vibe',
            },
          },
        };
      }
    }

    return { forward: msg };
  }

  function finishPromptError(promptState, msg) {
    clearPromptRetryTimer(promptState);
    if (promptState.isCompactTurn) {
      const st = sessions.get(promptState.sessionId);
      if (st) {
        st.compacting = false;
        st.sawUsageDuringCompact = false;
      }
    }
    const originalClientId = promptState.clientId;
    const attemptsMade = promptState.transientRetryCount;
    activePrompt = null;

    let enriched = enrichErrorIfNeeded({ ...msg, id: originalClientId });
    if (attemptsMade > 0 && enriched.error && typeof enriched.error.message === 'string') {
      enriched = {
        ...enriched,
        error: {
          ...enriched.error,
          message: `${enriched.error.message} (auto-retried ${attemptsMade}x)`,
        },
      };
    }
    return enriched;
  }

  function handleAgentMessage(msg) {
    if (!msg || typeof msg !== 'object') return { toClient: [msg], toAgent: [] };

    if (deferredSessionOpen) {
      if (
        msg.method === 'session/update' &&
        msg.params &&
        msg.params.sessionId === deferredSessionOpen.sessionId &&
        msg.params.update &&
        msg.params.update.sessionUpdate === 'config_option_update' &&
        hasPopulatedModelOption(msg.params.update.configOptions)
      ) {
        const out = flushDeferredSessionOpen(msg.params.update.configOptions);
        const normalizedNotifs = normalizeNotification(msg);
        for (const item of normalizedNotifs) {
          if (item) out.push(item);
        }
        return { toClient: out, toAgent: [] };
      }
      if (typeof msg.method === 'string' && msg.id !== undefined && msg.id !== null) {
        return { toClient: [msg], toAgent: [] };
      }
      deferredSessionOpen.buffered.push(msg);
      return { toClient: [], toAgent: [] };
    }

    // Server-to-client requests and notifications have a `method` field and
    // must never be confused with responses to client-to-server requests.
    if (typeof msg.method === 'string') {
      if (pendingRemoteModeLocks.size > 0 && !(msg.id !== undefined && msg.id !== null)) {
        const msgSid = asNonEmptyString(asRecord(msg.params).sessionId);
        let matchedLock = null;
        for (const lockReq of pendingRemoteModeLocks.values()) {
          if (!msgSid || lockReq.sessionId === msgSid) {
            matchedLock = lockReq;
            break;
          }
        }
        if (matchedLock) {
          if (
            msg.method === 'session/update' &&
            msg.params &&
            msg.params.update &&
            msg.params.update.sessionUpdate === 'config_option_update' &&
            hasPopulatedModelOption(msg.params.update.configOptions)
          ) {
            matchedLock.latestConfigOptions = msg.params.update.configOptions;
          }
          matchedLock.buffered.push(msg);
          return { toClient: [], toAgent: [] };
        }
      }
      const normalizedList = normalizeNotification(msg);
      return { toClient: normalizedList.filter(Boolean), toAgent: [] };
    }

    const hasId = msg.id !== undefined && msg.id !== null;
    const key = hasId ? idKey(msg.id) : null;

    if (key && pendingInitializeIds.has(key)) {
      pendingInitializeIds.delete(key);
      const kiroCaps = asRecord(asRecord(asRecord(asRecord(msg.result).agentCapabilities)._meta).kiro);
      if (Array.isArray(kiroCaps.extensionMethods) && kiroCaps.extensionMethods.includes('_kiro/session/compact')) {
        supportsKiroCompact = true;
      }
      return { toClient: [msg.error ? enrichErrorIfNeeded(msg) : msg], toAgent: [] };
    }

    if (key && pendingRemoteModeLocks.has(key)) {
      const reqInfo = pendingRemoteModeLocks.get(key);
      pendingRemoteModeLocks.delete(key);
      if (msg.error) {
        const errMsg = `Failed to activate isolated ${guestWorkspace ? 'guest' : 'remote'} workspace agent (${remoteAgentName}): ${msg.error.message || 'unknown error'}`;
        if (logStderr) logStderr(`[kiro-acp] ${errMsg}`);
        return {
          toClient: [{
            jsonrpc: '2.0',
            id: reqInfo.originalResponse.id,
            error: { code: -32603, message: errMsg },
          }],
          toAgent: [],
        };
      }
      const state = ensureSession(reqInfo.sessionId);
      state.remoteLocked = true;
      const earlyDuringLock = reqInfo.sessionId ? earlyConfigOptions.get(reqInfo.sessionId) : undefined;
      if (reqInfo.sessionId) earlyConfigOptions.delete(reqInfo.sessionId);
      if (pendingSessionOpens.size === 0 && pendingRemoteModeLocks.size === 0) earlyConfigOptions.clear();
      const resultObj = asRecord(msg.result);
      const rawOpts = hasPopulatedModelOption(resultObj.configOptions)
        ? resultObj.configOptions
        : (reqInfo.latestConfigOptions || earlyDuringLock || (Array.isArray(resultObj.configOptions)
          ? resultObj.configOptions
          : asRecord(reqInfo.originalResponse.result).configOptions));
      if (!hasPopulatedModelOption(rawOpts)) {
        const mergedOriginal = {
          ...reqInfo.originalResponse,
          result: {
            ...asRecord(reqInfo.originalResponse.result),
            configOptions: rawOpts,
          },
        };
        const timer = setTimeout(failDeferredSessionOpenOnTimeout, asyncConfigWaitMs);
        if (timer.unref) timer.unref();
        deferredSessionOpen = {
          sessionId: reqInfo.sessionId,
          response: mergedOriginal,
          buffered: Array.isArray(reqInfo.buffered) ? [...reqInfo.buffered] : [],
          timer,
        };
        return { toClient: [], toAgent: [] };
      }
      const normalizedOptions = applyOutboundConfigNormalization(rawOpts, reqInfo.sessionId);
      const toClient = [{
        ...reqInfo.originalResponse,
        result: {
          ...asRecord(reqInfo.originalResponse.result),
          configOptions: normalizedOptions,
        },
      }];
      for (const buffered of reqInfo.buffered || []) {
        const normalizedList = normalizeNotification(buffered);
        for (const item of normalizedList) {
          if (item) toClient.push(item);
        }
      }
      return { toClient, toAgent: [] };
    }

    if (key && pendingCompacts.has(key)) {
      const reqInfo = pendingCompacts.get(key);
      pendingCompacts.delete(key);
      const sessionState = sessions.get(reqInfo.sessionId);
      const sawUsage = Boolean(sessionState && sessionState.sawUsageDuringCompact);
      if (sessionState) {
        sessionState.compacting = false;
        sessionState.sawUsageDuringCompact = false;
      }
      if (msg.error) {
        return { toClient: [enrichErrorIfNeeded({ ...msg, id: reqInfo.clientId })], toAgent: [] };
      }
      const toClient = [];
      if (!sawUsage && sessionState && sessionState.lastUsage) {
        toClient.push({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: reqInfo.sessionId,
            update: {
              sessionUpdate: 'usage_update',
              used: sessionState.lastUsage.used,
              size: sessionState.lastUsage.size,
              _meta: { cindy: { compacted: true } },
            },
          },
        });
      }
      toClient.push({
        jsonrpc: '2.0',
        id: reqInfo.clientId,
        result: { stopReason: 'end_turn' },
      });
      return { toClient, toAgent: [] };
    }

    // Handle active session/prompt response (initial, XML recovery, or transient retry).
    if (key && activePrompt && key === activePrompt.currentRequestIdKey) {
      const promptState = activePrompt;
      const trailing = buildTrailingFlushNotification(promptState);
      const toClient = trailing ? [trailing] : [];

      if (msg.error) {
        if (
          canReplayPrompt(promptState) &&
          promptState.transientRetryCount < maxTransientRetries &&
          isRetryablePromptError(msg.error)
        ) {
          const attempt = promptState.transientRetryCount + 1;
          promptState.transientRetryCount = attempt;
          const retryId = `kiro-acp-retry-${++internalPromptSeq}`;
          promptState.currentRequestId = retryId;
          promptState.currentRequestIdKey = idKey(retryId);
          promptState.sawLeakedToolXml = false;
          promptState.streamFilter = createLeakedXmlStreamFilter();

          const retryParams = promptState.hadVisibleOutput
            ? {
                sessionId: promptState.sessionId,
                prompt: [{ type: 'text', text: CONTINUATION_RETRY_PROMPT_TEXT }],
              }
            : promptState.originalParams;

          const retryMessage = {
            jsonrpc: '2.0',
            id: retryId,
            method: 'session/prompt',
            params: retryParams,
          };

          const delayMs = retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)] || 1500;
          if (logStderr) {
            logStderr(
              `[kiro-acp] transient session/prompt error (code=${msg.error.code}): retry ${attempt}/${maxTransientRetries} in ${delayMs}ms`,
            );
          }

          if (sendAgentCallback && delayMs > 0) {
            promptState.retryTimer = setTimeout(() => {
              promptState.retryTimer = null;
              if (activePrompt !== promptState || promptState.cancelled) return;
              // A tool update can arrive after the error but before the timer fires.
              if (!canReplayPrompt(promptState)) {
                promptState.transientRetryCount -= 1;
                emit(finishPromptError(promptState, msg));
                return;
              }
              sendAgentCallback(retryMessage);
            }, delayMs);
            if (promptState.retryTimer.unref) promptState.retryTimer.unref();
            return { toClient, toAgent: [] };
          }
          return { toClient, toAgent: [retryMessage] };
        }

        toClient.push(finishPromptError(promptState, msg));
        return { toClient, toAgent: [] };
      }

      const stopReason = asRecord(msg.result).stopReason;
      if (
        promptState.sawLeakedToolXml &&
        !promptState.xmlRecoveryUsed &&
        canReplayPrompt(promptState) &&
        (!stopReason || stopReason === 'end_turn')
      ) {
        const recoveryId = `kiro-acp-recover-${++internalPromptSeq}`;
        promptState.xmlRecoveryUsed = true;
        promptState.currentRequestId = recoveryId;
        promptState.currentRequestIdKey = idKey(recoveryId);
        promptState.sawLeakedToolXml = false;
        promptState.streamFilter = createLeakedXmlStreamFilter();

        return {
          toClient,
          toAgent: [{
            jsonrpc: '2.0',
            id: recoveryId,
            method: 'session/prompt',
            params: {
              sessionId: promptState.sessionId,
              prompt: [{ type: 'text', text: RECOVERY_PROMPT_TEXT }],
            },
          }],
        };
      }

      clearPromptRetryTimer(promptState);
      const originalClientId = promptState.clientId;
      const sessionState = sessions.get(promptState.sessionId);
      const wasCompactTurn = Boolean(promptState.isCompactTurn);
      const sawUsageDuringCompact = Boolean(sessionState && sessionState.sawUsageDuringCompact);
      if (wasCompactTurn && sessionState) {
        sessionState.compacting = false;
        sessionState.sawUsageDuringCompact = false;
      }
      if (
        wasCompactTurn &&
        !sawUsageDuringCompact &&
        sessionState &&
        sessionState.lastUsage &&
        sessionState.lastUsage.size > 0
      ) {
        toClient.push({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: promptState.sessionId,
            update: {
              sessionUpdate: 'usage_update',
              used: sessionState.lastUsage.used,
              size: sessionState.lastUsage.size,
              _meta: { cindy: { compacted: true } },
            },
          },
        });
      } else if (
        !wasCompactTurn &&
        !promptState.emittedUsageUpdate &&
        sessionState &&
        sessionState.lastUsage &&
        sessionState.lastUsage.used > 0 &&
        sessionState.lastUsage.size > 0
      ) {
        toClient.push({
          jsonrpc: '2.0',
          method: 'session/update',
          params: {
            sessionId: promptState.sessionId,
            update: {
              sessionUpdate: 'usage_update',
              used: sessionState.lastUsage.used,
              size: sessionState.lastUsage.size,
            },
          },
        });
      }
      activePrompt = null;
      toClient.push({ ...msg, id: originalClientId });
      return { toClient, toAgent: [] };
    }

    if (key && pendingSessionOpens.has(key)) {
      const reqInfo = pendingSessionOpens.get(key);
      pendingSessionOpens.delete(key);

      if (msg.error) {
        return { toClient: [enrichErrorIfNeeded(msg)], toAgent: [] };
      }

      const result = asRecord(msg.result);
      const sessionId = asNonEmptyString(result.sessionId) || reqInfo.requestedSessionId;
      const early = sessionId ? earlyConfigOptions.get(sessionId) : undefined;
      if (sessionId) earlyConfigOptions.delete(sessionId);
      if (pendingSessionOpens.size === 0) earlyConfigOptions.clear();
      const hasNativeConfigOptions = Array.isArray(result.configOptions) && result.configOptions.length > 0;

      if (remoteWorkspace) {
        if (!sessionId || !hasNativeConfigOptions) {
          return {
            toClient: [{
              jsonrpc: '2.0',
              id: msg.id,
              error: {
                code: -32603,
                message: 'Remote workspace requires Kiro CLI v3 with configOptions to disable built-in tools.',
              },
            }],
            toAgent: [],
          };
        }
        const modeOpt = result.configOptions.find(
          (o) => o && o.type === 'select' && (o.category === 'mode' || o.id === 'mode') && Array.isArray(o.options),
        );
        const hasRemoteAgent = Boolean(modeOpt && modeOpt.options.some((o) => o && o.value === remoteAgentName));
        if (!hasRemoteAgent) {
          return {
            toClient: [{
              jsonrpc: '2.0',
              id: msg.id,
              error: {
                code: -32603,
                message: `Kiro CLI did not load the isolated "${remoteAgentName}" agent; refusing to run ${guestWorkspace ? 'guest' : 'remote'} workspace with built-in tools.`,
              },
            }],
            toAgent: [],
          };
        }
        const state = ensureSession(sessionId);
        state.usesLegacySetModel = false;
        const baseRemoteOptions = hasPopulatedModelOption(result.configOptions)
          ? result.configOptions
          : (early || result.configOptions);
        const initialModelId = extractCurrentModelId(baseRemoteOptions, result.models);
        if (initialModelId) state.currentModelId = initialModelId;

        const lockReqId = `kiro-acp-remote-lock-${++internalPromptSeq}`;
        pendingRemoteModeLocks.set(idKey(lockReqId), {
          sessionId,
          originalResponse: {
            ...msg,
            result: {
              ...result,
              configOptions: baseRemoteOptions,
            },
          },
          latestConfigOptions: hasPopulatedModelOption(baseRemoteOptions) ? baseRemoteOptions : null,
          buffered: [],
        });
        return {
          toClient: [],
          toAgent: [{
            jsonrpc: '2.0',
            id: lockReqId,
            method: 'session/set_config_option',
            params: {
              sessionId,
              configId: 'mode',
              value: remoteAgentName,
            },
          }],
        };
      }

      if (!hasNativeConfigOptions && result.models) {
        const modelOption = buildModelConfigOption(result.models);
        if (modelOption) {
          if (sessionId) {
            const state = ensureSession(sessionId);
            state.modelOption = modelOption;
            state.usesLegacySetModel = true;
            state.currentModelId = modelOption.currentValue;
          }
          return {
            toClient: [{
              ...msg,
              result: {
                ...result,
                configOptions: [modelOption],
              },
            }],
            toAgent: [],
          };
        }
      } else if (sessionId && (hasNativeConfigOptions || early)) {
        const state = ensureSession(sessionId);
        state.usesLegacySetModel = false;
        const rawOptions = hasPopulatedModelOption(result.configOptions) ? result.configOptions : (early || result.configOptions);
        const initialModelId = extractCurrentModelId(rawOptions, result.models);
        if (initialModelId) state.currentModelId = initialModelId;
        if (!hasPopulatedModelOption(rawOptions)) {
          const timer = setTimeout(failDeferredSessionOpenOnTimeout, asyncConfigWaitMs);
          if (timer.unref) timer.unref();
          deferredSessionOpen = {
            sessionId,
            response: msg,
            buffered: [],
            timer,
          };
          return { toClient: [], toAgent: [] };
        }
        const normalizedOptions = applyOutboundConfigNormalization(rawOptions, sessionId);
        return {
          toClient: [{
            ...msg,
            result: {
              ...result,
              configOptions: normalizedOptions,
            },
          }],
          toAgent: [],
        };
      } else if (sessionId) {
        const state = ensureSession(sessionId);
        state.usesLegacySetModel = false;
        const timer = setTimeout(failDeferredSessionOpenOnTimeout, asyncConfigWaitMs);
        if (timer.unref) timer.unref();
        deferredSessionOpen = {
          sessionId,
          response: msg,
          buffered: [],
          timer,
        };
        return { toClient: [], toAgent: [] };
      }

      return { toClient: [msg], toAgent: [] };
    }

    if (key && pendingSetModels.has(key)) {
      const reqInfo = pendingSetModels.get(key);
      pendingSetModels.delete(key);

      if (msg.error) {
        return { toClient: [enrichErrorIfNeeded(msg)], toAgent: [] };
      }

      const sessionState = sessions.get(reqInfo.sessionId);
      if (sessionState) {
        sessionState.currentModelId = reqInfo.modelId;
      }
      if (sessionState && sessionState.modelOption) {
        const nextOption = {
          ...sessionState.modelOption,
          currentValue: reqInfo.modelId,
        };
        sessionState.modelOption = nextOption;
      }
      const toClient = [msg];
      if (sessionState && sessionState.lastUsage && sessionState.lastUsage.used > 0) {
        const nextSize = resolveSessionContextWindow(reqInfo.sessionId);
        if (nextSize !== sessionState.lastUsage.size) {
          const nextUsed = Math.min(nextSize, sessionState.lastUsage.used);
          sessionState.lastUsage = { used: nextUsed, size: nextSize };
          toClient.push({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: reqInfo.sessionId,
              update: {
                sessionUpdate: 'usage_update',
                used: nextUsed,
                size: nextSize,
              },
            },
          });
        }
      }
      return { toClient, toAgent: [] };
    }

    if (key && pendingSetConfigs.has(key)) {
      const reqInfo = pendingSetConfigs.get(key);
      pendingSetConfigs.delete(key);

      if (msg.error) {
        return { toClient: [enrichErrorIfNeeded(msg)], toAgent: [] };
      }

      const result = asRecord(msg.result);
      const sessionState = reqInfo.sessionId ? ensureSession(reqInfo.sessionId) : null;
      if (sessionState && reqInfo.configId === 'model' && reqInfo.value) {
        sessionState.currentModelId = reqInfo.value;
      }
      const toClient = [];
      if (Array.isArray(result.configOptions)) {
        const normalizedOptions = applyOutboundConfigNormalization(result.configOptions, reqInfo.sessionId);
        toClient.push({
          ...msg,
          result: {
            ...result,
            configOptions: normalizedOptions,
          },
        });
      } else {
        toClient.push(msg);
      }
      if (
        sessionState &&
        reqInfo.configId === 'model' &&
        sessionState.lastUsage &&
        sessionState.lastUsage.used > 0
      ) {
        const nextSize = resolveSessionContextWindow(reqInfo.sessionId);
        if (nextSize !== sessionState.lastUsage.size) {
          const nextUsed = Math.min(nextSize, sessionState.lastUsage.used);
          sessionState.lastUsage = { used: nextUsed, size: nextSize };
          toClient.push({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: reqInfo.sessionId,
              update: {
                sessionUpdate: 'usage_update',
                used: nextUsed,
                size: nextSize,
              },
            },
          });
        }
      }
      return { toClient, toAgent: [] };
    }

    if (msg.error) {
      return { toClient: [enrichErrorIfNeeded(msg)], toAgent: [] };
    }

    return { toClient: [msg], toAgent: [] };
  }

  function flushAll() {
    const out = flushDeferredSessionOpen(null);
    if (activePrompt) {
      clearPromptRetryTimer(activePrompt);
      const trailing = buildTrailingFlushNotification(activePrompt);
      if (trailing) out.push(trailing);
      activePrompt = null;
    }
    return out;
  }

  return {
    handleClientMessage,
    handleAgentMessage,
    flushAll,
    setContextWindows,
  };
}

module.exports = {
  ASYNC_CONFIG_WAIT_MS,
  BUILTIN_CONTEXT_WINDOWS,
  CONTINUATION_RETRY_PROMPT_TEXT,
  DEFAULT_CONTEXT_WINDOW_FALLBACK,
  DEFAULT_RETRY_DELAYS_MS,
  MAX_TRANSIENT_RETRIES,
  RECOVERY_PROMPT_TEXT,
  GUEST_AGENT_NAME,
  GUEST_ALLOWED_CLIENT_METHODS,
  GUEST_BLOCKED_HISTORY_METHODS,
  REMOTE_AGENT_NAME,
  buildModelConfigOption,
  buildUsageUpdateFromKiroContextInfo,
  buildUsageUpdateFromPercent,
  classifyCindyError,
  createBridgeState,
  createLeakedXmlStreamFilter,
  enrichErrorIfNeeded,
  extractCurrentModelId,
  hasPopulatedModelOption,
  isAllowedRemoteToolCall,
  isCompactPromptParams,
  isRetryablePromptError,
  lockConfigOptionsToRemoteMode,
  normalizeModeConfigOptions,
  restoreRemoteToolFields,
  sanitizeGuestMcpServers,
  sumBreakdownTokens,
};
