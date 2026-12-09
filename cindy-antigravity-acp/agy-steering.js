'use strict';

const { Transform } = require('node:stream');
const { StringDecoder } = require('node:string_decoder');
const path = require('node:path');
const { effortOption, estimateWorkload, suggestEffort, readAutoEffort } = require('./agy-auto-effort.js');
const { configFilePath } = require('./resolve-agy.js');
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

function createAutoEffort(options) {
  const config = configFilePath(options);
  const prefOptions = config ? { baseDir: path.dirname(config) } : {};
  const sessions = new Map();
  const pendingOptions = new Map();
  const opening = new Map();
  let nextId = 0;
  return {
    request(message) {
      const params = message.params || {};
      if (message.method === 'session/set_config_option' && params.sessionId) {
        pendingOptions.set(message.id, { sessionId: params.sessionId, configId: params.configId, explicit: true });
        const session = sessions.get(params.sessionId);
        const option = effortOption(session?.configOptions);
        if (option && params.configId === option.id && session) session.explicit = true;
      }
      if (message.method === 'session/new' || message.method === 'session/resume' || message.method === 'session/load') {
        opening.set(message.id, message.method);
      }
    },
    opened(message, method) {
      const id = message.params?.sessionId || message.result?.sessionId;
      if (typeof id !== 'string') return;
      const previous = sessions.get(id);
      sessions.set(id, { configOptions: message.result?.configOptions, explicit: previous?.explicit === true, eligible: method === 'session/new' });
    },
    response(message) {
      const pending = pendingOptions.get(message.id);
      if (pending) {
        pendingOptions.delete(message.id);
        const session = sessions.get(pending.sessionId);
        if (session && Array.isArray(message.result?.configOptions)) session.configOptions = message.result.configOptions;
      }
      const method = opening.get(message.id);
      if (method) {
        opening.delete(message.id);
        this.opened(message, method);
      }
    },
    beforePrompt(message) {
      if (message.method !== 'session/prompt') return null;
      const session = sessions.get(message.params?.sessionId);
      if (!session || !session.eligible || session.explicit || !readAutoEffort(prefOptions)) return null;
      session.eligible = false;
      const option = effortOption(session.configOptions);
      const effort = suggestEffort(estimateWorkload(message.params?.prompt).size, session.configOptions);
      if (!option || !effort) return null;
      session.explicit = true;
      const id = 'cindy-auto-effort-' + (++nextId);
      pendingOptions.set(id, { sessionId: message.params.sessionId, configId: option.id, explicit: false });
      return { jsonrpc: '2.0', id, method: 'session/set_config_option',
        params: { sessionId: message.params.sessionId, configId: option.id, value: effort } };
    },
    isAutoEffortResponse(message) {
      if (typeof message.id !== 'string' || !message.id.startsWith('cindy-auto-effort-')) return false;
      pendingOptions.delete(message.id);
      return true;
    },
  };
}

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
 * `options` configures first-turn effort suggestions; `createImageRelay(push)` (optional) makes
 * the relay that passes generated images to Cindy (agy-generated-images.js). `push` sends a
 * message to Cindy in order with the relayed ones.
 */
function attachSteering(input, output, child, stop, errorRelay, verification, requestUsageRelay, options, createImageRelay) {
  const steering = createSteeringRelay();
  const autoEffort = createAutoEffort(options);
  const openingSessions = new Map();
  const mcpSessions = new Map();
  let initializeId;
  let isAntigravity = false;
  let defaultsToLazyMcp = false;
  let elicitationForm = false;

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
    const message = parse(line);
    if (!message) return line;
    if (message.method) {
      const normalized = isAntigravity ? normalizeToolMessage(message) : undefined;
      if (normalized === null) return null;
      const outgoing = normalized || message;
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
      return normalized ? encode(normalized) : line;
    }
    if (message.id === undefined) return line;
    if (message.id === initializeId) {
      initializeId = undefined;
      const { agentInfo } = message.result ?? {};
      isAntigravity = agentInfo?.name === 'Antigravity ACP Server';
      defaultsToLazyMcp = isAntigravity && versionAtLeast(agentInfo?.version, LAZY_MCP_MIN_VERSION);
      if (isAntigravity) {
        const result = steering.completeInitializeResult(completeInitializeResult(message.result));
        return encode({ ...message, result });
      }
    }
    if (autoEffort.isAutoEffortResponse(message)) return null;
    autoEffort.response(message);
    const opening = openingSessions.get(message.id);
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
    return line;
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
    if (errorRelay) errorRelay.request(message);
    if (requestUsageRelay) requestUsageRelay.request(message);
    autoEffort.request(message);
    const auto = autoEffort.beforePrompt(message);
    if (auto) toAgent.push(encode(auto));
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
      if (defaultsToLazyMcp) {
        // Cindy compacts its MCP catalog within agy's eager budget; requesting eager loading avoids
        // falling back to agy's lazy call_mcp_tool dispatcher on agy 1.5.26+.
        const nextParams = withEagerMcpServers(params, serverNames);
        if (nextParams !== params) return encode({ ...message, params: nextParams });
      }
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

module.exports = { attachSteering, createSteeringRelay, createAutoEffort, supportsSteering };
