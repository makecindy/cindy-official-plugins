import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..', '..', 'kiro-acp');

test('model catalog retains the newest request when an older query finishes later', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiro-catalog-order-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = {
    resolve: require.resolve(path.join(root, 'resolve-kiro.js')),
    account: require.resolve(path.join(root, 'kiro-account-dir.js')),
    models: require.resolve(path.join(root, 'kiro-models.js')),
    queries: require.resolve(path.join(root, 'model-queries.js')),
  };
  const resolveMod = require(files.resolve);
  const accountMod = require(files.account);
  const modelsMod = require(files.models);
  const saved = {
    resolve: { ...resolveMod },
    account: { ...accountMod },
    models: { ...modelsMod },
  };
  const originalQueries = require.cache[files.queries];
  t.after(() => {
    Object.assign(resolveMod, saved.resolve);
    Object.assign(accountMod, saved.account);
    Object.assign(modelsMod, saved.models);
    if (originalQueries) require.cache[files.queries] = originalQueries;
    else delete require.cache[files.queries];
  });
  const kiroPath = path.join(dir, 'kiro-bin');
  let seed = 0;
  let releaseOld;
  let oldStartedResolve;
  const oldStarted = new Promise((resolve) => { oldStartedResolve = resolve; });
  let phase = 'seed';
  Object.assign(resolveMod, {
    resolveKiroLaunchChoice: () => ({ path: kiroPath }),
    probeAuthStatus: async () => ({ state: 'signed-in', identity: 'account@example.test' }),
  });
  Object.assign(accountMod, {
    accountDirProblem: () => null,
    buildAccountEnv: () => ({}),
    cindyStoreDirOf: () => dir,
    hasVerifiedIsolatedSignIn: () => true,
  });
  Object.assign(modelsMod, {
    listModels: async (params) => {
      if (phase === 'seed') {
        seed += 1;
        const id = seed === 1 ? 'S1' : 'S2';
        return { supported: true, sessionId: id, models: [{ id: 'seed-' + id, name: 'seed-' + id }] };
      }
      if (params && params.sessionId === 'S1') {
        oldStartedResolve();
        await new Promise((resolve) => { releaseOld = resolve; });
        return { supported: true, sessionId: 'S1', models: [{ id: 'old', name: 'old' }] };
      }
      return { supported: true, sessionId: 'S2', models: [{ id: 'new', name: 'new' }] };
    },
  });
  delete require.cache[files.queries];
  const { createModelQueries } = require(files.queries);
  const queries = createModelQueries(() => {}, () => 'fingerprint');
  const scope = queries.begin(dir);
  queries.observe(scope, kiroPath, { state: 'signed-in', identity: 'account@example.test' }, true);
  await queries.query({ accountDir: dir });
  await queries.query({ accountDir: dir, sessionId: 'S2' });
  phase = 'race';
  const first = queries.query({ accountDir: dir, sessionId: 'S1' });
  await oldStarted;
  const second = await queries.query({ accountDir: dir, sessionId: 'S2' });
  assert.equal(second.supported, true);
  assert.equal(queries.catalogOf(dir).models[0].id, 'new');
  releaseOld();
  const late = await first;
  assert.equal(late.supported, true);
  assert.deepEqual(queries.catalogOf(dir).models.map((model) => model.id), ['new']);
});
