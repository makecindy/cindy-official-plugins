// Settings page ↔ runtime. The page has no network access; it asks the runtime.
const channel = new BroadcastChannel('dingtalk');
const settingsRequests = new Set();

async function testConnection() {
  const profile = await mcpData('contact', 'get_current_user_profile', {}).catch(async (error) => {
    throw await explainAuthFailure(error);
  });
  const name = (function find(value, depth = 0) {
    if (!object(value) || depth > 3) return '';
    for (const key of ['name', 'nick', 'userName']) if (typeof value[key] === 'string' && value[key].trim()) return cleanText(value[key], 60);
    for (const nested of Object.values(value)) { const found = find(nested, depth + 1); if (found) return found; }
    return '';
  })(profile);
  let access = null;
  try { access = await accessStatus(); } catch { /* The profile call already proved access. */ }
  return { name, access: access ?? { enabled: true, reason: 'enabled' } };
}

const settingsActions = {
  'org-discover': () => discoverApps(true),
  'org-open-im': (data) => openOrgImSettings({ connect: data?.connect === true }),
  'test-connection': () => testConnection(),
  'access-status': () => accessStatus(),
  'access-admins': () => dtRequest('access/admins'),
  'access-apply': (data) => dtRequest('access/apply', { adminStaffId: textField(data.adminStaffId, 'adminStaffId', 64) }),
  'account-changed': async () => { await DingtalkFollow.stopAll(); return { ok: true }; },
};

channel.onmessage = async ({ data }) => {
  if (typeof data?.reqId !== 'string' || data.reqId.length > 64 || !Object.hasOwn(settingsActions, data.type) ||
      settingsRequests.has(data.reqId)) return;
  settingsRequests.add(data.reqId);
  // The page resends until the runtime wakes; answer each request once.
  if (settingsRequests.size > 100) settingsRequests.delete(settingsRequests.values().next().value);
  let result;
  try { result = await settingsActions[data.type](data); }
  catch (error) { result = failureResult(error); }
  channel.postMessage({ type: data.type + '-result', reqId: data.reqId, result });
};

cindy.onHostMessage(async (msg) => {
  if (msg?.type === 'host-context-changed') {
    resetDiscovery();
    await refreshLocale();
    channel.postMessage({ type: 'host-context-changed' });
    return;
  }
  if (msg?.type !== 'tool-call') {
    try { await DingtalkFollow.onHostMessage(msg); } catch { /* Best-effort routine or card event. */ }
    return;
  }
  let result;
  try {
    if (msg.tool === 'list_tools') result = await handleListTools(msg.args, msg.callId);
    else if (msg.tool === 'call_tool') result = await callTool(msg.args, msg.callId);
    else if (DingtalkFollow.handles(msg.tool)) result = await DingtalkFollow.handleTool(msg);
    else if (DingtalkHelp.handles(msg.tool)) result = await DingtalkHelp.handle(msg);
    else result = { ok: false, errorCode: 'UNKNOWN_TOOL', message: '未声明的钉钉工具。' };
  } catch (error) {
    result = failureResult(error);
  }
  await cindy.send({ type: 'tool-result', ok: true, callId: msg.callId, result });
});

void refreshLocale();
