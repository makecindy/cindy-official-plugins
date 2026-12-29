'use strict';

const readline = require('node:readline');
const { createHash } = require('node:crypto');
const { configStatus, stateFilename } = require('./paths.cjs');
const { startExternal, deliver } = require('./commands.cjs');
const { receiveEvent } = require('./receive.cjs');

const { openProducer, dispatchReserved } = require('./producer-counters.cjs');

const eventNames = new Set(['TaskStateChanged', 'SelectedSessionChanged', 'HarnessEvent']);
let busy = false;

function fail(code) {
  throw Object.assign(new Error(code), { hookCode: code });
}

const signature = hook => JSON.stringify([hook.command, hook.args ?? []]);
// Only opaque registration identities cross the IPC boundary.
const commandId = hook => createHash('sha256').update(signature(hook)).digest('hex');

function matchingCommands(config, event, audience) {
  const name = event.hook_event_name;
  const groups = Object.hasOwn(config.hooks, name) ? config.hooks[name] : [];
  let strictSelections;
  let separateCommands = false;
  if (audience) {
    const legacyCommands = groups => (groups ?? []).flatMap(group => group.hooks)
      .filter(hook => hook.selectionWithdrawal !== true).map(signature);
    strictSelections = new Set(legacyCommands(config.hooks.SelectedSessionChanged));
    const taskCommands = new Set(legacyCommands(config.hooks.TaskStateChanged));
    // Some integrations register different executables for selection and task
    // events but share one display. If they cannot be paired, protect that display.
    separateCommands = [...strictSelections].some(command => !taskCommands.has(command));
  }
  const withdrawal = name === 'SelectedSessionChanged' && event.selectionStatus != null;
  const commands = [];
  for (const group of groups) {
    for (const hook of group.hooks) {
      const enhanced = hook.selectionWithdrawal === true;
      const followsV1 = separateCommands || strictSelections?.has(signature(hook));
      if (withdrawal && !enhanced) continue;
      if (audience === 'legacy-foreground' && (enhanced || !followsV1)) continue;
      if (audience === 'unheld' && !enhanced && followsV1) continue;
      commands.push(hook);
    }
  }
  return commands;
}

async function deliverBuiltin(stateFile, event, timeout) {
  const waitMs = Math.min(2500, timeout);
  try {
    await receiveEvent(stateFile, event, waitMs);
  } catch (err) {
    if (err?.hookCode) throw err;
    fail(timeout < 2500 && err?.message === 'Receiver state lock unavailable' ? 'HOOK_TIMEOUT' : 'HOOK_FAILED');
  }
}

async function dispatch({ event, audience, eligibleCommands, onlyCommands }, { config, source, cwd, v1Executables }, builtinStateFile) {
  if (event?.v !== 1 || !eventNames.has(event.hook_event_name)) fail('INVALID_EVENT');
  const input = Buffer.from(JSON.stringify(event), 'utf8');
  if (input.length > 16384) fail('EVENT_TOO_LARGE');
  const builtin = source === 'builtin';
  const commands = matchingCommands(config, event, audience);
  if (!commands.length) return { ok: true, delivered: 0 };
  const deadline = Date.now() + 16000;
  let stateFilePromise;
  let delivered = 0;
  let failed = 0;
  const deferred = new Set();
  const failedSelections = [];
  let legacySelectionUncertain = false;
  let code;
  for (const hook of commands) {
    const id = commandId(hook);
    if (onlyCommands && !onlyCommands.includes(id)) continue;
    if (eligibleCommands && !eligibleCommands.includes(id)) {
      deferred.add(id);
      continue;
    }
    const { command } = hook;
    const args = hook.args ?? [];
    try {
      let stateFile;
      if (builtin) {
        stateFile = builtinStateFile ?? await (stateFilePromise ??= stateFilename(true));
      } else if (args.includes('${stateFile}')) {
        stateFilePromise ??= stateFilename(false);
        stateFile = await stateFilePromise;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) fail('HOOK_TIMEOUT');
      if (builtin) {
        if (command !== 'cindy:receiver') fail('HOST_CHILD_UNAVAILABLE');
        await deliverBuiltin(stateFile, JSON.parse(input.toString('utf8')), Math.min(4000, remaining));
      } else {
        const start = () => {
          const file = event.hook_event_name === 'HarnessEvent' ? command : v1Executables?.get(command) ?? command;
          return startExternal(file, args.map(arg => arg === '${stateFile}' ? stateFile : arg), cwd);
        };
        await deliver(start, false, input, Math.min(4000, remaining));
      }
      delivered++;
    } catch (err) {
      failed++;
      if (event.hook_event_name === 'SelectedSessionChanged') failedSelections.push(hook);
      if (event.hook_event_name === 'SelectedSessionChanged' && hook.selectionWithdrawal !== true &&
          config.hooks.TaskStateChanged?.some(group => group.hooks.some(task => task.selectionWithdrawal !== true))) {
        legacySelectionUncertain = true;
      }
      code ??= err.hookCode || 'HOOK_FAILED';
    }
  }
  const result = failed ? { ok: false, code, failed, delivered } : { ok: true, delivered };
  if (deferred.size) result.deferredCommands = [...deferred];
  if (failedSelections.length) {
    result.failedSelections = failedSelections.map(commandId);
    result.selectionCommands = commands.map(commandId);
  }
  if (legacySelectionUncertain) result.legacySelectionUncertain = true;
  return result;
}

function reply(id, content) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...content }) + '\n');
}

readline.createInterface({ input: process.stdin }).on('line', async line => {
  let request;
  try { request = JSON.parse(line); }
  catch { return reply(null, { error: { code: -32700, message: 'Parse error' } }); }
  if (request?.method === 'config_status') {
    const result = await configStatus(request.params?.configPath);
    return reply(request.id, { result });
  }
  if (request?.method === 'counter_open') {
    // A replacement page may start while its predecessor is still in dispatch.
    // The filesystem lease orders these operations, even in different workers.
    try { return reply(request.id, { result: await openProducer(request.params ?? {}) }); }
    catch (err) { return reply(request.id, { result: { ok: false, code: err.hookCode || 'COUNTER_STORE_UNAVAILABLE', delivered: 0 } }); }
  }
  if (request?.method !== 'dispatch') return reply(request?.id, { error: { code: -32601, message: 'Method not found' } });
  if (busy) return reply(request.id, { result: { ok: false, code: 'DISPATCH_BUSY', delivered: 0 } });
  busy = true;
  try {
    const params = request.params ?? {};
    const result = await dispatchReserved(params, dispatch);
    reply(request.id, { result });
  }
  catch (err) { reply(request.id, { result: { ok: false, code: err.hookCode || 'CONFIG_UNAVAILABLE', delivered: 0 } }); }
  finally { busy = false; }
});
