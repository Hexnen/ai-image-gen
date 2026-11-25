// UX phase 3 (I-6) "Portfel": the numbers of the money meter. Pure (no Foundry): tested in dev/test-ui-kit.mjs.
// The live inputs come from ui-kit/live.mjs (liveWallet); other windows may build the input themselves.
import { capOf, evaluateLimits, moneyDecimals } from "../gen-rules.mjs";

/** The main limit the meter is drawn against (the hub's Budżet: hub-model.mjs MAIN_LIMIT). */
export const WALLET_MAIN = "monthly";

/** Batch statuses whose estimate is still committed (not booked yet). Same set as limits.mjs pendingBatchCost. */
export const COMMITTED_STATUSES = Object.freeze(["pending", "cancelling", "submitting"]);

/**
 * Committed spend of batch records: for every batch still running, its reserved estimate (`estimatedCost`, set when
 * it was submitted: learned cost with margin, or the price table) minus what its ingest has already booked
 * (`ingest.cost`). The exact rule the budget limits use (limits.mjs pendingBatchCost), as a pure function.
 * Note: the live limit check ALSO counts this client's Fast requests in flight; use liveWallet() for that total.
 * @param {object[]} records batch records (batch/record.mjs listBatches())
 * @returns {number} USD
 */
export function committedFromBatches(records = []) {
  let sum = 0;
  for (const r of records ?? []) {
    if (!r || !COMMITTED_STATUSES.includes(r.status)) continue;
    sum += Math.max(0, (Number(r.estimatedCost) || 0) - (Number(r.ingest?.cost) || 0));
  }
  return sum;
}

const pos = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

/**
 * An order (the run about to be paid) in one shape. A plain number is the cost.
 * bugfix L-7: `requests` (optional) = the requests the run really sends, each {cost, count, batch}: the per-image and
 * batch-size limits are then checked per request, as the send does (generate-flow / batch reserveBudget: one image =
 * the request's cost / count), and the daily / monthly limits on the whole order.
 * @param {number|{cost?:number, perImage?:number, count?:number, mode?:string, source?:string, n?:number,
 *   requests?:{cost:number, count?:number, batch?:boolean}[]}} o
 * @returns {{cost:number, perImage:number, count:number, mode:"fast"|"batch"|"", source:"learned"|"table"|"", n:number,
 *   requests:{cost:number, count:number, batch:boolean}[]}}
 */
export function normalizeOrder(o) {
  if (o === null || o === undefined || o === "") return { cost: 0, perImage: 0, count: 1, mode: "", source: "", n: 0, requests: [] };
  if (typeof o !== "object") return { cost: pos(o), perImage: 0, count: 1, mode: "", source: "", n: 0, requests: [] };
  const count = Math.max(1, Math.floor(Number(o.count) || 1));
  const mode = o.mode === "batch" ? "batch" : o.mode === "fast" || o.mode === "sync" ? "fast" : "";
  const source = o.source === "learned" ? "learned" : o.source === "table" ? "table" : "";
  const requests = (Array.isArray(o.requests) ? o.requests : []).filter((r) => r && typeof r === "object")
    .map((r) => ({ cost: pos(r.cost), count: Math.max(1, Math.floor(Number(r.count) || 1)), batch: !!r.batch }));
  return { cost: pos(o.cost), perImage: pos(o.perImage), count, mode, source, n: Math.max(0, Math.floor(Number(o.n) || 0)), requests };
}

/**
 * bugfix L-7: which limit stops an order. With `requests`: the per-image and batch-size limits per request (the first
 * request that breaks one), then daily / monthly on the whole order; without: one evaluateLimits for the order.
 */
function orderBlock(o, usage, committed, limits) {
  const lim = limits ?? {};
  const spend = { day: pos(usage.day), month: pos(usage.month) };
  if (!o.requests.length) {
    return evaluateLimits({ est: o.cost, count: o.count, batch: o.mode === "batch", perImage: o.perImage || undefined,
      usage: spend, committed, limits: lim });
  }
  for (const r of o.requests) {
    const b = evaluateLimits({ est: r.cost, count: r.count, batch: r.batch, limits: { perRequest: lim.perRequest, batchSize: lim.batchSize } });
    if (b) return b;
  }
  return evaluateLimits({ est: o.cost, count: o.count, usage: spend, committed, limits: { daily: lim.daily, monthly: lim.monthly } });
}

/**
 * State of the money meter: spent this period, committed in running jobs and this order, against the ONE main limit.
 * @param {object} p
 * @param {{day?:number, month?:number}} p.usage   booked spend (limits.mjs getUsage)
 * @param {object} p.limits     raw limit settings {monthly, daily, perRequest, batchSize} (0 / empty = none)
 * @param {number} [p.committed] estimates not booked yet (requests in flight + running batches)
 * @param {number|object} [p.order] the run about to be paid (see normalizeOrder); 0 = no order (hub view)
 * @param {"monthly"|"daily"} [p.main] the limit drawn as the bar (default monthly)
 * @returns {{
 *   main:string, hasCap:boolean, cap:number, spent:number, committed:number, order:object, used:number, total:number,
 *   remaining:number|null, after:number|null, over:number, decimals:number,
 *   bar:{spent:number, committed:number, order:number}, overflow:boolean,
 *   state:"none"|"ok"|"warn"|"over", block:null|object, day:{spent:number, cap:number|null}
 * }}
 *   remaining = cap - spent - committed (before this order); after = remaining - order; over = how much the total
 *   goes past the cap (0 when it fits); bar = segment widths in % of the cap (cumulative, clamped to 100);
 *   block = evaluateLimits() for this order (which limit, incl. daily / per image / batch size, would stop it).
 */
export function walletState({ usage = {}, limits = {}, committed = 0, order = 0, main = WALLET_MAIN } = {}) {
  const which = main === "daily" ? "daily" : "monthly";
  const spent = pos(which === "daily" ? usage.day : usage.month);
  const c = pos(committed);
  const o = normalizeOrder(order);
  const capRaw = capOf(limits?.[which]);
  const hasCap = Number.isFinite(capRaw);
  const cap = hasCap ? capRaw : 0;
  const used = spent + c;
  const total = used + o.cost;
  const remaining = hasCap ? Math.max(0, cap - used) : null;
  const after = hasCap ? cap - total : null;
  const over = hasCap ? Math.max(0, total - cap) : 0;

  let bar = { spent: 0, committed: 0, order: 0 };
  if (hasCap) {
    // cumulative edges rounded once, widths = their differences: the segments never add up past 100 %
    const r1 = (v) => Math.round(Math.max(0, v) * 10) / 10;
    const edge = (v) => r1(Math.min(100, (v / cap) * 100));
    const e1 = edge(spent);
    const e2 = edge(spent + c);
    const e3 = edge(total);
    bar = { spent: e1, committed: r1(e2 - e1), order: r1(e3 - e2) };
  }

  let state = "none";
  if (hasCap) {
    const full = o.cost > 0 ? total > cap : used >= cap; // with an order: the limit check's rule (strictly over)
    state = full ? "over" : total / cap >= 0.8 ? "warn" : "ok";
  }

  const block = o.cost > 0 || o.count > 1 ? orderBlock(o, usage, c, limits) : null;

  const dayCap = capOf(limits?.daily);
  return {
    main: which, hasCap, cap, spent, committed: c, order: o, used, total, remaining, after, over,
    decimals: moneyDecimals([spent, c, o.cost, cap, remaining ?? 0, over]),
    bar, overflow: hasCap && total > cap, state, block,
    day: { spent: pos(usage.day), cap: Number.isFinite(dayCap) ? dayCap : null }
  };
}
