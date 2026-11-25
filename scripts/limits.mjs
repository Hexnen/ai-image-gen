import { MODULE_ID } from "./constants.mjs";
import { getLimit } from "./settings.mjs";
import { listBatches, isActive } from "./batch/record.mjs";
import { LIMIT_ORDER, capOf, evaluateLimits, fmtMoney } from "./gen-rules.mjs";

// Doba i miesiąc liczone w czasie LOKALNYM (nie UTC), żeby "dzienny" limit resetował się o północy użytkownika.
const p2 = (n) => String(n).padStart(2, "0");
const monthKey = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;
const dayKey = (d = new Date()) => `${monthKey(d)}-${p2(d.getDate())}`;

/** Zaksięgowane wydatki (USD), z automatycznym rolloverem doby/miesiąca. */
export function getUsage() {
  const u = game.settings.get(MODULE_ID, "usage") ?? {};
  return {
    day: u.day === dayKey() ? u.dayCost ?? 0 : 0,
    month: u.month === monthKey() ? u.monthCost ?? 0 : 0
  };
}

// ---- rezerwacje (żądania w locie) i batche w toku ----

/** Szacunki żądań, które właśnie lecą do API (jeszcze niezaksięgowane). Tylko ten klient. */
const inflight = new Set();
const inflightTotal = () => [...inflight].reduce((s, r) => s + r.cost, 0);

/**
 * Szacowany koszt batchy w toku (pending/cancelling): licznik rośnie dopiero przy odbiorze wyników
 * (do 24 h później), więc bez tego kolejne batche przechodziłyby przy "zerowym" liczniku.
 * Koszt już zaksięgowany w trakcie trwającego ingestu (`ingest.cost`) jest odejmowany.
 */
export function pendingBatchCost() {
  let sum = 0;
  try {
    for (const r of listBatches()) {
      if (!isActive(r) && r.status !== "submitting") continue; // "submitting": zapisane, jeszcze bez odpowiedzi dostawcy
      sum += Math.max(0, (Number(r.estimatedCost) || 0) - (Number(r.ingest?.cost) || 0));
    }
  } catch { /* ustawienie niedostępne */ }
  return sum;
}

/** Raw limit settings (0 = no limit). */
function limitSettings() {
  const out = {};
  for (const k of LIMIT_ORDER) {
    try { out[k] = getLimit(k); } catch { out[k] = 0; }
  }
  return out;
}

/** Estimates not booked yet: requests in flight in this client + batches still running. */
export const committedCost = () => inflightTotal() + pendingBatchCost();

/**
 * Would this run break a limit? Same rules as the check before a paid call, without throwing.
 * `perRequest` (optional) = cost of ONE image; by default est / count, on every provider.
 * @returns {null|object} see evaluateLimits (gen-rules.mjs)
 */
export function limitStatus(estimatedCost = 0, { count = 1, batch = false, perRequest } = {}) {
  return evaluateLimits({
    est: estimatedCost, count, batch, perImage: perRequest,
    usage: getUsage(), committed: committedCost(), limits: limitSettings()
  });
}

/** Today / this month against the limits, for the dialog's budget line. */
export function budgetSnapshot() {
  const { day, month } = getUsage();
  const l = limitSettings();
  return { day, month, committed: committedCost(), dailyCap: capOf(l.daily), monthlyCap: capOf(l.monthly) };
}

/** Message of a limit refusal: which limit, spent, remaining and what this run may cost. */
export function limitMessage(info) {
  const F = (k, d) => game.i18n.format(k, d);
  const m = fmtMoney;
  if (info.which === "perRequest") return F("AIIMG.Limits.PerImage", { cap: m(info.cap), one: m(info.perImage) });
  if (info.which === "batchSize") return F("AIIMG.Limits.BatchSizeV2", { cap: info.cap, count: info.count });
  return F(info.which === "daily" ? "AIIMG.Limits.DailyV2" : "AIIMG.Limits.MonthlyV2", {
    cap: m(info.cap), spent: m(info.spent), remaining: m(info.remaining), est: m(info.est),
    pending: info.committed > 0 ? F("AIIMG.Limits.Pending", { c: m(info.committed) }) : ""
  });
}

/** Thrown when a run would break a limit; `info` carries the numbers (see evaluateLimits). */
export class LimitError extends Error {
  constructor(info) {
    super(limitMessage(info));
    this.name = "LimitError";
    this.aiimgLimit = true;
    this.info = info;
  }
}

function check(estimatedCost, opts = {}) {
  const est = Number.isFinite(Number(estimatedCost)) && estimatedCost > 0 ? Number(estimatedCost) : 0;
  const info = limitStatus(est, opts);
  if (info) throw new LimitError(info);
  return est;
}

/**
 * Open Foundry's settings on this module's tab (the limits live there). GM only (the limits are restricted).
 * @returns {Promise<boolean>} false when not allowed or the window could not open
 */
export async function openLimitSettings() {
  if (!game.user?.isGM) return false;
  try {
    const Cls = foundry.applications?.settings?.SettingsConfig;
    const app = (Cls && foundry.applications.instances.get("settings-config")) ?? (Cls ? new Cls() : game.settings.sheet);
    await app.render({ force: true });
    try { app.changeTab?.(MODULE_ID, "categories"); } catch { /* tab id differs: the window is still open */ }
    app.element?.querySelector?.(`[name^="${MODULE_ID}.limit."]`)?.scrollIntoView?.({ block: "center" });
    return true;
  } catch (e) {
    console.warn(`${MODULE_ID} | could not open the limits`, e);
    return false;
  }
}

/** Rzuca, gdy żądanie o szacowanym koszcie złamałoby limit (wlicza żądania w locie i batche w toku). Nie rezerwuje. */
export function assertWithinLimits(estimatedCost = 0, opts = {}) {
  check(estimatedCost, opts);
}

/**
 * Sprawdza limity i REZERWUJE szacunek na czas trwania żądania (równoległe wywołania widzą się nawzajem).
 * Zwraca idempotentne `release()` — wołać w `finally`, po zaksięgowaniu realnego kosztu.
 */
export function reserveBudget(estimatedCost = 0, opts = {}) {
  const entry = { cost: check(estimatedCost, opts) };
  inflight.add(entry);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    inflight.delete(entry);
  };
}

// ---- księgowanie ----

let chain = Promise.resolve();

/** Dolicz koszt (USD) do liczników. Tylko GM (world setting). Zapisy idą kolejką, wartość czytana tuż przed zapisem. */
export function recordCost(cost) {
  const c = Number(cost);
  if (!(c > 0) || !game.user.isGM) return Promise.resolve();
  const run = chain.then(async () => {
    const u = getUsage();
    await game.settings.set(MODULE_ID, "usage", {
      day: dayKey(), dayCost: u.day + c,
      month: monthKey(), monthCost: u.month + c
    });
  });
  chain = run.catch(() => {});
  return run;
}
