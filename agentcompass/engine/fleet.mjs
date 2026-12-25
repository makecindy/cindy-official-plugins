// Vendored from akiiwa-games/magpie-agentcompass-router src/fleet.js at 123e529dc62c220c8ff7d9ab974fec02792bb651 (MIT), itself ported from AgentCompass.
// Only the import paths differ from the source; regenerate with scripts/vendor_engine.mjs rather than edit.
/**
 * The fleet the allocator ranks over, built from what the gateway has: a candidate pool and a quota snapshot.
 *
 * AgentCompass reads accounts, bundles and usage from the worker launcher's discovery; Magpie has a pool of models and the
 * quota readings of its accounts, so this module is the one place that turns them into the same shapes (`account_fleet.py`,
 * `provider_inventory.py`, `usage_magpie.py`):
 *
 *   account   family, plan, windows (hours, scope, launch floor), `capacity_usd` per window from the public community data
 *             of the plan (`PLAN_CAPACITY`), billing, and the account's own health
 *   usage     one row per account: each window's remaining percentage and time to reset
 *   bundle    a model at an effort on one account; a model no quota account serves runs on the unmetered gateway account
 *
 * Nothing here scores. Window scope, plan names, capacities and efforts are all data from the pinned reference tables.
 *
 * Pure ES2022 module with zero external or Node-only dependencies (Bun and Magpie's `moejs`).
 */

import {
  DISPATCH_EFFORTS,
  FAMILIES,
  MODEL_ALIASES,
  PROVIDER_NAMES,
  SAME_MODEL_CAPACITY_RULES,
  SCORING_POLICY,
  healthKey,
  listedPreset,
  nameFixesEffort,
  pyRound,
  resolveListed,
  splitEffortSuffix,
} from "./catalog.mjs";
import { FIVE_AXIS_QUOTA_WEIGHTS, PLAN_CAPACITY } from "./reference-data.mjs";
import { pooledReading, windowReading } from "./quota-pools.mjs";
import { UNKNOWN_PLAN_PRICED_AS, canonicalWindowId, configuredPlan, planDefaults, planTable, planUnknownText } from "./plans.mjs";
import { defaultScoredModels, userScoredModels } from "./axis-scores.mjs";
import { EFFORTS } from "./user-scores.mjs";
import { bundlePresets, bundleProviders, dispatchAllowedEfforts, modelInfo } from "./candidate-eval.mjs";
import { accountsServing, inferModelProviderFamily, normalizeProviderFamily, providersMatch } from "./quota.mjs";

export const GATEWAY_ACCOUNT = "_gateway";
const METERED_KINDS = ["balance", "metered", "api", "payg"];
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** `[window id, rule]` for the capacity rules that size a window of this family. */
const capacityRules = (family) =>
  Object.values(SAME_MODEL_CAPACITY_RULES)
    .map((row) => row.capacity_rule)
    .filter((rule) => rule.target_family === family)
    .map((rule) => [rule.target_window, rule]);

/**
 * `{ capacity, status, reason }` of a window a rule sizes: the reference family's plan at the same monthly price, else the
 * nearest, scaled by the price ratio. No capacity for a plan the templates do not name or one with no cited paid price.
 */
function ruleCapacity(family, plan, reported, rule) {
  const price = (template) => (template && template.price_usd_per_month > 0 && template.price_source ? template.price_usd_per_month : null);
  const target = plan in planTable(family) ? planDefaults(family, plan) : null;
  if (!target) return { capacity: null, status: "plan_unknown", reason: planUnknownText(reported) };
  if (price(target) === null) return { capacity: null, status: "unpriced_plan", reason: `plan '${plan}' has no cited paid monthly price` };
  const references = Object.entries(planTable(rule.reference_family))
    .filter(([, row]) => !("alias" in row))
    .map(([id]) => ({ id, price: price(planDefaults(rule.reference_family, id)), capacity: ((PLAN_CAPACITY[rule.reference_family] || {})[id] || {})[rule.reference_window]?.capacity_usd }))
    .filter((ref) => ref.price !== null && ref.capacity > 0);
  if (references.length === 0) return { capacity: null, status: "missing", reason: null };
  const distance = (ref) => Math.abs(ref.price - price(target));
  references.sort((a, b) => distance(a) - distance(b) || a.price - b.price || (a.id < b.id ? -1 : 1));
  const chosen = references[0];
  const ratio = distance(chosen) < 1e-9 ? 1 : price(target) / chosen.price;
  return { capacity: pyRound(ratio * chosen.capacity, 2), status: "ok", reason: null };
}

/** One window of an account's snapshot entry as the allocator's usage row carries it (`usage_reading.window_state`). */
function usageWindow(w, wid, nowMs, current) {
  if (!w.members) return windowReading({ ...w, id: wid }, nowMs, current);
  const members = w.members.map((m, n) => ({ ...windowReading({ ...m, id: wid }, nowMs, current), label: m.label, position: n + 1 }));
  const pooled = pooledReading(wid, members, w.models);
  return { ...pooled, ...(w.rateLimited && pooled.reset_time_passed === false ? { rate_limited: true } : {}) };
}

/** One account of the quota snapshot as the allocator reads it: `{ spec, usage }`. */
export function accountFrom(entry, nowMs) {
  const family = normalizeProviderFamily(entry.provider);
  const metered = METERED_KINDS.includes(entry.kind);
  const spec = { family, billing: metered ? "metered" : "subscription", verified: true, windows: {}, capacity_usd: {}, key: entry.key, provider: entry.provider };
  const usage = { status: "fresh", available: true, windows: [] };
  if (entry.expiresAt !== null && entry.expiresAt !== undefined) spec.expires_at = new Date(entry.expiresAt).toISOString();
  if (entry.excluded) spec.state_excluded = `${entry.key}: ${entry.state}: ${entry.reason}`;
  const failing = (entry.state === "usage_failing" && !entry.emptyReading) || entry.stale === true;
  if (failing) {
    usage.status = "stale";
    usage.available = false;
    if (entry.lastSuccessAt) usage.fetched_at = entry.lastSuccessAt;
  }
  if (entry.unlimited || (entry.windows || []).some((w) => w.unlimited)) {
    spec.unlimited = true;
    return { spec, usage };
  }
  if (metered) {
    spec.backend_kind = "metered_usd";
    const amount = entry.balance && typeof entry.balance.amount === "number" ? entry.balance.amount : null;
    if (amount !== null && amount <= 0) spec.prepaid_exhausted = `${entry.key}: prepaid balance is exhausted (${amount})`;
    if (amount !== null && amount > 0) {
      spec.windows = { balance: { hours: null } };
      spec.capacity_usd = { balance: amount };
      usage.windows.push({ id: "balance", remaining_pct_before_reset: 100 });
    }
    return { spec, usage };
  }
  const plan = configuredPlan(family, entry.plan);
  const pricedAs = planDefaults(family, plan) ? null : UNKNOWN_PLAN_PRICED_AS[family];
  const template = planDefaults(family, pricedAs || plan);
  // A free allowance the vendor sizes nowhere (`capacity_unpublished`) is one window of the measured capacity and period
  // (`axis_scores.free_allowance_period`, without the local spend a gateway cannot read).
  const measured = template && template.capacity_unpublished && !metered ? template.capacity_measured : null;
  const tplWindows = measured ? { allowance: { hours: measured.period_hours } } : (template && template.windows) || {};
  spec.plan = plan || entry.plan || null;
  // The pinned weights of the account's own family (no quota-source redirect is read by this fleet).
  spec.quota_weights = FIVE_AXIS_QUOTA_WEIGHTS[family] || {};
  spec.windows = JSON.parse(JSON.stringify(tplWindows));
  // A plan the templates do not describe declares the windows its readings show; beside a described plan's, a window only a
  // reading shows has no capacity to price and is gated as one of unknown length (`quota_pools.applicable_windows`).
  // Grok's are weekly ones with a launch floor, and a Grok account whose reading shows none is unmetered
  // (`provider_inventory._settle_unknown_tier`).
  if (family === "grok") {
    spec.unmetered = (entry.windows || []).length === 0;
    for (const w of entry.windows || []) spec.windows[canonicalWindowId(w.id, tplWindows)] ??= { hours: 168, launch_min_remaining_pct: 5 };
  } else if (Object.keys(tplWindows).length === 0) {
    for (const w of entry.windows || []) spec.windows[canonicalWindowId(w.id, tplWindows)] = { hours: w.hours, ...(w.models ? { models: w.models } : {}) };
  }
  for (const w of entry.windows || []) usage.windows.push(usageWindow(w, canonicalWindowId(w.id, tplWindows), nowMs, !failing && !w.stale));
  // A window's capacity is the community's real-usage figure for the plan and window; a window without one is unknown.
  const rows = measured ? { allowance: { capacity_usd: measured.capacity_usd, status: "maintainer" } } : (PLAN_CAPACITY[family] || {})[plan] || {};
  const sources = {};
  for (const wid of Object.keys(spec.windows)) {
    const row = rows[wid] || {};
    if (typeof row.capacity_usd === "number" && row.capacity_usd > 0) spec.capacity_usd[wid] = row.capacity_usd;
    sources[wid] = { status: row.status || "missing", plan: plan || null };
  }
  // A window a capacity rule sizes from another family's plan of the nearest price (`axis_scores._resolve_rule_capacity`).
  let unsized = null;
  for (const [wid, rule] of capacityRules(family)) {
    if (!(wid in spec.windows) || wid in spec.capacity_usd) continue;
    const { capacity, status, reason } = ruleCapacity(family, plan, entry.plan, rule);
    if (capacity !== null) spec.capacity_usd[wid] = capacity;
    else unsized = unsized || reason;
    sources[wid] = { status, plan: plan || null };
  }
  spec.capacity_source = sources;
  const unknown = Object.keys(spec.windows).filter((wid) => !(wid in spec.capacity_usd));
  if (unknown.length > 0) {
    spec.capacity_unknown = true;
    const unnamed = !pricedAs && !measured && Object.keys(planTable(family)).length > 0 && !(plan in planTable(family));
    if (unsized) spec.plan_unknown_reason = unsized;
    else if (unnamed) spec.plan_unknown_reason = planUnknownText(entry.plan);
  }
  return { spec, usage };
}

// ---------------------------------------------------------------------------- the fleet

/**
 * `{ fleet, usage, entries }` for a quota snapshot (already normalized into `entries`) or none. The fleet is the allocator's
 * accounts document: scored models, aliases, family patterns, launch efforts, the scoring policy and the accounts.
 */
export function buildFleet({ entries = null, nowMs = Date.now(), policy = SCORING_POLICY, models = null, aliases = MODEL_ALIASES, userScores = null, providerNames = PROVIDER_NAMES } = {}) {
  const scored = models || (userScores ? userScoredModels({ aliases, userScores, providerNames }) : defaultScoredModels());
  const fleet = { models: scored, aliases, families: FAMILIES, providerNames, scoring: policy, dispatch_efforts: DISPATCH_EFFORTS, accounts: {} };
  const usage = { accounts: {} };
  for (const entry of entries || []) {
    const { spec, usage: row } = accountFrom(entry, nowMs);
    fleet.accounts[entry.key] = spec;
    usage.accounts[entry.key] = row;
  }
  fleet.accounts[GATEWAY_ACCOUNT] = { family: null, billing: "subscription", verified: true, unmetered: true, windows: {}, capacity_usd: {}, key: GATEWAY_ACCOUNT, provider: "gateway" };
  return { fleet, usage, entries: entries || [] };
}

// ---------------------------------------------------------------------------- pool entries to bundles

const lc = (v) => String(v).trim().toLowerCase();
/** A pool name without the tag that constrains no effort (`:auto`, `:off`, `:default`). */
export const withoutUnconstrainingTag = (raw) => raw.replace(/:(?:auto|off|default)$/i, "");

/** The name of a pool entry: a string, or the object's `model`. */
export const entryModel = (entry) => (typeof entry === "string" ? entry.trim() : entry && typeof entry === "object" ? String(entry.model || "").trim() : "");

/**
 * The efforts a bare model (no effort in its name or entry) is offered at: the provider's launch table's when it lists the model;
 * none (`[null]`: the row has no effort of its own) when the provider has a table that does not list it, as
 * `account_fleet.dispatch_allowed_efforts` does; else, for a gateway with no table, those the data times.
 */
export function bareEfforts(provider, model, fleet) {
  const info = modelInfo(fleet, model);
  if (info.fixed_effort) return [null];
  const allowed = dispatchAllowedEfforts({ provider, model }, fleet, model);
  // A provider whose table does not list the model offers it at no effort ("a step-down never lands on an unverified flag",
  // `account_fleet.dispatch_allowed_efforts`): one row with no effort of its own. Only a provider with no table (a gateway) offers
  // the efforts the data times.
  if (allowed !== null && allowed.length === 0) return [null];
  const timed = Object.keys((((info.five_axis || {}).duration) || {}).by_effort || {});
  const pool = allowed !== null ? allowed : timed;
  const known = EFFORTS.filter((e) => pool.includes(e));
  return known.length > 0 ? known : [null];
}

/** One pool entry as effort rows, before accounts: `{ model, effort, ...flags }`. */
export function effortRows(entry, fleet) {
  const name = entryModel(entry);
  if (!name) return [];
  const obj = typeof entry === "object" ? entry : {};
  const stripped = withoutUnconstrainingTag(name);
  const { name: modelName, effort: colon } = splitEffortSuffix(stripped);
  const resolved = resolveListed(modelName, fleet.models, fleet.aliases, fleet.families, fleet.providerNames);
  const suffix = colon || resolved.effort || null;
  const fixedBySuffix = suffix && EFFORTS.includes(suffix);
  const model = fixedBySuffix ? modelName : stripped;
  const provider = obj.provider || inferModelProviderFamily(model, fleet.aliases) || "gateway";
  // A row that lists its efforts is launched at those: the list is the host's (Cindy's `tasks.models()`) or the operator's
  // (Magpie's plugin options), and either outranks the launch table shipped with a version, which speaks only for a row that
  // lists none. An effort the data does not score leaves automatic routing in the evaluation with the missing data named.
  const listed = Array.isArray(obj.efforts) ? obj.efforts.map(lc).filter(Boolean) : [];
  let efforts;
  if (fixedBySuffix) efforts = [obj.effort ? lc(obj.effort) : suffix];
  else if (obj.effort) efforts = [lc(obj.effort)];
  else if (listed.length > 0) efforts = listed;
  else efforts = bareEfforts(provider, model, fleet);
  const own = listed.length > 0 ? listed : null;
  const split = efforts.length > 1 && obj.id;
  // A Magpie list id is offered on its preset: the preset id as Magpie gives it, and the catalogs it serves, so a name the user
  // prefixes with either names this row (`account_fleet.bundle_presets`, `bundle_providers`). Only the Magpie adapter's table has a host.
  const preset = obj.presets ? null : listedPreset(modelName, fleet.providerNames);
  return efforts.map((effort) => ({
    ...obj,
    ...(preset ? { presets: [preset.preset], ...(obj.served ? {} : { served: preset.served }) } : {}),
    model,
    effort,
    provider,
    ...(fixedBySuffix ? { offered_efforts: [effort], effort_fixed: true } : own ? { offered_efforts: own } : {}),
    ...(split ? { id: `${obj.id}:${effort}`, source_id: obj.id } : {}),
  }));
}


/** The quota accounts that serve a pool entry's model (by provider family), narrowed by an `account` or `provider` it names. */
export function matchingAccounts(row, entries, aliases) {
  let found = accountsServing(entries, row.model, aliases);
  if (row.account) found = found.filter((e) => e.key === row.account || e.account === row.account);
  if (row.provider && row.provider !== inferModelProviderFamily(row.model, aliases)) found = found.filter((e) => providersMatch(e.provider, row.provider));
  return found;
}

/**
 * Every bundle the pool offers: each entry's effort rows on each account that serves it (or the gateway account when none does).
 * A bundle's id is the entry's `id` or `model:effort`, with `@account` added where one id would name two accounts' bundles.
 */
export function expandBundles(poolEntries, fleet, entries) {
  const rows = [];
  for (const entry of poolEntries) for (const row of effortRows(entry, fleet)) rows.push(row);
  const bundles = [];
  for (const row of rows) {
    const accounts = matchingAccounts(row, entries, fleet.aliases);
    // A Magpie quota seat keeps its id (`<provider>/<seat>`) as the account and its seat name beside it: a pin's prefix names either.
    const targets = accounts.length > 0
      ? accounts.map((e) => ({ account: e.key, provider: normalizeProviderFamily(e.provider), seat: e.account && e.account !== e.key ? e.account : null }))
      : [{ account: GATEWAY_ACCOUNT, provider: row.provider, seat: null }];
    for (const t of targets) {
      const baseId = row.id || `${row.model}:${row.effort ?? "default"}`;
      bundles.push({ ...row, id: baseId, account: t.account, provider: t.provider, harness: row.harness || t.provider, ...(t.seat ? { seat: t.seat } : {}) });
    }
  }
  const perId = new Map();
  for (const b of bundles) perId.set(b.id, new Set([...(perId.get(b.id) || []), b.account]));
  const out = {};
  for (const b of bundles) {
    const id = perId.get(b.id).size > 1 ? `${b.id}@${b.account}` : b.id;
    out[id] = id === b.id ? b : { ...b, id, source_id: b.source_id || b.id };
  }
  attachDisabledEfforts(Object.values(out), fleet);
  return out;
}

/**
 * Where a row is offered: the Magpie presets it is listed under; a row listed under none, the catalogs it serves, else the part of
 * its name before the first `/` (`<preset>/<model>`), lowercase; empty for a bare name. Presets that serve one catalog (`qwen` and
 * `qwen-cn`, `zai` and `zhipu`) are distinct places: an effort unchecked on one is not unchecked on the other.
 */
function offeredOn(row) {
  const presets = bundlePresets(row);
  const ids = presets.length > 0 ? presets : [...bundleProviders(row)];
  if (ids.length === 0 && String(row.model || "").includes("/")) ids.push(String(row.model).slice(0, String(row.model).indexOf("/")));
  return new Set(ids.map((id) => id.toLowerCase()));
}

/**
 * An effort the user unchecked on an account and model is no landing for any row of them (a family row is another model). An
 * unchecked row listed under a preset (`<preset>/<model>`, a preset's own list) turns the effort off on that preset only; a bare
 * unchecked row turns it off on every row of the account.
 */
export function attachDisabledEfforts(rows, fleet) {
  const groups = new Map();
  const keyOf = (c) => JSON.stringify([c.account || "", c.harness || "", healthKey(c.model, fleet.models, fleet.aliases, fleet.families, fleet.providerNames)]);
  for (const c of rows) {
    if (!c.disabled || c.disabled_by_default) continue;
    const key = keyOf(c);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ effort: c.effort, on: offeredOn(c) });
  }
  for (const c of rows) {
    const unchecked = groups.get(keyOf(c));
    if (!unchecked) continue;
    const on = offeredOn(c);
    const efforts = unchecked.filter((u) => u.on.size === 0 || [...u.on].some((id) => on.has(id))).map((u) => u.effort);
    if (efforts.length > 0) c.disabled_efforts = efforts;
  }
}

export { nameFixesEffort };
