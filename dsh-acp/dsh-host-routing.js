'use strict';

/**
 * Host-model routing for the ACP entry (`dsh-acp.js`).
 *
 * When a task runs DeepSeek Harness as an engine for one of Cindy's own host models
 * (for example a Magpie model), Cindy starts the entry process with an ephemeral
 * loopback model proxy and these environment variables:
 *
 *   CINDY_HOST_MODEL_PROXY_URL       proxy base URL (already ending in /v1 for OpenAI protocols)
 *   CINDY_HOST_MODEL_PROXY_TOKEN     per-session credential, also used as the route's API key
 *   CINDY_HOST_MODEL_PROTOCOL        negotiated upstream protocol (openai-chat / openai-responses)
 *   CINDY_HOST_MODEL_ID              upstream wire model id
 *   CINDY_HOST_MODEL_CONTEXT_WINDOW  optional, confirmed context window in tokens
 *   CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS optional, confirmed output cap in tokens
 *
 * dsh has no environment variable for a provider route, so this module writes a
 * per-launch `--patch` overlay into a private temporary directory. The overlay adds
 * one `@deepseek-ai/dsh-llm-pi-ai/provider` route that talks to the proxy and sets
 * the ACP profile's default provider/model to it. The user's `~/.dsh` profile and
 * providers are never changed; the directory is removed when the process exits.
 *
 * Nothing fails open: a partial or unsupported host-route environment stops the
 * launch instead of silently falling back to the user's own DeepSeek account.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PROXY_URL_ENV = 'CINDY_HOST_MODEL_PROXY_URL';
const PROXY_TOKEN_ENV = 'CINDY_HOST_MODEL_PROXY_TOKEN';
const PROTOCOL_ENV = 'CINDY_HOST_MODEL_PROTOCOL';
const MODEL_ID_ENV = 'CINDY_HOST_MODEL_ID';
const CONTEXT_WINDOW_ENV = 'CINDY_HOST_MODEL_CONTEXT_WINDOW';
const MAX_OUTPUT_TOKENS_ENV = 'CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS';

const HOST_ENV_NAMES = Object.freeze([
  PROXY_URL_ENV,
  PROXY_TOKEN_ENV,
  PROTOCOL_ENV,
  MODEL_ID_ENV,
  CONTEXT_WINDOW_ENV,
  MAX_OUTPUT_TOKENS_ENV,
]);

/**
 * Cindy protocol ids this bridge can serve, and the dsh pi-ai `api` value each maps to.
 * The proxy base URL already carries `/v1` for both OpenAI protocols, and pi-ai appends
 * `/chat/completions` or `/responses` to it.
 */
const PROTOCOLS = Object.freeze({
  'openai-chat': Object.freeze({ api: 'openai-completions' }),
  'openai-responses': Object.freeze({ api: 'openai-responses' }),
});

/** The protocols this plugin declares to Cindy (kept in ghost.json and main.js in sync). */
const HOST_MODEL_PROTOCOLS = Object.freeze(Object.keys(PROTOCOLS));

/** dsh pi-ai reasoning levels, matching the Cindy effort ids the host proxy can send. */
const REASONING_LEVELS = Object.freeze(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

const ROUTE_PROVIDER_ID = 'cindy-host';
const ROUTE_MODEL_ID = 'cindy-host-model';
const ROUTE_MODEL_NAME = 'Cindy host model';
const PATCH_FILE = 'host-model.patch.yml';
const LAUNCH_ARGS = Object.freeze(['--profile', 'acp', '--patch', PATCH_FILE]);
const TEMP_PREFIX = 'cindy-dsh-host-';
const MAX_TOKEN_LENGTH = 4096;
const MAX_MODEL_ID_LENGTH = 512;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

function textEnv(env, name) {
  const value = env && env[name];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function positiveTokens(value) {
  if (value === undefined) return { ok: true, value: undefined };
  if (!/^[1-9]\d{0,12}$/.test(value)) return { ok: false };
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? { ok: true, value: parsed } : { ok: false };
}

function hasControlChar(value) {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f]/.test(value);
}

function parseLoopbackProxyUrl(raw) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, error: 'Invalid host model proxy URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Host model proxy URL must be HTTP(S).' };
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    return { ok: false, error: 'Host model proxy URL must point to the local loopback address.' };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, error: 'Host model proxy URL must not carry credentials, a query or a fragment.' };
  }
  const baseUrl = parsed.toString().replace(/\/+$/, '');
  if (!baseUrl) return { ok: false, error: 'Invalid host model proxy URL.' };
  return { ok: true, baseUrl };
}

/**
 * Reads Cindy's host-model proxy environment.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ active: false } | { active: true, ok: false, error: string } | { active: true, ok: true, route: { protocol: string, api: string, baseUrl: string, modelId?: string, contextWindow?: number, maxOutputTokens?: number } }}
 */
function resolveHostModelRoute(env = process.env) {
  const rawUrl = textEnv(env, PROXY_URL_ENV);
  const token = textEnv(env, PROXY_TOKEN_ENV);
  const rawProtocol = textEnv(env, PROTOCOL_ENV);
  const rawModelId = textEnv(env, MODEL_ID_ENV);
  const rawContext = textEnv(env, CONTEXT_WINDOW_ENV);
  const rawMaxOutput = textEnv(env, MAX_OUTPUT_TOKENS_ENV);

  const present = [rawUrl, token, rawProtocol, rawModelId, rawContext, rawMaxOutput].some((value) => value !== undefined);
  if (!present) return { active: false };

  if (!rawUrl || !token || !rawProtocol) {
    return {
      active: true,
      ok: false,
      error: 'Incomplete host model proxy configuration (missing URL, token or protocol).',
    };
  }
  if (token.length > MAX_TOKEN_LENGTH || hasControlChar(token)) {
    return { active: true, ok: false, error: 'Invalid host model proxy token.' };
  }
  const protocol = rawProtocol.toLowerCase();
  const descriptor = Object.prototype.hasOwnProperty.call(PROTOCOLS, protocol) ? PROTOCOLS[protocol] : null;
  if (!descriptor) {
    return { active: true, ok: false, error: `Unsupported host model protocol for DeepSeek Harness: ${rawProtocol}` };
  }
  const parsedUrl = parseLoopbackProxyUrl(rawUrl);
  if (!parsedUrl.ok) return { active: true, ok: false, error: parsedUrl.error };

  if (rawModelId !== undefined && (rawModelId.length > MAX_MODEL_ID_LENGTH || hasControlChar(rawModelId))) {
    return { active: true, ok: false, error: 'Invalid host model id.' };
  }
  const contextWindow = positiveTokens(rawContext);
  if (!contextWindow.ok) return { active: true, ok: false, error: 'Invalid host model context window.' };
  const maxOutputTokens = positiveTokens(rawMaxOutput);
  if (!maxOutputTokens.ok) return { active: true, ok: false, error: 'Invalid host model max output tokens.' };

  return {
    active: true,
    ok: true,
    route: {
      protocol,
      api: descriptor.api,
      baseUrl: parsedUrl.baseUrl,
      ...(rawModelId !== undefined ? { modelId: rawModelId } : {}),
      ...(contextWindow.value !== undefined ? { contextWindow: contextWindow.value } : {}),
      ...(maxOutputTokens.value !== undefined ? { maxOutputTokens: maxOutputTokens.value } : {}),
    },
  };
}

function yamlString(value) {
  // JSON string escapes are valid YAML double-quoted scalars.
  return JSON.stringify(String(value));
}

/**
 * Builds the per-launch dsh overlay. A provider row (`@deepseek-ai/dsh-llm-pi-ai/provider`)
 * adds the host route beside the user's own providers instead of replacing the dictionary;
 * the `acp` override only changes the default provider/model for this process.
 *
 * @param {{ protocol: string, api: string, baseUrl: string, contextWindow?: number, maxOutputTokens?: number }} route
 * @returns {string}
 */
function buildHostModelPatch(route) {
  const modelId = route.modelId || ROUTE_MODEL_ID;
  const lines = [
    '# Generated per launch by Cindy host-model routing. Do not edit; removed with the launch.',
    '- insert:',
    '    - id: llm-pi-ai-cindy-host',
    '      name: "@deepseek-ai/dsh-llm-pi-ai/provider"',
    '      config:',
    `        provider: ${yamlString(ROUTE_PROVIDER_ID)}`,
    `        displayName: ${yamlString(ROUTE_MODEL_NAME)}`,
    `        apiKeyEnv: ${yamlString(PROXY_TOKEN_ENV)}`,
    `        api: ${yamlString(route.api)}`,
    `        baseURL: ${yamlString(route.baseUrl)}`,
    '        models:',
    `          - id: ${yamlString(modelId)}`,
    `            name: ${yamlString(ROUTE_MODEL_NAME)}`,
  ];
  if (route.contextWindow !== undefined) lines.push(`            contextWindow: ${route.contextWindow}`);
  if (route.maxOutputTokens !== undefined) lines.push(`            maxTokens: ${route.maxOutputTokens}`);
  lines.push('            reasoningEfforts:');
  for (const level of REASONING_LEVELS) lines.push(`              ${level}: ${yamlString(level)}`);
  lines.push(
    '- id: acp',
    '  config:',
    `    provider: ${yamlString(ROUTE_PROVIDER_ID)}`,
    `    model: ${yamlString(modelId)}`,
    '',
  );
  return lines.join('\n');
}

/**
 * Creates a private directory holding this launch's host-model overlay and returns its path.
 * The caller passes it as dsh's working directory and removes it when the process exits.
 */
function prepareLaunchDir(route, tmpRoot) {
  const dir = fs.mkdtempSync(path.join(tmpRoot || os.tmpdir(), TEMP_PREFIX));
  try {
    fs.writeFileSync(path.join(dir, PATCH_FILE), buildHostModelPatch(route), { encoding: 'utf8', mode: 0o600 });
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
    // best effort: a private temporary directory
  }
}

function launchArgsFor() {
  return LAUNCH_ARGS;
}

module.exports = {
  PROXY_URL_ENV,
  PROXY_TOKEN_ENV,
  PROTOCOL_ENV,
  MODEL_ID_ENV,
  CONTEXT_WINDOW_ENV,
  MAX_OUTPUT_TOKENS_ENV,
  HOST_ENV_NAMES,
  HOST_MODEL_PROTOCOLS,
  REASONING_LEVELS,
  ROUTE_PROVIDER_ID,
  ROUTE_MODEL_ID,
  PATCH_FILE,
  resolveHostModelRoute,
  buildHostModelPatch,
  prepareLaunchDir,
  removeLaunchDir,
  launchArgsFor,
};
