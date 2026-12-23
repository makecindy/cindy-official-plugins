// Vendored from akiiwa-games/magpie-agentcompass-router src/candidate-eval.js at 123e529dc62c220c8ff7d9ab974fec02792bb651 (MIT), itself ported from AgentCompass.
// Only the import paths differ from the source; regenerate with scripts/vendor_engine.mjs rather than edit.
/**
 * Candidate evaluation (`candidate_eval.py`): one bundle against one task, its gates, exclusions (rule B) and breakdown.
 *
 * A bundle is a model at an effort on one quota account. The exclusions are the allocator's: a demanded category with no data,
 * no cited usd on a billed account, unknown image input or no duration at the effort leaves automatic routing unless the model
 * is named; a window of unknown capacity is excluded; a long reset-period window is required to price the spend (QUOTA_NO_LONG_WINDOW,
 * QUOTA_LONG_UNREAD, QUOTA_READING_UNAVAILABLE). Not carried: the worker launcher's host policy, cwd restriction, launch-failure,
 * model-latch, provider-retry and live-model holds, user overrides, in-flight reservations, cadence windows and fast-mode
 * variants (the gateway has none of those records).
 *
 * Pure ES2022 module with zero external or Node-only dependencies (Bun and Magpie's `moejs`).
 */

import { DIRECT_SOURCES, PROVIDER_NAME_STATUSES, checkModelPin, healthKey, modelLeaf, modelPinProblem, pinGiven, pyStrip, nameFixesEffort, resolveListed, rowKey, canonicalModel, splitEffortSuffix, pyRound } from "./catalog.mjs";
import {
  FIVE_AXES,
  IMAGE_INPUT_LEVEL,
  FACET_CATEGORY,
  LEVEL_FACETS,
  atEffort,
  facetAtEffort,
  fiveAxisFit,
  fiveAxisHeadroom,
  fiveAxisLevel,
  fiveAxisShares,
  fiveAxisValues,
  readingEffort,
} from "./axis-scores.mjs";
import { CATEGORY_FACETS, appliedNote, appliedScores } from "./user-scores.mjs";
import {
  bundleTaskUsd,
  durationAt,
  modelUsdPerHour,
  scoringEffort,
  unitRate,
} from "./quota-economy.mjs";
import {
  afterReset,
  applicableWindows,
  capacityUsd,
  clamp,
  hoursBefore,
  cycleObservation,
  meteredUsdUncapped,
  parseTime,
  shortWindowLimits,
  windowIsShort,
  windowRefusal,
  windowState,
} from "./quota-pools.mjs";

export const METERED_LAST_RESORT = "metered access is a last resort";
export const QUOTA_READING_UNAVAILABLE = "quota reading unavailable (no current observation of any window of this account, so its spend cannot be priced)";
export const QUOTA_LONG_UNREAD =
  "weekly quota reading unavailable (the account has a long reset-period window but no current or last-good observation of it, only its 5-hour window is read, so its spend cannot be priced)";
export const QUOTA_NO_LONG_WINDOW =
  "no weekly quota window (neither the account configuration nor the public capacity data gives this account a long reset-period window, so its spend cannot be priced)";
export const QUOTA_DATA_ERRORS = [QUOTA_READING_UNAVAILABLE, QUOTA_LONG_UNREAD, QUOTA_NO_LONG_WINDOW];
export const MARKED_UNHEALTHY = "model is currently marked unhealthy";
export const EXPLICIT_MODEL_CONSTRAINT = "explicit model constraint";
export const EXPLICIT_EFFORT_CONSTRAINT = "explicit effort constraint";
export const MARKED_BY_PARENT = "marked unavailable by the parent";
const INF = Number.POSITIVE_INFINITY;
const HOUR_MS = 3600000;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const sumOf = (rows, fn) => rows.reduce((total, row) => total + fn(row), 0);

// ---------------------------------------------------------------------------- the fleet's name resolution

export const rowKeyOf = (model, fleet, providers = []) => rowKey(model, fleet.models, fleet.aliases, fleet.families, fleet.providerNames, providers);
export const canonicalOf = (model, fleet) => canonicalModel(model, fleet.aliases, fleet.models, fleet.families, [], fleet.providerNames);
export const modelInfo = (fleet, model) => {
  const resolved = resolveListed(String(model || ""), fleet.models, fleet.aliases, fleet.families, fleet.providerNames);
  const value = DIRECT_SOURCES.includes(resolved.source) ? fleet.models[resolved.key] : null;
  return value && typeof value === "object" ? value : {};
};

// ---------------------------------------------------------------------------- what a named model names

/** The ids a bundle answers to: its own, and the entry id it was split from (one entry listing several efforts). */
const idsOf = (bundle) => [(bundle || {}).id, (bundle || {}).source_id].filter(Boolean);
/** An AgentCompass auto-bundle id (`auto:<account>:<harness>:<model>`, `auto_bundles.split_id`): it names that bundle only. */
const isAutoId = (text) => text.startsWith("auto:") && text.slice(5).split(":").length >= 3;

/**
 * The endpoints a bundle reads a bare name with (`account_fleet.bundle_providers`): the catalogs a Magpie preset's own list was
 * read on (`served`, set by the adapter's `onProvider`), else none: every other pool name carries its provider in its prefix.
 */
export const bundleProviders = (bundle) => [...new Set(((bundle || {}).served || []).filter(Boolean).map(String))];

/**
 * Every bundle a pin could name (`account_fleet.pin_pool`): each bundle the pool offers, before any filter of preference
 * (`disabled`), availability (unavailable, health, cooldowns), `when`, modality or effort, which apply to the named bundles only,
 * so a named bundle that cannot run is reported with its own reason, never replaced by one the name does not name. Narrowed to
 * a named bundle id when the request names one (its own id, the entry it was split from, or the row a named effort was cut from).
 */
export function pinPool(ctx, bundleId = null) {
  const seen = new Set();
  const out = [];
  for (const b of [...Object.values(ctx.pin_source || {}), ...Object.values(ctx.bundles || {})]) {
    if (!b || typeof b !== "object" || seen.has(b.id)) continue;
    seen.add(b.id);
    if (bundleId && ![b.id, b.source_id, b.pin_carrier].includes(bundleId)) continue;
    out.push(b);
  }
  return out;
}

/**
 * Whether `pin` names `bundle` by identity (`account_fleet.pin_matches_identity`, no prefix test): an auto-bundle id names that id
 * only; otherwise the bundle's id, or its row equal to the pin's row as the bundle reads names (its `served` endpoints for a bare
 * pin): `<provider>/<name>` for a pair with no row there, its own leaf for an unmeasured name. No leaf comparison, no comparison
 * of a resolved row id with a raw spelling.
 */
export function pinMatchesIdentity(pin, bundle, fleet) {
  const text = String(pin ?? "").trim();
  if (!text || !bundle || typeof bundle !== "object") return false;
  if (isAutoId(text)) return idsOf(bundle).includes(text);
  const spelled = splitEffortSuffix(text).name;
  if (idsOf(bundle).some((id) => text === id || spelled === id)) return true;
  const own = rowKeyOf(bundle.model || "", fleet);
  if (!own) return false;
  return rowKeyOf(text, fleet, spelled.includes("/") ? [] : bundleProviders(bundle)) === own;
}

/**
 * `[spellings, named effort]` of a pin or an advertised spelling, lowercase (`account_fleet._pin_spellings`): the name, and with a
 * `:effort` or `-effort` also the name with it, the other way round, so `x:high`, `x-high` and `x` meet.
 */
function pinSpellings(text, fleet, providers) {
  const { name: spelled, effort: colon } = splitEffortSuffix(String(text ?? "").trim());
  if (!spelled) return [[], null];
  const low = spelled.toLowerCase();
  if (colon) return [[low, `${low}-${colon}`], colon];
  const dash = resolveListed(spelled, fleet.models, fleet.aliases, fleet.families, fleet.providerNames, providers).effort;
  if (dash && low.endsWith(`-${dash}`)) return [[low, low.slice(0, -dash.length - 1)], dash];
  return [[low], null];
}

/** Whether a bundle advertises the spelling the user typed, case and effort aside (`account_fleet._advertises_pin`). */
function advertisesPin(bundle, text, fleet) {
  const adv = advertisedModel(bundle);
  if (!adv) return false;
  const [pinForms, pinEffort] = pinSpellings(text, fleet, []);
  if (pinForms.includes(adv.toLowerCase())) return true;
  if (pinEffort !== null) return false;
  return pinSpellings(adv, fleet, adv.includes("/") ? [] : bundleProviders(bundle))[0].some((form) => pinForms.includes(form));
}

/** The Magpie preset ids a bundle was listed under, as Magpie gives them (`account_fleet.bundle_presets`, never expanded). */
export const bundlePresets = (bundle) => [...new Set(((bundle || {}).presets || []).filter(Boolean).map(String))];

const ANTIGRAVITY = new Set(["antigravity", "antigravity-resilient"]);
/** `account_fleet._same_provider`: equal ids, Antigravity's two launch providers alike; never a match on an empty id. */
const sameProvider = (bundleProvider, provider) =>
  Boolean(provider && bundleProvider) && (bundleProvider === provider || (ANTIGRAVITY.has(provider) && ANTIGRAVITY.has(bundleProvider)));

/**
 * Whether a prefix (lowercase) is the bundle's account, its provider, an endpoint it read its name on (`served`) or the Magpie
 * preset it is listed under (`presets`) (`account_fleet._bundle_has_prefix`).
 */
function bundleHasPrefix(bundle, prefix) {
  const account = String(bundle.account || "").toLowerCase();
  const provider = String(bundle.provider || bundle.account || "").toLowerCase();
  if (prefix === account || sameProvider(provider, prefix)) return true;
  // A Magpie quota seat is keyed `<provider>/<seat>` (its account id, above) and also named by its seat alone.
  if (bundle.seat && String(bundle.seat).toLowerCase() === prefix) return true;
  return [...bundleProviders(bundle), ...bundlePresets(bundle)].some((id) => id.toLowerCase() === prefix);
}

/**
 * A prefixed pin `P/name` on one bundle (`account_fleet._prefixed_bundle_matches`): its id, the spelling it advertises, or `P` one
 * of the bundle's own ids (`bundleHasPrefix`) and the bundle of the pin's row as the bundle reads names.
 */
function prefixedBundleMatches(text, spelled, prefix, bundle, fleet) {
  if (idsOf(bundle).some((id) => text === id || spelled === id)) return true;
  if (advertisesPin(bundle, text, fleet)) return true;
  if (!bundleHasPrefix(bundle, prefix)) return false;
  const own = rowKeyOf(bundle.model || "", fleet);
  // A prefix of one segment is read with the name, as AgentCompass reads `P/name`; a seat's `<provider>/<seat>/` is not a name.
  const named = prefix.includes("/") ? text.slice(prefix.length + 1) : text;
  return Boolean(own) && rowKeyOf(named, fleet, bundleProviders(bundle)) === own;
}

/**
 * `[the pin as read, the bundles it names]` over `items` (`account_fleet._read_pin`, the owner's rule of 2026-11-20). An
 * auto-bundle id names that id only. A bare name (no `/`) names the model on every bundle: each `pinNamesBundle` names, whatever it
 * advertises. A prefixed `P/name` is obeyed: the bundles `P` names and no other, also when none of them can run. A prefix that
 * names nothing in the pool is dropped and the rest is read again from the start (`unrecognizedPrefixMatches`).
 */
function readPin(text, items, fleet) {
  if (items.length === 0 || isAutoId(text)) return [text, items.filter((b) => idsOf(b).includes(text)), null];
  const spelled = splitEffortSuffix(text).name;
  if (!spelled.includes("/")) return [text, items.filter((b) => pinMatchesIdentity(text, b, fleet)), null];
  // The prefix is the longest leading part that is an id of a bundle in the pool and names a bundle with the rest (a seat's
  // `<provider>/<seat>` before its provider), then the shorter ones; a prefix that is an id but names no bundle with the rest is
  // obeyed (named nothing) only when no shorter one names a bundle: `claude/work/custom-m` is the preset `claude`'s `work/custom-m`
  // when the seat `claude/work` has no `custom-m`.
  const segments = spelled.split("/");
  let unmatched = null;
  for (let k = segments.length - 1; k >= 1; k--) {
    const prefix = segments.slice(0, k).join("/").toLowerCase();
    if (!items.some((b) => bundleHasPrefix(b, prefix))) continue;
    const named = items.filter((b) => prefixedBundleMatches(text, spelled, prefix, b, fleet));
    if (named.length > 0) return [text, named, prefix];
    if (unmatched === null) unmatched = [text, named, prefix];
  }
  if (unmatched !== null) return unmatched;
  const named = items.filter((b) => prefixedBundleMatches(text, spelled, segments[0].toLowerCase(), b, fleet));
  if (named.length > 0) return [text, named, null];
  return unrecognizedPrefixMatches(text, items, fleet);
}

/**
 * A prefix that names nothing in the pool (no bundle id, no advertised spelling, no account, seat, provider, endpoint or preset of
 * that id) is dropped and the rest is read as the pin from the start (`account_fleet._unrecognized_prefix_matches`; each level of a
 * name with several `/` is decided again): `opencode/deepseek-v4-flash` where nothing is `opencode` is the bare `deepseek-v4-flash`.
 */
function unrecognizedPrefixMatches(text, items, fleet) {
  return readPin(text.slice(text.indexOf("/") + 1), items, fleet);
}

const poolItems = (pool) => (pool || []).filter((b) => b && typeof b === "object");

/**
 * The bundles of `pool` (order kept) a pin names (`account_fleet.pin_matching_bundles`; see `readPin`). A malformed pin names
 * nothing here: it is refused where the caller hands it over (`checkModelPin` in `task-intake.js`), and a stored one stays inert.
 */
export function pinMatchingBundles(pin, pool, fleet) {
  if (!pinGiven(pin) || modelPinProblem(pin) !== null) return [];
  return readPin(pyStrip(pin), poolItems(pool), fleet)[1];
}

/**
 * How a pin reads on `pool`: `{ pin, named, prefix }`, the pin as read (`effectivePin`), the bundles it names and the prefix that
 * named them (lowercase; `null` for a bare name, an id or an advertised spelling). Throws `InvalidModelPin` for a malformed pin.
 */
export function pinReading(pin, pool, fleet) {
  const [asRead, named, prefix] = readPin(checkModelPin(pin), poolItems(pool), fleet);
  return { pin: asRead, named, prefix };
}

/** The pin as read on `pool` (`account_fleet.effective_pin`): `P/` kept when `P` names something in the pool, else dropped. */
export function effectivePin(pin, pool, fleet) {
  return pinReading(pin, pool, fleet).pin;
}

/**
 * Whether `pin` names `bundle` in `pool` (`account_fleet.pin_names_bundle`, `pool` the bundle alone when omitted): read through
 * `pinMatchingBundles`, so a prefix is obeyed. Identity alone, with no prefix test, is `pinMatchesIdentity`.
 */
export function pinNamesBundle(pin, bundle, fleet, pool = [bundle]) {
  if (!bundle || typeof bundle !== "object") return false;
  return pinMatchingBundles(pin, pool, fleet).some((b) => b === bundle || (bundle.id && b.id === bundle.id));
}

/** The pin text a task holds: what the user typed (`constraint_raw_model`), else the resolved name. */
const pinText = (task) => task.constraint_raw_model || task.constraint_model || null;

/**
 * Ids of the bundles the task's named model or bundle names over `pinPool` (`candidate_eval.pin_matched_ids`). A named bundle
 * with no named model names that bundle only.
 */
export function pinMatchedIds(task, ctx) {
  const cb = task.constraint_bundle;
  const pool = pinPool(ctx, cb);
  if (cb && !task.constraint_raw_model) return new Set(pool.map((b) => b.id));
  const pin = pinText(task);
  if (!pin) return new Set();
  return new Set(pinMatchingBundles(pin, pool, ctx.fleet).map((b) => b.id));
}

/** The ids the task names in `ctx`, computed once per ranking (`rank` keeps them on the context). */
const matchedIdsOf = (task, ctx) => ctx._pin_matched_ids || pinMatchedIds(task, ctx);

/** Does the task's named model (or bundle id) name this bundle (`candidate_eval.model_pin_matches`)? */
export function modelPinMatches(task, bundle, ctx) {
  if (!(task.constraint_model || task.constraint_bundle)) return false;
  return matchedIdsOf(task, ctx).has((bundle || {}).id);
}

/** The user named this bundle, or its model and effort: it keeps that effort (`candidate_eval.exact_pin`). */
export function exactPin(task, bundle, ctx) {
  const bid = (bundle || {}).id;
  if (bid && [task.pinned_bundle, task.constraint_bundle].includes(bid)) return true;
  if (bid && !task.constraint_bundle && pinText(task) === bid) return true;
  return Boolean(task.constraint_effort) && modelPinMatches(task, bundle, ctx);
}

export const bundleNamed = (task, bundle, ctx) => exactPin(task, bundle, ctx) || modelPinMatches(task, bundle, ctx);

/** The spelling a bundle advertises (`account_fleet.advertised_model`): its launch id, else its model, without `:effort`. */
export const advertisedModel = (bundle) => splitEffortSuffix(String((bundle || {}).launch_model || (bundle || {}).model || "")).name;

/** `model:effort` and `model-effort` launch ids run at that level only. */
export function hasFixedEffort(bundle, fleet) {
  if ((bundle || {}).effort_fixed) return true;
  const launchId = String((bundle || {}).launch_model || (bundle || {}).model || "");
  return splitEffortSuffix(launchId).effort !== null && splitEffortSuffix(launchId).effort !== undefined || nameFixesEffort(launchId, fleet.models, fleet.aliases);
}

// ---------------------------------------------------------------------------- the effort rows a model offers

/**
 * The launch table of a provider (`dispatch_efforts`), or null for a provider the table does not describe (a gateway), as
 * `account_fleet.dispatch_table` reads it: the provider's own name, then a numbered account's main family (`claude-2` -> `claude`).
 * `antigravity` has no row of its own: only the launch provider `antigravity-resilient` does.
 */
export function dispatchTable(provider, fleet) {
  const name = String(provider || "").trim();
  const tables = fleet.dispatch_efforts || {};
  for (const candidate of [name, name.replace(/[-_][0-9]+$/, "")]) {
    if (candidate && tables[candidate] && typeof tables[candidate] === "object") return tables[candidate];
  }
  return null;
}

/**
 * Names a table may hold this model under (`account_fleet.lookup_names`): its resolved key, then its raw spellings. A family
 * guess never answers for the flagship it folded to; a name with no row on its provider never borrows the bare name's row.
 */
export function lookupNames(model, fleet) {
  const raw = splitEffortSuffix(String(model || "")).name;
  const resolved = resolveListed(String(model || ""), fleet.models, fleet.aliases, fleet.families, fleet.providerNames);
  if (PROVIDER_NAME_STATUSES.includes(resolved.source)) return [...new Set([`${resolved.provider}/${resolved.bare}`.toLowerCase(), raw].filter(Boolean))];
  const names = [raw, modelLeaf(model)];
  if (DIRECT_SOURCES.includes(resolved.source)) names.unshift(resolved.key);
  return [...new Set(names.filter(Boolean))];
}

/** Efforts the launch contract offers this bundle's model: null when the provider has no table at all (a gateway). */
export function dispatchAllowedEfforts(bundle, fleet, model = null) {
  const table = dispatchTable((bundle || {}).provider || (bundle || {}).account, fleet);
  if (table === null) return null;
  const raw = (bundle || {}).model;
  for (const name of raw ? lookupNames(raw, fleet) : [model]) if (table[name]) return [...table[name]];
  const own = (bundle || {}).efforts;
  return Array.isArray(own) ? [...own] : [];
}

/**
 * Rows for the effort the user's pin names on a model the pool has no row at that level for, so the score decides among
 * them exactly as it does among written rows. Each row is the model's own carrier with a distinct id.
 */
export function namedEffortBundles(task, ctx) {
  const effort = task.constraint_effort;
  if (!effort || task.constraint_bundle) return {};
  const fleet = ctx.fleet;
  const groups = new Map();
  // The named bundles over the pool before any filter; a bundle its `when` keeps out carries no level (it does not compete).
  const pin = pinText(task);
  const full = pinPool({ ...ctx, pin_source: ctx.bundles });
  for (const bundle of pin ? pinMatchingBundles(pin, full, fleet) : full) {
    const model = rowKeyOf(bundle.model, fleet);
    // One group per model and account; a name with no row groups by its advertised spelling (`candidate_eval.named_effort_bundles`).
    const group = fleet.models[model] ? model : advertisedModel(bundle).toLowerCase() || model;
    const key = JSON.stringify([bundle.account, bundle.harness || null, group, model]);
    if (!groups.has(key)) groups.set(key, { model, rows: [] });
    groups.get(key).rows.push(bundle);
  }
  const found = {};
  for (const { model, rows } of groups.values()) {
    const written = new Set(rows.map((r) => String(scoringEffort(r, modelInfo(fleet, r.model)) || "").toLowerCase()));
    const enabled = rows.filter((r) => (!r.disabled || r.disabled_by_default) && !r.discovery_unavailable && !hasFixedEffort(r, fleet));
    // No enabled carrier: the level is still cut from the named row, which then answers with its own reason.
    const carriers = enabled.length > 0 ? enabled : rows.filter((r) => !hasFixedEffort(r, fleet));
    // Each level goes to the first row that offers it, so the answer does not depend on the order of the rows.
    for (const carrier of carriers) {
      // A carrier's own list decides what it may run at; only a carrier without one asks the launch table.
      const own = Array.isArray(carrier.offered_efforts) ? carrier.offered_efforts : null;
      const allowed = own || dispatchAllowedEfforts(carrier, fleet, model);
      const levels = (allowed !== null ? !allowed.includes(effort) : !task.constraint_model) ? [] : [effort];
      for (const level of levels) {
        if (written.has(level)) continue;
        written.add(level);
        const rowId = `${carrier.id}@${level}`;
        found[rowId] = { ...carrier, id: rowId, effort: level, pin_carrier: carrier.id };
      }
    }
  }
  return found;
}

// ---------------------------------------------------------------------------- the bundle's `when` rule

/** Which part of a bundle's `when` this task fails, or null when the bundle applies. */
export function whenFailure(bundle, task) {
  const rule = bundle && bundle.when;
  if (!rule || typeof rule !== "object") return null;
  const pinned = task.pinned_bundle || task.constraint_bundle;
  if (pinned && bundle.id && (pinned === bundle.id || pinned === bundle.source_id)) return null;
  if ("max_primary_level" in rule) {
    const depth = task.profile && task.profile.primary_level;
    if (!isNum(depth) || depth > Number(rule.max_primary_level)) {
      return `its when rule allows primary level up to ${rule.max_primary_level}, the task has ${depth}`;
    }
  }
  if ("min_difficulty" in rule) {
    const order = ["routine", "hard", "coupled", "frontier"];
    const diff = task.difficulty;
    const req = rule.min_difficulty;
    if (order.includes(diff) && order.includes(req) && order.indexOf(diff) < order.indexOf(req)) {
      return `its when rule asks for difficulty ${req} or above, the task is ${diff}`;
    }
  }
  return null;
}

/** The cooldown a host-reported launch failure keeps on an account or one of its models. */
export function coolingReason(bundle, launchFailures, now) {
  if (!launchFailures || typeof launchFailures !== "object") return null;
  const entries = launchFailures.entries && typeof launchFailures.entries === "object" ? launchFailures.entries : launchFailures;
  const account = bundle.account || bundle.provider;
  if (!account) return null;
  for (const k of [String(account), bundle.model ? `${account}/${bundle.model}` : null].filter(Boolean)) {
    const entry = entries[k];
    if (!entry || typeof entry !== "object") continue;
    const until = entry.until ? Date.parse(String(entry.until)) : NaN;
    if (Number.isFinite(until) && until <= now) continue;
    const left = Number.isFinite(until) ? Math.max(1, Math.round((until - now) / 60000)) : 15;
    const scope = k === String(account) ? "account" : "model";
    return `host refused to create a worker on this ${scope} (${entry.failure_class || "unknown"}); cooling down ${left} more min, then reroute`;
  }
  return null;
}

// ---------------------------------------------------------------------------- the worker a related task continues

export const workerHistoricalTokens = (worker) => {
  if (!worker || typeof worker !== "object") return 0;
  return Math.max(Number(worker.historical_context_tokens || 0), Number(worker.compacted_tokens || 0) + Number(worker.context_tokens || 0));
};
export const rotationThreshold = (policy) => {
  const raw = policy.rotate_after_carried_tokens;
  if (!isNum(raw) || raw <= 0) throw new Error(`scoring.rotate_after_carried_tokens must be a positive number, got ${raw}`);
  return Math.trunc(raw);
};
export const workerWorn = (worker, policy) => {
  const limit = rotationThreshold(policy);
  return worker && typeof worker === "object" ? workerHistoricalTokens(worker) >= limit : false;
};

// ---------------------------------------------------------------------------- evaluate_bundle

const BUNDLE_FIELDS = ["provider", "harness", "account", "model", "effort", "modeId", "launch_model", "draws", "pin_carrier"];

/** One bundle against one task: `{ id, bundle, excluded, notes, components, score, ... }` (the allocator's candidate row). */
/**
 * Why a window's full renewed capacity cannot cover the work (`work_hours`, default: the full post-reset demand) plus the window's
 * safety margin, as `{ text, need_pct, full, margin_pct }`; null when it fits, or when there is no unit rate or no work to renew into.
 */
function renewalCapacityRefusal(wid, wspec, state, spec, policy, now, unit, contextBurn, econHours, econChainHours, coupling, workHours = null) {
  if (unit === null || unit === undefined || (workHours !== null && workHours <= 0)) return null;
  const full = state.full ?? 100.0;
  let text;
  let needPct;
  let marginPct;
  if (state.short) {
    const wLen = Number(wspec.hours || 0) || econHours;
    const hoursNeeded = workHours === null ? econHours : workHours;
    needPct = Math.min(hoursNeeded, wLen) * unit * contextBurn;
    marginPct = shortWindowLimits(spec, wid, policy, now)[2];
    text = `${wid} full capacity (${Math.round(full)}%) is short of the ~${needPct.toFixed(1)}% the work needs plus ${marginPct}% margin`;
  } else {
    const wLen = wspec.hours;
    if (wLen === undefined || wLen === null) return null;
    const reqHours = coupling === "high" ? econChainHours : econHours;
    const hoursNeeded = workHours === null ? reqHours : workHours;
    needPct = Math.min(hoursNeeded, Number(wLen)) * unit * contextBurn;
    marginPct = policy.safety_margin_pct;
    text = `${wid} full capacity (${Math.round(full)}%) is short of the ~${needPct.toFixed(1)}% the work needs per period plus ${marginPct}% margin`;
  }
  if (full - needPct >= marginPct) return null;
  return { text, need_pct: needPct, full, margin_pct: marginPct };
}

/** Hours of the work before a renewed window's next reset, counted from the renewal (a pool weights its members by their share). */
function renewedHorizon(renewed, reqHours, amount = null) {
  const at = Number(renewed.deferred_hours);
  return hoursBefore(renewed, (s) => Math.min(Number(reqHours), Math.max(0.0, Number(s.reset_hours) - at)), amount);
}

/** For a pool, which members the wait renews (by position): its next partial refill; "" for one account. */
function refillNote(renewed) {
  if (!renewed.members || renewed.members.length === 0) return "";
  const back = renewed.members.filter((m) => m.deferred_hours === renewed.deferred_hours).map((m) => String(m.position));
  return `; the pool's next partial refill (member ${back.join(", ")} of ${renewed.members.length} renews)`;
}

/** The one warning a route the user named launches with past the full-capacity rule, in the rule's own numbers. */
function fullCapacityWarning(account, model, shortfalls) {
  const parts = Object.entries(shortfalls)
    .map(([wid, s]) => `about ${Math.round(s.need_pct)}% of ${wid}'s full capacity`)
    .join(", ");
  return `${account}/${model}: the work is estimated at ${parts}, so it may stop at the limit before it finishes; launched because the user named it`;
}

export function evaluateBundle(bundle, task, ctx) {
  const { policy, fleet } = ctx;
  const spec = fleet.accounts[bundle.account];
  const model = canonicalOf(bundle.model, fleet);
  const info = modelInfo(fleet, bundle.model);
  const kind = task.kind;
  const baseHours = task.hours;
  const baseChainHours = task.chain_hours;
  const result = {
    id: bundle.id,
    bundle: Object.fromEntries(BUNDLE_FIELDS.filter((k) => bundle[k] !== undefined && bundle[k] !== null).map((k) => [k, bundle[k]])),
    excluded: [],
    notes: [],
    components: {},
    score: null,
  };
  const five = ctx.five_axis;
  const now = ctx.now;
  // Economy pool mode: a window's price must not depend on the current task's flags. The pool is what an account can run at
  // all: it keeps the account-level exclusions and drops the ones that belong to the task.
  const pool = Boolean(task._economy_pool);
  const exclude = (reason) => result.excluded.push(reason);
  const taskExclude = (reason) => {
    if (!pool) result.excluded.push(reason);
  };
  // Two kinds of exclusion a held session is judged by (`heldRouteBlock`), beside a wait: the gates of the task at hand, and
  // what stops a launch on the account now (its state, a cooldown, its quota windows, the subscription's end).
  const taskGates = [];
  const launchHolds = [];
  const gate = (reason) => {
    taskExclude(reason);
    if (!pool) taskGates.push(reason);
  };
  const hold = (reason) => {
    exclude(reason);
    launchHolds.push(reason);
  };
  // Missing data keeps a row out of automatic routing and stops no launch.
  const dataOuts = new Set();
  const dataOut = (reason) => {
    exclude(reason);
    dataOuts.add(reason);
  };
  const shortExclude = (reason) => {
    if (pool) return;
    result.excluded.push(reason);
    (result._five_short_reasons ||= []).push(reason);
  };

  // What the user named, over the pool before any filter (`pinMatchedIds`); none in the economy pool.
  const pinHit = !pool && (task.constraint_model || task.constraint_bundle) ? matchedIdsOf(task, ctx).has(bundle.id) : false;
  const exactHit =
    [task.pinned_bundle, task.constraint_bundle].includes(bundle.id) ||
    (!task.constraint_bundle && pinText(task) === bundle.id) ||
    (Boolean(task.constraint_effort) && pinHit);
  // Off by default (superseded in public data) is not the user's checkbox: naming the model still reaches it.
  if (bundle.disabled && !(bundle.disabled_by_default && (exactHit || pinHit))) exclude("unchecked in model management");
  if (Array.isArray(bundle.disabled_efforts) && bundle.disabled_efforts.includes(String(bundle.effort || "").toLowerCase())) {
    exclude("unchecked in model management");
  }
  if (bundle.discovery_unavailable) exclude(typeof bundle.discovery_unavailable === "string" ? bundle.discovery_unavailable : "model not detected by discovery for 7+ days");
  if (ctx.unavailable.has(bundle.id) || (bundle.source_id && ctx.unavailable.has(bundle.source_id))) exclude(MARKED_BY_PARENT);
  const cooling = coolingReason(bundle, ctx.launch_failures, now);
  if (cooling) hold(cooling);
  if (ctx.unhealthy.has(healthKey(bundle.model, fleet.models, fleet.aliases, fleet.families, fleet.providerNames)) || ctx.unhealthy.has(bundle.model)) exclude(MARKED_UNHEALTHY);
  if (task.min_context_tokens && Number(info.context_window || 128000) * 0.95 < task.min_context_tokens) {
    exclude(`context window ${info.context_window || 128000} outgrown by ${task.min_context_tokens} tokens`);
  }
  // The account's own state: signed out, plan lapsed, disabled or long-failing. Out by the account, never by this task.
  if (spec.state_excluded) {
    hold(spec.state_excluded);
    result.account_unavailable = true;
  }
  if (spec.prepaid_exhausted) hold(spec.prepaid_exhausted);
  // Only subscription accounts join automatic routing. A checked metered (API) bundle is a last resort: explicit selection,
  // task.metered_ok, or the plan's fallback pass when no subscription can take the work. Unknown billing stays explicit only.
  const billing = (spec.billing || "unknown") === "subscription" ? null : spec.billing || "unknown";
  if (billing && !task.metered_ok && !(billing === "metered" && task.metered_fallback)) {
    if (!pinHit && task.pinned_bundle !== bundle.id) {
      exclude(billing === "metered" ? METERED_LAST_RESORT : `${billing} billing: explicit selection only`);
    }
  }
  if (spec.verified === false) exclude("account not verified as launchable");
  if (info.advisor_only && (!(info.advisor_for || []).includes(kind) || (task.profile || {}).access === "write")) exclude("advisor only; cannot execute");
  const accountOut = result.excluded.length > 0; // out by the account, the checkbox, a hold or billing: not by this task
  if (info.excluded_when === "local_only" && task.local_only) {
    gate("the parent marked this work local-only (it must run on this machine: in-place edits, local tools, secrets or live accounts); this worker runs remotely");
  }
  // The classifier's other fact (`profile.needs_repo_files`): a runner on a computer of its own has the repository's files only
  // as files sent with the brief (`file_transfer`); without them it would get the brief alone (candidate_eval.py).
  else if (info.excluded_when === "local_only" && task.needs_repo_files && !task.file_transfer) {
    gate("the classifier judged this work needs the repository's files (its profile) and no files are sent with it: this worker runs remotely and would get the brief without the files");
  }
  if (info.excluded_when === "local_only" && task.outbound_ok === false) gate("the parent disallowed outbound work; this worker runs remotely");
  if (info.text_only && task.file_transfer) gate("this text-only runner cannot transfer or apply local files");
  if ((task.constraint_model || task.constraint_bundle) && !pinHit) taskExclude(EXPLICIT_MODEL_CONSTRAINT);
  if (task.constraint_effort && String(scoringEffort(bundle, info) || "").toLowerCase() !== task.constraint_effort) taskExclude(EXPLICIT_EFFORT_CONSTRAINT);

  // Rule B: a demanded category with no data at all, no cited usd on a metered account, or unknown image_input modality when
  // the task demands image input (needs_visual, or tool_operation 3), leaves automatic routing; naming the model still dispatches it, with the
  // data error as a warning and its cost unpriced.
  const state = info.five_axis || { missing: [...FIVE_AXES], usd_status: "missing" };
  const billed = !(spec.unmetered || spec.unlimited);
  const named0 = !pool && (pinHit || task.pinned_bundle === bundle.id);
  const imgInfo = state.image_input || { status: "missing" };
  // The task reads images when the classifier says so (needs_visual, which task intake also sets for needs_gui) or when it
  // demands tool_operation 3: a model that takes no image input cannot do either.
  const needsImageInput = (Boolean(task.needs_visual) || (task.five_axis_demand.tool_operation || 0) >= IMAGE_INPUT_LEVEL) && !pool;
  const eff = scoringEffort(bundle, info);
  const values = fiveAxisValues(state, eff);
  if (needsImageInput && imgInfo.status === "no") {
    const reason = `model does not accept image input (${imgInfo.source || "public data"})`;
    exclude(reason);
    taskGates.push(reason);
  }

  const missingTargets = (axis, level) => {
    if (level < five.demanded_level) return [];
    if (axis in LEVEL_FACETS) {
      const selected = LEVEL_FACETS[axis][level] || [];
      return selected.filter((f) => ((values[axis] || {})[f] ?? null) === null).map((f) => `${FACET_CATEGORY[f]}.${f}`);
    }
    if (values[axis] !== null && values[axis] !== undefined) return [];
    const cell = (state.categories || {})[axis] || {};
    const facets = cell && typeof cell === "object" ? cell.facets : null;
    const req = CATEGORY_FACETS[axis] || [];
    if (facets && typeof facets === "object" && req.length > 1) {
      const missF = req.filter((f) => atEffort(facets[f], eff) === null).map((f) => `${axis}.${f}`);
      if (missF.length > 0 && missF.length < req.length) return missF;
    }
    return [axis];
  };
  const blind = [];
  const missingList = [];
  if (!pool) {
    for (const [a, w] of Object.entries(task.five_axis_demand)) {
      const miss = missingTargets(a, w);
      if (miss.length > 0) {
        blind.push(a);
        missingList.push(...miss);
      }
    }
  }
  let blindMsg = null;
  if (blind.length > 0) {
    const cats = state.categories || {};
    const hasHigh = missingList.some((t) =>
      t.includes(".") ? facetAtEffort(cats, t.slice(0, t.indexOf(".")), t.slice(t.indexOf(".") + 1), "high") !== null : ((cats[t] || {}).value ?? null) !== null,
    );
    const effNote = eff && hasHigh ? ` at effort ${eff}` : "";
    blindMsg = `no trusted data for the demanded category ${blind.join(", ")} on ${model}${effNote} (missing ${missingList.join(", ")}; fill with \`agentcompass score set ${model} ${missingList[0]} <level>\` or in the tray Manual Scores panel)`;
  }
  if (blindMsg && !pool) result._five_blind_msg = blindMsg;
  const errors = [
    ...(blindMsg ? [blindMsg] : []),
    ...(billed && state.usd_status !== "ok" ? ["usd_per_hour has no cited source on a metered account"] : []),
    ...(needsImageInput && !["yes", "no"].includes(imgInfo.status) ? ["image_input modality has no cited source"] : []),
  ];
  for (const error of errors) {
    if (named0) {
      const unpriced = error.startsWith("usd_per_hour") ? " (its cost is not priced)" : "";
      result.notes.push(`data error: ${error}; dispatched because it was named${unpriced}`);
      (result.data_errors ||= []).push(error);
    } else {
      exclude(`data error: ${error} (out of automatic routing; name the model to dispatch it)`);
    }
  }
  // What the overlay applied, read at the effort this candidate is scored with (`user-scores.js` owns the text).
  const manualApplied = appliedScores(state, readingEffort(state, eff));
  if (Object.keys(manualApplied).length > 0) {
    result.notes.push(appliedNote(manualApplied, readingEffort(state, eff)));
    result.manual_scores = manualApplied;
  }
  const estimated = state.estimates || {};
  if (Object.keys(estimated).length > 0) {
    result.notes.push(`facets estimated (same-series sibling or the fit on the tier; no board of their own): ${Object.keys(estimated).sort().join(", ")}`);
    result.estimated_axes = [...new Set(Object.keys(estimated).map((n) => n.split(".")[0]))].sort();
  }
  // One basis for the time a task takes, its spend and the window it needs (`durationAt`): Time/Task at this effort.
  const [durMult, durBasis] = durationAt(info, eff);
  if (durMult === null) {
    const error = `no Time/Task for ${model} at ${eff || "its single configuration"} (Artificial Analysis, arena.ai Agent on its scale, or a same-series effort conversion)`;
    if (named0) {
      result.notes.push(`data error: ${error}; dispatched because it was named, hours are the task's own estimate`);
      (result.data_errors ||= []).push(error);
    } else {
      exclude(`data error: ${error} (out of automatic routing at this effort; name the model to dispatch it)`);
    }
  }
  const hours = durMult === null ? baseHours : baseHours * durMult;
  const chainHours = durMult === null ? baseChainHours : baseChainHours * durMult;
  result.components.duration_source = (durBasis || {}).method || "unknown";
  if (durMult !== null) {
    result.notes.push(`time at ${eff || "its single configuration"}: ${hours.toFixed(2)}h from ${(durBasis || {}).method} (${(durBasis || {}).source || "series"})`);
  }
  const expires = parseTime(spec.expires_at);
  // From here on an exclusion that is not a data error is one of the launch: the subscription's end and the quota windows.
  const beforeLaunch = result.excluded.length;
  if (expires !== null && (expires - now) / 1000 < hours * 3600) taskExclude("subscription ends before the work would finish");

  const worker = task.worker;
  const workerBundle = worker ? worker.bundle : null;
  const sameWorker = Boolean(worker) && workerBundle === bundle.id && !(task.read_only_review && worker.read_only_review === false);
  const resumes = sameWorker;
  const worn = workerWorn(worker, policy);
  let contextExtra = 0.0;
  if (resumes) {
    const carried = workerHistoricalTokens(worker);
    if (!worn) contextExtra = policy.context_burn_extra_at_250k * clamp(carried / rotationThreshold(policy), 0, 1);
  }
  const contextBurn = 1 + contextExtra;
  // `usd_per_hour` is the model's dollars per hour of its own work (a rate), so the spend is usd/h x the hours this candidate
  // takes at its effort, and the window's quota rate carries no second effort factor.
  const econHours = hours;
  const econChainHours = chainHours;
  const stepUsd = bundleTaskUsd(spec, model, econHours, info, contextBurn);
  const chainUsd = bundleTaskUsd(spec, model, econChainHours, info, contextBurn);
  let availableAt = null;
  let waitingOn = null; // the window whose reset sets availableAt
  const waits = {}; // every window that holds the candidate back
  const waitReasons = {}; // window -> why it holds the candidate back, in words
  const windowStates = {};
  const origWindowStates = {};
  let longApplicable = false; // the bundle draws at least one long reset-period window (read or not)
  let capacityUnpriced = false; // a window with no capacity on this plan: its own data error, not an unread quota
  if (spec.unlimited) result.notes.push("unlimited usage");
  // An account declared unmetered or unlimited (such as Dot) has no subscription quota window to relieve: it is first among equal
  // net scores and waits (candidate-ranking fiveAxisOrder).
  result.unmetered = Boolean(spec.unmetered || spec.unlimited);
  // The full-capacity rule does not refuse a route the user named (task.pinned_bundle): it launches past the estimate with one
  // warning in the rule's numbers. Facts (a window at its launch floor, a window at 0) still hold it as they hold any route.
  const overrideNamed = !pool && task.pinned_bundle === bundle.id;
  const pastFull = {}; // window -> the rule's estimate this named route launches past
  const fullShort = {}; // window -> the rule's estimate, refused or launched past (structured, for readers and tests)
  const excludeIfRenewalShort = (wid, wspec, st, unit, workHours = null) => {
    const refusal = renewalCapacityRefusal(wid, wspec, st, spec, policy, now, unit, contextBurn, econHours, econChainHours, task.coupling, workHours);
    if (refusal === null) return false;
    if (!fullShort[wid]) fullShort[wid] = { text: refusal.text, need_pct: refusal.need_pct, full: refusal.full, margin_pct: refusal.margin_pct };
    if (overrideNamed) {
      if (!pastFull[wid]) pastFull[wid] = refusal;
      return false;
    }
    (st.short ? shortExclude : taskExclude)(refusal.text);
    return true;
  };
  // No renewal would hold this named route's work either, so it starts now rather than wait for one.
  const launchesPastFull = (wid, wspec, st, unit) => {
    if (!overrideNamed) return false;
    excludeIfRenewalShort(wid, wspec, st, unit);
    return wid in pastFull;
  };
  const bindingWait = (hoursToWait, window) => {
    waits[window] = hoursToWait;
    if (hoursToWait >= (availableAt || 0)) {
      availableAt = hoursToWait;
      waitingOn = window;
    }
  };
  if (!spec.unmetered) {
    const acctUsage = (ctx.usage.accounts || {})[bundle.account] || {};
    const acctStale = acctUsage.status === "stale" || acctUsage.stale === true;
    const named = !pool && (pinHit || task.pinned_bundle === bundle.id);
    for (const [wid, wspec, observed0] of applicableWindows(spec, model, acctUsage, bundle, bundle.model)) {
      (result._five_axis_windows ||= []).push(wid);
      const isShort = windowIsShort(wspec, policy);
      longApplicable = longApplicable || !isShort;
      const observed = cycleObservation(wspec, observed0, acctUsage, now, true);
      const floorRefusal = windowRefusal(wid, wspec, observed, acctUsage, now);
      const belowFloor = floorRefusal !== null;
      const launchFloor = typeof wspec.launch_min_remaining_pct === "number" ? Number(wspec.launch_min_remaining_pct) : null;
      const wstate = windowState(wid, wspec, observed, spec, now, policy.short_window_hours, acctStale, null);
      const unit = unitRate(spec, wid, model, info);
      const capUsdW = capacityUsd(spec, wid);
      if (overrideNamed && wstate.stale) {
        // A stale reading is not "used up": it holds no route the user named.
        if (capUsdW !== null && unit !== null) excludeIfRenewalShort(wid, wspec, wstate, unit);
        continue;
      }
      if (capUsdW === null) {
        if (floorRefusal !== null) {
          (isShort ? shortExclude : exclude)(floorRefusal);
          continue;
        }
        if (wstate.known && wstate.remaining <= policy.safety_margin_pct) {
          exclude(`${wid} has ${Math.round(wstate.remaining)}% left, inside the ${policy.safety_margin_pct}% reserve (capacity unknown, so the need cannot be priced)`);
          continue;
        }
        const err = `${wid} capacity_unknown (quota unknown, spend unpriced)`;
        const planSuffix = spec.plan_unknown_reason ? `; plan unknown (${spec.plan_unknown_reason})` : "";
        if (named) {
          result.notes.push(`data error: ${err}; dispatched because it was named${planSuffix}`);
          (result.data_errors ||= []).push(`${err}${planSuffix}`);
        } else {
          dataOut(`data error: ${err}${planSuffix} (out of automatic routing; name the model to dispatch it)`);
        }
        capacityUnpriced = true;
        continue;
      }
      if (!wstate.known) {
        if (floorRefusal !== null) (wstate.short ? shortExclude : exclude)(floorRefusal);
        if (wstate.short) {
          if (excludeIfRenewalShort(wid, wspec, wstate, unit)) {
            // refused by the full-capacity rule
          } else if (observed) {
            const resetDt = parseTime(observed.resets_at);
            if (resetDt !== null && resetDt > now && observed.reset_time_passed !== true) {
              const wait = (resetDt - now) / HOUR_MS;
              shortExclude(`${wid} has an active reset in ${wait.toFixed(1)}h with unknown remaining percentage`);
            }
          }
        }
        continue;
      }
      origWindowStates[wid] = wstate;
      let st = wstate;
      if (st.short) {
        const wLen = Number(wspec.hours || 0) || econHours;
        const hBefore = hoursBefore(
          st,
          (s) => {
            const tau = s.reset_hours ?? wLen;
            return tau === null || tau === INF || s.unstarted ? Math.min(econHours, wLen) : Math.min(econHours, Math.max(0.0, Number(tau)));
          },
          unit === null ? null : econHours * unit * contextBurn,
        );
        const step = unit === null ? null : hBefore * unit * contextBurn;
        const [, floorPct, marginPct] = shortWindowLimits(spec, wid, policy, now);
        const effFloor = launchFloor !== null ? Math.max(floorPct, launchFloor) : floorPct;
        const empty = belowFloor || st.remaining <= effFloor;
        if (empty || (step !== null && st.remaining - step < marginPct && !launchesPastFull(wid, wspec, st, unit))) {
          const wait = st.reset_hours;
          const what = empty ? "is empty" : `has ${Math.round(st.remaining)}%, short of the ~${step.toFixed(1)}% the work needs,`;
          const full = st.full ?? 100.0;
          const renewed = pool ? null : afterReset(st, wLen, {
            holds: (r) => r.remaining > effFloor && (step === null || r.remaining - Math.min(econHours, wLen) * unit * contextBurn >= marginPct),
          });
          if (launchFloor !== null && full <= launchFloor) {
            shortExclude(floorRefusal ?? `${wid}: launch floor (${launchFloor}%) reaches full capacity (${Math.round(full)}%)`);
          } else if (excludeIfRenewalShort(wid, wspec, st, unit)) {
            // refused by the full-capacity rule
          } else if (!st.unstarted && !st.stale && 0 < wait && wait < INF && wait >= (st.natural_reset_hours ?? wait)
              && expires !== null && (expires - now) / 1000 < (wait + hours) * 3600) {
            taskExclude("subscription ends before the work would finish");
          } else if (renewed !== null) {
            bindingWait(renewed.deferred_hours, wid);
            result.notes.push(`${wid} ${what} for ${renewed.deferred_hours.toFixed(1)}h; start after its reset${refillNote(renewed)}`);
            waitReasons[wid] = result.notes[result.notes.length - 1];
            renewed.unstarted = true;
            windowStates[wid] = [wspec, renewed, capUsdW, unit];
          } else if (!pool) {
            shortExclude(floorRefusal ?? `${wid} ${what} for ${wait.toFixed(1)}h`);
          }
          continue;
        }
        if (excludeIfRenewalShort(wid, wspec, st, unit, econHours - hBefore)) continue;
        windowStates[wid] = [wspec, st, capUsdW, unit];
        continue;
      }
      if (unit === null) {
        if (floorRefusal !== null) exclude(floorRefusal);
        continue;
      }
      const wLen = wspec.hours === undefined ? null : wspec.hours;
      const reqHours = task.coupling === "high" ? econChainHours : econHours;
      const hBefore = hoursBefore(
        st,
        (s) => {
          const tau = s.reset_hours;
          return tau === null || tau === undefined || tau === INF || wLen === null ? reqHours : Math.min(reqHours, Math.max(0.0, Number(tau)));
        },
        reqHours * unit * contextBurn,
      );
      let need = hBefore * unit * contextBurn;
      const heldOnLong = belowFloor || (launchFloor !== null && st.remaining <= launchFloor) || st.remaining - need < policy.safety_margin_pct;
      if (pool && (belowFloor || (launchFloor !== null && st.remaining <= launchFloor))) {
        result._five_long_wait = true;
      } else if (!pool && heldOnLong) {
        const wait = st.reset_hours;
        const full = st.full ?? 100.0;
        const renewed = wLen !== null ? afterReset(st, Number(wLen), {
          holds: (r) => r.remaining - renewedHorizon(r, reqHours, reqHours * unit * contextBurn) * unit * contextBurn >= policy.safety_margin_pct,
        }) : null;
        if (wait === INF) {
          taskExclude(floorRefusal ?? `${wid} has ${Math.round(st.remaining)}% left; the work needs ~${need.toFixed(1)}% plus a ${policy.safety_margin_pct}% margin (starter allowance does not reset)`);
        } else if (launchFloor !== null && full <= launchFloor) {
          taskExclude(floorRefusal ?? `${wid}: launch floor (${launchFloor}%) reaches full capacity (${Math.round(full)}%)`);
        } else if (excludeIfRenewalShort(wid, wspec, st, unit)) {
          // refused by the full-capacity rule
        } else if (!belowFloor && !(launchFloor !== null && st.remaining <= launchFloor) && launchesPastFull(wid, wspec, st, unit)) {
          // launches now, past the full-capacity estimate, as the user named it
        } else if (!st.unstarted && !st.stale && 0 < wait && wait < INF && wait >= (st.natural_reset_hours ?? wait)
            && expires !== null && (expires - now) / 1000 < (wait + hours) * 3600) {
          taskExclude("subscription ends before the work would finish");
        } else if (renewed !== null) {
          waitReasons[wid] = `${wid} has ${Math.round(st.remaining)}% left; the work needs ~${need.toFixed(1)}% plus a ${policy.safety_margin_pct}% margin; it renews in ${renewed.deferred_hours.toFixed(1)}h`;
          st = renewed;
          bindingWait(renewed.deferred_hours, wid);
          result._five_long_wait = true; // a long window must renew first: no absorber of other work now
          const horizon = renewedHorizon(renewed, reqHours, reqHours * unit * contextBurn);
          need = horizon * unit * contextBurn;
          result.notes.push(`${wid} renews in ${renewed.deferred_hours.toFixed(1)}h; start then ${renewed.members && renewed.members.length > 0 ? refillNote(renewed).replace(/^; /, "") : "(assumes a full renewal)"}`);
        } else {
          taskExclude(floorRefusal ?? `${wid} has ${Math.round(st.remaining)}% left; the work needs ~${need.toFixed(1)}% plus a ${policy.safety_margin_pct}% margin and it resets in ${(st.reset_hours / 24).toFixed(1)} days`);
        }
      } else if (!pool && excludeIfRenewalShort(wid, wspec, st, unit, reqHours - hBefore)) {
        // refused by the full-capacity rule
      }
      windowStates[wid] = [wspec, st, capUsdW, unit];
      const capEv = ((spec.capacity_source || {})[wid] || {}).evidence;
      if (capEv) {
        result.notes.push(`${wid} capacity: ${capEv}`);
        (result.components.capacity_evidence ||= {})[wid] = capEv;
      }
      if (st.stale && !result.notes.includes("capacity from a stale observation")) result.notes.push("capacity from a stale observation");
      if (acctUsage.status !== "fresh" && acctUsage.fetched_at && !result.components.reading_at) {
        // Priced from the last successful reading of this reset period: labelled with its read time.
        result.components.reading_at = acctUsage.fetched_at;
        result.notes.push(`${wid}: priced from the reading taken at ${acctUsage.fetched_at} (the latest read did not succeed; it is the last good reading of this reset period)`);
      }
    }
    if (spec.capacity_unknown && !(result._five_axis_windows || []).length) {
      const err = "capacity_unknown (quota unknown, spend unpriced)";
      const planSuffix = spec.plan_unknown_reason ? `; plan unknown (${spec.plan_unknown_reason})` : "";
      if (named) {
        result.notes.push(`data error: ${err}; dispatched because it was named${planSuffix}`);
        (result.data_errors ||= []).push(`${err}${planSuffix}`);
      } else {
        dataOut(`data error: ${err}${planSuffix} (out of automatic routing; name the model to dispatch it)`);
      }
    }
    if (meteredUsdUncapped(spec)) {
      // no budget: not a window, not excluded for exhaustion, still a metered last resort
    } else if (!spec.unlimited && !accountOut && !(result.data_errors || []).length && !capacityUnpriced && !Object.values(windowStates).some(([, s]) => !s.short)) {
      // A long reset-period window or not at all for automatic routing: a candidate with no long window in its state leaves
      // automatic routing as a surfaced data error, even though its 5-hour window prices (its pace still rewards or penalises it
      // wherever it is evaluated; it does not qualify an account on its own). Three causes, three messages.
      let err;
      if (!(result._five_axis_windows || []).length || !longApplicable) err = !longApplicable ? QUOTA_NO_LONG_WINDOW : QUOTA_READING_UNAVAILABLE;
      else if (Object.keys(windowStates).length > 0) err = QUOTA_LONG_UNREAD;
      else err = QUOTA_READING_UNAVAILABLE;
      if (named) {
        result.notes.push(`data error: ${err}; dispatched because it was named`);
        (result.data_errors ||= []).push(err);
      } else {
        dataOut(`data error: ${err} (out of automatic routing; name the model to dispatch it)`);
      }
    }
    result._five_window_states = windowStates;
    result._five_window_spend = stepUsd; // the spend before display rounding
    result._five_econ_hours = econHours;
    result._five_chain_hours = econChainHours;
    result._five_context_burn = contextBurn;
    if (Object.keys(windowStates).length === 0 && result.excluded.length === 0 && !(result.data_errors || []).length) {
      result.notes.push("no current capacity observation; unknown is not exhausted");
    }
  }
  // A wait is a promise: when a window renews before the wait ends, the windows that renew with it are re-anchored to the wait's end
  // (a renewal the wait reaches past is priced from its start), and a subscription that ends before the work would finish is out.
  if (!pool && availableAt) {
    const excludeSubscriptionExpiry = () => {
      if (!result.excluded.includes("subscription ends before the work would finish")) taskExclude("subscription ends before the work would finish");
    };
    if (expires !== null && (expires - now) / 1000 < (availableAt + hours) * 3600) excludeSubscriptionExpiry();
    for (const [wid, [wspec, st, capUsdW, unit]] of Object.entries(windowStates)) {
      const wLen = wspec.hours;
      if (st.deferred_hours !== undefined && st.deferred_hours !== null) {
        if (st.deferred_hours < availableAt && wLen !== undefined && wLen !== null && wid in origWindowStates) {
          const reanchored = afterReset(origWindowStates[wid], Number(wLen), { startHours: availableAt });
          if (reanchored === null) {
            excludeSubscriptionExpiry();
          } else {
            if (st.unstarted) reanchored.unstarted = true;
            windowStates[wid] = [wspec, reanchored, capUsdW, unit];
          }
        }
        continue;
      }
      const origReset = st.reset_hours;
      if (wLen === undefined || wLen === null || origReset === undefined || origReset === null || origReset === INF) continue;
      if (origReset <= availableAt) {
        if (st.stale || st.unstarted || (st.expected_reset_at && origReset < (st.natural_reset_hours ?? origReset))) continue;
        const renewedOther = afterReset(st, Number(wLen), { startHours: availableAt });
        if (renewedOther === null) {
          excludeSubscriptionExpiry();
          continue;
        }
        if (excludeIfRenewalShort(wid, wspec, st, unit)) continue;
        if (st.short) {
          renewedOther.unstarted = true;
        } else if (unit !== null) {
          result.notes.push(`${wid} also renews before the ${availableAt.toFixed(1)}h wait ends (in ${origReset.toFixed(1)}h; priced on a full renewal)`);
        }
        windowStates[wid] = [wspec, renewedOther, capUsdW, unit];
      } else {
        if (st.short) {
          const wL = Number(wLen || 0) || econHours;
          const hBef = hoursBefore(
            st,
            (s) => (s.unstarted ? Math.min(econHours, wL) : Math.min(econHours, Math.max(0.0, s.reset_hours - availableAt))),
            unit === null ? null : econHours * unit * contextBurn,
          );
          if (excludeIfRenewalShort(wid, wspec, st, unit, econHours - hBef)) continue;
        } else if (unit !== null) {
          const reqH = task.coupling === "high" ? econChainHours : econHours;
          const hBef = hoursBefore(st, (s) => Math.min(reqH, Math.max(0.0, s.reset_hours - availableAt)), reqH * unit * contextBurn);
          if (excludeIfRenewalShort(wid, wspec, st, unit, reqH - hBef)) continue;
        }
        windowStates[wid] = [wspec, { ...st, start_offset_hours: availableAt }, capUsdW, unit];
      }
    }
  }
  launchHolds.push(...result.excluded.slice(beforeLaunch).filter((reason) => !dataOuts.has(reason)));
  if (launchHolds.length > 0) result.launch_holds = launchHolds;
  if (taskGates.length > 0) result.task_gates = taskGates;
  if (Object.keys(fullShort).length > 0) result.full_capacity_short = fullShort;
  if (Object.keys(pastFull).length > 0) {
    result.capacity_warning = fullCapacityWarning(bundle.account, model, pastFull);
    result.notes.push(result.capacity_warning);
  }
  result.capacity = null; // the economy sets the priced window (applyFiveAxisEconomy)
  result.expected_hours = pyRound(hours, 2);
  result.duration_hours = pyRound(hours, 4);
  if (durMult !== null) result.components.duration_multiplier = pyRound(durMult, 4);
  result.expected_pct = result.chain_pct = null;
  result.expected_usd = billing === "unknown" ? null : pyRound(stepUsd, 2);
  result.chain_usd = billing === "unknown" ? null : pyRound(chainUsd, 2);
  result.available_in_hours = availableAt;
  result.waiting_on = availableAt ? waitingOn : null;
  if (Object.keys(waits).length > 0) result.waits = waits; // what a named route reaches past (its waits)
  if (Object.keys(waitReasons).length > 0) result.wait_reasons = waitReasons; // each wait in words
  let action = "start";
  if (worker) action = worn ? "rotate" : resumes ? "resume" : "switch";
  result.action = action;
  // Quality is the continuous fit of the category scores at this effort to the demand, and nothing else (the effort's extra
  // burn is priced in its usd and its gain in the categories' effort shift). The economy decides.
  const [fit, axisRows] = fiveAxisFit(values, task.five_axis_demand, task.five_axis_targets);
  // The candidate's four category scores at this effort: what the radar and the explanation show (`aesthetics` and
  // `tool_operation`: the weaker of their facets that have a value).
  const shown = {};
  for (const a of FIVE_AXES) {
    if (a in LEVEL_FACETS) {
      const present = Object.values(values[a] || {}).filter((z) => z !== null && z !== undefined);
      shown[a] = present.length > 0 ? Math.min(...present) : null;
    } else {
      shown[a] = values[a];
    }
  }
  for (const [a, v] of Object.entries(shown)) result.components[a] = v === null || v === undefined ? null : pyRound(v, 4);
  for (const [a, v] of Object.entries(fiveAxisShares(values, ctx.targets))) result.components[`share_${a}`] = v;
  const rows = Object.values(axisRows);
  result.components.five_axis_level = pyRound(fiveAxisLevel(axisRows), 4);
  result.components.five_axis_shortfall = pyRound(sumOf(rows, (r) => r.demand * r.shortfall) / Math.max(1, sumOf(rows, (r) => r.demand)), 4);
  result.five_axis_demand = task.five_axis_demand;
  result.five_axis_fit = axisRows;
  const headroom = fiveAxisHeadroom(axisRows, ctx.targets);
  if (Object.keys(headroom).length > 0) result.five_axis_headroom = headroom; // level-3 credit above the anchor
  const usdRate = spec.unlimited || spec.unmetered || billing === "unknown" ? 0.0 : modelUsdPerHour(model, info); // dollars per hour of this candidate's own work
  result.five_axis_price = { usd_per_hour: pyRound(usdRate, 4) };
  Object.assign(result.components, { fit: pyRound(fit, 3), continuity: 0.0 });
  if (action === "resume" && ["medium", "high"].includes(task.coupling)) {
    // a related task continues its worker: one demand level's worth
    result.components.continuity = task.five_axis_continuity;
  }
  return result;
}
