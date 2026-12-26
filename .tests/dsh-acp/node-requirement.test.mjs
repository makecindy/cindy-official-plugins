// Run: node --test test/node-requirement.test.mjs
//
// The installer must pick a Node.js runtime that satisfies the engines requirement of
// @deepseek-ai/dsh (^24.22.3 || >=26.13.1), not an older 24.9+ runtime that npm would
// only warn about before the installed CLI fails its probe.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dsh-acp');
const require = createRequire(import.meta.url);
const { supportsDshNode } = require(path.join(root, 'cli-installer.cjs'));

describe('dsh Node.js runtime requirement', () => {
  test('accepts only the Node.js ranges declared by @deepseek-ai/dsh engines', () => {
    for (const version of ['24.22.3', '24.22.4', '24.23.0', '24.99.0', '26.13.1', '26.14.0', '27.0.0']) {
      assert.equal(supportsDshNode(version), true, version);
    }
    for (const version of ['24.9.0', '24.21.0', '24.22.2', '25.0.0', '25.9.0', '26.0.0', '26.13.0', 'v0.0.0', '', 'unknown']) {
      assert.equal(supportsDshNode(version), false, version);
    }
  });
});
