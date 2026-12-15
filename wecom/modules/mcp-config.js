// Configuration parsing is shared by settings and the runtime. Only the
// credential-free portion of each endpoint is eligible for /kv.
const MCP_SLOTS = [1, 2, 3, 4];
const slotKey = (slot) => 'wecom_mcp_' + slot;
const MCP_MODULES = ['doc', 'sheet', 'calendar', 'meeting', 'todo', 'mail', 'drive', 'combined'];
const MODULE_ID = /^[a-z][a-z0-9-]{0,31}$/;
const EXPIRY_WINDOW = 24 * 60 * 60 * 1000;

function endpointParts(value) {
  let url;
  try { url = new URL(textField(value, 'url', 2048)); } catch { /* validate below */ }
  const path = mcpTarget(url);
  if (!path) throw problem('MCP_INVALID_URL', '请输入企业微信 /mcp/bot/ 模块地址。');
  let credential;
  for (const [name, value] of url.searchParams) {
    if (credential || !['uaKey', 'apikey'].includes(name) || !value || value.length > 1536 ||
        /[\u0000-\u0020\u007f]/.test(value)) {
      throw problem('MCP_INVALID_URL', 'MCP 地址包含无效的查询参数。');
    }
    credential = { name, value };
  }
  url.search = '';
  return { url: url.href, pathModule: path[1], credential };
}

function parseExpiry(value) {
  if (value === undefined || value === null || value === '') return null;
  let time = NaN;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) time = value < 1e11 ? value * 1000 : value;
  else if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) time = Date.parse(value);
  if (!Number.isSafeInteger(time) || time <= 0 || time > 8640000000000000) {
    throw problem('MCP_INVALID_EXPIRY', '请填写有效的授权到期时间。');
  }
  return time;
}

function parseMcpImport(raw, module, fallbackExpiry, suppliedToken) {
  const text = textField(raw, 'MCP', 16384);
  let entries;
  if (text.startsWith('{')) {
    const document = jsonBody(text);
    if (!object(document)) throw problem('MCP_INVALID_CONFIG', 'MCP JSON 配置无效。');
    entries = object(document.mcpServers) ? Object.entries(document.mcpServers) : [[module, document]];
  } else {
    entries = text.split(/\r?\n/).filter((line) => line.trim()).map((url) => [module, { url }]);
  }
  if (!entries.length || entries.length > 16) throw problem('MCP_INVALID_CONFIG', '请一次配置 1 至 16 个 MCP 模块。');
  let token = suppliedToken || '';
  const seen = new Set();
  const endpoints = entries.map(([name, config]) => {
    if (!object(config) || (config.type !== undefined && !['streamable-http', 'streamableHTTP', 'http'].includes(config.type))) {
      throw problem('MCP_INVALID_CONFIG', '请使用 Streamable HTTP URL 或对应的 JSON 配置。');
    }
    const { url, pathModule, credential } = endpointParts(config.url);
    const id = pathModule || (MODULE_ID.test(name) ? name : module);
    if (!MODULE_ID.test(id) || seen.has(id)) throw problem('MCP_INVALID_CONFIG', 'MCP 模块名称重复或无效。');
    seen.add(id);
    if (credential && suppliedToken) throw problem('MCP_INVALID_CONFIG', '授权链接无需另填 Bearer Token。');
    let auth = credential ? 'query' : suppliedToken ? 'bearer' : 'none';
    if (config.headers !== undefined) {
      if (!object(config.headers)) throw problem('MCP_INVALID_CONFIG', 'MCP 授权请求头无效。');
      for (const [header, value] of Object.entries(config.headers)) {
        const match = header.toLowerCase() === 'authorization' && typeof value === 'string' && /^Bearer ([!-~]+)$/i.exec(value);
        if (!match || credential || (token && token !== match[1])) {
          throw problem('MCP_INVALID_CONFIG', '此配置的认证方式不一致或包含其他请求头。');
        }
        token = match[1];
        auth = 'bearer';
      }
    }
    return { module: id, url, auth, expiresAt: parseExpiry(config.expiresAt ?? fallbackExpiry), credential };
  });
  if (token && !/^[!-~]{1,4096}$/.test(token)) throw problem('MCP_INVALID_CONFIG', 'Bearer Token 格式无效。');
  return { endpoints, token };
}

function savedPersonal(kv) {
  const entry = kv?.personal;
  if (MCP_SLOTS.includes(entry?.slot) && typeof entry.binding === 'string' && /^[a-f0-9-]{36}$/.test(entry.binding)) {
    return { slot: entry.slot, binding: entry.binding };
  }
}

// A vault binding is write-only. Group links pasted together, preserving
// untouched groups when a single module is added or renewed.
function prepareMcpSave(previous, imported, personal) {
  const revision = crypto.randomUUID();
  const saved = new Map(previous.map((entry) => [entry.module, entry]));
  const oldSlots = new Set(previous.map((entry) => entry.slot).filter(Boolean));
  for (const { credential, ...entry } of imported) saved.set(entry.module, entry);
  if (saved.size > 16) throw problem('MCP_INVALID_CONFIG', '');
  const reserved = new Set([...saved.values()].map((entry) => entry.slot));
  // Prefer unused slots so a failed KV update leaves previous links usable.
  const free = MCP_SLOTS.filter((slot) => slot !== personal?.slot && !reserved.has(slot))
    .sort((a, b) => Number(oldSlots.has(a)) - Number(oldSlots.has(b)));
  const groups = [];
  for (const item of imported.filter((entry) => entry.auth === 'query')) {
    let group = groups.find(({ entries }) => JSON.stringify({ entries: [...entries, item], binding: revision }).length <= 4096);
    if (!group) {
      const slot = free.shift();
      if (!slot) throw problem('MCP_GROUP_LIMIT', '');
      group = { slot, entries: [] };
      groups.push(group);
    }
    group.entries.push(item);
    // The worker checks this nonce against the sealed value on every POST.
    // Concurrent edits or a partial host write cannot switch accounts silently.
    Object.assign(saved.get(item.module), { slot: group.slot, binding: revision });
  }
  const writes = groups.map(({ slot, entries }) => {
    const value = JSON.stringify({ entries, binding: revision });
    if (value.length > 4096) throw problem('MCP_INVALID_CONFIG', '');
    return { key: slotKey(slot), value, fresh: !oldSlots.has(slot) };
  });
  const endpoints = [...saved.values()];
  const obsolete = [...oldSlots].filter((slot) => slot !== personal?.slot && !endpoints.some((entry) => entry.slot === slot)).map(slotKey);
  return { writes, obsolete, config: { revision, endpoints } };
}

function storedMcpConfig(kv) {
  const saved = kv?.mcp;
  if (!object(saved) || !Array.isArray(saved.endpoints) || typeof saved.revision !== 'string') {
    return { revision: '', endpoints: [] };
  }
  const endpoints = [];
  for (const endpoint of saved.endpoints.slice(0, 16)) {
    if (!object(endpoint) || typeof endpoint.module !== 'string' || !MODULE_ID.test(endpoint.module) ||
        !['none', 'bearer', 'query'].includes(endpoint.auth)) continue;
    try {
      const { url, pathModule, credential } = endpointParts(endpoint.url);
      if (!credential && (!pathModule || endpoint.module === pathModule)) {
        const item = { module: endpoint.module, url, auth: endpoint.auth, expiresAt: parseExpiry(endpoint.expiresAt) };
        if (endpoint.auth === 'query') {
          if (!MCP_SLOTS.includes(endpoint.slot) || typeof endpoint.binding !== 'string' ||
              !/^[a-f0-9-]{36}$/.test(endpoint.binding)) continue;
          item.slot = endpoint.slot;
          item.binding = endpoint.binding;
        }
        endpoints.push(item);
      }
    } catch { /* Invalid saved endpoints are never used as network targets. */ }
  }
  return { revision: saved.revision, endpoints };
}

function mcpExpiry(endpoint, now = Date.now()) {
  if (endpoint.expiresAt === null) return { expiresAt: null, expiresInSeconds: null };
  const expiresInSeconds = Math.max(0, Math.ceil((endpoint.expiresAt - now) / 1000));
  return { expiresAt: endpoint.expiresAt, expiresInSeconds,
    ...(endpoint.expiresAt <= now ? { expiry: 'expired' } :
      endpoint.expiresAt - now <= EXPIRY_WINDOW ? { expiry: 'expiring' } : {}) };
}
