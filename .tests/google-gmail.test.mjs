import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const read = file => readFileSync(new URL(`../google-gmail/${file}`, import.meta.url), 'utf8');

test('google-gmail exposes a declarative REST contract with no gog binary dependency', () => {
  const manifest = JSON.parse(read('ghost.json'));
  assert.equal(manifest.schemaVersion, 3);
  assert.equal(manifest.minCindyVersion, '0.1.137', 'Node host.call and handoff storage require Cindy 0.1.137');
  assert.deepEqual(manifest.agent.hostTools, ['storage']);
  assert.equal(Object.hasOwn(manifest, 'slots'), false);
  assert.equal(Object.hasOwn(manifest, 'manuals'), false);
  assert.equal(manifest.sessionContext, true);
  assert.equal(manifest.mail, true);
  assert.equal(manifest.node.entry, 'node/gmail.cjs');
  assert.deepEqual(manifest.node.secretBindings[0].methods, ['gmail', 'compose']);
  assert.equal(manifest.node.secretBindings[0].key, 'gmail_access_token');

  const secret = manifest.network.secrets.find(item => item.source === 'oauth');
  assert.equal(secret.oauth.clientId, '948713214926-onmd8lp4prlfl78qppbfjpl568mc504r.apps.googleusercontent.com');
  assert.equal(manifest.node.secretBindings[0].oauthSecret, secret.key);
  assert.deepEqual(secret.oauth.scopes, [
    'openid',
    'https://www.googleapis.com/auth/userinfo.email',
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/userinfo.profile',
    'https://www.googleapis.com/auth/contacts',
    'https://www.googleapis.com/auth/contacts.other.readonly',
    'https://www.googleapis.com/auth/directory.readonly',
  ]);
  assert.equal(secret.oauth.identity.avatarPath, 'picture');
  assert.ok(secret.inject.hosts.includes('gmail.googleapis.com'));
  assert.ok(secret.inject.hosts.includes('people.googleapis.com'));

  // No bundled binary declarations, vendor/gog payloads or CLI manuals remain.
  for (const removed of ['binary-dependencies.json', 'vendor/gog', 'node/gog.cjs', 'manual/gog']) {
    assert.equal(existsSync(new URL(`../google-gmail/${removed}`, import.meta.url)), false, removed);
  }

  // ghost_info projects only name, description and parameters to the model.
  const tools = manifest.tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
  assert.deepEqual(tools.map(tool => tool.name), ['gmail_read_message', 'gmail', 'gmail_accounts', 'gmail_contacts']);
  for (const tool of manifest.tools) {
    assert.equal(Object.hasOwn(tool, 'inputSchema'), false, tool.name);
  }

  const gmail = tools.find(tool => tool.name === 'gmail');
  assert.deepEqual(gmail.parameters.required, ['action']);
  assert.equal(gmail.parameters.additionalProperties, false);
  const actions = gmail.parameters.properties.action.enum;
  assert.deepEqual(actions, [
    'search', 'read', 'read_thread', 'download_attachment',
    'list_labels', 'create_label', 'modify_labels', 'trash',
    'list_drafts', 'get_draft', 'draft', 'reply_all', 'reply', 'forward',
    'update_draft', 'delete_draft', 'send_draft',
  ]);
  // Never expose quote-suppression or direct-send bypass switches to the model.
  for (const forbidden of ['no-quote', 'no_quote', 'quote', 'reply-mode', 'reply_mode', 'skip-attachments', 'attachments']) {
    assert.equal(Object.hasOwn(gmail.parameters.properties, forbidden), false, forbidden);
  }
  assert.equal(gmail.parameters.properties.attachment_paths.type, 'array');
  assert.equal(gmail.parameters.properties.cindy_handoff_files.type, 'array');
  assert.equal(gmail.parameters.properties.inline_images.type, 'array');
  assert.match(gmail.parameters.properties.account.description, /Multiple accounts require an explicit choice/);

  const reader = tools.find(tool => tool.name === manifest.mailReader.tool);
  assert.equal(reader.parameters.properties.url.type, 'string');
  assert.deepEqual(reader.parameters.required, ['url']);
  assert.equal(reader.parameters.additionalProperties, false);

  const main = read('main.js');
  // Host-managed attachment preview fetches are allowed; credentials remain
  // Host-owned. The compose tests verify the selected authAccount at runtime.
  assert.doesNotMatch(main, /gmail_access_token|gog_access_token|Bearer\s|Authorization\s*:/);
  assert.match(main, /cindy\.node\.request/);

  const english = JSON.parse(read('locales/en.json'));
  for (const locale of ['zh-CN', 'ja', 'ko']) {
    const localized = JSON.parse(read(`locales/${locale}.json`));
    for (const name of ['gmail_read_message', 'gmail', 'gmail_accounts', 'gmail_contacts']) {
      assert.notEqual(localized.tools[name].description, english.tools[name].description, `${locale}.${name}`);
    }
  }
});

import './google-gmail-accounts.test.mjs';
import './google-gmail-worker.test.mjs';
import './google-gmail-packaging.test.mjs';
import './google-gmail-compose.test.mjs';
import './google-gmail-contacts.test.mjs';
import './google-gmail-localization.test.mjs';
