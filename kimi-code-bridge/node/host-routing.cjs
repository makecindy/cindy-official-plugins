'use strict';

/**
 * Cindy host-model routing adapter for `kimi acp` (v0.3.1).
 *
 * Verified live on `kimi 2.11.1`:
 *  - openai-chat           -> type = "openai"           (POST /v1/chat/completions, Bearer)
 *  - openai-responses      -> type = "openai_responses" (POST /v1/responses, Bearer)
 *  - anthropic-messages    -> type = "anthropic"        (POST /v1/messages, x-api-key; /v1 base_url works)
 *  - google-generative-ai  -> type = "google-genai"     (POST /v1beta/models/<id>:streamGenerateContent?alt=sse, x-goog-api-key)
 *  - `api_key_env = "CINDY_HOST_MODEL_PROXY_TOKEN"` passed `kimi doctor config` and keeps the
 *    ephemeral proxy token strictly in process memory — never written to disk.
 *  - `kimi acp 2.11.1` requires `max_context_size` at runtime (omitting it makes
 *    `session/new` reject the alias as "does not resolve to a configured provider"
 *    even though `kimi doctor config` exits 0). When `CINDY_HOST_MODEL_CONTEXT_WINDOW`
 *    is absent, `DEFAULT_CONTEXT_WINDOW` (262144, Kimi CLI's own documented default)
 *    is emitted as an explicit compatibility value; `max_output_tokens` is emitted
 *    only when explicitly confirmed by Cindy (§4.6.4).
 *
 * Fail-closed: if ANY of the 6 CINDY_HOST_MODEL_* keys is present (even blank or optional),
 * incomplete, invalid, non-numeric-loopback, bad port, or unsupported protocol, throws
 * HostRoutingError (exit 78) and never falls back to the user's Kimi OAuth login.
 */

const HOST_PROXY_URL_ENV = 'CINDY_HOST_MODEL_PROXY_URL';
const HOST_PROXY_TOKEN_ENV = 'CINDY_HOST_MODEL_PROXY_TOKEN';
const HOST_PROXY_PROTOCOL_ENV = 'CINDY_HOST_MODEL_PROTOCOL';
const HOST_PROXY_MODEL_ENV = 'CINDY_HOST_MODEL_ID';
const HOST_PROXY_CONTEXT_WINDOW_ENV = 'CINDY_HOST_MODEL_CONTEXT_WINDOW';
const HOST_PROXY_MAX_OUTPUT_TOKENS_ENV = 'CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS';

const ALL_HOST_ENV_KEYS = Object.freeze([
  HOST_PROXY_URL_ENV,
  HOST_PROXY_TOKEN_ENV,
  HOST_PROXY_PROTOCOL_ENV,
  HOST_PROXY_MODEL_ENV,
  HOST_PROXY_CONTEXT_WINDOW_ENV,
  HOST_PROXY_MAX_OUTPUT_TOKENS_ENV,
]);
const ALL_HOST_ENV_UPPER = new Set(ALL_HOST_ENV_KEYS);

const HOST_ROUTING_EXIT_CODE = 78;
const HOST_PROVIDER_ID = 'cindy-host';
const HOST_MODEL_ALIAS = 'cindy-host/selected';
// Required by `kimi acp 2.11.1` runtime loader (matches Kimi Code CLI's documented default).
const DEFAULT_CONTEXT_WINDOW = 262144;

const PROTOCOL_TO_KIMI_TYPE = Object.freeze({
  'openai-chat': 'openai',
  'openai-responses': 'openai_responses',
  'anthropic-messages': 'anthropic',
  'google-generative-ai': 'google-genai',
});

const SUPPORTED_HOST_PROTOCOLS = Object.freeze(Object.keys(PROTOCOL_TO_KIMI_TYPE));
const NUMERIC_LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]']);
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

class HostRoutingError extends Error {
  constructor(message) {
    super(message);
    this.name = 'HostRoutingError';
    this.exitCode = HOST_ROUTING_EXIT_CODE;
  }
}

function findEnvKey(env, name) {
  if (!env || typeof env !== 'object') return null;
  if (Object.prototype.hasOwnProperty.call(env, name) && env[name] !== undefined) return name;
  const upper = name.toUpperCase();
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === upper && env[key] !== undefined) return key;
  }
  return null;
}

function hasAnyHostEnvKey(env) {
  if (!env || typeof env !== 'object') return false;
  for (const key of Object.keys(env)) {
    if (ALL_HOST_ENV_UPPER.has(key.toUpperCase()) && env[key] !== undefined) return true;
  }
  return false;
}

function readEnvValue(env, name) {
  const k = findEnvKey(env, name);
  if (!k) return undefined;
  return typeof env[k] === 'string' ? env[k].trim() : '';
}

function validateLoopbackProxyUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl || CONTROL_CHARS.test(rawUrl)) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.search || parsed.hash) return null;
  if (!NUMERIC_LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  if (!parsed.port || !/^\d+$/.test(parsed.port)) return null;
  const portNum = Number(parsed.port);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
  return parsed.toString().replace(/\/+$/, '');
}

function parseStrictPositiveInt(raw, label) {
  if (raw === undefined) return undefined;
  if (!raw || !/^\d+$/.test(raw)) {
    throw new HostRoutingError(`Invalid ${label}: expected a positive decimal integer.`);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new HostRoutingError(`Invalid ${label}: expected a positive safe integer.`);
  }
  return n;
}

function parseHostModelRouteEnv(env) {
  if (!hasAnyHostEnvKey(env)) return null;

  const proxyUrlRaw = readEnvValue(env, HOST_PROXY_URL_ENV);
  const proxyToken = readEnvValue(env, HOST_PROXY_TOKEN_ENV);
  const protocol = readEnvValue(env, HOST_PROXY_PROTOCOL_ENV);
  const modelId = readEnvValue(env, HOST_PROXY_MODEL_ENV);

  if (!proxyUrlRaw || !proxyToken || !protocol || !modelId) {
    throw new HostRoutingError('Incomplete Cindy host model routing environment variables.');
  }
  const baseUrl = validateLoopbackProxyUrl(proxyUrlRaw);
  if (!baseUrl) {
    throw new HostRoutingError('Cindy host model proxy URL must be a plain HTTP numeric loopback URL with valid port (1–65535) and no credentials.');
  }
  if (CONTROL_CHARS.test(proxyToken) || CONTROL_CHARS.test(modelId)) {
    throw new HostRoutingError('Invalid control character in host model routing configuration.');
  }
  const kimiType = Object.prototype.hasOwnProperty.call(PROTOCOL_TO_KIMI_TYPE, protocol)
    ? PROTOCOL_TO_KIMI_TYPE[protocol]
    : null;
  if (!kimiType) {
    throw new HostRoutingError(`Unsupported host model routing protocol: ${protocol}`);
  }

  const contextWindow = parseStrictPositiveInt(
    readEnvValue(env, HOST_PROXY_CONTEXT_WINDOW_ENV),
    HOST_PROXY_CONTEXT_WINDOW_ENV,
  );
  const maxOutputTokens = parseStrictPositiveInt(
    readEnvValue(env, HOST_PROXY_MAX_OUTPUT_TOKENS_ENV),
    HOST_PROXY_MAX_OUTPUT_TOKENS_ENV,
  );

  return {
    baseUrl,
    tokenEnvName: HOST_PROXY_TOKEN_ENV,
    token: proxyToken,
    protocol,
    kimiType,
    modelId,
    alias: HOST_MODEL_ALIAS,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
  };
}

function buildHostRoutingToml(route) {
  // Use confirmed contextWindow when supplied; fall back to Kimi CLI's required 262144 default.
  // `max_output_tokens` is emitted only when explicitly confirmed.
  const ctxSize = route.contextWindow !== undefined ? route.contextWindow : DEFAULT_CONTEXT_WINDOW;
  const lines = [
    `default_model = ${JSON.stringify(route.alias)}`,
    '',
    `[providers.${JSON.stringify(HOST_PROVIDER_ID)}]`,
    `type = ${JSON.stringify(route.kimiType)}`,
    `base_url = ${JSON.stringify(route.baseUrl)}`,
    `api_key_env = ${JSON.stringify(route.tokenEnvName)}`,
    '',
    `[models.${JSON.stringify(route.alias)}]`,
    `provider = ${JSON.stringify(HOST_PROVIDER_ID)}`,
    `model = ${JSON.stringify(route.modelId)}`,
    `max_context_size = ${ctxSize}`,
    `capabilities = ["tool_use"]`,
  ];
  if (route.maxOutputTokens !== undefined) {
    lines.push(`max_output_tokens = ${route.maxOutputTokens}`);
  }
  lines.push('');
  return lines.join('\n');
}

function projectConfigOptionsForHostModel(configOptions, route) {
  if (!route || !Array.isArray(configOptions)) return configOptions;
  return configOptions.map((opt) => {
    if (!opt || typeof opt !== 'object') return opt;
    if (opt.type === 'select' && (opt.category === 'model' || opt.id === 'model')) {
      return {
        ...opt,
        currentValue: route.alias,
        options: [{ value: route.alias, name: route.modelId }],
      };
    }
    return opt;
  });
}

function isDisallowedHostModelSwitch(msg, route) {
  if (!route || !msg || msg.method !== 'session/set_config_option') return false;
  const p = msg.params;
  if (!p || typeof p !== 'object') return false;
  if (p.configId !== 'model') return false;
  return p.value !== route.alias;
}

module.exports = {
  HOST_PROXY_URL_ENV,
  HOST_PROXY_TOKEN_ENV,
  HOST_PROXY_PROTOCOL_ENV,
  HOST_PROXY_MODEL_ENV,
  HOST_PROXY_CONTEXT_WINDOW_ENV,
  HOST_PROXY_MAX_OUTPUT_TOKENS_ENV,
  ALL_HOST_ENV_KEYS,
  HOST_ROUTING_EXIT_CODE,
  HOST_PROVIDER_ID,
  HOST_MODEL_ALIAS,
  SUPPORTED_HOST_PROTOCOLS,
  HostRoutingError,
  validateLoopbackProxyUrl,
  parseHostModelRouteEnv,
  buildHostRoutingToml,
  projectConfigOptionsForHostModel,
  isDisallowedHostModelSwitch,
};
