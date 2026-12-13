'use strict';

/**
 * Reports per-LLM-request output tokens from Antigravity's local session transcript
 * (`<appDataDir>/brain/<sessionId>/.system_generated/logs/transcript.jsonl`) through
 * Cindy's optional ACP extension `usage_update._meta.cindy.requestUsage`.
 *
 * Why: standard ACP v1 reports turn usage only on `session/prompt` completion. In a
 * multi-step tool turn, intermediate model calls (especially silent tool-call steps)
 * would otherwise lack individual token counts until the whole turn finishes.
 *
 * Scope & safety:
 * - Only emits completed tool-calling `PLANNER_RESPONSE` steps mid-turn (`tool_calls.length > 0`).
 *   The final step of a turn is left to `PromptResponse.usage`, which also carries `thoughtTokens`.
 * - Reads only bounded newly appended bytes and extracts only numeric `step_index` and
 *   `output_tokens`; prompt, reply and thinking text are never retained or forwarded.
 * - Backward-compatible: older Cindy hosts ignore `usage_update._meta` and ignore
 *   `usage_update` notifications that omit `used`/`size`.
 * - Fail-open: any missing file, rotation, or unrecognized format quietly becomes a no-op.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { APP_DATA_DIR_NAME, geminiDirOf } = require('./agy-account-dir.js');
const { isObject, isSessionOpen } = require('./agy-mcp.js');

const SAFE_SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** Bound per-poll reads so a huge tool output line can never stall the ACP relay. */
const MAX_READ_BYTES = 512 * 1024;
const MAX_TRACKED_SESSIONS = 32;
const MAX_TRACKED_REQUESTS = 128;

function resolveAppDataDir(options) {
  if (options && typeof options.appDataDir === 'string' && options.appDataDir) {
    return options.appDataDir;
  }
  if (options && typeof options.accountDir === 'string' && options.accountDir) {
    return path.join(geminiDirOf(options.accountDir, options), APP_DATA_DIR_NAME);
  }
  const home = (options && typeof options.homeDir === 'string' && options.homeDir) || os.homedir();
  return path.join(home, '.gemini', APP_DATA_DIR_NAME);
}

function transcriptPathOf(appDataDir, sessionId) {
  if (!appDataDir || typeof sessionId !== 'string' || !SAFE_SESSION_ID.test(sessionId)) return null;
  return path.join(appDataDir, 'brain', sessionId, '.system_generated', 'logs', 'transcript.jsonl');
}

function statSize(file) {
  if (!file) return 0;
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

function attachRequestUsageMeta(message, outputTokens) {
  const params = isObject(message.params) ? message.params : {};
  const update = isObject(params.update) ? params.update : {};
  const meta = isObject(update._meta) ? update._meta : {};
  const cindy = isObject(meta.cindy) ? meta.cindy : {};
  return {
    ...message,
    params: {
      ...params,
      update: {
        ...update,
        _meta: {
          ...meta,
          cindy: {
            ...cindy,
            requestUsage: { outputTokens },
          },
        },
      },
    },
  };
}

function standaloneRequestUsageNotification(sessionId, outputTokens) {
  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'usage_update',
        _meta: {
          cindy: {
            requestUsage: { outputTokens },
          },
        },
      },
    },
  };
}

function createRequestUsageRelay(options) {
  const appDataDir = resolveAppDataDir(options);
  /** sessionId -> { file, offset, partial, lastStepIndex, activePrompts } */
  const sessions = new Map();
  /** requestId -> { kind: 'open' | 'prompt', sessionId? } */
  const pending = new Map();

  function trackRequest(id, entry) {
    if (pending.size >= MAX_TRACKED_REQUESTS) {
      pending.delete(pending.keys().next().value);
    }
    pending.set(id, entry);
  }

  function ensureSession(sessionId) {
    if (typeof sessionId !== 'string' || !SAFE_SESSION_ID.test(sessionId)) return null;
    let state = sessions.get(sessionId);
    if (state) return state;
    const file = transcriptPathOf(appDataDir, sessionId);
    if (!file) return null;
    if (sessions.size >= MAX_TRACKED_SESSIONS) {
      sessions.delete(sessions.keys().next().value);
    }
    state = {
      file,
      offset: statSize(file),
      partial: '',
      lastStepIndex: -1,
      activePrompts: 0,
    };
    sessions.set(sessionId, state);
    return state;
  }

  function syncCursorToEnd(state) {
    if (!state) return;
    state.offset = statSize(state.file);
    state.partial = '';
  }

  /**
   * Reads newly appended bytes from `transcript.jsonl` and returns output token counts
   * for newly completed intermediate (tool-calling) `PLANNER_RESPONSE` steps.
   */
  function readCompletedToolSteps(state) {
    let fd;
    let chunkText = '';
    try {
      fd = fs.openSync(state.file, 'r');
      const size = fs.fstatSync(fd).size;
      if (size < state.offset) {
        // File was rotated or rewritten; start from the beginning and deduplicate by step_index.
        state.offset = 0;
        state.partial = '';
      }
      if (size <= state.offset) return [];
      const remaining = size - state.offset;
      const toRead = Math.min(remaining, MAX_READ_BYTES);
      const skip = remaining - toRead;
      if (skip > 0) {
        state.offset += skip;
        state.partial = '';
      }
      const buf = Buffer.alloc(toRead);
      const bytesRead = fs.readSync(fd, buf, 0, toRead, state.offset);
      state.offset += bytesRead;
      chunkText = buf.toString('utf8', 0, bytesRead);
    } catch {
      return [];
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch { /* ignore */ }
      }
    }

    const combined = state.partial + chunkText;
    const lines = combined.split('\n');
    state.partial = lines.pop() ?? '';

    const outputs = [];
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed[0] !== '{') continue;
      let entry;
      try {
        entry = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!isObject(entry) || entry.type !== 'PLANNER_RESPONSE' || entry.status !== 'DONE') continue;
      const stepIndex = typeof entry.step_index === 'number' && Number.isSafeInteger(entry.step_index)
        ? entry.step_index
        : null;
      if (stepIndex !== null && stepIndex <= state.lastStepIndex) continue;
      if (stepIndex !== null) state.lastStepIndex = stepIndex;

      // Only emit mid-turn steps that invoked tools; leave the final non-tool step to PromptResponse.usage
      // so Cindy receives PromptResponse.usage.thoughtTokens together with the final output tokens.
      if (!Array.isArray(entry.tool_calls) || entry.tool_calls.length === 0) continue;
      const out = entry.output_tokens;
      if (typeof out === 'number' && Number.isFinite(out) && out > 0) {
        outputs.push(Math.floor(out));
      }
    }
    return outputs;
  }

  return {
    /** Called for client -> agent JSON-RPC requests. */
    request(message) {
      if (!isObject(message) || typeof message.method !== 'string' || message.id === undefined) return;
      const params = isObject(message.params) ? message.params : null;
      if (isSessionOpen(message.method)) {
        const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : undefined;
        if (sessionId) syncCursorToEnd(ensureSession(sessionId));
        trackRequest(message.id, { kind: 'open', sessionId });
        return;
      }
      if (message.method === 'session/prompt' && typeof params?.sessionId === 'string') {
        const state = ensureSession(params.sessionId);
        if (state) {
          if (state.activePrompts === 0) syncCursorToEnd(state);
          state.activePrompts += 1;
        }
        trackRequest(message.id, { kind: 'prompt', sessionId: params.sessionId });
      }
    },

    /** Called for agent -> client JSON-RPC responses (after steering resolution). */
    response(message) {
      if (!isObject(message) || message.method !== undefined || message.id === undefined) return;
      const tracked = pending.get(message.id);
      if (!tracked) return;
      pending.delete(message.id);
      if (tracked.kind === 'open') {
        const sessionId = tracked.sessionId ?? (typeof message.result?.sessionId === 'string' ? message.result.sessionId : undefined);
        if (sessionId) syncCursorToEnd(ensureSession(sessionId));
        return;
      }
      if (tracked.kind === 'prompt' && tracked.sessionId) {
        const state = sessions.get(tracked.sessionId);
        if (!state) return;
        state.activePrompts = Math.max(0, state.activePrompts - 1);
        if (state.activePrompts === 0) {
          // Advance past the final step so the next turn never reads anything from this one.
          syncCursorToEnd(state);
        }
      }
    },

    /**
     * Called for agent -> client `session/update` notifications.
     * Returns `{ before?: object[], message: object }` when per-request usage should be
     * emitted ahead of or attached to `message`, or `null` when unchanged.
     */
    notification(message) {
      if (!isObject(message) || message.method !== 'session/update') return null;
      const params = isObject(message.params) ? message.params : null;
      const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : null;
      const update = isObject(params?.update) ? params.update : null;
      if (!sessionId || !update) return null;
      const kind = update.sessionUpdate;
      if (kind !== 'usage_update' && kind !== 'tool_call' && kind !== 'tool_call_update') return null;
      const state = sessions.get(sessionId);
      if (!state || state.activePrompts <= 0) return null;

      const outputs = readCompletedToolSteps(state);
      if (outputs.length === 0) return null;

      if (kind === 'usage_update') {
        const before = outputs.slice(0, -1).map((tokens) => standaloneRequestUsageNotification(sessionId, tokens));
        const enriched = attachRequestUsageMeta(message, outputs[outputs.length - 1]);
        return { ...(before.length > 0 ? { before } : {}), message: enriched };
      }

      const before = outputs.map((tokens) => standaloneRequestUsageNotification(sessionId, tokens));
      return { before, message };
    },
  };
}

module.exports = { createRequestUsageRelay, resolveAppDataDir };
