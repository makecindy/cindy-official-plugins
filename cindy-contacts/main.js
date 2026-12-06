'use strict';
/**
 * cindy-contacts 电子脑：数据层 + AI 工具 + 主视图请求通道。
 *
 * 数据放在插件 Library 的 contacts.sqlite（按账号隔离、卸载插件不删资料）。
 * 表结构沿用旧版内置通讯录（contacts / contact_identities / contact_events /
 * contact_groups / contact_group_members / contact_relations），旧数据按行原样
 * 复制，id、状态与时间戳都不变。全文索引与设备同步状态不迁移：前者用子串检索
 * 代替（中文为主的通讯录里 FTS 本来就要回落子串），后者通过插件自己的字段合并状态重新建立。
 *
 * 并发：所有读改写都排进同一条串行队列；对外入口（工具、主视图请求）各自只进一次队列，
 * 队列内部的函数互相调用时不再排队，避免自锁。
 */

const DB = 'contacts.sqlite';
const CHANNEL = 'cindy-contacts';
const BATCH_MAX = 200;

/* ───────────── 基础工具 ───────────── */

function fail(code, message, extra) {
  const e = new Error(message);
  e.code = code;
  if (extra) e.extra = extra;
  return e;
}

function uuid() {
  if (globalThis.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const nowIso = () => new Date().toISOString();
const today = () => nowIso().slice(0, 10);
const str = (v) => (typeof v === 'string' ? v.trim() : '');

function parseAliases(raw) {
  try {
    const a = JSON.parse(raw || '[]');
    return Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch (_) {
    return [];
  }
}

/** 要点：[{ label, value }]，至多 12 条。 */
function parseFacts(raw) {
  try {
    const a = JSON.parse(raw || '[]');
    return Array.isArray(a) ? a.filter((f) => f && str(f.label) && str(f.value)).slice(0, 12) : [];
  } catch (_) {
    return [];
  }
}

function normalizeFacts(list) {
  const out = [];
  for (const f of Array.isArray(list) ? list : []) {
    const label = Array.isArray(f) ? str(f[0]) : str(f && f.label);
    const value = Array.isArray(f) ? str(f[1]) : str(f && f.value);
    if (label && value) out.push({ label: label.slice(0, 20), value: value.slice(0, 200) });
  }
  return out.slice(0, 12);
}

function uniqueStrings(list) {
  const seen = new Set();
  const out = [];
  for (const v of list) {
    const s = str(v);
    if (!s || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
  }
  return out;
}

/** platform 归一化：trim + 小写；与旧版一致校验 [a-z0-9_-]{1,32}。 */
function normalizePlatform(platform) {
  const p = str(platform).toLowerCase();
  if (!/^[a-z0-9_-]{1,32}$/.test(p)) throw fail('INVALID_PARAMS', `invalid platform: ${platform}`);
  return p;
}

// 只认主机就是 linkedin.com（或其子域）的链接，别的网站链接里带着 linkedin.com 不算
const LINKEDIN_HOST = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*linkedin\.com(?=[/?#]|$)/i;
const LINKEDIN_PROFILE = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*linkedin\.com\/(in|company)\/([^/?#\s]+)/;

/** 身份匹配键：与旧版一致（小写、去 @ 前缀；电话只留数字和 +）。 */
function normalizeIdentityValue(value, platform) {
  let v = str(value).toLowerCase();
  // LinkedIn 主页：完整链接、带参数的链接和只写名字都归成 linkedin.com/in/<名字>，能互相找到
  const li = LINKEDIN_PROFILE.exec(v);
  if (li) return `linkedin.com/${li[1]}/${li[2]}`;
  if (platform === 'linkedin' && /^[a-z0-9-]{3,100}$/.test(v)) return `linkedin.com/in/${v}`;
  if (v.startsWith('@')) v = v.slice(1);
  if (platform === 'phone') {
    const c = v.replace(/[^0-9+]/g, '');
    if (c.replace(/\+/g, '').length > 0) return c;
  }
  return v;
}

function nameFacet(name) {
  const lower = str(name).toLowerCase();
  const norm = lower.replace(/[\s·.,_-]+/g, '');
  return {
    norm,
    cjk: /[㐀-鿿豈-﫿]/.test(norm),
    toks: new Set(lower.split(/[\s·.,_-]+/).filter(Boolean)),
  };
}

/** 名字相似：完全相同；含中文时短名（≥2 字）被长名包含；拉丁名按整词子集。 */
function facetsSimilar(a, b) {
  if (!a.norm || !b.norm) return false;
  if (a.norm === b.norm) return true;
  // 只差编号的名字（客户1 / 客户10、门店 A2 / A20）不是同一个人。
  const da = a.norm.replace(/\D+/g, ' ').trim();
  const db = b.norm.replace(/\D+/g, ' ').trim();
  if ((da || db) && da !== db) return false;
  if (a.cjk || b.cjk) {
    const [s, l] = a.norm.length <= b.norm.length ? [a, b] : [b, a];
    if (s.cjk) return s.norm.length >= 2 && l.norm.includes(s.norm);
  }
  const [sm, bg] = a.toks.size <= b.toks.size ? [a.toks, b.toks] : [b.toks, a.toks];
  if (sm.size === 0) return false;
  for (const t of sm) if (!bg.has(t)) return false;
  return [...sm].some((t) => t.length >= 3);
}

/* ───────────── Library 访问 ───────────── */

async function lib(req) {
  const r = await cindy.library(req);
  if (!r || r.ok === false) {
    throw fail((r && r.errorCode) || 'LIBRARY_ERROR', (r && r.message) || 'Library request failed');
  }
  return r;
}

async function q(sql, params) {
  const r = await lib({ op: 'db.exec', dbPath: DB, sql, params: params || [] });
  return r.rows || [];
}

/** 分页取全量（宿主单次结果最多 2000 行）。 */
async function qAll(sql, params) {
  const out = [];
  for (let offset = 0; ; offset += 1000) {
    const rows = await q(`${sql} LIMIT ? OFFSET ?`, [...(params || []), 1000, offset]);
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

/** 单批原子提交；超过 200 条的写入由调用方自行切成多个幂等批次。 */
async function batch(statements) {
  const list = statements.filter(Boolean);
  if (!list.length) return;
  if (list.length > BATCH_MAX) throw fail('INTERNAL', 'batch too large');
  await lib({ op: 'db.batch', dbPath: DB, statements: list });
}

async function batchChunks(statements) {
  for (let i = 0; i < statements.length; i += BATCH_MAX) {
    await batch(statements.slice(i, i + BATCH_MAX));
  }
}

let queue = Promise.resolve();
function serial(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

/* ───────────── 建库 ───────────── */

const SCHEMA_V1 = [
  `CREATE TABLE IF NOT EXISTS contacts (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('person', 'org')),
    display_name TEXT NOT NULL,
    aliases TEXT NOT NULL DEFAULT '[]',
    summary TEXT NOT NULL DEFAULT '',
    narrative TEXT NOT NULL DEFAULT '',
    agent_notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'pending')),
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'agent', 'import')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS contact_identities (
    id TEXT PRIMARY KEY,
    contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    value TEXT NOT NULL,
    normalized_value TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (platform, normalized_value)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_contact_identities_contact ON contact_identities(contact_id)',
  `CREATE TABLE IF NOT EXISTS contact_events (
    id TEXT PRIMARY KEY,
    contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    text TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_contact_events_contact ON contact_events(contact_id, date DESC)',
  `CREATE TABLE IF NOT EXISTS contact_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS contact_group_members (
    group_id TEXT NOT NULL REFERENCES contact_groups(id) ON DELETE CASCADE,
    contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    PRIMARY KEY (group_id, contact_id)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_contact_group_members_contact ON contact_group_members(contact_id)',
  `CREATE TABLE IF NOT EXISTS contact_relations (
    id TEXT PRIMARY KEY,
    from_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    to_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    relation TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (from_id, to_id, relation)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_contact_relations_from ON contact_relations(from_id)',
  'CREATE INDEX IF NOT EXISTS idx_contact_relations_to ON contact_relations(to_id)',
  `CREATE TABLE IF NOT EXISTS plugin_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
];

/**
 * v2：往来（每条来自邮件/飞书/日历/对话的原始往来摘要，按来源 id 去重）、未完的事、
 * 合并记录（可拆开）、档案上的要点/最新动态/回补进度。
 */
const SCHEMA_V2 = [
  `CREATE TABLE IF NOT EXISTS contact_interactions (
    id TEXT PRIMARY KEY,
    contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    occurred_at TEXT NOT NULL,
    channel TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    quote TEXT NOT NULL DEFAULT '',
    link TEXT NOT NULL DEFAULT '',
    ref TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (contact_id, ref)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_contact_interactions_contact ON contact_interactions(contact_id, occurred_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_contact_interactions_created ON contact_interactions(created_at)',
  `CREATE TABLE IF NOT EXISTS contact_loops (
    id TEXT PRIMARY KEY,
    contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
    since TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_contact_loops_contact ON contact_loops(contact_id, status)',
  `CREATE TABLE IF NOT EXISTS contact_merges (
    id TEXT PRIMARY KEY,
    target_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_name TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    snapshot TEXT NOT NULL,
    at TEXT NOT NULL,
    undone_at TEXT NOT NULL DEFAULT ''
  )`,
  'CREATE INDEX IF NOT EXISTS idx_contact_merges_target ON contact_merges(target_id)',
  "ALTER TABLE contacts ADD COLUMN facts TEXT NOT NULL DEFAULT '[]'",
  "ALTER TABLE contacts ADD COLUMN latest TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE contacts ADD COLUMN latest_at TEXT NOT NULL DEFAULT ''",
  "ALTER TABLE contacts ADD COLUMN covered_from TEXT NOT NULL DEFAULT ''",
];

const SCHEMA_VERSION = 2;

const state = {
  ready: false,
  error: null,
  platform: null,
  importing: null, // 'legacy' | 'system' | null
  progress: null,
  legacy: null, // { status, counts?, at? }
};

let readyPromise = null;
function ensureReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      const opened = await lib({ op: 'open' });
      if (opened.state && opened.state !== 'ready') {
        throw fail('LIBRARY_UNAVAILABLE', `资料库当前不可用（${opened.reason || opened.state}），请在 Cindy 设置中检查插件资料库位置。`);
      }
      await lib({ op: 'db.open', dbPath: DB });
      // 宿主每次 db.migrate 都会先做一份备份；已是最新版本时跳过，避免每次启动都多一份备份。
      let version = -1;
      try {
        version = Number((await lib({ op: 'db.userVersion', dbPath: DB })).version);
      } catch (_) {
        version = -1;
      }
      if (!(version >= SCHEMA_VERSION)) {
        await lib({
          op: 'db.migrate',
          dbPath: DB,
          targetVersion: SCHEMA_VERSION,
          steps: [
            { toVersion: 1, sql: SCHEMA_V1 },
            { toVersion: 2, sql: SCHEMA_V2 },
          ],
        });
      }
      state.ready = true;
      state.error = null;
      state.legacy = await getMeta('legacy_import');
      startLegacyImportOnce();
    })();
    readyPromise.catch((e) => {
      state.error = { code: e.code || 'INTERNAL', message: e.message };
      readyPromise = null;
    });
  }
  return readyPromise;
}

async function getMeta(key) {
  const rows = await q('SELECT value FROM plugin_meta WHERE key = ?', [key]);
  if (!rows.length) return null;
  try {
    return JSON.parse(rows[0].value);
  } catch (_) {
    return null;
  }
}

function setMetaStmt(key, value) {
  return { sql: 'REPLACE INTO plugin_meta (key, value) VALUES (?, ?)', params: [key, JSON.stringify(value)] };
}

/* ───────────── Node 工作进程 ───────────── */

async function nodeCall(method, params, opts) {
  const r = await cindy.node.request({ method, params: params || {}, timeoutMs: (opts && opts.timeoutMs) || 30000 });
  if (!r || !r.ok) {
    const message = (r && r.message) || 'Node worker request failed';
    const m = /^([A-Z_]+): /.exec(message);
    throw fail(m ? m[1] : 'NODE_FAILED', m ? message.slice(m[0].length) : message);
  }
  return r.result;
}

async function platform() {
  if (!state.platform) {
    try {
      state.platform = (await nodeCall('env/info')).platform;
    } catch (_) {
      state.platform = 'unknown';
    }
  }
  return state.platform;
}

/* ───────────── 读 ───────────── */

const LIST_SQL = `SELECT c.id, c.kind, c.display_name, c.aliases, c.summary, c.status, c.source, c.updated_at,
  c.latest, c.latest_at, length(c.narrative) AS story_len,
  (SELECT MAX(e.date) FROM contact_events e WHERE e.contact_id = c.id) AS last_event,
  (SELECT count(*) FROM contact_events e WHERE e.contact_id = c.id) AS event_count,
  (SELECT MAX(i.occurred_at) FROM contact_interactions i WHERE i.contact_id = c.id AND i.channel <> 'github') AS last_ix,
  (SELECT MAX(i.created_at) FROM contact_interactions i WHERE i.contact_id = c.id AND i.channel <> 'github') AS last_ingest,
  (SELECT MAX(i.occurred_at) FROM contact_interactions i WHERE i.contact_id = c.id AND i.channel = 'github') AS last_code,
  EXISTS (SELECT 1 FROM contact_identities d WHERE d.contact_id = c.id AND d.platform = 'github') AS has_github,
  (SELECT count(*) FROM contact_interactions i WHERE i.contact_id = c.id) AS ix_count,
  (SELECT count(*) FROM contact_loops l WHERE l.contact_id = c.id AND l.status = 'open') AS open_loops,
  (SELECT group_concat(g.name, char(31)) FROM contact_group_members m JOIN contact_groups g ON g.id = m.group_id
    WHERE m.contact_id = c.id) AS group_names
  FROM contacts c ORDER BY c.display_name`;

/** 最近一次往来的时间；没有往来记录时退回事件日期和档案更新日期。 */
function lastTouched(row) {
  // GitHub 活动只用来补资料，不算往来；只有 GitHub 记录的人才退回用它排时间。
  const ix = str(row.last_ix) || str(row.last_code);
  if (ix) return ix;
  const a = str(row.last_event).slice(0, 10);
  const b = str(row.updated_at).slice(0, 10);
  return a > b ? a : b;
}

/* ───────────── 关系强弱与圈子 ───────────── */
// 往来条数会被群聊逐条消息和 GitHub 通知刷大，所以按「有往来的天数」计，并按渠道加权：
// 邮件、日程、通话是用户亲自参与的；聊天次之；GitHub 线程多是通知。
const CHANNEL_WEIGHT = { mail: 1, calendar: 1, call: 1, im: 0.5, cindy: 0.5, other: 0.5 }; // GitHub 不算往来，见 codeSummary
const CLOSE_MIN = 6; // 常联系门槛：约等于 90 天里 6 天邮件往来，或跨两个月的往来加几件在办的事
const WAIT_THEM = /^\s*(等待?|若|waiting\b|wait for|awaiting)/i; // 「等 TA …」= 球在对方
// 「跟进 / 确认 / 核对 …」多是整理时留下的跟踪备注，不是有人在等用户，也不是用户答应过的事。
const LOOP_NOTE = /^\s*(跟进|关注|留意|观察|确认|核对|复核|补核|补测|审阅|审核|明确|follow[ -]?up|keep an eye|check|verify|confirm|review)/i;
const LOOP_FRESH_DAYS = 14;

/** 还没完的事分三类：you 该用户做、them 在等对方、note 跟踪备注或 14 天前发起的旧事（默认收起，不算「等你处理」）。 */
function loopKind(l, now = Date.now()) {
  const text = str(l.text);
  const start = str(l.since) || str(l.created_at).slice(0, 10);
  const at = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(start) ? `${start}T00:00:00Z` : start);
  // GitHub 上的评审、招呼不是这个人和用户之间的待办
  if (!Number.isFinite(at) || now - at > LOOP_FRESH_DAYS * 86400000 || LOOP_NOTE.test(text) || str(l.source) === 'github') return 'note';
  return WAIT_THEM.test(text) ? 'them' : 'you';
}
const loopStart = (l) => str(l.since) || str(l.created_at).slice(0, 10);

/* ───────────── 旧档案的自动整理 ───────────── */
// 早先的整理把进展流水写进了要点和介绍，把跟踪备注记成了待办。升级后自动收拾一次（先备份），
// 之后每次整理结束再顺手收一次；用户不需要手动清理。
// 只认明确的进展写法：带「进展 / 补记」，或以「最新 / 本轮 / 本次 / 已完成 / 排查」这类开头；
// 「补充联系方式」、Marital status、Visa status 这类长期资料不算
const PROGRESS_FACT = /进展|补记|^\s*(?:最新|近期|本轮|本次|当次|已完成|待排查|排查)|^\s*(?:评审|审核|处理)?结果\s*$|\bprogress\b|\bstatus updates?\b|^\s*(?:latest|recent)\s+(?:news|updates?|progress|status)\b|^\s*updates?\b/i;
const refCount = (t) => (str(t).match(/#\d{2,}/g) || []).length;
const isProgressFact = (f) => PROGRESS_FACT.test(str(f.label)) || refCount(f.value) >= 3;
/** 介绍里成段的 PR / issue 编号流水（一段 ≥3 个 #编号）去掉；第一段总保留。 */
function trimNarrative(text) {
  const raw = String(text || '');
  const paras = raw.split(/\n{2,}/);
  const keep = paras.filter((p, i) => i === 0 || refCount(p) < 3);
  return keep.length === paras.length ? raw : keep.join('\n\n');
}

/** 收起跟踪备注和过期待办（标为已办完，可重新打开），删掉进展类要点和介绍里的编号流水。 */
async function tidyStoredProfiles() {
  const at = nowIso();
  const stmts = [];
  const out = { loops: 0, facts: 0, stories: 0 };
  for (const l of await qAll("SELECT id, text, since, source, created_at FROM contact_loops WHERE status = 'open' ORDER BY id")) {
    if (loopKind(l) !== 'note') continue;
    stmts.push({ sql: "UPDATE contact_loops SET status = 'done', updated_at = ? WHERE id = ? AND status = 'open'", params: [at, l.id] });
    out.loops++;
  }
  for (const c of await qAll('SELECT id, facts, narrative FROM contacts ORDER BY id')) {
    const facts = parseFacts(c.facts);
    const kept = facts.filter((f) => !isProgressFact(f));
    const story = trimNarrative(c.narrative);
    if (kept.length === facts.length && story === String(c.narrative || '')) continue;
    stmts.push({ sql: 'UPDATE contacts SET facts = ?, narrative = ? WHERE id = ?', params: [JSON.stringify(kept), story, c.id] });
    if (kept.length !== facts.length) out.facts++;
    if (story !== String(c.narrative || '')) out.stories++;
  }
  await batchChunks(stmts);
  return out;
}

const PROFILE_CLEANUP_VERSION = 1;
/** 升级后的一次性整理：先让宿主备份资料库，备份不成功就不动，下次启动再试。 */
/** 匹配键规则变了的身份（目前是 LinkedIn）按新规则重算，旧档案用新写法也能找到。
 *  新键已被同一个人占用就删掉重复的那条；被别人占用则保留原样，不并人。 */
async function migrateIdentityKeys() {
  const rows = await qAll("SELECT id, contact_id, platform, value, normalized_value FROM contact_identities WHERE platform = 'linkedin' OR normalized_value LIKE '%linkedin.com/%' ORDER BY id");
  if (!rows.length) return 0;
  const owner = new Map();
  for (const r of await qAll('SELECT platform, normalized_value, contact_id FROM contact_identities ORDER BY id')) owner.set(`${r.platform}:${r.normalized_value}`, r.contact_id);
  const statements = [];
  for (const r of rows) {
    const key = normalizeIdentityValue(r.value, r.platform);
    if (!key || key === r.normalized_value) continue;
    const held = owner.get(`${r.platform}:${key}`);
    if (held === r.contact_id) statements.push({ sql: 'DELETE FROM contact_identities WHERE id = ?', params: [r.id] });
    else if (held) continue;
    else statements.push({ sql: 'UPDATE contact_identities SET normalized_value = ? WHERE id = ?', params: [key, r.id] });
    owner.delete(`${r.platform}:${r.normalized_value}`);
    owner.set(`${r.platform}:${key}`, r.contact_id);
  }
  for (let i = 0; i < statements.length; i += BATCH_MAX) await batch(statements.slice(i, i + BATCH_MAX));
  return statements.length;
}

async function cleanupStoredProfilesOnce() {
  const done = await getMeta('profile_cleanup');
  if (done && done.version >= PROFILE_CLEANUP_VERSION) return null;
  const [{ n }] = await q('SELECT count(*) AS n FROM contacts');
  if (Number(n) > 0) await lib({ op: 'db.backup', dbPath: DB });
  const result = await tidyStoredProfiles();
  await batch([setMetaStmt('profile_cleanup', { version: PROFILE_CLEANUP_VERSION, at: nowIso(), ...result })]);
  return result;
}
const CUSTOMER_RE = /用户|客户|顾客|买家|工单|customer|client|user|ticket|ユーザー|顧客|お客|고객|사용자/i;

/** 由往来渠道和分组判断这个人属于哪一圈：常打交道的人 / 产品用户与工单 / 只在 GitHub 上的社区 / 只有联系方式。 */
function circleOf(row, mix, groups) {
  if (!row.rich) return 'contactOnly';
  const direct = (mix.im || 0) + (mix.calendar || 0) + (mix.call || 0);
  // 在聊天或日程里出现过的人是一起做事的，不因分组或介绍里提到「用户」被归走
  if (!direct) {
    if (groups.some((g) => CUSTOMER_RE.test(g)) || ((mix.mail || 0) > 0 && CUSTOMER_RE.test(str(row.summary)))) return 'customers';
    const total = Object.values(mix).reduce((a, b) => a + b, 0);
    const gh = mix.github || 0;
    if ((gh > 0 && gh >= total * 0.8) || (total === 0 && row.hasGithub)) return 'community';
  }
  return 'people';
}

/** 读名单需要的关系信号：近 90 天各渠道有往来的天数、近 180 天跨了几个月、在办的事各在等谁。 */
async function relationSignals(now = Date.now()) {
  const since90 = isoOf(now - 90 * 86400000);
  const since180 = isoOf(now - 180 * 86400000);
  const [mix, days, active, months, loops] = await Promise.all([
    qAll('SELECT contact_id, channel, count(*) AS n FROM contact_interactions GROUP BY contact_id, channel ORDER BY contact_id, channel'),
    qAll(
      `SELECT contact_id, channel, count(DISTINCT substr(occurred_at, 1, 10)) AS d FROM contact_interactions
       WHERE occurred_at >= ? AND channel <> 'github' GROUP BY contact_id, channel ORDER BY contact_id, channel`,
      [since90],
    ),
    qAll(
      `SELECT contact_id, count(DISTINCT substr(occurred_at, 1, 10)) AS d FROM contact_interactions
       WHERE occurred_at >= ? AND channel <> 'github' GROUP BY contact_id ORDER BY contact_id`,
      [since90],
    ),
    qAll(
      `SELECT contact_id, count(DISTINCT substr(occurred_at, 1, 7)) AS m FROM contact_interactions
       WHERE occurred_at >= ? AND channel <> 'github' GROUP BY contact_id ORDER BY contact_id`,
      [since180],
    ),
    qAll("SELECT contact_id, text, since, source, created_at FROM contact_loops WHERE status = 'open' ORDER BY contact_id, created_at DESC"),
  ]);
  const by = new Map();
  const get = (id) => {
    if (!by.has(id)) by.set(id, { mix: {}, days: {}, active: 0, months: 0, mine: 0, theirs: 0, mineAt: '', mineText: '' });
    return by.get(id);
  };
  for (const r of mix) get(r.contact_id).mix[r.channel] = Number(r.n) || 0;
  for (const r of days) get(r.contact_id).days[r.channel] = Number(r.d) || 0;
  for (const r of active) get(r.contact_id).active = Number(r.d) || 0;
  for (const r of months) get(r.contact_id).months = Number(r.m) || 0;
  for (const r of loops) {
    const s = get(r.contact_id);
    const kind = loopKind(r);
    if (kind === 'them') s.theirs += 1;
    else if (kind === 'you') {
      s.mine += 1;
      if (loopStart(r) > s.mineAt) {
        s.mineAt = loopStart(r);
        s.mineText = str(r.text);
      }
    }
  }
  return by;
}

function closeness(sig) {
  let s = 0;
  for (const [ch, d] of Object.entries(sig.days)) s += (CHANNEL_WEIGHT[ch] ?? 0.5) * d;
  s += sig.months + Math.min(sig.mine, 3) + 0.5 * Math.min(sig.theirs, 2);
  return Math.round(s * 10) / 10;
}

function mainChannel(mix) {
  let best = '';
  for (const [ch, n] of Object.entries(mix)) if (ch !== 'github' && (!best || n > mix[best])) best = ch;
  return best;
}

function listRow(r) {
  return {
    id: r.id,
    kind: r.kind,
    name: r.display_name,
    aliases: parseAliases(r.aliases),
    summary: r.summary,
    status: r.status,
    source: r.source,
    last: lastTouched(r),
    groups: r.group_names ? String(r.group_names).split('\u001f') : [],
    latest: r.latest || '',
    latestAt: r.latest_at || '',
    lastIngest: r.last_ingest || '',
    interactions: Number(r.ix_count) || 0,
    openLoops: Number(r.open_loops) || 0,
    // 有往来、有事件或写过像样的介绍，才算「整理过的人」；其余只有联系方式，名单里折叠。
    rich: Number(r.ix_count) > 0 || Number(r.event_count) > 0 || Number(r.story_len) > 40,
    hasGithub: !!Number(r.has_github),
  };
}

/**
 * 名单行加上关系信号：circle 圈子、score 关系分、close 常联系、mine/theirs 在办的事各在等谁、
 * pin 用户手动置顶（1）或移出常联系（-1）。置顶偏好只存本机，不随同步表结构变化。
 */
async function listContacts() {
  const [rows, signals, prefs] = await Promise.all([qAll(LIST_SQL), relationSignals(), getListPrefs()]);
  const empty = { mix: {}, days: {}, active: 0, months: 0, mine: 0, theirs: 0, mineAt: '', mineText: '' };
  return rows.map((r) => {
    const row = listRow(r);
    const sig = signals.get(row.id) || empty;
    const pin = prefs.pins[row.id] === 1 ? 1 : prefs.pins[row.id] === -1 ? -1 : 0;
    const circle = circleOf(row, sig.mix, row.groups);
    const score = closeness(sig);
    return {
      ...row,
      circle,
      score,
      close: pin === 1 || (pin === 0 && circle === 'people' && score >= CLOSE_MIN),
      pin,
      channel: mainChannel(sig.mix),
      activeDays: sig.active,
      loopsMine: sig.mine,
      loopsTheirs: sig.theirs,
      mineAt: sig.mineAt,
      mineText: sig.mineText,
    };
  });
}

async function getListPrefs() {
  const p = await getMeta('list_prefs');
  return { pins: p && p.pins && typeof p.pins === 'object' && !Array.isArray(p.pins) ? p.pins : {} };
}

/** 置顶（1）、移出常联系（-1）或交回自动（0）。 */
async function setPin(params) {
  const id = str(params && params.id);
  const value = Number(params && params.value);
  if (![1, 0, -1].includes(value)) throw fail('INVALID_PARAMS', 'value must be 1, 0 or -1');
  await requireContact(id);
  const prefs = await getListPrefs();
  const live = new Set((await qAll('SELECT id FROM contacts ORDER BY id')).map((r) => r.id));
  const pins = Object.fromEntries(Object.entries(prefs.pins).filter(([k, v]) => live.has(k) && (v === 1 || v === -1)));
  if (value) pins[id] = value;
  else delete pins[id];
  await batch([setMetaStmt('list_prefs', { pins })]);
  return { id, pin: value };
}

async function listGroups() {
  return q(
    `SELECT g.id, g.name, g.description, (SELECT count(*) FROM contact_group_members m WHERE m.group_id = g.id) AS members
     FROM contact_groups g ORDER BY g.name`,
  );
}

async function requireContact(id) {
  const rows = await q('SELECT * FROM contacts WHERE id = ?', [str(id)]);
  if (!rows.length) throw fail('NOT_FOUND', `contact not found: ${id}`);
  return rows[0];
}

/**
 * GitHub 只用来认识这个人：在哪些仓库、参与过哪些 PR / issue。早先记成往来的 GitHub 记录在这里按仓库汇总，
 * 不再出现在往来、在办和「上次看过之后」里。
 */
function codeSummary(rows) {
  const repos = new Map();
  for (const r of rows) {
    const m = /github\.com\/([^/\s]+\/[^/\s#?]+)(?:\/(pull|issues)\/(\d+))?/i.exec(str(r.link));
    if (!m) continue;
    const e = repos.get(m[1]) || { repo: m[1], items: new Map(), last: '' };
    if (m[3] && !e.items.has(`${m[2]}/${m[3]}`)) {
      e.items.set(`${m[2]}/${m[3]}`, { title: str(r.title).replace(/^\s*((re|fw|fwd)\s*:\s*)+/i, ''), url: `https://github.com/${m[1]}/${m[2]}/${m[3]}`, kind: m[2] === 'pull' ? 'pr' : 'issue', at: r.occurred_at });
    }
    if (str(r.occurred_at) > e.last) e.last = str(r.occurred_at);
    repos.set(m[1], e);
  }
  return [...repos.values()]
    .sort((a, b) => b.items.size - a.items.size || b.last.localeCompare(a.last))
    .slice(0, 4)
    .map((e) => ({ repo: e.repo, threads: e.items.size, last: e.last, recent: [...e.items.values()].slice(0, 4) }));
}

async function getContact(id, opts) {
  const c = await requireContact(id);
  const eventLimit = (opts && opts.eventLimit) || 500;
  const ixLimit = (opts && opts.interactionLimit) || 200;
  const [identities, events, groups, relations, interactions, loops, merges] = await Promise.all([
    q('SELECT id, platform, value, label, note FROM contact_identities WHERE contact_id = ? ORDER BY created_at', [c.id]),
    q('SELECT id, date, text, source FROM contact_events WHERE contact_id = ? ORDER BY date DESC, created_at DESC LIMIT ?', [c.id, eventLimit]),
    q(
      `SELECT g.id, g.name FROM contact_group_members m JOIN contact_groups g ON g.id = m.group_id
       WHERE m.contact_id = ? ORDER BY g.name`,
      [c.id],
    ),
    q(
      `SELECT r.id, r.relation, r.note, CASE WHEN r.from_id = :id THEN 'out' ELSE 'in' END AS direction,
         o.id AS other_id, o.display_name AS other_name, o.kind AS other_kind
       FROM contact_relations r JOIN contacts o ON o.id = CASE WHEN r.from_id = :id THEN r.to_id ELSE r.from_id END
       WHERE r.from_id = :id OR r.to_id = :id ORDER BY r.created_at`,
      { id: c.id },
    ),
    q(
      `SELECT id, occurred_at, channel, title, summary, quote, link, ref, created_at FROM contact_interactions
       WHERE contact_id = ? AND channel <> 'github' ORDER BY occurred_at DESC LIMIT ?`,
      [c.id, ixLimit],
    ),
    q(
      `SELECT id, text, detail, status, since, source, created_at, updated_at FROM contact_loops
       WHERE contact_id = ? ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, updated_at DESC LIMIT 50`,
      [c.id],
    ),
    q(`SELECT id, source_name, reason, at FROM contact_merges WHERE target_id = ? AND undone_at = '' ORDER BY at DESC LIMIT 20`, [c.id]),
  ]);
  const [{ n: ixTotal }] = await q("SELECT count(*) AS n FROM contact_interactions WHERE contact_id = ? AND channel <> 'github'", [c.id]);
  const code = codeSummary(await qAll("SELECT occurred_at, title, link FROM contact_interactions WHERE contact_id = ? AND channel = 'github' ORDER BY occurred_at DESC", [c.id]));
  return {
    id: c.id,
    kind: c.kind,
    name: c.display_name,
    aliases: parseAliases(c.aliases),
    summary: c.summary,
    narrative: c.narrative,
    agentNotes: c.agent_notes,
    status: c.status,
    source: c.source,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    facts: parseFacts(c.facts).filter((f) => !isProgressFact(f)),
    latest: c.latest || '',
    latestAt: c.latest_at || '',
    coveredFrom: c.covered_from || '',
    identities,
    events,
    interactions: interactions.map((i) => ({
      id: i.id,
      at: i.occurred_at,
      channel: i.channel,
      title: i.title,
      summary: i.summary,
      quote: i.quote,
      link: i.link,
      ref: i.ref,
      addedAt: i.created_at,
    })),
    interactionTotal: Number(ixTotal) || 0,
    code,
    loops: loops.map((l) => ({ id: l.id, text: l.text, detail: l.detail, status: l.status, since: l.since, source: l.source, updatedAt: l.updated_at, kind: l.status === 'open' ? loopKind(l) : 'done' })),
    merges: merges.map((m) => ({ id: m.id, sourceName: m.source_name, reason: m.reason, at: m.at })),
    groups,
    relations: relations.map((r) => ({
      id: r.id,
      relation: r.relation,
      note: r.note,
      direction: r.direction,
      otherId: r.other_id,
      otherName: r.other_name,
      otherKind: r.other_kind,
    })),
  };
}

/** 任意线索找人：身份精确 → 名字/别名精确 → 子串检索。 */
async function findContacts(query, limit) {
  const raw = str(query);
  if (!raw) throw fail('INVALID_PARAMS', 'query is required');
  const max = Math.min(50, Math.max(1, Number(limit) || 10));
  const hits = new Map();
  const add = (id, matchType, matched) => {
    if (!hits.has(id)) hits.set(id, { id, matchType, matched });
  };
  const lower = raw.toLowerCase();
  const asPhone = normalizeIdentityValue(raw, 'phone');
  for (const r of await q(
    'SELECT contact_id, platform, value FROM contact_identities WHERE normalized_value = ? OR (platform = ? AND normalized_value = ?) LIMIT 50',
    [normalizeIdentityValue(raw), 'phone', asPhone],
  )) {
    add(r.contact_id, 'identity', `${r.platform}: ${r.value}`);
  }
  for (const r of await q(
    `SELECT id FROM contacts WHERE lower(display_name) = :name OR instr(lower(aliases), :alias) > 0 LIMIT 50`,
    { name: lower, alias: JSON.stringify(lower).toLowerCase() },
  )) {
    add(r.id, 'name');
  }
  // 已存的短名被线索包含（查「徐紫旎」找到「紫旎」）。只认 ≥2 字的中文名或 ≥4 字母的名字，避免 al ⊂ alan 这类误中。
  for (const r of await q(
    `SELECT id FROM contacts
     WHERE instr(:q, lower(display_name)) > 0 AND lower(display_name) <> :q
       AND ((length(display_name) >= 2 AND display_name GLOB '*[^ -~]*') OR length(display_name) >= 4)
     LIMIT 20`,
    { q: lower },
  )) {
    add(r.id, 'partial');
  }
  if (hits.size < max) {
    const rows = await q(
      `SELECT c.id,
         CASE WHEN instr(lower(c.display_name), :q) > 0 OR instr(lower(c.aliases), :q) > 0 THEN 'name'
              WHEN EXISTS (SELECT 1 FROM contact_identities i WHERE i.contact_id = c.id AND instr(i.normalized_value, :q) > 0) THEN 'identity'
              WHEN instr(lower(c.summary), :q) > 0 THEN 'summary'
              WHEN instr(lower(c.narrative), :q) > 0 OR instr(lower(c.agent_notes), :q) > 0 THEN 'story'
              ELSE 'event' END AS field
       FROM contacts c
       WHERE instr(lower(c.display_name), :q) > 0 OR instr(lower(c.aliases), :q) > 0
          OR instr(lower(c.summary), :q) > 0 OR instr(lower(c.narrative), :q) > 0 OR instr(lower(c.agent_notes), :q) > 0
          OR EXISTS (SELECT 1 FROM contact_identities i WHERE i.contact_id = c.id AND instr(i.normalized_value, :q) > 0)
          OR EXISTS (SELECT 1 FROM contact_events e WHERE e.contact_id = c.id AND instr(lower(e.text), :q) > 0)
       LIMIT :lim`,
      { q: lower, lim: max * 3 },
    );
    const order = { name: 0, identity: 1, summary: 2, story: 3, event: 4 };
    rows.sort((a, b) => order[a.field] - order[b.field]);
    // 这里都是「包含」命中（如查 ann@ 命中 joann@），只按字段排序，类型一律 text，不冒充精确命中
    for (const r of rows) add(r.id, 'text');
  }
  const ids = [...hits.keys()].slice(0, max);
  const out = [];
  for (const id of ids) {
    const c = await getContact(id, { eventLimit: 3 });
    out.push({
      id: c.id,
      name: c.name,
      kind: c.kind,
      status: c.status,
      summary: c.summary,
      aliases: c.aliases,
      matchType: hits.get(id).matchType,
      matched: hits.get(id).matched,
      identities: c.identities.map((i) => ({ platform: i.platform, value: i.value })),
      groups: c.groups.map((g) => g.name),
      agentNotes: c.agentNotes,
      recentEvents: c.events,
    });
  }
  return out;
}

async function similarNamed(name, aliases, excludeId) {
  const want = [name, ...(aliases || [])].map(nameFacet);
  // 先用分桶键在 SQL 里粗筛候选，再逐个精判；避免每次建档都扫全表。
  const terms = [...blockingKeys(want)].map((k) => k.slice(2)).filter(Boolean).slice(0, 24);
  if (!terms.length) return [];
  const where = terms.map((_, i) => `instr(lower(display_name), :t${i}) > 0 OR instr(lower(aliases), :t${i}) > 0`).join(' OR ');
  const params = Object.fromEntries(terms.map((t, i) => [`t${i}`, t]));
  const rows = await q(`SELECT id, display_name, aliases, summary, kind FROM contacts WHERE ${where} LIMIT 500`, params);
  const out = [];
  for (const r of rows) {
    if (r.id === excludeId) continue;
    const theirs = [r.display_name, ...parseAliases(r.aliases)].map(nameFacet);
    if (want.some((a) => theirs.some((b) => facetsSimilar(a, b)))) {
      out.push({ id: r.id, name: r.display_name, summary: r.summary, kind: r.kind });
    }
  }
  return out.slice(0, 10);
}

async function stats() {
  const [row] = await q(
    `SELECT
      (SELECT count(*) FROM contacts WHERE kind = 'person') AS people,
      (SELECT count(*) FROM contacts WHERE kind = 'org') AS orgs,
      (SELECT count(*) FROM contacts WHERE status = 'pending') AS pending,
      (SELECT count(*) FROM contact_groups) AS groups`,
  );
  return row;
}

/* ───────────── 写 ───────────── */

async function groupIdFor(name, statements, createdAt) {
  const n = str(name);
  if (!n) throw fail('INVALID_PARAMS', 'group name is required');
  const rows = await q('SELECT id FROM contact_groups WHERE name = ?', [n]);
  if (rows.length) return rows[0].id;
  const id = uuid();
  statements.push({
    sql: 'INSERT INTO contact_groups (id, name, description, created_at) VALUES (?, ?, ?, ?)',
    params: [id, n, '', createdAt],
  });
  return id;
}

/** 规范化并检查身份冲突；返回待插入的身份。 */
async function prepareIdentities(contactId, list, removing = new Set()) {
  const out = [];
  for (const raw of list || []) {
    if (!raw || !str(raw.value)) continue;
    const platform = normalizePlatform(raw.platform || 'other');
    const normalized = normalizeIdentityValue(raw.value, platform);
    if (!normalized) continue;
    if (out.some((o) => o.platform === platform && o.normalized === normalized)) continue;
    const owner = await q('SELECT id, contact_id FROM contact_identities WHERE platform = ? AND normalized_value = ?', [platform, normalized]);
    // 本次同时要删掉的本人旧身份（只改了大小写或格式）：先删后加，按新写法重新插入。
    if (owner.length && !(owner[0].contact_id === contactId && removing.has(owner[0].id))) {
      if (owner[0].contact_id === contactId) continue;
      throw fail('IDENTITY_CONFLICT', `${platform}:${str(raw.value)} already belongs to another contact`, {
        conflictContactId: owner[0].contact_id,
      });
    }
    out.push({ platform, value: str(raw.value), normalized, label: str(raw.label) });
  }
  return out;
}

function identityInsert(contactId, i, createdAt) {
  return {
    sql: `INSERT INTO contact_identities (id, contact_id, platform, value, normalized_value, label, note, created_at)
          VALUES (?, ?, ?, ?, ?, ?, '', ?)`,
    params: [uuid(), contactId, i.platform, i.value, i.normalized, i.label || '', createdAt],
  };
}

/**
 * 新建或更新档案。
 * - 新建：同名/相似名已存在且未传 allowDuplicate 时返回 DUPLICATE_SUSPECT 及候选。
 * - 更新：只改传入的字段；aliases / identities / groups 为追加。
 */
async function saveContact(input) {
  const createdAt = nowIso();
  const statements = [];
  const isCreate = !str(input.id);
  if (isCreate) {
    const name = str(input.name);
    if (!name) throw fail('INVALID_PARAMS', 'name is required to create a contact');
    const kind = input.kind === 'org' ? 'org' : 'person';
    const aliases = uniqueStrings(input.aliases || []);
    if (!input.allowDuplicate) {
      const similar = await similarNamed(name, aliases);
      if (similar.length) {
        throw fail('DUPLICATE_SUSPECT', 'A contact with a similar name already exists. Use get to confirm; update it by id, or pass allow_duplicate if this is a different person.', { candidates: similar });
      }
    }
    const id = uuid();
    const identities = await prepareIdentities(id, input.identities);
    const status = input.status === 'pending' ? 'pending' : 'confirmed';
    const source = ['manual', 'agent', 'import'].includes(input.source) ? input.source : 'manual';
    const latest = str(input.latest).slice(0, 120);
    statements.push({
      sql: `INSERT INTO contacts (id, kind, display_name, aliases, summary, narrative, agent_notes, status, source, created_at, updated_at, facts, latest, latest_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        id, kind, name, JSON.stringify(aliases), str(input.summary), str(input.narrative), str(input.agentNotes), status, source, createdAt, createdAt,
        JSON.stringify(normalizeFacts(input.facts)), latest, latest ? createdAt : '',
      ],
    });
    for (const i of identities) statements.push(identityInsert(id, i, createdAt));
    statements.push(...loopStatements(id, input, createdAt));
    for (const g of uniqueStrings(input.groups || [])) {
      const gid = await groupIdFor(g, statements, createdAt);
      statements.push({ sql: 'INSERT OR IGNORE INTO contact_group_members (group_id, contact_id) VALUES (?, ?)', params: [gid, id] });
    }
    await batch(statements);
    return { id, created: true };
  }

  const c = await requireContact(input.id);
  const sets = [];
  const params = [];
  const setField = (col, v) => {
    sets.push(`${col} = ?`);
    params.push(v);
  };
  if (input.name !== undefined && str(input.name)) setField('display_name', str(input.name));
  if (input.kind === 'person' || input.kind === 'org') setField('kind', input.kind);
  if (input.summary !== undefined) setField('summary', str(input.summary));
  if (input.narrative !== undefined) setField('narrative', str(input.narrative));
  if (input.agentNotes !== undefined) setField('agent_notes', str(input.agentNotes));
  if (input.status === 'pending' || input.status === 'confirmed') setField('status', input.status);
  if (Array.isArray(input.facts)) setField('facts', JSON.stringify(normalizeFacts(input.facts)));
  if (typeof input.latest === 'string') {
    setField('latest', str(input.latest).slice(0, 120));
    setField('latest_at', str(input.latest) ? createdAt : '');
  }
  let aliases = parseAliases(c.aliases);
  if (Array.isArray(input.aliases)) aliases = uniqueStrings([...aliases, ...input.aliases]);
  if (Array.isArray(input.removeAliases)) {
    const drop = new Set(input.removeAliases.map((a) => str(a).toLowerCase()));
    aliases = aliases.filter((a) => !drop.has(a.toLowerCase()));
  }
  setField('aliases', JSON.stringify(aliases));
  setField('updated_at', createdAt);
  params.push(c.id);
  statements.push({ sql: `UPDATE contacts SET ${sets.join(', ')} WHERE id = ?`, params });
  const removing = new Set((input.removeIdentityIds || []).map((rid) => str(rid)).filter(Boolean));
  for (const rid of removing) {
    statements.push({ sql: 'DELETE FROM contact_identities WHERE id = ? AND contact_id = ?', params: [rid, c.id] });
  }
  for (const i of await prepareIdentities(c.id, input.identities, removing)) statements.push(identityInsert(c.id, i, createdAt));
  for (const g of uniqueStrings(input.groups || [])) {
    const gid = await groupIdFor(g, statements, createdAt);
    statements.push({ sql: 'INSERT OR IGNORE INTO contact_group_members (group_id, contact_id) VALUES (?, ?)', params: [gid, c.id] });
  }
  statements.push(...loopStatements(c.id, input, createdAt));
  await batch(statements);
  return { id: c.id, created: false };
}

/** 「还没完的事」：新增时同一句话已开着就不重复；关闭可带一句结果。 */
function loopStatements(contactId, input, at) {
  const out = [];
  for (const l of Array.isArray(input.openLoops) ? input.openLoops.slice(0, 20) : []) {
    const text = str(l && (typeof l === 'string' ? l : l.text)).slice(0, 200);
    if (!text) continue;
    const o = typeof l === 'object' && l ? l : {};
    out.push({
      sql: `INSERT INTO contact_loops (id, contact_id, text, detail, status, since, source, created_at, updated_at)
            SELECT ?, ?, ?, ?, 'open', ?, ?, ?, ?
            WHERE NOT EXISTS (SELECT 1 FROM contact_loops WHERE contact_id = ? AND status = 'open' AND text = ?)`,
      params: [uuid(), contactId, text, str(o.detail).slice(0, 300), str(o.since).slice(0, 32), str(o.source).slice(0, 32), at, at, contactId, text],
    });
  }
  for (const l of Array.isArray(input.closeLoops) ? input.closeLoops.slice(0, 50) : []) {
    const id = typeof l === 'string' ? str(l) : str(l && l.id);
    if (!id) continue;
    const detail = typeof l === 'object' && l ? str(l.detail).slice(0, 300) : '';
    out.push({
      sql: `UPDATE contact_loops SET status = 'done', detail = CASE WHEN ? <> '' THEN ? ELSE detail END, updated_at = ? WHERE id = ? AND contact_id = ?`,
      params: [detail, detail, at, id, contactId],
    });
  }
  return out;
}

async function setLoopStatus(input) {
  const status = input.status === 'open' ? 'open' : 'done';
  await batch([{ sql: 'UPDATE contact_loops SET status = ?, updated_at = ? WHERE id = ?', params: [status, nowIso(), str(input.id)] }]);
  return { id: str(input.id), status };
}

/* ───────────── 往来 ───────────── */

const CHANNELS = new Set(['mail', 'im', 'calendar', 'cindy', 'github', 'call', 'other']);

function safeLink(v) {
  const s = str(v);
  return /^https?:\/\/[^\s]+$/i.test(s) ? s.slice(0, 500) : '';
}

/** 往来归到人：contact_id → 身份（邮箱/平台账号）→ 唯一同名。找不到就交回调用方。 */
async function resolveContact(it) {
  const tries = [];
  if (it.identity && str(it.identity.value)) tries.push([str(it.identity.platform) || 'email', str(it.identity.value)]);
  if (str(it.email)) tries.push(['email', str(it.email)]);
  for (const [platform, value] of tries) {
    let p;
    try {
      p = normalizePlatform(platform);
    } catch (_) {
      continue;
    }
    const rows = await q('SELECT contact_id FROM contact_identities WHERE platform = ? AND normalized_value = ?', [p, normalizeIdentityValue(value, p)]);
    if (rows.length) return rows[0].contact_id;
  }
  const name = str(it.name).toLowerCase();
  if (name) {
    const rows = await q(
      `SELECT id FROM contacts WHERE lower(display_name) = :name OR instr(lower(aliases), :alias) > 0 LIMIT 2`,
      { name, alias: JSON.stringify(name).toLowerCase() },
    );
    if (rows.length === 1) return rows[0].id;
  }
  return '';
}

/** 批量记往来；同一个人同一来源 id（ref）只记一次。单条失败不影响其它条。 */
async function recordInteractions(items) {
  const list = Array.isArray(items) ? items.slice(0, 200) : [];
  if (!list.length) throw fail('INVALID_PARAMS', 'items is required');
  const at = nowIso();
  const statements = [];
  const results = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const it = list[i] || {};
    try {
      let contactId = str(it.contactId);
      if (contactId) await requireContact(contactId);
      else contactId = await resolveContact(it);
      if (!contactId) {
        results.push({ index: i, ok: false, errorCode: 'UNRESOLVED', message: 'No contact matches; find or save the person first, then pass contact_id.' });
        continue;
      }
      const when = Date.parse(str(it.occurredAt));
      if (Number.isNaN(when)) throw fail('INVALID_PARAMS', 'occurred_at must be an ISO 8601 time');
      if (when > Date.now() + 2 * 86400000) throw fail('INVALID_PARAMS', 'occurred_at is in the future');
      const channel = CHANNELS.has(str(it.channel)) ? str(it.channel) : 'other';
      if (channel === 'github') {
        results.push({ index: i, ok: false, errorCode: 'GITHUB_NOT_RECORDED', message: 'GitHub activity is not an exchange with the user. Update the person with save instead: GitHub account in identities, repositories and areas they work on in facts.' });
        continue;
      }
      const occurred = new Date(when).toISOString();
      let ref;
      if (it.account !== undefined) {
        const account = str(it.account);
        if (!SOURCES.includes(channel) || !account || account.length > 200 || !validScanRef(it.ref)) {
          throw fail('INVALID_PARAMS', '带 account 的往来需要来源 channel、稳定的 account 和非空 ref（最多 500 字符）。');
        }
        // Keep the existing sync/merge key (contact_id, ref), but encode the
        // same identity as the scan receipt without syncing the account in clear text.
        ref = `scoped:v1:${await syncDigest(scanIdentity(channel, account, it.ref))}`;
      } else {
        ref = (str(it.ref) || `${channel}:${occurred}:${str(it.title).slice(0, 60)}`).slice(0, 300);
      }
      const key = `${contactId}|${ref}`;
      const dup = seen.has(key) || (await q('SELECT 1 FROM contact_interactions WHERE contact_id = ? AND ref = ?', [contactId, ref])).length > 0;
      seen.add(key);
      if (dup) {
        results.push({ index: i, ok: true, contactId, duplicate: true });
        continue;
      }
      statements.push({
        sql: `INSERT OR IGNORE INTO contact_interactions (id, contact_id, occurred_at, channel, title, summary, quote, link, ref, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [uuid(), contactId, occurred, channel, str(it.title).slice(0, 200), str(it.summary).slice(0, 600), str(it.quote).slice(0, 400), safeLink(it.link), ref, at],
      });
      results.push({ index: i, ok: true, contactId, duplicate: false });
    } catch (e) {
      results.push({ index: i, ok: false, errorCode: e.code || 'CONTACTS_ERROR', message: e.message });
    }
  }
  await batchChunks(statements);
  return {
    added: results.filter((r) => r.ok && !r.duplicate).length,
    duplicates: results.filter((r) => r.duplicate).length,
    failed: results.filter((r) => !r.ok).length,
    results: results.filter((r) => !r.ok || r.duplicate),
  };
}

async function logEvent(input) {
  const c = await requireContact(input.contactId);
  const text = str(input.text);
  if (!text) throw fail('INVALID_PARAMS', 'text is required');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(str(input.date)) ? str(input.date) : today();
  const id = uuid();
  const at = nowIso();
  await batch([
    { sql: 'INSERT INTO contact_events (id, contact_id, date, text, source, created_at) VALUES (?, ?, ?, ?, ?, ?)', params: [id, c.id, date, text, str(input.source), at] },
    { sql: 'UPDATE contacts SET updated_at = ? WHERE id = ?', params: [at, c.id] },
  ]);
  return { id, contactId: c.id, date };
}

async function deleteEvent(eventId) {
  await batch([{ sql: 'DELETE FROM contact_events WHERE id = ?', params: [str(eventId)] }]);
  return { deleted: true };
}

async function relate(input) {
  const a = await requireContact(input.fromId);
  const b = await requireContact(input.toId);
  const relation = str(input.relation);
  if (!relation) throw fail('INVALID_PARAMS', 'relation is required');
  if (input.remove) {
    await batch([{ sql: 'DELETE FROM contact_relations WHERE from_id = ? AND to_id = ? AND relation = ?', params: [a.id, b.id, relation] }]);
    return { removed: true };
  }
  if (a.id === b.id) throw fail('INVALID_PARAMS', 'cannot relate a contact to itself');
  await batch([
    {
      sql: 'INSERT OR IGNORE INTO contact_relations (id, from_id, to_id, relation, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      params: [uuid(), a.id, b.id, relation, str(input.note), nowIso()],
    },
  ]);
  return { related: true };
}

async function organize(input) {
  const ids = uniqueStrings(input.contactIds || []);
  if (!ids.length) throw fail('INVALID_PARAMS', 'contact_ids is required');
  for (const id of ids) await requireContact(id);
  const at = nowIso();
  const statements = [];
  const action = input.action;
  if (action === 'add_to_group' || action === 'remove_from_group' || action === 'move_to_group') {
    const groupName = str(input.group);
    if (!groupName) throw fail('INVALID_PARAMS', 'group is required');
    if (action === 'remove_from_group') {
      for (const id of ids) {
        statements.push({
          sql: 'DELETE FROM contact_group_members WHERE contact_id = ? AND group_id = (SELECT id FROM contact_groups WHERE name = ?)',
          params: [id, groupName],
        });
      }
    } else {
      const gid = await groupIdFor(groupName, statements, at);
      for (const id of ids) {
        if (action === 'move_to_group') statements.push({ sql: 'DELETE FROM contact_group_members WHERE contact_id = ?', params: [id] });
        statements.push({ sql: 'INSERT OR IGNORE INTO contact_group_members (group_id, contact_id) VALUES (?, ?)', params: [gid, id] });
      }
    }
  } else if (action === 'confirm' || action === 'mark_pending') {
    for (const id of ids) {
      statements.push({ sql: 'UPDATE contacts SET status = ?, updated_at = ? WHERE id = ?', params: [action === 'confirm' ? 'confirmed' : 'pending', at, id] });
    }
  } else {
    throw fail('INVALID_PARAMS', 'action must be one of add_to_group, remove_from_group, move_to_group, confirm, mark_pending');
  }
  await batchChunks(statements);
  return { action, count: ids.length };
}

/**
 * 合并：source 的身份、事件、往来、未完的事、分组、关系整体并入 target，别名取并集，叙事拼接，然后删除 source。
 * 单批原子；同时留一份快照，用户可以在资料页「拆开」。
 */
async function mergeContacts(input) {
  const src = await requireContact(input.sourceId);
  const dst = await requireContact(input.targetId);
  if (src.id === dst.id) throw fail('INVALID_PARAMS', 'source and target are the same contact');
  const aliases = uniqueStrings([...parseAliases(dst.aliases), src.display_name, ...parseAliases(src.aliases)]).filter(
    (a) => a.toLowerCase() !== dst.display_name.toLowerCase(),
  );
  const joinText = (a, b) => [str(a), str(b)].filter(Boolean).join('\n\n');
  const ids = async (sql, params) => (await qAll(sql, params)).map((r) => r.id);
  const snapshot = {
    source: src,
    target: {
      aliases: parseAliases(dst.aliases), summary: dst.summary, narrative: dst.narrative, agent_notes: dst.agent_notes,
      status: dst.status, facts: dst.facts, latest: dst.latest, latest_at: dst.latest_at, covered_from: dst.covered_from,
    },
    aliasesAfter: aliases,
    identityIds: await ids('SELECT id FROM contact_identities WHERE contact_id = ? ORDER BY id', [src.id]),
    eventIds: await ids('SELECT id FROM contact_events WHERE contact_id = ? ORDER BY id', [src.id]),
    interactionIds: await ids(
      'SELECT id FROM contact_interactions WHERE contact_id = ? AND ref NOT IN (SELECT ref FROM contact_interactions WHERE contact_id = ?) ORDER BY id',
      [src.id, dst.id],
    ),
    loopIds: await ids('SELECT id FROM contact_loops WHERE contact_id = ? ORDER BY id', [src.id]),
    groupIds: (await q('SELECT group_id FROM contact_group_members WHERE contact_id = ?', [src.id])).map((r) => r.group_id),
    // 并入者名下的旧合并记录会改挂到目标；记下来，拆开这次合并时挂回去
    repointedMergeIds: await ids('SELECT id FROM contact_merges WHERE target_id = ? ORDER BY id', [src.id]),
    // 目标原有的分组：拆开时撤回只因这次合并加进来的分组
    targetGroupIds: (await q('SELECT group_id FROM contact_group_members WHERE contact_id = ?', [dst.id])).map((r) => r.group_id),
    // 两边都有的同一来源往来，合并时会去掉来源这条；存下全文，拆开时还回去
    droppedInteractions: await qAll(
      'SELECT * FROM contact_interactions WHERE contact_id = ? AND ref IN (SELECT ref FROM contact_interactions WHERE contact_id = ?) ORDER BY id',
      [src.id, dst.id],
    ),
    relations: (await q('SELECT * FROM contact_relations WHERE from_id = ? OR to_id = ? LIMIT 100', [src.id, src.id])),
  };
  const facts = normalizeFacts([...parseFacts(dst.facts), ...parseFacts(src.facts).filter((f) => !parseFacts(dst.facts).some((g) => g.label === f.label))]);
  const covered = [str(dst.covered_from), str(src.covered_from)].filter(Boolean).sort()[0] || '';
  const at = nowIso();
  const mergeId = uuid();
  await batch([
    { sql: 'UPDATE contact_identities SET contact_id = ? WHERE contact_id = ?', params: [dst.id, src.id] },
    { sql: 'UPDATE contact_events SET contact_id = ? WHERE contact_id = ?', params: [dst.id, src.id] },
    { sql: 'UPDATE OR IGNORE contact_interactions SET contact_id = ? WHERE contact_id = ?', params: [dst.id, src.id] },
    { sql: 'DELETE FROM contact_interactions WHERE contact_id = ?', params: [src.id] },
    { sql: 'UPDATE contact_loops SET contact_id = ? WHERE contact_id = ?', params: [dst.id, src.id] },
    { sql: 'INSERT OR IGNORE INTO contact_group_members (group_id, contact_id) SELECT group_id, ? FROM contact_group_members WHERE contact_id = ?', params: [dst.id, src.id] },
    { sql: 'DELETE FROM contact_group_members WHERE contact_id = ?', params: [src.id] },
    { sql: 'UPDATE OR IGNORE contact_relations SET from_id = ? WHERE from_id = ? AND to_id <> ?', params: [dst.id, src.id, dst.id] },
    { sql: 'UPDATE OR IGNORE contact_relations SET to_id = ? WHERE to_id = ? AND from_id <> ?', params: [dst.id, src.id, dst.id] },
    { sql: 'DELETE FROM contact_relations WHERE from_id = ? OR to_id = ?', params: [src.id, src.id] },
    {
      sql: `UPDATE contacts SET aliases = ?, summary = ?, narrative = ?, agent_notes = ?, status = ?, facts = ?, covered_from = ?, updated_at = ? WHERE id = ?`,
      params: [
        JSON.stringify(aliases),
        str(dst.summary) || str(src.summary),
        joinText(dst.narrative, src.narrative),
        joinText(dst.agent_notes, src.agent_notes),
        dst.status === 'confirmed' || src.status === 'confirmed' ? 'confirmed' : 'pending',
        JSON.stringify(facts),
        covered,
        at,
        dst.id,
      ],
    },
    { sql: 'DELETE FROM contacts WHERE id = ?', params: [src.id] },
    // 甲并入乙、乙再并入丙：甲的合并记录改挂到丙，删丙时快照一起清掉
    { sql: 'UPDATE contact_merges SET target_id = ? WHERE target_id = ?', params: [dst.id, src.id] },
    {
      sql: 'INSERT INTO contact_merges (id, target_id, source_id, source_name, reason, snapshot, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      params: [mergeId, dst.id, src.id, src.display_name, str(input.reason).slice(0, 200), JSON.stringify(snapshot), at],
    },
  ]);
  return { id: dst.id, mergedFrom: src.id, mergeId };
}

/** 拆开一次合并：按快照把原档案和它带来的身份、事件、往来、未完的事、分组、关系还回去。 */
async function undoMerge(mergeId) {
  const rows = await q('SELECT * FROM contact_merges WHERE id = ?', [str(mergeId)]);
  if (!rows.length) throw fail('NOT_FOUND', `merge not found: ${mergeId}`);
  const m = rows[0];
  if (m.undone_at) throw fail('ALREADY_UNDONE', 'This merge was already undone.');
  const snap = JSON.parse(m.snapshot);
  const src = snap.source;
  if ((await q('SELECT 1 FROM contacts WHERE id = ?', [src.id])).length) throw fail('CONFLICT', 'The original contact already exists again.');
  const dst = await requireContact(m.target_id);
  const at = nowIso();
  const list = (a) => JSON.stringify(Array.isArray(a) ? a : []);
  const added = new Set((snap.aliasesAfter || []).map((a) => a.toLowerCase()));
  for (const a of snap.target.aliases || []) added.delete(a.toLowerCase());
  const keptAliases = parseAliases(dst.aliases).filter((a) => !added.has(a.toLowerCase()));
  const untouched = dst.updated_at === m.at;
  const t = snap.target;
  // 目标名下还有别的合并没拆开：那些合并带来的分组仍要保留
  const keepGroups = new Set(Array.isArray(snap.targetGroupIds) ? snap.targetGroupIds : []);
  for (const o of await q("SELECT snapshot FROM contact_merges WHERE target_id = ? AND id <> ? AND (undone_at IS NULL OR undone_at = '')", [dst.id, m.id])) {
    try {
      for (const g of JSON.parse(o.snapshot).groupIds || []) keepGroups.add(g);
    } catch (_) {
      /* 旧快照读不出就跳过 */
    }
  }
  const statements = [
    {
      sql: `INSERT INTO contacts (id, kind, display_name, aliases, summary, narrative, agent_notes, status, source, created_at, updated_at, facts, latest, latest_at, covered_from)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        src.id, src.kind, src.display_name, src.aliases || '[]', src.summary || '', src.narrative || '', src.agent_notes || '', src.status || 'confirmed',
        src.source || 'manual', src.created_at || at, at, src.facts || '[]', src.latest || '', src.latest_at || '', src.covered_from || '',
      ],
    },
    { sql: 'UPDATE contact_identities SET contact_id = ? WHERE contact_id = ? AND id IN (SELECT value FROM json_each(?))', params: [src.id, dst.id, list(snap.identityIds)] },
    { sql: 'UPDATE contact_events SET contact_id = ? WHERE contact_id = ? AND id IN (SELECT value FROM json_each(?))', params: [src.id, dst.id, list(snap.eventIds)] },
    { sql: 'UPDATE OR IGNORE contact_interactions SET contact_id = ? WHERE contact_id = ? AND id IN (SELECT value FROM json_each(?))', params: [src.id, dst.id, list(snap.interactionIds)] },
    { sql: 'UPDATE contact_loops SET contact_id = ? WHERE contact_id = ? AND id IN (SELECT value FROM json_each(?))', params: [src.id, dst.id, list(snap.loopIds)] },
    {
      sql: 'INSERT OR IGNORE INTO contact_group_members (group_id, contact_id) SELECT value, ? FROM json_each(?) WHERE value IN (SELECT id FROM contact_groups)',
      params: [src.id, list(snap.groupIds)],
    },
    ...(Array.isArray(snap.targetGroupIds)
      ? [{
          sql: 'DELETE FROM contact_group_members WHERE contact_id = ? AND group_id IN (SELECT value FROM json_each(?)) AND group_id NOT IN (SELECT value FROM json_each(?))',
          params: [dst.id, list(snap.groupIds), list([...keepGroups])],
        }]
      : []),
    untouched
      ? {
          sql: 'UPDATE contacts SET aliases = ?, summary = ?, narrative = ?, agent_notes = ?, status = ?, facts = ?, covered_from = ?, updated_at = ? WHERE id = ?',
          params: [JSON.stringify(keptAliases), t.summary || '', t.narrative || '', t.agent_notes || '', t.status || 'confirmed', t.facts || '[]', t.covered_from || '', at, dst.id],
        }
      : { sql: 'UPDATE contacts SET aliases = ?, updated_at = ? WHERE id = ?', params: [JSON.stringify(keptAliases), at, dst.id] },
  ];
  if (Array.isArray(snap.droppedInteractions) && snap.droppedInteractions.length) {
    // 一条语句还原全部，单批语句数不随往来数量增长
    statements.push({
      sql: `INSERT OR IGNORE INTO contact_interactions (id, contact_id, occurred_at, channel, title, summary, quote, link, ref, created_at)
            SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.occurred_at'), json_extract(value, '$.channel'),
                   coalesce(json_extract(value, '$.title'), ''), coalesce(json_extract(value, '$.summary'), ''),
                   coalesce(json_extract(value, '$.quote'), ''), coalesce(json_extract(value, '$.link'), ''),
                   json_extract(value, '$.ref'), coalesce(json_extract(value, '$.created_at'), ?)
            FROM json_each(?)`,
      params: [src.id, at, JSON.stringify(snap.droppedInteractions)],
    });
  }
  for (const r of (snap.relations || []).slice(0, 80)) {
    const other = r.from_id === src.id ? r.to_id : r.from_id;
    statements.push({
      sql: `INSERT OR IGNORE INTO contact_relations (id, from_id, to_id, relation, note, created_at)
            SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM contacts WHERE id = ?)`,
      params: [r.id, r.from_id, r.to_id, r.relation, r.note || '', r.created_at || at, other],
    });
    statements.push({
      sql: 'UPDATE OR IGNORE contact_relations SET from_id = ?, to_id = ? WHERE id = ? AND EXISTS (SELECT 1 FROM contacts WHERE id = ?)',
      params: [r.from_id, r.to_id, r.id, other],
    });
  }
  // 合并时改挂到目标的旧合并记录挂回原档案，之后还能接着拆开里层的合并
  statements.push({
    sql: 'UPDATE contact_merges SET target_id = ? WHERE target_id = ? AND id IN (SELECT value FROM json_each(?))',
    params: [src.id, dst.id, list(snap.repointedMergeIds)],
  });
  statements.push({ sql: 'UPDATE contact_merges SET undone_at = ? WHERE id = ?', params: [at, m.id] });
  await batch(statements);
  return { restored: src.id, name: src.display_name, targetId: dst.id, textRestored: untouched };
}

async function deleteContact(id) {
  const c = await requireContact(id);
  // Capture the post-delete projection before committing, even with sync disabled.
  // The business rows and their cached payload disappear in the same transaction.
  const syncState = await syncCapture({ deletedContactId: c.id });
  await batch([
    { sql: 'DELETE FROM contact_identities WHERE contact_id = ?', params: [c.id] },
    { sql: 'DELETE FROM contact_events WHERE contact_id = ?', params: [c.id] },
    { sql: 'DELETE FROM contact_group_members WHERE contact_id = ?', params: [c.id] },
    { sql: 'DELETE FROM contact_relations WHERE from_id = ? OR to_id = ?', params: [c.id, c.id] },
    { sql: 'DELETE FROM contact_interactions WHERE contact_id = ?', params: [c.id] },
    { sql: 'DELETE FROM contact_loops WHERE contact_id = ?', params: [c.id] },
    // 合并快照里存着被并入的人的完整档案；目标被删就一起删，不留可恢复的副本。
    { sql: 'DELETE FROM contact_merges WHERE target_id = ? OR source_id = ?', params: [c.id, c.id] },
    { sql: 'DELETE FROM plugin_meta WHERE key IN (?, ?)', params: [`qa:${c.id}`, `task:c:${c.id}`] },
    { sql: 'DELETE FROM contacts WHERE id = ?', params: [c.id] },
    ...(syncState ? syncStateStmts(syncState) : []),
  ]);
  return { deleted: c.id, name: c.display_name };
}

async function manageGroups(input) {
  const action = input.action || 'list';
  if (action === 'list') return { groups: await listGroups() };
  const name = str(input.name);
  if (!name) throw fail('INVALID_PARAMS', 'name is required');
  if (action === 'create') {
    const exists = await q('SELECT id FROM contact_groups WHERE name = ?', [name]);
    if (exists.length) return { id: exists[0].id, created: false };
    const id = uuid();
    await batch([{ sql: 'INSERT INTO contact_groups (id, name, description, created_at) VALUES (?, ?, ?, ?)', params: [id, name, str(input.description), nowIso()] }]);
    return { id, created: true };
  }
  const rows = await q('SELECT id FROM contact_groups WHERE name = ?', [name]);
  if (!rows.length) throw fail('NOT_FOUND', `group not found: ${name}`);
  if (action === 'rename') {
    const next = str(input.newName);
    if (!next) throw fail('INVALID_PARAMS', 'new_name is required');
    await batch([{ sql: 'UPDATE contact_groups SET name = ? WHERE id = ?', params: [next, rows[0].id] }]);
    return { id: rows[0].id, name: next };
  }
  if (action === 'delete') {
    await batch([
      { sql: 'DELETE FROM contact_group_members WHERE group_id = ?', params: [rows[0].id] },
      { sql: 'DELETE FROM contact_groups WHERE id = ?', params: [rows[0].id] },
    ]);
    return { deleted: name };
  }
  throw fail('INVALID_PARAMS', 'action must be list, create, rename or delete');
}

/** 相似名候选的分桶键：中文取双字片段，拉丁名取 ≥3 字母的词。只在同桶内两两比较，几千人也很快。 */
function blockingKeys(facets) {
  const keys = new Set();
  for (const f of facets) {
    if (f.cjk) {
      for (let i = 0; i + 2 <= f.norm.length; i++) keys.add(`c:${f.norm.slice(i, i + 2)}`);
    }
    for (const t of f.toks) if (t.length >= 3) keys.add(`t:${t}`);
    if (f.norm) keys.add(`n:${f.norm}`);
  }
  return keys;
}

async function findDuplicates() {
  const rows = await qAll('SELECT id, kind, display_name, aliases, summary FROM contacts ORDER BY id');
  const items = rows.map((r) => {
    const facets = [r.display_name, ...parseAliases(r.aliases)].map(nameFacet);
    return { r, facets, keys: blockingKeys(facets) };
  });
  const buckets = new Map();
  items.forEach((it, idx) => {
    for (const k of it.keys) {
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(idx);
    }
  });
  const seen = new Set();
  const pairs = [];
  for (const list of buckets.values()) {
    if (list.length < 2 || list.length > 200) continue; // 超大桶是常见字，不代表重复
    for (let x = 0; x < list.length && pairs.length < 100; x++) {
      for (let y = x + 1; y < list.length && pairs.length < 100; y++) {
        const a = items[list[x]];
        const b = items[list[y]];
        const key = `${list[x]}|${list[y]}`;
        if (seen.has(key) || a.r.kind !== b.r.kind) continue;
        seen.add(key);
        if (a.facets.some((f) => b.facets.some((g) => facetsSimilar(f, g)))) {
          pairs.push({
            a: { id: a.r.id, name: a.r.display_name, summary: a.r.summary },
            b: { id: b.r.id, name: b.r.display_name, summary: b.r.summary },
          });
        }
      }
    }
  }
  return { pairs };
}

/* ───────────── 设置与自动维护 ───────────── */

/**
 * 两种规模档位。只影响自动维护的节奏和单次改动上限；数据结构一致。
 * colleagues：同事、朋友为主，每天一次。clients：客户很多，频率更高、上限更大，并按客户公司组织。
 */
const PROFILES = {
  colleagues: {
    intervalHours: 24,
    maxChanges: 30,
    guidance: '以同事、朋友、家人为主：记录职位与团队变化、新联系方式、约定和值得记住的往来。',
  },
  clients: {
    intervalHours: 6,
    maxChanges: 100,
    guidance:
      '客户很多：每位客户联系人都挂到其公司（relate 任职，公司不存在时先建 kind:"org" 的档案），并放进以公司名命名的分组；' +
      '重点记录需求、报价、合同、跟进约定和下次联系时间，事件里写清日期。',
  },
};
const SOURCES = ['mail', 'calendar', 'im', 'cindy', 'github'];
const DEFAULT_SETTINGS = {
  profile: 'colleagues',
  macAutoSync: true,
  initialDays: 14,
  backfillMonths: 3,
  sources: { mail: true, calendar: true, im: true, cindy: true, github: false },
};

async function getSettings() {
  const saved = (await getMeta('settings')) || {};
  return { ...DEFAULT_SETTINGS, ...saved, sources: { ...DEFAULT_SETTINGS.sources, ...(saved.sources || {}) } };
}

async function setSettings(patch) {
  const next = await getSettings();
  if (patch.profile === 'colleagues' || patch.profile === 'clients') next.profile = patch.profile;
  if (typeof patch.macAutoSync === 'boolean') next.macAutoSync = patch.macAutoSync;
  if ([7, 14, 30].includes(Number(patch.initialDays))) next.initialDays = Number(patch.initialDays);
  if ([1, 3, 6, 12].includes(Number(patch.backfillMonths))) next.backfillMonths = Number(patch.backfillMonths);
  if (patch.sources && typeof patch.sources === 'object') {
    for (const k of SOURCES) if (typeof patch.sources[k] === 'boolean') next.sources[k] = patch.sources[k];
  }
  await batch([setMetaStmt('settings', next)]);
  return next;
}

/**
 * 每个来源「按时间段取新往来」的做法。不限插件：这个任务里能用的办法都可以用，
 * 按 CHANNEL_RULE 的顺序逐个试；本机加密的应用数据不去解。
 */
const CHANNEL_RULE =
  '同一平台复用一条可用路径，失败才按顺序找替代，不重复扫描同一平台；但不同平台彼此独立都要扫全（如飞书、微信、iMessage、Slack 都是独立的即时消息来源，扫完一个不能跳过其它）：' +
  '① 已安装的插件（ghost_info 查 tools）；② Cindy 自带工具；③ 本机命令行工具（gh、gog、lark-cli 等，先 which）；④ 本机能直接读的应用数据（只读，如 sqlite3 -readonly）。' +
  '微信、Telegram、飞书桌面版等应用的本地库是加密的，不要尝试解密或读取进程内存；微信优先使用已安装的微信插件（如 cindy-wechat-groups）。' +
  '读不到时把原因写进 note：系统隐私保护拦住（authorization denied / Operation not permitted）写「需要给 Cindy 开完全磁盘访问」；' +
  '命令行工具在沙盒里读不到钥匙串（gh auth status 显示 (default) 且说 token invalid，或 gog 报 keyring 错误）写「任务沙盒读不到钥匙串」，这不是登录失效，不要让用户重新登录。';

const SOURCE_GUIDE = {
  mail:
    '邮件：Gmail 插件（先 gmail_accounts，再 gmail_run 的 messages search）或 gog CLI（gog gmail search）。按时间段查，query 写 `after:<from 的 Unix 秒> before:<to 的 Unix 秒> -category:promotions -category:social`，先只取 id、时间、发件人、收件人、主题和短摘要，批量 filter 后只读未处理的真人邮件正文；不要默认展开整串或附件。' +
    '其它邮箱用对应插件；Apple 邮件可只读 ~/Library/Mail/V*/MailData/Envelope Index（sqlite），需要完全磁盘访问。ref 填邮件 message id。',
  calendar:
    '日历：日历插件（如 google_calendar 的 list_events）或 gog CLI（gog calendar events），time_min / time_max 用本时间段。参会人和会议主题记成往来，ref 填 event id。50 人以上的大会只记组织者。',
  im:
    '即时消息：所有可用平台都要逐个扫全（飞书、微信、iMessage、Slack 等彼此独立，飞书扫完不要漏掉微信或其它平台）；每个平台内群聊和单聊要分别找，单聊优先。' +
    '微信：检查已安装的微信插件（如 cindy-wechat-groups，用 ghost_info 查 tools）。先调 wechat_list_chats（传 since / until 为本时间段，可按需带 includeDirectory: true 对照通讯录备注）枚举活跃单聊和群聊，再用 wechat_chat_history（将返回的 chatId 传给 chat，另传 from、to、includeSenderIds: true，limit 最多 50）逐个会话拉取记录；未装微信插件或未连接时跳过并在 note 说明，切勿解密微信本地加密库。入库用 platform: "wechat"，优先保存微信号/wxid 与备注名。' +
    '单聊（飞书）：im_list_chats 只列群，不含单聊；用 im_search_messages，query 传一个空格 " "、chat_type 传 "p2p_chat"，结果按时间倒序，翻页直到消息早于本时间段开始，收集出现过的单聊 chat_id 和对方。' +
    '群聊（飞书）：im_list_chats，sort_type=ByActiveTimeDesc，取本时间段内有活动的群。' +
    '然后用 im_read_messages（start_time / end_time 用本时间段，page_size 50）逐个会话读；has_more 为 true 就带 page_token 继续，单个会话最多读 200 条，读不完的那一段写进 coverage 的 gaps。' +
    'iMessage / 短信：sqlite3 -readonly ~/Library/Messages/chat.db，message 表 date 是 2001-01-01 起的纳秒，handle.id 是对方手机号或邮箱，群聊看 chat_message_join 和 chat；需要完全磁盘访问。' +
    'Slack 等其它消息工具同理：私聊和群各自找全。ref 填消息 id；机器人消息不记。',
  cindy:
    'Cindy 对话：cindy_helper 的 get_chat_history（from / to 用本时间段，只看 user 和 assistant；list_sessions 按会话创建时间筛，开了很久的会话会漏，不要用它找）。插件发起的任务里这组工具可能不可用，不可用就跳过。ref 填消息 id。',
  github:
    'GitHub：只用来补全已有联系人的资料，不记往来、不开待办。用已授权的 GitHub 插件或 gh CLI，看本时间段内和用户有交集的 PR、issue 的作者与评审人；' +
    '对通讯录里已有的人，用 save 补上 GitHub 账号（identities），并在 facts 里写清「常在仓库」（如 makecindy/cindy）和「常做」（负责哪一块，如 桌面端文件树、Windows 兼容），每条 20 字内，已写过的只在变化时更新。' +
    '只在 GitHub 出现、和用户没有其它往来的人不新建档案。不要用 record 记 PR、review、评论，record 会拒收 GitHub。',
};

const DAY = 86400000;
const isoOf = (ms) => new Date(ms).toISOString();

function addMonths(ms, n) {
  const d = new Date(ms);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.getTime();
}

/** 把一段时间切成不超过 days 天的小段，新的在前。 */
function splitWindow(from, to, days) {
  const out = [];
  for (let end = to; end > from; end -= days * DAY) out.push({ from: isoOf(Math.max(from, end - days * DAY)), to: isoOf(end) });
  return out.slice(0, 60);
}

function automationPrompt(profile) {
  const p = PROFILES[profile] || PROFILES.colleagues;
  return [
    '整理我的通讯录（cindy-contacts 插件）。先读整理手册：ghost_manual({ ghost_id: "cindy-contacts", path: "tidy" })，照它做。',
    '1. 调用 ghost_call({ ghost_id: "cindy-contacts", tool: "maintenance", args: { action: "begin" } })，先按 first_step 检查并报告来源，再按时间段（segments）和来源说明（sources）逐段查找。',
    '2. 先处理各来源的新时间段；历史 backlog 只在周一且有剩余 budget 时补一项。先读轻量索引，用 maintenance filter 批量排除已处理的 ref，必要时才读正文。完整处理或确认无关后 ack；补读每页用 progress 保存续读位置。',
    '3. 新往来批量 record，每条带与 filter/ack 相同的账号 account，channel 对应 source；按人合并后 get(compact:true)，只 save 有实质变化的字段和待办。值得记的真人没有档案才新建；重复记录不重写档案。',
    `4. 本次最多改 ${p.maxChanges} 人，扫描与正文读取遵守 begin.budget；到预算即保存缺口并收尾，不为清空历史继续加页。`,
    '5. 最后调用 maintenance，action 为 "end"，带上 begin 返回的 run_id、扫描与新增更新的数量，以及 coverage（每个来源读全了没有、哪里没读完）。',
  ].join('\n');
}

async function automationStatus(choice) {
  if (typeof cindy.deviceSync !== 'function') return { available: false, code: 'UNSUPPORTED_CAPABILITY' };
  try {
    const r = await cindy.deviceSync(choice ? { op: 'selectAutomationHost', revision: choice.revision, useThisDevice: choice.useThisDevice } : { op: 'automationHost' });
    if (!r?.ok || !Number.isSafeInteger(r.revision) || typeof r.selected !== 'boolean' || typeof r.isPrimary !== 'boolean' ||
        !['active', 'paused', 'expired', 'none'].includes(r.localSchedule)) {
      return { available: false, code: r?.errorCode || 'UNSUPPORTED_CAPABILITY' };
    }
    return { available: true, revision: r.revision, selected: r.selected, isPrimary: r.isPrimary, deviceName: r.deviceName, localSchedule: r.localSchedule };
  } catch (_) {
    return { available: false, code: 'AUTOMATION_HOST_UNAVAILABLE' };
  }
}

async function requestAutomation() {
  const role = await automationStatus();
  if (!role.available || !role.isPrimary) throw fail('PRIMARY_REQUIRED', '请先在通讯录设置中选择自动整理主机。');
  if (role.localSchedule !== 'none') return { existing: true };
  const settings = await getSettings();
  const p = PROFILES[settings.profile] || PROFILES.colleagues;
  if (!cindy.agent || typeof cindy.agent.requestSchedule !== 'function') {
    throw fail('UNSUPPORTED', '当前 Cindy 版本不支持由插件请求新建自动化');
  }
  let preRunCheck = false;
  if (cindy.checks && cindy.request) {
    try {
      const [checks, points] = await Promise.all([cindy.checks.list(), cindy.request({ kind: 'control-points' })]);
      preRunCheck = checks?.ok === true && points?.points?.some(point => point.id === 'will-schedule-run' && point.active === true) === true;
    } catch (_) { /* Older or unapproved hosts retain the existing creation flow. */ }
  }
  const r = await cindy.agent.requestSchedule({
    name: (await taskNames()).schedule,
    prompt: automationPrompt(settings.profile),
    intervalMs: p.intervalHours * 3600 * 1000,
    primaryDeviceOnly: true,
    ...(preRunCheck ? { preRunCheck: true } : {}),
  });
  if (!r || r.ok === false) throw fail((r && r.errorCode) || 'SCHEDULE_FAILED', (r && r.message) || '没有打开自动化面板');
  return { opened: true };
}

async function availableChangeChecks() {
  if (!cindy.checks) return [];
  try {
    const result = await cindy.checks.list();
    return result?.ok && Array.isArray(result.providers) ? result.providers : [];
  } catch (_) { return []; }
}

/** Outside the model: only complete, explicitly bound sources can certify an empty window. */
async function checkBeforeTidy(deadline) {
  if (!cindy.checks) return 'allow';
  await ensureReady();
  if (pendingImport) await pendingImport;
  const before = await serial(async () => ({ settings: await getSettings(),
    meta: (await getMeta('maintenance')) || { runs: [] }, status: await getMeta('sources_status') }));
  const enabled = SOURCES.filter(source => before.settings.sources[source]);
  const now = Date.now(), to = isoOf(now), checks = [], bySource = new Map();
  for (const source of enabled) {
    const item = before.status?.items?.find(item => item.source === source);
    const checkpoint = before.meta.sources?.[source]?.checkpoint;
    // First scan, another account path, missing grant or stale history needs the existing Agent path.
    if (item?.status !== 'ok' || !Array.isArray(item.check_providers) || !item.check_providers.length ||
        !checkpoint || !(Date.parse(checkpoint) < now) || now - Date.parse(checkpoint) > 30 * DAY) continue;
    // Keep the same one-hour safety overlap as the Agent scan: delayed indexing
    // must remain discoverable after an earlier empty check.
    const group = item.check_providers.map(providerId => ({ providerId, source, from: isoOf(Date.parse(checkpoint) - 3600000), to }));
    bySource.set(source, group);
    checks.push(...group);
  }
  let result;
  if (checks.length) {
    try { result = await cindy.checks.probe(checks); } catch (_) { return 'allow'; }
  }
  const empty = [];
  if (result?.ok && Array.isArray(result.results)) {
    for (const [source, group] of bySource) {
      if (group.every(check => result.results.some(value => value.providerId === check.providerId && value.source === source &&
          value.from === check.from && value.to === check.to && value.state === 'unchanged'))) empty.push(source);
    }
  }
  return serial(async () => {
    if (typeof deadline === 'number' && Date.now() >= deadline - 200) return 'allow';
    // A concurrent settings change, scan or source rebind invalidates the entire observation.
    const settings = await getSettings(), status = await getMeta('sources_status');
    const meta = (await getMeta('maintenance')) || { runs: [] };
    if (JSON.stringify(settings) !== JSON.stringify(before.settings) || JSON.stringify(status) !== JSON.stringify(before.status) ||
        JSON.stringify(meta.sources) !== JSON.stringify(before.meta.sources)) return 'allow';
    const sources = { ...(meta.sources || {}) };
    for (const source of empty) sources[source] = { ...sources[source], checkpoint: to, coverage: 'complete', at: to };
    const proof = { to, empty, settings: JSON.stringify(settings), status: JSON.stringify(status), sources: JSON.stringify(sources) };
    await batch([setMetaStmt('maintenance', { ...meta, sources }), setMetaStmt('change_check', proof)]);
    const dueBackfill = new Date(now).getDay() === 1 && (meta.backlog || []).some(gap =>
      enabled.includes(gap.source) && (!gap.retryAfter || Date.parse(gap.retryAfter) <= now));
    return !dueBackfill && enabled.every(source => empty.includes(source)) ? 'skip' : 'allow';
  });
}

/**
 * 按时间段整理。三种范围共用一套做法，只是时间段不同：
 * - recent：上次整理 → 现在（往前多看 1 小时防漏）；第一次是最近 initialDays 天。
 * - backfill：所有人往前补 months 个月。
 * - contact：只补一个人，往前补 months 个月，只按这个人的身份去查。
 */
async function maintenanceBegin(input) {
  const settings = await getSettings();
  const p = PROFILES[settings.profile] || PROFILES.colleagues;
  const meta = (await getMeta('maintenance')) || { runs: [] };
  const coverage = await getMeta('coverage');
  const scope = ['recent', 'backfill', 'contact'].includes(input.scope) ? input.scope : 'recent';
  const months = Math.min(24, Math.max(1, Math.floor(Number(input.months) || settings.backfillMonths)));
  const now = Date.now();
  const initialFrom = now - settings.initialDays * DAY;
  let from;
  let to;
  let contact = null;
  const proof = scope === 'recent' ? await getMeta('change_check') : null;
  const status = await getMeta('sources_status');
  const freshProof = proof && now - Date.parse(proof.to) >= 0 && now - Date.parse(proof.to) < 60000 &&
    proof.settings === JSON.stringify(settings) && proof.status === JSON.stringify(status) && proof.sources === JSON.stringify(meta.sources);
  const checkedEmpty = freshProof ? proof.empty : [];
  const enabled = SOURCES.filter((k) => settings.sources[k] && !checkedEmpty.includes(k));
  // 每个来源各自从上次读完的地方接着读（往前多看 1 小时防漏）；最多往前 30 天，更早的交给回补。
  const sourceFrom = {};
  const skipped = [];
  if (scope === 'recent') {
    to = freshProof ? Date.parse(proof.to) : now;
    for (const k of enabled) {
      const cp = (meta.sources && meta.sources[k] && meta.sources[k].checkpoint) || meta.checkpoint || '';
      let f = cp ? Date.parse(cp) - 3600000 : initialFrom;
      // 超过 30 天没读的部分不塞进这一轮，记成待补，下一轮先补，不会被跳过。
      if (f < now - 30 * DAY) skipped.push({ source: k, where: '整个来源', from: isoOf(f), to: isoOf(now - 30 * DAY), reason: '超过 30 天没读到' });
      f = Math.max(f, now - 30 * DAY);
      if (!(f < to)) f = to - 3600000;
      sourceFrom[k] = f;
    }
    from = enabled.length ? Math.min(...enabled.map((k) => sourceFrom[k])) : initialFrom;
  } else if (scope === 'backfill') {
    to = coverage && coverage.from ? Date.parse(coverage.from) : initialFrom;
    from = addMonths(to, -months);
  } else {
    const c = await requireContact(input.contactId);
    to = c.covered_from ? Date.parse(c.covered_from) : coverage && coverage.from ? Date.parse(coverage.from) : initialFrom;
    from = addMonths(to, -months);
    const identities = await q("SELECT platform, value FROM contact_identities WHERE contact_id = ? AND platform <> 'apple-contacts' ORDER BY created_at", [c.id]);
    contact = { id: c.id, name: c.display_name, aliases: parseAliases(c.aliases), identities };
  }
  const run = {
    runId: uuid(),
    scope,
    from: isoOf(from),
    to: isoOf(to),
    contactId: contact ? contact.id : '',
    contactName: contact ? contact.name : '',
    firstRun: scope === 'recent' && !meta.checkpoint,
    sources: enabled,
    sourceFrom: Object.fromEntries(enabled.map((k) => [k, isoOf(sourceFrom[k] ?? from)])),
    startedAt: nowIso(),
  };
  const metaWrites = [setMetaStmt(`run:${run.runId}`, run)];
  if (skipped.length) {
    const known = meta.backlog || [];
    const added = skipped
      .filter((g) => !known.some((b) => b.source === g.source && b.where === g.where && b.from === g.from))
      .map((g) => ({ id: uuid(), ...g, addedAt: nowIso() }));
    if (added.length) {
      meta.backlog = [...known, ...added];
      metaWrites.push(setMetaStmt('maintenance', meta));
    }
  }
  const allBacklog = scope === 'recent' ? (meta.backlog || []).filter((g) => settings.sources[g.source]) : [];
  const due = allBacklog.filter((g) => !g.retryAfter || Date.parse(g.retryAfter) <= now);
  const backlog = due.slice(0, 1);
  run.backlogPositions = backlog.map((gap) => ({ id: gap.id, revision: gap.revision || null }));
  // Rebuild after capturing the issued positions; setMetaStmt serializes immediately.
  metaWrites[0] = setMetaStmt(`run:${run.runId}`, run);
  await batch(metaWrites);
  const sources = enabled.map((k) => ({
    source: k,
    from: isoOf(sourceFrom[k] !== undefined ? sourceFrom[k] : from),
    to: isoOf(to),
    how: SOURCE_GUIDE[k],
  }));
  return {
    run_id: run.runId,
    scope,
    from: run.from,
    to: run.to,
    first_run: run.firstRun,
    segments: splitWindow(from, to, scope === 'recent' ? 7 : 14),
    sources,
    checked_empty: checkedEmpty,
    available_checks: await availableChangeChecks(),
    backlog: backlog.map(({ revision, ...gap }) => gap),
    backlog_pending: allBacklog.length,
    backlog_deferred: allBacklog.length - backlog.length,
    budget: { max_index_items: 200, max_body_reads: 30, max_source_calls: 40, max_backlog_items: 1, max_backlog_index_items: 50 },
    previous_sources: await getMeta('sources_status'),
    contact,
    max_changes: scope === 'contact' ? 1 : p.maxChanges,
    guidance:
      (scope === 'contact'
        ? `只查与「${contact.name}」有关的往来：用上面的身份（邮箱、平台账号）和名字去各来源搜索这段时间。`
        : p.guidance) + ' 新往来批量 record，按人聚合后 get(compact:true)，只 save 有实质变化的字段与待办；旧事不覆盖较新的 latest。',
    stats: await stats(),
    coverage_rule:
      '收尾 end 必须带 coverage：每个来源写 complete（这段时间读全了）/ partial（读了一部分，gaps 写清哪个会话或哪类、哪段时间没读到、为什么）/ none（没读到）。' +
      '先读本轮新内容，预算有余才补返回的 backlog；其他欠账保留，不自行展开。partial 缺口带准确账号、时间和 resume（原查询与分页位置）；补读每页用 progress 续接，阻塞用 blocked 延后重试。已处理的索引用 filter/ack 去重，未处理的不得 ack 或标 complete。',
    first_step:
      'available_checks 列出无需模型的来源检查。实际查询覆盖某来源的全部账号/路径后，在 sources_status 对应项的 check_providers 填覆盖全部路径的 providerId 数组；不能覆盖则填 []，不得用一个 Gmail 检查代替其它邮箱或聊天。checked_empty 已由程序检查且推进进度，不重复查询。' +
      '优先复用 previous_sources 中的可用读取路径；实际查询成功即完成来源检查，不另外探测同源的所有工具。路径失败再按 channel_rule 找替代；上轮权限或环境未变化时报告仍不可用，不逐轮重复探测所有入口。' +
      '再调用 maintenance，action 为 "sources"，sources_status 写每个来源的 status：ok / missing（没装）/ unauthorized（没连接或没授权）/ unavailable（这个任务里用不了）/ error，note 写一句用的办法或读不到的原因。',
    channel_rule: CHANNEL_RULE,
    manual: 'ghost_manual({ ghost_id: "cindy-contacts", path: "tidy" })',
  };
}

function normalizeResume(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw fail('INVALID_PARAMS', 'resume 需要 account/query/cursor 对象。');
  const resume = {};
  for (const [key, limit] of [['account', 200], ['query', 2000], ['cursor', 4000]]) {
    if (typeof value[key] !== 'string' || value[key].length > limit || (key === 'account' && !value[key].trim())) throw fail('INVALID_PARAMS', `resume.${key} 需要有效字符串（最多 ${limit} 字符），不能截断分页位置。`);
    resume[key] = value[key];
  }
  return { resume };
}

function appendGaps(previous, gaps, now) {
  const out = [...previous];
  const key = (g) => JSON.stringify([g.source, g.where, g.from, g.to, g.resume?.account || '', g.resume?.query || '']);
  const known = new Set(out.map(key));
  for (const g of gaps) {
    if (known.has(key(g))) continue;
    known.add(key(g));
    out.push({ id: uuid(), ...g, addedAt: now });
  }
  return out;
}

/** Receipts live beside local maintenance state, never contain mail bodies or credentials.
 * filter is read-only: only ack, after BOTH recording and updating a person, can skip future reads.
 * Account + source + immutable item/revision id is the key; sender/thread ids are not safe keys.
 */
const validScanRef = (ref) => typeof ref === 'string' && !!ref.trim() && ref.length <= 500;
const scanIdentity = (source, account, ref) => JSON.stringify([source, account, ref]);

async function maintenanceRefs(input) {
  const source = str(input.source);
  const account = str(input.account);
  if (!SOURCES.includes(source) || !account || account.length > 200 || !Array.isArray(input.refs) || !input.refs.length || input.refs.length > 100 || input.refs.some((r) => !validScanRef(r))) {
    throw fail('INVALID_PARAMS', 'filter/ack 需要 source、稳定的 account 标识和 1–100 个非空 ref（每个最多 500 字符）。');
  }
  const refs = [...new Set(input.refs)];
  const keys = refs.map((ref) => `scan:${scanIdentity(source, account, ref)}`);
  if (input.action === 'filter') {
    const rows = await q(`SELECT key FROM plugin_meta WHERE key IN (${keys.map(() => '?').join(',')})`, keys);
    const seen = new Set(rows.map((r) => r.key));
    return { unseen: refs.filter((_, i) => !seen.has(keys[i])), skipped: seen.size };
  }
  const now = nowIso();
  await batch(keys.map((key) => setMetaStmt(key, { at: now })));
  return { acknowledged: keys.length };
}

function issuedBacklogPosition(run, id) {
  return run?.backlogPositions?.find(position => position.id === id);
}

function isCurrentBacklogPosition(position, gap) {
  return !!position && position.revision === (gap.revision || null);
}

/** Save a page immediately. A blocked gap retains its cursor and backs off instead of
 * rereading the same old mailbox every day. Unattempted gaps are never counted as failures.
 */
async function maintenanceProgress(input) {
  const run = await getMeta(`run:${str(input.runId)}`);
  const id = str(input.backlogId);
  const position = issuedBacklogPosition(run, id);
  if (!position) throw fail('INVALID_PARAMS', 'progress 需要本轮 begin 返回的 run_id 和 backlog_id。');
  if (!['partial', 'blocked', 'complete'].includes(input.status)) throw fail('INVALID_PARAMS', 'progress.status 需要 partial / blocked / complete。');
  const meta = (await getMeta('maintenance')) || { runs: [] };
  const backlog = [...(meta.backlog || [])];
  const index = backlog.findIndex((g) => g.id === id);
  if (index < 0) return { recorded: true, complete: true };
  const prev = backlog[index];
  if (!isCurrentBacklogPosition(position, prev)) {
    throw fail('STALE_BACKLOG', '另一轮已更新此欠账。不要重试旧断点，结束本轮并从下一次 begin 返回的位置续读。');
  }
  if (input.status === 'complete') backlog.splice(index, 1);
  else if (input.status === 'blocked') {
    const attempts = Math.min(10, (Number(prev.attempts) || 0) + 1);
    backlog[index] = { ...prev, attempts, retryAfter: isoOf(Date.now() + Math.min(7, 2 ** (attempts - 1)) * DAY), lastAttemptAt: nowIso(), reason: str(input.note).slice(0, 160) || prev.reason };
  } else {
    const remaining = normalizeCoverage([{ source: prev.source, coverage: 'partial', gaps: [input.remaining] }])[0]?.gaps[0];
    if (!remaining || !remaining.from || !remaining.to || Date.parse(remaining.from) >= Date.parse(remaining.to) || (prev.from && Date.parse(remaining.from) < Date.parse(prev.from)) || (prev.to && Date.parse(remaining.to) > Date.parse(prev.to))) {
      throw fail('INVALID_PARAMS', 'partial 需要 remaining：原缺口范围内的未读时间段、位置和原因；分页时保留原查询与下一页 cursor。');
    }
    if (prev.resume && (!remaining.resume || remaining.resume.account !== prev.resume.account || remaining.resume.query !== prev.resume.query)) {
      throw fail('INVALID_PARAMS', '分页续接必须保留原 account 和 query；cursor 失效时保留原查询并传空 cursor，借助 filter 排除已处理条目。');
    }
    backlog[index] = { ...prev, ...remaining, attempts: 0, retryAfter: '', lastAttemptAt: nowIso() };
  }
  if (input.status === 'complete') {
    await batch([setMetaStmt('maintenance', { ...meta, backlog })]);
    return { recorded: true, complete: true };
  }
  const { revision: _previousRevision, ...remaining } = backlog[index];
  // The tool router serializes updates. Advance the gap and its writer's snapshot
  // in the same batch so only the writer can resume from the position it just saved.
  backlog[index] = { ...remaining, revision: uuid() };
  position.revision = backlog[index].revision;
  await batch([setMetaStmt('maintenance', { ...meta, backlog }), setMetaStmt(`run:${run.runId}`, run)]);
  return { recorded: true, complete: false, remaining };
}

function normalizeCoverage(list) {
  const out = [];
  for (const c of Array.isArray(list) ? list.slice(0, 10) : []) {
    const source = str(c && c.source);
    if (!SOURCES.includes(source) || out.some((x) => x.source === source)) continue;
    let coverage = ['complete', 'partial', 'none'].includes(str(c.coverage)) ? str(c.coverage) : 'none';
    const gaps = [];
    // Persist every reported gap before advancing any checkpoint. The budget
    // bounds issuing work, not how many gaps we can safely forget.
    for (const g of Array.isArray(c.gaps) ? c.gaps : []) {
      const where = str(g && g.where).slice(0, 120);
      const from = str(g && g.from);
      const to = str(g && g.to);
      if (!where && Number.isNaN(Date.parse(from))) {
        throw fail('INVALID_PARAMS', '缺口需要明确的位置或有效的开始时间，不能跳过未读区间。');
      }
      gaps.push({ where, from: Number.isNaN(Date.parse(from)) ? '' : from, to: Number.isNaN(Date.parse(to)) ? '' : to, reason: str(g && g.reason).slice(0, 160), ...normalizeResume(g && g.resume) });
    }
    // 说读了一部分却没写缺口在哪：推进检查点会把没读的部分永久跳过，按没读到处理。
    if (coverage === 'partial' && !gaps.length) coverage = 'none';
    out.push({ source, coverage, gaps, note: str(c.note).slice(0, 160) });
  }
  return out;
}

async function maintenanceEnd(input) {
  const meta = (await getMeta('maintenance')) || { runs: [] };
  const now = nowIso();
  const num = (v) => Math.max(0, Math.floor(Number(v) || 0));
  const statements = [];
  let run = null;
  if (str(input.runId)) {
    run = await getMeta(`run:${str(input.runId)}`);
    if (!run) throw fail('NOT_FOUND', 'run_id not found or already ended; call begin again.');
    statements.push({ sql: 'DELETE FROM plugin_meta WHERE key = ?', params: [`run:${run.runId}`] });
  }
  const record = {
    at: now,
    scope: run ? run.scope : 'recent',
    from: run ? run.from : '',
    to: run ? run.to : '',
    scanned: num(input.scanned),
    created: num(input.created),
    updated: num(input.updated),
    pending: num(input.pending),
    note: str(input.note).slice(0, 300),
    contactId: run ? run.contactId || '' : '',
  };
  const next = { ...meta, runs: [record, ...(meta.runs || [])].slice(0, 10) };
  let checkpoint = meta.checkpoint || '';
  const covs = normalizeCoverage(input.coverage);
  if (run && Array.isArray(run.sources)) {
    const missing = run.sources.filter((k) => !covs.some((c) => c.source === k));
    if (missing.length) {
      throw fail('COVERAGE_REQUIRED', `end 需要 coverage：给 ${missing.join('、')} 各写 complete / partial / none（partial 带 gaps）。`);
    }
  }
  if (run && run.scope !== 'recent' && Array.isArray(run.sources)) {
    // 回补：没读到的整段和读了一部分的缺口记成待补，下一轮先补，不会因覆盖日期前移被跳过。
    const where = run.scope === 'contact' ? `只补「${run.contactName || run.contactId}」` : '整个来源';
    const gaps = [];
    for (const c of covs) {
      if (!run.sources.includes(c.source)) continue;
      if (c.coverage === 'none') gaps.push({ source: c.source, where, from: run.from, to: run.to, reason: c.note || '回补时没读到' });
      for (const g of c.gaps) gaps.push({ source: c.source, ...g, where: g.where || where });
    }
    if (gaps.length) next.backlog = appendGaps(meta.backlog || [], gaps, now);
  }
  if (run && run.scope === 'recent' && Array.isArray(run.sources)) {
    // 只有读全或读了一部分（缺口记成待补）的来源才推进；没读到的来源保持原位。
    const sources = { ...(meta.sources || {}) };
    let backlog = (meta.backlog || []).filter((g) => !(Array.isArray(input.backlogDone) &&
      input.backlogDone.includes(g.id) && isCurrentBacklogPosition(issuedBacklogPosition(run, g.id), g)));
    for (const c of covs) {
      if (!run.sources.includes(c.source)) continue;
      if (c.coverage === 'complete' || c.coverage === 'partial') sources[c.source] = { checkpoint: Date.parse(sources[c.source]?.checkpoint) > Date.parse(run.to) ? sources[c.source].checkpoint : run.to, coverage: c.coverage, at: now };
      else sources[c.source] = { ...(sources[c.source] || {}), coverage: 'none', at: now };
      backlog = appendGaps(backlog, c.gaps.map((g) => ({ source: c.source, ...g, from: g.from || run.sourceFrom?.[c.source] || run.from, to: g.to || run.to })), now);
    }
    // 缺口补完前一直留着；展示/处理有预算，但不能靠截断队列丢掉未读内容。
    next.sources = sources;
    next.backlog = backlog;
    const cps = run.sources.map((k) => (sources[k] && sources[k].checkpoint) || '').filter(Boolean).sort();
    checkpoint = cps.length && cps.length === run.sources.length ? cps[0] : meta.checkpoint || run.from;
    next.checkpoint = checkpoint;
    next.lastRunAt = now;
    next.last = { ...record, coverage: covs.map((c) => ({ source: c.source, coverage: c.coverage, gaps: c.gaps.length })) };
  } else if (run ? run.scope === 'recent' : str(input.checkpoint)) {
    // 不带 run_id 的旧做法只按调用方明确给的时间推进，不再默认推到现在。
    checkpoint = run ? run.to : str(input.checkpoint);
    if (Number.isNaN(Date.parse(checkpoint)) || Date.parse(checkpoint) > Date.now() + 3600000) checkpoint = now;
    next.checkpoint = checkpoint;
    next.lastRunAt = now;
    next.last = record;
  }
  statements.push(setMetaStmt('maintenance', next));
  const coverage = (await getMeta('coverage')) || {};
  // 回补报了 coverage 却一个来源都没读到时，不算补过这段。
  const readSome = !covs.length || covs.some((c) => c.coverage !== 'none');
  if (run && run.scope !== 'recent' && !readSome) {
    // 不推进 coverage / covered_from
  } else if (run && run.scope === 'recent' && (run.firstRun || !coverage.from)) {
    statements.push(setMetaStmt('coverage', { from: coverage.from && coverage.from < run.from ? coverage.from : run.from }));
  } else if (run && run.scope === 'backfill') {
    statements.push(setMetaStmt('coverage', { from: coverage.from && coverage.from < run.from ? coverage.from : run.from }));
  } else if (run && run.scope === 'contact') {
    statements.push({
      sql: "UPDATE contacts SET covered_from = CASE WHEN covered_from <> '' AND covered_from < ? THEN covered_from ELSE ? END WHERE id = ?",
      params: [run.from, run.from, run.contactId],
    });
  }
  await batch(statements);
  return { recorded: true, scope: record.scope, checkpoint };
}

const SOURCE_STATES = new Set(['ok', 'missing', 'unauthorized', 'unavailable', 'error', 'skipped']);

/** 整理开始时 AI 先逐个确认来源能不能用，报回来给页面显示（插件自己看不到装了哪些插件）。 */
async function reportSources(list) {
  const items = [];
  const prev = (await getMeta('sources_status')) || { items: [] };
  const providers = (Array.isArray(list) && list.some(item => item?.check_providers?.length)) ? await availableChangeChecks() : [];
  for (const x of Array.isArray(list) ? list.slice(0, 10) : []) {
    const source = str(x && x.source);
    if (!SOURCES.includes(source)) continue;
    const item = { source, status: SOURCE_STATES.has(str(x.status)) ? str(x.status) : 'error', note: str(x.note).slice(0, 160) };
    if (x.check_providers !== undefined) {
      if (!Array.isArray(x.check_providers) || x.check_providers.length > 16 ||
          x.check_providers.some(id => typeof id !== 'string' || !providers.some(provider => provider.providerId === id && provider.sources.includes(source))))
        throw fail('INVALID_PARAMS', 'check_providers must name available checks for the entire source');
      item.check_providers = item.status === 'ok' ? [...new Set(x.check_providers)] : [];
    } else {
      const old = prev.items.find(value => value.source === source);
      item.check_providers = item.status === 'ok' && old?.status === 'ok' && old.note === item.note ? old.check_providers || [] : [];
    }
    items.push(item);
  }
  if (!items.length) throw fail('INVALID_PARAMS', 'sources_status is required');
  const merged = [...items, ...prev.items.filter((p) => !items.some((i) => i.source === p.source))];
  await batch([setMetaStmt('sources_status', { at: nowIso(), items: merged })]);
  const usable = items.filter((i) => i.status === 'ok').map((i) => i.source);
  return {
    recorded: items.length,
    usable,
    next: usable.length
      ? '先按各来源的 from/to 读新内容；遵守 budget，剩余预算才续读本轮返回的 backlog。'
      : '没有可用的来源：不要继续查找，直接调用 maintenance end（带 run_id），note 里写清每个来源为什么不能用。',
  };
}

async function maintenance(input) {
  if (input.action === 'filter' || input.action === 'ack') return maintenanceRefs(input);
  if (input.action === 'progress') return maintenanceProgress(input);
  if (input.action === 'sources') return reportSources(input.sourcesStatus);
  if (input.action === 'begin') {
    maybeAutoSyncMac();
    return maintenanceBegin(input);
  }
  if (input.action === 'end') {
    if (Array.isArray(input.sourcesStatus) && input.sourcesStatus.length) await reportSources(input.sourcesStatus);
    const result = await maintenanceEnd(input);
    try {
      // 升级整理（含备份）成功后才顺手收拾；备份没成功时一条都不删
      const cleaned = await getMeta('profile_cleanup');
      if (cleaned && cleaned.version >= PROFILE_CLEANUP_VERSION) result.cleaned = await tidyStoredProfiles();
    } catch (_) {
      /* 收拾失败不影响这轮整理的结果 */
    }
    const cov = normalizeCoverage(input.coverage);
    if (cov.length) {
      const prev = (await getMeta('sources_status')) || { at: nowIso(), items: [] };
      const items = prev.items.map((i) => {
        const c = cov.find((x) => x.source === i.source);
        return c ? { ...i, coverage: c.coverage, gaps: c.gaps.length, coverageNote: c.note || (c.gaps[0] && `${c.gaps[0].where} ${c.gaps[0].reason}`.trim()) || '' } : i;
      });
      for (const c of cov) {
        if (!items.some((i) => i.source === c.source)) items.push({ source: c.source, status: c.coverage === 'none' ? 'error' : 'ok', note: '', coverage: c.coverage, gaps: c.gaps.length, coverageNote: c.note });
      }
      await batch([setMetaStmt('sources_status', { ...prev, items })]);
    }
    return result;
  }
  throw fail('INVALID_PARAMS', 'action must be begin, sources or end');
}

/** 批量建档/更新，单次最多 100 条；逐条返回结果，单条失败不影响其它条。 */
async function saveMany(items) {
  const list = Array.isArray(items) ? items.slice(0, 100) : [];
  if (!list.length) throw fail('INVALID_PARAMS', 'items is required');
  const results = [];
  for (let i = 0; i < list.length; i++) {
    try {
      const r = await saveContact(list[i]);
      results.push({ index: i, ok: true, id: r.id, created: r.created });
    } catch (e) {
      results.push({ index: i, ok: false, errorCode: e.code || 'CONTACTS_ERROR', message: e.message, ...(e.extra || {}) });
    }
  }
  return { saved: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
}

let macSyncing = false;
/**
 * 用户曾经手动从 macOS 通讯录导入过，才在之后每天自动增量对账一次（不调用模型）。
 * 在后台排进串行队列，不阻塞当前请求；失败（如用户撤销了授权）只记录不打扰。
 */
async function maybeAutoSyncMac() {
  if (macSyncing || state.importing) return;
  macSyncing = true;
  try {
    await serial(async () => {
      if (!(await getSettings()).macAutoSync) return;
      let last = await getMeta('system_import');
      if (!last || !last.at) {
        // 从旧版智能通讯录迁来、档案里已经关联 Mac 名片的，等同于导入过。
        const [{ n }] = await q("SELECT count(*) AS n FROM contact_identities WHERE platform = 'apple-contacts'");
        if (!Number(n)) return;
        last = { at: '1970-01-01T00:00:00.000Z' };
      }
      // 读取字段变多时无需等满一天。
      if (Date.now() - Date.parse(last.at) < DAY && (Number(last.fields) || 1) >= SYSTEM_FIELDS_VERSION) return;
      if ((await platform()) !== 'darwin') return;
      try {
        const r = await importSystem({ dryRun: false, auto: true });
        if (r && (r.created || r.updated)) notifyChanged();
      } catch (e) {
        await batch([setMetaStmt('system_import', { ...last, at: nowIso(), lastError: e.code || 'FAILED' })]);
      }
    });
  } catch (_) { /* Automatic reconciliation remains best effort. */ }
  finally {
    macSyncing = false;
  }
}

/* ───────────── 导入：旧版内置通讯录 ───────────── */

const LEGACY_IMPORT = [
  {
    table: 'contacts',
    page: 50,
    sql: `INSERT OR IGNORE INTO contacts (id, kind, display_name, aliases, summary, narrative, agent_notes, status, source, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    cols: ['id', 'kind', 'display_name', 'aliases', 'summary', 'narrative', 'agent_notes', 'status', 'source', 'created_at', 'updated_at'],
  },
  {
    table: 'contact_groups',
    page: 200,
    sql: 'INSERT OR IGNORE INTO contact_groups (id, name, description, created_at) VALUES (?, ?, ?, ?)',
    cols: ['id', 'name', 'description', 'created_at'],
  },
  {
    table: 'contact_identities',
    page: 200,
    sql: `INSERT OR IGNORE INTO contact_identities (id, contact_id, platform, value, normalized_value, label, note, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    cols: ['id', 'contact_id', 'platform', 'value', 'normalized_value', 'label', 'note', 'created_at'],
  },
  {
    table: 'contact_events',
    page: 100,
    sql: 'INSERT OR IGNORE INTO contact_events (id, contact_id, date, text, source, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    cols: ['id', 'contact_id', 'date', 'text', 'source', 'created_at'],
  },
  {
    table: 'contact_group_members',
    page: 200,
    sql: 'INSERT OR IGNORE INTO contact_group_members (group_id, contact_id) VALUES (?, ?)',
    cols: ['group_id', 'contact_id'],
  },
  {
    table: 'contact_relations',
    page: 200,
    sql: 'INSERT OR IGNORE INTO contact_relations (id, from_id, to_id, relation, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    cols: ['id', 'from_id', 'to_id', 'relation', 'note', 'created_at'],
  },
];

function cell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' || typeof v === 'string') return v;
  return String(v);
}

/**
 * 资料库里已有档案时导入旧版：旧档案与已有档案共用同一身份（同一邮箱、手机号或平台账号）时视为
 * 同一个人——先按原 id 导入旧档案，再用普通合并（mergeContacts）并入已有档案：别名取并集、摘要补空、
 * 叙事与备注拼接，并留下可「拆开」的合并记录。同名分组并入已有分组。
 * 只有名字相似、没有共同身份的旧档案照常导入，之后可用「查找重复」合并。
 * pending 是上次中断或合并失败时留下的映射：那些旧档案已按原 id 在库里，不能再靠「库里没有」识别，
 * 两边都还在就继续合并。
 * mergedAway 是已经并入别处、库里不再有的档案（有未拆开的合并记录）：重试时不再插回、不再合并，
 * 它名下的旧行改挂到当前目标，避免故事和备注重复拼接、合并记录重复。
 */
async function legacyMergeMaps(pending) {
  const contacts = new Map();
  const mergedAway = new Map();
  for (const m of await qAll(
    "SELECT source_id, target_id FROM contact_merges WHERE (undone_at IS NULL OR undone_at = '') AND source_id NOT IN (SELECT id FROM contacts) ORDER BY id",
  )) {
    const [dst] = await q('SELECT id FROM contacts WHERE id = ?', [m.target_id]);
    mergedAway.set(m.source_id, dst ? dst.id : null);
  }
  for (const [sourceId, targetId] of Array.isArray(pending) ? pending : []) {
    if (!sourceId || !targetId || sourceId === targetId || mergedAway.has(sourceId)) continue;
    const [src] = await q('SELECT id FROM contacts WHERE id = ?', [cell(sourceId)]);
    const [dst] = await q('SELECT id FROM contacts WHERE id = ?', [cell(targetId)]);
    if (src && dst) contacts.set(sourceId, targetId);
  }
  for (let offset = 0; ; offset += 200) {
    const { rows } = await nodeCall('legacy/read', { table: 'contact_identities', offset, limit: 200 }, { timeoutMs: 60000 });
    for (const r of rows) {
      if (contacts.has(r.contact_id) || mergedAway.has(r.contact_id)) continue;
      const [own] = await q('SELECT id FROM contacts WHERE id = ?', [r.contact_id]);
      if (own) continue;
      const [hit] = await q('SELECT contact_id FROM contact_identities WHERE platform = ? AND normalized_value = ?', [cell(r.platform), cell(r.normalized_value)]);
      if (hit) contacts.set(r.contact_id, hit.contact_id);
    }
    if (rows.length < 200) break;
  }
  const groups = new Map();
  for (let offset = 0; ; offset += 200) {
    const { rows } = await nodeCall('legacy/read', { table: 'contact_groups', offset, limit: 200 }, { timeoutMs: 60000 });
    for (const r of rows) {
      const [hit] = await q('SELECT id FROM contact_groups WHERE name = ? AND id <> ?', [cell(r.name), cell(r.id)]);
      if (hit) groups.set(r.id, hit.id);
    }
    if (rows.length < 200) break;
  }
  return { contacts, groups, mergedAway };
}

/**
 * 同名分组改挂到已有分组；已并入别处的旧档案不再插回，名下的行改挂到当前目标（目标已删则不再插入）。
 * 返回 null 表示这行不再插入。其余旧档案按原 id 导入，导入后再合并。
 */
function remapLegacyRow(table, row, maps) {
  const away = maps.mergedAway;
  const c = (id) => (away.has(id) ? away.get(id) : id);
  switch (table) {
    case 'contacts': return away.has(row.id) ? null : row;
    case 'contact_groups': return maps.groups.has(row.id) ? null : row;
    case 'contact_identities':
    case 'contact_events': {
      const contactId = c(row.contact_id);
      return contactId ? { ...row, contact_id: contactId } : null;
    }
    case 'contact_group_members': {
      const contactId = c(row.contact_id);
      return contactId ? { ...row, contact_id: contactId, group_id: maps.groups.get(row.group_id) || row.group_id } : null;
    }
    case 'contact_relations': {
      const fromId = c(row.from_id);
      const toId = c(row.to_id);
      return fromId && toId && fromId !== toId ? { ...row, from_id: fromId, to_id: toId } : null;
    }
    default: return row;
  }
}

/**
 * 从旧版内置通讯录复制一份。资料库为空时首次启动自动进行；已有档案时只记下「有旧数据可导入」，
 * 由用户在页面上明确选择导入（按共同身份合并到已有档案）。重复执行幂等（INSERT OR IGNORE，
 * 保留原 id）。完成后按表核对数量并记下结果，之后不再自动执行。
 */
async function importLegacy(opts) {
  const force = !!(opts && opts.force);
  const done = await getMeta('legacy_import');
  if (done && done.status === 'done' && !force) return done;
  let probe;
  try {
    probe = await nodeCall('legacy/probe', {}, { timeoutMs: 60000 });
  } catch (e) {
    // 写进状态：页面重新读取时能看到失败原因和「重试」
    const failed = { status: 'error', code: e.code, message: e.message, at: nowIso() };
    state.legacy = failed;
    return failed;
  }
  if (!probe.found) {
    const none = { status: 'none', at: nowIso() };
    await batch([setMetaStmt('legacy_import', none)]);
    state.legacy = none;
    return none;
  }
  const [{ n }] = await q('SELECT count(*) AS n FROM contacts');
  if (n > 0 && !force && !(done && done.status === 'partial')) {
    const available = { status: 'available', counts: probe.counts, at: nowIso() };
    await batch([setMetaStmt('legacy_import', available)]);
    state.legacy = available;
    nodeCall('legacy/close').catch(() => {});
    return available;
  }
  const merged = n > 0;
  state.importing = 'legacy';
  try {
    const maps = merged ? await legacyMergeMaps(done && done.status === 'partial' ? done.pending : null) : null;
    // 先记下待合并映射再复制：中途退出后重试，已按原 id 落库的旧档案仍能找回要并入的目标。
    await batch([setMetaStmt('legacy_import', { status: 'partial', at: nowIso(), ...(maps ? { pending: [...maps.contacts] } : {}) })]);
    const total = Object.values(probe.counts).reduce((a, b) => a + b, 0) || 1;
    let copied = 0;
    for (const spec of LEGACY_IMPORT) {
      for (let offset = 0; ; offset += spec.page) {
        const { rows } = await nodeCall('legacy/read', { table: spec.table, offset, limit: spec.page }, { timeoutMs: 60000 });
        if (!rows.length) break;
        const keep = maps ? rows.map((r) => remapLegacyRow(spec.table, r, maps)).filter(Boolean) : rows;
        if (keep.length) await batchChunks(keep.map((r) => ({ sql: spec.sql, params: spec.cols.map((c) => cell(r[c])) })));
        copied += rows.length;
        state.progress = { done: copied, total };
        broadcast({ kind: 'event', name: 'progress', data: { phase: 'legacy', done: copied, total } });
        if (rows.length < spec.page) break;
      }
    }
    const mergeFailures = [];
    if (maps) {
      for (const [sourceId, targetId] of maps.contacts) {
        try {
          await mergeContacts({ sourceId, targetId, reason: '旧版智能通讯录导入：与已有档案共用同一联系方式' });
        } catch (e) {
          mergeFailures.push({ sourceId, targetId, code: e.code || 'INTERNAL' });
        }
      }
    }
    const counts = {};
    let verified = mergeFailures.length === 0;
    for (const spec of LEGACY_IMPORT) {
      const [{ n: local }] = await q(`SELECT count(*) AS n FROM ${spec.table}`);
      counts[spec.table] = { legacy: probe.counts[spec.table] || 0, local };
      // 合并导入时部分旧行按共同身份并入已有档案，数量不再一一对应。
      if (!merged && local < (probe.counts[spec.table] || 0)) verified = false;
    }
    const result = {
      status: verified ? 'done' : 'partial',
      at: nowIso(),
      counts,
      ...(merged ? { merged: true, mergedInto: maps.contacts.size - mergeFailures.length } : {}),
      ...(mergeFailures.length
        ? {
            message: `${mergeFailures.length} 份旧档案未能并入已有档案，可重试导入或用「查找重复」手动合并`,
            mergeFailures,
            pending: mergeFailures.map((f) => [f.sourceId, f.targetId]),
          }
        : {}),
    };
    await batch([setMetaStmt('legacy_import', result)]);
    state.legacy = result;
    return result;
  } finally {
    state.importing = null;
    state.progress = null;
    nodeCall('legacy/close').catch(() => {});
  }
}

/* ───────────── 导入：macOS 系统通讯录 ───────────── */

// 系统通讯录里除邮箱电话外的字段：社交账号、即时通讯、主页记成联系方式；生日、地址、备注写成要点；昵称作别名。
// 字段集合变了就升这个版本，升级后下一次自动对账会把已有的人补齐。
const SYSTEM_FIELDS_VERSION = 2;
const FACT_LABELS = {
  'zh-CN': { birthday: '生日', address: '地址', note: '备注', addr: (l) => ({ home: '地址（家）', work: '地址（公司）' })[l] || '地址' },
  en: { birthday: 'Birthday', address: 'Address', note: 'Note', addr: (l) => ({ home: 'Address (home)', work: 'Address (work)' })[l] || 'Address' },
  ja: { birthday: '誕生日', address: '住所', note: 'メモ', addr: (l) => ({ home: '住所（自宅）', work: '住所（勤務先）' })[l] || '住所' },
  ko: { birthday: '생일', address: '주소', note: '메모', addr: (l) => ({ home: '주소(집)', work: '주소(직장)' })[l] || '주소' },
};
/** 内置要点标签归成同一字段：切换语言后再对账，已有「生日」不会再补一条 Birthday。 */
const FACT_FIELD = new Map(Object.values(FACT_LABELS).flatMap((l) => [
  [l.birthday, 'birthday'], [l.note, 'note'], [l.address, 'address'], [l.addr('home'), 'address:home'], [l.addr('work'), 'address:work'],
]));
const factField = (label) => FACT_FIELD.get(str(label)) || str(label);
const SERVICE_PLATFORM = { twitter: 'x', x: 'x', linkedin: 'linkedin', facebook: 'facebook', 'sina weibo': 'weibo', sinaweibo: 'weibo', weibo: 'weibo', 'tencent weibo': 'weibo', github: 'github', wechat: 'wechat', qq: 'qq', skype: 'skype', telegram: 'telegram', whatsapp: 'whatsapp', line: 'line' };
// 早已停用或不是联系方式的服务不导入
const OBSOLETE_SERVICES = /^(game ?center|msn|aim|icq|jabber|yahoo!?( messenger)?|gadu-gadu|google ?talk|myspace)$/i;
function platformFromService(service) {
  const k = str(service).toLowerCase();
  if (OBSOLETE_SERVICES.test(k)) return '';
  if (SERVICE_PLATFORM[k]) return SERVICE_PLATFORM[k];
  const p = k.replace(/[^a-z0-9_-]/g, '');
  return /^[a-z0-9_-]{1,32}$/.test(p) ? p : '';
}
/** 主页链接按网站认平台：LinkedIn、X、GitHub、微博、Facebook，其余记成网站。 */
function identityFromUrl(url) {
  const u = str(url);
  const low = u.toLowerCase();
  let m;
  // 只按主机认平台：notgithub.com、别的网站链接里带着这些域名都记成网站
  const host = (re) => new RegExp(`^(?:https?:\\/\\/)?(?:[a-z0-9-]+\\.)*(?:${re})(?=[/?#:]|$)`, 'i');
  const atPath = (re, tail) => new RegExp(`^(?:https?:\\/\\/)?(?:www\\.|mobile\\.)?(?:${re})\\/${tail}`, 'i');
  if (LINKEDIN_HOST.test(u)) return { platform: 'linkedin', value: u };
  if ((m = atPath('twitter\\.com|x\\.com', '@?([a-z0-9_]{1,30})(?:[/?#]|$)').exec(u))) return { platform: 'x', value: m[1] };
  if ((m = atPath('github\\.com', '([a-z0-9-]{1,39})(?:[/?#]|$)').exec(u))) return { platform: 'github', value: m[1] };
  if (host('weibo\\.com|weibo\\.cn|t\\.sina\\.com\\.cn|t\\.sina\\.com').test(low)) return { platform: 'weibo', value: u };
  if (/^fb:\/\//.test(low) || host('facebook\\.com|fb\\.com').test(low)) return { platform: 'facebook', value: u };
  return { platform: 'web', value: u };
}
function systemExtras(rec, labels) {
  const ids = [];
  for (const s of rec.social || []) {
    const p = platformFromService(s.service) || (s.url ? identityFromUrl(s.url).platform : '');
    if (!p) continue;
    const handle = str(s.user).replace(/^@/, '');
    const value = p === 'x' || p === 'github' ? handle || identityFromUrl(s.url).value : str(s.url) || handle;
    if (value) ids.push({ platform: p, value, label: '' });
  }
  for (const im of rec.ims || []) {
    const p = platformFromService(im.service);
    if (p && str(im.user)) ids.push({ platform: p, value: str(im.user), label: '' });
  }
  for (const u of rec.urls || []) {
    const i = identityFromUrl(u.value);
    ids.push({ ...i, label: i.platform === 'web' ? str(u.label) : '' });
  }
  const facts = [];
  if (rec.birthday) facts.push({ label: labels.birthday, value: rec.birthday });
  for (const a of (rec.addresses || []).slice(0, 2)) facts.push({ label: labels.addr(a.label), value: str(a.value).slice(0, 200) });
  if (rec.note) facts.push({ label: labels.note, value: str(rec.note).slice(0, 200) });
  return { ids, facts, nickname: str(rec.nickname) };
}

/**
 * 读取系统通讯录并按 anchor → 邮箱 → 电话 匹配已有档案：命中则补齐缺失身份与锚点；
 * 否则新建（与已有档案重名的放进待确认，等用户判断）。只读系统通讯录，不改它。
 */
async function importSystem(opts) {
  const dryRun = !!(opts && opts.dryRun);
  const groupName = str(opts && opts.group);
  if ((await platform()) !== 'darwin') throw fail('UNSUPPORTED', 'macOS 系统通讯录只在 Mac 上可用');
  state.importing = 'system';
  broadcast({ kind: 'event', name: 'progress', data: { phase: 'system-read' } });
  try {
    const { total } = await nodeCall('system/read', {}, { timeoutMs: 120000 });
    const records = [];
    for (let offset = 0; offset < total; offset += 200) {
      const page = await nodeCall('system/page', { offset, limit: 200 });
      records.push(...page.records);
      if (page.done) break;
    }
    const owners = new Map();
    for (const r of await qAll(
      "SELECT platform, normalized_value, contact_id FROM contact_identities WHERE platform IN ('apple-contacts', 'email', 'phone') ORDER BY id",
    )) {
      owners.set(`${r.platform}:${r.normalized_value}`, r.contact_id);
    }
    // 所有已用的联系方式：补进来的社交账号等不能撞到别人名下
    const taken = new Map();
    for (const r of await qAll('SELECT platform, normalized_value, contact_id FROM contact_identities ORDER BY id')) taken.set(`${r.platform}:${r.normalized_value}`, r.contact_id);
    const people = new Map();
    const facets = (await qAll('SELECT id, display_name, aliases, facts FROM contacts ORDER BY id')).map((r) => {
      people.set(r.id, { name: r.display_name, aliases: parseAliases(r.aliases), facts: parseFacts(r.facts) });
      return { id: r.id, facets: [r.display_name, ...parseAliases(r.aliases)].map(nameFacet) };
    });
    const labels = FACT_LABELS[await hostLocale()] || FACT_LABELS.en;
    const at = nowIso();
    const head = [];
    const perRecord = [];
    const result = { total: records.length, created: 0, updated: 0, unchanged: 0, needsReview: [] };
    let groupId = null;
    if (groupName && !dryRun) groupId = await groupIdFor(groupName, head, at);

    for (const rec of records) {
      const ids = [{ platform: 'apple-contacts', value: rec.id, label: '' }]
        .concat(rec.emails.map((e) => ({ platform: 'email', value: e.value, label: e.label })))
        .concat(rec.phones.map((p) => ({ platform: 'phone', value: p.value, label: p.label })))
        .map((i) => ({ ...i, normalized: normalizeIdentityValue(i.value, i.platform) }))
        // 同一张名片里同一个邮箱/电话写了两遍（大小写、格式不同）只算一次，否则撞唯一约束让整批失败
        .filter((i, k, all) => i.normalized && all.findIndex((x) => x.platform === i.platform && x.normalized === i.normalized) === k);
      let match = null;
      for (const i of ids) {
        const owner = owners.get(`${i.platform}:${i.normalized}`);
        if (owner) {
          match = owner;
          break;
        }
      }
      const extra = systemExtras(rec, labels);
      const extraIds = extra.ids
        .map((i) => ({ ...i, normalized: normalizeIdentityValue(i.value, i.platform) }))
        .filter((i, k, all) => i.normalized && !taken.has(`${i.platform}:${i.normalized}`) && all.findIndex((x) => x.platform === i.platform && x.normalized === i.normalized) === k);
      const fresh = ids.filter((i) => !owners.has(`${i.platform}:${i.normalized}`)).concat(extraIds);
      if (match) {
        // 已有的人只补缺的：没有的联系方式、没写过的生日 / 地址 / 备注、没记过的昵称；不改已经写好的内容
        const p = people.get(match) || { name: '', aliases: [], facts: [] };
        const have = new Set(p.facts.map((f) => factField(f.label)));
        const addFacts = extra.facts.filter((f) => !have.has(factField(f.label))).slice(0, Math.max(0, 12 - p.facts.length));
        const addAlias = extra.nickname && extra.nickname !== p.name && !p.aliases.includes(extra.nickname) ? [extra.nickname] : [];
        if (!fresh.length && !addFacts.length && !addAlias.length) {
          result.unchanged += 1;
          continue;
        }
        result.updated += 1;
        const statements = [];
        perRecord.push(statements);
        for (const i of fresh) {
          owners.set(`${i.platform}:${i.normalized}`, match);
          taken.set(`${i.platform}:${i.normalized}`, match);
          statements.push(identityInsert(match, i, at));
        }
        if (addFacts.length || addAlias.length) {
          p.facts = [...p.facts, ...addFacts];
          p.aliases = [...p.aliases, ...addAlias];
          statements.push({ sql: 'UPDATE contacts SET facts = ?, aliases = ? WHERE id = ?', params: [JSON.stringify(p.facts), JSON.stringify(p.aliases), match] });
        }
        statements.push({ sql: 'UPDATE contacts SET updated_at = ? WHERE id = ?', params: [at, match] });
        if (groupId) statements.push({ sql: 'INSERT OR IGNORE INTO contact_group_members (group_id, contact_id) VALUES (?, ?)', params: [groupId, match] });
        continue;
      }
      const f = nameFacet(rec.name);
      const similar = facets.find((x) => x.facets.some((y) => facetsSimilar(f, y)));
      const id = uuid();
      const status = similar ? 'pending' : 'confirmed';
      if (similar) result.needsReview.push({ name: rec.name, similarTo: similar.id });
      result.created += 1;
      const statements = [];
      perRecord.push(statements);
      const kind = rec.isCompany ? 'org' : 'person';
      const summary = rec.isCompany ? '' : [rec.title, rec.org].filter(Boolean).join(' · ');
      const aliases = extra.nickname && extra.nickname !== rec.name ? [extra.nickname] : [];
      statements.push({
        sql: `INSERT INTO contacts (id, kind, display_name, aliases, summary, narrative, agent_notes, status, source, created_at, updated_at, facts)
              VALUES (?, ?, ?, ?, ?, '', '', ?, 'import', ?, ?, ?)`,
        params: [id, kind, rec.name, JSON.stringify(aliases), summary, status, at, at, JSON.stringify(extra.facts.slice(0, 12))],
      });
      for (const i of [...ids, ...extraIds]) {
        owners.set(`${i.platform}:${i.normalized}`, id);
        taken.set(`${i.platform}:${i.normalized}`, id);
        statements.push(identityInsert(id, i, at));
      }
      if (groupId) statements.push({ sql: 'INSERT OR IGNORE INTO contact_group_members (group_id, contact_id) VALUES (?, ?)', params: [groupId, id] });
      facets.push({ id, facets: [f] });
      // 同一次导入里后面的名片命中这个人时，在已写入的资料上补缺，不覆盖
      people.set(id, { name: rec.name, aliases, facts: extra.facts.slice(0, 12) });
    }
    if (!dryRun) {
      // 按档案装批：一个人的语句不会被拆进两个批次，中断时不会留下半个档案。
      let chunk = head.slice();
      for (const group of perRecord) {
        if (chunk.length + group.length > BATCH_MAX) {
          await batch(chunk);
          chunk = [];
        }
        chunk.push(...group);
      }
      await batch(chunk);
      await batch([setMetaStmt('system_import', { at, total: result.total, created: result.created, updated: result.updated, auto: !!(opts && opts.auto), fields: SYSTEM_FIELDS_VERSION })]);
    }
    result.needsReview = result.needsReview.slice(0, 50);
    result.dryRun = dryRun;
    return result;
  } finally {
    state.importing = null;
  }
}

/* ───────────── 问 AI ───────────── */

async function tasksAvailable() {
  if (!cindy.tasks || typeof cindy.tasks.capabilities !== 'function') return false;
  try {
    const caps = await cindy.tasks.capabilities();
    const ops = (caps && caps.operations) || [];
    return ops.includes('create') && ops.includes('send');
  } catch (_) {
    return false;
  }
}

/** 去掉导入时留下的 <!-- … --> 标记；反复到不再变化，嵌套或拼接出的标记也去干净。 */
function stripMarkers(text) {
  let s = String(text || '');
  for (let prev = ''; prev !== s; ) {
    prev = s;
    s = s.replace(/<!--[\s\S]*?-->/g, '');
  }
  return s;
}

/** 给模型看的一份档案：介绍、要点、还没完的事和最近的往来。 */
function dossierText(d) {
  const lines = [`姓名：${d.name}${d.aliases.length ? `（也叫 ${d.aliases.join('、')}）` : ''}`];
  if (d.summary) lines.push(`一句话：${d.summary}`);
  if (d.narrative) lines.push(`介绍：${stripMarkers(d.narrative).trim()}`);
  for (const f of d.facts) lines.push(`${f.label}：${f.value}`);
  const ids = d.identities.filter((i) => i.platform !== 'apple-contacts').map((i) => `${i.platform} ${i.value}`);
  if (ids.length) lines.push(`联系方式：${ids.join('；')}`);
  const open = d.loops.filter((l) => l.status === 'open');
  if (open.length) lines.push('还没完的事：', ...open.map((l) => `- ${l.text}${l.detail ? `（${l.detail}）` : ''}`));
  if (d.interactions.length) {
    lines.push('往来（新的在前）：');
    for (const i of d.interactions.slice(0, 60)) {
      lines.push(`- ${i.at.slice(0, 16).replace('T', ' ')} [${i.channel}] ${i.title}${i.summary ? `：${i.summary}` : ''}${i.quote ? `「${i.quote}」` : ''}`);
    }
  }
  if (d.events.length) lines.push('记下的事：', ...d.events.slice(0, 30).map((e) => `- ${e.date} ${e.text}`));
  return lines.join('\n');
}

async function getQa(contactId) {
  return (await getMeta(`qa:${contactId}`)) || [];
}

async function pushQa(contactId, entry) {
  const list = (await getQa(contactId)).filter((x) => x.key !== entry.key);
  list.push(entry);
  await batch([setMetaStmt(`qa:${contactId}`, list.slice(-12))]);
}

/** 这个人页面上最近几轮问答，让「对」「帮我删了」这类接着上文的话有着落。 */
async function recentTalk(contactId, n = 6) {
  const lines = [];
  for (const x of (await getQa(contactId)).slice(-n)) {
    if (x.q) lines.push(`用户：${str(x.q).slice(0, 300)}`);
    if (x.a) lines.push(`Cindy：${str(x.a).slice(0, 600)}`);
  }
  return lines.join('\n');
}

/** 快速通道判断出用户要动手（改档案、去查、发消息）时只回这个记号，改交给任务。 */
const HANDOFF = '[[TASK]]';

/** 只问这个人的事：把档案交给 Cindy 的快速通道，几秒出答案，不开任务。 */
async function quickAsk(d, text, talk) {
  const prompt = [
    `你是用户的私人通讯录助手。下面是用户通讯录里「${d.name}」的档案和往来记录。`,
    '只根据这些内容回答：第一句直接给结论，总共不超过 5 句；档案里没有的就说「档案里没有记录」，不要猜。用提问的语言回答。',
    `你只能读、不能改。用户要你删除、修改、更正档案里的内容（包括关掉一条还没完的事、说某件事没发生），或者是对你上一句确认问题的肯定回答，或者要你去查邮件、聊天、日历、发消息、安排事情：不要再追问，只回复 ${HANDOFF} 这一个词。`,
    '',
    dossierText(d).slice(0, 26000),
    '',
    ...(talk ? ['之前的对话：', talk, ''] : []),
    `用户的问题：${text}`,
  ].join('\n');
  const r = await cindy.send({ type: 'cindy-request', kind: 'oneshot_text', prompt });
  if (!r || r.ok === false) {
    throw fail(r && r.errorCode === 'NO_CANDIDATE' ? 'NO_QUICK_MODEL' : 'ASK_FAILED', (r && r.message) || 'No answer');
  }
  return str(r.text);
}

/* ───────────── 把整理笔记式的介绍改写成人话 ───────────── */
// 早先的介绍里混着邮箱、平台账号、PR 编号、日期流水和「已核实 / 对应」这类整理笔记，读起来不像在介绍一个人。
// 升级后在后台逐个用快速通道改写（会用到少量 AI 额度）；没有可用模型就停下，下次启动再试；每人最多试两次。
const NOISY_STORY = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|github|#\d{2,}|\bou_[0-9a-z]{8,}|核实|对应|\d{4}-\d{2}-\d{2}/i;
const looksNoisy = (t) => str(t).length > 260 || NOISY_STORY.test(str(t));
// 改写结果可以说「在 GitHub 上协作」，但不能再带邮箱、账号 id、编号、日期和核实笔记
const NOISY_OUTPUT = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|#\d{2,}|\bou_[0-9a-z]{8,}|核实|对应|\d{4}-\d{2}-\d{2}/i;
const INTRO_REWRITE_VERSION = 2;

async function rewriteIntro(c) {
  const facts = parseFacts(c.facts).filter((f) => !isProgressFact(f)).map((f) => `${f.label}：${f.value}`).join('；');
  const prompt = [
    '你在整理用户的私人通讯录。把下面这段人物介绍改写成给用户看的 2 到 3 句话，中文不超过 120 字（原介绍主要是其他语言就用那种语言）：这个人是谁、在哪里做什么、和用户是什么关系、最近在一起做什么。',
    '不要写：邮箱、电话、各平台账号或 id、PR / issue 编号、日期流水，以及「已核实、未核实、对应」这类整理过程的说明。原介绍里没有的事不要编。不确定性别时直接用名字，不要猜「他」或「她」。',
    '只输出改写后的介绍，不要标题、引号或解释。',
    '',
    `名字：${str(c.display_name)}`,
    c.summary ? `一句话：${str(c.summary)}` : '',
    facts ? `要点：${facts}` : '',
    `原介绍：${str(c.narrative).slice(0, 4000)}`,
  ].filter((x) => x !== '').join('\n');
  const r = await cindy.send({ type: 'cindy-request', kind: 'oneshot_text', prompt });
  if (!r || r.ok === false) throw fail(r && r.errorCode === 'NO_CANDIDATE' ? 'NO_QUICK_MODEL' : 'ASK_FAILED', (r && r.message) || 'No answer');
  const text = str(r.text).replace(/^["“「]+|["”」]+$/g, '').trim();
  // 改写结果仍像笔记或过长就不采用，保留原文
  return text && text.length <= 400 && !NOISY_OUTPUT.test(text) ? text : '';
}

let rewritingIntros = false;
async function rewriteIntrosDuringMaintenance() {
  if (!cindy.send || rewritingIntros) return;
  rewritingIntros = true;
  try {
    // 升级整理（含备份）没成功就不改写介绍，原文留到下次整理再处理
    const cleaned = await getMeta('profile_cleanup');
    if (!cleaned || cleaned.version < PROFILE_CLEANUP_VERSION) return;
    const meta = (await getMeta('intro_rewrite')) || {};
    if (meta.version >= INTRO_REWRITE_VERSION && meta.finished) return;
    // 每人最多试两次；规则更新后没改成的人再给一次机会
    const tries = meta.tries && typeof meta.tries === 'object' ? meta.tries : {};
    const rows = await qAll("SELECT id, display_name, summary, narrative, facts FROM contacts WHERE narrative <> '' ORDER BY id");
    let stopped = false;
    let attempted = 0;
    for (const c of rows) {
      if (!looksNoisy(c.narrative) || (tries[c.id] || 0) >= 2) continue;
      if (attempted >= 3) { stopped = true; break; }
      attempted++;
      let text = '';
      try {
        text = await rewriteIntro(c);
      } catch (e) {
        if (e.code === 'NO_QUICK_MODEL') { stopped = true; break; }
      }
      tries[c.id] = (tries[c.id] || 0) + 1;
      // 请求失败、还有机会的人留到下次整理再试，这一轮不算完成
      if (!text && tries[c.id] < 2) stopped = true;
      await serial(async () => {
        const [cur] = await q('SELECT narrative FROM contacts WHERE id = ?', [c.id]);
        const write = text && cur && cur.narrative === c.narrative;
        const edits = write ? [{ sql: 'UPDATE contacts SET narrative = ? WHERE id = ? AND narrative = ?', params: [text, c.id, c.narrative] }] : [];
        await batch([...edits, setMetaStmt('intro_rewrite', { version: INTRO_REWRITE_VERSION, tries })]);
        if (write) notifyChanged();
      });
    }
    if (!stopped) await serial(() => batch([setMetaStmt('intro_rewrite', { version: INTRO_REWRITE_VERSION, tries, finished: true, at: nowIso() })]));
  } catch (_) {
    /* 下次整理再试 */
  } finally {
    rewritingIntros = false;
  }
}

const running = new Map();
const TERMINAL = /complete|succeed|success|done|finish|fail|error|cancel|abort|stop|interrupt/i;

function messageText(m) {
  if (!m) return '';
  if (typeof m.text === 'string') return m.text;
  if (typeof m.content === 'string') return m.content;
  const parts = Array.isArray(m.content) ? m.content : Array.isArray(m.parts) ? m.parts : [];
  return parts.map((p) => (typeof p === 'string' ? p : p && typeof p.text === 'string' ? p.text : '')).join('');
}

async function lastReply(taskId, since) {
  const page = await cindy.tasks.readMessages({ taskId, limit: 30 });
  const msgs = (page && (page.messages || page.items)) || [];
  let best = null;
  for (const m of msgs) {
    if (!/assistant/i.test(String(m.role || m.kind || ''))) continue;
    const t = Date.parse(m.createdAt || m.created_at || m.at || '') || 0;
    if (since && t && t < Date.parse(since)) continue;
    if (!best || t >= best.t) best = { t, text: messageText(m) };
  }
  return best ? best.text.trim() : '';
}

/* 宿主语言：只用于侧栏任务标题和自动化名称。不支持或取不到时按英文。 */
const TASK_NAMES = {
  'zh-CN': { app: '通讯录', tidy: '整理', schedule: '整理通讯录' },
  en: { app: 'Contacts', tidy: 'Tidy-up', schedule: 'Tidy up contacts' },
  ja: { app: '連絡先', tidy: '整理', schedule: '連絡先を整理' },
  ko: { app: '연락처', tidy: '정리', schedule: '연락처 정리' },
};
/** Cindy 当前界面语言；不缓存，用户切换语言后下一次就用新语言。宿主 3 秒不回应按英文。 */
async function hostLocale() {
  try {
    if (typeof cindy.request !== 'function') return 'en';
    const r = await Promise.race([cindy.request({ kind: 'app-context' }), new Promise((resolve) => setTimeout(() => resolve(null), 3000))]);
    return (r && r.ok && r.context && r.context.locale) || 'en';
  } catch (_) {
    return 'en';
  }
}

async function taskNames() {
  return TASK_NAMES[await hostLocale()] || TASK_NAMES.en;
}

/** 每个人一个固定任务（全局整理共用一个）；再问都发到同一个任务里。 */
async function taskFor(key, title, fresh) {
  const saved = fresh ? null : await getMeta(`task:${key}`);
  if (saved && saved.taskId) {
    try {
      const t = await cindy.tasks.get({ taskId: saved.taskId });
      if (t && t.status !== 'archived' && t.revision !== undefined) {
        const view = { taskId: saved.taskId, revision: t.revision, permissionMode: t.permissionMode };
        return ensureAutoReview(key, saved, view);
      }
    } catch (_) {
      /* 任务被删了：新建一个 */
    }
  }
  const t = await cindy.tasks.create({ requestKey: `${key}-${uuid()}`, title: title.slice(0, 100) });
  const record = { taskId: t.taskId, at: nowIso() };
  await batch([setMetaStmt(`task:${key}`, record)]);
  return ensureAutoReview(key, record, { taskId: t.taskId, revision: t.revision, permissionMode: t.permissionMode });
}

/**
 * 整理要连续调用邮件、飞书、日历和本插件的工具；任务停在「每步都问」时，每调一次都要用户点一下。
 * 每个任务第一次使用时请宿主弹一次确认，把它切到「自动审查」（插件拿不到完全访问）。
 * 用户拒绝后宿主不会再自动弹，这里也只问一次。
 */
async function ensureAutoReview(key, record, view) {
  const mode = String(view.permissionMode || '');
  if (mode === 'bypassPermissions') return view;
  if (mode === 'auto') {
    const known = await getMeta('auto_access');
    if (!known || !known.granted) await batch([setMetaStmt('auto_access', { granted: true, at: nowIso() })]);
    return view;
  }
  if (record.autoAsked || typeof cindy.tasks.requestWriteAccess !== 'function') return view;
  let granted = false;
  try {
    const r = await cindy.tasks.requestWriteAccess({ taskId: view.taskId, mode: 'auto' });
    granted = !!(r && (r.granted || (r.task && r.task.permissionMode === 'auto')));
  } catch (e) {
    // 任务正忙、宿主没准备好时还没问过用户，下次再问；其它情况（拒绝、不支持）不再打扰。
    if (e && (e.code === 'TASK_BUSY' || e.code === 'HOST_NOT_READY')) return view;
  }
  // 用户没同意时页面要说清楚：整理会每步确认，以及去哪里改。
  await batch([setMetaStmt(`task:${key}`, { ...record, autoAsked: true }), setMetaStmt('auto_access', { granted, at: nowIso() })]);
  try {
    const t = await cindy.tasks.get({ taskId: view.taskId });
    if (t && t.revision !== undefined) return { ...view, revision: t.revision, permissionMode: t.permissionMode };
  } catch (_) {
    /* 用原来的 revision */
  }
  return view;
}

async function sendToTask(key, title, text, info) {
  if (!(await tasksAvailable())) throw fail('UNSUPPORTED', '当前 Cindy 版本不支持由插件新建任务');
  if (running.has(key) && running.get(key).status === 'running') throw fail('BUSY', '上一件事还在处理，等它完成再说。');
  let t = await taskFor(key, title, key === 'maintain');
  const sentAt = nowIso();
  let run;
  try {
    run = await cindy.tasks.send({ taskId: t.taskId, expectedRevision: t.revision, requestKey: `${key}-${uuid()}`, text });
  } catch (e) {
    // 用户把这个任务改成了插件不能使用的权限（如完全访问），或任务配置刚变过：
    // 旧任务留给用户，新开一个继续。
    if (!e || !['PERMISSION_DENIED', 'REVISION_CONFLICT', 'TASK_NOT_FOUND', 'TASK_BUSY'].includes(e.code)) throw e;
    if (e.code === 'TASK_BUSY' && !/Archived/i.test(String(e.message))) throw e;
    t = await taskFor(key, title, true);
    run = await cindy.tasks.send({ taskId: t.taskId, expectedRevision: t.revision, requestKey: `${key}-${uuid()}`, text });
  }
  const entry = { key, taskId: t.taskId, runId: (run && (run.runId || run.id)) || '', status: 'running', sentAt, reply: '', ...info };
  running.set(key, entry);
  broadcast({ kind: 'event', name: 'task', data: entry });
  if (entry.contactId && entry.question) {
    await pushQa(entry.contactId, { key: `${key}@${sentAt}`, q: entry.question, a: '', at: sentAt, via: 'task', status: 'running', taskId: t.taskId });
  }
  watchRun(entry);
  return entry;
}

/** 轮询任务进度，结束后把 AI 的最后一条回复取回来，画回页面。 */
function watchRun(entry) {
  let tries = 0;
  const finish = async (status) => {
    try {
      entry.reply = (await lastReply(entry.taskId, entry.sentAt)).slice(0, 6000);
    } catch (_) {
      entry.reply = '';
    }
    entry.status = status;
    if (entry.key === 'maintain' || entry.purpose === 'backfill') {
      await serial(async () => {
        const m = (await getMeta('maintenance')) || {};
        // 只认同一范围（单人回补还要是同一个人）的收尾，别的整理恰好结束不算
        const ended = (m.runs || []).some(
          (r) => r.at >= entry.sentAt && (entry.contactId ? r.scope === 'contact' && r.contactId === entry.contactId : r.scope === entry.purpose),
        );
        await batch([
          setMetaStmt('last_tidy', {
            at: nowIso(),
            purpose: entry.purpose || '',
            contactId: entry.contactId || '',
            status: status === 'done' && !ended ? 'incomplete' : status,
            reply: entry.reply.slice(0, 600),
          }),
        ]);
      }).catch(() => {});
    }
    if (entry.contactId && entry.question) {
      await serial(() =>
        pushQa(entry.contactId, { key: `${entry.key}@${entry.sentAt}`, q: entry.question, a: entry.reply, at: entry.sentAt, via: 'task', status, taskId: entry.taskId }),
      ).catch(() => {});
    }
    broadcast({ kind: 'event', name: 'task', data: entry });
    notifyChanged();
  };
  const tick = async () => {
    tries += 1;
    let status = '';
    if (entry.runId) {
      try {
        const r = await cindy.tasks.getRun({ runId: entry.runId });
        status = String((r && (r.status || r.state || (r.run && r.run.status))) || '');
      } catch (_) {
        status = '';
      }
    }
    if (status && TERMINAL.test(status) && !/running|queued|pending|reconcil|progress/i.test(status)) {
      return finish(/fail|error|cancel|abort|interrupt/i.test(status) ? 'failed' : 'done');
    }
    if (tries >= 360) return finish('unknown');
    setTimeout(tick, tries < 20 ? 3000 : 10000);
  };
  setTimeout(tick, 3000);
}

const DRAFT_RE = /(写|起草|拟|回).{0,8}(邮件|信|email)|草稿|draft|e-?mail/i;
/** 删改档案的请求：快速通道只能读，直接交给能写档案的任务。 */
const EDIT_RE =
  // 只认明确要动手的说法；「不对」「错了」这类评价交给快速通道带着上文判断，真要改时它会转交。
  /删|去掉|移除|改成|改为|改一下|更正|纠正|没这事|没有这回事|标记(成|为)|关掉|合并|\b(delete|remove|close|merge|didn'?t happen)\b|削除|消して|修正して|삭제|지워|수정해/i;
const ACTION_RE =
  /回补|补全|往前补|去查|查一下|查查|搜一下|找一下|帮我(发|约|安排|问)|发给|提醒|\b(check|look ?up|search|find|backfill|schedule|remind|send|book|arrange)\b|調べ|探し|確認して|予定|送って|リマインド|찾아|확인해|검색|일정|보내|알려/i;

/**
 * 人物页的提问：只问这个人的事就用快速通道当场回答；写邮件、去各渠道查、回补这类要动用别的插件的事，
 * 发到这个人的固定任务里，结果读回页面。
 */
async function ask(input) {
  const text = str(input.text);
  if (!text) throw fail('INVALID_PARAMS', 'text is required');
  const contactId = str(input.contactId);
  if (!contactId) {
    return sendToTask('general', (await taskNames()).app, `${text}\n\n请使用 ${CHANNEL} 插件的工具（ghost_call，ghost_id 为 ${CHANNEL}）查询和修改通讯录。`, { purpose: 'general' });
  }
  const d = await getContact(contactId, { interactionLimit: 60, eventLimit: 30 });
  const wantsDraft = DRAFT_RE.test(text);
  const talk = await recentTalk(d.id);
  // 问句（「她这样做不对吗？」）不按关键词直接交给会改档案的任务；快速通道带着上文，真要改时会转交。
  // 句尾问号或语气词，或「删不删」「要不要」「是不是」这类正反问
  const isQuestion = /[?？吗嘛呢]$/.test(text.replace(/[\s。.!！~～…]+$/, '')) || /(\S)不\1|要不要|是不是|该不该|能不能|需不需要/.test(text);
  const useTask = input.mode === 'task' || wantsDraft || (EDIT_RE.test(text) && !isQuestion) || ACTION_RE.test(text);
  if (!useTask) {
    try {
      const answer = await quickAsk(d, text, talk);
      // 快速通道判断要动手：不记这句记号，改走任务
      // 整句就是记号才转交；回答里引用到这个字面量不算
      if (answer.replace(/^[\s`'"“”「」]+|[\s`'"“”「」。.]+$/g, '') !== HANDOFF) {
        const entry = { key: `quick@${nowIso()}`, q: text, a: answer, at: nowIso(), via: 'quick', status: 'done' };
        await pushQa(d.id, entry);
        return { kind: 'answer', ...entry };
      }
    } catch (e) {
      if (e.code !== 'NO_QUICK_MODEL') throw e;
      // 没有可用的快速通道：改走任务。
    }
  }
  const prompt = [
    `关于通讯录里的「${d.name}」（${CHANNEL} 档案 id：${d.id}）：${text}`,
    ...(talk ? ['', '这句话接着人物页上之前的对话（「对」「帮我删了」这类指的就是上文说的那件事）：', talk] : []),
    '',
    `先用 ghost_call({ ghost_id: "${CHANNEL}", tool: "get", args: { id: "${d.id}" } }) 读这个人的档案和往来。`,
    '只有用户明确要求删除、修改或更正（如「删了」「改成…」「关掉」，或对你上一句确认问题回答「对」）时才直接改，不要再问确认；用户只是在问要不要改、征求意见时，只回答和给建议，不改档案。要改时：还没完的事用 save 的 close_loops 关掉（id 来自 get，detail 写清是用户说没有这回事还是已完成），说错的内容用 save 改写；只有删除整个人才需要用户明确说要删这个人。改完一句话说改了什么。',
    wantsDraft
      ? '写邮件：用已安装的邮件插件只创建草稿，不要发送。回复已有往来时接在原邮件串里，并先确认这串往来在哪个邮箱账号里、用同一个账号。最终回复只写：草稿所在账号、收件人、主题和正文全文。'
      : '需要时去邮件、飞书、日历里查；查到的新往来用 record 记进档案，必要时用 save 更新 summary、narrative、latest 和还没完的事。最终回复简短，第一句给结论。',
  ].join('\n');
  const entry = await sendToTask(`c:${d.id}`, `${(await taskNames()).app} · ${d.name}`, prompt, { purpose: wantsDraft ? 'draft' : 'ask', contactId: d.id, question: text });
  return { ...entry, kind: 'task' };
}

/** 页面上的「整理最近 N 天 / 往前补 / 补这个人更早的往来」，都交给 AI 按时间段去做。 */
async function tidy(input, preview = false) {
  const scope = ['recent', 'backfill', 'contact'].includes(input.scope) ? input.scope : 'recent';
  const settings = await getSettings();
  const months = Number(input.months) || settings.backfillMonths;
  if (scope === 'contact') {
    const c = await requireContact(input.contactId);
    const text = [
      `回补通讯录里「${c.display_name}」更早的往来。`,
      `先读整理手册：ghost_manual({ ghost_id: "${CHANNEL}", path: "tidy" })，照它做。`,
      `1. 调用 ghost_call({ ghost_id: "${CHANNEL}", tool: "maintenance", args: { action: "begin", scope: "contact", contact_id: "${c.id}", months: ${months} } })。`,
      '2. 按返回的时间段和来源说明，只用这个人的身份和名字去查；查到的往来用 record 记下（contact_id 用上面的 id）。',
      '3. 先 get(compact:true)，只 save 有实质变化的字段与待办；旧事不覆盖较新的 latest。遵守 begin.budget，未读部分留缺口。',
      '4. 调用 maintenance，action 为 "end"，带上 run_id 和 coverage（每个来源读全了没有、哪里没读完）。最终回复一句话说补到了哪天、多了几条往来。',
    ].join('\n');
    return sendToTask(`c:${c.id}`, `${(await taskNames()).app} · ${c.display_name}`, text, { purpose: 'backfill', contactId: c.id, question: `往前补 ${months} 个月` });
  }
  const text = [
    scope === 'recent' ? '整理我的通讯录：把最近的往来整理进去。' : `回补我的通讯录：往前补 ${months} 个月的往来。`,
    `先读整理手册：ghost_manual({ ghost_id: "${CHANNEL}", path: "tidy" })，照它做；这个任务专门用来维护我的通讯录，我在这里追问时按手册「用户在这个任务里追问时」一节回答。`,
    `1. 调用 ghost_call({ ghost_id: "${CHANNEL}", tool: "maintenance", args: { action: "begin", scope: "${scope}"${scope === 'backfill' ? `, months: ${months}` : ''} } })，先按返回的 first_step 检查并报告来源。`,
    '2. 先处理新内容，遵守 begin.budget，有余量再补返回的 backlog。轻量索引先 filter，必要时才读正文；处理完后 ack，补读每页 progress 保存位置。真人往来批量 record。',
    '3. 每人本轮只 get(compact:true) 一次，只 save 有实质变化的字段与待办；值得记的真人没有档案才新建，明显重复的直接 merge 并写 reason。',
    '4. 最后调用 maintenance，action 为 "end"，带上 run_id、数量和 coverage（每个来源读全了没有、哪里没读完）。',
    '最终回复只写两行：第一行「整理了 N 个人」（或为什么没整理成）；第二行写哪些来源没读到、为什么，都读到了就不写。',
  ].join('\n');
  if (preview) return { text };
  const prompt = input.prompt === undefined ? text : str(input.prompt).trim();
  if (!prompt) throw fail('INVALID_INPUT', '整理指令不能为空');
  const n = await taskNames();
  return sendToTask('maintain', `${n.app} · ${n.tidy}`, prompt, { purpose: scope });
}

/* ───────────── 广播与主视图请求 ───────────── */

let channel = null;
function broadcast(message) {
  try {
    if (!channel) channel = new BroadcastChannel(CHANNEL);
    channel.postMessage(message);
  } catch (_) {
    /* 没有页面在听时忽略 */
  }
}

function notifyChanged() {
  broadcast({ kind: 'event', name: 'changed' });
  scheduleDeviceSync(2000);
}

async function viewState() {
  const s = state.ready ? await stats() : null;
  return {
    deviceSync: { ...syncStatus, enabled: state.ready ? !!await getMeta('device_sync_enabled') : false },
    ready: state.ready,
    error: state.error,
    importing: state.importing,
    progress: state.progress,
    legacy: state.legacy,
    systemImport: state.ready ? await getMeta('system_import') : null,
    platform: await platform(),
    stats: s,
    tasks: await tasksAvailable(),
    schedule: !!(cindy.agent && typeof cindy.agent.requestSchedule === 'function'),
    settings: state.ready ? await getSettings() : null,
    maintenance: state.ready ? await getMeta('maintenance') : null,
    coverage: state.ready ? await getMeta('coverage') : null,
    sourcesStatus: state.ready ? await getMeta('sources_status') : null,
    autoAccess: state.ready ? await getMeta('auto_access') : null,
    lastTidy: state.ready ? await getMeta('last_tidy') : null,
    view: state.ready ? await getMeta('view') : null,
    running: [...running.values()].filter((r) => r.status === 'running'),
  };
}

/** 记下用户这次打开的时间；「上次看过之后」以前一次打开为准（半小时内反复打开不算新的一次）。 */
async function opened() {
  const view = (await getMeta('view')) || {};
  const now = Date.now();
  if (!view.current || now - Date.parse(view.current) > 30 * 60000) {
    const next = { prev: view.current || '', current: isoOf(now) };
    await batch([setMetaStmt('view', next)]);
    return next;
  }
  return view;
}

const VIEW_METHODS = {
  state: () => viewState(),
  list: async () => ({ contacts: await listContacts(), groups: await listGroups() }),
  get: (p) => getContact(p.id),
  save: (p) => saveContact(p),
  logEvent: (p) => logEvent(p),
  deleteEvent: (p) => deleteEvent(p.id),
  relate: (p) => relate(p),
  organize: (p) => organize(p),
  merge: (p) => mergeContacts(p),
  delete: (p) => deleteContact(p.id),
  groups: (p) => manageGroups(p),
  duplicates: () => findDuplicates(),
  importSystem: (p) => importSystem(p),
  importLegacy: () => importLegacy({ force: true }),
  ask: (p) => ask(p),
  qa: (p) => getQa(str(p.contactId)),
  tidyDraft: (p) => tidy({ scope: p.scope === 'backfill' ? 'backfill' : 'recent', months: p.months }, true),
  tidy: (p) => tidy(p),
  unmerge: (p) => undoMerge(p.id),
  loop: (p) => setLoopStatus(p),
  pin: (p) => setPin(p),
  opened: () => opened(),
  settings: (p) => setSettings(p || {}),
  automationStatus: () => automationStatus(),
  chooseAutomationHost: (p) => automationStatus(p),
  requestAutomation: () => requestAutomation(),
};
const MUTATING = new Set(['save', 'logEvent', 'deleteEvent', 'relate', 'organize', 'merge', 'delete', 'groups', 'importSystem', 'importLegacy', 'unmerge', 'loop', 'pin']);

const answered = new Map();
function startViewChannel() {
  let listen;
  try {
    listen = new BroadcastChannel(CHANNEL);
  } catch (_) {
    return;
  }
  listen.onmessage = (ev) => {
    const msg = ev.data;
    if (!msg || msg.kind !== 'req' || typeof msg.id !== 'string') return;
    // 页面会按 id 重发直到收到回执；同一 id 只执行一次。
    if (answered.has(msg.id)) {
      const prev = answered.get(msg.id);
      if (prev) broadcast(prev);
      return;
    }
    answered.set(msg.id, null);
    const handler = VIEW_METHODS[msg.method];
    const run = async () => {
      if (!handler) throw fail('INVALID_PARAMS', `unknown method ${msg.method}`);
      // 状态查询不排队：导入进行中时页面要靠它显示进度。
      if (msg.method === 'state') {
        if (!state.ready) ensureReady().catch(() => {});
        return handler(msg.params || {});
      }
      if (['automationStatus', 'chooseAutomationHost', 'requestAutomation'].includes(msg.method)) return handler(msg.params || {});
      await ensureReady();
      if (pendingImport) await pendingImport;
      return serial(() => handler(msg.params || {}));
    };
    run()
      .then((result) => ({ kind: 'res', id: msg.id, ok: true, result }))
      .catch((e) => ({ kind: 'res', id: msg.id, ok: false, error: { code: e.code || 'INTERNAL', message: e.message, extra: e.extra } }))
      .then((res) => {
        answered.set(msg.id, res);
        setTimeout(() => answered.delete(msg.id), 60000);
        broadcast(res);
        if (res.ok && MUTATING.has(msg.method)) notifyChanged();
      });
  };
}

/* ───────────── AI 工具 ───────────── */

const arr = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]);

const TOOLS = {
  find: (a) => findContacts(a.query, a.limit).then((results) => ({ results })),
  get: (a) => getContact(a.id, a.compact ? { eventLimit: 5, interactionLimit: 5 } : undefined),
  list: async (a) => {
    let rows = await listContacts();
    if (str(a.group)) rows = rows.filter((r) => r.groups.includes(str(a.group)));
    if (a.status === 'pending' || a.status === 'confirmed') rows = rows.filter((r) => r.status === a.status);
    if (a.kind === 'person' || a.kind === 'org') rows = rows.filter((r) => r.kind === a.kind);
    const offset = Math.max(0, Number(a.offset) || 0);
    const limit = Math.min(200, Math.max(1, Number(a.limit) || 50));
    return { total: rows.length, offset, contacts: rows.slice(offset, offset + limit) };
  },
  save: (a) =>
    saveContact({
      id: a.id,
      name: a.name,
      kind: a.kind,
      aliases: arr(a.aliases),
      removeAliases: arr(a.remove_aliases),
      summary: a.summary,
      narrative: a.narrative,
      agentNotes: a.agent_notes,
      status: a.status,
      identities: arr(a.identities),
      removeIdentityIds: arr(a.remove_identity_ids),
      groups: arr(a.groups),
      facts: a.facts === undefined ? undefined : arr(a.facts),
      latest: a.latest,
      openLoops: arr(a.open_loops),
      closeLoops: arr(a.close_loops),
      source: 'agent',
      allowDuplicate: !!a.allow_duplicate,
    }),
  record: (a) =>
    recordInteractions(
      (Array.isArray(a.items) ? a.items : []).map((x) => ({
        contactId: x.contact_id,
        identity: x.identity,
        email: x.email,
        name: x.name,
        occurredAt: x.occurred_at,
        channel: x.channel,
        title: x.title,
        summary: x.summary,
        quote: x.quote,
        link: x.link,
        ref: x.ref,
        account: x.account,
      })),
    ),
  log_event: (a) => logEvent({ contactId: a.contact_id, date: a.date, text: a.text, source: a.source || 'agent' }),
  relate: (a) => relate({ fromId: a.from_id, toId: a.to_id, relation: a.relation, note: a.note, remove: !!a.remove }),
  organize: (a) => organize({ action: a.action, contactIds: arr(a.contact_ids), group: a.group }),
  merge: (a) => mergeContacts({ sourceId: a.source_id, targetId: a.target_id, reason: a.reason }),
  delete: (a) => {
    if (a.confirm !== true) throw fail('CONFIRM_REQUIRED', '删除不可恢复：确认用户明确要求后，传 confirm:true 再调用');
    return deleteContact(a.id);
  },
  groups: (a) => manageGroups({ action: a.action, name: a.name, newName: a.new_name, description: a.description }),
  find_duplicates: () => findDuplicates(),
  import_macos: (a) => importSystem({ dryRun: a.dry_run !== false, group: a.group }),
  stats: () => stats(),
  save_many: (a) =>
    saveMany(
      (Array.isArray(a.items) ? a.items : []).map((x) => ({
        id: x.id,
        name: x.name,
        kind: x.kind,
        aliases: arr(x.aliases),
        summary: x.summary,
        narrative: x.narrative,
        agentNotes: x.agent_notes,
        status: x.status,
        identities: arr(x.identities),
        groups: arr(x.groups),
        facts: x.facts === undefined ? undefined : arr(x.facts),
        latest: x.latest,
        openLoops: arr(x.open_loops),
        source: 'agent',
        allowDuplicate: !!x.allow_duplicate,
      })),
    ),
  maintenance: (a) =>
    maintenance({
      action: a.action,
      scope: a.scope,
      contactId: a.contact_id,
      months: a.months,
      runId: a.run_id,
      sourcesStatus: a.sources_status,
      coverage: a.coverage,
      backlogDone: a.backlog_done,
      source: a.source,
      account: a.account,
      refs: a.refs,
      backlogId: a.backlog_id,
      status: a.status,
      remaining: a.remaining,
      checkpoint: a.checkpoint,
      scanned: a.scanned,
      created: a.created,
      updated: a.updated,
      pending: a.pending,
      note: a.note,
    }),
};
const MUTATING_TOOLS = new Set(['save', 'save_many', 'record', 'log_event', 'relate', 'organize', 'merge', 'delete', 'groups', 'import_macos', 'maintenance']);

let pendingImport = null;
// 宿主保留的错误码不能由插件写入（与 Cindy 的 GHOST_HOST_ERROR_CODES 一致）。
const HOST_ERROR_CODES = new Set(['GHOST_NOT_FOUND', 'GHOST_ASLEEP', 'GHOST_DISABLED_IN_WORKDIR', 'TOOL_NOT_FOUND', 'GHOST_CRASHED', 'TIMEOUT', 'ATTACHMENT_INVALID', 'DIR_INVALID', 'INTERNAL']);

cindy.onHostMessage(async (msg) => {
  if (msg?.type === 'event' && msg.name === 'will-schedule-run') {
    let action = 'allow';
    try { action = await checkBeforeTidy(msg.deadline); } catch (_) { /* preserve the existing scan on an unknown result */ }
    // The Agent's begin normally kicks off Mac reconciliation. A skipped run
    // still does that local work, without waiting for it or starting the model.
    if (action === 'skip') void maybeAutoSyncMac();
    await cindy.send({ type: 'event-verdict', hookId: msg.hookId, action });
    return;
  }
  if (!msg || msg.type !== 'tool-call') return;
  const handler = TOOLS[msg.tool];
  try {
    if (!handler) throw fail('UNKNOWN_TOOL', `unknown tool ${msg.tool}`);
    await ensureReady();
    if (pendingImport) await pendingImport;
    const args = msg.args || {};
    const result = await serial(() => handler(args));
    if (msg.tool === 'maintenance' && args.action === 'end' && str(args.run_id) && result.scope === 'recent') {
      await rewriteIntrosDuringMaintenance();
    }
    await cindy.send({ type: 'tool-result', callId: msg.callId, ok: true, result });
    if (MUTATING_TOOLS.has(msg.tool) && !(msg.tool === 'import_macos' && result && result.dryRun)) notifyChanged();
  } catch (e) {
    const extra = e.extra ? ` ${JSON.stringify(e.extra)}` : '';
    await cindy.send({
      type: 'tool-result',
      callId: msg.callId,
      ok: false,
      errorCode: e.code && /^[A-Z][A-Z0-9_]{0,63}$/.test(e.code) && !HOST_ERROR_CODES.has(e.code) ? e.code : 'CONTACTS_ERROR',
      message: `${e.message}${extra}`,
    });
  }
});

/* ───────────── 启动 ───────────── */

let legacyKicked = false;
/** 首次启动：资料库为空且找得到旧版通讯录时，自动复制一份。排在串行队列最前面。 */
function startLegacyImportOnce() {
  if (legacyKicked) return;
  legacyKicked = true;
  pendingImport = serial(() => importLegacy())
    .catch((e) => ({ status: 'error', code: e.code, message: e.message }))
    .then(async (r) => {
      try {
        await serial(migrateIdentityKeys);
      } catch (_) {
        /* 下次启动再试 */
      }
      try {
        await serial(cleanupStoredProfilesOnce);
      } catch (_) {
        /* 备份或整理没成功：资料不动，下次启动再试 */
      }
      try {
        syncStatus.enabled = !!await getMeta('device_sync_enabled');
        syncStatus.lastError = await getMeta(SYNC_LAST_ERROR_KEY);
        if (syncStatus.supported && syncStatus.enabled) await serial(syncCapture);
      } catch (e) { syncStatus.error = { code: e.code || 'SYNC_UNAVAILABLE', message: e.message }; }
      pendingImport = null;
      broadcast({ kind: 'event', name: 'legacy', data: r });
      notifyChanged();
    });
}

startViewChannel();
ensureReady().catch(() => {});

/* ───────────── 同账号电脑同步：字段寄存器 + 独立删除标记 ───────────── */
// Only business data crosses devices. Tasks, source cursors, settings and imports stay local.
const SYNC_TABLES = {
  contacts: 'id kind display_name aliases summary narrative agent_notes status source created_at updated_at facts latest latest_at covered_from',
  contact_identities: 'id contact_id platform value normalized_value label note created_at',
  contact_events: 'id contact_id date text source created_at',
  contact_groups: 'id name description created_at',
  contact_group_members: 'group_id contact_id',
  contact_relations: 'id from_id to_id relation note created_at',
  contact_interactions: 'id contact_id occurred_at channel title summary quote link ref created_at',
  contact_loops: 'id contact_id text detail status since source created_at updated_at',
  contact_merges: 'id target_id source_id source_name reason snapshot at undone_at',
};
// One transfer may carry the whole address book on first contact; later ones only carry
// changes the peer has not acknowledged (see syncPayload). The Host's 64 KiB packet bound
// is respected per chunk.
const SYNC_MAX = 96 * 1024 * 1024;
const SYNC_CHUNK = 8000; // UTF-16; JSON escaping still checked against the Host's byte bound.
const SYNC_CHUNK_GZIP = 36000; // ASCII base64; ~36 KB JSON packet, comfortably below Host's 64 KiB bound.
const SYNC_TRANSFER_TTL = 300000;
const SYNC_APPLY_JOB_TTL = 300000;
const SYNC_APPLY_POLL_MS = 350;
const SYNC_APPLY_WAIT_MS = 180000;
const SYNC_BUSY_RETRIES = 3;
// The Host rejects any single result row over 16 MiB, so the sync state is stored in parts.
const SYNC_STATE_KEY = 'device_sync_state';
const SYNC_PART_PREFIX = 'device_sync_state:';
const SYNC_LAST_ERROR_KEY = 'device_sync_last_error';
const SYNC_PART = 1000000; // UTF-16 units per stored part; ≤4 MB UTF-8 even before JSON escaping
const syncStatus = { supported: typeof cindy.deviceSync === 'function', enabled: false, phase: 'off', lastAt: null, error: null, lastError: null, peers: [], progress: null };
let syncBusy = false;
let syncTimer = null;
const syncTransfers = new Map();
const syncApplyJobs = new Map();
const syncCompare = (a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
const syncKey = (table, row) => JSON.stringify(table === 'contact_group_members' ? [row.group_id, row.contact_id] : [row.id]);
const syncCloneStamp = (s) => [s[0], s[1], s[2]];
const syncCloneEntry = (e) => {
  const fields = {};
  for (const [k, v] of Object.entries(e.fields)) fields[k] = syncCloneStamp(v);
  const out = { alive: syncCloneStamp(e.alive), fields };
  if (e.pruned) {
    out.pruned = {};
    for (const [k, v] of Object.entries(e.pruned)) out.pruned[k] = [v[0], v[1]];
  }
  return out;
};
const syncCanGzip = () =>
  typeof CompressionStream === 'function' &&
  typeof DecompressionStream === 'function' &&
  typeof TextDecoder === 'function' &&
  typeof Uint8Array === 'function' &&
  typeof btoa === 'function' &&
  typeof atob === 'function';
const syncSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function syncTransformBytes(bytes, stream, maxOut = 0) {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const parts = [];
  let total = 0;
  const reading = (async () => {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const u8 = value instanceof Uint8Array ? value : new Uint8Array(value);
      total += u8.byteLength;
      if (maxOut > 0 && total > maxOut) {
        await reader.cancel().catch(() => {});
        throw fail('SYNC_LIMIT', '通讯录同步数据超过当前上限，本机资料保留。');
      }
      parts.push(u8);
    }
  })();
  const writing = (async () => {
    try {
      await writer.write(bytes);
      await writer.close();
    } catch (e) {
      if (maxOut > 0 && total > maxOut) return;
      throw e;
    }
  })();
  await Promise.all([writing, reading]);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.byteLength; }
  return out;
}
async function syncGzipEncode(text) {
  const compressed = await syncTransformBytes(new TextEncoder().encode(text), new CompressionStream('gzip'));
  let bin = '';
  for (let i = 0; i < compressed.length; i += 0x8000) bin += String.fromCharCode.apply(null, compressed.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function syncGzipDecode(base64Text) {
  let bin;
  try { bin = atob(base64Text); } catch (_) { throw fail('SYNC_INVALID', '收到的压缩同步数据损坏，本机资料未更改。'); }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  let raw;
  try {
    raw = await syncTransformBytes(bytes, new DecompressionStream('gzip'), SYNC_MAX * 3);
  } catch (e) {
    if (e?.code === 'SYNC_LIMIT') throw e;
    throw fail('SYNC_INVALID', '收到的压缩同步数据无法解压，本机资料未更改。');
  }
  const text = new TextDecoder().decode(raw);
  if (text.length > SYNC_MAX) throw fail('SYNC_LIMIT', '通讯录同步数据超过当前上限，本机资料保留。');
  return text;
}
const syncEmpty = () => ({ version: 1, node: uuid(), clock: 0, seq: 0, received: {}, tables: {}, projection: {}, origins: {}, contactLinks: [] });
/** Local change order for delta transfers: seq orders entries by when this device last changed them; src marks an entry exactly as received from that peer. */
function syncTouch(s, entry, src) {
  s.seq = (Number.isSafeInteger(s.seq) ? s.seq : 0) + 1;
  entry.seq = s.seq;
  if (src) entry.src = src;
  else delete entry.src;
}

/** Read the stored sync state: parts written by this version, or the single row of older versions (read in slices). */
async function syncLoadState() {
  const head = await q('SELECT length(value) AS n FROM plugin_meta WHERE key = ?', [SYNC_STATE_KEY]);
  if (!head.length) return null;
  const n = Number(head[0].n) || 0;
  let text = '';
  if (n <= SYNC_PART) {
    text = (await q('SELECT value FROM plugin_meta WHERE key = ?', [SYNC_STATE_KEY]))[0].value;
    const meta = JSON.parse(text);
    if (meta && meta.chunked === 1) {
      const parts = [];
      for (let i = 0; i < meta.parts; i++) {
        const r = await q('SELECT value FROM plugin_meta WHERE key = ?', [`${SYNC_PART_PREFIX}${i}`]);
        if (!r.length) throw Error('missing part');
        parts.push(r[0].value);
      }
      text = parts.join('');
      if (text.length !== meta.length) throw Error('length mismatch');
    }
  } else {
    // Older versions wrote one row that may exceed the Host row limit: read it in slices.
    const parts = [];
    for (let at = 1; at <= n; at += SYNC_PART) {
      // Keep each slice exactly as stored (no trimming): slices are joined back into one JSON text.
      const v = (await q('SELECT substr(value, ?, ?) AS v FROM plugin_meta WHERE key = ?', [at, SYNC_PART, SYNC_STATE_KEY]))[0]?.v;
      if (typeof v !== 'string') throw Error('missing slice');
      parts.push(v);
    }
    text = parts.join('');
  }
  return JSON.parse(text);
}

/** Statements that replace the stored sync state atomically when run in one batch. */
function syncStateStmts(s) {
  const text = JSON.stringify(s);
  const out = [{ sql: 'DELETE FROM plugin_meta WHERE substr(key, 1, ?) = ?', params: [SYNC_PART_PREFIX.length, SYNC_PART_PREFIX] }];
  let parts = 0;
  for (let at = 0; at < text.length; parts++) {
    let end = Math.min(text.length, at + SYNC_PART);
    // Never split a surrogate pair: SQLite stores UTF-8 and would replace half of one.
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end -= 1;
    out.push({ sql: 'REPLACE INTO plugin_meta (key, value) VALUES (?, ?)', params: [`${SYNC_PART_PREFIX}${parts}`, text.slice(at, end)] });
    at = end;
  }
  out.push(setMetaStmt(SYNC_STATE_KEY, { chunked: 1, parts, length: text.length }));
  return out;
}

async function syncReadRows() {
  const out = {};
  for (const [table, columns] of Object.entries(SYNC_TABLES)) out[table] = await qAll(`SELECT ${columns.split(' ').join(', ')} FROM ${table} ORDER BY ${table === 'contact_group_members' ? 'group_id, contact_id' : 'id'}`);
  return out;
}

/** Compare with the last committed projection, including after a crash or upgrade. */
async function syncCapture({ deletedContactId = null } = {}) {
  let saved = null;
  try {
    saved = await syncLoadState();
    if (saved) { syncValidate(saved); if (!saved.projection || !saved.origins || !Number.isSafeInteger(saved.clock) || saved.clock < 0 || !/^[a-f0-9-]{36}$/.test(saved.node)) throw Error('invalid'); }
  } catch (_) { throw fail('SYNC_CORRUPT', '本机同步记录无法读取，已暂停同步并保留通讯录资料。'); }
  let upgraded = false;
  if (saved) {
    // States from earlier versions have no change order: start at 1 so a full first transfer can be acknowledged.
    if (!Number.isSafeInteger(saved.seq) || saved.seq < 1) { saved.seq = 1; upgraded = true; }
    if (!saved.received || typeof saved.received !== 'object' || Array.isArray(saved.received)) saved.received = {};
  }
  if (deletedContactId && !saved) return null; // Never initialize sync for a local-only delete.
  const s = saved || syncEmpty();
  if (s.version !== 1) throw fail('SYNC_VERSION', '同步数据版本不兼容，请更新两台电脑上的通讯录插件。');
  const rows = await syncReadRows();
  if (deletedContactId) for (const table of Object.keys(SYNC_TABLES)) {
    rows[table] = rows[table].filter(row => table === 'contacts' ? row.id !== deletedContactId :
      !['contact_id', 'from_id', 'to_id', 'target_id', 'source_id'].some(col => row[col] === deletedContactId));
  }
  // Remember prior automatic reconciliation even when its shared identity is removed.
  const links = Object.values(s.origins.contacts || {}).flatMap(keys => keys.slice(1).map(key => [JSON.parse(keys[0])[0], JSON.parse(key)[0]]));
  const contactLinks = syncMergeLinks(s.contactLinks || [], links);
  let changed = !saved || upgraded || JSON.stringify(contactLinks) !== JSON.stringify(s.contactLinks);
  s.contactLinks = contactLinks;
  const tick = (value) => { if (!saved) return [0, s.node, value]; if (s.clock >= Number.MAX_SAFE_INTEGER - 1) throw fail('SYNC_CLOCK', '同步版本计数已达上限。'); return [++s.clock, s.node, value]; };
  for (const table of Object.keys(SYNC_TABLES)) {
    const stateRows = s.tables[table] || (s.tables[table] = {});
    const before = new Map((s.projection[table] || []).map(r => [syncKey(table, r), r]));
    const after = new Map(rows[table].map(r => [syncKey(table, r), r]));
    for (const [key, row] of after) {
      const old = before.get(key);
      const targets = s.origins[table]?.[key] || [key];
      if (!old) {
        // A user-created/restored row deliberately revives its id. Ordinary edits never do.
        for (const target of targets) {
          const entry = stateRows[target] || (stateRows[target] = { alive: tick(true), fields: {} });
          if (!entry.alive[2] || entry.pruned) entry.alive = tick(true);
          delete entry.pruned;
          for (const [col, value] of Object.entries(row)) entry.fields[col] = tick(col === 'id' ? JSON.parse(target)[0] : value);
          syncTouch(s, entry);
        }
        changed = true;
      } else {
        for (const [col, value] of Object.entries(row)) if (old[col] !== value) {
          for (const target of targets) {
            stateRows[target].fields[col] = tick(value);
            if (table === 'contacts' && col === 'aliases' && targets.length > 1) stateRows[target].fields.display_name = tick(row.display_name);
            syncTouch(s, stateRows[target]);
          }
          changed = true;
        }
      }
    }
    for (const [key] of before) if (!after.has(key)) {
      for (const target of s.origins[table]?.[key] || [key]) if (stateRows[target]) { stateRows[target].alive = tick(false); syncTouch(s, stateRows[target]); }
      changed = true;
    }
  }
  // Also compact snapshots saved by earlier versions. Tombstones need no content.
  for (const entries of Object.values(s.tables)) for (const entry of Object.values(entries)) {
    if (!entry.alive[2] && Object.keys(entry.fields).length) { entry.fields = {}; changed = true; }
  }
  if (syncPruneDeletedChildren(s)) changed = true;
  s.projection = rows;
  if (changed && !deletedContactId) await batch(syncStateStmts(s));
  return s;
}

function syncMergeLinks(...sets) {
  return [...new Set(sets.flat().map(pair => JSON.stringify([...pair].sort())))].sort().map(key => JSON.parse(key));
}

function syncValidate(remote) {
  if (!remote || remote.version !== 1 || !remote.tables || typeof remote.tables !== 'object' || Array.isArray(remote.tables)) throw fail('SYNC_VERSION', '同步格式不兼容，请更新两台电脑上的通讯录插件。');
  if (remote.contactLinks !== undefined && (!Array.isArray(remote.contactLinks) || remote.contactLinks.some(pair => !Array.isArray(pair) || pair.length !== 2 || !pair.every(id => typeof id === 'string' && id.length > 0)))) throw fail('SYNC_INVALID', '同步归并关系无效，本机资料未更改。');
  const stamp = (s, boolean = false) => Array.isArray(s) && s.length === 3 && Number.isSafeInteger(s[0]) && s[0] >= 0 && s[0] < Number.MAX_SAFE_INTEGER - 1 && typeof s[1] === 'string' && /^[a-f0-9-]{36}$/.test(s[1]) && (boolean ? typeof s[2] === 'boolean' : typeof s[2] === 'string');
  for (const [table, rows] of Object.entries(remote.tables)) {
    if (!Object.hasOwn(SYNC_TABLES, table) || !rows || typeof rows !== 'object' || Array.isArray(rows)) throw fail('SYNC_INVALID', '收到的同步数据无效，本机资料未更改。');
    const cols = SYNC_TABLES[table].split(' ');
    for (const [key, entry] of Object.entries(rows)) {
      if (!entry || !stamp(entry.alive, true) || !entry.fields || typeof entry.fields !== 'object' || Array.isArray(entry.fields)) throw fail('SYNC_INVALID', '收到的同步数据无效，本机资料未更改。');
      let ids;
      try { ids = JSON.parse(key); } catch (_) { throw fail('SYNC_INVALID', '同步记录标识无效，本机资料未更改。'); }
      if (!Array.isArray(ids) || ids.length !== (table === 'contact_group_members' ? 2 : 1) || !ids.every(id => typeof id === 'string')) throw fail('SYNC_INVALID', '同步记录标识无效，本机资料未更改。');
      if (entry.pruned !== undefined) {
        const parents = cols.filter(c => ['contact_id', 'from_id', 'to_id'].includes(c));
        if (!entry.alive[2] || Object.keys(entry.fields).length || !parents.length || !entry.pruned || typeof entry.pruned !== 'object' || Array.isArray(entry.pruned) ||
            Object.keys(entry.pruned).length !== parents.length || !parents.every(c => Array.isArray(entry.pruned[c]) && entry.pruned[c].length === 2 && stamp([...entry.pruned[c], '']))) throw fail('SYNC_INVALID', '收到的同步数据无效，本机资料未更改。');
        continue;
      }
      if (!entry.alive[2] && Object.keys(entry.fields).length === 0) continue;
      // Accept old, full tombstones for migration; never retain their payload.
      if (Object.keys(entry.fields).length !== cols.length || !cols.every(c => Object.hasOwn(entry.fields, c) && stamp(entry.fields[c]))) throw fail('SYNC_INVALID', '收到的同步数据无效，本机资料未更改。');
      const row = Object.fromEntries(cols.map(c => [c, entry.fields[c][2]]));
      // Keys are immutable; mapped foreign keys may evolve during duplicate reconciliation.
      if (table !== 'contact_group_members' && syncKey(table, row) !== key) throw fail('SYNC_INVALID', '同步记录标识无效，本机资料未更改。');
      if (table === 'contact_group_members') { const k = JSON.parse(key); if (!Array.isArray(k) || k.length !== 2 || !k.every(x => typeof x === 'string')) throw fail('SYNC_INVALID', '同步分组标识无效。'); }
    }
  }
}

/** Remove offline additions whose parent deletion won, including old hidden rows. */
function syncPruneDeletedChildren(s) {
  // A manual merge tombstones its source but keeps a live redirect and undo data.
  // Preserve those children; syncProject handles redirects and opposing-merge conflicts.
  const mergedSources = new Set(Object.values(s.tables.contact_merges || {})
    .filter(e => e.alive[2] && !e.fields.undone_at[2]).map(e => e.fields.source_id[2]));
  let changed = false;
  for (const entries of Object.values(s.tables)) for (const entry of Object.values(entries)) {
    if (!entry.alive[2] || entry.pruned) continue;
    const deletedParents = ['contact_id', 'from_id', 'to_id'].flatMap(col => {
      const id = entry.fields[col]?.[2];
      const parent = s.tables.contacts?.[JSON.stringify([id])];
      return parent && !parent.alive[2] && !mergedSources.has(id) ? [parent.alive] : [];
    });
    if (!deletedParents.length) continue;
    // This is derived cleanup, not an explicit deletion of the child. Keep only
    // ownership versions, so a later legitimate reassignment can supply its payload.
    entry.pruned = Object.fromEntries(['contact_id', 'from_id', 'to_id'].filter(c => entry.fields[c]).map(c => [c, entry.fields[c].slice(0, 2)]));
    entry.fields = {}; changed = true;
    syncTouch(s, entry);
  }
  return changed;
}

function syncMergeEntry(existing, incoming) {
  if (!existing) return incoming.alive[2] ? syncCloneEntry(incoming) : { alive: syncCloneStamp(incoming.alive), fields: {} };
  const order = syncCompare(incoming.alive, existing.alive);
  const winner = order > 0 ? incoming : existing;
  if (!winner.alive[2]) return { alive: syncCloneStamp(winner.alive), fields: {} };
  if (existing.pruned && incoming.pruned) {
    if (order !== 0) return syncCloneEntry(winner);
    const pruned = Object.fromEntries(Object.keys(existing.pruned).map(c => [c, syncCompare(existing.pruned[c], incoming.pruned[c]) >= 0 ? existing.pruned[c] : incoming.pruned[c]]));
    return syncCloneEntry({ alive: winner.alive, fields: {}, pruned });
  }
  if (existing.pruned || incoming.pruned) {
    const pruned = existing.pruned ? existing : incoming, live = existing.pruned ? incoming : existing;
    const life = syncCompare(live.alive, pruned.alive);
    const reassigned = life === 0 && Object.entries(pruned.pruned).some(([c, version]) => syncCompare(live.fields[c], version) > 0);
    // A cleanup from an older lifecycle or ownership cannot erase a moved record.
    return syncCloneEntry(life > 0 || reassigned ? live : pruned);
  }
  const result = syncCloneEntry(existing); result.alive = syncCloneStamp(winner.alive);
  if (incoming.alive[2]) for (const [col, field] of Object.entries(incoming.fields)) if (!result.fields[col] || syncCompare(field, result.fields[col]) > 0) result.fields[col] = syncCloneStamp(field);
  return result;
}

/** Deterministic projection: identical identities/groups collapse, preserving all linked records. */
function syncProject(s) {
  const live = {}, parent = new Map();
  for (const table of Object.keys(SYNC_TABLES)) live[table] = Object.entries(s.tables[table] || {}).filter(([, e]) => e.alive[2] && !e.pruned).map(([key, e]) => ({ key, entry: e, row: Object.fromEntries(Object.entries(e.fields).map(([c, v]) => [c, v[2]])) }));
  for (const x of live.contacts) parent.set(x.row.id, x.row.id);
  const root = (id) => { let p = id; while (parent.has(p) && parent.get(p) !== p) p = parent.get(p); return p; };
  const links = [...(s.contactLinks || [])];
  const unite = (one, two) => {
    const a = root(one), b = root(two);
    if (a !== b) { parent.set(a < b ? b : a, a < b ? a : b); links.push([a, b]); }
  };
  for (const [a, b] of s.contactLinks || []) if (parent.has(a) && parent.has(b)) unite(a, b);
  const seen = new Map();
  for (const x of live.contact_identities) if (parent.has(x.row.contact_id)) {
    const key = JSON.stringify([x.row.platform, x.row.normalized_value]);
    if (seen.has(key)) unite(seen.get(key), x.row.contact_id);
    else seen.set(key, x.row.contact_id);
  }
  s.contactLinks = syncMergeLinks(links);
  // An offline addition to a merged source follows the retained target. Undo restores
  // the source row and removes this redirect without losing the offline addition.
  const redirects = live.contact_merges.filter(x => !x.row.undone_at).sort((a, b) => syncCompare(b.entry.fields.at, a.entry.fields.at) || (a.key < b.key ? -1 : 1));
  let redirected;
  do {
    redirected = false;
    for (const { row: r } of redirects) if (!parent.has(r.source_id) && parent.has(r.target_id)) {
      parent.set(r.source_id, root(r.target_id)); redirected = true;
    }
  } while (redirected);
  // Opposing offline merges can delete both targets. Stop atomically instead of
  // projecting an empty address book; undoing a merge on either device resolves it.
  if (redirects.some(({ row: r }) => !parent.has(r.target_id))) throw fail('SYNC_MERGE_CONFLICT', '联系人合并发生冲突，请先在一台电脑撤销对应合并后重试。');
  const groups = new Map(), groupIds = new Map();
  for (const x of live.contact_groups) { const old = groups.get(x.row.name); if (!old || x.row.id < old) groups.set(x.row.name, x.row.id); }
  for (const x of live.contact_groups) groupIds.set(x.row.id, groups.get(x.row.name));
  const output = {}, origins = {};
  for (const table of Object.keys(SYNC_TABLES)) {
    const buckets = new Map();
    for (const x of live[table]) {
      const r = { ...x.row };
      if (r.contact_id !== undefined) { if (!parent.has(r.contact_id)) continue; r.contact_id = root(r.contact_id); }
      if (table === 'contacts') r.id = root(r.id);
      if (table === 'contact_groups') r.id = groupIds.get(r.id);
      if (table === 'contact_group_members') { if (!groupIds.has(r.group_id)) continue; r.group_id = groupIds.get(r.group_id); }
      if (table === 'contact_relations') {
        if (!parent.has(r.from_id) || !parent.has(r.to_id)) continue;
        r.from_id = root(r.from_id); r.to_id = root(r.to_id); if (r.from_id === r.to_id) continue;
      }
      if (table === 'contact_merges' && parent.has(r.target_id)) r.target_id = root(r.target_id);
      const key = table === 'contact_identities' ? JSON.stringify([r.platform, r.normalized_value]) :
        table === 'contact_interactions' ? JSON.stringify([r.contact_id, r.ref]) :
        table === 'contact_relations' ? JSON.stringify([r.from_id, r.to_id, r.relation]) : syncKey(table, r);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push({ ...x, row: r });
    }
    output[table] = []; origins[table] = {};
    for (const items of buckets.values()) {
      items.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
      const row = { ...items[0].row };
      for (const col of SYNC_TABLES[table].split(' ')) {
        if (['id', 'contact_id', 'group_id', 'from_id', 'to_id', 'target_id'].includes(col)) continue;
        const winner = items.reduce((a, b) => syncCompare(a.entry.fields[col], b.entry.fields[col]) >= 0 ? a : b);
        row[col] = winner.row[col];
      }
      if (table === 'contacts' && items.length > 1) row.aliases = JSON.stringify(uniqueStrings(items.flatMap(x => [x.row.display_name, ...parseAliases(x.row.aliases)]).filter(n => n !== row.display_name)));
      output[table].push(row); origins[table][syncKey(table, row)] = items.map(x => x.key);
    }
    output[table].sort((a, b) => syncKey(table, a) < syncKey(table, b) ? -1 : 1);
  }
  return { rows: output, origins };
}

/** Merge a full snapshot or a delta: entries are merged one by one, so absent entries stay as they are. */
async function syncApply(remote, peer = '', mark = null) {
  syncValidate(remote);
  const s = await syncCapture();
  for (const [table, rows] of Object.entries(remote.tables)) {
    const local = s.tables[table] || (s.tables[table] = {});
    for (const [key, incoming] of Object.entries(rows)) {
      s.clock = Math.max(s.clock, incoming.alive[0], ...Object.values(incoming.fields).map(v => v[0]), ...Object.values(incoming.pruned || {}).map(v => v[0]));
      const before = local[key] ? JSON.stringify(syncWire(local[key], table)) : '';
      const merged = syncMergeEntry(local[key], incoming);
      const after = JSON.stringify(syncWire(merged, table));
      if (local[key]) { merged.seq = local[key].seq; if (local[key].src) merged.src = local[key].src; }
      local[key] = merged;
      // Only real changes are offered to other computers later; what the sender already has is not echoed back.
      if (after !== before) syncTouch(s, merged, after === JSON.stringify(syncWire(incoming, table)) ? peer : '');
    }
  }
  s.contactLinks = syncMergeLinks(s.contactLinks || [], remote.contactLinks || []);
  syncPruneDeletedChildren(s);
  const { rows, origins } = syncProject(s);
  s.projection = rows; s.origins = origins;
  // One Host transaction, regardless of contact count. FK children are removed first.
  const tables = Object.keys(SYNC_TABLES);
  const writes = [...tables].reverse().map(table => ({ sql: `DELETE FROM ${table}`, params: [] }));
  for (const table of tables) {
    const cols = SYNC_TABLES[table].split(' ');
    writes.push({ sql: `INSERT INTO ${table} (${cols.join(',')}) SELECT ${cols.map(c => `json_extract(value, '$.${c}')`).join(',')} FROM json_each(?)`, params: [JSON.stringify(rows[table])] });
  }
  // Remember how far this sender's changes have arrived; a gap (base beyond what we hold) is merged but not counted.
  if (peer && mark && typeof mark.node === 'string' && Number.isSafeInteger(mark.upTo) && Number.isSafeInteger(mark.base)) {
    const got = s.received[peer];
    const have = got && got.node === mark.node ? got.seq : 0;
    if (mark.base <= have && mark.upTo > have) s.received[peer] = { node: mark.node, seq: mark.upTo };
  }
  writes.push(...syncStateStmts(s));
  await batch(writes);
  notifyChanged();
}

/** The transferable part of one entry, without local bookkeeping. */
function syncWire(e, table) {
  return { alive: e.alive, fields: e.alive[2] && !e.pruned ? Object.fromEntries(SYNC_TABLES[table].split(' ').map(c => [c, e.fields[c]])) : {}, ...(e.pruned ? { pruned: e.pruned } : {}) };
}

async function syncDigest(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * What to send to one peer: everything when it has nothing from this device yet (have = 0),
 * otherwise only entries changed here after the point it acknowledged, minus those it sent us itself.
 */
async function syncPayload(peer, have) {
  const s = await syncCapture();
  const full = !(have > 0 && have <= (s.seq || 0));
  const tables = {};
  let count = 0;
  for (const table of Object.keys(SYNC_TABLES)) {
    tables[table] = {};
    for (const key of Object.keys(s.tables[table] || {}).sort()) {
      const e = s.tables[table][key];
      if (!full && (!(e.seq > have) || e.src === peer)) continue;
      tables[table][key] = syncWire(e, table);
      count++;
    }
  }
  const text = JSON.stringify({ version: 1, tables, contactLinks: s.contactLinks });
  if (text.length > SYNC_MAX) throw fail('SYNC_LIMIT', '通讯录同步数据超过当前上限，本机资料保留。');
  return { text, digest: await syncDigest(text), count, full, node: s.node, base: full ? 0 : have, upTo: s.seq || 0 };
}

/** Digest of the whole shared state: equal digests mean both computers hold the same data. */
async function syncSnapshot() {
  const s = await syncCapture();
  const tables = {};
  for (const table of Object.keys(SYNC_TABLES)) {
    tables[table] = {};
    for (const key of Object.keys(s.tables[table] || {}).sort()) tables[table][key] = syncWire(s.tables[table][key], table);
  }
  const text = JSON.stringify({ version: 1, tables, contactLinks: s.contactLinks });
  return { text, digest: await syncDigest(text), node: s.node, seq: s.seq || 0, received: s.received || {} };
}

function syncPruneJobs(now = Date.now()) {
  for (const [k, job] of syncApplyJobs) if (job.status !== 'running' && now - job.at > SYNC_APPLY_JOB_TTL) syncApplyJobs.delete(k);
}

function syncApplying() {
  return Array.from(syncApplyJobs.values()).some(job => job.status === 'running');
}

async function syncPersistLastError(nextError) {
  const same = (syncStatus.lastError?.code || null) === (nextError?.code || null) &&
    (syncStatus.lastError?.message || null) === (nextError?.message || null);
  if (same) return;
  const value = nextError ? { code: nextError.code, message: nextError.message, at: nowIso() } : null;
  syncStatus.lastError = value;
  try { await batch([setMetaStmt(SYNC_LAST_ERROR_KEY, value)]); } catch (_) {}
}

async function syncIncoming(peer, data) {
  if (!await getMeta('device_sync_enabled')) return { disabled: true };
  // A request that was already queued can also race with the final chunk.
  if (syncApplying()) return { error: 'SYNC_BUSY' };
  if (!data || data.version !== 1) return { error: 'SYNC_VERSION' };
  const now = Date.now();
  for (const [k, v] of syncTransfers) if (now - v.at > SYNC_TRANSFER_TTL) syncTransfers.delete(k);
  syncPruneJobs(now);
  if (data.kind === 'hello') {
    const current = await syncSnapshot();
    // Tell the sender how far we already have its changes, so it only sends what is new.
    const got = current.received[peer];
    let have = got && typeof data.node === 'string' && got.node === data.node && Number.isSafeInteger(got.seq) ? got.seq : 0;
    // Same data on both sides: everything the sender has changed so far is already here.
    if (current.digest === data.digest && typeof data.node === 'string' && Number.isSafeInteger(data.seq) && data.seq > have) {
      const s = await syncCapture();
      s.received[peer] = { node: data.node, seq: data.seq };
      await batch(syncStateStmts(s));
      have = data.seq;
    }
    const pending = syncTransfers.get(peer);
    return {
      digest: current.digest,
      want: current.digest !== data.digest,
      have,
      gzip: syncCanGzip(),
      asyncApply: true,
      ...(pending ? { resume: { digest: pending.digest, wireDigest: pending.wireDigest, encoding: pending.encoding, total: pending.total, next: pending.chunks.length } } : {}),
    };
  }
  const encoding = data.encoding === 'gzip' ? 'gzip' : 'raw';
  if (data.encoding !== undefined && data.encoding !== 'raw' && data.encoding !== 'gzip') return { error: 'SYNC_INVALID' };
  if (encoding === 'gzip' && !syncCanGzip()) return { error: 'SYNC_VERSION' };
  const maxChunk = encoding === 'gzip' ? SYNC_CHUNK_GZIP : SYNC_CHUNK;
  if (data.kind !== 'chunk' || typeof data.digest !== 'string' || !/^[a-f0-9]{64}$/.test(data.digest) || !Number.isInteger(data.total) || data.total < 1 || data.total > Math.ceil(SYNC_MAX / maxChunk) || !Number.isInteger(data.index) || data.index < 0 || data.index >= data.total || typeof data.text !== 'string' || data.text.length > maxChunk) return { error: 'SYNC_INVALID' };
  const wireDigest = typeof data.wireDigest === 'string' && /^[a-f0-9]{64}$/.test(data.wireDigest) ? data.wireDigest : data.digest;
  let transfer = syncTransfers.get(peer);
  if (!transfer || transfer.digest !== data.digest || transfer.encoding !== encoding || transfer.wireDigest !== wireDigest) {
    if (data.index !== 0 || (!transfer && syncTransfers.size >= 2)) return { error: 'SYNC_RESTART' };
    transfer = { digest: data.digest, wireDigest, encoding, total: data.total, chunks: [], at: now };
    syncTransfers.set(peer, transfer);
  }
  if (transfer.total !== data.total || data.index > transfer.chunks.length) return { error: 'SYNC_RESTART' };
  transfer.chunks[data.index] = data.text; transfer.at = now;
  if (transfer.chunks.length < transfer.total) return { received: data.index };
  const wireText = transfer.chunks.join('');
  let text = wireText;
  if (transfer.encoding === 'gzip') {
    try { text = await syncGzipDecode(wireText); }
    catch (e) { syncTransfers.delete(peer); return { error: e?.code || 'SYNC_INVALID' }; }
  }
  const digest = await syncDigest(text);
  if (text.length > SYNC_MAX || digest !== data.digest) { syncTransfers.delete(peer); return { error: 'SYNC_INVALID' }; }
  let parsed;
  try {
    parsed = JSON.parse(text);
    syncValidate(parsed);
  } catch (e) {
    syncTransfers.delete(peer);
    return { error: e?.code || 'SYNC_INVALID' };
  }
  syncTransfers.delete(peer);
  const mark = { node: data.node, base: data.base, upTo: data.upTo };
  if (data.asyncApply === true) {
    const job = { digest: data.digest, status: 'running', errorCode: null, at: Date.now() };
    syncApplyJobs.set(peer, job);
    setTimeout(() => {
      serial(async () => {
        // The sync switch runs on this same queue and clears cancelled jobs.
        if (syncApplyJobs.get(peer) !== job) return;
        try {
          await syncApply(parsed, peer, mark);
          job.status = 'applied';
        } catch (e) {
          job.status = 'error';
          job.errorCode = e?.code || 'SYNC_INVALID';
        } finally {
          job.at = Date.now();
        }
      });
    }, 0);
    return { accepted: true, applying: true };
  }
  await syncApply(parsed, peer, mark);
  return { applied: true };
}

async function syncRequest(peer, data, deadline = Date.now() + SYNC_APPLY_WAIT_MS) {
  for (let attempt = 0; ; attempt++) {
    const r = await cindy.deviceSync({ op: 'request', peer, data: { version: 1, ...data } });
    // The peer can be writing a bulk transaction. Keep the shorter retry limit
    // for Host capacity errors. Only repeat an unknown result for a read-only poll.
    const retry = r?.data?.error === 'SYNC_BUSY'
      || (!r?.ok && r?.errorCode === 'SYNC_BUSY' && attempt < SYNC_BUSY_RETRIES)
      || (!r?.ok && r?.errorCode === 'SYNC_RESULT_UNKNOWN' && data.kind === 'apply_status');
    const delay = Math.min(400 * (attempt + 1), 2000);
    if (retry && Date.now() + delay < deadline) {
      await syncSleep(delay);
      if (!syncStatus.enabled) throw fail('SYNC_DISABLED', '本机设备同步已关闭。');
      if (Date.now() < deadline) continue;
    }
    if (!r?.ok) {
      if (r?.errorCode === 'SYNC_KEY_MISMATCH') throw fail('SYNC_KEY_MISMATCH', '这台设备与对方设备的安全配对已变化，请重启或重新登录两台电脑的 Cindy 后重试。');
      throw fail(r?.errorCode || 'SYNC_UNAVAILABLE', '设备同步暂时不可用，资料已保存在本机。');
    }
    if (r.data?.error) {
      if (r.data.error === 'SYNC_KEY_MISMATCH') throw fail('SYNC_KEY_MISMATCH', '这台设备与对方设备的安全配对已变化，请重启或重新登录两台电脑的 Cindy 后重试。');
      throw fail(r.data.error, r.data.error === 'SYNC_VERSION' ? '同步数据版本不兼容，请更新两台电脑上的通讯录插件。' : '对方尚未接收本次同步，资料已保存在本机。');
    }
    if (r.data?.disabled) throw fail('SYNC_PEER_DISABLED', '请在另一台电脑的通讯录设置中开启设备同步。');
    return r.data;
  }
}

async function syncNow() {
  if (syncBusy) return syncStatus;
  syncBusy = true;
  try {
    await ensureReady(); if (pendingImport) await pendingImport;
    syncStatus.enabled = !!await getMeta('device_sync_enabled');
    if (!syncStatus.enabled) { syncStatus.phase = 'off'; return syncStatus; }
    if (!syncStatus.supported) { syncStatus.phase = 'unsupported'; return syncStatus; }
    syncStatus.peers = [];
    syncStatus.progress = null;
    syncStatus.error = null;
    const status = await cindy.deviceSync({ op: 'status' });
    if (!status?.ok) throw fail(status?.errorCode || 'SYNC_UNAVAILABLE', '当前无法连接设备同步，请检查 Cindy 登录状态和插件权限。');
    syncStatus.peers = (status.peers || []).map(peer => ({ ...peer, phase: 'waiting', error: null }));
    if (!syncStatus.peers.length) {
      syncStatus.phase = status.online === false ? 'offline' : 'waiting';
      return syncStatus;
    }
    syncStatus.phase = 'syncing';
    broadcast({ kind: 'event', name: 'sync' });
    const snapshot = await serial(syncSnapshot);
    for (const peer of syncStatus.peers) {
      if (!syncStatus.enabled) break;
      peer.phase = 'syncing';
      try {
        const hello = await syncRequest(peer.deviceId, { kind: 'hello', digest: snapshot.digest, node: snapshot.node, seq: snapshot.seq, gzip: syncCanGzip(), asyncApply: true });
        if (!hello || typeof hello.want !== 'boolean' || typeof hello.digest !== 'string' || !/^[a-f0-9]{64}$/.test(hello.digest)) throw fail('SYNC_INVALID', '对方返回的同步状态无效，资料已保存在本机。');
        if (hello.want) {
          // Older peers do not report what they have; they get everything, as before.
          const have = Number.isSafeInteger(hello.have) && hello.have > 0 ? hello.have : 0;
          const payload = await serial(() => syncPayload(peer.deviceId, have));
          if (payload.full || payload.count) {
            let wireText = payload.text;
            let wireEncoding = 'raw';
            let chunkSize = SYNC_CHUNK;
            let wireDigest = payload.digest;
            if (hello.gzip === true && syncCanGzip() && payload.text.length >= 1024) {
              const compressed = await syncGzipEncode(payload.text);
              if (compressed.length < payload.text.length && compressed.length <= SYNC_MAX) {
                wireText = compressed;
                wireEncoding = 'gzip';
                chunkSize = SYNC_CHUNK_GZIP;
                wireDigest = await syncDigest(wireText);
              }
            }
            const total = Math.ceil(wireText.length / chunkSize);
            const resume = hello.resume;
            const first = resume?.digest === payload.digest &&
              (resume.wireDigest ? resume.wireDigest === wireDigest : wireEncoding === 'raw') &&
              (resume.encoding || 'raw') === wireEncoding &&
              resume.total === total &&
              Number.isInteger(resume.next) && resume.next > 0 && resume.next < total ? resume.next : 0;
            syncStatus.progress = total > 1 ? { done: first, total } : null;
            broadcast({ kind: 'event', name: 'sync' });
            let lastProgress = Date.now();
            for (let index = first; index < total; index++) {
              if (!await getMeta('device_sync_enabled')) { syncStatus.phase = 'off'; syncStatus.progress = null; return syncStatus; }
              const reply = await syncRequest(peer.deviceId, {
                kind: 'chunk',
                digest: payload.digest,
                index,
                total,
                text: wireText.slice(index * chunkSize, (index + 1) * chunkSize),
                node: payload.node,
                base: payload.base,
                upTo: payload.upTo,
                ...(wireEncoding === 'gzip' ? { encoding: 'gzip', wireDigest } : {}),
                ...(index === total - 1 && hello.asyncApply === true ? { asyncApply: true } : {}),
              });
              if (index === total - 1) {
                if (reply?.applying && !reply?.applied) {
                  const deadline = Date.now() + SYNC_APPLY_WAIT_MS;
                  let confirmed = false;
                  while (Date.now() < deadline) {
                    await syncSleep(SYNC_APPLY_POLL_MS);
                    if (!syncStatus.enabled) { syncStatus.phase = 'off'; syncStatus.progress = null; return syncStatus; }
                    if (Date.now() >= deadline) break;
                    const state = await syncRequest(peer.deviceId, { kind: 'apply_status', digest: payload.digest }, deadline);
                    if (state?.applied) { confirmed = true; break; }
                    if (!state?.applying) throw fail('SYNC_UNCONFIRMED', '对方尚未确认保存。');
                  }
                  if (!confirmed) throw fail('SYNC_UNCONFIRMED', '对方写入同步数据超时，请稍后重试。');
                } else if (!reply?.applied) {
                  throw fail('SYNC_UNCONFIRMED', '对方尚未确认保存。');
                }
              }
              if (syncStatus.progress) {
                syncStatus.progress.done = index + 1;
                if (Date.now() - lastProgress >= 1000) {
                  broadcast({ kind: 'event', name: 'sync' });
                  lastProgress = Date.now();
                }
              }
            }
            syncStatus.progress = null;
          }
        }
        peer.phase = hello.digest === snapshot.digest ? 'synced' : 'confirming';
      } catch (e) {
        peer.phase = 'error';
        peer.error = { code: e.code || 'SYNC_UNAVAILABLE', message: e.message };
        syncStatus.progress = null;
      }
    }
    if (!syncStatus.enabled) { syncStatus.phase = 'off'; return syncStatus; }
    if (syncStatus.peers.some(peer => peer.phase === 'synced') && (await serial(syncSnapshot)).digest !== snapshot.digest) {
      for (const peer of syncStatus.peers) if (peer.phase === 'synced') peer.phase = 'confirming';
    }
    const confirmed = syncStatus.peers.filter(peer => peer.phase === 'synced').length;
    syncStatus.error = syncStatus.peers.find(peer => peer.error)?.error || null;
    syncStatus.phase = confirmed === syncStatus.peers.length ? 'synced' : confirmed ? 'partial' : syncStatus.error ? 'error' : 'confirming';
    if (syncStatus.phase === 'synced') {
      syncStatus.lastAt = nowIso();
      await syncPersistLastError(null);
    } else if (syncStatus.error) {
      await syncPersistLastError(syncStatus.error);
    }
  } catch (e) {
    if (syncStatus.enabled) {
      syncStatus.phase = 'error';
      syncStatus.error = { code: e.code || 'SYNC_UNAVAILABLE', message: e.message };
      await syncPersistLastError(syncStatus.error);
    }
  }
  finally { syncBusy = false; broadcast({ kind: 'event', name: 'sync' }); }
  return syncStatus;
}

function scheduleDeviceSync(delay = 15000) {
  if (!syncStatus.supported || !syncStatus.enabled) return;
  if (syncTimer) { if (delay === 15000) return; clearTimeout(syncTimer); }
  syncTimer = setTimeout(async () => { syncTimer = null; await syncNow(); scheduleDeviceSync(); }, delay);
}

cindy.onHostMessage(async (msg) => {
  if (msg?.type !== 'device-sync-request' || typeof cindy.deviceSync !== 'function') return;
  let data;
  try {
    await ensureReady(); if (pendingImport) await pendingImport;
    syncPruneJobs();
    if (msg.data?.kind === 'apply_status') {
      if (msg.data.version !== 1 || typeof msg.data.digest !== 'string' || !/^[a-f0-9]{64}$/.test(msg.data.digest)) {
        data = { error: 'SYNC_INVALID' };
      } else {
        const job = syncApplyJobs.get(msg.peer);
        if (!job || job.digest !== msg.data.digest) data = { error: 'SYNC_RESTART' };
        else if (job.status === 'running') data = { applying: true };
        // Replies may be lost; keep the outcome until the normal job expiry.
        else if (job.status === 'applied') data = { applied: true };
        else data = { error: job.errorCode || 'SYNC_INVALID' };
      }
    } else if (syncApplying()) {
      data = { error: 'SYNC_BUSY' };
    } else {
      data = await serial(() => syncIncoming(msg.peer, msg.data));
    }
  } catch (e) { data = { error: e.code || 'SYNC_INVALID' }; }
  await cindy.deviceSync({ op: 'reply', requestId: msg.requestId, data }).catch(() => {});
});

VIEW_METHODS.deviceSync = async (p) => {
  if (typeof p.enabled === 'boolean') {
    if (p.enabled && !syncStatus.enabled) await syncCapture();
    await batch([setMetaStmt('device_sync_enabled', p.enabled)]);
    syncStatus.enabled = p.enabled;
    if (!p.enabled) {
      clearTimeout(syncTimer); syncTimer = null; syncTransfers.clear(); syncApplyJobs.clear();
      Object.assign(syncStatus, { phase: 'off', peers: [], error: null, progress: null });
    }
  }
  scheduleDeviceSync(0);
  return syncStatus;
};
