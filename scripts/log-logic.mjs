// Call-log summary rules that do not need Foundry (F20). Testable in Node.
import { isFreeEntry } from "./call-log-free.mjs";

/**
 * The plural category of a count in a language ("one" / "few" / "many" / "other", Intl.PluralRules), for lang keys
 * like `AIIMG.Log.CallsN.<form>`: Polish 1 wywołanie, 2-4 / 22-24 wywołania, 0 / 5-21 / 25+ wywołań.
 * @param {number} n
 * @param {string} lang  e.g. "pl", "en"
 * @param {(form:string) => boolean} [has]  is there a text for this form? (missing "few"/"many" fall back to "other")
 */
export function pluralForm(n, lang = "en", has = () => true) {
  let form = "other";
  try { form = new Intl.PluralRules(lang || "en").select(Number(n) || 0); } catch { form = Number(n) === 1 ? "one" : "other"; }
  return has(form) ? form : "other";
}

/**
 * Spend chips "Dziś $X / $Y", "Miesiąc $X / $Y": booked spend (the counters the limits check) against each limit.
 * `committed` (batches in flight) is part of what the limit check adds, so `left` subtracts it too.
 * A limit of 0 means "no limit" (then pct/left are null).
 * @returns {{key:"day"|"month", spent:number, limit:number, committed:number, left:number|null, pct:number, level:"ok"|"near"|"over"|"none"}[]}
 */
export function budgetChips({ day = 0, month = 0, committed = 0, dailyLimit = 0, monthlyLimit = 0 } = {}) {
  const chip = (key, spent, limit) => {
    const s = Math.max(0, Number(spent) || 0);
    const c = Math.max(0, Number(committed) || 0);
    const l = Math.max(0, Number(limit) || 0);
    if (!l) return { key, spent: s, limit: 0, committed: c, left: null, pct: 0, level: "none" };
    const used = s + c;
    const pct = Math.min(100, Math.round((used / l) * 100));
    return { key, spent: s, limit: l, committed: c, left: l - used, pct, level: used >= l ? "over" : used >= 0.8 * l ? "near" : "ok" };
  };
  return [chip("day", day, dailyLimit), chip("month", month, monthlyLimit)];
}

/**
 * UX phase 3 fix (R-02/R-03): the money ONE log entry actually spent. Shared by the call log's "spent" total and
 * Pracownia, so the two always agree. Counted: delivered images (their price, even when the provider only gave an
 * estimate) and failures the provider reported a real charge for. Never counted: limit blocks, batch submits (the
 * reservation; the result rows carry the real cost), entries still pending, and the precautionary ESTIMATE kept for a
 * cancelled or timed-out request (the limits hold it in case the provider finished it; it is not a known charge), and
 * free local runs (costKind "free": depth, cutout, Steppe in this browser).
 * @returns {number} USD (0 = nothing spent)
 */
export function spentOf(e) {
  if (!e) return 0;
  if (isFreeEntry(e)) return 0;   // 2026-12-06: a free local run (call-log logFreeRun) never counts as spend
  const c = Number(e.cost);
  if (!(c > 0)) return 0;
  if (e.kind === "batch-submit" || e.kind === "limit-blocked") return 0;
  if (e.status === "blocked" || e.status === "pending") return 0;
  if (e.status === "ok") return c;
  return e.costKind === "actual" ? c : 0;
}

/**
 * 2026-12-06: the log window's "Cost" filter. "paid" = rows of a paid provider (anything not a free local run, including
 * blocked and failed calls), "free" = free local runs (costKind "free"), "" = all.
 */
export function matchesCharge(e, charge = "") {
  if (!charge) return true;
  const free = isFreeEntry(e);
  return charge === "free" ? free : charge === "paid" ? !free : true;
}
