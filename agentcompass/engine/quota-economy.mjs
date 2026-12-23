// Vendored from akiiwa-games/magpie-agentcompass-router src/quota-economy.js at 123e529dc62c220c8ff7d9ab974fec02792bb651 (MIT), itself ported from AgentCompass.
// Only the import paths differ from the source; regenerate with scripts/vendor_engine.mjs rather than edit.
/**
 * Quota economy and pricing (`quota_economy.py`): the usd rates a candidate's work spends, one window on its own clock, and the
 * price of the quota a candidate spends, task-adjusted by the window's pressure.
 *
 *   window recovery   capacity C, used U, elapsed fraction e of the period: the line C * e is the pace at which the period's
 *                     capacity just runs out
 *   pace cost         the clock of the window scaled by sqrt(S / S0) (S the spend, S0 the anchor's reference spend of one
 *                     standard task): health = (time left / (time left + room))^2, the squared pressure of the remaining quota
 *                     against the remaining clock; the cost is the task's continuity demand times that pressure
 *   quota price       the cost of one more dollar at zero draw (the limit of cost / spend), priced per window
 *   pace slack        1 - time left - used: positive when the window has more quota than its clock needs
 *
 * Only long reset-period windows are priced; 5-hour windows keep their feasibility role in candidate-eval. Not carried:
 * fast-mode variants (a vendor service tier is a worker-launch setting; the gateway has none to offer) and cadence windows
 * (a rolling dispatch count the launcher keeps).
 *
 * Pure ES2022 module with zero external or Node-only dependencies (Bun and Magpie's `moejs`).
 */

import { canonicalModel, pyRound } from "./catalog.mjs";
import { readingEffort } from "./axis-scores.mjs";
import { FIVE_AXIS_ANCHOR } from "./reference-data.mjs";
import { capacityUsd } from "./quota-pools.mjs";

const INF = Number.POSITIVE_INFINITY;
const roundTo = (v, n) => (v === null || v === undefined ? null : pyRound(v, n));

/** Percent of the window this bundle spends per worker-hour, or null when the window has no cited capacity. */
export function unitRate(spec, wid, model, info) {
  const capacity = capacityUsd(spec, wid);
  const usd = info ? info.usd_per_hour : null;
  if (capacity && usd) return (100 * usd * windowWeight(spec, wid, model)) / capacity;
  return usdUnpriced(model, info) ? 0.0 : null;
}

export function usdUnpriced(model, info) {
  return !info || info.usd_per_hour === null || info.usd_per_hour === undefined;
}

export function modelUsdPerHour(model, info) {
  const usd = info ? info.usd_per_hour : null;
  return usd === null || usd === undefined ? 0.0 : Number(usd);
}

/** Expected API-equivalent task budget in USD for `hours` active worker-hours. */
export function bundleTaskUsd(spec, model, hours, info, contextBurn = 1.0) {
  if (spec.unlimited || spec.unmetered) return 0.0;
  return hours * modelUsdPerHour(model, info) * contextBurn;
}

/** The effort a bundle is scored at: its own, else its model's `fixed_effort`. */
export function scoringEffort(bundle, info) {
  return (bundle && bundle.effort) || (info && info.fixed_effort) || null;
}

/**
 * `[multiplier, basis]` of the time a task takes this model at `effort`; `[null, null]` when the data has none. An effort off the
 * scale, and a bundle that names no effort, read the effort the data declares (`readingEffort`).
 */
export function durationAt(info, effort) {
  const state = (info || {}).five_axis || {};
  const five = state.duration || {};
  const key = readingEffort(state, effort);
  const mult = (five.by_effort || {})[key];
  if (typeof mult === "number" && Number.isFinite(mult) && mult > 0) return [Number(mult), (five.basis_by_effort || {})[key] || {}];
  return [null, null];
}

/** The window's weight for this model: metered quota dollars per list-price dollar; an undeclared weight leaves spend unchanged. */
export function windowWeight(spec, wid, model) {
  const row = ((spec && spec.quota_weights) || {})[model] || {};
  const entry = row[wid] ?? row["*"];
  return entry === undefined ? 1.0 : entry;
}

/** The name a quota family's weights are keyed by: the model itself when the family declares weights for it, else its canonical name. */
export function weightModel(spec, model, fleet) {
  if (!spec || !spec.quota_weights || Object.keys(spec.quota_weights).length === 0 || !model || model in spec.quota_weights) return model;
  return canonicalModel(model, fleet.aliases, fleet.models, fleet.families, [], fleet.providerNames);
}

/** The quota source an account draws on: itself unless the fleet declares it pooled onto another. */
export function quotaSource(account, accounts) {
  const declared = ((accounts && accounts.accounts) || {})[account];
  const src = declared && typeof declared.quota_source === "string" ? declared.quota_source : null;
  const top = ((accounts && accounts.quota_sources) || {})[account];
  const named = src || (typeof top === "string" ? top : null);
  return named && named !== account ? named : account;
}

/** The overlay spec of an account: the weights of its effective quota family. */
export function servingSpec(account, accounts) {
  const specs = (accounts && accounts.accounts) || {};
  return specs[account] || specs[quotaSource(account, accounts)] || {};
}

// ---------------------------------------------------------------------------- one window on its own clock

/** One quota window on its own clock; null when it is unreadable. */
export function fiveAxisWindowRecovery(state, capUsd) {
  if (!capUsd || capUsd <= 0 || !state || !state.known) return null;
  const full = Number(state.full ?? 100.0) || 100.0;
  const poolCap = capUsd * (full / 100.0);
  const remPct = Number(state.remaining ?? full);
  const usedUsd = Math.max(0.0, ((full - remPct) / 100.0) * capUsd);
  const hours = state.hours;
  const resetH = state.reset_hours;
  if (hours === null || hours === undefined || resetH === null || resetH === undefined || hours === INF || resetH === INF || Number(hours) <= 0) {
    return { capacity_usd: poolCap, used_usd: usedUsd, elapsed_frac: 0.0, line_now_usd: 0.0, period_hours: null, reset_hours: INF, unstarted: false };
  }
  const L = Number(hours);
  if (state.unstarted && usedUsd <= 1e-9) {
    return { capacity_usd: poolCap, used_usd: 0.0, elapsed_frac: 0.0, line_now_usd: 0.0, period_hours: L, reset_hours: L, unstarted: true };
  }
  const tau = Math.max(0.0, Math.min(L, Number(resetH)));
  const elapsed = (L - tau) / L;
  return { capacity_usd: poolCap, used_usd: usedUsd, elapsed_frac: elapsed, line_now_usd: poolCap * elapsed, period_hours: L, reset_hours: tau, unstarted: false };
}

/** Squared pressure for a clock (actual or task-adjusted) and remaining quota, both dimensionless. */
export function healthFactor(timeLeft, room) {
  return room > 0 ? (timeLeft / (timeLeft + room)) ** 2 : 1.0;
}

/**
 * The pressure a task puts on one window's member, at a spend `spendUsd` of this window, `taskHours` long. Each segment's clock
 * is scaled by sqrt(S / S0) before the pressure is computed; only the physical draw takes `share`. The unscaled clock still drives
 * the health and the pace diagnostics.
 */
export function fiveAxisPaceCost(rec, spendUsd, taskHours, stepSd, { referenceSpend, startOffsetHours = 0.0, share = 1.0 }) {
  if (referenceSpend <= 0) throw new Error("Quota pricing requires a positive reference spend.");
  const spend = Math.max(0.0, spendUsd);
  const draw = spend * share;
  const hours = Math.max(0.0, taskHours);
  const period = rec.period_hours;
  const used = Math.min(1.0, rec.used_usd / rec.capacity_usd);
  const delay = rec.unstarted ? 0.0 : Math.max(0.0, startOffsetHours);
  // Non-resetting balances have no expiry discount. A rolling seat consumes one count instantly.
  const left = period ? Math.min(period, Math.max(0.0, rec.reset_hours - delay)) : null;
  const timeLeft = period ? left / period : 1.0;
  const room = 1 - used;
  let first = 1.0;
  const slack = 1 - timeLeft - used;
  let before = draw;
  let endUsed;
  let endElapsed;
  if (period && hours > left) {
    // Uniform burn splits S and S0 in the same proportion; every later segment starts fresh.
    first = left / hours;
    before = draw * first;
    const tail = ((hours - left) % period) || period;
    endUsed = ((draw * (tail / hours)) / rec.capacity_usd);
    endElapsed = tail / period;
  } else {
    endUsed = used + draw / rec.capacity_usd;
    endElapsed = period ? 1 - timeLeft + hours / period : 0.0;
  }
  const pressure = (scale) => first * healthFactor(timeLeft * scale, room) + (1 - first) * healthFactor(scale, 1.0);
  const ratio = spend / referenceSpend;
  const effective = spend ? pressure(Math.sqrt(ratio)) : 0.0;
  const cost = stepSd * effective;
  let price;
  if (spend) {
    price = cost / spend;
  } else if (first && !room) {
    price = null; // no room to quote, even for the overview's zero-demand probe
  } else {
    // Limit of Q/S at zero draw, averaged over the same current and fresh segments.
    const slope = room ? (timeLeft / room) ** 2 : 0.0;
    price = (stepSd * (first * slope + (1 - first))) / referenceSpend;
  }
  return {
    health_factor: pressure(1.0),
    spend_ratio: ratio,
    effective_pressure: effective,
    cost,
    quota_price: price,
    pace_slack: slack,
    over_start: Math.max(0.0, -slack),
    over_end: Math.max(0.0, Math.min(1.0, endUsed) - endElapsed),
    spend_before: before,
    spend_after: draw - before,
  };
}

/** One pool member's row in a capacity or report block, by its position alone. */
export function memberView(m, rec, terms) {
  return {
    position: m.position ?? null,
    capacity_usd: roundTo(rec.capacity_usd, 2),
    used_usd: roundTo(rec.used_usd, 2),
    reset_in_hours: rec.reset_hours === INF ? null : roundTo(rec.reset_hours, 2),
    ...Object.fromEntries(Object.entries(terms).map(([k, v]) => [k, roundTo(v, k === "quota_price" || k === "cost" ? 6 : 4)])),
  };
}

/** The window as one record: the record itself, or for a pool its members' summed capacity and use, the pool's own reset and period. */
export function poolRecord(st, cap, recs) {
  if (!st.members || st.members.length === 0) return recs[0][1];
  const known = st.members.filter((m) => m.known).map((m) => fiveAxisWindowRecovery(m, cap)).filter((r) => r !== null);
  const reset = st.reset_hours;
  const hours = st.hours;
  const period = hours === null || hours === undefined || hours === INF ? null : Number(hours);
  const tau = reset === null || reset === undefined || reset === INF || period === null ? INF : Math.max(0.0, Math.min(period, Number(reset)));
  return {
    capacity_usd: known.reduce((s, r) => s + r.capacity_usd, 0),
    used_usd: known.reduce((s, r) => s + r.used_usd, 0),
    line_now_usd: known.reduce((s, r) => s + r.line_now_usd, 0),
    period_hours: period,
    reset_hours: tau,
    unstarted: known.every((r) => r.unstarted),
  };
}

// ---------------------------------------------------------------------------- the economy of one plan

/** The economy of one plan: the windows its eligible candidates draw, and each window's members' pace. */
export class FiveAxisEconomy {
  constructor(pool, accounts, task, extra = []) {
    this.stepSd = Number(task.five_axis_continuity);
    this.referenceSpend = Number(task.hours) * FIVE_AXIS_ANCHOR.usd_per_hour;
    this.entries = [];
    this.points = new Map();
    this.wkeyParts = new Map();
    const drawn = new Map();
    for (const c of [...pool, ...extra]) {
      const qsrc = quotaSource(c.bundle.account, accounts);
      const states = {};
      for (const [wid, [, st, cap]] of Object.entries(c._five_window_states || {})) states[wid] = [st, cap];
      if (Object.keys(states).length === 0) continue;
      const wSpend = c._five_window_spend;
      const spend = wSpend !== undefined && wSpend !== null ? Number(wSpend) : Number(c.expected_usd || 0.0);
      const spec = servingSpec(c.bundle.account, accounts);
      const model = weightModel(spec, c.bundle.model, accounts);
      const windowSpend = {};
      for (const wid of Object.keys(states)) windowSpend[wid] = spend * windowWeight(spec, wid, model);
      const entry = { cand: c, qsrc, startable: !c._five_long_wait, states, windowSpend, fit: Number(c.components.fit || 0.0) };
      this.entries.push(entry);
      for (const wid of Object.keys(states)) {
        const wkey = `${qsrc}\u0001${wid}`;
        this.wkeyParts.set(wkey, [qsrc, wid]);
        if (!drawn.has(wkey)) drawn.set(wkey, []);
        drawn.get(wkey).push(entry);
      }
    }
    for (const [wkey, rows] of drawn) {
      const startable = rows.filter((e) => e.startable);
      this.points.set(wkey, startable.length > 0 ? startable : rows);
    }
  }

  /** The member records of one window of one candidate: `[member, recovery, share of the draw]`. */
  memberRecords(st, cap, spend) {
    if (!st.members || st.members.length === 0) {
      const rec = fiveAxisWindowRecovery(st, cap);
      return rec === null ? [] : [[st, rec, 1.0]];
    }
    const known = st.members.filter((m) => m.known);
    const notHeld = known.filter((m) => !m.held);
    const serving = notHeld.length > 0 ? notHeld : known;
    const split = new Map(shares(st, cap > 0 ? (100.0 * spend) / cap : 0.0));
    return serving.map((m) => [m, fiveAxisWindowRecovery(m, cap), split.get(m) ?? 0.0]);
  }

  /** Average each member's task-adjusted pressure over the members of one window: `[row, per-member terms]`. */
  priceWindow(recs, spend, hours, offset = 0.0) {
    const reference = this.referenceSpend;
    const terms = recs.map(([m, rec, share]) =>
      fiveAxisPaceCost(rec, spend, hours, this.stepSd, {
        referenceSpend: reference,
        startOffsetHours: Math.max(offset, m.start_offset_hours ?? 0.0),
        share,
      }),
    );
    const mean = (key) => terms.reduce((s, t) => s + t[key], 0.0) / terms.length;
    const sum = (key) => terms.reduce((s, t) => s + t[key], 0.0);
    const effective = mean("effective_pressure");
    const cost = this.stepSd * effective;
    const price = terms.some((t) => t.quota_price === null) ? null : mean("quota_price");
    const row = {
      cost,
      opportunity_cost: cost,
      step_sd: this.stepSd,
      reference_spend: reference,
      health_factor: mean("health_factor"),
      spend_ratio: terms[0].spend_ratio,
      effective_pressure: effective,
      quota_price: price,
      pace_slack: mean("pace_slack"),
      need_start: mean("over_start"),
      need_end: mean("over_end"),
      spend_before_reset: sum("spend_before"),
      spend_after_reset: sum("spend_after"),
    };
    return [row, terms];
  }

  /** One block per priced window for the plan's `system.quota_windows`: its state and its pace now. */
  report() {
    const out = [];
    const keys = [...this.points.keys()].sort((p, q) => {
      const [pa, pw] = this.wkeyParts.get(p);
      const [qa, qw] = this.wkeyParts.get(q);
      return pa < qa ? -1 : pa > qa ? 1 : pw < qw ? -1 : pw > qw ? 1 : 0;
    });
    for (const wkey of keys) {
      const [qsrc, wid] = this.wkeyParts.get(wkey);
      const points = this.points.get(wkey);
      const [st, cap] = points[0].states[wid];
      const recs = this.memberRecords(st, cap, 0.0);
      if (recs.length === 0) continue;
      const fits = points.filter((p) => p.windowSpend[wid] > 0).map((p) => p.fit);
      const best = fits.length > 0 ? Math.max(...fits) : 0.0;
      const [quote, raw] = this.priceWindow(recs, 0.0, 0.0);
      const agg = poolRecord(st, cap, recs);
      const period = agg.period_hours;
      out.push({
        label: `${qsrc}/${wid}`,
        quota_source: qsrc,
        window: wid,
        capacity_usd: roundTo(agg.capacity_usd, 2),
        used_usd: roundTo(agg.used_usd, 2),
        recovery_line_usd: roundTo(agg.line_now_usd, 2),
        period_hours: period === null ? null : roundTo(period, 2),
        elapsed_hours: period === null ? null : roundTo(period - agg.reset_hours, 2),
        reset_in_hours: agg.reset_hours === INF ? null : roundTo(agg.reset_hours, 2),
        need_probability: roundTo(quote.need_start, 4),
        health_factor: roundTo(quote.health_factor, 6),
        quota_price: quote.quota_price === null ? null : roundTo(quote.quota_price, 6),
        best_fit: roundTo(best, 4),
        candidates: points.length,
        ...(st.members && st.members.length > 0
          ? {
              members: recs.map(([m, rec], i) =>
                memberView(m, rec, {
                  need_probability: raw[i].over_start,
                  quota_price: raw[i].quota_price,
                  health_factor: raw[i].health_factor,
                }),
              ),
            }
          : {}),
      });
    }
    return out;
  }
}

/** Shares of a work over the members of a pool (`quota_pools.shares`), in percent of one account. */
function shares(state, amount) {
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

const PRIVATE_KEYS = [
  "_five_axis_windows",
  "_five_window_states",
  "_five_econ_hours",
  "_five_chain_hours",
  "_five_context_burn",
  "_five_short_reasons",
  "_five_long_wait",
  "_five_window_spend",
  "_five_blind_msg",
];

/**
 * The quota economy of a plan: each eligible candidate's spend is priced on each of its windows (the binding one sets its
 * `capacity`, `expected_pct` and `chain_pct`), and its cost is the continuity demand times the pressure its draw puts on the window.
 * Sets `economy`, the cost and pace components and `five_axis_price` on each eligible candidate; returns the plan's per-window report.
 */
export function applyFiveAxisEconomy(candidates, eligible, task, accounts, policy, pool = null) {
  const econ = new FiveAxisEconomy(pool === null ? eligible : pool, accounts, task);
  const baseHours = Math.max(1e-6, Number(task.hours || 0.0));

  function evalWindows(c, wStates, ownQsrc, baseSpend, baseChainUsd, econH) {
    const rows = [];
    const spec = servingSpec(c.bundle.account, accounts);
    const model = weightModel(spec, c.bundle.model, accounts);
    for (const [wid, [, st, capUsdW]] of Object.entries(wStates)) {
      const weight = windowWeight(spec, wid, model);
      const spend = baseSpend * weight;
      const chainUsd = baseChainUsd * weight;
      const recs = econ.memberRecords(st, capUsdW, spend);
      const rec = recs.length > 0 ? poolRecord(st, capUsdW, recs) : null;
      if (rec === null) continue;
      const rem = st.remaining;
      const remUsd = (rem * capUsdW) / 100.0;
      const stepPct = capUsdW > 0 ? (100.0 * spend) / capUsdW : 0.0;
      const chainPct = capUsdW > 0 ? (100.0 * chainUsd) / capUsdW : 0.0;
      const resetH = rec.reset_hours;
      const endH = st.end_hours;
      const period = rec.period_hours;
      const row = {
        window: wid,
        quota_source: ownQsrc,
        short: Boolean(st.short),
        unstarted: Boolean(rec.unstarted),
        remaining: rem,
        full: st.full,
        after: rem - stepPct,
        step_pct: stepPct,
        chain_pct: chainPct,
        capacity_usd: roundTo(capUsdW, 2),
        remaining_usd: roundTo(remUsd, 2),
        expected_quota_usd: spend,
        chain_quota_usd: roundTo(chainUsd, 2),
        after_usd: roundTo(remUsd - spend, 2),
        used_usd: roundTo(rec.used_usd, 2),
        line_now_usd: roundTo(rec.line_now_usd, 2),
        period_hours: period === null ? null : roundTo(period, 2),
        elapsed_hours: period === null ? null : roundTo(period - resetH, 2),
        reset_hours: resetH === INF ? null : resetH,
        end_hours: endH === INF ? null : endH,
        expires_first: endH < resetH,
        stale: st.stale,
        priced: false,
        cost: 0.0,
        opportunity_cost: 0.0,
        pace_slack: 0.0,
      };
      for (const k of ["natural_reset_hours", "expected_reset_at"]) if (k in st) row[k] = st[k];
      if (spend > 0) {
        const [terms, gots] = econ.priceWindow(recs, spend, econH, st.start_offset_hours ?? 0.0);
        Object.assign(row, { priced: true }, terms);
        if (st.members && st.members.length > 0) {
          row.members = recs.map(([m, mRec, share], i) =>
            memberView(m, mRec, {
              quota_price: gots[i].quota_price,
              need_start: gots[i].over_start,
              health_factor: gots[i].health_factor,
              effective_pressure: gots[i].effective_pressure,
              cost: gots[i].cost / gots.length,
              spend_quota_usd: spend * share,
            }),
          );
        }
      }
      rows.push(row);
    }
    if (rows.length === 0) return null;
    // max(rows, key=(cost, not short, -after)): the first of the greatest
    const key = (r) => [r.cost, r.short ? 0 : 1, -r.after];
    let binding = rows[0];
    for (const r of rows.slice(1)) {
      const a = key(r);
      const b = key(binding);
      if (a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] > b[2])))) binding = r;
    }
    const priced = rows.filter((r) => r.priced);
    // A candidate with binding cost reports the binding window's pace; a free one, the most pressed window's (a slack can be
    // negative: the largest of them, as Python's `max(..., default=0.0)` gives).
    const slacks = priced.map((r) => r.pace_slack);
    const paceSlack = binding.cost > 0.0 ? binding.pace_slack : slacks.length > 0 ? Math.max(...slacks) : 0.0;
    const needEnds = priced.map((r) => r.need_end);
    const needEndMax = needEnds.length > 0 ? Math.max(...needEnds) : 0.0;
    return [
      binding,
      {
        windows: priced.map((r) => ({
          quota_source: r.quota_source,
          window: r.window,
          capacity_usd: r.capacity_usd,
          used_usd: r.used_usd,
          period_hours: r.period_hours,
          elapsed_hours: r.elapsed_hours,
          cost: r.cost,
          quota_price: r.quota_price,
          step_sd: r.step_sd,
          reference_spend: r.reference_spend,
          health_factor: r.health_factor,
          spend_ratio: r.spend_ratio,
          effective_pressure: r.effective_pressure,
          need_start: r.need_start,
          need_end: r.need_end,
          spend_before_reset: r.spend_before_reset,
          spend_after_reset: r.spend_after_reset,
          spend_usd: r.expected_quota_usd,
          spend_unit: "quota_equivalent_usd",
          reset_in_hours: r.reset_hours === null ? null : roundTo(r.reset_hours, 2),
          ...(r.members ? { members: r.members } : {}),
        })),
        cost: binding.cost,
        pace_slack: paceSlack,
        need_end_max: needEndMax,
        binding_window: binding.priced ? binding.window : null,
      },
    ];
  }

  function price(c, wStates, ownQsrc, spend, chainUsd, econH) {
    const got = evalWindows(c, wStates, ownQsrc, spend, chainUsd, econH);
    const [binding, summary] = got || [null, { windows: [], cost: 0.0, pace_slack: 0.0, need_end_max: 0.0, binding_window: null }];
    if (binding !== null) {
      c.capacity = binding;
      c.expected_pct = roundTo(binding.step_pct, 2);
      c.chain_pct = roundTo(binding.chain_pct, 2);
    }
    const cost = Number(summary.cost);
    c.economy = summary;
    c.components.opportunity_cost = cost;
    c.components.pace_slack = Number(summary.pace_slack);
    c.components.quota_price = binding && binding.priced ? binding.quota_price : 0.0;
    c.components.need_probability = binding && binding.priced ? binding.need_start : 0.0;
    c.components.need_probability_end = summary.need_end_max;
    const resets = summary.windows.map((w) => w.reset_in_hours).filter((h) => h !== null);
    c.components.earliest_reset_hours = resets.length > 0 ? Math.min(...resets) : null;
    if (c.five_axis_price && typeof c.five_axis_price === "object") {
      Object.assign(c.five_axis_price, {
        cost,
        quota_price: c.components.quota_price,
        need_probability: c.components.need_probability,
        need_probability_end: c.components.need_probability_end,
      });
    }
  }

  for (const c of [...eligible]) {
    const wStates = c._five_window_states || {};
    const ownQsrc = quotaSource(c.bundle.account, accounts);
    const wSpendOverride = c._five_window_spend;
    const econH = Number(c._five_econ_hours || baseHours);
    const stepUsd = wSpendOverride !== undefined && wSpendOverride !== null ? Number(wSpendOverride) : Number(c.expected_usd || 0.0);
    const chainUsd = Number(c.chain_usd || stepUsd);
    price(c, wStates, ownQsrc, stepUsd, chainUsd, econH);
  }
  const report = econ.report();
  for (const c of candidates) for (const priv of PRIVATE_KEYS) delete c[priv];
  return report;
}
