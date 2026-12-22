'use strict';

const { isObject, isSessionOpen } = require('./agy-mcp.js');

const HOST_PROXY_URL_ENV = 'CINDY_HOST_MODEL_PROXY_URL';
const HOST_PROXY_TOKEN_ENV = 'CINDY_HOST_MODEL_PROXY_TOKEN';
const HOST_PROXY_PROTOCOL_ENV = 'CINDY_HOST_MODEL_PROTOCOL';
const HOST_PROXY_MODEL_ENV = 'CINDY_HOST_MODEL_ID';
const HOST_PROXY_CONTEXT_WINDOW_ENV = 'CINDY_HOST_MODEL_CONTEXT_WINDOW';
const HOST_PROXY_MAX_OUTPUT_TOKENS_ENV = 'CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS';

const HOST_PROXY_ENV_NAMES = new Set([
  HOST_PROXY_URL_ENV,
  HOST_PROXY_TOKEN_ENV,
  HOST_PROXY_PROTOCOL_ENV,
  HOST_PROXY_MODEL_ENV,
  HOST_PROXY_CONTEXT_WINDOW_ENV,
  HOST_PROXY_MAX_OUTPUT_TOKENS_ENV,
]);

const HOST_ROUTED_APP_DATA_DIR_NAME = 'antigravity-cli-host-routed';
const HOST_ROUTING_EXIT_CODE = 78;
const SUPPORTED_HOST_PROTOCOLS = new Set(['google-generative-ai']);
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function readEnvValue(env, name) {
  if (!env || typeof env !== 'object') return '';
  if (typeof env[name] === 'string') return env[name].trim();
  const upper = name.toUpperCase();
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === upper && typeof env[key] === 'string') return env[key].trim();
  }
  return '';
}

function validateLoopbackProxyUrl(rawUrl) {
  if (!rawUrl || CONTROL_CHARS.test(rawUrl)) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

/**
 * Parses Cindy's host-model proxy environment variables.
 * Returns `{ active: false }` when none are present (normal Google account mode),
 * or `{ active: true, ok: true, ... }` / `{ active: true, ok: false, error }`.
 */
function parseHostModelRouteEnv(env) {
  const source = env || process.env;
  const rawUrl = readEnvValue(source, HOST_PROXY_URL_ENV);
  const proxyToken = readEnvValue(source, HOST_PROXY_TOKEN_ENV);
  const protocol = readEnvValue(source, HOST_PROXY_PROTOCOL_ENV);
  const modelId = readEnvValue(source, HOST_PROXY_MODEL_ENV);
  const contextWindow = readEnvValue(source, HOST_PROXY_CONTEXT_WINDOW_ENV);
  const maxOutputTokens = readEnvValue(source, HOST_PROXY_MAX_OUTPUT_TOKENS_ENV);

  if (!rawUrl && !proxyToken && !protocol && !modelId && !contextWindow && !maxOutputTokens) {
    return { active: false };
  }
  if (!rawUrl || !proxyToken) {
    return { active: true, ok: false, error: 'Incomplete host model proxy configuration (missing URL or token).' };
  }
  if (CONTROL_CHARS.test(proxyToken)) {
    return { active: true, ok: false, error: 'Invalid host model proxy token.' };
  }
  const proxyUrl = validateLoopbackProxyUrl(rawUrl);
  if (!proxyUrl) {
    return { active: true, ok: false, error: 'Host model proxy URL must be a loopback http:// URL.' };
  }
  if (protocol && !SUPPORTED_HOST_PROTOCOLS.has(protocol)) {
    return { active: true, ok: false, error: `Unsupported host model protocol for Antigravity: ${protocol}` };
  }
  return {
    active: true,
    ok: true,
    proxyUrl,
    proxyToken,
    protocol: protocol || 'google-generative-ai',
    modelId,
  };
}

function collectSelectValues(option) {
  const values = [];
  if (!isObject(option) || !Array.isArray(option.options)) return values;
  for (const item of option.options) {
    if (!isObject(item)) continue;
    if (Array.isArray(item.options)) {
      for (const grouped of item.options) {
        if (isObject(grouped) && typeof grouped.value === 'string' && grouped.value) values.push(grouped.value);
      }
    } else if (typeof item.value === 'string' && item.value) {
      values.push(item.value);
    }
  }
  return values;
}

function findModelConfigOption(configOptions) {
  if (!Array.isArray(configOptions)) return null;
  return configOptions.find((entry) =>
    isObject(entry) && entry.type === 'select' && (entry.category === 'model' || entry.id === 'model')) || null;
}

function normalizeModelStem(modelId) {
  const trimmed = typeof modelId === 'string' ? modelId.trim() : '';
  if (!trimmed) return '';
  const withoutModels = trimmed.replace(/^models\//i, '');
  const slash = withoutModels.lastIndexOf('/');
  return (slash >= 0 ? withoutModels.slice(slash + 1) : withoutModels).toLowerCase();
}

const ORCHESTRATOR_MODEL_RE = /(?:^|-)orchestrator(?:$|-)/i;

/**
 * Picks the closest built-in agy model template for a Cindy host-routed Gemini model so
 * agy emits a compatible `generationConfig.thinkingConfig` (`thinkingLevel` for Gemini 3.6+/4,
 * `thinkingBudget` for Gemini 2.5/3.1) and exposes matching `thought_level` options.
 */
function selectAgyTemplateModel(hostModelId, availableValues) {
  if (!Array.isArray(availableValues) || availableValues.length === 0) return null;
  const stem = normalizeModelStem(hostModelId);
  const nonOrchestrators = ORCHESTRATOR_MODEL_RE.test(stem)
    ? availableValues
    : availableValues.filter((value) => !ORCHESTRATOR_MODEL_RE.test(value));
  const pool = nonOrchestrators.length > 0 ? nonOrchestrators : availableValues;
  const byLower = new Map(pool.map((value) => [value.toLowerCase(), value]));
  if (stem) {
    const exact = byLower.get(stem);
    if (exact) return exact;
    const stripped = stem
      .replace(/-(?:preview|latest|customtools|exp)(?:-[0-9-]+)?$/g, '')
      .replace(/-lite$/g, '');
    if (stripped) {
      const strippedExact = byLower.get(stripped);
      if (strippedExact) return strippedExact;
      const prefixMatch = pool.find((value) => {
        const lower = value.toLowerCase();
        return stripped.startsWith(lower + '-') || lower.startsWith(stripped + '-');
      });
      if (prefixMatch) return prefixMatch;
    }
  }
  const pickFirst = (candidates) => {
    for (const candidate of candidates) {
      const found = byLower.get(candidate);
      if (found) return found;
    }
    return null;
  };
  if (/^gemini-(?:4|3\.[6-9])(?:[-.]|$)/.test(stem)) {
    const flash = stem.includes('flash');
    const preferred = flash
      ? ['gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-4-hydrogen', 'gemini-4-neon']
      : ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'gemini-3.8-flash'];
    return pickFirst(preferred) || pool[0];
  }
  return pickFirst(['gemini-3.1-pro', 'gemini-3.6-flash', 'gemini-4-neon']) || pool[0];
}

function projectConfigOptionsForHostModel(configOptions, hostModelId) {
  if (!Array.isArray(configOptions) || !hostModelId) return configOptions;
  let changed = false;
  const projected = configOptions.map((entry) => {
    if (!isObject(entry) || entry.type !== 'select' || (entry.category !== 'model' && entry.id !== 'model')) {
      return entry;
    }
    changed = true;
    return {
      ...entry,
      currentValue: hostModelId,
      options: [{ value: hostModelId, name: hostModelId }],
    };
  });
  return changed ? projected : configOptions;
}

function gatewayRelay(modelId, confirmAuth) {
  const active = new Map();
  const opening = new Map();
  const failure = (id) => ({
    jsonrpc: '2.0', id,
    error: { code: -32603, message: 'Antigravity Gateway could not confirm the selected connection and model. Check the Gateway connection and retry.' },
  });
  function validate(sessionId, options) {
    const model = findModelConfigOption(options);
    if (!model || model.currentValue !== modelId || !collectSelectValues(model).includes(modelId)) {
      active.delete(sessionId);
      return false;
    }
    active.set(sessionId, model.id || 'model');
    return true;
  }
  return {
    handleInitializeResponse(message) { return { action: 'passthrough', message }; },
    handleAgentResponse() { return null; },
    handleSessionOpenResponse(message, fallbackSessionId) {
      const sessionId = message.result?.sessionId || fallbackSessionId;
      const pending = opening.get(fallbackSessionId);
      if (fallbackSessionId && pending?.id !== message.id) {
        return { action: 'passthrough', message: failure(message.id) };
      }
      opening.delete(fallbackSessionId);
      active.delete(fallbackSessionId || sessionId);
      if (message.error) return { action: 'passthrough', message };
      const options = message.result?.configOptions === undefined ? pending?.options : message.result.configOptions;
      const ok = sessionId && (!fallbackSessionId || sessionId === fallbackSessionId) &&
        confirmAuth() && validate(sessionId, options);
      return { action: 'passthrough', message: ok ? message : failure(message.id) };
    },
    handleClientRequest(message) {
      const params = message.params;
      if (isSessionOpen(message.method) && params?.sessionId) {
        if (message.id === undefined || opening.has(params.sessionId)) return { toClient: failure(message.id) };
        active.delete(params.sessionId);
        opening.set(params.sessionId, { id: message.id });
      }
      const modelOption = params?.configId === 'model' || (params?.configId && params.configId === active.get(params.sessionId));
      const isPromptDispatch = message.method === 'session/prompt' || message.method === '_session/steering';
      if (isPromptDispatch && !confirmAuth()) active.delete(params?.sessionId);
      if ((isPromptDispatch && !active.has(params?.sessionId)) ||
          (message.method === 'session/set_model' && params?.modelId !== modelId) ||
          (message.method === 'session/set_config_option' && modelOption && params?.value !== modelId)) {
        return { toClient: failure(message.id) };
      }
      if (message.method === 'session/close') {
        opening.delete(params?.sessionId);
        active.delete(params?.sessionId);
      }
      return null;
    },
    handleNotification(message) {
      const update = message.params?.update;
      if (update?.sessionUpdate === 'config_option_update') {
        const { sessionId } = message.params;
        const pending = opening.get(sessionId);
        if (pending && message.method === 'session/update') pending.options = update.configOptions;
        else if (active.has(sessionId)) validate(sessionId, update.configOptions);
      }
      return message;
    },
  };
}

/**
 * ACP bridge adapter for host-routed `google-generative-ai` tasks:
 *  - Automatically runs `authenticate({ methodId: "gemini-api-key" })` after `initialize` so
 *    agy uses `GEMINI_API_KEY` + `GOOGLE_GEMINI_BASE_URL` without requiring an interactive sign-in.
 *  - Aligns agy's internal model template to the requested Cindy model on session open and projects
 *    the model configOption back as `hostModelRoute.modelId` so Cindy's model/effort checks succeed
 *    while the loopback proxy pins every upstream HTTP request to the authorized model.
 */
function createHostRoutingRelay(hostModelRoute, confirmAuth = () => false) {
  if (hostModelRoute.gateway) return gatewayRelay(hostModelRoute.modelId, confirmAuth);
  const hostModelId = typeof hostModelRoute?.modelId === 'string' ? hostModelRoute.modelId.trim() : '';
  let internalSeq = 0;
  let pendingAuth = null;
  const pendingModelAligns = new Map();
  const pendingClientConfigSets = new Map();
  const sessions = new Map();

  function nextInternalId(prefix) {
    internalSeq += 1;
    return `cindy-host-${prefix}-${internalSeq}`;
  }

  function applyProjection(message) {
    if (!hostModelId || !isObject(message?.result) || !Array.isArray(message.result.configOptions)) {
      return message;
    }
    return {
      ...message,
      result: {
        ...message.result,
        configOptions: projectConfigOptionsForHostModel(message.result.configOptions, hostModelId),
      },
    };
  }

  return {
    handleInitializeResponse(message) {
      if (!isObject(message?.result) || message.error) {
        return { action: 'passthrough', message };
      }
      const id = nextInternalId('auth');
      pendingAuth = { id, initializeMessage: message };
      return {
        action: 'hold',
        toAgent: {
          jsonrpc: '2.0',
          id,
          method: 'authenticate',
          params: { methodId: 'gemini-api-key' },
        },
      };
    },

    handleSessionOpenResponse(message, fallbackSessionId) {
      if (!isObject(message?.result) || message.error) {
        return { action: 'passthrough', message };
      }
      const sessionId = typeof message.result.sessionId === 'string' && message.result.sessionId
        ? message.result.sessionId
        : fallbackSessionId;
      if (!sessionId || !hostModelId) {
        return { action: 'passthrough', message: applyProjection(message) };
      }
      const modelOption = findModelConfigOption(message.result.configOptions);
      let state = sessions.get(sessionId) || null;
      if (modelOption) {
        const available = collectSelectValues(modelOption);
        const templateModel = selectAgyTemplateModel(hostModelId, available);
        state = {
          modelConfigId: modelOption.id || 'model',
          templateModel,
          currentTemplate: modelOption.currentValue,
          configOptions: message.result.configOptions,
        };
        sessions.set(sessionId, state);
      }
      if (!state) {
        return { action: 'passthrough', message: applyProjection(message) };
      }
      if (state.templateModel && state.currentTemplate !== state.templateModel) {
        const id = nextInternalId('model');
        pendingModelAligns.set(id, { sessionId, openMessage: message, templateModel: state.templateModel });
        return {
          action: 'hold',
          toAgent: {
            jsonrpc: '2.0',
            id,
            method: 'session/set_config_option',
            params: { sessionId, configId: state.modelConfigId, value: state.templateModel },
          },
        };
      }
      return { action: 'passthrough', message: applyProjection(message) };
    },

    handleClientRequest(message) {
      if (!hostModelId || message?.method !== 'session/set_config_option' || message.id === undefined) {
        return null;
      }
      const params = message.params;
      if (!isObject(params) || typeof params.sessionId !== 'string') {
        return null;
      }
      const state = sessions.get(params.sessionId);
      const modelConfigId = state?.modelConfigId || 'model';
      if (params.configId === modelConfigId && params.value === hostModelId) {
        if (!state?.templateModel) return null;
        if (state.currentTemplate === state.templateModel && Array.isArray(state.configOptions)) {
          return {
            toClient: {
              jsonrpc: '2.0',
              id: message.id,
              result: {
                configOptions: projectConfigOptionsForHostModel(state.configOptions, hostModelId),
              },
            },
          };
        }
        pendingClientConfigSets.set(message.id, { sessionId: params.sessionId, templateModel: state.templateModel });
        return {
          toAgent: {
            ...message,
            params: { ...params, value: state.templateModel },
          },
        };
      }
      pendingClientConfigSets.set(message.id, { sessionId: params.sessionId });
      return null;
    },

    handleAgentResponse(message) {
      if (message?.method !== undefined || message?.id === undefined) return null;
      if (pendingAuth && message.id === pendingAuth.id) {
        const { initializeMessage } = pendingAuth;
        pendingAuth = null;
        if (message.error) {
          return {
            action: 'reply',
            message: {
              jsonrpc: '2.0',
              id: initializeMessage.id,
              error: {
                code: -32603,
                message: `Antigravity gemini-api-key authentication failed: ${message.error.message || 'unknown error'}`,
              },
            },
          };
        }
        return { action: 'reply', message: initializeMessage };
      }

      const align = pendingModelAligns.get(message.id);
      if (align) {
        pendingModelAligns.delete(message.id);
        const state = sessions.get(align.sessionId);
        if (message.error) {
          return {
            action: 'reply',
            message: { ...message, id: align.openMessage.id },
          };
        }
        let merged = align.openMessage;
        if (isObject(message.result) && Array.isArray(message.result.configOptions)) {
          if (state) {
            state.currentTemplate = align.templateModel;
            state.configOptions = message.result.configOptions;
          }
          merged = {
            ...align.openMessage,
            result: {
              ...align.openMessage.result,
              configOptions: message.result.configOptions,
            },
          };
        }
        return { action: 'reply', message: applyProjection(merged) };
      }

      const clientSet = pendingClientConfigSets.get(message.id);
      if (clientSet) {
        pendingClientConfigSets.delete(message.id);
        const state = sessions.get(clientSet.sessionId);
        if (!message.error && isObject(message.result) && Array.isArray(message.result.configOptions) && state) {
          state.configOptions = message.result.configOptions;
          const modelOption = findModelConfigOption(message.result.configOptions);
          if (clientSet.templateModel) {
            state.currentTemplate = clientSet.templateModel;
          } else if (modelOption && typeof modelOption.currentValue === 'string') {
            state.currentTemplate = modelOption.currentValue;
          }
        }
        return { action: 'reply', message: applyProjection(message) };
      }

      return null;
    },

    handleNotification(message) {
      if (!hostModelId || message?.method !== 'session/update' || !isObject(message.params)) return message;
      const update = message.params.update;
      if (!isObject(update) || update.sessionUpdate !== 'config_option_update' || !Array.isArray(update.configOptions)) {
        return message;
      }
      const sessionId = typeof message.params.sessionId === 'string' ? message.params.sessionId : null;
      if (sessionId) {
        const modelOption = findModelConfigOption(update.configOptions);
        let state = sessions.get(sessionId);
        if (!state && modelOption) {
          const available = collectSelectValues(modelOption);
          state = {
            modelConfigId: modelOption.id || 'model',
            templateModel: selectAgyTemplateModel(hostModelId, available),
            currentTemplate: modelOption.currentValue,
            configOptions: update.configOptions,
          };
          sessions.set(sessionId, state);
        } else if (state) {
          state.configOptions = update.configOptions;
          if (modelOption) {
            if (modelOption.id) state.modelConfigId = modelOption.id;
            if (typeof modelOption.currentValue === 'string') {
              state.currentTemplate = modelOption.currentValue;
            }
          }
        }
      }
      const projected = projectConfigOptionsForHostModel(update.configOptions, hostModelId);
      if (projected === update.configOptions) return message;
      return {
        ...message,
        params: {
          ...message.params,
          update: {
            ...update,
            configOptions: projected,
          },
        },
      };
    },

    isSessionOpen,
  };
}

module.exports = {
  HOST_PROXY_CONTEXT_WINDOW_ENV,
  HOST_PROXY_ENV_NAMES,
  HOST_PROXY_MAX_OUTPUT_TOKENS_ENV,
  HOST_PROXY_MODEL_ENV,
  HOST_PROXY_PROTOCOL_ENV,
  HOST_PROXY_TOKEN_ENV,
  HOST_PROXY_URL_ENV,
  HOST_ROUTED_APP_DATA_DIR_NAME,
  HOST_ROUTING_EXIT_CODE,
  SUPPORTED_HOST_PROTOCOLS,
  createHostRoutingRelay,
  parseHostModelRouteEnv,
  projectConfigOptionsForHostModel,
  selectAgyTemplateModel,
};
