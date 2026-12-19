// Which DingTalk app the user can authorize with. Cindy's server answers with
// the organizations that enabled DingTalk plugin authorization and whether
// Cindy's official DingTalk app is available. Only the opaque Cindy
// organization ID leaves this plugin; app secrets stay on the server and the
// page stores only the opaque handle as the OAuth client ID.
// Newer hosts name the discovery service for their environment (org-im-status);
// older hosts keep the fixed production URL.
const DT_DISCOVER_URL = 'https://feishu-hook.cindy.app/dingtalk/plugin/discover';
const DT_DISCOVER_HOSTS = new Set(['feishu-hook.cindy.app', 'feishu-hook-dev.cindy.com.cn']);
const DT_ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;
const DT_ORG_HANDLE = /^dorg_[A-Za-z0-9_-]{4,128}$/;
const DT_CLIENT_ID = /^[A-Za-z0-9_.-]{1,128}$/;
const DT_DISCOVERY_MS = 5 * 60 * 1000;
let dtDiscovery = null;

function orgLabel(value) {
  return cleanText(typeof value === 'string' ? value.replace(/\s+/g, ' ') : '', 64);
}

function discoverUrl(value) {
  if (typeof value !== 'string' || value.length > 256) return '';
  try {
    const url = new URL(value);
    const exact = url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.search &&
      !url.hash && url.pathname === '/dingtalk/plugin/discover' && DT_DISCOVER_HOSTS.has(url.hostname);
    return exact ? url.href : '';
  } catch { return ''; }
}

// The host's view of the organization DingTalk bot on this computer, or null on older hosts.
async function hostOrgIm() {
  let result;
  try { result = await cindy.request({ kind: 'org-im-status', provider: 'dingtalk' }); } catch { return null; }
  if (!object(result) || result.ok !== true) return null;
  return {
    discoverUrl: discoverUrl(result.discoverUrl),
    enabled: result.enabled === true,
    linked: result.linked === true,
    botName: orgLabel(result.botName),
  };
}

async function openOrgImSettings({ connect = false } = {}) {
  let result;
  try {
    result = await cindy.request({ kind: 'open-org-im-settings', provider: 'dingtalk', ...(connect ? { intent: 'connect' } : {}) });
  } catch { result = null; }
  if (object(result) && result.ok === true) return { opened: true };
  throw problem(result?.errorCode === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'UNSUPPORTED_CAPABILITY', '');
}

function parseDiscovery(data) {
  const orgs = [];
  for (const entry of Array.isArray(data?.orgs) ? data.orgs.slice(0, 8) : []) {
    if (!object(entry) || typeof entry.handle !== 'string' || !DT_ORG_HANDLE.test(entry.handle)) continue;
    orgs.push({
      handle: entry.handle, name: orgLabel(entry.name), botName: orgLabel(entry.botName),
      ...(typeof entry.clientId === 'string' && DT_CLIENT_ID.test(entry.clientId) ? { clientId: entry.clientId } : {}),
    });
  }
  const raw = data?.official;
  const official = object(raw) && raw.handle === 'official'
    ? { handle: 'official', name: orgLabel(raw.name), ...(typeof raw.clientId === 'string' && DT_CLIENT_ID.test(raw.clientId) ? { clientId: raw.clientId } : {}) }
    : null;
  return { orgs, official };
}

async function organizationId() {
  try {
    const id = (await hostContext()).organization?.id;
    return typeof id === 'string' && DT_ORG_ID.test(id) ? id : '';
  } catch { return ''; }
}

// { orgs, official, im, reachable }. A failed lookup keeps the last answer.
async function discoverApps(refresh = false) {
  const orgId = await organizationId();
  if (!refresh && dtDiscovery && dtDiscovery.orgId === orgId && Date.now() - dtDiscovery.at < DT_DISCOVERY_MS) return dtDiscovery.view;
  const im = await hostOrgIm();
  let parsed = null;
  try {
    const response = await cindy.fetch({
      url: im?.discoverUrl || DT_DISCOVER_URL, method: 'GET', auth: 'none', timeoutMs: 8000,
      headers: orgId ? { 'X-Cindy-Org-Id': orgId } : {},
    });
    if (response?.status === 200 && typeof response.body === 'string' && response.body.length <= 64 * 1024) {
      const data = jsonBody(response.body);
      if (object(data)) parsed = parseDiscovery(data);
    } else if (response?.status === 404) {
      parsed = { orgs: [], official: null };
    }
  } catch { /* An unreachable service says nothing about the organization. */ }
  const previous = dtDiscovery?.orgId === orgId ? dtDiscovery.view : null;
  const view = {
    ...(parsed ?? previous ?? { orgs: [], official: null }),
    reachable: parsed !== null,
    ...(im ? { im: { enabled: im.enabled, linked: im.linked, botName: im.botName } } : {}),
  };
  if (parsed) dtDiscovery = { orgId, at: Date.now(), view };
  return view;
}

function resetDiscovery() {
  dtDiscovery = null;
}

// The OAuth client ID of the app the account was authorized with, used to
// subscribe to the user's own message events. Personal apps store their
// AppKey; organization and official apps only when the server shares it.
async function eventClientId() {
  const kv = await readKv();
  if (typeof kv.clientId === 'string' && DT_CLIENT_ID.test(kv.clientId)) return kv.clientId;
  if (kv.authMode === 'org' || kv.authMode === 'official') {
    const view = await discoverApps(false).catch(() => null);
    const app = kv.authMode === 'official' ? view?.official : view?.orgs.find((org) => org.handle === kv.handle);
    if (app?.clientId) return app.clientId;
  }
  return '';
}
