import { MODULE_ID } from "./constants.mjs";
import { getLimit } from "./settings.mjs";
import { listBatches } from "./batch/record.mjs";
import { committedFromBatches } from "./ui-kit/wallet.mjs";
import { LIMIT_ORDER, capOf, evaluateLimits, fmtMoney } from "./gen-rules.mjs";
import { fmt as F } from "./ui-kit/util.mjs";
import { dropKey, serial as makeSerial, timedWrite } from "./sync/doc-write.mjs";
import { page } from "./sync/lib.mjs";

// Doba i miesiąc liczone w czasie LOKALNYM (nie UTC), żeby "dzienny" limit resetował się o północy użytkownika.
const p2 = (n) => String(n).padStart(2, "0");
const monthKey = (d = new Date()) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;
const dayKey = (d = new Date()) => `${monthKey(d)}-${p2(d.getDate())}`;

/** Zaksięgowane wydatki (USD), z automatycznym rolloverem doby/miesiąca. */
export function getUsage() {
  const u = game.settings.get(MODULE_ID, "usage") ?? {};
  if (page.stale()) resyncSpend().catch(() => {});   // D161: a stale copy misses keyed shares written while it was cut
  const d = dayKey(), m = monthKey();
  let day = u.day === d ? Number(u.dayCost) || 0 : 0;
  let month = u.month === m ? Number(u.monthCost) || 0 : 0;
  // bughunt r3: the spend is booked in per-page shares on the GM users (see recordCost); the setting is the older total
  // D161: a batch item's share (key "bi_…", bookItemCosts) counts once even when two GM users both wrote it
  const seen = new Set();
  for (const [k, s] of spendShares()) {
    if (k.startsWith(ITEM_PREFIX)) { if (seen.has(k)) continue; seen.add(k); }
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
    if (all && typeof all === "object") for (const [k, s] of Object.entries(all)) if (s && typeof s === "object") out.push([k, s]);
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

/**
 * D161 (sync-primitives.md §22): the cost of ONE batch item is booked as its own share, keyed by batch + item
 * (`flags.<module>.spend.bi_<batch>_<item>` = {day, dayCost, month, monthCost}), not added to this page's share. Writing it twice
 * (two pages, a resume, the repair at the end of the batch) writes the same key with the same cost: the server keeps ONE share, so
 * the cost is booked exactly once whoever books it and however often. getUsage / old readers sum it like any share; earlier months
 * are pruned by recordCost as before. A key already in this page's copy of any GM user is not written again (only to save writes).
 * @param {string} batchId
 * @param {Record<string, number>} costs item id -> cost (USD); entries <= 0 are skipped
 */
export const ITEM_PREFIX = "bi_";
const keyPart = (s) => encodeURIComponent(String(s)).replace(/\./g, "%2E");
export const itemShareKey = (batchId, itemId) => `${ITEM_PREFIX}${keyPart(batchId)}_${keyPart(itemId)}`;
export function bookItemCosts(batchId, costs) {
  if (!game.user?.isGM) return Promise.resolve(0);
  return serial(async () => {
    await resyncSpend().catch(() => {});
    const have = new Set(spendShares().map(([k]) => k));
    const d = dayKey(), m = monthKey(), upd = {};
    for (const [id, cost] of Object.entries(costs ?? {})) {
      const c = Number(cost), k = itemShareKey(batchId, id);
      if (!(c > 0) || have.has(k)) continue;
      upd[`flags.${MODULE_ID}.${SPEND_FLAG}.${k}`] = { day: d, dayCost: c, month: m, monthCost: c };
    }
    const n = Object.keys(upd).length;
    if (n) await timedWrite(game.user.update(upd));
    return n;
  });
}

/**
 * D161: a page whose socket was cut (moinen-sync D19 "stale": every broadcast it missed is lost) never receives an item share
 * written meanwhile: a keyed share is written once and never again, unlike a page share (rewritten whole at every booking, which
 * healed a stale copy). So a stale page re-reads the GM users' spend flags from the server once per socket epoch and merges them
 * into its copy (updateSource: no hooks, no write; keys are only added or updated, an old month's leftovers are ignored by month).
 * Called by getUsage (in the background) and before every bookItemCosts. -> Promise<boolean> (true = merged)
 * `deps` for the node tests: {stale(), epoch(), get(userId) -> Promise<user source|null>}.
 */
let resyncedEpoch = null, resyncing = null;
export function resyncSpend(deps = {}) {
  const stale = deps.stale ?? (() => page.stale()), epoch = deps.epoch ?? (() => page.epoch());
  if (!stale()) return Promise.resolve(false);
  const ep = epoch();
  if (resyncedEpoch === ep) return Promise.resolve(false);
  if (resyncing) return resyncing;
  const get = deps.get ?? (async (id) => {
    const cls = globalThis.CONFIG?.User?.documentClass;
    if (!cls?.database?.get) return null;
    const got = await cls.database.get(cls, { query: { _id: id } });
    const d = (got ?? [])[0];
    return d ? (d._source ?? d) : null;
  });
  resyncing = (async () => {
    try {
      for (const user of game.users ?? []) {
        if (!user?.isGM) continue;
        const src = await timedWrite(get(user.id));
        const sp = src?.flags?.[MODULE_ID]?.[SPEND_FLAG];
        if (sp && typeof sp === "object") user.updateSource({ flags: { [MODULE_ID]: { [SPEND_FLAG]: structuredClone(sp) } } });
      }
      resyncedEpoch = ep;
      return true;
    } finally { resyncing = null; }
  })();
  return resyncing;
}
