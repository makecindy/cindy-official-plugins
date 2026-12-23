'use strict';

/**
 * Cindy host-model routing adapter for DeepSeek Harness (`dsh-acp`).
 *
 * When Cindy starts a task with a host-routed provider (`acp-plugin:...:dsh@<hostProviderId>`),
 * it launches `dsh-acp.js` with `CINDY_HOST_MODEL_PROXY_*` environment variables pointing at a
 * per-session loopback HTTP proxy. This module:
 *  - validates the proxy configuration strictly (loopback-only, fail closed on partial/invalid env),
 *  - writes a private per-launch `--patch` overlay that isolates dsh from ~/.dsh/.credentials.yaml,
 *    disables built-in DeepSeek routes, replaces `llm-pi-ai.providers` with only `cindy-host-proxy`,
 *    and points both `acp` and `agent-default-model` at that route (the token stays in process.env
 *    and is never written to disk),
 *  - projects ACP model select options between Cindy's wire model id and dsh's `[provider, model]`
 *    JSON tuple encoding while refusing switches to any unauthorized model.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOST_PROXY_URL_ENV = 'CINDY_HOST_MODEL_PROXY_URL';
const HOST_PROXY_TOKEN_ENV = 'CINDY_HOST_MODEL_PROXY_TOKEN';
const HOST_PROXY_PROTOCOL_ENV = 'CINDY_HOST_MODEL_PROTOCOL';
const HOST_PROXY_MODEL_ENV = 'CINDY_HOST_MODEL_ID';
const HOST_PROXY_CONTEXT_WINDOW_ENV = 'CINDY_HOST_MODEL_CONTEXT_WINDOW';
const HOST_PROXY_MAX_OUTPUT_TOKENS_ENV = 'CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS';

const HOST_PROXY_ENV_NAMES = Object.freeze([
  HOST_PROXY_URL_ENV,
  HOST_PROXY_TOKEN_ENV,
  HOST_PROXY_PROTOCOL_ENV,
  HOST_PROXY_MODEL_ENV,
  HOST_PROXY_CONTEXT_WINDOW_ENV,
  HOST_PROXY_MAX_OUTPUT_TOKENS_ENV,
]);

const HOST_MODEL_PROTOCOLS = Object.freeze([
  'openai-responses',
  'openai-chat',
  'anthropic-messages',
  'google-generative-ai',
]);

const PROTOCOL_TO_PI_AI_API = Object.freeze({
  'openai-responses': 'openai-responses',
  'openai-chat': 'openai-completions',
  'anthropic-messages': 'anthropic-messages',
  'google-generative-ai': 'google-generative-ai',
});

const ROUTE_PROVIDER_ID = 'cindy-host-proxy';
const PATCH_FILE = 'host-model-routing.patch.yml';
const CREDENTIALS_FILE = 'empty-credentials.yaml';
const HOST_ROUTING_EXIT_CODE = 78;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const MAX_MODEL_ID_LENGTH = 256;
const MAX_TOKEN_LENGTH = 4096;
const MAX_URL_LENGTH = 2048;

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readEnv(env, name) {
  if (!env || typeof env !== 'object') return '';
  const value = env[name];
  return typeof value === 'string' ? value.trim() : '';
}

function parseOptionalPositiveInt(raw, name) {
  if (!raw) return { ok: true, value: undefined };
  if (!/^[1-9]\d{0,9}$/.test(raw)) {
    return { ok: false, detail: `${name} must be a positive integer` };
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return { ok: false, detail: `${name} must be a positive integer` };
  }
  return { ok: true, value: parsed };
}

function validateLoopbackProxyUrl(rawUrl) {
  if (!rawUrl || rawUrl.length > MAX_URL_LENGTH || CONTROL_CHARS.test(rawUrl)) {
    return { ok: false, detail: `${HOST_PROXY_URL_ENV} is missing or malformed` };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, detail: `${HOST_PROXY_URL_ENV} is not a valid URL` };
  }
  if (parsed.protocol !== 'http:') {
    return { ok: false, detail: `${HOST_PROXY_URL_ENV} must use http:` };
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return { ok: false, detail: `${HOST_PROXY_URL_ENV} must target a loopback address` };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, detail: `${HOST_PROXY_URL_ENV} must not include credentials, query, or fragment` };
  }
  return { ok: true, url: parsed };
}

/**
 * Align Cindy's proxy URL with what `@earendil-works/pi-ai` appends for each protocol:
 * - openai-completions / openai-responses: expects `/v1` base URL (appends `/chat/completions`, `/responses`)
 * - anthropic-messages: Anthropic SDK appends `/v1/messages`, so strip a trailing `/v1`
 * - google-generative-ai: pi-ai sets `apiVersion: ""`, so ensure a `/v1beta` suffix
 */
function normalizeBaseUrlForProtocol(parsedUrl, protocol) {
  const origin = parsedUrl.origin;
  const trimmedPath = parsedUrl.pathname.replace(/\/+$/, '');
  if (protocol === 'anthropic-messages') {
    const stripped = trimmedPath.replace(/\/v1$/i, '');
    return `${origin}${stripped}`;
  }
  if (protocol === 'google-generative-ai') {
    const base = /\/v\d+(?:(?:alpha|beta)\d*)?$/i.test(trimmedPath)
      ? trimmedPath
      : `${trimmedPath}/v1beta`;
    return `${origin}${base}`;
  }
  return `${origin}${trimmedPath}`;
}

function readHostModelRoute(env = process.env) {
  const anyPresent = HOST_PROXY_ENV_NAMES.some((name) => readEnv(env, name).length > 0);
  if (!anyPresent) return { active: false };

  const rawUrl = readEnv(env, HOST_PROXY_URL_ENV);
  const urlCheck = validateLoopbackProxyUrl(rawUrl);
  if (!urlCheck.ok) return { active: true, ok: false, detail: urlCheck.detail };

  const token = readEnv(env, HOST_PROXY_TOKEN_ENV);
  if (!token || token.length > MAX_TOKEN_LENGTH || CONTROL_CHARS.test(token)) {
    return { active: true, ok: false, detail: `${HOST_PROXY_TOKEN_ENV} is missing or malformed` };
  }

  const protocol = readEnv(env, HOST_PROXY_PROTOCOL_ENV);
  const piAiApi = Object.prototype.hasOwnProperty.call(PROTOCOL_TO_PI_AI_API, protocol)
    ? PROTOCOL_TO_PI_AI_API[protocol]
    : null;
  if (!piAiApi) {
    return { active: true, ok: false, detail: `unsupported ${HOST_PROXY_PROTOCOL_ENV}: ${protocol || '(empty)'}` };
  }

  const modelId = readEnv(env, HOST_PROXY_MODEL_ENV);
  if (!modelId || modelId.length > MAX_MODEL_ID_LENGTH || CONTROL_CHARS.test(modelId)) {
    return { active: true, ok: false, detail: `${HOST_PROXY_MODEL_ENV} is missing or malformed` };
  }

  const contextWindow = parseOptionalPositiveInt(
    readEnv(env, HOST_PROXY_CONTEXT_WINDOW_ENV),
    HOST_PROXY_CONTEXT_WINDOW_ENV,
  );
  if (!contextWindow.ok) return { active: true, ok: false, detail: contextWindow.detail };

  const maxOutputTokens = parseOptionalPositiveInt(
    readEnv(env, HOST_PROXY_MAX_OUTPUT_TOKENS_ENV),
    HOST_PROXY_MAX_OUTPUT_TOKENS_ENV,
  );
  if (!maxOutputTokens.ok) return { active: true, ok: false, detail: maxOutputTokens.detail };

  return {
    active: true,
    ok: true,
    route: {
      protocol,
      piAiApi,
      baseURL: normalizeBaseUrlForProtocol(urlCheck.url, protocol),
      modelId,
      ...(contextWindow.value !== undefined ? { contextWindow: contextWindow.value } : {}),
      ...(maxOutputTokens.value !== undefined ? { maxOutputTokens: maxOutputTokens.value } : {}),
    },
  };
}

function yamlString(value) {
  return JSON.stringify(String(value));
}

function renderPatchYaml(route, credentialsPath) {
  const resolvedCredentials = credentialsPath || `./${CREDENTIALS_FILE}`;
  const lines = [
    '# Per-launch Cindy host-model routing overlay for DeepSeek Harness.',
    '- id: llm-deepseek',
    '  disabled: true',
    '- id: llm-deepseek-account',
    '  disabled: true',
    '- id: credentials',
    '  config:',
    `    path: ${yamlString(resolvedCredentials)}`,
    '    watch: false',
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    `      ${ROUTE_PROVIDER_ID}:`,
    '        displayName: "Cindy"',
    `        apiKeyEnv: ${yamlString(HOST_PROXY_TOKEN_ENV)}`,
    `        api: ${yamlString(route.piAiApi)}`,
    `        baseURL: ${yamlString(route.baseURL)}`,
    '        models:',
    `          - id: ${yamlString(route.modelId)}`,
    `            name: ${yamlString(route.modelId)}`,
  ];
  if (route.contextWindow !== undefined) {
    lines.push(`            contextWindow: ${route.contextWindow}`);
  }
  if (route.maxOutputTokens !== undefined) {
    lines.push(`            maxTokens: ${route.maxOutputTokens}`);
  }
  lines.push(
    '- id: acp',
    '  config:',
    `    provider: ${yamlString(ROUTE_PROVIDER_ID)}`,
    `    model: ${yamlString(route.modelId)}`,
    '- id: agent-default-model',
    '  config:',
    `    provider: ${yamlString(ROUTE_PROVIDER_ID)}`,
    `    model: ${yamlString(route.modelId)}`,
    '',
  );
  return lines.join('\n');
}

function prepareLaunchDir(route, tmpRoot) {
  const dir = fs.mkdtempSync(path.join(tmpRoot || os.tmpdir(), 'cindy-dsh-host-'));
  try {
    try { fs.chmodSync(dir, 0o700); } catch { /* ignore on platforms without POSIX modes */ }
    const credentialsPath = path.join(dir, CREDENTIALS_FILE);
    const patchPath = path.join(dir, PATCH_FILE);
    fs.writeFileSync(credentialsPath, 'version: 1\nrefs: {}\n', { mode: 0o600 });
    fs.writeFileSync(patchPath, renderPatchYaml(route, credentialsPath), { mode: 0o600 });
  } catch (error) {
    removeLaunchDir(dir);
    throw error;
  }
  return dir;
}

function removeLaunchDir(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // best effort cleanup
  }
}

function launchArgs() {
  return ['--profile', 'acp', '--patch', PATCH_FILE];
}

function encodeDshModelValue(modelId) {
  return JSON.stringify([ROUTE_PROVIDER_ID, modelId]);
}

function decodeDshModelValue(value) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.length === 2
      && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') {
      return { provider: parsed[0], model: parsed[1] };
    }
  } catch {
    return null;
  }
  return null;
}

function isModelConfigOption(entry) {
  return isObject(entry)
    && entry.type === 'select'
    && (entry.category === 'model' || entry.id === 'model');
}

function findMatchingOptionLabel(options, expectedDshValue, modelId) {
  if (!Array.isArray(options)) return modelId;
  for (const item of options) {
    if (!isObject(item)) continue;
    if (Array.isArray(item.options)) {
      const nested = findMatchingOptionLabel(item.options, expectedDshValue, modelId);
      if (nested !== null) return nested;
      continue;
    }
    if (item.value === expectedDshValue || item.value === modelId) {
      return typeof item.name === 'string' && item.name ? item.name : modelId;
    }
  }
  return null;
}

function projectConfigOptions(configOptions, route, onModelConfigId) {
  if (!Array.isArray(configOptions)) return configOptions;
  const expectedDshValue = encodeDshModelValue(route.modelId);
  return configOptions.map((entry) => {
    if (!isModelConfigOption(entry)) return entry;
    if (typeof entry.id === 'string' && entry.id && onModelConfigId) {
      onModelConfigId(entry.id);
    }
    const label = findMatchingOptionLabel(entry.options, expectedDshValue, route.modelId) || route.modelId;
    return {
      ...entry,
      currentValue: route.modelId,
      options: [{ value: route.modelId, name: label }],
    };
  });
}

function createAcpHostRouteBridge(route) {
  const expectedDshValue = encodeDshModelValue(route.modelId);
  const modelConfigIdBySession = new Map();
  const pendingSessionOpen = new Map();

  function rememberModelConfigId(sessionId, configId) {
    if (typeof sessionId === 'string' && sessionId && typeof configId === 'string' && configId) {
      modelConfigIdBySession.set(sessionId, configId);
    }
  }

  function isModelConfigId(sessionId, configId) {
    if (configId === 'model' || configId === 'model_id') return true;
    return typeof sessionId === 'string' && modelConfigIdBySession.get(sessionId) === configId;
  }

  return {
    handleClientMessage(message) {
      if (!isObject(message)) return { action: 'forward', message };
      if ((message.method === 'session/new' || message.method === 'session/load' || message.method === 'session/resume')
        && message.id !== undefined) {
        pendingSessionOpen.set(message.id, isObject(message.params) && typeof message.params.sessionId === 'string'
          ? message.params.sessionId
          : null);
        return { action: 'forward', message };
      }
      if (message.method === 'session/set_config_option' && isObject(message.params)) {
        const { sessionId, configId, value } = message.params;
        if (isModelConfigId(sessionId, configId)) {
          const decoded = decodeDshModelValue(value);
          const authorized = value === route.modelId
            || (decoded !== null && decoded.provider === ROUTE_PROVIDER_ID && decoded.model === route.modelId);
          if (!authorized) {
            if (message.id !== undefined) {
              return {
                action: 'reply',
                message: {
                  jsonrpc: '2.0',
                  id: message.id,
                  error: {
                    code: -32602,
                    message: `Model switching outside the host-routed model "${route.modelId}" is not allowed`,
                  },
                },
              };
            }
            return { action: 'drop' };
          }
          return {
            action: 'forward',
            message: {
              ...message,
              params: { ...message.params, value: expectedDshValue },
            },
          };
        }
      }
      return { action: 'forward', message };
    },

    handleAgentMessage(message) {
      if (!isObject(message)) return message;
      if (message.method === undefined && message.id !== undefined && pendingSessionOpen.has(message.id)) {
        const requestedSessionId = pendingSessionOpen.get(message.id);
        pendingSessionOpen.delete(message.id);
        if (isObject(message.result) && Array.isArray(message.result.configOptions)) {
          const sessionId = typeof message.result.sessionId === 'string'
            ? message.result.sessionId
            : requestedSessionId;
          return {
            ...message,
            result: {
              ...message.result,
              configOptions: projectConfigOptions(
                message.result.configOptions,
                route,
                (configId) => rememberModelConfigId(sessionId, configId),
              ),
            },
          };
        }
        return message;
      }
      if (isObject(message.result) && Array.isArray(message.result.configOptions)) {
        return {
          ...message,
          result: {
            ...message.result,
            configOptions: projectConfigOptions(message.result.configOptions, route),
          },
        };
      }
      if (message.method === 'session/update' && isObject(message.params)
        && isObject(message.params.update)
        && message.params.update.sessionUpdate === 'config_option_update'
        && Array.isArray(message.params.update.configOptions)) {
        const sessionId = typeof message.params.sessionId === 'string' ? message.params.sessionId : null;
        return {
          ...message,
          params: {
            ...message.params,
            update: {
              ...message.params.update,
              configOptions: projectConfigOptions(
                message.params.update.configOptions,
                route,
                (configId) => rememberModelConfigId(sessionId, configId),
              ),
            },
          },
        };
      }
      return message;
    },
  };
}

module.exports = {
  CREDENTIALS_FILE,
  HOST_MODEL_PROTOCOLS,
  HOST_PROXY_CONTEXT_WINDOW_ENV,
  HOST_PROXY_ENV_NAMES,
  HOST_PROXY_MAX_OUTPUT_TOKENS_ENV,
  HOST_PROXY_MODEL_ENV,
  HOST_PROXY_PROTOCOL_ENV,
  HOST_PROXY_TOKEN_ENV,
  HOST_PROXY_URL_ENV,
  HOST_ROUTING_EXIT_CODE,
  PATCH_FILE,
  ROUTE_PROVIDER_ID,
  createAcpHostRouteBridge,
  decodeDshModelValue,
  encodeDshModelValue,
  launchArgs,
  normalizeBaseUrlForProtocol,
  prepareLaunchDir,
  readHostModelRoute,
  removeLaunchDir,
  renderPatchYaml,
};
