// Vendored from akiiwa-games/magpie-agentcompass-router src/allocator.js at 123e529dc62c220c8ff7d9ab974fec02792bb651 (MIT), itself ported from AgentCompass.
// Only the import paths differ from the source; regenerate with scripts/vendor_engine.mjs rather than edit.
/**
 * AgentCompass allocator for the Magpie gateway: the port of `allocator.py` (`plan`) onto a gateway's inputs.
 *
 * The scoring is AgentCompass's and lives in its own modules, each the port of the file of the same name upstream:
 *
 *   axis-scores.js        category scores, panel targets, fit (`fit = sum_a w_a (min(z_a, c_a) - t1_a) / sum_a w_a`)
 *   task-intake.js        the task: route kind, modality needs, pins, hours, chain
 *   candidate-eval.js     one bundle against one task: gates, rule B data errors, window feasibility
 *   quota-economy.js      the price of the quota a candidate spends (quota economy v3.1)
 *   candidate-ranking.js  net score N = fit + continuity - cost, and the order
 *   fleet.js              what the gateway has (pool entries, quota accounts) in the shapes above
 *
 * This file is the glue: it turns a profile and a host's options into a task, a pool and a fleet, ranks them, and says why a
 * route is blocked. Nothing here reads a task's text and nothing here scores.
 *
 * Pure ES2022 module with zero external dependencies so it runs in both Bun (`magpie.hooks` and `/v1/systemone` Decision
 * Provider) and Magpie's in-process `moejs` (`magpie.middleware`).
 */

import {
  CATALOG_NAME_WARNING,
  MODELS,
  MODEL_ALIASES,
  ROUTES,
  SCORING_POLICY,
  canonicalModel,
  catalogNameWarning,
  healthKey,
  logWarning,
  nameFixesEffort,
  providerNamesOf,
  resolveModel,
  safeName,
  modelPinProblem,
  pinGiven,
  pyStrip,
  splitEffortSuffix,
  pyRound,
} from "./catalog.mjs";
import { WORK_KINDS, unroutedDecision } from "./profiler.mjs";
import { FIVE_AXES } from "./axis-scores.mjs";
import { EFFORTS } from "./user-scores.mjs";
import { listQuotaAccounts, normalizeQuotaSnapshot } from "./quota.mjs";
import { InvalidCallerProfile, normalizeTask } from "./task-intake.mjs";
import { candidateForBundle, compareOrder, rank } from "./candidate-ranking.mjs";
import {
  EXPLICIT_EFFORT_CONSTRAINT,
  EXPLICIT_MODEL_CONSTRAINT,
  MARKED_UNHEALTHY,
  METERED_LAST_RESORT,
  canonicalOf,
  dispatchAllowedEfforts,
  pinMatchingBundles,
  pinPool,
  rowKeyOf,
  pinMatchesIdentity,
  whenFailure,
} from "./candidate-eval.mjs";
import { GATEWAY_ACCOUNT, attachDisabledEfforts, buildFleet, effortRows, entryModel, expandBundles, withoutUnconstrainingTag } from "./fleet.mjs";

const EFFORT_NOT_PINNED = EXPLICIT_EFFORT_CONSTRAINT;
export { MARKED_UNHEALTHY, EXPLICIT_MODEL_CONSTRAINT };

const lc = (v) => String(v).trim().toLowerCase();

/**
 * The fleet a call ranks over: the catalogue's scored models (or the host's own `catalog.models`), with the operator's manual
 * scores laid over them, and the host's quota accounts.
 */
export function fleetFor(options = {}, nowMs = Date.now()) {
  const catalog = options.catalog || {};
  const policy = catalog.policy || SCORING_POLICY;
  const normalized = options.quotas
    ? Array.isArray(options.quotas._normalized)
      ? options.quotas
      : { _normalized: normalizeQuotaSnapshot(options.quotas, nowMs, policy) }
    : null;
  const built = buildFleet({
    entries: normalized ? normalized._normalized : null,
    nowMs,
    policy,
    models: catalog.models || null,
    aliases: catalog.aliases || MODEL_ALIASES,
    userScores: options.userScores || null,
    providerNames: providerNamesOf(catalog),
  });
  return { ...built, policy, normalized };
}

/** The default pool: every model of the catalogue that is not off by default (naming one still reaches it). */
export function defaultPool(fleet, pinnedKey) {
  return Object.keys(fleet.models).filter((m) => !(fleet.models[m] || {}).disabled_by_default || m === pinnedKey);
}

const KNOWN_EFFORT_SUFFIXES = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra", "default"];

function splitPinModelAndEffort(normConstraint) {
  const colonIdx = normConstraint.lastIndexOf(":");
  if (colonIdx > 0) {
    const suffix = pyStrip(normConstraint.slice(colonIdx + 1)).toLowerCase();
    if (KNOWN_EFFORT_SUFFIXES.includes(suffix)) {
      return { modelPart: pyStrip(normConstraint.slice(0, colonIdx)), effortPart: suffix };
    }
  }
  const { effort } = resolveModel(normConstraint);
  return { modelPart: normConstraint, effortPart: KNOWN_EFFORT_SUFFIXES.includes(effort) ? effort : null };
}

/** The first pin value given (`pinGiven`: `0`, `false` or a blank string is given, and refused as malformed), else `undefined`. */
const firstGiven = (...vals) => vals.find(pinGiven);

/** The pins of a host's options and a task wrapper, as the allocator's raw task fields. */
function pinsOf(options, taskOpts) {
  const pick = (...vals) => firstGiven(...vals) ?? null;
  const c = (taskOpts && taskOpts.constraints) || {};
  const oc = options.constraints || {};
  return {
    bundle: pick(options.pinnedBundle, options.pinned_bundle, taskOpts?.pinned_bundle),
    // A bundle the host's options pin is the only one that runs; a task's own `pinned_bundle` is the plan's preference.
    constraintBundle: pick(options.constraintBundle, options.constraint_bundle, options.pinnedBundle, options.pinned_bundle, taskOpts?.constraint_bundle, c.bundle, oc.bundle),
    model: pick(options.constraintModel, options.constraint_model, options.pinnedModel, options.pinned_model, taskOpts?.constraint_model, c.model, oc.model),
    effort: pick(options.constraintEffort, options.constraint_effort, options.pinnedEffort, options.pinned_effort, taskOpts?.constraint_effort, c.effort, oc.effort),
  };
}

/** What a gateway request is, as the allocator's raw task: the profile, the pins, the hours and the chain it continues. */
function rawTaskOf(profileInput, options, nowMs) {
  const wrapped = profileInput && typeof profileInput === "object" && profileInput.profile && typeof profileInput.profile === "object" ? profileInput : null;
  const profile = wrapped ? wrapped.profile : profileInput && typeof profileInput === "object" && "primary_level" in profileInput ? profileInput : null;
  if (!profile) return null;
  const pins = pinsOf(options, wrapped);
  const needs = { ...(wrapped && wrapped.needs && typeof wrapped.needs === "object" ? wrapped.needs : {}) };
  if (typeof options.local_only === "boolean") needs.local_only = options.local_only;
  const raw = { ...(wrapped || {}), profile };
  raw.needs = needs;
  raw.constraints = {
    ...((wrapped && wrapped.constraints) || {}),
    ...(pinGiven(pins.constraintBundle) ? { bundle: pins.constraintBundle } : {}),
    ...(pinGiven(pins.model) ? { model: pins.model } : {}),
    ...(pins.effort ? { effort: pins.effort } : {}),
  };
  if (pinGiven(pins.bundle)) raw.pinned_bundle = pins.bundle;
  if (options.hours !== undefined && options.hours !== null) raw.expected_hours = Number(options.hours);
  if (options.meteredOk !== undefined) raw.metered_ok = Boolean(options.meteredOk);
  const continuity =
    options.continuity ||
    (options.previousModel ? { previousModel: options.previousModel, previousEffort: options.previousEffort, coupling: options.coupling } : null);
  return { raw, continuity, nowMs };
}

/**
 * The bundle a held session runs on: the one of the pool at its model and effort. A related task continues its worker (one demand
 * level of continuity, `coupling` medium or high); with no coupling given the held worker counts as a medium-coupled chain.
 */
function workerOf(continuity, bundles, fleet) {
  if (!continuity || !continuity.previousModel) return null;
  const effort = continuity.previousEffort ? lc(continuity.previousEffort) : null;
  // The held model names the bundles of its row as each reads names, as a named model does (`pinMatchingBundles`).
  const rows = pinMatchingBundles(continuity.previousModel, Object.values(bundles), fleet);
  const row = rows.find((b) => effort && lc(b.effort || "") === effort) || (effort ? null : rows[0]);
  return row ? { bundle: row.id } : null;
}

/** Why what the user named cannot run, one line per row; `[]` when the task names nothing (`allocator.named_pin_block`). */
function namedPinBlock(task, candidates) {
  if (!(task.constraint_model || task.constraint_bundle || task.constraint_effort || task.pinned_bundle)) return [];
  const offPin = (why) => why === EXPLICIT_MODEL_CONSTRAINT || why === EXPLICIT_EFFORT_CONSTRAINT;
  const matched = task.pinned_bundle ? candidateForBundle(candidates, task.pinned_bundle) : null;
  const rows = task.pinned_bundle ? (matched ? [matched] : []) : candidates.filter((c) => !c.excluded.some(offPin));
  const raw = task.constraint_raw_model;
  const spelled = raw ? splitEffortSuffix(raw) : { name: task.constraint_model, effort: null };
  const effort = task.constraint_effort;
  const inName = effort && !spelled.effort && spelled.name && spelled.name.toLowerCase().endsWith(`-${effort}`);
  const named = task.pinned_bundle || (raw ? null : task.constraint_bundle) || [spelled.name, inName ? null : effort].filter(Boolean).join(":");
  if (rows.length === 0) return [`${named}: no configured bundle offers it`];
  return rows.filter((c) => c.excluded.length > 0).map((c) => `${named} via ${c.id}: ${c.excluded.join("; ")}`);
}

/** The row keys of the model the task names, or `null` when it names no model (`allocator.named_model_keys`). */
function namedModelKeys(task, candidates, ctx) {
  let keys = null;
  const narrow = (bundles) => {
    const found = new Set(bundles.map((b) => rowKeyOf(b.model, ctx.fleet)));
    keys = keys === null ? found : new Set([...keys].filter((k) => found.has(k)));
  };
  for (const id of [task.pinned_bundle, task.constraint_bundle]) {
    if (!id) continue;
    const c = candidateForBundle(candidates, id);
    narrow(c ? [c.bundle] : []);
  }
  const pin = task.constraint_raw_model || task.constraint_model;
  if (pin) narrow(pinMatchingBundles(pin, pinPool(ctx), ctx.fleet));
  return keys;
}

/**
 * Expand the pool into bundles and rank them for the given task profile (`allocator.plan`): `{ task, pin, selected, ranking,
 * allCandidates, accounts, system }`. `ranking` holds the eligible candidates in order; `selected` is the named bundle when the
 * request pinned one, else the first that can start now.
 */
export function rankCandidates(profileInput, options = {}) {
  const nowMs = Number.isFinite(options.now) ? Number(options.now) : Date.now();
  const given = rawTaskOf(profileInput, options, nowMs);
  if (!given) return { task: null, selected: null, ranking: [], allCandidates: [] };
  const { fleet, usage, entries, policy, normalized } = fleetFor(options, nowMs);
  const pins = pinsOf(options, profileInput && profileInput.profile ? profileInput : null);
  // A malformed name is refused by `normalizeTask` below: nothing reads it before that (`modelPinProblem` never throws).
  const pinnedKey = pinGiven(pins.model) && modelPinProblem(pins.model) === null ? canonicalModel(splitPinModelAndEffort(pyStrip(pins.model)).modelPart, fleet.aliases, fleet.models, fleet.families, [], fleet.providerNames) : null;
  const list = Array.isArray(options.candidateModels) && options.candidateModels.length > 0 ? options.candidateModels : defaultPool(fleet, pinnedKey);
  // Every bundle the pool offers, before any filter: a named model is read (`namedPin`) and matched (`pinPool`) over all of them,
  // and over the rows the host offers elsewhere (`pinOnlyModels`: in `onProvider`, the other presets' rows of `candidateModels`),
  // which never compete here: a prefix that names only those is obeyed and refused here, never dropped and served by this pool.
  const all = expandBundles(list, fleet, entries);
  const elsewhere = pinOnlyBundles(options.pinOnlyModels, fleet, entries);
  const pinSource = { ...elsewhere, ...all };
  let task;
  try {
    task = normalizeTask(given.raw, { policy, routes: ROUTES, models: fleet.models, aliases: fleet.aliases, providerNames: fleet.providerNames, pinPool: Object.values(pinSource), fleet });
  } catch (err) {
    if (!err.code) err.code = "invalid_caller_profile";
    throw err;
  }
  task.min_context_tokens = Number(options.minContextTokens || 0);
  const taskOpts = profileInput && profileInput.profile ? profileInput : null;
  const unhealthy = new Set();
  for (const m of options.unhealthyModels || []) {
    const key = healthKey(m, fleet.models, fleet.aliases, fleet.families, fleet.providerNames);
    if (key) unhealthy.add(key);
    if (m) unhealthy.add(m);
  }
  const ctx = {
    policy,
    fleet,
    usage,
    now: nowMs,
    unavailable: new Set(options.unavailable || taskOpts?.unavailable || []),
    unhealthy,
    launch_failures: options.launchFailures || options.launch_failures || taskOpts?.launch_failures || null,
    bundles: {},
  };
  // A named model is matched over every bundle the pool offers, those a `when` keeps out included (`pinPool`).
  ctx.pin_source = pinSource;
  // Rows their `when` keeps out never compete, but a blocked route still says why.
  const outOfScope = [];
  for (const [id, b] of Object.entries(all)) {
    // `held`: a route already running is judged by its own quota and gates, never dropped unread by a `when` of the pool.
    const failure = options.held ? null : whenFailure(b, task);
    if (failure === null) ctx.bundles[id] = b;
    else outOfScope.push({ bundle: b, failure });
  }
  const worker = workerOf(given.continuity, ctx.bundles, fleet);
  if (worker) {
    task.worker = worker;
    if (task.coupling === "low") task.coupling = (given.continuity && given.continuity.coupling) || "medium";
  }
  let result = rank(task, ctx);
  // Metered last resort: only when no subscription bundle is eligible, re-rank with checked metered bundles admitted.
  if (result.eligible.length === 0 && result.candidates.some((c) => c.excluded.length > 0 && c.excluded.every((r) => r === METERED_LAST_RESORT))) {
    task.metered_fallback = true;
    ctx.bundles = Object.fromEntries(Object.entries(ctx.bundles).filter(([id]) => id in all));
    result = rank(task, ctx);
  }
  const { candidates, eligible, system } = result;
  // A row answers to the model and effort it runs, as the callers of a ranking read them.
  const decorate = (c) => {
    c.model = c.bundle.model;
    c.effort = c.bundle.effort;
    c.provider = c.bundle.provider;
    c.account = c.bundle.account;
    c.canonicalModel = canonicalOf(c.bundle.model, fleet);
  };
  candidates.forEach(decorate);
  // A gateway cannot wait for a window to renew, and a candidate that can start only after its reset is a wait, not an exclusion:
  // it starts now only when `can_wait_hours` allows the wait. Within it, candidates compete by the order. When nothing eligible can
  // start within it, the plan defers to the candidate that can start soonest (equal waits broken by the order), never to a higher
  // score days away and never to another model when one was named; the caller asks again once that window resets.
  const canWait = task.can_wait_hours;
  const ranking = eligible.filter((c) => (c.available_in_hours || 0) <= canWait);
  const pool = ranking.length > 0 ? ranking : [...eligible].sort((a, b) => pyRound(a.available_in_hours || 0, 4) - pyRound(b.available_in_hours || 0, 4) || compareOrder(a, b));
  for (const c of candidates) c.eligible = c.excluded.length === 0;
  const pinnedCand = task.pinned_bundle ? candidateForBundle(pool, task.pinned_bundle) : null;
  const top = pinnedCand || pool[0] || null;
  // A choice that starts only after a reset says which one and how long, inside `can_wait_hours` or past it.
  const waitFor = top?.available_in_hours
    ? { bundle: top.id, account: top.bundle.account, window: top.waiting_on ?? null, hours: advisedHours(top.available_in_hours) }
    : null;
  // A `pinned_bundle` that scores below a candidate that can start within the allowed wait.
  const better = ranking[0];
  const betterIfWaiting =
    better && better !== top && better.available_in_hours && better.score > top.score
      ? { bundle: better.id, hours: pyRound(better.available_in_hours, 1), score_gain: pyRound(better.score - top.score, 4) }
      : null;
  // What a caller that will not wait can have instead: the best candidate that starts now, of the model it named.
  let startsNow = null;
  if (waitFor) {
    const allowed = namedModelKeys(task, candidates, ctx);
    startsNow = eligible.find((c) => !c.available_in_hours && (allowed === null || allowed.has(rowKeyOf(c.bundle.model, fleet))))?.id ?? null;
  }
  const namedBlock = eligible.length === 0 ? namedPinBlock(task, candidates) : [];
  const outRows = outOfScope.map(({ bundle, failure }) => ({
    id: bundle.id,
    model: bundle.model,
    effort: bundle.effort,
    provider: bundle.provider,
    account: bundle.account,
    canonicalModel: canonicalOf(bundle.model, fleet),
    bundle: { account: bundle.account, model: bundle.model, effort: bundle.effort },
    excluded: [failure],
    notes: [],
    components: {},
    score: null,
    non_quota_excluded: true,
    account_unavailable: false,
    eligible: false,
  }));
  return {
    task: {
      kind: task.kind,
      difficulty: task.difficulty,
      axis_demand: task.profile.axis_demand,
      wants_fast: task.wants_fast,
      read_only_review: task.read_only_review,
      profile: task.profile,
    },
    pin: { model: pinGiven(pins.model) ? pins.model : null, effort: pins.effort || null, bundle: task.pinned_bundle || task.constraint_bundle || null },
    selected: ranking.length > 0 ? top : null,
    wait_for: waitFor,
    ...(betterIfWaiting ? { better_if_waiting: betterIfWaiting } : {}),
    ...(startsNow ? { starts_now: startsNow } : {}),
    ...(namedBlock.length > 0 ? { named_pin_block: namedBlock } : {}),
    can_wait_hours: canWait,
    ranking,
    allCandidates: [...candidates, ...outRows],
    system,
    ...(normalized ? { accounts: listQuotaAccounts(normalized) } : {}),
  };
}


// ---------------------------------------------------------------------------- pins of a host's options

const PIN_OPTIONS = [
  "pinnedBundle",
  "pinned_bundle",
  "constraintBundle",
  "constraint_bundle",
  "pinnedModel",
  "pinned_model",
  "constraintModel",
  "constraint_model",
  "pinnedEffort",
  "pinned_effort",
  "constraintEffort",
  "constraint_effort",
  "constraints",
];

/**
 * The user's pins among a host's own options, for `selectBestRoute`.
 */
export function pinOptionsOf(options = {}) {
  const pins = {};
  for (const key of PIN_OPTIONS) {
    if (options?.[key] !== undefined && options?.[key] !== null) pins[key] = options[key];
  }
  return pins;
}

/**
 * The pins of the host's options and then of a request's own, later ones winning field by field. Without this a request's
 * `pinned_model` would lose to a plugin's `constraintModel`, whichever spelling `rankCandidates` reads first. A bundle the
 * host's options name (`constraintBundle`, `pinnedBundle`) is `pinnedBundle`, the only one that may run; a request's
 * `pinned_bundle` is `preferredBundle`, chosen if it can run (`taskWrapperOf`), and its `constraint_bundle` is as hard as
 * the host's, as `rankCandidates` reads a task wrapper.
 */
export function mergePinOptions(host, ...requests) {
  const merged = {};
  for (const source of [host, ...requests]) {
    if (!source || typeof source !== "object") continue;
    const c = source.constraints && typeof source.constraints === "object" ? source.constraints : {};
    const model = firstGiven(source.constraintModel, source.constraint_model, source.pinnedModel, source.pinned_model, c.model);
    const effort = source.constraintEffort || source.constraint_effort || source.pinnedEffort || source.pinned_effort || c.effort;
    const bundle =
      source === host
        ? firstGiven(source.pinnedBundle, source.pinned_bundle, source.constraintBundle, source.constraint_bundle, c.bundle)
        : firstGiven(source.constraintBundle, source.constraint_bundle, c.bundle);
    const preferred = source === host ? undefined : firstGiven(source.pinnedBundle, source.pinned_bundle);
    if (model !== undefined) {
      merged.constraintModel = model;
      // A later `model:effort` replaces an earlier effort rather than contradicting it. A malformed one is refused when routed.
      if (modelPinProblem(model) === null && splitPinModelAndEffort(pyStrip(model)).effortPart) delete merged.constraintEffort;
    }
    if (effort) merged.constraintEffort = effort;
    if (bundle !== undefined) merged.pinnedBundle = bundle;
    if (preferred !== undefined) merged.preferredBundle = preferred;
  }
  return merged;
}

/**
 * What a request's task says to the ranking beside its profile and pins: its `needs` (`file_transfer`, ...), the wait it
 * allows (`can_wait_hours`) and the bundle it prefers. The ranking takes it as a wrapper around the profile.
 */
export function taskWrapperOf(task, pins = {}) {
  const wrapper = {};
  if (task?.needs && typeof task.needs === "object" && !Array.isArray(task.needs)) wrapper.needs = task.needs;
  if (Number(task?.can_wait_hours) > 0) wrapper.can_wait_hours = Number(task.can_wait_hours);
  if (pinGiven(pins.preferredBundle)) wrapper.pinned_bundle = pins.preferredBundle;
  return wrapper;
}

/** Whether nothing may move the route's effort: a pin fixes it, or the route is the bundle the request's task asked for. */
export function effortFixed(pins, decision) {
  return pinsFixEffort(pins) || (pinGiven(pins?.preferredBundle) && decision?.bundle?.id === pins.preferredBundle);
}

/**
 * A decision as the gateway may act on it. The gateway has no scheduler and cannot wait, so a choice that starts only after a
 * window resets (`wait_for`, inside `can_wait_hours` or past it) is not sent: the request is refused with `wait_for`, and the
 * caller asks again. `selectBestRoute` itself answers the plan, `ok` with its `wait_for`.
 */
export function gatewayDecision(decision) {
  if (!decision?.ok || !decision.wait_for) return decision;
  return {
    ...decision,
    ok: false,
    blocked: true,
    error: "wait_required",
    refusal: "wait_required: the route chosen for this request cannot start yet",
    targetModel: null,
    canonicalModel: null,
    modelWithEffort: null,
    bundle: null,
    selectedAccount: null,
    quota: null,
    warnings: [`${decision.targetModel} starts in ${decision.wait_for.hours}h; a gateway request cannot wait for it`, ...(decision.warnings || [])],
  };
}

/**
 * Remove a request's pin fields, which name nothing an upstream knows.
 */
export function dropPinFields(body) {
  if (!body || typeof body !== "object") return false;
  let dropped = false;
  for (const target of [body, body.task]) {
    if (!target || typeof target !== "object") continue;
    for (const key of PIN_OPTIONS) {
      if (key in target) {
        delete target[key];
        dropped = true;
      }
    }
  }
  return dropped;
}

/**
 * Whether these pins fix the effort, so nothing may ratchet it afterwards.
 */
export function pinsFixEffort(pins = {}) {
  if (pinGiven(pins.pinnedBundle) || pins.constraintEffort) return true;
  return Boolean(pinGiven(pins.constraintModel) && modelPinProblem(pins.constraintModel) === null && splitPinModelAndEffort(pyStrip(pins.constraintModel)).effortPart);
}

/**
 * The bundles of the rows the host offers elsewhere (`pinOnlyModels`), each under an id of its own: the same model on another
 * preset expands to the same `model:effort` id as a row of this pool, and must neither replace that row nor be named with it.
 */
function pinOnlyBundles(list, fleet, entries) {
  if (!Array.isArray(list) || list.length === 0) return {};
  return Object.fromEntries(Object.values(expandBundles(list, fleet, entries)).map((b, i) => {
    const id = `~elsewhere:${i}:${b.id}`;
    const { source_id: _sourceId, ...rest } = b;
    return [id, { ...rest, id, pin_only: true }];
  }));
}

/** The bundles a pin is matched over for a route decided outside `selectBestRoute` (a held session): the pool it would read. */
function pinPoolOf(options) {
  const nowMs = Number.isFinite(options.now) ? Number(options.now) : Date.now();
  const { fleet, entries } = fleetFor(options, nowMs);
  const list = Array.isArray(options.candidateModels) && options.candidateModels.length > 0 ? options.candidateModels : defaultPool(fleet, null);
  return { pool: Object.values({ ...pinOnlyBundles(options.pinOnlyModels, fleet, entries), ...expandBundles(list, fleet, entries) }), fleet };
}

/**
 * Whether a session held on `held` (`{ model, effort, pinnedBundle, profile }`: the model as routed, its effort, the bundle it was
 * pinned to, the session's task profile) may stay held under the request's `pins` (contract R3). Yes when the request names
 * nothing; else only when the held route is among the bundles the pin names in the current pool (`pinMatchingBundles`, the pool
 * `selectBestRoute` reads: `candidateModels` or the catalog's, and `pinOnlyModels`), a named effort is the held one, and the held
 * route can run: it is in the ranking `rankCandidates` gives under the same pins, so a pin a cold request refuses (a seat that
 * is exhausted or unchecked, an effort no held row offers) is refused warm too, never held past. A malformed pin never keeps a hold.
 */
export function pinKeepsHold(pins, held, options = {}) {
  const model = pins?.constraintModel;
  const bundle = pins?.pinnedBundle;
  const preferred = pins?.preferredBundle;
  const effortPin = typeof pins?.constraintEffort === "string" && pyStrip(pins.constraintEffort) ? pyStrip(pins.constraintEffort).toLowerCase() : null;
  if (!pinGiven(model) && !pinGiven(bundle) && !pinGiven(preferred) && !effortPin) return true;
  if (pinGiven(model) && modelPinProblem(model) !== null) return false;
  if (pinGiven(bundle) && modelPinProblem(bundle) !== null) return false;
  const effort = effortPin || (pinGiven(model) ? splitPinModelAndEffort(pyStrip(model)).effortPart : null);
  if (effort && effort !== lc(held?.effort || "")) return false;
  const { pool, fleet } = pinPoolOf(options);
  // The bundles the session runs on: those whose model is the one routed (the text Magpie sends, which is all a held session
  // keeps: Magpie picks the account), at its effort where a bundle names one.
  const heldModel = lc(pyStrip(typeof held?.model === "string" ? held.model : ""));
  const onModel = pool.filter((b) => lc(b.model || "") === heldModel);
  const atEffort = onModel.filter((b) => lc(b.effort || "") === lc(held?.effort || ""));
  const heldIds = new Set((atEffort.length > 0 ? atEffort : onModel).map((b) => b.id));
  if (pinGiven(bundle) && !heldIds.has(bundle) && bundle !== held?.pinnedBundle) return false;
  if (pinGiven(model) && !pinMatchingBundles(model, pool, fleet).some((b) => heldIds.has(b.id))) return false;
  // A bundle the task prefers ends a hold on another one only when it can start now: otherwise the preference is moot.
  if (pinGiven(preferred) && !heldIds.has(preferred) && preferred !== held?.pinnedBundle) {
    const rows = heldRanking(pins, held, options)?.allCandidates || [];
    const wanted = candidateForBundle(rows, preferred);
    if (wanted && wanted.excluded.length === 0 && !wanted.available_in_hours) return false;
  }
  if (!pinGiven(model) && !pinGiven(bundle) && !effortPin) return true;
  return heldRouteRuns(pins, held, heldModel, options);
}

/**
 * The ranking a held route is judged by: the current task where the request gave a profile (`options.current`: the wrapper
 * `{ profile, needs, ... }`), else the session's own profile with the request's task fields. Nothing may wait in it.
 */
function heldRanking(pins, held, options) {
  const current = options.current || {};
  const task = { ...current, profile: current.profile || held?.profile, can_wait_hours: 0 };
  // With no profile there is no task to rank (`rankCandidates` answers an empty ranking), so nothing is held.
  try {
    return rankCandidates(task, { ...options, ...pins });
  } catch {
    return null;
  }
}

/**
 * Why a held route (`{ model, effort, profile }`) may not take this turn, or `null`: `"quota_exhausted"` when no row of its
 * model at its effort can launch now (the eligibility a fresh ranking applies, pool member by member, with no wait), and, for
 * a request that gave a profile, `"task_gate"` when the current task's gates (`needs_repo_files`, `local_only`, image input)
 * keep every such row out. A route that is only dearer now, or scores lower, stays held. A model the pool has no row of is
 * not this check's to judge (`gone`).
 */
export function heldRouteBlock(pins, held, options = {}) {
  const heldModel = lc(pyStrip(typeof held?.model === "string" ? held.model : ""));
  // Eligibility is each row's own, so only the held model's entries are read: a hold costs no ranking of the whole pool.
  const own = (options.candidateModels || []).filter((entry) => lc(candidateModelName(withoutUnconstrainingTag(entryModel(entry)))) === heldModel);
  const result = heldRanking(pins, held, { ...options, ...(own.length > 0 ? { candidateModels: own } : {}), held: true });
  if (!result) return "task_gate";
  const onModel = result.allCandidates.filter((c) => lc(c.model || "") === heldModel);
  const atEffort = onModel.filter((c) => lc(c.effort || "high") === lc(held?.effort || "high"));
  const rows = atEffort.length > 0 ? atEffort : onModel;
  if (rows.length === 0) return null;
  const gated = (c) => Boolean(options.current?.profile) && (c.task_gates || []).length > 0;
  const waits = (c) => (c.launch_holds || []).length > 0 || c.available_in_hours > 0;
  if (rows.some((c) => !gated(c) && !waits(c))) return null;
  return rows.every(gated) ? "task_gate" : "quota_exhausted";
}

/**
 * Whether the held route is among the candidates a cold request with these pins could be given (`rankCandidates`'s ranking, which
 * holds only bundles the pins name): a candidate of the held model text at the held effort (a row with no effort of its own is
 * sent at the nominal "high", and a bare row of a pinned model runs at the effort the pin names), or the pinned bundle.
 */
function heldRouteRuns(pins, held, heldModel, options) {
  const result = heldRanking(pins, held, options);
  if (!result) return false;
  const heldEffort = lc(held.effort || "high");
  return (result.ranking || []).some((c) =>
    (pinGiven(pins?.pinnedBundle) && c.id === pins.pinnedBundle) || (lc(c.model || "") === heldModel && lc(c.effort || "high") === heldEffort));
}

/**
 * A configured candidate list: an object entry that names a `model` stays whole, with its provider, effort, efforts and
 * `when`; an object with no `model` is a model listing (`{ id }`), and a dictionary lists its keys.
 */
export function extractModelList(source) {
  if (!source) return null;
  if (Array.isArray(source)) {
    const list = source
      .map((item) => {
        if (typeof item === "string") return item.trim();
        if (item && typeof item === "object") {
          if (typeof item.model === "string" && item.model.trim()) return { ...item };
          return String(item.id || item.name || "").trim();
        }
        return "";
      })
      .filter(Boolean);
    return list.length > 0 ? list : null;
  }
  if (typeof source === "object") {
    const keys = Object.keys(source)
      .map((k) => k.trim())
      .filter(Boolean);
    return keys.length > 0 ? keys : null;
  }
  return null;
}

/**
 * The candidate list a plugin's options or a request's context configure, or `null`.
 */
export function explicitCandidateModels(options = {}, ctx = {}) {
  return (
    extractModelList(options.candidateModels) ||
    extractModelList(options.allowedModels) ||
    extractModelList(options.availableModels) ||
    extractModelList(options.models) ||
    extractModelList(ctx?.models) ||
    extractModelList(ctx?.availableModels) ||
    extractModelList(options.modelMap)
  );
}

/**
 * The model a candidate entry names, without a `:effort` suffix.
 */
export function candidateModelName(entry) {
  return splitEffortSuffix(typeof entry === "string" ? entry : entry?.model || "").name;
}

// ---------------------------------------------------------------------------- a session held from an earlier turn

const fleetOfCatalog = (catalog) => fleetFor({ catalog: catalog || {} }, Date.now()).fleet;

/**
 * The rows a candidate list holds for this model name, with what each may run at (contract R2). Used on a route decided
 * elsewhere: a session held from an earlier turn, or a route another provider's list has to take.
 */
function rowsNaming(list, model, catalog, pins, pinOnly = []) {
  const fleet = fleetOfCatalog(catalog);
  const pinModel = pinGiven(pins?.constraintModel) && modelPinProblem(pins.constraintModel) === null ? pyStrip(pins.constraintModel) : null;
  const pinnedName = pinModel ? splitPinModelAndEffort(pinModel).modelPart : null;
  const pinnedEffort = pins?.constraintEffort ? lc(pins.constraintEffort) : pinModel ? splitPinModelAndEffort(pinModel).effortPart : null;
  const rows = [];
  for (const entry of list || []) {
    // A bare entry of the pinned model runs at the effort the pin names, table or not: as a new route expands it.
    const obj = typeof entry === "string" ? { model: entry } : entry;
    const same = pinnedName !== null && pinMatchesIdentity(pinnedName, { ...obj, model: entryModel(entry) }, fleet);
    const given = same && pinnedEffort && !obj.effort && !Array.isArray(obj.efforts) && !nameFixesEffort(obj.model, fleet.models, fleet.aliases) ? { ...obj, effort: pinnedEffort } : entry;
    rows.push(...effortRows(given, fleet));
  }
  attachDisabledEfforts(rows, fleet);
  // The rows of the routed model as each reads names (`pinMatchingBundles`), never a row a resolved key is read again into; the
  // rows offered elsewhere (`pinOnly`) are read with them, so a prefix naming only those names none of `list`.
  const elsewhere = (pinOnly || []).flatMap((entry) => effortRows(typeof entry === "string" ? { model: entry } : entry, fleet));
  const own = new Set(rows);
  return { rows: pinMatchingBundles(model, [...rows, ...elsewhere], fleet).filter((row) => own.has(row)), fleet };
}

/** R2 for one row: its own list when it has one, else the dispatch table, without what the user disabled. A row's own effort is what it runs. */
function rowOffers(row, effort, fleet) {
  if (row.disabled && !row.disabled_by_default) return false;
  if (row.disabled_efforts?.includes(effort)) return false;
  if (row.effort_fixed) return row.effort === effort;
  if (row.offered_efforts) return row.offered_efforts.includes(effort);
  if (effort === row.effort) return true;
  // A row with no effort of its own (a family or unknown name, a fixed-effort model) runs as it is: nothing to step
  if (row.effort === null || row.effort === undefined) return true;
  const allowed = dispatchAllowedEfforts(row, fleet, row.model);
  return !allowed || allowed.includes(effort);
}

/**
 * Whether a candidate list offers this model at this effort (contract R2). A pool entry that fixes its effort (`m:high`,
 * `m-high`) or lists them (`{ model, efforts }`) offers those only. `{ model, effort }` is one bundle at its scoring effort and
 * may step within the dispatch table, as `allocator.py` has `own_efforts` None for it.
 */
export function candidateOffers(list, model, effort, catalog, pins, pinOnly = []) {
  const { rows, fleet } = rowsNaming(list, model, catalog, pins, pinOnly);
  return rows.some((row) => rowOffers(row, effort, fleet));
}

const LEVEL_FOR_DIFFICULTY = { routine: 1, hard: 2, coupled: 3, frontier: 3 };

/**
 * The effort a held session can stay on: its own while the pool offers it, else the highest one below that the pool does and
 * a new route for this `profile` would take (contract R2). `null` when there is none. A name the pool does not hold verbatim is
 * not this check's to judge: membership was settled by `gone`.
 */
export function heldEffortOn(list, model, effort, catalog, { pins, profile } = {}) {
  const { rows, fleet } = rowsNaming(list, model, catalog, pins);
  if (rows.length === 0) return effort;
  const offers = (candidate) => rows.some((row) => rowOffers(row, candidate, fleet));
  if (offers(effort)) return effort;
  const fullProfile = profile ? (profile.primary_level ? profile : sessionProfile({ profile })) : null;
  const ranked = fullProfile ? rankCandidates(fullProfile, { candidateModels: list, catalog }).ranking : null;
  const named = ranked ? new Set(pinMatchingBundles(model, ranked.map((row) => row.bundle), fleet)) : null;
  const passes = (candidate) => !ranked || ranked.some((row) => named.has(row.bundle) && row.effort === candidate);
  const rank = EFFORTS.indexOf(effort);
  for (let i = rank - 1; i >= 0; i--) {
    if (offers(EFFORTS[i]) && passes(EFFORTS[i])) return EFFORTS[i];
  }
  return null;
}

/**
 * What a session was routed on: a hold and a route after it judge by this, not by what a short follow-up looks like. A session that
 * kept no profile gets the one its difficulty and demand imply; no field of it comes from a task's text.
 */
export function sessionProfile(sessionState) {
  if (sessionState?.profile?.primary_level) return sessionState.profile;
  const kept = sessionState?.profile || {};
  const difficulty = kept.difficulty || sessionState?.difficulty || "routine";
  const demand = kept.axis_demand || sessionState?.axisDemand || {};
  const level = (axis) => (Number.isInteger(demand[axis]) && demand[axis] >= 0 && demand[axis] <= 3 ? demand[axis] : 0);
  const gui = Boolean(kept.needs_gui);
  const named = kept.work_kind || sessionState?.workKind;
  return {
    work_kind: WORK_KINDS.includes(named) ? named : gui ? "gui_control" : "text_processing",
    primary_level: LEVEL_FOR_DIFFICULTY[difficulty] || 1,
    secondary_kind: "none",
    secondary_level: 0,
    access: "read-only",
    needs_repo_files: Boolean(kept.needs_repo_files),
    local_only: Boolean(kept.local_only),
    needs_visual: Boolean(kept.needs_visual || gui || level("tool_operation") >= 3),
    wants_fast: false,
    expected_hours: 0.5,
    task_count: "1",
    axis_demand: Object.fromEntries(FIVE_AXES.map((a) => [a, level(a)])),
  };
}

/** Says why a session that lost its effort was routed again. */
export function effortGoneWarning(cont) {
  return `${cont.previousModel}: effort ${cont.previousEffort} is no longer offered; routed again`;
}

/** The pool's row a held session runs on (`modeId`, `draws`, ...), at its held effort: one that offers it, on an account that does. */
export function heldBundle(list, model, effort, catalog, pins) {
  const { rows, fleet } = rowsNaming(list, model, catalog, pins);
  const offering = rows.filter((r) => rowOffers(r, effort, fleet));
  const row = offering.find((r) => r.effort === effort) || offering[0] || rows.find((r) => r.effort === effort) || rows[0];
  return row ? { ...row, effort } : null;
}

/** Whether a candidate list unchecks this effort on any of its models: a turn that knows no model yet cannot rely on it. */
export function effortUnchecked(list, effort, catalog) {
  const fleet = fleetOfCatalog(catalog);
  const rows = (list || []).flatMap((entry) => effortRows(entry, fleet));
  attachDisabledEfforts(rows, fleet);
  return rows.some((row) => row.disabled_efforts?.includes(effort));
}

/**
 * The model a hold sends the request to, as the candidate list names it: the store keeps models canonical (`claude-opus-5-5`), and
 * the bare name may resolve to another provider in Magpie than the `upstream/claude-opus-5-5` the session was routed to. The name
 * routed last (`target`) when it is still a candidate, else the one candidate of that row, else the model itself. A family
 * name never stands in for its flagship, or the other way round.
 */
export function heldTarget(model, sessionState, candidateModels, catalog) {
  if (!Array.isArray(candidateModels) || candidateModels.length === 0) return model;
  const names = candidateModels.map(candidateModelName);
  if (sessionState?.target && names.includes(sessionState.target)) return sessionState.target;
  const fleet = fleetOfCatalog(catalog);
  // The first candidate of that model as it reads names (`pinMatchingBundles`).
  const [first] = pinMatchingBundles(sessionState?.target || model, names.map((m) => ({ model: m })), fleet);
  return first ? first.model : model;
}


// ---------------------------------------------------------------------------- warnings and refusals

/** One line of why a row is out, naming the row (a row with no effort of its own runs its single configuration, `default`). */
function excludedLine(candidate, why) {
  return why.startsWith(`${candidate.model}`) ? why : `${candidate.model}@${candidate.effort ?? "default"}: ${why}`;
}

/** Pool names routed on no row of their own: without this, a retired name just stops being picked. */
function poolNameWarnings(options, models, aliases, providerNames) {
  if (!Array.isArray(options.candidateModels)) return [];
  const names = options.candidateModels.map((entry) => (typeof entry === "string" ? entry : entry?.model)).filter(Boolean);
  return [...new Set(names.map((name) => catalogNameWarning(name, models, aliases, undefined, providerNames)).filter(Boolean))];
}

const MAX_LOGGED_NAME_WARNINGS = 1024;
const loggedNameWarnings = new Set();

/** Whether this name warning is new here. The least recently seen goes first: under `routeAllModels` a client can write names. */
function firstNameWarning(warning) {
  const seen = loggedNameWarnings.delete(warning);
  loggedNameWarnings.add(warning);
  if (loggedNameWarnings.size > MAX_LOGGED_NAME_WARNINGS) loggedNameWarnings.delete(loggedNameWarnings.values().next().value);
  return !seen;
}

/** Log a route's warnings. A name warning is about the configuration, not this request: once per runtime. */
export function logRouteWarnings(warnings) {
  for (const warning of warnings || []) {
    if (warning.startsWith(CATALOG_NAME_WARNING) && !firstNameWarning(warning)) continue;
    logWarning(warning);
  }
}

/** What holds a candidate back: its exclusions, and the wait of a window it must renew first when the caller does not allow that wait. */
function holdsOf(candidate, canWait) {
  const waiting = (candidate.available_in_hours || 0) > (canWait || 0);
  return waiting ? [...candidate.excluded, ...Object.values(candidate.wait_reasons || {})] : candidate.excluded;
}

/** A wait the caller is told to wait or to allow: `hours` rounded up to a tenth, so that waiting that long finds the window reset. */
export function advisedHours(hours) {
  let advised = Math.ceil(hours * 10) / 10;
  while (advised < hours) advised += 0.1;
  return Math.round(advised * 10) / 10;
}

/**
 * Why a pinned choice came back blocked (`warnings` of the decision).
 */
function blockedWarnings(result) {
  const label = pinLabel(result.pin);
  if (!label) {
    const reasons = [...new Set(result.allCandidates.flatMap((c) => holdsOf(c, result.can_wait_hours).map((reason) => excludedLine(c, reason))))];
    return [`no candidate is available${reasons.length > 0 ? `: ${reasons.join("; ")}` : ""}`];
  }
  const matching = rowsThePinNames(result);
  if (matching.length === 0) return [`${label} is not among the candidates`];
  const reasons = [...new Set(matching.flatMap((c) => holdsOf(c, result.can_wait_hours)))];
  return [`${label} is unavailable: ${reasons.join("; ")}`];
}

/** How a blocked route refers to what was pinned, or `null` with no pin. */
function pinLabel(pin) {
  if (pin?.bundle) return `pinned bundle ${safeName(pin.bundle)}`;
  if (pin?.model) return `pinned model ${safeName(pin.model)}`;
  return pin?.effort ? `pinned effort ${safeName(pin.effort)}` : null;
}

function rowsThePinNames(result) {
  const notTheOne = (why) => why === "explicit model constraint";
  return result.allCandidates.filter((c) => !c.excluded.some(notTheOne));
}

const ACCOUNTS_UNAVAILABLE_REFUSAL = "accounts_unavailable: every candidate account is unavailable";

function allCandidatesAccountUnavailable(result) {
  const all = result.allCandidates;
  if (!Array.isArray(all) || all.length === 0) return false;
  const capable = all.filter((c) => !c.non_quota_excluded);
  return capable.length > 0 && capable.every((c) => c.account_unavailable === true);
}

/** What a client hears when a route is refused: what it pinned, a code, one sentence. The pool and its quotas stay in the local log. */
function refusalOf(result) {
  const { pin } = result;
  const label = pinLabel(pin);
  if (!label) {
    return allCandidatesAccountUnavailable(result)
      ? ACCOUNTS_UNAVAILABLE_REFUSAL
      : "no_route: no candidate can serve this request";
  }
  const matching = rowsThePinNames(result);
  if (matching.length === 0) return `pin_not_in_pool: ${label} is not among the candidates`;
  // Health belongs to a model: a row left out by its effort says nothing here, and an effort pin has no model to blame.
  const down = matching.some((c) => c.excluded.includes(MARKED_UNHEALTHY) && !c.excluded.includes(EFFORT_NOT_PINNED));
  if (pin.bundle && down) return `model_unhealthy: the model of ${label} is marked unhealthy`;
  if (!pin.bundle && pin.model && down) return `model_unhealthy: ${label} is marked unhealthy`;
  return `pin_unavailable: ${label} cannot serve this request`;
}

/** The refusal of a block with no decision behind it: its code and one sentence. */
export function blockedRefusal(blocked) {
  return blocked.refusal || `${blocked.error || "no_route"}: this request could not be routed`;
}

/**
 * The refusal as a 503 body, which has no field for a wait: it ends with `wait_for`, hours only (the account and window are the
 * operator's to know).
 */
export function refusalWithWait(blocked) {
  return `${blockedRefusal(blocked)}${blocked.wait_for ? `; wait_for=${JSON.stringify({ hours: blocked.wait_for.hours })}` : ""}`;
}

const PIN_REFUSALS = ["pin_not_in_pool", "model_unhealthy", "pin_unavailable"];

/** A refusal for any holder of a gateway key: whether a pinned name is in the pool or healthy is the operator's to know. */
export function refusalSummary(blocked) {
  const refusal = blockedRefusal(blocked);
  const colon = refusal.indexOf(": ");
  const code = refusal.slice(0, colon);
  return {
    ...(PIN_REFUSALS.includes(code)
      ? { code: "pin_unavailable", message: "the pinned model cannot serve this request" }
      : { code, message: refusal.slice(colon + 2) }),
    ...(blocked.wait_for ? { wait_for: { hours: blocked.wait_for.hours } } : {}),
  };
}

/** The quota the selected candidate draws on: its account and the window that prices it, or `null` when nothing is priced. */
function quotaOf(candidate) {
  const cap = candidate.capacity;
  if (!cap) return null;
  const account = candidate.bundle?.account;
  return {
    account: account && account !== GATEWAY_ACCOUNT ? account : null,
    window: cap.window ?? null,
    quota_source: cap.quota_source ?? null,
    expected_pct: candidate.expected_pct ?? null,
    chain_pct: candidate.chain_pct ?? null,
    cost: candidate.economy ? candidate.economy.cost : null,
    priced: Boolean(cap.priced),
  };
}

/**
 * Convenience entry point: takes a task profile (or a `{ profile }` wrapper) + options and returns the winning route decision.
 */
export function selectBestRoute(taskOrProfile, options = {}) {
  let result;
  try {
    result = rankCandidates(taskOrProfile, options);
  } catch (err) {
    const malformedPin = err?.code === "invalid_model_pin";
    if (!malformedPin && err?.code !== "invalid_caller_profile" && !(err instanceof InvalidCallerProfile)) throw err;
    return {
      ok: false,
      blocked: true,
      // A malformed name is the caller's to correct (`model_resolution.check_model_pin`): its code and what is wrong with it.
      error: malformedPin ? "invalid_model_pin" : "invalid_caller_profile",
      refusal: malformedPin ? String(err.message) : "invalid_caller_profile: the task profile is invalid",
      targetModel: null,
      canonicalModel: null,
      targetEffort: "high",
      modelWithEffort: null,
      warnings: [String(err.message)],
      excluded: [],
      topCandidates: [],
    };
  }
  if (!result.task) return unroutedDecision("no_task_profile");
  const top = result.selected;
  const catalog = options.catalog || {};
  const warnings = [
    ...(top ? [] : blockedWarnings(result)),
    ...(top ? (top.notes || []).filter((n) => n.startsWith("data error:")) : []),
    ...poolNameWarnings(options, catalog.models || MODELS, catalog.aliases || MODEL_ALIASES, providerNamesOf(catalog)),
    ...new Set((result.accounts || []).flatMap((a) => a.warnings)),
  ];
  const refusal = top ? null : refusalOf(result);
  return {
    ok: Boolean(top),
    blocked: !top,
    ...(refusal === ACCOUNTS_UNAVAILABLE_REFUSAL ? { error: "accounts_unavailable" } : {}),
    refusal,
    targetModel: top ? top.model : null,
    canonicalModel: top ? top.canonicalModel : null,
    // A row with no effort of its own (a family or unknown name, a model with one configuration) is sent at the nominal "high".
    targetEffort: top ? top.effort || "high" : "high",
    modelWithEffort: top ? `${top.model}:${top.effort || "high"}` : null,
    bundle: top ? top.bundle : null,
    selectedAccount: top ? quotaOf(top)?.account || null : null,
    quota: top ? quotaOf(top) : null,
    workKind: result.task.kind,
    difficulty: result.task.difficulty,
    axisDemand: result.task.axis_demand,
    warnings,
    excluded: result.allCandidates.flatMap((c) => holdsOf(c, result.can_wait_hours).map((reason) => excludedLine(c, reason))),
    ...(result.wait_for ? { wait_for: result.wait_for } : {}),
    ...(result.better_if_waiting ? { better_if_waiting: result.better_if_waiting } : {}),
    ...(result.starts_now ? { starts_now: result.starts_now } : {}),
    ...(result.named_pin_block ? { named_pin_block: result.named_pin_block } : {}),
    ...(result.accounts ? { accounts: result.accounts } : {}),
    score: top ? top.score : null,
    components: top ? top.components : null,
    profile: result.task.profile,
    topCandidates: result.ranking.slice(0, 5).map((r) => ({
      id: r.id,
      model: r.model,
      effort: r.effort,
      score: r.score,
      quota: quotaOf(r),
      components: r.components,
    })),
  };
}
