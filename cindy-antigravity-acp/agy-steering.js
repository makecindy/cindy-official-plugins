'use strict';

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
  const version = typeof agentVersion === 'string' ? /^1\.(\d+)\.\d+$/.exec(agentVersion) : null;
  return !!version && Number(version[1]) >= 5;
}

/**
 * agy accepts concurrent session/prompt requests. The previous request may end
 * as soon as a new one takes over. Keep Cindy's original request open until
 * the newest prompt finishes and relay all of the session's streamed updates.
 */
function createSteeringRelay() {
  const turns = new Map();
  const requests = new Map();
  let nextSteerId = 0;
  let offered = false;

  return {
    get offered() {
      return offered;
    },

    completeInitializeResult(result) {
      if (!isObject(result)) return result;
      const { agentInfo } = result;
      if (agentInfo?.name !== 'Antigravity ACP Server' || !supportsSteering(agentInfo.version)) {
        offered = false;
        return result;
      }
      offered = true;
      const meta = isObject(result._meta) ? result._meta : {};
      const steering = isObject(meta.steering) ? meta.steering : {};
      return {
        ...result,
        _meta: { ...meta, steering: { ...steering, supported: true } },
      };
    },

    handleClientMessage(message) {
      if (!offered || !message?.method || message.id === undefined) return null;
      const params = message.params;
      if (message.method === 'session/prompt' && typeof params?.sessionId === 'string' && !turns.has(params.sessionId)) {
        const turn = { sessionId: params.sessionId, originalId: message.id, latestId: message.id, pending: 1 };
        turns.set(params.sessionId, turn);
        requests.set(message.id, turn);
        return null;
      }
      if (message.method !== '_session/steering') return null;
      const turn = turns.get(params?.sessionId);
      if (!turn || turn.result) {
        return {
          toClient: {
            jsonrpc: '2.0',
            id: message.id,
            result: { outcome: 'promptRequired', reason: 'noRunningTurn' },
          },
        };
      }
      const id = 'cindy-steer-' + ++nextSteerId;
      turn.latestId = id;
      turn.pending++;
      requests.set(id, turn);
      return {
        // Acknowledge the bridge accepting input before agy can emit its output.
        // Native submission failures then surface on the original prompt.
        toClient: { jsonrpc: '2.0', id: message.id, result: { outcome: 'injected' } },
        toAgent: {
          jsonrpc: '2.0',
          id,
          method: 'session/prompt',
          params: { sessionId: turn.sessionId, prompt: params.prompt },
        },
      };
    },

    handleAgentResponse(message) {
      if (message.method !== undefined || message.id === undefined) return { action: 'passthrough' };
      const turn = requests.get(message.id);
      if (!turn) return { action: 'passthrough' };
      requests.delete(message.id);
      if (message.id === turn.latestId) turn.result = message;
      if (--turn.pending !== 0) return { action: 'drop' };
      turns.delete(turn.sessionId);
      return { action: 'reply', message: { ...turn.result, id: turn.originalId } };
    },
  };
}

/**
 * `createImageRelay(push)` (optional) makes the relay that passes generated images to Cindy
 * (agy-generated-images.js); `push` sends a message to Cindy in order with the relayed ones.
 */
function attachSteering(input, output, child, stop, errorRelay, verification, requestUsageRelay, createImageRelay, hostRoutingRelay) {
  const steering = createSteeringRelay();
  const openingSessions = new Map();
  const mcpSessions = new Map();
  let initializeId;
  let isAntigravity = false;
  let defaultsToLazyMcp = false;
  let elicitationForm = false;

  function safePush(stream, text) {
    if (!stream.destroyed && !stream.readableEnded) stream.push(text);
  }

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

  const toClient = lineTransform((line) => {
    let message = parse(line);
    if (!message) return line;
    if (message.method) {
      const normalized = isAntigravity ? normalizeToolMessage(message) : undefined;
      if (normalized === null) return null;
      let outgoing = normalized || message;
      if (isAntigravity && hostRoutingRelay) {
        outgoing = hostRoutingRelay.handleNotification(outgoing);
      }
      if (errorRelay) {
        const action = errorRelay.notification(outgoing);
        if (action) {
          if (action.flush) {
            for (const item of action.flush) toClient.push(encode(item));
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
        const result = steering.completeInitializeResult(completeInitializeResult(message.result));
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
    if (handled.action === 'drop') return null;
    const flushHeld = (item) => toClient.push(encode(item));
    if (imageRelay) imageRelay.response(handled.action === 'reply' ? handled.message : message);
    if (handled.action === 'reply') {
      if (requestUsageRelay) requestUsageRelay.response(handled.message);
      const classified = errorRelay ? errorRelay.response(handled.message, flushHeld) : handled.message;
      return encode(classified);
    }
    if (requestUsageRelay) requestUsageRelay.response(message);
    if (errorRelay) {
      const classified = errorRelay.response(message, flushHeld);
      if (classified !== message) return encode(classified);
    }
    return hostRewritten ? encode(message) : line;
  });

  const toAgent = lineTransform((line) => {
    const message = parse(line);
    if (!message?.method || message.id === undefined) return line;
    const params = message.params;
    if (message.method === '_cindy/checkAccountVerification' && isAntigravity && verification &&
        typeof params?.sessionId === 'string' && mcpSessions.has(params.sessionId)) {
      void verification.check(mcpSessions.get(params.sessionId).account).catch(() => ({ status: 'unknown' })).then(result => {
        if (!toClient.destroyed && !toClient.readableEnded) toClient.push(encode({ jsonrpc: '2.0', id: message.id, result }));
      });
      return null;
    }
    if (isAntigravity && hostRoutingRelay) {
      const hostAction = hostRoutingRelay.handleClientRequest(message);
      if (hostAction) {
        if (hostAction.toClient) safePush(toClient, encode(hostAction.toClient));
        return hostAction.toAgent ? encode(hostAction.toAgent) : null;
      }
    }
    if (errorRelay) errorRelay.request(message);
    if (requestUsageRelay) requestUsageRelay.request(message);
    if (imageRelay) imageRelay.request(message);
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
      if (nextParams !== params) return encode({ ...message, params: nextParams });
    }
    const handled = steering.handleClientMessage(message);
    if (!handled) return line;
    if (handled.toClient) toClient.push(encode(handled.toClient));
    return handled.toAgent ? encode(handled.toAgent) : null;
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

module.exports = { attachSteering, createSteeringRelay, resolveWorktreeGitDirs, supportsSteering, withWorktreeAdditionalDirs };
