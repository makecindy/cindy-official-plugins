'use strict';

const tools = new Set(['environment', 'devices', 'device', 'viewer', 'app', 'screenshot', 'describe_ui',
  'tap', 'swipe', 'press', 'type_text', 'logs', 'wait_for', 'import_media']);

async function invoke(method, params) {
  const response = await cindy.node.request({ method, params, timeoutMs: 120000 });
  if (!response.ok) throw new Error('Worker unavailable. Check the device before retrying.');
  const result = response.result;
  const viewer = method === 'viewer' ? result : result.viewer;
  if (result.ok && viewer?.url) {
    const url = viewer.url;
    delete viewer.url;
    try {
      const sessionId = params.session_context?.session_id;
      const opened = await cindy.preview({ url, reuseExisting: true, ...(sessionId ? { sessionId } : {}) });
      viewer.previewOpened = !!opened.ok;
    } catch {
      viewer.previewOpened = false;
    }
    if (!viewer.previewOpened) {
      result.outcome = 'partial';
      result.nextAction = 'Open a chat and reopen the viewer for this device. Do not repeat the previous action.';
    }
  }
  return result;
}

cindy.onHostMessage(async msg => {
  if (msg.type !== 'tool-call') return;
  const envelope = { type: 'tool-result', callId: msg.callId };
  if (!tools.has(msg.tool)) {
    return cindy.send({ ...envelope, ok: false, errorCode: 'UNKNOWN_TOOL', message: 'Unknown tool (not_executed).' });
  }
  let payload;
  try {
    const { _modelImages: images, ...result } = await invoke(msg.tool, { ...msg.args, _inline: true });
    payload = result.ok ? { ok: true, result, ...(images ? { images } : {}) }
      : { ok: false, errorCode: result.errorCode, message: result.message + ' (execution: ' + result.execution + ')' };
  } catch {
    payload = { ok: false, errorCode: 'WORKER_FAILED', message: 'Execution unknown. Check the device before retrying.' };
  }
  return cindy.send({ ...envelope, ...payload });
});

const page = new BroadcastChannel('cindy-android-lite');
const actions = {
  plan: m => invoke('wasm_android_plan', { cpus: m.cpus }),
  install: m => invoke('wasm_android_install', { planId: m.planId, acceptLicenses: m.acceptLicenses === true }),
  clear: () => invoke('wasm_android_clear_cache', {}),
  status: () => invoke('wasm_android_status', {}),
  devices: () => invoke('devices', {}),
  create: m => invoke('device', { action: 'create', name: m.name }),
  boot: m => invoke('device', { action: 'boot', udid: m.udid, browser: m.browser }),
  open: m => invoke('viewer', { action: 'open', udid: m.udid, browser: m.browser }),
  shutdown: m => invoke('device', { action: 'shutdown', udid: m.udid }),
};
page.onmessage = async ({ data: m }) => {
  if (typeof m?.id !== 'string') return;
  if (m.type === 'ping') return page.postMessage({ type: 'ready', id: m.id });
  if (m.type !== 'request' || !Object.hasOwn(actions, m.action)) return;
  let result;
  try { result = await actions[m.action](m); }
  catch { result = { ok: false, execution: 'unknown' }; }
  page.postMessage({ type: 'response', id: m.id, result });
};
