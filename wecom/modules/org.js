// Organization WeCom bot discovery. A Cindy organization can have a shared WeCom
// smart bot hosted by Cindy's server. That bot is only for chatting with Cindy
// and dispatching tasks: office data reached through a bot always acts as the
// person who authorized it, and WeCom allows one long connection per bot, which
// the organization server holds. Only the opaque organization ID leaves this
// plugin; the server answers with display names and a SHA-256 of the BotID.
// Personal accounts, older hosts and any discovery failure mean "no org bot".
const ORG_DISCOVER_URL = 'https://feishu-hook.cindy.app/wecom/plugin/discover';
const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ORG_FINGERPRINT = /^[a-f0-9]{64}$/;
const ORG_CACHE_MS = 5 * 60 * 1000;
const ORG_RETRY_MS = 60 * 1000;
const ORG_BODY_LIMIT = 64 * 1024;
let orgCache = null;
const orgFingerprints = new Map();

function orgLabel(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64).trim();
}

function parseOrgDiscovery(body) {
  const data = typeof body === 'string' && body.length <= ORG_BODY_LIMIT ? jsonBody(body) : null;
  if (!object(data) || !Array.isArray(data.orgs)) return [];
  const orgs = [];
  for (const entry of data.orgs.slice(0, 8)) {
    if (!object(entry) || typeof entry.botIdSha256 !== 'string' || !ORG_FINGERPRINT.test(entry.botIdSha256)) continue;
    orgs.push({ name: orgLabel(entry.name), botName: orgLabel(entry.botName), botIdSha256: entry.botIdSha256 });
  }
  return orgs;
}

async function currentOrganizationId() {
  try {
    const id = (await hostContext()).organization?.id;
    return typeof id === 'string' && ORG_ID.test(id) ? id : '';
  } catch { return ''; }
}

async function discoverOrgBots(refresh = false) {
  if (!refresh && orgCache && Date.now() - orgCache.at < orgCache.ttl) return orgCache.orgs;
  const orgId = await currentOrganizationId();
  let orgs = [];
  let ttl = ORG_RETRY_MS;
  if (orgId) {
    try {
      const response = await cindy.fetch({
        url: ORG_DISCOVER_URL, method: 'GET', auth: 'none', headers: { 'X-Cindy-Org-Id': orgId }, timeoutMs: 8000,
      });
      if (response?.ok && response.status === 200) {
        orgs = parseOrgDiscovery(response.body);
        ttl = ORG_CACHE_MS;
      }
    } catch { /* Unavailable discovery is treated as no organization bot. */ }
  }
  orgCache = { at: Date.now(), ttl, orgs };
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

async function organizationStatus() {
  const orgs = await discoverOrgBots();
  if (!orgs.length) return null;
  const shared = await sharedOrgBot(await officeAccount().catch(() => null), orgs);
  return {
    name: orgs[0].name,
    botName: orgs[0].botName,
    savedBotIsOrganizationBot: !!shared,
    note: shared
      ? '本机保存的是组织共享机器人：不会为它启动任务跟进长连接。请引导用户在插件设置断开后扫码连接自己的机器人。'
      : '组织机器人只用于在企业微信里和 Cindy 聊天、派发任务；本人文档、日程、邮件等请让用户在插件设置扫码连接自己的机器人。',
  };
}
