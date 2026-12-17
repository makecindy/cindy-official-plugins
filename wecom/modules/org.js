// Organization WeCom bot discovery. A Cindy organization can have a shared WeCom
// smart bot hosted by Cindy's server. That bot is only for chatting with Cindy
// and dispatching tasks: office data reached through a bot always acts as the
// person who authorized it, and WeCom allows one long connection per bot, which
// the organization server holds. Only the opaque organization ID leaves this
// plugin; the server answers with display names and a SHA-256 of the BotID.
// Personal accounts, older hosts and a service without organization bots (404)
// mean "no org bot". A lookup that fails (timeout, 5xx, malformed answer) keeps
// the last answer for the organization, saved on disk, so a shared bot that was
// identified once stays protected across cache expiry and restarts.
// Newer hosts name the discovery service for their environment and say whether
// this computer is linked to the organization bot; older hosts keep the fixed URL.
const ORG_DISCOVER_URL = 'https://feishu-hook.cindy.app/wecom/plugin/discover';
const ORG_DISCOVER_HOSTS = new Set(['feishu-hook.cindy.app', 'feishu-hook-dev.cindy.com.cn']);
const ORG_DISCOVERY_PATH = 'org/discovery.json';
const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ORG_FINGERPRINT = /^[a-f0-9]{64}$/;
const ORG_CACHE_MS = 5 * 60 * 1000;
const ORG_RETRY_MS = 60 * 1000;
const ORG_BODY_LIMIT = 64 * 1024;
const ORG_BOT_OFFICE = '本机连接的是组织共享的企业微信机器人，不能用它读写办公数据：会以它的创建者身份操作。请在插件设置断开它，扫码连接你自己的机器人。';
let orgCache = null;
const orgFingerprints = new Map();

function orgLabel(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64).trim();
}

function parseOrgList(list) {
  const orgs = [];
  for (const entry of list.slice(0, 8)) {
    if (!object(entry) || typeof entry.botIdSha256 !== 'string' || !ORG_FINGERPRINT.test(entry.botIdSha256)) continue;
    orgs.push({ name: orgLabel(entry.name), botName: orgLabel(entry.botName), botIdSha256: entry.botIdSha256 });
  }
  return orgs;
}

// '' = personal account or a host without organizations; null = the host could not answer now.
async function currentOrganizationId() {
  try {
    const id = (await hostContext()).organization?.id;
    return typeof id === 'string' && ORG_ID.test(id) ? id : '';
  } catch { return null; }
}

// Only a known Cindy discovery endpoint is accepted from the host.
function orgDiscoverUrl(value) {
  if (typeof value !== 'string' || value.length > 256) return '';
  try {
    const url = new URL(value);
    const exact = url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.search &&
      !url.hash && url.pathname === '/wecom/plugin/discover' && ORG_DISCOVER_HOSTS.has(url.hostname);
    return exact ? url.href : '';
  } catch { return ''; }
}

// The host's view of the organization WeCom bot on this computer, or null on older hosts.
async function hostOrgIm() {
  let result;
  try { result = await cindy.request({ kind: 'org-im-status', provider: 'wecom' }); } catch { return null; }
  if (!object(result) || result.ok !== true) return null;
  return {
    discoverUrl: orgDiscoverUrl(result.discoverUrl),
    enabled: result.enabled === true,
    linked: result.linked === true,
    botName: orgLabel(result.botName),
  };
}

// What the settings page shows; older hosts add nothing.
function orgImView(im) {
  return im ? { im: { enabled: im.enabled, linked: im.linked, botName: im.botName } } : {};
}

// The settings page asks the host to open its "WeCom (Organization)" card.
// connect: Cindy's settings card generates and copies a link code as soon as it opens.
async function openOrgImSettings({ connect = false } = {}) {
  let result;
  try {
    result = await cindy.request({ kind: 'open-org-im-settings', provider: 'wecom', ...(connect ? { intent: 'connect' } : {}) });
  } catch { result = null; }
  if (object(result) && result.ok === true) return { opened: true };
  throw problem(result?.errorCode === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'UNSUPPORTED_CAPABILITY', '');
}

// The organization's bots as the service stated them, or null when this lookup could not tell.
async function queryOrgBots(orgId, url) {
  try {
    const response = await cindy.fetch({
      url, method: 'GET', auth: 'none', headers: { 'X-Cindy-Org-Id': orgId }, timeoutMs: 8000,
    });
    if (response?.ok && response.status === 200) {
      const data = typeof response.body === 'string' && response.body.length <= ORG_BODY_LIMIT ? jsonBody(response.body) : null;
      return object(data) && Array.isArray(data.orgs) ? parseOrgList(data.orgs) : null;
    }
    // The service answers 404 when it does not host organization bots.
    if (response?.ok && response.status === 404) return [];
  } catch { /* An unreachable service says nothing about the organization. */ }
  return null;
}

async function storedOrgDiscovery() {
  try {
    const res = await cindy.fs({ op: 'read', root: 'data', path: ORG_DISCOVERY_PATH });
    const data = res?.ok && typeof res.content === 'string' ? jsonBody(res.content) : null;
    if (!object(data) || typeof data.orgId !== 'string' || !ORG_ID.test(data.orgId) || !Array.isArray(data.orgs)) return null;
    return { orgId: data.orgId, orgs: parseOrgList(data.orgs) };
  } catch { return null; }
}

async function rememberOrgBots(orgId, orgs) {
  let known = orgCache?.orgId === orgId ? orgCache.orgs : null;
  if (!known) {
    const stored = await storedOrgDiscovery();
    if (stored?.orgId === orgId) known = stored.orgs;
  }
  if (known && JSON.stringify(known) === JSON.stringify(orgs)) return;
  try {
    await cindy.fs({ op: 'write', root: 'data', path: ORG_DISCOVERY_PATH, content: JSON.stringify({ orgId, orgs }) });
  } catch { /* The in-memory answer still protects this session. */ }
}

// The last stated answer, for this organization when known.
async function lastOrgBots(orgId) {
  if (orgCache && (orgId === null || orgCache.orgId === orgId)) return orgCache.orgs;
  const stored = await storedOrgDiscovery();
  return stored && (orgId === null || stored.orgId === orgId) ? stored.orgs : [];
}

// `im` is the host status the caller already read; undefined reads it here.
async function discoverOrgBots(refresh = false, im) {
  if (!refresh && orgCache && Date.now() - orgCache.at < orgCache.ttl) return orgCache.orgs;
  const orgId = await currentOrganizationId();
  let orgs = [];
  let ttl = ORG_RETRY_MS;
  let cacheOrgId = orgId;
  if (orgId) {
    const host = im === undefined ? await hostOrgIm() : im;
    const stated = await queryOrgBots(orgId, host?.discoverUrl || ORG_DISCOVER_URL);
    if (stated) {
      await rememberOrgBots(orgId, stated);
      orgs = stated;
      ttl = ORG_CACHE_MS;
    } else {
      orgs = await lastOrgBots(orgId);
    }
  } else if (orgId === null) {
    orgs = await lastOrgBots(null);
    cacheOrgId = orgCache?.orgId ?? null;
  }
  orgCache = { at: Date.now(), ttl, orgId: cacheOrgId, orgs };
  return orgs;
}

function resetOrgDiscovery() {
  orgCache = null;
}

// The worker reads the saved BotID from the vault and returns only its hash.
async function savedBotFingerprint(account) {
  if (orgFingerprints.has(account.binding)) return orgFingerprints.get(account.binding);
  let fingerprint = '';
  try {
    const result = await officeRequest('office/run' + account.slot, { binding: account.binding, operation: 'fingerprint' });
    if (typeof result.botIdSha256 === 'string' && ORG_FINGERPRINT.test(result.botIdSha256)) fingerprint = result.botIdSha256;
  } catch { /* An unreadable binding cannot start a connection either. */ }
  if (fingerprint) {
    if (orgFingerprints.size >= 8) orgFingerprints.delete(orgFingerprints.keys().next().value);
    orgFingerprints.set(account.binding, fingerprint);
  }
  return fingerprint;
}

// Returns the organization whose shared bot is the saved connection, or null.
async function sharedOrgBot(account, known) {
  if (!account) return null;
  const orgs = known ?? await discoverOrgBots();
  if (!orgs.length) return null;
  const fingerprint = await savedBotFingerprint(account);
  return fingerprint ? orgs.find((org) => org.botIdSha256 === fingerprint) ?? null : null;
}

// Office data reached through the shared bot would act as its creator: refuse before any WeCom request.
async function refuseOrgBot(account) {
  if (await sharedOrgBot(account)) throw problem('OFFICE_ORG_BOT', ORG_BOT_OFFICE, { outcome: 'not_executed' });
}

async function organizationStatus() {
  const orgs = await discoverOrgBots();
  if (!orgs.length) return null;
  const shared = await sharedOrgBot(await officeAccount().catch(() => null), orgs);
  return {
    name: orgs[0].name,
    botName: orgs[0].botName,
    savedBotIsOrganizationBot: !!shared,
    note: shared
      ? '本机保存的是组织共享机器人：办公工具会拒绝执行（OFFICE_ORG_BOT），也不会为它启动任务跟进长连接。请引导用户在插件设置断开后扫码连接自己的机器人。'
      : '组织机器人只用于在企业微信里和 Cindy 聊天、派发任务；本人文档、日程、邮件等请让用户在插件设置扫码连接自己的机器人。',
  };
}
