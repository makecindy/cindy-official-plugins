'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Transform } = require('node:stream');
const { StringDecoder } = require('node:string_decoder');
const {
  LAZY_MCP_MIN_VERSION,
  adaptAgyNativeToolUpdate,
  clientSupportsElicitationForm,
  completeInitializeResult,
  isObject,
  isSessionOpen,
  normalizeMcpToolCall,
  versionAtLeast,
  withEagerMcpServers,
} = require('./agy-mcp.js');
const { attachReferencePricesToMessage } = require('./agy-reference-prices.js');
const { UNPROTECTED_MESSAGE } = require('./permission-gate.js');

const STEERING_METHOD = '_session/steering';
const INTERNAL_ERROR = -32603;
const INTERACTIVE_AGENT_REQUEST_METHODS = new Set([
  'session/request_permission',
  'elicitation/create',
]);
const USAGE_FIELDS = [
  'inputTokens',
  'outputTokens',
  'cachedReadTokens',
  'cachedWriteTokens',
  'thoughtTokens',
  'totalTokens',
];

function lineTransform(handle) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  function drain(stream) {
    let start = 0;
    let end;
    while ((end = pending.indexOf('\n', start)) !== -1) {
      const line = pending.slice(start, end + 1);
      const forwarded = handle(line);
      if (forwarded !== null) stream.push(forwarded);
      start = end + 1;
    }
    pending = pending.slice(start);
    if (Buffer.byteLength(pending) > 16 * 1024 * 1024) throw new Error('ACP line exceeds 16 MiB');
  }
  return new Transform({
    transform(chunk, _encoding, callback) {
      try {
        pending += decoder.write(chunk);
        drain(this);
        callback();
      } catch (error) {
        callback(error);
      }
    },
    flush(callback) {
      pending += decoder.end();
      callback(null, pending);
    },
  });
}

const encode = (message) => JSON.stringify(message) + '\n';
function parse(line) {
  try { return JSON.parse(line); } catch { return null; }
}

const MAX_WORKTREE_ASCENT = 32;
const MAX_GIT_POINTER_BYTES = 4096;

function isRegularFile(filePath) {
  try { return fs.statSync(filePath).isFile(); } catch { return false; }
}

function isRealDirectory(dirPath) {
  try { return fs.statSync(dirPath).isDirectory(); } catch { return false; }
}

function normalizeComparablePath(value) {
  return process.platform === 'win32' ? value.toLowerCase() : value;
}

function sameRealPath(a, b) {
  return normalizeComparablePath(a) === normalizeComparablePath(b);
}

function isStrictlyInside(candidate, root) {
  const rel = path.relative(normalizeComparablePath(root), normalizeComparablePath(candidate));
  return Boolean(rel) && !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel);
}

function readSmallRegularFile(filePath) {
  let st;
  try {
    st = fs.lstatSync(filePath);
  } catch {
    return null;
  }
  if (!st.isFile() || st.size <= 0 || st.size > MAX_GIT_POINTER_BYTES) return null;
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Resolve the verified linked git worktree common `.git` directory for a local task `cwd`.
 * Inside a linked worktree, `.git` is a pointer file referencing `<common>/worktrees/<name>`
 * outside `cwd`; sandboxes scoped only to `cwd` reject even read-only `git` commands unless
 * the common `.git` directory is included in `additionalDirectories`.
 *
 * Security invariant: code inside `cwd` can forge `<cwd>/.git`, so we NEVER trust a forward
 * pointer alone or standalone `.git` directories. We require:
 *   1. `<wt>/.git` is a regular non-symlink file with `gitdir: <realGitDir>`.
 *   2. `<realGitDir>/gitdir` is a regular non-symlink file pointing back to `<wt>/.git`.
 *   3. `<realGitDir>/commondir` is a regular non-symlink file resolving to `<realCommon>`
 *      containing regular `HEAD`, directory `objects`, and directory `worktrees`.
 *   4. `<realGitDir>` lives strictly inside `<realCommon>/worktrees/`.
 */
function resolveWorktreeGitDirs(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim()) return [];
  let dir;
  try {
    dir = fs.realpathSync(cwd);
  } catch {
    return [];
  }
  if (!isRealDirectory(dir)) return [];

  for (let depth = 0; depth < MAX_WORKTREE_ASCENT; depth += 1) {
    const dotGit = path.join(dir, '.git');
    let st;
    try {
      st = fs.lstatSync(dotGit);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return [];
      dir = parent;
      continue;
    }
    if (st.isDirectory()) return [];
    const raw = readSmallRegularFile(dotGit);
    if (raw === null) return [];

    const match = /^gitdir:\s*([^\r\n\0]+?)\s*$/m.exec(raw);
    if (!match) return [];

    let realDotGit;
    let realGitDir;
    try {
      realDotGit = fs.realpathSync(dotGit);
      realGitDir = fs.realpathSync(path.resolve(dir, match[1].trim()));
    } catch {
      return [];
    }
    if (!isRealDirectory(realGitDir) || !isRegularFile(path.join(realGitDir, 'HEAD'))) return [];

    const rawBackPtr = readSmallRegularFile(path.join(realGitDir, 'gitdir'));
    if (rawBackPtr === null) return [];
    const trimmedBackPtr = rawBackPtr.trim();
    if (!trimmedBackPtr || /[\r\n\0]/.test(trimmedBackPtr)) return [];
    let realBackPtr;
    try {
      realBackPtr = fs.realpathSync(path.resolve(realGitDir, trimmedBackPtr));
    } catch {
      return [];
    }
    if (!sameRealPath(realBackPtr, realDotGit)) return [];

    const rawCommon = readSmallRegularFile(path.join(realGitDir, 'commondir'));
    if (rawCommon === null) return [];
    const trimmedCommon = rawCommon.trim();
    if (!trimmedCommon || /[\r\n\0]/.test(trimmedCommon)) return [];

    let realCommon;
    let realWorktreesRoot;
    try {
      realCommon = fs.realpathSync(path.resolve(realGitDir, trimmedCommon));
      realWorktreesRoot = fs.realpathSync(path.join(realCommon, 'worktrees'));
    } catch {
      return [];
    }
    if (
      !isRealDirectory(realCommon)
      || !isRegularFile(path.join(realCommon, 'HEAD'))
      || !isRealDirectory(path.join(realCommon, 'objects'))
      || !isRealDirectory(realWorktreesRoot)
      || !isStrictlyInside(realGitDir, realWorktreesRoot)
    ) {
      return [];
    }
    return [realCommon];
  }
  return [];
}

function withWorktreeAdditionalDirs(params) {
  if (!isObject(params) || typeof params.cwd !== 'string' || !params.cwd.trim()) return params;
  const gitDirs = resolveWorktreeGitDirs(params.cwd);
  if (gitDirs.length === 0) return params;
  const existing = Array.isArray(params.additionalDirectories)
    ? params.additionalDirectories.filter((entry) => typeof entry === 'string' && entry.trim())
    : [];
  const norm = (value) => (process.platform === 'win32' ? value.toLowerCase() : value);
  const seen = new Set(existing.map((entry) => {
    try { return norm(fs.realpathSync(entry)); } catch { return norm(path.resolve(entry)); }
  }));
  const additions = gitDirs.filter((entry) => !seen.has(norm(entry)));
  if (additions.length === 0) return params;
  return { ...params, additionalDirectories: [...existing, ...additions] };
}

function supportsSteering(agentVersion) {
  const version = typeof agentVersion === 'string' ? /^(\d+)\.(\d+)\.\d+$/.exec(agentVersion) : null;
  return !!version && (Number(version[1]) > 1 || (Number(version[1]) === 1 && Number(version[2]) >= 5));
}

function isFiniteCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function mergeUsage(accumulated, nextUsage) {
  if (!isObject(nextUsage)) return accumulated;
  const hasAny = USAGE_FIELDS.some((field) => isFiniteCount(nextUsage[field]));
  if (!hasAny) return accumulated;
  const merged = accumulated ? { ...accumulated } : {};
  for (const field of USAGE_FIELDS) {
    if (isFiniteCount(nextUsage[field])) {
      merged[field] = (merged[field] || 0) + nextUsage[field];
    }
  }
  return merged;
}

function withMergedUsage(response, accumulatedUsage) {
  if (!accumulatedUsage || !isObject(response) || response.error || !isObject(response.result)) {
    return response;
  }
  const merged = mergeUsage(accumulatedUsage, response.result.usage);
  if (!merged) return response;
  const baseUsage = isObject(response.result.usage) ? response.result.usage : {};
  return {
    ...response,
    result: {
      ...response.result,
      usage: { ...baseUsage, ...merged },
    },
  };
}

function makeError(id, message) {
  return {
    jsonrpc: '2.0',
    id,
    error: { code: INTERNAL_ERROR, message },
  };
}

/**
 * agy accepts concurrent session/prompt requests. The previous request may end
 * as soon as a new one takes over. Keep Cindy's original request open until
 * the newest prompt finishes, acknowledge accepted steering immediately
 * (`injected` on direct dispatch, `queued` while serializing behind an active
 * handoff), aggregate segmented token usage, block steering while waiting for
 * interactive/permission replies, and guard against cancellation and error races.
 */
function createSteeringRelay(onSteeringDispatch, options = {}) {
  const checkClientRequest = typeof options?.checkClientRequest === 'function'
    ? options.checkClientRequest
    : null;
  const turns = new Map();
  const backendIds = new Map();
  const agentRequestSessions = new Map();
  const sessionPendingAgentRequests = new Map();
  let offered = false;
  let nativeSteering = false;

  const idKeyOf = (id) => typeof id + ':' + String(id);

  function guardRequest(request) {
    if (!checkClientRequest) return null;
    const decision = checkClientRequest(request);
    if (!decision) return null;
    if (isObject(decision.toClient)) return decision.toClient;
    if (isObject(decision.error)) return decision;
    if (!decision.toAgent) return makeError(request.id, 'Prompt dispatch rejected');
    return null;
  }

  function trackAgentRequest(message) {
    if (!INTERACTIVE_AGENT_REQUEST_METHODS.has(message.method)) return;
    let sid = message.params?.sessionId;
    if ((typeof sid !== 'string' || !sid) && message.method === 'elicitation/create' && turns.size === 1) {
      sid = turns.keys().next().value;
    }
    if (typeof sid !== 'string' || !sid) return;
    const reqKey = idKeyOf(message.id);
    agentRequestSessions.set(reqKey, sid);
    let set = sessionPendingAgentRequests.get(sid);
    if (!set) {
      set = new Set();
      sessionPendingAgentRequests.set(sid, set);
    }
    set.add(reqKey);
  }

  function untrackAgentRequest(id) {
    const reqKey = idKeyOf(id);
    const sid = agentRequestSessions.get(reqKey);
    if (!sid) return null;
    agentRequestSessions.delete(reqKey);
    const set = sessionPendingAgentRequests.get(sid);
    if (!set) return sid;
    set.delete(reqKey);
    if (set.size === 0) sessionPendingAgentRequests.delete(sid);
    return sid;
  }

  function hasPendingAgentRequest(sessionId) {
    const set = sessionPendingAgentRequests.get(sessionId);
    return Boolean(set && set.size > 0);
  }

  function clearSessionPendingRequests(sessionId) {
    const set = sessionPendingAgentRequests.get(sessionId);
    if (!set) return;
    for (const reqKey of set) agentRequestSessions.delete(reqKey);
    sessionPendingAgentRequests.delete(sessionId);
  }

  function closeTurn(turn, response, actions) {
    if (turn.closed) return;
    turn.closed = true;
    turns.delete(turn.sessionId);
    clearSessionPendingRequests(turn.sessionId);
    for (const [key, item] of backendIds) {
      if (item.turn === turn) backendIds.delete(key);
    }
    turn.queue = [];
    turn.injection = null;
    const finalResponse = withMergedUsage(response, turn.usage);
    actions.turnResponse = { ...finalResponse, id: turn.hostId };
  }

  function startQueuedTurnSegment(turn, actions) {
    if (turn.closed || turn.injection || turn.cancelled || !turn.queue.length) return false;
    const item = turn.queue.shift();
    const backendId = 'cindy-steer-' + randomUUID();
    const promptRequest = {
      jsonrpc: '2.0',
      id: backendId,
      method: 'session/prompt',
      params: { sessionId: turn.sessionId, prompt: item.prompt },
    };
    const blocked = guardRequest(promptRequest);
    if (blocked) {
      closeTurn(turn, blocked, actions);
      return false;
    }
    turn.currentId = backendId;
    backendIds.set(idKeyOf(backendId), { turn, role: 'active' });
    actions.toAgent.push(promptRequest);
    onSteeringDispatch?.(turn.sessionId);
    return true;
  }

  function drainQueue(turn, actions, { rejectSteeringId } = {}) {
    if (turn.closed || turn.injection || turn.cancelled || !turn.queue.length) return false;
    if (hasPendingAgentRequest(turn.sessionId)) return false;
    const item = turn.queue.shift();
    const backendId = 'cindy-steer-' + randomUUID();
    const promptRequest = {
      jsonrpc: '2.0',
      id: backendId,
      method: 'session/prompt',
      params: { sessionId: turn.sessionId, prompt: item.prompt },
    };
    const blocked = guardRequest(promptRequest);
    if (blocked) {
      if (rejectSteeringId !== undefined) {
        actions.toClient.push({ ...blocked, id: rejectSteeringId });
        return false;
      }
      turn.queue = [];
      turn.cancelled = true;
      turn.blockedError = blocked;
      actions.toAgent.push({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: turn.sessionId } });
      return false;
    }
    turn.injection = {
      backendId,
      previousId: turn.currentId,
      previousResponse: null,
      replacementResponse: null,
      abortReason: null,
      followUpCancelSent: false,
    };
    backendIds.set(idKeyOf(backendId), { turn, role: 'replacement' });
    actions.toAgent.push(promptRequest);
    onSteeringDispatch?.(turn.sessionId);
    return true;
  }

  function settleAbortingInjection(turn, actions) {
    const inj = turn.injection;
    if (!inj || !inj.previousResponse || !inj.replacementResponse) return;
    let primary;
    if (inj.previousResponse.error) {
      primary = inj.previousResponse;
    } else if (inj.abortReason === 'cancelled') {
      primary = inj.replacementResponse.result?.stopReason === 'cancelled'
        ? inj.replacementResponse
        : (inj.previousResponse.result?.stopReason === 'cancelled'
          ? inj.previousResponse
          : { jsonrpc: '2.0', result: { stopReason: 'cancelled' } });
    } else {
      primary = inj.replacementResponse.error ? inj.replacementResponse : inj.previousResponse;
    }
    if (primary !== inj.previousResponse && inj.previousResponse.result?.usage) {
      turn.usage = mergeUsage(turn.usage, inj.previousResponse.result.usage);
    }
    if (primary !== inj.replacementResponse && inj.replacementResponse.result?.usage) {
      turn.usage = mergeUsage(turn.usage, inj.replacementResponse.result.usage);
    }
    closeTurn(turn, primary, actions);
  }

  function markSessionCancelling(sessionId) {
    const turn = turns.get(sessionId);
    if (!turn || turn.closed) return;
    turn.cancelled = true;
    turn.queue = [];
    if (turn.injection) {
      turn.injection.abortReason = 'cancelled';
    }
  }

  return {
    get offered() {
      return offered;
    },

    get nativeSteering() {
      return nativeSteering;
    },

    /** The id of Cindy's request for the running turn of a session. */
    activePromptId(sessionId) {
      return turns.get(sessionId)?.hostId;
    },

    completeInitializeResult(result) {
      if (!isObject(result)) return result;
      if (result._meta?.steering?.supported === true) {
        nativeSteering = true;
        offered = true;
        return result;
      }
      const { agentInfo } = result;
      if (agentInfo?.name !== 'Antigravity ACP Server' || !supportsSteering(agentInfo.version)) {
        offered = false;
        nativeSteering = false;
        return result;
      }
      offered = true;
      nativeSteering = false;
      const meta = isObject(result._meta) ? result._meta : {};
      const steering = isObject(meta.steering) ? meta.steering : {};
      return {
        ...result,
        _meta: { ...meta, steering: { ...steering, supported: true } },
      };
    },

    handleAgentRequest(message) {
      if (!isObject(message) || typeof message.method !== 'string' || message.id === undefined) return;
      trackAgentRequest(message);
    },

    handleClientMessage(message) {
      if (!isObject(message)) return null;

      // Host replying to an interactive agent request (session/request_permission or elicitation/create).
      if (message.id !== undefined && message.method === undefined) {
        const sid = untrackAgentRequest(message.id);
        if (sid) {
          const turn = turns.get(sid);
          if (turn && !turn.closed && !turn.injection && !turn.cancelled && turn.queue.length > 0 && !hasPendingAgentRequest(sid)) {
            const actions = { toClient: [], toAgent: [] };
            drainQueue(turn, actions);
            if (actions.toAgent.length > 0) {
              return { forward: true, toClient: actions.toClient, toAgentAfter: actions.toAgent };
            }
          }
        }
        return null;
      }

      if (typeof message.method !== 'string') return null;
      const params = message.params;

      if (message.method === 'session/cancel' || message.method === 'session/close') {
        if (typeof params?.sessionId === 'string') {
          markSessionCancelling(params.sessionId);
          if (message.method === 'session/close') clearSessionPendingRequests(params.sessionId);
        }
        return null;
      }

      if (message.method === 'session/load' || message.method === 'session/resume') {
        if (typeof params?.sessionId === 'string') {
          markSessionCancelling(params.sessionId);
        }
        return null;
      }

      if (!offered || nativeSteering || message.id === undefined) return null;

      if (message.method === 'session/prompt') {
        const sid = params?.sessionId;
        if (typeof sid !== 'string' || !sid) return null;
        if (turns.has(sid)) {
          return { toClient: [makeError(message.id, 'Session already has an active prompt')] };
        }
        const turn = {
          sessionId: sid,
          hostId: message.id,
          currentId: message.id,
          queue: [],
          injection: null,
          cancelled: false,
          closed: false,
          blockedError: null,
          usage: null,
        };
        turns.set(sid, turn);
        backendIds.set(idKeyOf(message.id), { turn, role: 'active' });
        return null;
      }

      if (message.method !== STEERING_METHOD) return null;

      const blocked = guardRequest(message);
      if (blocked) {
        return { toClient: [blocked] };
      }

      const sid = params?.sessionId;
      const turn = typeof sid === 'string' ? turns.get(sid) : undefined;
      if (!turn || turn.closed) {
        return {
          toClient: [{
            jsonrpc: '2.0',
            id: message.id,
            result: { outcome: 'promptRequired', reason: 'noRunningTurn' },
          }],
        };
      }
      if (turn.cancelled) {
        return { toClient: [makeError(message.id, 'Turn is cancelling; steering was not sent')] };
      }
      if (!Array.isArray(params?.prompt) || params.prompt.length === 0) {
        return { toClient: [makeError(message.id, 'Steering prompt is empty')] };
      }
      if (hasPendingAgentRequest(turn.sessionId)) {
        return { toClient: [makeError(message.id, 'Cannot steer while waiting for a permission or interactive confirmation')] };
      }

      const actions = { toClient: [], toAgent: [] };
      // Acknowledge before agy can emit output or hold the previous prompt past Cindy's RPC timeout.
      // Any native prompt rejection later surfaces on the original prompt response.
      if (turn.injection) {
        actions.toClient.push({ jsonrpc: '2.0', id: message.id, result: { outcome: 'queued' } });
        turn.queue.push({ prompt: params.prompt });
        return actions;
      }
      turn.queue.push({ prompt: params.prompt });
      if (drainQueue(turn, actions, { rejectSteeringId: message.id })) {
        actions.toClient.push({ jsonrpc: '2.0', id: message.id, result: { outcome: 'injected' } });
      }
      return actions;
    },

    handleAgentResponse(message) {
      if (!isObject(message) || message.method !== undefined || message.id === undefined) {
        return { action: 'passthrough' };
      }
      const idKey = idKeyOf(message.id);
      const tracked = backendIds.get(idKey);
      if (!tracked) return { action: 'passthrough' };

      const { turn } = tracked;
      const inj = turn.injection;
      const actions = { action: 'handled', toClient: [], toAgent: [], turnResponse: null };

      if (!inj) {
        backendIds.delete(idKey);
        if (idKey === idKeyOf(turn.currentId)) {
          if (turn.blockedError) {
            closeTurn(turn, turn.blockedError, actions);
            return actions;
          }
          if (!turn.cancelled && !message.error && message.result?.stopReason !== 'cancelled' && turn.queue.length > 0) {
            if (message.result?.usage) {
              turn.usage = mergeUsage(turn.usage, message.result.usage);
            }
            clearSessionPendingRequests(turn.sessionId);
            startQueuedTurnSegment(turn, actions);
            return actions;
          }
          closeTurn(turn, message, actions);
          return actions;
        }
        return { action: 'passthrough' };
      }

      const prevKey = idKeyOf(inj.previousId);
      const nextKey = idKeyOf(inj.backendId);

      // Response for the previous (pre-steering) prompt.
      if (idKey === prevKey) {
        backendIds.delete(idKey);
        inj.previousResponse = message;

        const prevFailed = Boolean(message.error);

        if (turn.cancelled || prevFailed) {
          inj.abortReason = turn.cancelled ? 'cancelled' : 'previousError';
          if (inj.replacementResponse) {
            settleAbortingInjection(turn, actions);
          } else if (!inj.followUpCancelSent) {
            // Ensure the in-flight replacement prompt is also cancelled so it never runs orphaned.
            inj.followUpCancelSent = true;
            actions.toAgent.push({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: turn.sessionId } });
          }
          return actions;
        }

        // Normal handoff (whether agy settles the superseded prompt with end_turn or cancelled):
        // accumulate pre-steer usage and hand ownership to the replacement prompt.
        if (message.result?.usage) {
          turn.usage = mergeUsage(turn.usage, message.result.usage);
        }

        turn.currentId = inj.backendId;
        const alreadyFinished = inj.replacementResponse;
        turn.injection = null;

        if (alreadyFinished) {
          backendIds.delete(nextKey);
          if (!alreadyFinished.error && alreadyFinished.result?.stopReason !== 'cancelled' && turn.queue.length > 0) {
            if (alreadyFinished.result?.usage) {
              turn.usage = mergeUsage(turn.usage, alreadyFinished.result.usage);
            }
            clearSessionPendingRequests(turn.sessionId);
            startQueuedTurnSegment(turn, actions);
          } else {
            closeTurn(turn, alreadyFinished, actions);
          }
        } else {
          drainQueue(turn, actions);
        }
        return actions;
      }

      // Response for the replacement (steering) prompt.
      if (idKey === nextKey) {
        backendIds.delete(idKey);
        inj.replacementResponse = message;

        if (turn.cancelled || inj.abortReason) {
          if (inj.previousResponse) settleAbortingInjection(turn, actions);
          return actions;
        }

        // Replacement settled (success or error) before previous response arrived on wire;
        // wait for previous response so ordering, usage aggregation, and error precedence stay deterministic.
        return actions;
      }

      return { action: 'passthrough' };
    },
  };
}

/**
 * `createImageRelay(push)` (optional) makes the relay that passes generated images to Cindy
 * (agy-generated-images.js); `push` sends a message to Cindy in order with the relayed ones.
 * `permissionGate` (optional) is the per-turn permission gate (permission-gate.js).
 */
function attachSteering(input, output, child, stop, errorRelay, verification, requestUsageRelay, createImageRelay, hostRoutingRelay, permissionGate) {
  const steering = createSteeringRelay(
    errorRelay?.steeringDispatched,
    hostRoutingRelay ? { checkClientRequest: (request) => hostRoutingRelay.handleClientRequest(request) } : undefined,
  );
  const openingSessions = new Map();
  const mcpSessions = new Map();
  let initializeId;
  let isAntigravity = false;
  let defaultsToLazyMcp = false;
  let elicitationForm = false;
  let unprotected = false;
  let toAgent;
  let toClient;

  const pushToClient = (message) => {
    if (!toClient || toClient.destroyed || toClient.readableEnded) return;
    toClient.push(encode(message));
  };
  const pushToAgent = (message) => {
    if (!toAgent || toAgent.destroyed || toAgent.readableEnded || child.stdin.destroyed || child.stdin.writableEnded) return;
    toAgent.push(encode(message));
  };

  function safePush(stream, text) {
    if (!stream.destroyed && !stream.readableEnded) stream.push(text);
  }

  /** Answers the running prompt with the reason, then stops agy before it does anything else. */
  function endUnprotectedTurn(sessionId, message) {
    if (unprotected) return;
    unprotected = true;
    const id = steering.activePromptId(sessionId);
    if (id !== undefined) pushToClient(makeError(id, message));
    stop();
  }

  permissionGate?.watch((sessionId) => {
    if (steering.activePromptId(sessionId) !== undefined) endUnprotectedTurn(sessionId, UNPROTECTED_MESSAGE);
  });

  function normalizeToolMessage(message) {
    const { method, params } = message;
    const updateKind = params?.update?.sessionUpdate;
    let key;
    if (method === 'session/request_permission' && message.id !== undefined) key = 'toolCall';
    if (method === 'session/update' && (updateKind === 'tool_call' || updateKind === 'tool_call_update')) key = 'update';
    if (!key || typeof params?.sessionId !== 'string') return undefined;
    const { sessionId } = params;
    // agy can replay updates while it loads a known session, before its open response.
    const opening = [...openingSessions.values()].find((session) => session.sessionId === sessionId);
    const session = opening ?? mcpSessions.get(sessionId);
    if (!session) return undefined;
    const toolCall = normalizeMcpToolCall(params[key], session.seen, session.serverNames);
    if (toolCall) return { ...message, params: { ...params, [key]: toolCall } };
    if (key === 'update') {
      const id = typeof params.update?.toolCallId === 'string' ? params.update.toolCallId : null;
      if (id && session.seen.has(id)) return undefined;
      const adapted = adaptAgyNativeToolUpdate(params.update, { elicitationForm, seenSteps: session.seenSteps });
      if (adapted?.action === 'drop') return null;
      if (adapted?.action === 'replace') return { ...message, params: { ...params, update: adapted.update } };
    }
    return undefined;
  }

  toClient = lineTransform((line) => {
    let message = parse(line);
    if (!message) return line;
    if (message.method) {
      if (message.id !== undefined) steering.handleAgentRequest(message);
      const gated = isAntigravity && permissionGate ? permissionGate.agentMessage(message) : message;
      if (gated === null) {
        endUnprotectedTurn(message.params.sessionId, UNPROTECTED_MESSAGE);
        return null;
      }
      const normalized = isAntigravity ? normalizeToolMessage(gated) : undefined;
      if (normalized === null) return null;
      let outgoing = normalized || gated;
      if (isAntigravity && hostRoutingRelay) {
        outgoing = hostRoutingRelay.handleNotification(outgoing);
      }
      if (isAntigravity && !hostRoutingRelay) {
        outgoing = attachReferencePricesToMessage(outgoing);
      }
      if (errorRelay) {
        const action = errorRelay.notification(outgoing);
        if (action) {
          if (action.flush) {
            for (const item of action.flush) pushToClient(item);
          }
          if (action.hold) return null;
        }
      }
      if (isAntigravity && requestUsageRelay) {
        const enriched = requestUsageRelay.notification(outgoing);
        if (enriched) {
          if (enriched.before) {
            for (const item of enriched.before) toClient.push(encode(item));
          }
          return encode(enriched.message);
        }
      }
      return outgoing !== message ? encode(outgoing) : line;
    }
    if (message.id === undefined) return line;
    let hostRewritten = false;
    if (isAntigravity && hostRoutingRelay) {
      const hostReply = hostRoutingRelay.handleAgentResponse(message);
      if (hostReply) {
        if (hostReply.action !== 'reply') return null;
        message = hostReply.message;
        hostRewritten = true;
      }
    }
    if (!hostRewritten && message.id === initializeId) {
      initializeId = undefined;
      const { agentInfo } = message.result ?? {};
      isAntigravity = agentInfo?.name === 'Antigravity ACP Server';
      defaultsToLazyMcp = isAntigravity && versionAtLeast(agentInfo?.version, LAZY_MCP_MIN_VERSION);
      if (isAntigravity) {
        let result = steering.completeInitializeResult(completeInitializeResult(message.result));
        if (permissionGate) result = permissionGate.completeInitializeResult(result);
        const completed = { ...message, result };
        if (hostRoutingRelay) {
          const authStep = hostRoutingRelay.handleInitializeResponse(completed);
          if (authStep.action === 'hold') {
            if (authStep.toAgent) safePush(toAgent, encode(authStep.toAgent));
            return null;
          }
          return encode(authStep.message);
        }
        return encode(completed);
      }
    }
    const opening = !hostRewritten ? openingSessions.get(message.id) : undefined;
    if (opening) {
      openingSessions.delete(message.id);
      const sessionId = opening.sessionId ?? message.result?.sessionId;
      if (isObject(message.result) && typeof sessionId === 'string') {
        if (verification) {
          const previous = mcpSessions.get(sessionId);
          opening.account = previous ? previous.account : verification.sessionAccount();
        }
        mcpSessions.set(sessionId, opening);
      }
      if (isAntigravity && hostRoutingRelay) {
        const openStep = hostRoutingRelay.handleSessionOpenResponse(message, opening.sessionId);
        if (openStep.action === 'hold') {
          if (openStep.toAgent) safePush(toAgent, encode(openStep.toAgent));
          return null;
        }
        message = openStep.message;
        hostRewritten = true;
      }
    }

    const handled = steering.handleAgentResponse(message);
    if (handled.action === 'handled') {
      for (const item of handled.toClient) pushToClient(item);
      for (const item of handled.toAgent) pushToAgent(item);
      if (handled.turnResponse) {
        imageRelay?.response(handled.turnResponse);
        requestUsageRelay?.response(handled.turnResponse);
        const classified = errorRelay ? errorRelay.response(handled.turnResponse, pushToClient) : handled.turnResponse;
        const priced = isAntigravity && !hostRoutingRelay ? attachReferencePricesToMessage(classified) : classified;
        return encode(priced);
      }
      return null;
    }
    imageRelay?.response(message);
    if (requestUsageRelay) requestUsageRelay.response(message);
    let outgoing = errorRelay ? errorRelay.response(message, pushToClient) : message;
    if (isAntigravity && !hostRoutingRelay) outgoing = attachReferencePricesToMessage(outgoing);
    if (outgoing !== message || hostRewritten) return encode(outgoing);
    return line;
  });

  toAgent = lineTransform((line) => {
    const message = parse(line);
    if (!isObject(message)) return line;
    if (message.method === undefined) {
      const handled = steering.handleClientMessage(message);
      if (handled?.toClient?.length) {
        for (const item of handled.toClient) pushToClient(item);
      }
      if (handled?.toAgentAfter?.length) {
        if (!toAgent.destroyed && !toAgent.readableEnded && !child.stdin.destroyed && !child.stdin.writableEnded) {
          toAgent.push(line);
        }
        for (const item of handled.toAgentAfter) pushToAgent(item);
        return null;
      }
      return line;
    }
    const params = message.params;
    let outgoing = message;
    if (message.id !== undefined) {
      if (message.method === '_cindy/checkAccountVerification' && isAntigravity && verification &&
          typeof params?.sessionId === 'string' && mcpSessions.has(params.sessionId)) {
        void verification.check(mcpSessions.get(params.sessionId).account).catch(() => ({ status: 'unknown' })).then(result => {
          pushToClient({ jsonrpc: '2.0', id: message.id, result });
        });
        return null;
      }
    }
    if (hostRoutingRelay) {
      const hostAction = hostRoutingRelay.handleClientRequest(message);
      if (hostAction) {
        if (message.id !== undefined && hostAction.toClient) safePush(toClient, encode(hostAction.toClient));
        return hostAction.toAgent ? encode(hostAction.toAgent) : null;
      }
    }
    if (message.id !== undefined) {
      if (message.method === 'initialize') {
        initializeId = message.id;
        defaultsToLazyMcp = false;
        elicitationForm = clientSupportsElicitationForm(params);
      }
      if (isAntigravity && isSessionOpen(message.method)) {
        const servers = Array.isArray(params?.mcpServers) ? params.mcpServers : [];
        const serverNames = servers.map((server) => server?.name).filter((name) => typeof name === 'string' && name);
        openingSessions.set(message.id, { sessionId: params?.sessionId, serverNames, seen: new Map(), seenSteps: new Map() });
        let nextParams = withWorktreeAdditionalDirs(params);
        if (defaultsToLazyMcp) {
          // Cindy compacts its MCP catalog within agy's eager budget; requesting eager loading avoids
          // falling back to agy's lazy call_mcp_tool dispatcher on agy 1.5.26+.
          nextParams = withEagerMcpServers(nextParams, serverNames);
        }
        if (permissionGate) nextParams = permissionGate.withHookDirectory(nextParams);
        if (nextParams !== params) outgoing = { ...message, params: nextParams };
      }
    }
    if (message.method === 'session/close' && typeof params?.sessionId === 'string') {
      mcpSessions.delete(params.sessionId);
    }
    const handled = steering.handleClientMessage(outgoing);
    if (handled) {
      for (const item of handled.toClient ?? []) pushToClient(item);
      for (const item of handled.toAgent ?? []) pushToAgent(item);
      if (!handled.forward) return null;
    }
    const refused = permissionGate?.clientRequest(outgoing);
    if (refused) {
      endUnprotectedTurn(params.sessionId, refused);
      return null;
    }
    errorRelay?.request(outgoing);
    requestUsageRelay?.request(outgoing);
    imageRelay?.request(outgoing);
    return outgoing !== message ? encode(outgoing) : line;
  });
  const imageRelay = typeof createImageRelay === 'function'
    ? createImageRelay((item) => {
      if (!toClient.destroyed && !toClient.readableEnded) toClient.push(encode(item));
    })
    : null;
  toAgent.on('error', stop);
  toClient.on('error', stop);
  if (imageRelay) toClient.once('end', () => imageRelay.close());
  input.pipe(toAgent).pipe(child.stdin);
  child.stdout.pipe(toClient).pipe(output, { end: false });
  // `relay` ends once everything agy wrote has been handed to `output`.
  return {
    detach: () => {
      input.unpipe(toAgent);
      if (imageRelay) imageRelay.close();
    },
    relay: toClient,
  };
}

module.exports = { attachSteering, createSteeringRelay, mergeUsage, resolveWorktreeGitDirs, supportsSteering, withWorktreeAdditionalDirs };
