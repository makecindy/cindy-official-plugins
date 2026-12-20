import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildHostModelPatch,
  prepareLaunchDir,
  removeLaunchDir,
  resolveHostModelRoute,
  launchArgsFor,
} from '../../dsh-acp/dsh-host-routing.js';

describe('dsh host-model routing', () => {
  test('requires a complete loopback route and maps both OpenAI protocols', () => {
    assert.deepEqual(resolveHostModelRoute({}), { active: false });
    assert.equal(resolveHostModelRoute({ CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:1' }).ok, false);
    const route = resolveHostModelRoute({
      CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:43123/v1/',
      CINDY_HOST_MODEL_PROXY_TOKEN: 'token',
      CINDY_HOST_MODEL_PROTOCOL: 'openai-chat',
      CINDY_HOST_MODEL_ID: 'deepseek-v4',
      CINDY_HOST_MODEL_CONTEXT_WINDOW: '128000',
      CINDY_HOST_MODEL_MAX_OUTPUT_TOKENS: '4096',
    });
    assert.deepEqual(route.route, {
      protocol: 'openai-chat', api: 'openai-completions', baseUrl: 'http://127.0.0.1:43123/v1',
      modelId: 'deepseek-v4', contextWindow: 128000, maxOutputTokens: 4096,
    });
    assert.equal(resolveHostModelRoute({
      CINDY_HOST_MODEL_PROXY_URL: 'http://127.0.0.1:1',
      CINDY_HOST_MODEL_PROXY_TOKEN: 'token',
      CINDY_HOST_MODEL_PROTOCOL: 'anthropic-messages',
    }).ok, false);
  });

  test('writes a private per-launch patch and removes it', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-host-test-'));
    const dir = prepareLaunchDir({ api: 'openai-responses', baseUrl: 'http://127.0.0.1:43123/v1' }, tmp);
    const patch = fs.readFileSync(path.join(dir, 'host-model.patch.yml'), 'utf8');
    assert.match(patch, /dsh-llm-pi-ai\/provider/);
    assert.match(patch, /openai-responses/);
    assert.deepEqual(launchArgsFor(), ['--profile', 'acp', '--patch', 'host-model.patch.yml']);
    removeLaunchDir(dir);
    assert.equal(fs.existsSync(dir), false);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test('quotes patch values as YAML-safe scalars', () => {
    const patch = buildHostModelPatch({ api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1' });
    assert.match(patch, /apiKeyEnv: "CINDY_HOST_MODEL_PROXY_TOKEN"/);
    assert.match(patch, /baseURL: "http:\/\/127\.0\.0\.1:1\/v1"/);
  });
});
