import { MODULE_ID } from "./constants.mjs";
import { getLimit } from "./settings.mjs";
import { listBatches } from "./batch/record.mjs";
import { committedFromBatches } from "./ui-kit/wallet.mjs";
import { LIMIT_ORDER, capOf, evaluateLimits, fmtMoney } from "./gen-rules.mjs";
import { fmt as F } from "./ui-kit/util.mjs";
import { dropKey, serial as makeSerial, timedWrite } from "./sync/doc-write.mjs";

// Doba i miesiąc liczone w czasie LOKALNYM (nie UTC), żeby "dzienny" limit resetował się o północy użytkownika.
const p2 = (n) => String(n).padStart(2, "0");
const monthKey = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;
const dayKey = (d = new Date()) => `${monthKey(d)}-${p2(d.getDate())}`;

/** Zaksięgowane wydatki (USD), z automatycznym rolloverem doby/miesiąca. */
export function getUsage() {
  const u = game.settings.get(MODULE_ID, "usage") ?? {};
  const d = dayKey(), m = monthKey();
  let day = u.day === d ? Number(u.dayCost) || 0 : 0;
  let month = u.month === m ? Number(u.monthCost) || 0 : 0;
  // bughunt r3: the spend is booked in per-page shares on the GM users (see recordCost); the setting is the older total
  for (const s of spendShares()) {
    if (s.day === d) day += Number(s.dayCost) || 0;
    if (s.month === m) month += Number(s.monthCost) || 0;
  }
  return { day, month };
}

/** Flag key on a GM user: { [pageId]: { day, dayCost, month, monthCost } }; only GM users count (a player can write its own flags). */
export const SPEND_FLAG = "spend";
const spendShares = () => {
  const out = [];
  for (const user of game.users ?? []) {
    if (!user?.isGM) continue;
    const all = user.flags?.[MODULE_ID]?.[SPEND_FLAG];
    if (all && typeof all === "object") for (const s of Object.values(all)) if (s && typeof s === "object") out.push(s);
  }
  return out;
};
let pageId = null;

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
  // UX phase 3: one rule, shared with the money meter (ui-kit/wallet.mjs committedFromBatches; "submitting" = saved,
  // no provider answer yet)
  try { return committedFromBatches(listBatches()); } catch { return 0; } // ustawienie niedostępne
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
 * UX phase 2: the limits live in the hub's Budżet section (no longer in Foundry's settings list). `which` (from a
 * LimitError's info) focuses that limit; a non-main limit opens "Dodatkowe limity". GM only (the limits are restricted).
 * Kept under this name: the generate dialog, gen-rules actions and other modules call it.
 * @returns {Promise<boolean>} false when not allowed or the window could not open
 */
export async function openLimitSettings(which) {
  if (!game.user?.isGM) return false;
  try {
    const { HubApp } = await import("./hub-app.mjs");
    return !!HubApp.openLimits(typeof which === "string" ? which : which?.which);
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

const serial = makeSerial();   // C6: the module's one local write queue (sync/doc-write.mjs)

/**
 * Dolicz koszt (USD) do liczników. Tylko GM. Zapisy idą kolejką.
 * Bughunt r3: a whole-value write of one world setting lost costs when two GM clients (or tabs) booked at the same time.
 * Each page now books into its OWN share, a flag key on its user (`flags.<module>.spend.<pageId>`): a dotted update
 * changes only that key on the server, so no other client's share is ever overwritten. getUsage sums the shares.
 * Shares of earlier months on this user are removed on the way.
 */
export function recordCost(cost) {
  const c = Number(cost);
  if (!(c > 0) || !game.user.isGM) return Promise.resolve();
  return serial(async () => {
    const user = game.user;
    pageId ??= foundry.utils.randomID();
    const all = user.flags?.[MODULE_ID]?.[SPEND_FLAG] ?? {};
    const mine = all[pageId] ?? {};
    const d = dayKey(), m = monthKey();
    const upd = { [`flags.${MODULE_ID}.${SPEND_FLAG}.${pageId}`]: {
      day: d, dayCost: (mine.day === d ? Number(mine.dayCost) || 0 : 0) + c,
      month: m, monthCost: (mine.month === m ? Number(mine.monthCost) || 0 : 0) + c
    } };
    for (const [k, s] of Object.entries(all)) {
      if (k === pageId || s?.month === m) continue;
      const [path, del] = dropKey(`flags.${MODULE_ID}.${SPEND_FLAG}.${k}`);   // v14 ForcedDeletion; the legacy "-=key" otherwise
      upd[path] = del;
    }
    await timedWrite(user.update(upd));   // P20 D113: a lost answer (F18) never holds the cost queue for good
  });
}
