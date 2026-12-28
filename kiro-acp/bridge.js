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
 *   5. Structured error recovery & detail surfacing: Adds `error.data._meta.cindy`
 *      for auth / quota / overload / network errors (with reset time, current model,
 *      and sanitized proxy when available), actionable `action-required` guidance
 *      with bounded localized messages, pseudo-success detection, and readable
 *      `error.data` details for generic "Internal error" responses.
 *   6. Real-time context usage ring & manual compaction:
 *      - Translates Kiro v3 `session_info_update` (`_meta.kiro.kind === "context_usage"`)
 *        into standard ACP `usage_update` (`{ used, size }`) using exact per-model
 *        context window sizes from `kiro-cli chat --list-models -f json`.
 *      - Injects `compact` into `available_commands_update` when Kiro v3 advertises
 *        `_kiro/session/compact`, and bridges `/compact` prompts directly to
 *        `_kiro/session/compact` with `_meta.cindy.compacted: true`.
 *   7. Kiro v3 concurrent interaction:
 *      - Advertises and handles `_session/steering` while a v3 turn is running,
 *        forwarding the steering prompt concurrently, settling Cindy with the
 *        latest turn response, and dropping superseded responses.
 *      - Maps `todo_list` / `todowrite` tool calls to deduplicated ACP `plan`
 *        updates and auto-answers `_kiro/terminal/shell_type` probes.
 *   8. V3 usage telemetry & compatibility:
 *      - Reports per-step `_meta.cindy.requestUsage.outputTokens` deltas from the
 *        cumulative context breakdown and records `modelFallback` changes.
 *      - Synthesizes a model config option from the cached catalog when the
 *        async catalog times out, allows verified linked Git worktree common
 *        directories, and preserves unknown protocol fields.
 *   9. Remote context snapshot & system prompt negotiation:
 *      - Negotiates `_meta.cindy.contextSnapshot` v1 with a 32 KiB limit,
 *        escapes `@[` rule expansion, acknowledges `snapshotId` only after
 *        installation, and strips host-private fields before forwarding.
 *      - Parses `systemPrompt` append blocks (32 KiB), rejects invalid payloads
 *        with -32602, and keeps guest/local/host-tools-only workspaces disabled.
 *  10. Same-account host-tools-only workspace isolation:
 *      - Requires a single HTTP MCP server plus a host-bound storageDirectory,
 *        allows load/resume only for verified sessions inside that directory
 *        with fresh explicit single-MCP authorization, keeps list/fork/delete
 *        disabled, rewrites cwd into the bound workspace, normalizes tool
 *        identities to `mcp:<server>:<tool>`, and acknowledges
 *        `_meta.cindy.hostToolsOnly` only after the restricted agent locks.
 */

const fs = require('node:fs');
const path = require('node:path');

const ASYNC_CONFIG_WAIT_MS = 5000;
const MAX_TRANSIENT_RETRIES = 2;
const DEFAULT_RETRY_DELAYS_MS = Object.freeze([1500, 3000]);
const MAX_RETRY_AFTER_MS = 15_000;
const MAX_RESET_HORIZON_MS = 35 * 24 * 60 * 60 * 1000;
const MAX_ACTION_REQUIRED_MESSAGE_CHARS = 300;
const MAX_ACTION_REQUIRED_LOCALES = 16;
const MAX_PSEUDO_ERROR_TEXT_CHARS = 400;
const MAX_VISIBLE_SAMPLE_CHARS = 2048;
const MAX_TRACKED_SESSIONS = 64;
const MAX_WORKTREE_DEPTH = 32;
const MAX_SYSTEM_PROMPT_BYTES = 32 * 1024;
const MAX_CONTEXT_SNAPSHOT_BYTES = 32 * 1024;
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

function buildFallbackModelConfigOption(fallbackModels, defaultModelId) {
  if (!Array.isArray(fallbackModels) || fallbackModels.length === 0) return null;
  const seen = new Set();
  const options = [];
  for (const item of fallbackModels) {
    const id = typeof item === 'string'
      ? item.trim()
      : (item && typeof item.id === 'string' ? item.id.trim() : '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const name = item && typeof item === 'object' && typeof item.name === 'string' && item.name.trim()
      ? item.name.trim()
      : id;
    options.push({ value: id, name });
  }
  if (options.length === 0) return null;
  const currentValue = (typeof defaultModelId === 'string' && seen.has(defaultModelId.trim()))
    ? defaultModelId.trim()
    : (seen.has('auto') ? 'auto' : options[0].value);
  return {
    type: 'select',
    id: 'model',
    name: 'Model',
    category: 'model',
    currentValue,
    options,
  };
}

function escapeRuleExpansion(text) {
  return String(text || '').replace(/@\[/g, '@\\[');
}

/**
 * Validate and flatten Cindy's session-level `systemPrompt` append payload.
 */
function parseClientSystemPrompt(raw) {
  if (raw === undefined || raw === null) return { ok: true, text: null };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: 'Invalid systemPrompt: expected an object.' };
  }
  if (raw.mode !== 'append') {
    return { ok: false, message: 'Invalid systemPrompt: mode must be "append".' };
  }
  const blocks = Array.isArray(raw.content)
    ? raw.content
    : (Array.isArray(raw.blocks) ? raw.blocks : null);
  if (!blocks || blocks.length === 0) {
    return { ok: false, message: 'Invalid systemPrompt: content must be a non-empty array of text blocks.' };
  }
  const parts = [];
  for (const block of blocks) {
    if (!block || typeof block !== 'object' || block.type !== 'text' || typeof block.text !== 'string') {
      return { ok: false, message: 'Invalid systemPrompt: every block must have type "text" and string text.' };
    }
    parts.push(block.text);
  }
  const combined = parts.join('\n').trim();
  if (!combined) {
    return { ok: false, message: 'Invalid systemPrompt: combined text must not be empty.' };
  }
  if (Buffer.byteLength(combined, 'utf8') > MAX_SYSTEM_PROMPT_BYTES) {
    return { ok: false, message: `Invalid systemPrompt: exceeds ${MAX_SYSTEM_PROMPT_BYTES} byte limit.` };
  }
  return { ok: true, text: escapeRuleExpansion(combined) };
}

/**
 * Validate Cindy's optional `_meta.cindy.contextSnapshot` v1 payload. Unsupported
 * versions or malformed/oversized payloads fall back to the legacy prompt flow.
 */
function parseClientContextSnapshot(raw, maxBytes = MAX_CONTEXT_SNAPSHOT_BYTES) {
  if (raw === undefined || raw === null) return { status: 'none' };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return { status: 'fallback', reason: 'not-an-object' };
  }
  if (raw.version !== 1) {
    return { status: 'fallback', reason: 'unsupported-version' };
  }
  const snapshotId = typeof raw.snapshotId === 'string' ? raw.snapshotId.trim() : '';
  if (!snapshotId) {
    return { status: 'fallback', reason: 'missing-snapshot-id' };
  }
  if (typeof raw.text !== 'string') {
    return { status: 'fallback', reason: 'invalid-text' };
  }
  const trimmed = raw.text.trim();
  if (!trimmed) {
    return { status: 'fallback', reason: 'empty-text' };
  }
  const limit = typeof maxBytes === 'number' && maxBytes > 0 ? maxBytes : MAX_CONTEXT_SNAPSHOT_BYTES;
  if (Buffer.byteLength(raw.text, 'utf8') > limit) {
    return { status: 'fallback', reason: 'exceeds-max-bytes' };
  }
  return {
    status: 'ok',
    snapshotId,
    text: escapeRuleExpansion(trimmed),
  };
}

function stripCindySessionMeta(params, { stripContextSnapshot = false, stripHostToolsOnly = false } = {}) {
  if (!params || typeof params !== 'object') return params;
  const meta = asRecord(params._meta);
  const cindyMeta = asRecord(meta.cindy);
  let changed = false;
  const nextCindy = { ...cindyMeta };
  if (stripContextSnapshot && Object.prototype.hasOwnProperty.call(nextCindy, 'contextSnapshot')) {
    delete nextCindy.contextSnapshot;
    changed = true;
  }
  if (stripHostToolsOnly) {
    if (Object.prototype.hasOwnProperty.call(nextCindy, 'hostToolsOnly')) {
      delete nextCindy.hostToolsOnly;
      changed = true;
    }
    if (Object.prototype.hasOwnProperty.call(nextCindy, 'storageDirectory')) {
      delete nextCindy.storageDirectory;
      changed = true;
    }
  }
  if (!changed) return params;
  const nextMeta = { ...meta };
  if (Object.keys(nextCindy).length > 0) {
    nextMeta.cindy = nextCindy;
  } else {
    delete nextMeta.cindy;
  }
  const nextParams = { ...params };
  if (Object.keys(nextMeta).length > 0) {
    nextParams._meta = nextMeta;
  } else {
    delete nextParams._meta;
  }
  return nextParams;
}

function applySessionResultCindyMeta(response, { contextSnapshotId = null, hostToolsOnlyAck = false } = {}) {
  if (!response || !response.result || typeof response.result !== 'object') return response;
  if (!contextSnapshotId && !hostToolsOnlyAck) return response;
  const existingMeta = asRecord(response.result._meta);
  const existingCindy = asRecord(existingMeta.cindy);
  return {
    ...response,
    result: {
      ...response.result,
      _meta: {
        ...existingMeta,
        cindy: {
          ...existingCindy,
          ...(contextSnapshotId ? { contextSnapshot: { snapshotId: contextSnapshotId } } : {}),
          ...(hostToolsOnlyAck ? { hostToolsOnly: true } : {}),
        },
      },
    },
  };
}

/**
 * Resolve verified common `.git` directories for linked Git worktrees so
 * sandboxed local git commands work without trusting forged `.git` pointers.
 */
function resolveWorktreeGitDirs(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim() || !path.isAbsolute(cwd)) return [];
  let dir;
  try {
    dir = fs.realpathSync(cwd);
  } catch {
    return [];
  }
  for (let depth = 0; depth < MAX_WORKTREE_DEPTH; depth += 1) {
    const dotGit = path.join(dir, '.git');
    let st = null;
    try {
      st = fs.lstatSync(dotGit);
    } catch (error) {
      if (!error || error.code !== 'ENOENT') return [];
    }
    if (st) {
      if (st.isDirectory()) return [];
      if (!st.isFile()) return [];
      try {
        const content = fs.readFileSync(dotGit, 'utf8').trim();
        const match = content.match(/^gitdir:\s*(.+)$/i);
        if (!match) return [];
        const rawGitDir = match[1].trim();
        const resolvedGitDir = fs.realpathSync(path.isAbsolute(rawGitDir) ? rawGitDir : path.resolve(dir, rawGitDir));
        const backPointerPath = path.join(resolvedGitDir, 'gitdir');
        const commonPointerPath = path.join(resolvedGitDir, 'commondir');
        if (!fs.existsSync(backPointerPath) || !fs.existsSync(commonPointerPath)) return [];
        const backPointer = fs.readFileSync(backPointerPath, 'utf8').trim();
        const resolvedBack = fs.realpathSync(path.isAbsolute(backPointer) ? backPointer : path.resolve(resolvedGitDir, backPointer));
        const resolvedDotGit = fs.realpathSync(dotGit);
        if (resolvedBack !== resolvedDotGit) return [];

        const commonRel = fs.readFileSync(commonPointerPath, 'utf8').trim();
        const resolvedCommon = fs.realpathSync(path.isAbsolute(commonRel) ? commonRel : path.resolve(resolvedGitDir, commonRel));
        const worktreesDir = path.join(resolvedCommon, 'worktrees');
        if (
          !fs.existsSync(path.join(resolvedCommon, 'HEAD')) ||
          !fs.existsSync(path.join(resolvedCommon, 'objects')) ||
          !fs.existsSync(worktreesDir)
        ) {
          return [];
        }
        const relToWorktrees = path.relative(worktreesDir, resolvedGitDir);
        if (!relToWorktrees || relToWorktrees.startsWith('..') || path.isAbsolute(relToWorktrees)) {
          return [];
        }
        return [resolvedCommon];
      } catch {
        return [];
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return [];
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

function buildUsageUpdateFromKiroContextInfo(sessionId, update, contextWindowSize, compacted = false, prevOutputTokens = null) {
  if (!sessionId || !update || update.sessionUpdate !== 'session_info_update') return null;
  const kiro = asRecord(asRecord(update._meta).kiro);
  const hasContextInfo = kiro.kind === 'context_usage' || kiro.contextUsage !== undefined || kiro.breakdown !== undefined || typeof kiro.usagePercentage === 'number';
  if (!hasContextInfo) return null;

  const size = typeof contextWindowSize === 'number' && Number.isFinite(contextWindowSize) && contextWindowSize > 0
    ? Math.floor(contextWindowSize)
    : DEFAULT_CONTEXT_WINDOW_FALLBACK;

  const ctxObj = asRecord(kiro.contextUsage);
  const rawPct = typeof kiro.usagePercentage === 'number'
    ? kiro.usagePercentage
    : (typeof ctxObj.usagePercentage === 'number' ? ctxObj.usagePercentage : NaN);

  const breakdown = asRecord(kiro.breakdown);
  const breakdownSum = sumBreakdownTokens(breakdown);
  const kiroRespEntry = asRecord(breakdown.kiroResponses);
  const cumulativeOutputTokens = typeof kiroRespEntry.tokens === 'number' && Number.isFinite(kiroRespEntry.tokens) && kiroRespEntry.tokens >= 0
    ? Math.floor(kiroRespEntry.tokens)
    : null;
  const outputDelta = (
    cumulativeOutputTokens !== null &&
    typeof prevOutputTokens === 'number' &&
    cumulativeOutputTokens > prevOutputTokens
  ) ? (cumulativeOutputTokens - prevOutputTokens) : null;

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
  const isCompacted = Boolean(compacted || kiro.compacted || kiro.autoCompacted);
  if (used <= 0 && !isCompacted) return null;

  const cindyMeta = {};
  if (isCompacted) cindyMeta.compacted = true;
  if (outputDelta !== null) cindyMeta.requestUsage = { outputTokens: outputDelta };

  const notif = {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'usage_update',
        used,
        size,
        ...(Object.keys(cindyMeta).length > 0 ? { _meta: { cindy: cindyMeta } } : {}),
      },
    },
  };
  if (cumulativeOutputTokens !== null) {
    Object.defineProperty(notif, '__cumulativeOutputTokens', { value: cumulativeOutputTokens, enumerable: false });
  }
  return notif;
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

const HOST_TOOLS_BLOCKED_HISTORY_METHODS = new Set([
  'session/list',
  'session/fork',
  'session/delete',
  '_kiro/session/delete',
]);
const HOST_TOOLS_ALLOWED_MCP_TYPES = new Set(['http', 'streamable-http', 'streamable_http']);

function sanitizeHostToolsMcpServers(rawServers) {
  if (!Array.isArray(rawServers) || rawServers.length !== 1) {
    return { ok: false, error: 'Host-tools-only mode requires exactly one HTTP MCP server in mcpServers.' };
  }
  const entry = rawServers[0];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { ok: false, error: 'Host-tools-only MCP server entry must be an object.' };
  }
  if ('command' in entry || 'args' in entry || 'env' in entry) {
    return { ok: false, error: 'Command-backed (stdio) MCP servers are forbidden in host-tools-only workspaces.' };
  }
  const name = typeof entry.name === 'string' ? entry.name.trim() : '';
  if (!name || !GUEST_MCP_SERVER_NAME_RE.test(name)) {
    return { ok: false, error: 'Host-tools-only MCP server must have a valid name.' };
  }
  const transport = typeof entry.type === 'string' ? entry.type.trim().toLowerCase() : '';
  if (!HOST_TOOLS_ALLOWED_MCP_TYPES.has(transport)) {
    return { ok: false, error: 'Host-tools-only MCP server must use an http transport.' };
  }
  const rawUrl = typeof entry.url === 'string' ? entry.url.trim() : '';
  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return { ok: false, error: 'Host-tools-only MCP server must specify a valid http(s) url.' };
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { ok: false, error: 'Host-tools-only MCP server url must use http: or https:.' };
  }
  if (entry.headers !== undefined && (!entry.headers || typeof entry.headers !== 'object')) {
    return { ok: false, error: 'Host-tools-only MCP server headers must be an object or array.' };
  }
  const sanitized = { name, type: transport, url: rawUrl };
  if (entry.headers !== undefined) sanitized.headers = entry.headers;
  return { ok: true, servers: [sanitized], names: [name] };
}

function extractHostToolsToolIdentity(toolObj) {
  const obj = asRecord(toolObj);
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const kiroMeta = asRecord(asRecord(obj._meta).kiro);
  if (title === 'Tool Load') {
    const rawId = asNonEmptyString(asRecord(obj.rawInput).id);
    const match = rawId && rawId.match(/^tool::([^:]+)::(.+)$/);
    if (match) {
      const server = match[1].trim();
      const tool = match[2].trim();
      if (server && tool) return { server, tool };
    }
    return null;
  }
  const titleMatch = title.match(/^@([^/\s]+)\/(.+)$/);
  if (titleMatch) {
    const server = titleMatch[1].trim();
    const tool = titleMatch[2].trim();
    if (server && tool) return { server, tool };
  }
  const metaServer = asNonEmptyString(kiroMeta.serverName);
  if (metaServer) {
    const metaTool = asNonEmptyString(kiroMeta.toolName) || (title && !title.startsWith('@') ? title : null);
    if (metaTool) return { server: metaServer, tool: metaTool };
  }
  const consentResource = asNonEmptyString(asRecord(kiroMeta.consent).resource);
  if (consentResource && consentResource.includes('/')) {
    const server = consentResource.split('/')[0].trim();
    const tool = asNonEmptyString(kiroMeta.toolName) || (title && !title.startsWith('@') ? title : null);
    if (server && tool) return { server, tool };
  }
  const nameMatch = (typeof obj.name === 'string' ? obj.name.trim() : '').match(/^mcp:([^:]+):(.+)$/);
  if (nameMatch) {
    const server = nameMatch[1].trim();
    const tool = nameMatch[2].trim();
    if (server && tool) return { server, tool };
  }
  return null;
}

function hasHostToolsToolIdentity(toolObj) {
  const obj = asRecord(toolObj);
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const kiroMeta = asRecord(asRecord(obj._meta).kiro);
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  return Boolean(
    title
    || asNonEmptyString(kiroMeta.serverName)
    || asNonEmptyString(kiroMeta.toolName)
    || asNonEmptyString(asRecord(kiroMeta.consent).resource)
    || /^mcp:[^:]+:.+$/.test(name),
  );
}

function isAllowedHostToolsOnlyToolCall(toolObj, allowedMcpServers) {
  const obj = asRecord(toolObj);
  if (isAllowedRemoteToolCall(obj, allowedMcpServers, { guest: true })) return true;
  const title = typeof obj.title === 'string' ? obj.title.trim() : '';
  const kiroMeta = asRecord(asRecord(obj._meta).kiro);
  if (
    title.startsWith('@')
    || title === 'Tool Load'
    || asNonEmptyString(kiroMeta.serverName)
    || asNonEmptyString(asRecord(kiroMeta.consent).resource)
  ) {
    return false;
  }
  const nameMatch = (typeof obj.name === 'string' ? obj.name.trim() : '').match(/^mcp:([^:]+):(.+)$/);
  if (!nameMatch) return false;
  const server = nameMatch[1].trim();
  const tool = nameMatch[2].trim();
  if (!server || !tool || !allowedMcpServers || !allowedMcpServers.has(server)) return false;
  if (title && GUEST_FORBIDDEN_BUILTIN_TOOLS.test(title)) return false;
  return true;
}

function formatHostToolsOnlyToolCall(toolObj, allowedMcpServers, knownCalls, { allowKnownFallback = false } = {}) {
  if (!toolObj || typeof toolObj !== 'object') return toolObj;
  const callId = asNonEmptyString(toolObj.toolCallId);
  let identity = extractHostToolsToolIdentity(toolObj);
  if (!identity && allowKnownFallback && callId && knownCalls && knownCalls.has(callId)) {
    identity = knownCalls.get(callId);
  }
  if (!identity || !allowedMcpServers || !allowedMcpServers.has(identity.server)) return toolObj;
  const restored = restoreRemoteToolFields(toolObj);
  const canonicalName = `mcp:${identity.server}:${identity.tool}`;
  if (restored === toolObj && toolObj.name === canonicalName && toolObj.title === identity.tool) return toolObj;
  return {
    ...restored,
    name: canonicalName,
    title: identity.tool,
  };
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

function detectDefaultShellType() {
  if (process.platform === 'win32') return 'powershell';
  const sh = String(process.env.SHELL || '').trim();
  const base = sh ? path.basename(sh).toLowerCase() : '';
  if (base === 'zsh' || base === 'bash' || base === 'fish' || base === 'sh') return base;
  return process.platform === 'darwin' ? 'zsh' : 'bash';
}

function mapTodoStatusToPlan(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'complete' || s === 'skipped' || s === 'cancelled' || s === 'canceled') {
    return 'completed';
  }
  if (s === 'in_progress' || s === 'inprogress' || s === 'running' || s === 'active') {
    return 'in_progress';
  }
  return 'pending';
}

function extractPlanUpdateFromTodoToolCall(sessionId, update) {
  if (!sessionId || !update || typeof update !== 'object') return null;
  const title = String(update.title || update.name || '').trim().toLowerCase();
  if (title !== 'todo_list' && title !== 'todo' && !title.endsWith('/todo_list') && !title.endsWith('/todowrite') && title !== 'todowrite') {
    return null;
  }
  const input = asRecord(update.rawInput);
  const rawItems = Array.isArray(input.tasks)
    ? input.tasks
    : (Array.isArray(input.todos)
        ? input.todos
        : (Array.isArray(input.items)
            ? input.items
            : (Array.isArray(input.steps) ? input.steps : null)));
  if (!rawItems) return null;
  const entries = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const content = asNonEmptyString(item.task_description || item.content || item.title || item.description || item.text);
    if (!content) continue;
    entries.push({
      content: content.slice(0, 300),
      priority: 'medium',
      status: mapTodoStatusToPlan(item.status || (item.completed === true ? 'completed' : 'pending')),
    });
  }
  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'plan',
        entries,
      },
    },
  };
}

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

function restoreRemoteToolFields(toolObj, restoreAliasTitle) {
  if (!toolObj || typeof toolObj !== 'object') return toolObj;
  const rawTitle = typeof toolObj.title === 'string' ? toolObj.title : '';
  const title = typeof restoreAliasTitle === 'function' ? restoreAliasTitle(rawTitle) : rawTitle;
  const match = title.match(/^@cindy_exec\/(.+)$/);
  if (!match) {
    return title !== rawTitle ? { ...toolObj, title } : toolObj;
  }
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

function serializeErrorText(errorObj) {
  const err = asRecord(errorObj);
  const dataStr = typeof err.data === 'string'
    ? err.data
    : (err.data !== undefined ? JSON.stringify(err.data) : '');
  return `${err.message || ''} ${dataStr}`.toLowerCase();
}

function extractRetryAfterMs(errorObj) {
  const err = asRecord(errorObj);
  const data = asRecord(err.data);
  const clamp = (ms) => Math.min(MAX_RETRY_AFTER_MS, Math.max(250, Math.round(ms)));
  const msRaw = data.retryAfterMs ?? data.retry_after_ms;
  if (typeof msRaw === 'number' && Number.isFinite(msRaw) && msRaw > 0) {
    return clamp(msRaw);
  }
  const secRaw = data.retryAfter ?? data.retry_after;
  if (typeof secRaw === 'number' && Number.isFinite(secRaw) && secRaw > 0) {
    return clamp(secRaw * 1000);
  }
  const text = serializeErrorText(errorObj);
  const m = text.match(/retry[- ]after[:=\s]+(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds)?/i);
  if (m) {
    const val = Number(m[1]);
    if (Number.isFinite(val) && val > 0) {
      const unit = (m[2] || 's').toLowerCase();
      const ms = unit === 'ms' ? val : val * 1000;
      return clamp(ms);
    }
  }
  return null;
}

function computeRetryDelayMs(baseDelayMs, errorObj, disableJitter = false) {
  const retryAfter = extractRetryAfterMs(errorObj);
  if (retryAfter !== null) return retryAfter;
  if (!baseDelayMs || baseDelayMs <= 0) return 0;
  if (disableJitter) return baseDelayMs;
  const jitter = 0.8 + Math.random() * 0.4;
  return Math.max(1, Math.round(baseDelayMs * jitter));
}

function isRetryablePromptError(errorObj) {
  if (!errorObj || typeof errorObj !== 'object') return false;
  const code = errorObj.code;
  // Never retry protocol / invalid params / auth errors.
  if (code === -32600 || code === -32601 || code === -32602 || code === -32000) {
    return false;
  }

  const text = serializeErrorText(errorObj);
  const cindyErr = classifyCindyError(errorObj, text, { method: 'session/prompt' });
  if (cindyErr) {
    return cindyErr.kind === 'network-error' || cindyErr.kind === 'overloaded';
  }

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

const ACTION_REQUIRED_TEMPLATES = Object.freeze({
  'v3-required': {
    userMessage: 'Remote or restricted workspaces require Kiro CLI v3. Update kiro-cli or switch the engine setting to Auto/v3 in Kiro Harness settings.',
    userMessages: {
      en: 'Remote or restricted workspaces require Kiro CLI v3. Update kiro-cli or switch the engine setting to Auto/v3 in Kiro Harness settings.',
      'zh-CN': '远程或受限工作区需要 Kiro CLI v3。请升级 kiro-cli，或在 Kiro Harness 插件设置中将引擎模式切换为自动/v3。',
      ja: 'リモートまたは制限付きワークスペースには Kiro CLI v3 が必要です。kiro-cli を更新するか、Kiro Harness プラグイン設定でエンジンを自動/v3 に切り替えてください。',
      ko: '원격 또는 제한 작업 공간에는 Kiro CLI v3가 필요합니다. kiro-cli를 업데이트하거나 Kiro Harness 플러그인 설정에서 엔진을 자동/v3로 전환하세요.',
    },
  },
  'remote-agent-missing': {
    userMessage: 'Kiro CLI could not load the isolated workspace agent. Check kiro-cli version and engine settings in Kiro Harness plugin settings.',
    userMessages: {
      en: 'Kiro CLI could not load the isolated workspace agent. Check kiro-cli version and engine settings in Kiro Harness plugin settings.',
      'zh-CN': 'Kiro CLI 未能加载隔离工作区代理。请打开 Kiro Harness 插件设置检查 kiro-cli 版本和引擎设置。',
      ja: 'Kiro CLI が隔離ワークスペースのエージェントを読み込めませんでした。Kiro Harness プラグイン設定で kiro-cli のバージョンとエンジン設定を確認してください。',
      ko: 'Kiro CLI가 격리된 작업 공간 에이전트를 불러오지 못했습니다. Kiro Harness 플러그인 설정에서 kiro-cli 버전과 엔진 설정을 확인하세요.',
    },
  },
  'no-model-catalog': {
    userMessage: 'Kiro CLI returned no model catalog for this session. Check sign-in or network proxy in Kiro Harness plugin settings.',
    userMessages: {
      en: 'Kiro CLI returned no model catalog for this session. Check sign-in or network proxy in Kiro Harness plugin settings.',
      'zh-CN': 'Kiro CLI 未返回当前会话的模型目录。请打开 Kiro Harness 插件设置检查登录状态或网络代理。',
      ja: 'Kiro CLI がこのセッションのモデル一覧を返しませんでした。Kiro Harness プラグイン設定でサインイン状態またはネットワークプロキシを確認してください。',
      ko: 'Kiro CLI가 이 세션의 모델 목록을 반환하지 않았습니다. Kiro Harness 플러그인 설정에서 로그인 상태나 네트워크 프록시를 확인하세요.',
    },
  },
  'cli-config-error': {
    userMessage: 'Kiro CLI reported a configuration or engine compatibility problem. Open Kiro Harness plugin settings to check the setup.',
    userMessages: {
      en: 'Kiro CLI reported a configuration or engine compatibility problem. Open Kiro Harness plugin settings to check the setup.',
      'zh-CN': 'Kiro CLI 报告了配置或引擎兼容性问题。请打开 Kiro Harness 插件设置检查配置。',
      ja: 'Kiro CLI で設定またはエンジン互換性の問題が発生しました。Kiro Harness プラグイン設定を開いて設定を確認してください。',
      ko: 'Kiro CLI에서 설정 또는 엔진 호환성 문제가 발생했습니다. Kiro Harness 플러그인 설정을 열어 설정을 확인하세요.',
    },
  },
});

function cleanActionMessage(value, maxChars = MAX_ACTION_REQUIRED_MESSAGE_CHARS) {
  if (typeof value !== 'string') return '';
  const flat = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(flat);
  if (chars.length <= maxChars) return flat;
  return chars.slice(0, maxChars - 1).join('') + '…';
}

function buildActionRequiredMeta(templateKey) {
  const tpl = ACTION_REQUIRED_TEMPLATES[templateKey] || ACTION_REQUIRED_TEMPLATES['cli-config-error'];
  const userMessages = {};
  let count = 0;
  for (const [locale, text] of Object.entries(tpl.userMessages || {})) {
    if (count >= MAX_ACTION_REQUIRED_LOCALES) break;
    const cleaned = cleanActionMessage(text);
    if (cleaned) {
      userMessages[locale] = cleaned;
      count += 1;
    }
  }
  const userMessage = cleanActionMessage(tpl.userMessage || tpl.userMessages.en || '') || 'Kiro CLI needs attention in plugin settings.';
  return {
    kind: 'action-required',
    userMessage,
    ...(Object.keys(userMessages).length > 0 ? { userMessages } : {}),
    action: 'open-plugin-settings',
  };
}

function sanitizeProxyEndpoint(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/^["'<(]+|[.,;:'")>]+$/g, '');
  if (!trimmed) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (!parsed.hostname) return null;
      const host = parsed.hostname.includes(':') && !parsed.hostname.startsWith('[')
        ? `[${parsed.hostname}]`
        : parsed.hostname;
      const portPart = parsed.port ? `:${parsed.port}` : '';
      return `${parsed.protocol}//${host}${portPart}`.slice(0, 120);
    } catch {
      return null;
    }
  }
  const stripped = trimmed.includes('@') ? trimmed.slice(trimmed.lastIndexOf('@') + 1) : trimmed;
  const hostPortMatch = stripped.match(/^(\[?[A-Za-z0-9._:-]+\]?:\d{1,5})$/);
  return hostPortMatch ? hostPortMatch[1].slice(0, 120) : null;
}

function extractSanitizedProxy(text, proxyEnv) {
  const s = typeof text === 'string' ? text : '';
  const urlInText = s.match(/(?:proxy(?:connect)?[^a-z0-9]*|via\s+)(https?:\/\/[^\s"'<>]+|socks5h?:\/\/[^\s"'<>]+)/i);
  if (urlInText) {
    const clean = sanitizeProxyEndpoint(urlInText[1]);
    if (clean) return clean;
  }
  const tcpInText = s.match(/proxyconnect\s+tcp:\s*dial\s+tcp\s+([^\s:]+:\d{1,5}|\[[^\]]+\]:\d{1,5})/i);
  if (tcpInText) {
    const clean = sanitizeProxyEndpoint(tcpInText[1]);
    if (clean) return clean;
  }
  const env = proxyEnv && typeof proxyEnv === 'object' ? proxyEnv : process.env;
  if (env) {
    for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
      const val = env[key];
      if (typeof val === 'string' && val.trim()) {
        const clean = sanitizeProxyEndpoint(val);
        if (clean) return clean;
      }
    }
  }
  return null;
}

function parseResetTimestampMs(text, dataObj, nowMs = Date.now()) {
  const data = asRecord(dataObj);
  if (typeof data.resetsAt === 'number' && Number.isFinite(data.resetsAt)) {
    const ms = data.resetsAt > 1e12 ? Math.floor(data.resetsAt) : Math.floor(data.resetsAt * 1000);
    if (ms > nowMs && ms - nowMs <= MAX_RESET_HORIZON_MS) return ms;
  }
  if (typeof data.resetsAt === 'string' && data.resetsAt.trim()) {
    const parsed = Date.parse(data.resetsAt.trim());
    if (Number.isFinite(parsed) && parsed > nowMs && parsed - nowMs <= MAX_RESET_HORIZON_MS) return parsed;
  }
  if (typeof data.retryAfter === 'number' && Number.isFinite(data.retryAfter) && data.retryAfter > 0) {
    const ms = Math.floor(nowMs + data.retryAfter * 1000);
    if (ms - nowMs <= MAX_RESET_HORIZON_MS) return ms;
  }

  const s = typeof text === 'string' ? text : '';
  const isoMatch = s.match(/\b(\d{4}-\d{2}-\d{2}[tT]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[zZ]|[+-]\d{2}:?\d{2}))\b/);
  if (isoMatch) {
    const parsed = Date.parse(isoMatch[1].toUpperCase());
    if (Number.isFinite(parsed) && parsed > nowMs && parsed - nowMs <= MAX_RESET_HORIZON_MS) return parsed;
  }
  const relMatch = s.match(/(?:retry[- ]after|try again in|resets? in|wait)\s+(\d+(?:\.\d+)?)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)\b/i);
  if (relMatch) {
    const amount = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    let mult = 1000;
    if (unit.startsWith('m')) mult = 60 * 1000;
    else if (unit.startsWith('h')) mult = 60 * 60 * 1000;
    else if (unit.startsWith('d')) mult = 24 * 60 * 60 * 1000;
    if (Number.isFinite(amount) && amount > 0) {
      const ms = Math.floor(nowMs + amount * mult);
      if (ms > nowMs && ms - nowMs <= MAX_RESET_HORIZON_MS) return ms;
    }
  }
  return null;
}

function classifyCindyError(errorObj, precomputedText, context = {}) {
  const err = asRecord(errorObj);
  const data = asRecord(err.data);
  const existingMeta = asRecord(asRecord(data._meta).cindy);
  if (existingMeta.kind) return null;

  const ctx = asRecord(context);
  const method = typeof ctx.method === 'string' ? ctx.method : '';
  const isHistoryOpen = method === 'session/load' || method === 'session/resume';
  const allowsActionRequired = method === 'session/new' || method === 'session/prompt';
  const currentModelId = typeof ctx.currentModelId === 'string' && ctx.currentModelId.trim()
    ? ctx.currentModelId.trim()
    : null;
  const nowMs = typeof ctx.nowMs === 'number' && Number.isFinite(ctx.nowMs) ? ctx.nowMs : Date.now();
  const text = typeof precomputedText === 'string' ? precomputedText : serializeErrorText(errorObj);

  if (/proxyconnect|socks connect|http 407|proxy authentication|econnreset|econnrefused|enotfound|etimedout|eai_again|socket hang up|fetch failed|request timed out|connection closed|connection reset|network error|proxy error|dns/i.test(text)) {
    // Avoid non-account network-error on history open so older Cindy hosts do not
    // misclassify transient connectivity issues as unrecoverable history.
    if (isHistoryOpen) return null;
    const proxy = extractSanitizedProxy(text, ctx.proxyEnv);
    return proxy ? { kind: 'network-error', proxy } : { kind: 'network-error' };
  }
  if (
    /not logged in|unauthenticated|authentication required|auth required|login required|expired token|token expired|invalid token|credentials|unauthorized|please log in|kiro-cli login/i.test(text)
  ) {
    return { kind: 'auth-required' };
  }
  // Kiro CLI also uses ACP's auth code for throttling. Only override it
  // with specific evidence, never a bare number in a request ID.
  if (/usage limit|credit limit|quota exceeded|rate[-_ ]limit|too many requests|monthly limit|out of credits|\bhttp(?:\/[\d.]+)?\s+429\b/i.test(text)
    || [data.status, data.statusCode].some(status => status === 429 || status === '429')) {
    const resetsAt = parseResetTimestampMs(text, data, nowMs);
    return {
      kind: 'usage-limit',
      ...(resetsAt ? { resetsAt } : {}),
      ...(currentModelId ? { model: currentModelId } : {}),
    };
  }
  if (/overloaded|service unavailable|temporarily unavailable|capacity|throttl|USER_REQUEST_RATE_EXCEEDED/i.test(text)) {
    return { kind: 'overloaded' };
  }
  if (err.code === -32000) return { kind: 'auth-required' };
  if (allowsActionRequired) {
    if (/requires kiro cli v3|unsupported agent engine|agent engine v3/i.test(text)) {
      return buildActionRequiredMeta('v3-required');
    }
    if (/did not load the isolated|failed to activate isolated (?:remote|guest|host-tools-only) workspace agent/i.test(text)) {
      return buildActionRequiredMeta('remote-agent-missing');
    }
    if (/returned no model catalog/i.test(text)) {
      return buildActionRequiredMeta('no-model-catalog');
    }
    if (/invalid agent config|failed to parse agent|kiro-cli.*not found|config file.*corrupt/i.test(text)) {
      return buildActionRequiredMeta('cli-config-error');
    }
  }
  return null;
}

function isStandaloneErrorBanner(text) {
  const normalized = String(text || '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:error\s*:\s*|warning\s*:\s*|⚠️\s*)/i, '');
  if (!normalized) return false;
  const tail = String.raw`(?:\s*\.\s*(?:please\s+)?(?:try\s+again(?:\s+later)?|wait\s+and\s+try\s+again)\.?)?\.?`;
  const patterns = [
    String.raw`^you(?:'ve| have) reached your (?:monthly |weekly |daily )?(?:credit|usage|rate) limit${tail}$`,
    String.raw`^(?:usage|credit) limit(?: reached| exceeded)?${tail}$`,
    String.raw`^quota exceeded${tail}$`,
    String.raw`^out of credits${tail}$`,
    String.raw`^rate limit exceeded${tail}$`,
    String.raw`^too many requests${tail}$`,
    String.raw`^not logged in\.?$`,
    "^authentication required(?:\\.\\s*please run [`'\"]?kiro-cli login[`'\"]*)?\\.?$",
    "^your session has expired(?:\\.\\s*please run [`'\"]?kiro-cli login[`'\"]*)?\\.?$",
    "^please run [`'\"]?kiro-cli login[`'\"]*\\.?$",
    String.raw`^service (?:is )?(?:currently )?(?:temporarily )?(?:overloaded|unavailable)${tail}$`,
  ];
  return patterns.some((pattern) => new RegExp(pattern, 'i').test(normalized));
}

function detectPseudoSuccessError(visibleText, context = {}) {
  const trimmed = typeof visibleText === 'string' ? visibleText.trim() : '';
  if (!trimmed || trimmed.length > MAX_PSEUDO_ERROR_TEXT_CHARS) return null;
  if (trimmed.includes('```')) return null;
  if (!isStandaloneErrorBanner(trimmed)) return null;
  const cindyMeta = classifyCindyError({ code: -32603, message: trimmed }, trimmed, context);
  if (!cindyMeta || (cindyMeta.kind !== 'usage-limit' && cindyMeta.kind !== 'auth-required' && cindyMeta.kind !== 'overloaded')) {
    return null;
  }
  return { message: trimmed, cindyMeta };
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

function enrichErrorIfNeeded(msg, context = {}) {
  if (!msg || !msg.error || typeof msg.error !== 'object') return msg;
  const cindyError = classifyCindyError(msg.error, undefined, context);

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

  // Hosts can act on the raw ACP auth code before inspecting Cindy metadata.
  const kind = cindyError?.kind ?? msg.error.data?._meta?.cindy?.kind;
  const normalizeCode = kind === 'action-required' ||
    (msg.error.code === -32000 && ['usage-limit', 'overloaded', 'network-error'].includes(kind));
  if (!normalizeCode && !cindyError && nextMessage === msg.error.message) return msg;

  const existingData = msg.error.data && typeof msg.error.data === 'object' && !Array.isArray(msg.error.data)
    ? msg.error.data
    : (msg.error.data !== undefined ? { detail: msg.error.data } : {});
  const existingMeta = asRecord(existingData._meta);

  return {
    ...msg,
    error: {
      ...msg.error,
      ...(normalizeCode ? { code: -32603 } : {}),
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

function createLeakedXmlStreamFilter(initialState) {
  const initial = initialState && typeof initialState === 'object' ? initialState : {};
  let buffer = typeof initial.buffer === 'string' ? initial.buffer : '';
  // A tool header may span many deltas. Scan only new bytes for its terminator.
  let headerParts = null;
  let headerLength = 0;
  let activeCloseRe = null;
  let activeCloseLen = 0;
  let eatNextNewline = Boolean(initial.eatNextNewline);
  let fenceChar = initial.fenceChar === '`' || initial.fenceChar === '~' ? initial.fenceChar : null;
  let fenceLen = Number.isInteger(initial.fenceLen) && initial.fenceLen > 0 ? initial.fenceLen : 0;
  let atLineStart = initial.atLineStart !== undefined ? Boolean(initial.atLineStart) : true;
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

  function rotate() {
    // Carry pending plain text and fence state into a new turn, while resetting
    // cumulative leak detection and dropping a partially suppressed leaked tag.
    const inLeak = Boolean(activeCloseRe);
    const next = createLeakedXmlStreamFilter({
      buffer: inLeak ? '' : buffer,
      eatNextNewline: inLeak ? false : eatNextNewline,
      fenceChar,
      fenceLen,
      atLineStart,
    });
    buffer = '';
    headerParts = null;
    headerLength = 0;
    activeCloseRe = null;
    activeCloseLen = 0;
    return next;
  }

  return {
    push,
    flush,
    rotate,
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
  const pendingSessionCloses = new Map();
  const sessions = new Map();
  const seenPlanDigests = new Map();
  const activePrompts = new Map(); // sessionId -> promptState
  const discardedResponseKeys = new Set(); // late responses after supersede/cleanup
  const guestWorkspace = Boolean(options.guestWorkspace);
  const hostToolsOnly = Boolean(options.hostToolsOnly);
  const remoteWorkspace = options.remoteWorkspace && typeof options.remoteWorkspace === 'object'
    ? options.remoteWorkspace
    : null;
  const supportsRemoteSystemInstructions = Boolean(
    remoteWorkspace && !guestWorkspace && !hostToolsOnly &&
    typeof remoteWorkspace.writeAgentConfig === 'function',
  );
  const remoteAgentName = guestWorkspace ? GUEST_AGENT_NAME : REMOTE_AGENT_NAME;
  const workspaceKind = guestWorkspace ? 'guest' : (hostToolsOnly ? 'host-tools-only' : 'remote');
  const workspaceLabel = guestWorkspace ? 'Guest' : (hostToolsOnly ? 'Host-tools-only' : 'Remote');
  const shellType = typeof options.shellType === 'string' && options.shellType.trim()
    ? options.shellType.trim()
    : detectDefaultShellType();
  const onRemoteViolation = typeof options.onRemoteViolation === 'function' ? options.onRemoteViolation : null;
  const allowedRemoteMcpServers = new Set();
  const hostToolsToolCalls = new Map();
  let boundHostStorageDirectory = null;
  let hostToolsMcpServerName = null;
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
  const proxyEnv = options.proxyEnv && typeof options.proxyEnv === 'object' ? options.proxyEnv : process.env;
  const restoreAliasTitle = typeof options.restoreTitle === 'function' ? options.restoreTitle : null;
  const onSessionClose = typeof options.onSessionClose === 'function' ? options.onSessionClose : null;
  const onBuiltinToolsDiscovered = typeof options.onBuiltinToolsDiscovered === 'function' ? options.onBuiltinToolsDiscovered : null;
  const onAuthRequired = typeof options.onAuthRequired === 'function' ? options.onAuthRequired : null;
  const fallbackModels = Array.isArray(options.fallbackModels) ? options.fallbackModels : null;
  const defaultModelId = typeof options.defaultModelId === 'string' && options.defaultModelId.trim()
    ? options.defaultModelId.trim()
    : null;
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

  function noteHostToolsToolCall(toolObj) {
    const callId = asNonEmptyString(asRecord(toolObj).toolCallId);
    const identity = extractHostToolsToolIdentity(toolObj);
    if (!callId || !identity) return identity;
    hostToolsToolCalls.set(callId, identity);
    while (hostToolsToolCalls.size > 2000) {
      const oldest = hostToolsToolCalls.keys().next().value;
      if (oldest === undefined) break;
      hostToolsToolCalls.delete(oldest);
    }
    return identity;
  }

  const earlyConfigOptions = new Map();
  let modeDefaultIsVibe = false;
  let supportsKiroCompact = Boolean(options.supportsKiroCompact);
  let supportsKiroSteering = Boolean(options.supportsKiroSteering);
  let clientOfferedContextSnapshotV1 = false;
  let contextSnapshotAdvertised = false;
  let deferredSessionOpen = null;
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
        lastCumulativeOutputTokens: null,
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

  function discardResponseKey(key) {
    if (!key) return;
    discardedResponseKeys.add(key);
    while (discardedResponseKeys.size > 256) {
      const oldest = discardedResponseKeys.values().next().value;
      if (oldest === undefined) break;
      discardedResponseKeys.delete(oldest);
    }
  }

  function discardPendingPromptRequests(promptState) {
    if (!promptState || !promptState.pendingRequestKeys) return;
    for (const leftoverKey of promptState.pendingRequestKeys) {
      discardResponseKey(leftoverKey);
    }
    promptState.pendingRequestKeys.clear();
  }

  function findActivePromptByRequestKey(key) {
    if (!key) return null;
    for (const promptState of activePrompts.values()) {
      if (key === promptState.currentRequestIdKey || (promptState.pendingRequestKeys && promptState.pendingRequestKeys.has(key))) {
        return promptState;
      }
    }
    return null;
  }

  function clientIdFromKey(key) {
    if (typeof key !== 'string') return key;
    if (key.startsWith('n:')) {
      const n = Number(key.slice(2));
      return Number.isFinite(n) ? n : key.slice(2);
    }
    return key.startsWith('s:') ? key.slice(2) : key;
  }

  function settleSessionRequestError(key) {
    return {
      jsonrpc: '2.0',
      id: clientIdFromKey(key),
      error: { code: -32603, message: 'Session closed.' },
    };
  }

  function cleanupSession(sessionId) {
    const settled = [];
    if (!sessionId) return settled;
    const promptState = activePrompts.get(sessionId);
    if (promptState) {
      clearPromptRetryTimer(promptState);
      discardPendingPromptRequests(promptState);
      activePrompts.delete(sessionId);
      settled.push({
        jsonrpc: '2.0',
        id: promptState.clientId,
        result: { stopReason: 'cancelled' },
      });
    }
    if (deferredSessionOpen && deferredSessionOpen.sessionId === sessionId) {
      if (deferredSessionOpen.timer) clearTimeout(deferredSessionOpen.timer);
      if (deferredSessionOpen.response && deferredSessionOpen.response.id !== undefined) {
        settled.push({
          jsonrpc: '2.0',
          id: deferredSessionOpen.response.id,
          error: { code: -32603, message: 'Session closed.' },
        });
      }
      deferredSessionOpen = null;
    }
    for (const [key, reqInfo] of pendingSessionOpens) {
      if (reqInfo && reqInfo.requestedSessionId === sessionId) {
        discardResponseKey(key);
        pendingSessionOpens.delete(key);
        settled.push(settleSessionRequestError(key));
      }
    }
    for (const [key, reqInfo] of pendingSetModels) {
      if (reqInfo && reqInfo.sessionId === sessionId) {
        discardResponseKey(key);
        pendingSetModels.delete(key);
        settled.push(settleSessionRequestError(key));
      }
    }
    for (const [key, reqInfo] of pendingSetConfigs) {
      if (reqInfo && reqInfo.sessionId === sessionId) {
        discardResponseKey(key);
        pendingSetConfigs.delete(key);
        settled.push(settleSessionRequestError(key));
      }
    }
    for (const [key, reqInfo] of pendingCompacts) {
      if (reqInfo && reqInfo.sessionId === sessionId) {
        discardResponseKey(key);
        pendingCompacts.delete(key);
        settled.push({
          jsonrpc: '2.0',
          id: reqInfo.clientId,
          result: { stopReason: 'cancelled' },
        });
      }
    }
    for (const [key, reqInfo] of pendingRemoteModeLocks) {
      if (reqInfo && reqInfo.sessionId === sessionId) {
        if (reqInfo.timer) clearTimeout(reqInfo.timer);
        discardResponseKey(key);
        pendingRemoteModeLocks.delete(key);
        if (reqInfo.originalResponse && reqInfo.originalResponse.id !== undefined) {
          settled.push({
            jsonrpc: '2.0',
            id: reqInfo.originalResponse.id,
            error: { code: -32603, message: 'Session closed.' },
          });
        }
      }
    }
    sessions.delete(sessionId);
    seenPlanDigests.delete(sessionId);
    earlyConfigOptions.delete(sessionId);
    if (onSessionClose) {
      try { onSessionClose(sessionId); } catch { /* ignore */ }
    }
    return settled;
  }

  function enrichAndNotify(msg, context = {}) {
    const enriched = enrichErrorIfNeeded(msg, { proxyEnv, ...context });
    const kind = asRecord(asRecord(asRecord(asRecord(enriched && enriched.error).data)._meta).cindy).kind;
    if (kind === 'auth-required' && onAuthRequired) {
      try { onAuthRequired(); } catch { /* ignore */ }
    }
    return enriched;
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
    const promptForTurn = activePrompts.get(sessionId) || null;
    const inActiveTurn = Boolean(promptForTurn);
    const forceForTurn = inActiveTurn && !promptForTurn.emittedUsageUpdate;
    if (typeof usageNotif.__cumulativeOutputTokens === 'number') {
      sessionState.lastCumulativeOutputTokens = usageNotif.__cumulativeOutputTokens;
    }
    const usageCindyMeta = asRecord(asRecord(usageNotif.params.update._meta).cindy);
    const isCompacted = Boolean(compacted || usageCindyMeta.compacted);
    if (isCompacted) {
      sessionState.sawUsageDuringCompact = true;
    }
    const hasRequestUsage = Boolean(usageCindyMeta.requestUsage);
    const changed = isCompacted || hasRequestUsage || forceForTurn || !prev || prev.used !== nextUsed || prev.size !== nextSize;
    sessionState.lastUsage = { used: nextUsed, size: nextSize };
    if (changed) {
      if (inActiveTurn) promptForTurn.emittedUsageUpdate = true;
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
    if (msg.method === '_kiro.dev/commands/available' && msg.params) {
      if (onBuiltinToolsDiscovered && Array.isArray(msg.params.tools)) {
        const builtinNames = msg.params.tools
          .filter((tool) => tool && (tool.source === 'built-in' || tool.source === 'builtin') && typeof tool.name === 'string')
          .map((tool) => tool.name);
        if (builtinNames.length > 0) {
          try { onBuiltinToolsDiscovered(builtinNames); } catch { /* ignore */ }
        }
      }
      if (!Array.isArray(msg.params.commands)) return [msg];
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
    if (msg.method === '_kiro/tools/didChange' && msg.params) {
      if (onBuiltinToolsDiscovered && Array.isArray(msg.params.tools)) {
        const builtinNames = msg.params.tools
          .filter((tool) => tool && (tool.source === 'built-in' || tool.source === 'builtin') && typeof tool.name === 'string')
          .map((tool) => tool.name);
        if (builtinNames.length > 0) {
          try { onBuiltinToolsDiscovered(builtinNames); } catch { /* ignore */ }
        }
      }
      if (remoteWorkspace) {
        const sid = asNonEmptyString(msg.params.sessionId);
        const st = sid ? sessions.get(sid) : null;
        if (st && st.remoteLocked && Array.isArray(msg.params.tags)) {
          const builtinTag = msg.params.tags.find((t) => t && t.source === 'builtin');
          if (builtinTag) {
            const reason = `[kiro-acp] ${workspaceLabel} workspace violation: built-in tool tag "${builtinTag.tag}" remained enabled after isolation.`;
            if (logStderr) logStderr(reason);
            if (onRemoteViolation) onRemoteViolation(reason);
            return [];
          }
        }
      }
      return [msg];
    }
    if (msg.method === 'session/request_permission' && msg.params) {
      const toolCall = asRecord(msg.params.toolCall);
      const permissionToolCall = {
        ...toolCall,
        ...(msg.params._meta || toolCall._meta ? { _meta: msg.params._meta || toolCall._meta } : {}),
      };
      if (remoteWorkspace) {
        const permissionCallId = asNonEmptyString(toolCall.toolCallId);
        let allowed = hostToolsOnly
          ? isAllowedHostToolsOnlyToolCall(permissionToolCall, allowedRemoteMcpServers)
          : isAllowedRemoteToolCall(permissionToolCall, allowedRemoteMcpServers, { guest: guestWorkspace });
        if (
          !allowed && hostToolsOnly && permissionCallId
          && hostToolsToolCalls.has(permissionCallId)
          && !hasHostToolsToolIdentity(permissionToolCall)
        ) {
          allowed = true;
        }
        if (!allowed) {
          const reason = `[kiro-acp] ${workspaceLabel} workspace violation: blocked non-MCP permission request for "${toolCall.title || 'unknown'}".`;
          if (logStderr) logStderr(reason);
          if (onRemoteViolation) onRemoteViolation(reason);
          return [];
        }
        if (hostToolsOnly) {
          const identity = extractHostToolsToolIdentity(permissionToolCall);
          if (identity) noteHostToolsToolCall({ ...permissionToolCall, toolCallId: permissionCallId });
        }
      }
      const permSid = asNonEmptyString(msg.params.sessionId);
      const promptForPermission = permSid
        ? activePrompts.get(permSid)
        : (activePrompts.size === 1 ? activePrompts.values().next().value : null);
      if (promptForPermission && msg.id !== undefined && msg.id !== null) {
        const tcId = asNonEmptyString(toolCall.toolCallId);
        promptForPermission.pendingPermissions.set(idKey(msg.id), tcId);
        if (tcId) {
          const prev = promptForPermission.toolCallStates.get(tcId) || 'not_executed';
          promptForPermission.toolCallStates.set(tcId, mergeToolExecutionState(prev, 'not_executed'));
        }
      }
      if (remoteWorkspace) {
        const restored = hostToolsOnly
          ? formatHostToolsOnlyToolCall(permissionToolCall, allowedRemoteMcpServers, hostToolsToolCalls, { allowKnownFallback: true })
          : restoreRemoteToolFields(toolCall, restoreAliasTitle);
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
      const kiroInfo = asRecord(asRecord(update._meta).kiro);
      if (kiroInfo.modelFallback && typeof kiroInfo.modelFallback === 'object') {
        const fb = asRecord(kiroInfo.modelFallback);
        const fromModel = asNonEmptyString(fb.fromModel || fb.requestedModel || fb.from);
        const toModel = asNonEmptyString(fb.toModel || fb.actualModel || fb.to);
        if (toModel) sessionState.currentModelId = toModel;
        if (logStderr) {
          const reason = asNonEmptyString(fb.reason);
          logStderr(`[kiro-acp] model fallback in session ${sessionId}: ${fromModel || 'requested'} -> ${toModel || 'fallback'}${reason ? ` (${reason})` : ''}`);
        }
      }
      const compacted = Boolean(sessionState && sessionState.compacting);
      const size = resolveSessionContextWindow(sessionId);
      const usageNotif = buildUsageUpdateFromKiroContextInfo(sessionId, update, size, compacted, sessionState.lastCumulativeOutputTokens);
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
    const promptForChunk = sessionId
      ? activePrompts.get(sessionId)
      : (activePrompts.size === 1 ? activePrompts.values().next().value : null);
    if (
      update.sessionUpdate === 'agent_message_chunk' &&
      update.content &&
      update.content.type === 'text' &&
      typeof update.content.text === 'string' &&
      promptForChunk
    ) {
      const filteredText = promptForChunk.streamFilter.push(update.content.text);
      if (promptForChunk.streamFilter.hasDetectedLeak()) {
        promptForChunk.sawLeakedToolXml = true;
      }
      if (filteredText.length === 0) {
        return [];
      }
      promptForChunk.hadVisibleOutput = true;
      if (promptForChunk.visibleTextSample.length < MAX_VISIBLE_SAMPLE_CHARS) {
        promptForChunk.visibleTextSample += filteredText.slice(0, MAX_VISIBLE_SAMPLE_CHARS - promptForChunk.visibleTextSample.length);
      }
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
      const promptForTool = sessionId
        ? activePrompts.get(sessionId)
        : (activePrompts.size === 1 ? activePrompts.values().next().value : null);
      if (promptForTool) {
        promptForTool.hadToolCall = true;
        recordToolExecutionUpdate(promptForTool, update.toolCallId, update.status);
      }
      if (remoteWorkspace) {
        if (hostToolsOnly) {
          const callId = asNonEmptyString(update.toolCallId);
          const hasIdentity = hasHostToolsToolIdentity(update);
          const mustValidate = update.sessionUpdate === 'tool_call'
            || hasIdentity
            || !callId
            || !hostToolsToolCalls.has(callId);
          if (mustValidate) {
            if (!isAllowedHostToolsOnlyToolCall(update, allowedRemoteMcpServers)) {
              const reason = `[kiro-acp] ${workspaceLabel} workspace violation: blocked non-MCP ${update.sessionUpdate} "${update.title || 'unknown'}".`;
              if (logStderr) logStderr(reason);
              if (onRemoteViolation) onRemoteViolation(reason);
              return [];
            }
            const identity = noteHostToolsToolCall(update);
            if (!identity) {
              const reason = `[kiro-acp] ${workspaceLabel} workspace violation: blocked ${update.sessionUpdate} without a resolvable MCP tool identity.`;
              if (logStderr) logStderr(reason);
              if (onRemoteViolation) onRemoteViolation(reason);
              return [];
            }
          }
          const formatted = formatHostToolsOnlyToolCall(
            update, allowedRemoteMcpServers, hostToolsToolCalls, { allowKnownFallback: true },
          );
          if (formatted !== update) {
            return [{
              ...msg,
              params: {
                ...msg.params,
                update: formatted,
              },
            }];
          }
        } else {
          if (update.sessionUpdate === 'tool_call' && !isAllowedRemoteToolCall(update, allowedRemoteMcpServers, { guest: guestWorkspace })) {
            const reason = `[kiro-acp] ${workspaceLabel} workspace violation: blocked non-MCP tool_call "${update.title || 'unknown'}".`;
            if (logStderr) logStderr(reason);
            if (onRemoteViolation) onRemoteViolation(reason);
            return [];
          }
          const restored = restoreRemoteToolFields(update, restoreAliasTitle);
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
      } else if (sessionId) {
        const planNotif = extractPlanUpdateFromTodoToolCall(sessionId, update);
        if (planNotif) {
          const digest = JSON.stringify(planNotif.params.update.entries);
          if (seenPlanDigests.get(sessionId) !== digest) {
            seenPlanDigests.set(sessionId, digest);
            if (seenPlanDigests.size > MAX_TRACKED_SESSIONS) {
              const oldestKey = seenPlanDigests.keys().next().value;
              if (oldestKey !== undefined) seenPlanDigests.delete(oldestKey);
            }
            return [msg, planNotif];
          }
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
    const response = applySessionResultCindyMeta({
      ...held.response,
      result: {
        ...asRecord(held.response.result),
        configOptions: normalizedOptions,
      },
    }, {
      contextSnapshotId: held.contextSnapshotId || null,
      hostToolsOnlyAck: Boolean(held.hostToolsOnlyAck),
    });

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
    const rawOptions = asRecord(held.response.result).configOptions;
    const hasModeOption = Array.isArray(rawOptions) && rawOptions.some(
      (o) => o && o.type === 'select' && (o.category === 'mode' || o.id === 'mode'),
    );
    const fallbackOpt = hasModeOption ? buildFallbackModelConfigOption(fallbackModels, defaultModelId) : null;
    if (fallbackOpt) {
      const mergedOptions = Array.isArray(rawOptions)
        ? [...rawOptions.filter((o) => !(o && (o.category === 'model' || o.id === 'model'))), fallbackOpt]
        : [fallbackOpt];
      if (logStderr) {
        logStderr(`[kiro-acp] model catalog timed out for ${held.sessionId}; synthesizing fallback model configOption from cached catalog`);
      }
      for (const outMsg of flushDeferredSessionOpen(mergedOptions)) {
        emit(outMsg);
      }
      return;
    }
    deferredSessionOpen = null;
    if (held.timer) clearTimeout(held.timer);
    emit(enrichAndNotify({
      jsonrpc: '2.0',
      id: held.response.id,
      error: {
        code: -32001,
        message: 'Kiro returned no model catalog for this session',
      },
    }, { method: held.method || 'session/new' }));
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

    if (hasId && !method) {
      const responseKey = idKey(msg.id);
      for (const activePrompt of activePrompts.values()) {
        if (!activePrompt.pendingPermissions.has(responseKey)) continue;
        const tcId = activePrompt.pendingPermissions.get(responseKey);
        activePrompt.pendingPermissions.delete(responseKey);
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

    if (hostToolsOnly && typeof method === 'string' && HOST_TOOLS_BLOCKED_HISTORY_METHODS.has(method)) {
      if (hasId) {
        return {
          respond: [{
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: -32601,
              message: 'Host-tools-only workspaces disable session listing, forking, and deleting.',
            },
          }],
        };
      }
      return {};
    }

    if (hasId && method === 'initialize') {
      const initCindyMeta = asRecord(asRecord(asRecord(msg.params)._meta).cindy);
      const offeredSnapshot = asRecord(initCindyMeta.contextSnapshot);
      clientOfferedContextSnapshotV1 = offeredSnapshot.version === 1;
      contextSnapshotAdvertised = false;
      pendingInitializeIds.add(idKey(msg.id));
      return { forward: msg };
    }

    if (method === 'session/close' || method === 'session/delete') {
      const sid = asNonEmptyString(asRecord(msg.params).sessionId);
      if (hasId) {
        pendingSessionCloses.set(idKey(msg.id), { sessionId: sid, method });
        return { forward: msg };
      }
      const settled = sid ? cleanupSession(sid) : [];
      return { forward: msg, ...(settled.length > 0 ? { respond: settled } : {}) };
    }

    if (method === 'session/cancel') {
      const params = asRecord(msg.params);
      const sessionId = asNonEmptyString(params.sessionId);
      const targets = sessionId
        ? (activePrompts.has(sessionId) ? [activePrompts.get(sessionId)] : [])
        : Array.from(activePrompts.values());
      for (const activePrompt of targets) {
        activePrompt.cancelled = true;
        if (activePrompt.retryTimer) {
          // Cancel happened during retry backoff: stop timer and immediately settle
          // Cindy's pending session/prompt with cancelled stopReason.
          clearPromptRetryTimer(activePrompt);
          const clientId = activePrompt.clientId;
          discardPendingPromptRequests(activePrompt);
          activePrompts.delete(activePrompt.sessionId);
          emit({ jsonrpc: '2.0', id: clientId, result: { stopReason: 'cancelled' } });
        }
      }
      return { forward: msg };
    }

    if (hasId && method === '_session/steering') {
      const params = asRecord(msg.params);
      const sessionId = asNonEmptyString(params.sessionId);
      const promptBlocks = Array.isArray(params.prompt)
        ? params.prompt
        : (Array.isArray(params.content) ? params.content : null);
      const promptState = sessionId ? activePrompts.get(sessionId) : null;
      if (!supportsKiroSteering || !promptState || promptState.cancelled) {
        emit({
          jsonrpc: '2.0',
          id: msg.id,
          result: { outcome: 'promptRequired', reason: 'noRunningTurn' },
        });
        return { forward: null };
      }
      if (!promptBlocks || promptBlocks.length === 0) {
        emit({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32602, message: 'Steering request requires a non-empty prompt array.' },
        });
        return { forward: null };
      }
      clearPromptRetryTimer(promptState);
      const steerId = `kiro-acp-steer-${++internalPromptSeq}`;
      const steerKey = idKey(steerId);
      const steerParams = {
        sessionId,
        prompt: promptBlocks,
      };
      promptState.pendingRequestKeys.add(steerKey);
      promptState.latestRequestId = steerId;
      promptState.latestRequestIdKey = steerKey;
      promptState.currentRequestId = steerId;
      promptState.currentRequestIdKey = steerKey;
      promptState.latestRequestParams = steerParams;
      promptState.sawLeakedToolXml = false;
      promptState.streamFilter = promptState.streamFilter.rotate();
      emit({
        jsonrpc: '2.0',
        id: msg.id,
        result: { outcome: 'injected' },
      });
      return {
        forward: {
          jsonrpc: '2.0',
          id: steerId,
          method: 'session/prompt',
          params: steerParams,
        },
      };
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
        const initialKey = idKey(msg.id);
        const prevPrompt = activePrompts.get(sessionId);
        if (prevPrompt) {
          clearPromptRetryTimer(prevPrompt);
          discardPendingPromptRequests(prevPrompt);
          activePrompts.delete(sessionId);
        }
        activePrompts.set(sessionId, {
          clientId: msg.id,
          currentRequestId: msg.id,
          currentRequestIdKey: initialKey,
          latestRequestId: msg.id,
          latestRequestIdKey: initialKey,
          pendingRequestKeys: new Set([initialKey]),
          sessionId,
          latestRequestParams: params,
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
          visibleTextSample: '',
        });
      }
      return { forward: msg };
    }

    if (method === 'session/new' || method === 'session/load' || method === 'session/resume') {
      if ((guestWorkspace || hostToolsOnly) && !hasId) {
        return {};
      }
    }

    if (hasId && (method === 'session/new' || method === 'session/load' || method === 'session/resume')) {
      const params = asRecord(msg.params);
      const cindyMeta = asRecord(asRecord(params._meta).cindy);
      if (hostToolsOnly) {
        if (!remoteWorkspace) {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: 'Host-tools-only mode requires an isolated remote workspace sandbox.' },
          });
          return { forward: null };
        }
        const historyContinuation = method === 'session/load' || method === 'session/resume';
        const requestedSessionId = asNonEmptyString(params.sessionId);
        if (historyContinuation && !requestedSessionId) {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: 'Host-tools-only session/load and session/resume require a valid sessionId.' },
          });
          return { forward: null };
        }
        if (cindyMeta.hostToolsOnly !== true) {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: 'Host-tools-only session requires _meta.cindy.hostToolsOnly: true.' },
          });
          return { forward: null };
        }
        const storageDirRaw = typeof cindyMeta.storageDirectory === 'string' ? cindyMeta.storageDirectory.trim() : '';
        if (!storageDirRaw) {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: 'Host-tools-only session requires _meta.cindy.storageDirectory.' },
          });
          return { forward: null };
        }
        if (
          storageDirRaw.length > 1024
          || /[\u0000-\u001f\u007f]/.test(storageDirRaw)
          || !path.isAbsolute(storageDirRaw)
        ) {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: 'Invalid host-tools-only storageDirectory: expected an absolute path without control characters.' },
          });
          return { forward: null };
        }
        if (params.systemPrompt !== undefined) {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: 'systemPrompt is not supported in this workspace.' },
          });
          return { forward: null };
        }
        const checked = sanitizeHostToolsMcpServers(params.mcpServers);
        if (!checked.ok) {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: checked.error },
          });
          return { forward: null };
        }
        const serverName = checked.names[0];
        if (hostToolsMcpServerName && hostToolsMcpServerName !== serverName) {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: 'Host-tools-only process is already bound to a different MCP server.' },
          });
          return { forward: null };
        }
        if (typeof remoteWorkspace.bindStorageDirectory !== 'function') {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: 'Host-tools-only storage isolation handler is unavailable.' },
          });
          return { forward: null };
        }
        const bound = remoteWorkspace.bindStorageDirectory(storageDirRaw);
        if (!bound || bound.ok !== true || typeof bound.workspaceDir !== 'string' || !bound.workspaceDir) {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: -32602,
              message: `Invalid host-tools-only storageDirectory: ${(bound && bound.error) || 'binding failed'}`,
            },
          });
          return { forward: null };
        }
        const resolvedStorageDir = typeof bound.resolvedStorageDir === 'string' && bound.resolvedStorageDir
          ? bound.resolvedStorageDir
          : storageDirRaw;
        if (boundHostStorageDirectory && boundHostStorageDirectory !== resolvedStorageDir) {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32602, message: 'Host-tools-only process is already bound to a different storageDirectory.' },
          });
          return { forward: null };
        }
        if (historyContinuation) {
          if (typeof remoteWorkspace.hasStoredSession !== 'function') {
            emit({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: -32603, message: 'Host-tools-only session validation handler is unavailable.' },
            });
            return { forward: null };
          }
          if (!remoteWorkspace.hasStoredSession(requestedSessionId)) {
            emit({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: -32602, message: 'Refusing to resume a session outside the host-tools-only storageDirectory.' },
            });
            return { forward: null };
          }
        }
        boundHostStorageDirectory = resolvedStorageDir;
        if (typeof remoteWorkspace.writeAgentConfig !== 'function') {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: 'Host-tools-only workspace agent configuration is unavailable.' },
          });
          return { forward: null };
        }
        try {
          remoteWorkspace.writeAgentConfig(checked.names);
        } catch (error) {
          emit({
            jsonrpc: '2.0',
            id: msg.id,
            error: {
              code: -32602,
              message: `Host-tools-only workspace agent could not be prepared: ${error && error.message ? error.message : 'unknown error'}`,
            },
          });
          return { forward: null };
        }
        hostToolsMcpServerName = serverName;
        allowedRemoteMcpServers.clear();
        allowedRemoteMcpServers.add(serverName);
        pendingSessionOpens.set(idKey(msg.id), {
          method,
          requestedSessionId: historyContinuation ? requestedSessionId : null,
          contextSnapshotId: null,
          hostToolsOnlyAck: true,
        });
        const stripped = stripCindySessionMeta(params, {
          stripContextSnapshot: true,
          stripHostToolsOnly: true,
        });
        const cleanParams = {
          ...stripped,
          ...(historyContinuation ? { sessionId: requestedSessionId } : {}),
          cwd: bound.workspaceDir,
          mcpServers: checked.servers,
        };
        delete cleanParams.systemPrompt;
        delete cleanParams.additionalDirectories;
        return {
          forward: {
            ...msg,
            params: cleanParams,
          },
        };
      }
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
        // Guest workspaces keep existing fail-closed stripping for both host systemPrompt and snapshots.
        delete nextParams.systemPrompt;
        const cleanParams = stripCindySessionMeta(nextParams, { stripContextSnapshot: true });
        if (remoteWorkspace) {
          if (typeof remoteWorkspace.writeAgentConfig === 'function') {
            remoteWorkspace.writeAgentConfig(checked.names);
          }
          cleanParams.cwd = remoteWorkspace.dir;
        }
        return {
          forward: {
            ...msg,
            params: cleanParams,
          },
        };
      }

      let contextSnapshotId = null;
      let contextSnapshotText = null;
      let systemPromptText = null;
      if (supportsRemoteSystemInstructions) {
        if (contextSnapshotAdvertised && cindyMeta.contextSnapshot !== undefined) {
          const snap = parseClientContextSnapshot(cindyMeta.contextSnapshot, MAX_CONTEXT_SNAPSHOT_BYTES);
          if (snap.status === 'ok' && typeof remoteWorkspace.writeAgentConfig === 'function') {
            contextSnapshotId = snap.snapshotId;
            contextSnapshotText = snap.text;
          }
        }
        if (!contextSnapshotText && params.systemPrompt !== undefined) {
          const parsed = parseClientSystemPrompt(params.systemPrompt);
          if (!parsed.ok) {
            emit({
              jsonrpc: '2.0',
              id: msg.id,
              error: { code: -32602, message: parsed.message },
            });
            return { forward: null };
          }
          if (parsed.text) {
            if (typeof remoteWorkspace.writeAgentConfig !== 'function') {
              emit({
                jsonrpc: '2.0',
                id: msg.id,
                error: { code: -32602, message: 'systemPrompt cannot be installed in this workspace.' },
              });
              return { forward: null };
            }
            systemPromptText = parsed.text;
          }
        }
      } else if (params.systemPrompt !== undefined) {
        emit({
          jsonrpc: '2.0',
          id: msg.id,
          error: { code: -32602, message: 'systemPrompt is not supported in this workspace.' },
        });
        return { forward: null };
      }

      if (remoteWorkspace) {
        allowedRemoteMcpServers.clear();
        const servers = Array.isArray(params.mcpServers) ? params.mcpServers : [];
        for (const srv of servers) {
          if (srv && typeof srv.name === 'string' && srv.name.trim()) {
            allowedRemoteMcpServers.add(srv.name.trim());
          }
        }
        const appendixText = contextSnapshotText || systemPromptText;
        if (typeof remoteWorkspace.writeAgentConfig === 'function') {
          try {
            remoteWorkspace.writeAgentConfig(Array.from(allowedRemoteMcpServers), appendixText);
          } catch (error) {
            if (!appendixText) throw error;
            if (systemPromptText && !contextSnapshotText) {
              emit({
                jsonrpc: '2.0',
                id: msg.id,
                error: { code: -32602, message: 'systemPrompt could not be installed in this workspace.' },
              });
              return { forward: null };
            }
            contextSnapshotId = null;
            contextSnapshotText = null;
            systemPromptText = null;
          }
        }
        pendingSessionOpens.set(idKey(msg.id), {
          method,
          requestedSessionId: asNonEmptyString(params.sessionId),
          contextSnapshotId,
        });
        const stripped = stripCindySessionMeta(params, { stripContextSnapshot: true });
        const cleanParams = { ...stripped, cwd: remoteWorkspace.dir };
        delete cleanParams.systemPrompt;
        return {
          forward: {
            ...msg,
            params: cleanParams,
          },
        };
      }
      pendingSessionOpens.set(idKey(msg.id), {
        method,
        requestedSessionId: asNonEmptyString(params.sessionId),
        contextSnapshotId,
      });
      // Local session: strip host-private snapshot meta and attach verified linked Git worktree common dirs.
      const worktreeDirs = resolveWorktreeGitDirs(params.cwd);
      const hasContextSnapshotField = Object.prototype.hasOwnProperty.call(cindyMeta, 'contextSnapshot');
      if (worktreeDirs.length > 0 || hasContextSnapshotField) {
        const cleanParams = stripCindySessionMeta({ ...params }, { stripContextSnapshot: true });
        if (worktreeDirs.length > 0) {
          const existing = Array.isArray(cleanParams.additionalDirectories) ? cleanParams.additionalDirectories : [];
          const merged = existing.slice();
          for (const d of worktreeDirs) {
            if (!merged.includes(d)) merged.push(d);
          }
          cleanParams.additionalDirectories = merged;
        }
        return {
          forward: {
            ...msg,
            params: cleanParams,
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
    discardPendingPromptRequests(promptState);
    if (activePrompts.get(promptState.sessionId) === promptState) {
      activePrompts.delete(promptState.sessionId);
    }

    let enriched = enrichAndNotify({ ...msg, id: originalClientId }, {
      method: 'session/prompt',
      currentModelId: sessions.get(promptState.sessionId)?.currentModelId || null,
    });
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

    // Auto-answer Kiro v3 server-to-client `_kiro/terminal/shell_type` requests
    // directly so Cindy never sees an unknown extension method and v3 session/new never stalls.
    if (msg.method === '_kiro/terminal/shell_type' && msg.id !== undefined && msg.id !== null) {
      return {
        toClient: [],
        toAgent: [{
          jsonrpc: '2.0',
          id: msg.id,
          result: { shellType },
        }],
      };
    }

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
    if (key && discardedResponseKeys.has(key)) {
      discardedResponseKeys.delete(key);
      return { toClient: [], toAgent: [] };
    }

    if (key && pendingInitializeIds.has(key)) {
      pendingInitializeIds.delete(key);
      const kiroCaps = asRecord(asRecord(asRecord(asRecord(msg.result).agentCapabilities)._meta).kiro);
      const hasV3Extensions = Array.isArray(kiroCaps.extensionMethods) && kiroCaps.extensionMethods.length > 0;
      if (Array.isArray(kiroCaps.extensionMethods) && kiroCaps.extensionMethods.includes('_kiro/session/compact')) {
        supportsKiroCompact = true;
      }
      // Kiro CLI v3+ advertises extension methods and supports mid-turn concurrent steering prompts.
      if (hasV3Extensions) {
        supportsKiroSteering = true;
      }
      if (msg.error) {
        contextSnapshotAdvertised = false;
        return { toClient: [enrichAndNotify(msg, { method: 'initialize' })], toAgent: [] };
      }
      if (msg.result && typeof msg.result === 'object') {
        const agentCaps = asRecord(msg.result.agentCapabilities);
        const sessCaps = asRecord(agentCaps.sessionCapabilities);
        const topMeta = asRecord(msg.result._meta);
        const topCindyMeta = asRecord(topMeta.cindy);
        const advertiseContextSnapshot = Boolean(supportsRemoteSystemInstructions && clientOfferedContextSnapshotV1);
        contextSnapshotAdvertised = advertiseContextSnapshot;
        const nextMeta = {
          ...topMeta,
          ...(supportsKiroSteering ? { steering: { supported: true } } : {}),
          ...(advertiseContextSnapshot
            ? {
                cindy: {
                  ...topCindyMeta,
                  contextSnapshot: {
                    version: 1,
                    maxUtf8Bytes: MAX_CONTEXT_SNAPSHOT_BYTES,
                  },
                },
              }
            : {}),
        };
        const hasNextMeta = Object.keys(nextMeta).length > 0;
        const nextResult = {
          ...msg.result,
          ...(supportsRemoteSystemInstructions
            ? {
                agentCapabilities: {
                  ...agentCaps,
                  sessionCapabilities: {
                    ...sessCaps,
                    systemPrompt: {},
                  },
                },
              }
            : {}),
          ...(hasNextMeta ? { _meta: nextMeta } : {}),
        };
        return { toClient: [{ ...msg, result: nextResult }], toAgent: [] };
      }
      contextSnapshotAdvertised = false;
      return { toClient: [msg], toAgent: [] };
    }

    if (key && pendingSessionCloses.has(key)) {
      const reqInfo = pendingSessionCloses.get(key);
      pendingSessionCloses.delete(key);
      if (msg.error) {
        return { toClient: [enrichAndNotify(msg, { method: reqInfo.method })], toAgent: [] };
      }
      const settled = reqInfo.sessionId ? cleanupSession(reqInfo.sessionId) : [];
      return { toClient: [...settled, msg], toAgent: [] };
    }

    if (key && pendingRemoteModeLocks.has(key)) {
      const reqInfo = pendingRemoteModeLocks.get(key);
      pendingRemoteModeLocks.delete(key);
      if (msg.error) {
        const errMsg = `Failed to activate isolated ${workspaceKind} workspace agent (${remoteAgentName}): ${msg.error.message || 'unknown error'}`;
        if (logStderr) logStderr(`[kiro-acp] ${errMsg}`);
        return {
          toClient: [enrichAndNotify({
            jsonrpc: '2.0',
            id: reqInfo.originalResponse.id,
            error: { code: -32603, message: errMsg },
          }, { method: reqInfo.method || 'session/new' })],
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
          method: reqInfo.method || 'session/new',
          contextSnapshotId: reqInfo.contextSnapshotId || null,
          hostToolsOnlyAck: Boolean(reqInfo.hostToolsOnlyAck),
          response: mergedOriginal,
          buffered: Array.isArray(reqInfo.buffered) ? [...reqInfo.buffered] : [],
          timer,
        };
        return { toClient: [], toAgent: [] };
      }
      const normalizedOptions = applyOutboundConfigNormalization(rawOpts, reqInfo.sessionId);
      const toClient = [applySessionResultCindyMeta({
        ...reqInfo.originalResponse,
        result: {
          ...asRecord(reqInfo.originalResponse.result),
          configOptions: normalizedOptions,
        },
      }, {
        contextSnapshotId: reqInfo.contextSnapshotId || null,
        hostToolsOnlyAck: Boolean(reqInfo.hostToolsOnlyAck),
      })];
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
        return { toClient: [enrichAndNotify({ ...msg, id: reqInfo.clientId }, {
          method: 'session/prompt',
          currentModelId: sessions.get(reqInfo.sessionId)?.currentModelId || null,
        })], toAgent: [] };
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

    // Handle active session/prompt response (initial, steered, XML recovery, or transient retry).
    const matchedPromptState = key ? findActivePromptByRequestKey(key) : null;
    if (matchedPromptState) {
      const promptState = matchedPromptState;
      if (promptState.pendingRequestKeys) {
        promptState.pendingRequestKeys.delete(key);
        // Drop superseded turn responses when a mid-turn steering prompt is still in flight.
        if (key !== promptState.latestRequestIdKey && promptState.pendingRequestKeys.size > 0) {
          return { toClient: [], toAgent: [] };
        }
      }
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
          const retryKey = idKey(retryId);
          promptState.currentRequestId = retryId;
          promptState.currentRequestIdKey = retryKey;
          promptState.latestRequestId = retryId;
          promptState.latestRequestIdKey = retryKey;
          if (promptState.pendingRequestKeys) promptState.pendingRequestKeys.add(retryKey);
          promptState.sawLeakedToolXml = false;
          promptState.streamFilter = promptState.streamFilter.rotate();

          const retryParams = promptState.hadVisibleOutput
            ? {
                sessionId: promptState.sessionId,
                prompt: [{ type: 'text', text: CONTINUATION_RETRY_PROMPT_TEXT }],
              }
            : promptState.latestRequestParams;

          const retryMessage = {
            jsonrpc: '2.0',
            id: retryId,
            method: 'session/prompt',
            params: retryParams,
          };

          const configuredDelay = retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)];
          const baseDelayMs = typeof configuredDelay === 'number' ? configuredDelay : 1500;
          const delayMs = computeRetryDelayMs(baseDelayMs, msg.error);
          if (logStderr) {
            logStderr(
              `[kiro-acp] transient session/prompt error (code=${msg.error.code}): retry ${attempt}/${maxTransientRetries} in ${delayMs}ms`,
            );
          }

          if (sendAgentCallback && delayMs > 0) {
            promptState.retryTimer = setTimeout(() => {
              promptState.retryTimer = null;
              if (activePrompts.get(promptState.sessionId) !== promptState || promptState.cancelled) return;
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
        const recoveryKey = idKey(recoveryId);
        promptState.xmlRecoveryUsed = true;
        promptState.currentRequestId = recoveryId;
        promptState.currentRequestIdKey = recoveryKey;
        promptState.latestRequestId = recoveryId;
        promptState.latestRequestIdKey = recoveryKey;
        if (promptState.pendingRequestKeys) promptState.pendingRequestKeys.add(recoveryKey);
        const recoveryParams = {
          sessionId: promptState.sessionId,
          prompt: [{ type: 'text', text: RECOVERY_PROMPT_TEXT }],
        };
        promptState.latestRequestParams = recoveryParams;
        promptState.sawLeakedToolXml = false;
        promptState.streamFilter = promptState.streamFilter.rotate();

        return {
          toClient,
          toAgent: [{
            jsonrpc: '2.0',
            id: recoveryId,
            method: 'session/prompt',
            params: recoveryParams,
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
      const trailingText = trailing && trailing.params && trailing.params.update && trailing.params.update.content
        ? trailing.params.update.content.text
        : '';
      const fullVisibleSample = `${promptState.visibleTextSample || ''}${trailingText || ''}`;
      if (
        !wasCompactTurn &&
        !promptState.hadToolCall &&
        !promptState.xmlRecoveryUsed &&
        !promptState.cancelled &&
        (!stopReason || stopReason === 'end_turn')
      ) {
        const pseudoErr = detectPseudoSuccessError(fullVisibleSample, {
          method: 'session/prompt',
          currentModelId: sessionState ? sessionState.currentModelId : null,
          proxyEnv,
        });
        if (pseudoErr) {
          discardPendingPromptRequests(promptState);
          if (activePrompts.get(promptState.sessionId) === promptState) {
            activePrompts.delete(promptState.sessionId);
          }
          if (pseudoErr.cindyMeta.kind === 'auth-required' && onAuthRequired) {
            try { onAuthRequired(); } catch { /* ignore */ }
          }
          toClient.push({
            jsonrpc: '2.0',
            id: originalClientId,
            error: {
              code: -32603,
              message: pseudoErr.message,
              data: {
                _meta: {
                  cindy: pseudoErr.cindyMeta,
                },
              },
            },
          });
          return { toClient, toAgent: [] };
        }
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
      discardPendingPromptRequests(promptState);
      if (activePrompts.get(promptState.sessionId) === promptState) {
        activePrompts.delete(promptState.sessionId);
      }
      toClient.push({ ...msg, id: originalClientId });
      return { toClient, toAgent: [] };
    }

    if (key && pendingSessionOpens.has(key)) {
      const reqInfo = pendingSessionOpens.get(key);
      pendingSessionOpens.delete(key);

      if (msg.error) {
        return { toClient: [enrichAndNotify(msg, { method: reqInfo.method })], toAgent: [] };
      }

      let result = asRecord(msg.result);
      const returnedSessionId = asNonEmptyString(result.sessionId);
      const hostToolsResume = Boolean(reqInfo.hostToolsOnlyAck) &&
        (reqInfo.method === 'session/load' || reqInfo.method === 'session/resume') &&
        Boolean(reqInfo.requestedSessionId);
      if (hostToolsResume && returnedSessionId && returnedSessionId !== reqInfo.requestedSessionId) {
        return {
          toClient: [enrichAndNotify({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: 'Host-tools-only session response did not match the requested sessionId.' },
          }, { method: reqInfo.method })],
          toAgent: [],
        };
      }
      if (hostToolsResume && !returnedSessionId) {
        result = { ...result, sessionId: reqInfo.requestedSessionId };
      }
      const sessionId = asNonEmptyString(result.sessionId) || reqInfo.requestedSessionId;
      const early = sessionId ? earlyConfigOptions.get(sessionId) : undefined;
      if (sessionId) earlyConfigOptions.delete(sessionId);
      if (pendingSessionOpens.size === 0) earlyConfigOptions.clear();
      const hasNativeConfigOptions = Array.isArray(result.configOptions) && result.configOptions.length > 0;

      if (remoteWorkspace) {
        if (!sessionId || !hasNativeConfigOptions) {
          return {
            toClient: [enrichAndNotify({
              jsonrpc: '2.0',
              id: msg.id,
              error: {
                code: -32603,
                message: `${workspaceLabel} workspace requires Kiro CLI v3 with configOptions to disable built-in tools.`,
              },
            }, { method: reqInfo.method })],
            toAgent: [],
          };
        }
        const modeOpt = result.configOptions.find(
          (o) => o && o.type === 'select' && (o.category === 'mode' || o.id === 'mode') && Array.isArray(o.options),
        );
        const hasRemoteAgent = Boolean(modeOpt && modeOpt.options.some((o) => o && o.value === remoteAgentName));
        if (!hasRemoteAgent) {
          return {
            toClient: [enrichAndNotify({
              jsonrpc: '2.0',
              id: msg.id,
              error: {
                code: -32603,
                message: `Kiro CLI did not load the isolated "${remoteAgentName}" agent; refusing to run ${workspaceKind} workspace with built-in tools.`,
              },
            }, { method: reqInfo.method })],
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
          method: reqInfo.method,
          contextSnapshotId: reqInfo.contextSnapshotId || null,
          hostToolsOnlyAck: Boolean(reqInfo.hostToolsOnlyAck),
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
            method: reqInfo.method,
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
          method: reqInfo.method,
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
        return { toClient: [enrichAndNotify(msg, { method: 'session/set_config_option' })], toAgent: [] };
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
        return { toClient: [enrichAndNotify(msg, { method: 'session/set_config_option' })], toAgent: [] };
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
      return { toClient: [enrichAndNotify(msg)], toAgent: [] };
    }

    return { toClient: [msg], toAgent: [] };
  }

  function flushAll() {
    const out = flushDeferredSessionOpen(null);
    for (const [sessionId, promptState] of Array.from(activePrompts.entries())) {
      clearPromptRetryTimer(promptState);
      const trailing = buildTrailingFlushNotification(promptState);
      if (trailing) out.push(trailing);
      discardPendingPromptRequests(promptState);
      activePrompts.delete(sessionId);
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
  MAX_CONTEXT_SNAPSHOT_BYTES,
  MAX_SYSTEM_PROMPT_BYTES,
  MAX_TRANSIENT_RETRIES,
  RECOVERY_PROMPT_TEXT,
  GUEST_AGENT_NAME,
  GUEST_ALLOWED_CLIENT_METHODS,
  GUEST_BLOCKED_HISTORY_METHODS,
  REMOTE_AGENT_NAME,
  applySessionResultCindyMeta,
  buildFallbackModelConfigOption,
  buildModelConfigOption,
  buildUsageUpdateFromKiroContextInfo,
  buildUsageUpdateFromPercent,
  classifyCindyError,
  computeRetryDelayMs,
  createBridgeState,
  createLeakedXmlStreamFilter,
  detectDefaultShellType,
  detectPseudoSuccessError,
  enrichErrorIfNeeded,
  escapeRuleExpansion,
  extractCurrentModelId,
  extractPlanUpdateFromTodoToolCall,
  extractRetryAfterMs,
  hasPopulatedModelOption,
  HOST_TOOLS_BLOCKED_HISTORY_METHODS,
  isAllowedHostToolsOnlyToolCall,
  isAllowedRemoteToolCall,
  isCompactPromptParams,
  isRetryablePromptError,
  lockConfigOptionsToRemoteMode,
  normalizeModeConfigOptions,
  parseClientContextSnapshot,
  parseClientSystemPrompt,
  resolveWorktreeGitDirs,
  restoreRemoteToolFields,
  sanitizeGuestMcpServers,
  sanitizeHostToolsMcpServers,
  stripCindySessionMeta,
  sumBreakdownTokens,
};
