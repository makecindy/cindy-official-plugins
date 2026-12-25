// Vendored from akiiwa-games/magpie-agentcompass-router src/quota-pools.js at 123e529dc62c220c8ff7d9ab974fec02792bb651 (MIT), itself ported from AgentCompass.
// Only the import paths differ from the source; regenerate with scripts/vendor_engine.mjs rather than edit.
/**
 * Quota windows and pools (`quota_pools.py`, `window_scope.py`): which windows a bundle draws, their state, how a pool's members
 * pool into one window and split a work over them, and the refusals they raise. Times are epoch milliseconds. Not carried:
 * in-flight dispatch reservations, cadence windows and confirmed exhaustion latches (they read the worker launcher's own
 * records, which the gateway does not have).
 *
 * Pure ES2022 module with zero external or Node-only dependencies (Bun and Magpie's `moejs`).
 */

const INF = Number.POSITIVE_INFINITY;
const HOUR_MS = 3600000;
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/** An ISO time with a zone as epoch milliseconds; null for anything else (a naive time is not a time here). */
export function parseTime(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().replace(/^(\d{4}-\d{2}-\d{2}) /, "$1T");
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text) || !hasZone.test(text)) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

export const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/** API-priced dollars one full window allows (the account's `capacity_usd`), or null when unknown. */
export function capacityUsd(spec, wid) {
  const value = ((spec && spec.capacity_usd) || {})[wid];
  return value ? Number(value) : null;
}

// ---------------------------------------------------------------------------- window scope

const tokenForm = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const tagsOf = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === "string").map(tokenForm).filter(Boolean) : []);

/** True when `tag` occurs in `model` as whole tokens; case and separators do not matter. */
export function tagMatches(tag, model) {
  const t = tokenForm(tag);
  const m = tokenForm(model);
  return Boolean(t && m) && `-${m}-`.includes(`-${t}-`);
}

const declaresScope = (source) => Boolean(source) && typeof source === "object" && (Boolean(source.scope) || tagsOf(source.models).length > 0 || tagsOf(source.models_except).length > 0);

/**
 * Magpie's own rule for the models a window counts (`Limit.applies`, `idSet`): a `word` in the model's id, the ids in `models`,
 * or every id but those in `notModels`; an id a plugin lists at a context size (`<id>@<size>`) is that model. A name the gateway
 * prefixes with its provider (`<provider>/<id>`) is that id too.
 */
function scopeBinds({ word, models, notModels }, names) {
  const forms = names.flatMap((n) => {
    const low = String(n).toLowerCase();
    return [low, low.slice(low.indexOf("/") + 1)];
  });
  if (word && !forms.some((f) => f.includes(word))) return false;
  const listed = models || notModels;
  if (!listed) return true;
  const ids = listed.map((id) => String(id).toLowerCase());
  const bare = (id) => (id.lastIndexOf("@") > 0 ? id.slice(0, id.lastIndexOf("@")) : id);
  const has = forms.some((f) => ids.includes(f) || (bare(f) === f ? ids.some((id) => bare(id) === f) : ids.includes(bare(f))));
  return models ? has : !has;
}

/** Does work on a model known by several names draw a window scoped by `sources` (specs and/or readings)? */
export function bindsAny(names, ...sources) {
  const named = names.filter((n) => tokenForm(n));
  if (named.length === 0) return true;
  const declared = sources.filter(declaresScope);
  if (declared.length === 0) return true;
  // What the reading itself states of its window outranks the plan template's tags.
  const stated = declared.filter((source) => source.scope);
  if (stated.length > 0) return stated.some((source) => scopeBinds(source.scope, named));
  const sourceBinds = (source) => {
    const include = tagsOf(source.models);
    const exclude = tagsOf(source.models_except);
    if (include.length > 0 && !include.some((tag) => named.some((name) => tagMatches(tag, name)))) return false;
    return !exclude.some((tag) => named.some((name) => tagMatches(tag, name)));
  };
  return declared.some(sourceBinds);
}

// ---------------------------------------------------------------------------- readings

/**
 * One window's reading (`usage_reading.window_state`): what is used and left, and the reset. Only a current reading whose reset
 * is still ahead says what is left before it.
 */
export function windowReading({ id, used = null, resetMs = null, rateLimited = false, models = null, scope = null }, now, current = true) {
  const passed = resetMs === null ? null : resetMs <= now;
  const left = used === null ? null : 100 - used;
  return {
    id,
    used_pct: used,
    resets_at: resetMs === null ? null : new Date(resetMs).toISOString(),
    seconds_until_reset: resetMs === null ? null : Math.max(0, (resetMs - now) / 1000),
    reset_time_passed: passed,
    observed_remaining_pct: left,
    remaining_pct_before_reset: passed === false && current ? left : null,
    ...(rateLimited && passed === false ? { rate_limited: true } : {}),
    ...(models ? { models } : {}),
    ...(scope ? { scope } : {}),
  };
}

/**
 * One pooled window reading built from its members' own (`windowReading` of one account's window each): what is left is the sum
 * over the members whose share is read, in percent of one account; the used share is the mean of the read ones; the reset is the
 * next partial refill (the soonest reset still ahead of a member that has spent some, else the soonest one ahead), and it has
 * passed only when every member's has. The members travel with it: each is priced and gated on its own window. Null for no member.
 */
export function pooledReading(id, members, models = null) {
  if (members.length === 0) return null;
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  const left = members.map((m) => m.observed_remaining_pct).filter(isNum);
  // A member whose window reports no reset (an idle account) counts with what it shows left.
  const before = members
    .map((m) => (isNum(m.remaining_pct_before_reset) ? m.remaining_pct_before_reset : m.reset_time_passed === null ? m.observed_remaining_pct : null))
    .filter(isNum);
  const used = members.map((m) => m.used_pct).filter(isNum);
  const active = members.filter((m) => m.reset_time_passed === false);
  const spent = active.filter((m) => (m.used_pct || 0) > 0);
  const first = (spent.length > 0 ? spent : active).reduce((a, b) => (a === null || parseTime(b.resets_at) < parseTime(a.resets_at) ? b : a), null);
  return {
    id,
    used_pct: used.length > 0 ? sum(used) / used.length : null,
    resets_at: first ? first.resets_at : null,
    seconds_until_reset: first ? first.seconds_until_reset : null,
    reset_time_passed: members.every((m) => m.reset_time_passed === true) ? true : first ? false : null,
    observed_remaining_pct: left.length > 0 ? sum(left) : null,
    remaining_pct_before_reset: before.length > 0 ? sum(before) : null,
    accounts: members.length,
    members: [...members],
    ...(models ? { models } : {}),
  };
}

/**
 * `{member position: hold}` for the pool members that cannot take a turn now: a member takes a turn only while every one of its
 * own general windows (those not scoped to a model) has room. A window stops it while its reading shows nothing left and its
 * reset has not passed; the hold names the window that ends it, the one of those that resets last (one with no reset: unknown).
 */
function turnHolds(accountSpec, windows) {
  const configured = (accountSpec && accountSpec.windows) || {};
  const stops = new Map();
  for (const w of windows) {
    if (!w || !Array.isArray(w.members) || declaresScope(w) || declaresScope(configured[w.id])) continue;
    for (const m of w.members) {
      const left = m.observed_remaining_pct;
      if (!isNum(left) || left > 0 || m.reset_time_passed === true) continue;
      if (!stops.has(m.position)) stops.set(m.position, []);
      stops.get(m.position).push({ reset: parseTime(m.resets_at), id: w.id, member: m });
    }
  }
  const holds = new Map();
  for (const [position, found] of stops) {
    const unknown = found.find((f) => f.reset === null);
    const last = unknown || found.reduce((a, b) => (b.reset > a.reset ? b : a));
    holds.set(position, {
      window: last.id,
      resets_at: unknown ? null : last.member.resets_at,
      seconds_until_reset: unknown ? null : last.member.seconds_until_reset,
      current: isNum(last.member.remaining_pct_before_reset),
    });
  }
  return holds;
}

/** One window of a held member: nothing left until the member can take a turn; its own reading comes back then (`afterReset`). */
function heldReading(member, hold) {
  if (!isNum(member.observed_remaining_pct)) return member;
  return {
    ...member,
    used_pct: 100,
    observed_remaining_pct: 0,
    remaining_pct_before_reset: hold.current ? 0 : null,
    resets_at: hold.resets_at,
    seconds_until_reset: hold.seconds_until_reset,
    reset_time_passed: hold.resets_at === null ? null : false,
    held: { window: hold.window, own: member },
  };
}

/** One account's readings as every routing reader takes them: a held member adds nothing to any window of the pool. */
function turnWindows(accountSpec, windows) {
  const holds = turnHolds(accountSpec, windows);
  if (holds.size === 0) return windows;
  return windows.map((w) => {
    if (!w || !Array.isArray(w.members) || !w.members.some((m) => holds.has(m.position))) return w;
    const members = w.members.map((m) => (holds.has(m.position) ? heldReading(m, holds.get(m.position)) : m));
    return { ...w, ...pooledReading(w.id, members, w.models) };
  });
}

// ---------------------------------------------------------------------------- applicable windows and observations

/**
 * `[window id, spec, observed window]` for the windows of an account that bind this model. `model` is the name already resolved
 * (the caller's `canonicalOf`), matched as it is and never read again as a name (`account_fleet.row_spec`); `rawModel` the
 * bundle's own spelling.
 */
export function applicableWindows(accountSpec, model, usageRow, bundle, rawModel) {
  const observed = {};
  for (const w of turnWindows(accountSpec, (usageRow && usageRow.windows) || [])) if (w && w.id && !(w.id in observed)) observed[w.id] = w;
  const configured = (accountSpec && accountSpec.windows) || {};
  const windows = { ...configured };
  for (const wid of Object.keys(observed)) if (!(wid in windows)) windows[wid] = {};
  const names = [model || rawModel || "", rawModel || model || ""];
  return Object.entries(windows)
    .filter(([wid, wspec]) => bindsAny(names, wspec, observed[wid]))
    .map(([wid, wspec]) => [wid, wspec, observed[wid] || null]);
}

/** Whether the reading shows a reset still ahead (a future `resets_at`, else a countdown whose reset has not passed). */
function resetAhead(observed, now) {
  const reset = parseTime((observed || {}).resets_at);
  if (reset !== null) return reset > now;
  const seconds = (observed || {}).seconds_until_reset;
  return isNum(seconds) && seconds > 0 && (observed || {}).reset_time_passed !== true;
}

/** Existing launch protection: a rate-limited window with an active reset, a used-up window, or a window at its own floor. */
export function belowLaunchFloor(window, observed, usageRow, now) {
  const floor = window.launch_min_remaining_pct;
  const reset = parseTime((observed || {}).resets_at);
  const activeReset = resetAhead(observed, now);
  if (floor !== undefined && floor !== null && (observed || {}).rate_limited === true && activeReset) return true;
  const fetched = parseTime(usageRow.fetched_at);
  if (
    usageRow.status !== "fresh" ||
    usageRow.stale === true ||
    usageRow.available === false ||
    ("fetched_at" in usageRow && (fetched === null || !(-60 <= (now - fetched) / 1000 && (now - fetched) / 1000 <= 900)))
  ) {
    return false;
  }
  const remaining = (observed || {}).remaining_pct_before_reset;
  if (isNum(remaining) && remaining <= 0 && (reset === null || activeReset)) return true;
  return Boolean(floor !== undefined && floor !== null && activeReset && isNum(remaining) && remaining <= floor);
}

/**
 * The window's reading, or null when a reading that is not current cannot describe the current cycle. Usage only grows
 * inside a cycle, so an old reading still bounds what is left until its reset; no reading describes the cycle after its own
 * reset. A reading that is not current also cannot when the reading has no time, is from the future, or was taken more than the
 * window's `hours` before its reset (an earlier cycle). `readFailedOk`: an account whose latest read failed keeps the last
 * successful reading of this cycle, labelled by the caller with its read time.
 */
export function cycleObservation(window, observed, usageRow, now, readFailedOk = false) {
  if (observed === null || observed === undefined || observed.rate_limited === true) return observed || null;
  if (Array.isArray(observed.members)) {
    // A pool: each member's reading is kept or dropped as one account's would be, and the pool is what is kept.
    const kept = observed.members.map((m) => cycleObservation(window, m, usageRow, now, readFailedOk)).filter((m) => m !== null);
    return pooledReading(observed.id, kept, observed.models);
  }
  if (observed.reset_time_passed === true) return null;
  if (usageRow.status === null || usageRow.status === undefined || usageRow.status === "fresh") return observed;
  const fetched = parseTime(usageRow.fetched_at);
  if ((usageRow.available === false && !readFailedOk) || fetched === null || (fetched - now) / 1000 > 60) return null;
  const reset = parseTime(observed.resets_at);
  const hours = window.hours;
  if (reset !== null && isNum(hours) && fetched < reset - hours * HOUR_MS) return null;
  // With no reset, only a reading younger than the window's period, of an available account, still describes this cycle.
  if (reset === null && isNum(hours) && (usageRow.available === false || (now - fetched) / 1000 > hours * 3600)) return null;
  return observed;
}

/** Why a drawn window refuses any launch now, whatever the task's size; null when it does not. */
export function windowRefusal(wid, window, observed, usageRow, now, latched = new Set()) {
  if (latched.has(wid)) return `${wid}: quota confirmed exhausted`;
  // With no reset ahead in the reading there is no time to start at: the refusal says so.
  if (belowLaunchFloor(window, observed, usageRow, now)) {
    return `${wid}: confirmed exhausted or below launch floor${resetAhead(observed, now) ? "" : "; no reset of it is observed"}`;
  }
  return null;
}

/** `[small, floor %, safety margin %]` of a short window; a small window keeps the larger reserve. */
export function shortWindowLimits(spec, wid, policy, now) {
  const cap = capacityUsd(spec, wid);
  const small = cap !== null && cap < (policy.small_short_capacity_usd ?? 50);
  return [
    small,
    small ? (policy.small_short_window_floor_pct ?? 25) : (policy.short_window_floor_pct ?? 10),
    small ? (policy.small_short_safety_margin_pct ?? 12) : (policy.safety_margin_pct ?? 5),
  ];
}

/** A dollar account with no budget has no window and is not excluded for exhaustion; it stays a metered last resort. */
export function meteredUsdUncapped(spec) {
  if (!spec || typeof spec !== "object" || spec.backend_kind !== "metered_usd") return false;
  const cap = spec.capacity_usd;
  const balance = cap && typeof cap === "object" ? cap.balance : null;
  return !isNum(balance) || balance <= 0;
}

/** True for a 5-hour-class window (a reset period shorter than `short_window_hours`): it gates a start, never prices. */
export function windowIsShort(wspec, policy) {
  const hours = (wspec || {}).hours;
  return hours !== null && hours !== undefined && hours !== INF && hours < policy.short_window_hours;
}

// ---------------------------------------------------------------------------- pools: members, pooled windows, shares

/**
 * A pool's window from its members' own states (each `windowState` of one account's window: each member is priced and gated on
 * its own window). A member whose state is not known is out (no capacity, no share). The pool's full capacity and what is left
 * are the known members' sums, in percent of one account; its reset is the next partial refill, the soonest reset of a known
 * member that has spent some (else the soonest); it is stale when a known member is, unstarted when every known member is.
 */
export function poolRow(base, members) {
  const known = members.filter((m) => m.known);
  const row = { ...base, members, known: known.length > 0 };
  if (known.length === 0) return row;
  const spent = known.filter((m) => m.remaining < (m.full ?? 100.0));
  const first = (spent.length > 0 ? spent : known).reduce((a, b) => (b.reset_hours < a.reset_hours ? b : a));
  const expiry = first.expiry_hours ?? null;
  Object.assign(row, {
    full: known.reduce((s, m) => s + (m.full ?? 100.0), 0),
    remaining: known.reduce((s, m) => s + m.remaining, 0),
    target_remaining: known.reduce((s, m) => s + m.target_remaining, 0),
    reset_hours: first.reset_hours,
    end_hours: expiry === null ? first.reset_hours : Math.min(first.reset_hours, expiry),
    expiry_hours: expiry,
    reset_at: first.reset_at === undefined ? null : first.reset_at,
    stale: Boolean(base.stale) || known.some((m) => m.stale),
  });
  delete row.unstarted;
  if (known.every((m) => m.unstarted)) row.unstarted = true;
  for (const k of ["natural_reset_hours", "expected_reset_at"]) {
    delete row[k];
    if (k in first) row[k] = first[k];
  }
  return row;
}

/**
 * `[[member, share of the work]]`: the one split of a pool's work over its members, read by the price, the need, the gates and
 * the in-flight reservations alike. The gateway's choice among members is taken as balanced, by room: equal shares among the
 * known members, none given more than its room (what it has left, in percent of one account); what a member cannot hold goes
 * to the others in equal parts. Work beyond every member's room is split evenly over all known members. `amount` is the work in
 * percent of one account; null (or 0) is the limit of a small work: equal shares among the members with quota left, or among all
 * known ones when none has. A member whose state is not known takes no share.
 */
export function shares(state, amount = null) {
  let known = (state.members || []).filter((m) => m.known);
  known = known.filter((m) => !m.held).length > 0 ? known.filter((m) => !m.held) : known;
  if (known.length === 0) return [];
  if (amount === null || amount === undefined || amount <= 1e-12) {
    const withRoom = known.filter((m) => m.remaining > 1e-9);
    const serving = withRoom.length > 0 ? withRoom : known;
    return serving.map((m) => [m, 1.0 / serving.length]);
  }
  const taken = known.map(() => 0.0);
  let left = Number(amount);
  while (left > 1e-12) {
    const open = known.map((_, i) => i).filter((i) => known[i].remaining - taken[i] > 1e-12);
    if (open.length === 0) break;
    const part = left / open.length;
    for (const i of open) {
      const take = Math.min(part, known[i].remaining - taken[i]);
      taken[i] += take;
      left -= take;
    }
  }
  if (left > 1e-12) for (let i = 0; i < taken.length; i++) taken[i] += left / known.length;
  return known.map((m, i) => [m, taken[i] / amount]).filter((_, i) => taken[i] > 0);
}

/**
 * Hours of the work that fall before a window's reset, `horizon(state)` for one account's window. For a pool each member's share
 * of the work runs to its own reset, so the pool's hours before reset are the members' horizons weighted by their shares.
 */
export function hoursBefore(state, horizon, amount = null) {
  if (!state.members || state.members.length === 0) return horizon(state);
  const split = shares(state, amount);
  return split.length > 0 ? split.reduce((s, [m, share]) => s + share * horizon(m), 0) : horizon(state);
}

// ---------------------------------------------------------------------------- window state

/** Remaining capacity, time to the end of the allowance and how sure we are. */
export function windowState(wid, spec, observed, accountSpec, now, shortHours, accountStale = false, expectedResetAt = null) {
  if (observed && Array.isArray(observed.members)) {
    // A pool: each member on its own window, then pooled (poolRow).
    const members = observed.members.map((m) => ({
      ...windowState(wid, spec, m, accountSpec, now, shortHours, accountStale, expectedResetAt),
      label: m.label ?? null,
      position: m.position ?? null,
    }));
    const hours = spec.hours === undefined ? null : spec.hours;
    return poolRow({ id: wid, hours, stale: Boolean(accountStale), short: hours !== null && hours !== INF && hours < shortHours }, members);
  }
  const hours = spec.hours;
  const starter = hours === null || hours === undefined || hours === INF;
  const expires = parseTime(accountSpec.expires_at);
  const row = {
    id: wid,
    hours: hours === undefined ? null : hours,
    short: hours !== null && hours !== undefined && hours !== INF && hours < shortHours,
    known: false,
    stale: Boolean(accountStale),
  };
  if (starter) {
    const cap = capacityUsd(accountSpec, wid);
    if (cap === null || cap <= 0) return row;
    const full = 100.0;
    row.full = full;
    let remaining = (observed || {}).remaining_pct_before_reset;
    if (remaining === null || remaining === undefined) remaining = (observed || {}).observed_remaining_pct;
    if (remaining === null || remaining === undefined) {
      let usedUsd = (observed || {}).used_usd;
      if (usedUsd === null || usedUsd === undefined) usedUsd = accountSpec.local_spend_usd ?? 0.0;
      remaining = Math.max(0.0, full - (100.0 * Number(usedUsd || 0.0)) / cap);
    }
    const expiryHours = expires !== null && expires > now ? (expires - now) / HOUR_MS : null;
    Object.assign(row, {
      known: true,
      remaining,
      reset_hours: INF,
      end_hours: expiryHours !== null ? expiryHours : INF,
      expiry_hours: expiryHours,
      target_remaining: 0.0,
      reset_at: null,
    });
    return row;
  }
  if (observed === null || observed === undefined || hours === null || hours === undefined) return row;
  // Percentages are of one account's allowance; a pool is its members' windows, each one account's (poolRow).
  const full = 100.0;
  row.full = full;
  let remaining = observed.remaining_pct_before_reset;
  if (remaining === null || remaining === undefined) {
    remaining = observed.observed_remaining_pct;
    row.stale = row.stale || (remaining !== null && remaining !== undefined);
  }
  let seconds = observed.seconds_until_reset;
  const naturalReset = parseTime(observed.resets_at);
  if ((seconds === null || seconds === undefined) && naturalReset !== null) seconds = (naturalReset - now) / 1000;
  const startsOnFirstUse = row.short || accountSpec.family === "antigravity" || Boolean(spec.starts_on_first_use);
  if (startsOnFirstUse && remaining === 100 && (seconds === null || seconds === undefined) && (observed.resets_at === null || observed.resets_at === undefined)) {
    // An unstarted rolling window (used_pct == 0, resets_at == null) has full window capacity ready once its observation passed.
    seconds = hours * 3600;
    row.stale = false;
    row.unstarted = true;
  } else if (startsOnFirstUse && remaining === 100) {
    row.unstarted = true;
  }
  const expectedHours = expectedResetAt !== null && expectedResetAt > now ? (expectedResetAt - now) / HOUR_MS : null;
  if (expectedHours !== null && seconds !== null && seconds !== undefined) {
    row.natural_reset_hours = seconds / 3600;
    row.expected_reset_at = new Date(expectedResetAt).toISOString();
    seconds = Math.min(seconds, expectedHours * 3600);
  }
  if (remaining === null || remaining === undefined || seconds === null || seconds === undefined) return row;
  let endHours = seconds / 3600;
  const expiryHours = expires !== null && expires > now ? (expires - now) / HOUR_MS : null;
  if (expiryHours !== null) endHours = Math.min(endHours, expiryHours);
  Object.assign(row, {
    known: true,
    remaining,
    reset_hours: seconds / 3600,
    end_hours: endHours,
    expiry_hours: expiryHours,
    target_remaining: full * Math.min(1.0, endHours / hours),
    reset_at: observed.resets_at === undefined ? null : observed.resets_at,
  });
  if (observed.held) {
    // A pool member that cannot take a turn (`turnWindows`): its own window's state is what comes back (`afterReset`).
    row.held = { window: observed.held.window, own: windowState(wid, spec, observed.held.own, accountSpec, now, shortHours, accountStale, expectedResetAt) };
  }
  return row;
}

/**
 * The same allowance once it renews: in full. `startHours` anchors the candidate's start when another window defers past this
 * window's reset. null when no reset was observed, the reading is stale or predicted, or the plan ends first. A pool renews
 * member by member (`afterResetPool`); `holds` is the caller's test of a renewed state (does it hold the work): the first renewal
 * that gives quota back and holds the work is the answer, else the last.
 */
export function afterReset(state, hours, { startHours = null, holds = null } = {}) {
  if (state.members && state.members.length > 0) return afterResetPool(state, hours, startHours, holds);
  const wait = state.reset_hours;
  if (state.unstarted) return null; // an unstarted rolling window has no observed reset timestamp
  if (state.expected_reset_at && wait < (state.natural_reset_hours ?? wait)) return null; // a prediction never authorizes an imagined refill
  if (wait <= 0 || wait === INF || state.stale) return null;
  const at = startHours === null ? wait : Math.max(wait, Number(startHours));
  const expiry = state.expiry_hours;
  const left = expiry === null || expiry === undefined ? null : expiry - at;
  if (left !== null && left <= 0) return null;
  const own = state.held && state.held.own;
  // A held pool member comes back with what this window of its own has left, its reset still ahead.
  if (own && own.known && own.remaining > 0 && own.reset_hours > at) return { ...own, deferred_hours: at };
  const end = left === null ? state.hours : Math.min(state.hours, left);
  const full = state.full ?? 100.0;
  const renewed = {
    ...state,
    remaining: full,
    reset_hours: at + state.hours,
    end_hours: end,
    target_remaining: full * Math.min(1.0, end / state.hours),
    deferred_hours: at,
    expiry_hours: left,
  };
  delete renewed.held;
  return renewed;
}

function afterResetPool(state, hours, startHours, holds) {
  const renewals = new Map();
  for (const m of state.members) if (m.known) renewals.set(m.position, afterReset(m, hours, { startHours }));
  const base = {};
  for (const k of ["id", "hours", "short"]) if (k in state) base[k] = state[k];
  let last = null;
  const instants = [...new Set([...renewals.values()].filter((r) => r !== null).map((r) => r.deferred_hours))].sort((a, b) => a - b);
  for (const at of instants) {
    const members = state.members.map((m) => {
      const r = m.known ? renewals.get(m.position) : null;
      if (r !== null && r !== undefined && r.deferred_hours <= at) return { ...r, label: m.label, position: m.position };
      if (m.known) return { ...m, start_offset_hours: at };
      return m;
    });
    last = { ...poolRow({ ...base, stale: false }, members), deferred_hours: at };
    if (last.remaining > state.remaining + 1e-9 && (holds === null || holds(last))) return last;
  }
  return last;
}
