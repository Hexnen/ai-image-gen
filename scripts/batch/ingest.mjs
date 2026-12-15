// Wspólny silnik ingestu wyników batcha (OpenAI i Gemini): wznawialny, z dzierżawą, bez podwójnego
// naliczania kosztu i bez gubienia opłaconych obrazów przy błędzie przejściowym.
import { b64ToBlob } from "../providers/util.mjs";
import { redact } from "../redact.mjs";
import { bookItemCosts } from "../limits.mjs";
import { logBatchResult } from "../call-log.mjs";
import { statsPatch } from "../optimize.mjs";
import { claimLease, releaseLease, markIngested, patchBatch, holdsLease, checkLease, leasePageId } from "./record.mjs";
import { applyBatchItem, finishPatch } from "./apply.mjs";
import { role, confirmRole } from "../sync/lib.mjs";
import { mergeResults } from "../workshop/result-pictures.mjs";

/**
 * Stage 5 (2026-12-01, sync-primitives.md §14) FENCE before each result is saved / applied: this page still holds the batch's ingest
 * lease AND, when it ingests as its GM user's jobs page, it is still that page, checked NOW with a round trip to its sibling tabs
 * (moinen-sync page.confirm, D20). A tab that was frozen in the middle of an ingest learns here that a sibling took over (the sibling
 * declared it gone and took the lease): it stops before it saves or applies another result, so no result is applied twice and no
 * cost is booked twice. A page that is not its user's jobs page (a "Sprawdź teraz" that ran here before stage 5) only needs the lease.
 * Between this check and the save nothing waits on a timer (D20).
 * aigen B2 (2026-12-01): the lease is judged on this page's copy of the record; a thawed tab whose socket was cut during the
 * freeze has a copy without the broadcasts it missed (the sibling's take-over and finish), and judged "still mine" on it. So the
 * copy is re-read from the server first. P20 (moinen-sync 0.2.7 D110/D111): the library's lease check() does that re-read (the
 * slot's refresh in record.mjs; false while the socket is down), and a page that rejoined holds nothing; before 0.2.7 this module
 * re-read the slot itself here (refreshBatch).
 */
export async function ingestFence(id) {
  if (!(await checkLease(id))) return false;
  if (role.mineNow("jobs") && !(await confirmRole("jobs"))) return false;
  return holdsLease(id);
}

/** Ile razy (kolejnych sprawdzeń) próbujemy zapisać obraz, zanim uznamy pozycję za nieudaną. */
export const MAX_ATTEMPTS = 3;
/**
 * W6-K: minimalne odstępy między kolejnymi próbami zapisu jednej pozycji (po 1. i po 2. nieudanej). Dawniej trzy
 * próby mogły paść w 30 s (ręczne „Sprawdź teraz", przeładowania) i opłacony obraz był oznaczany jako stracony.
 * Testy ustawiają [0, 0].
 */
export const ingestTuning = { retryDelaysMs: [60_000, 180_000], noHandlerWaitMs: 60_000 };

/** Stan ingestu odtworzony z markera zapisanego w rekordzie (wznowienie po restarcie). */
export function stateOf(rec) {
  const ing = rec.ingest ?? {};
  return {
    done: new Set(ing.ids ?? []),
    failed: [...(ing.failed ?? [])],
    cost: Number(ing.cost) || 0,
    candidates: [...(ing.candidates ?? [])],
    attempts: { ...(ing.attempts ?? {}) },
    saved: { ...(ing.saved ?? {}) },
    // 2026-12-09 (a paid "Generuj scenę" Flat row had no bytes / optimizedVia): item id -> {bytesBefore, bytesAfter, via} of the
    // file saved at `saved` (its apply failed, the next attempt reuses the file and saves nothing, so it had no stats to log)
    savedStats: { ...(ing.savedStats ?? {}) },
    nextTry: { ...(ing.nextTry ?? {}) },
    results: { ...(ing.results ?? {}) },     // 2026-12-14: item id -> the file made of its result (Pracownia's thumbnail)
    costs: { ...(ing.costs ?? {}) },         // D161: item id -> cost of every settled item (the end of the batch books the missing ones)
    applying: ing.applying ?? null,         // D160: {id, page, path}: the apply intent written right before the side effect
    // 2026-12-09 (a paid scene whose save failed twice, then worked, left no trace: the reason was only a console.warn on the
    // lease page): item id -> {n, error, at, saved?} of its failed save attempts, kept after the item settles (history) and moved
    // to the finished record (`saveErrors`, finishBatch); the batches window and the notification show it (save-errors.mjs)
    saveErrors: { ...(rec.saveErrors ?? {}), ...(ing.saveErrors ?? {}) },
    seen: { ...(ing.seen ?? {}) },          // item id -> when its result was first read here (the log's provider time ends there)
    incomplete: false,   // są pozycje z błędem przejściowym: zostaw rekord pending, ponów w następnym ticku
    lost: false,         // straciliśmy dzierżawę albo rekord przestał być aktywny
  };
}

export function resultOf(st) {
  const failedIds = new Set(st.failed.map((f) => f.id));
  return {
    applied: [...st.done].filter((id) => !failedIds.has(id)).length,
    failed: st.failed,
    cost: st.cost,
    candidates: st.candidates,
  };
}

const persist = (rec, st) =>
  markIngested(rec.id, st.done, st.cost, st.failed, st.candidates, {
    attempts: st.attempts, saved: st.saved, nextTry: st.nextTry, costs: st.costs, ...(st.applying ? { applying: st.applying } : {}),
    ...(Object.keys(st.results).length ? { results: st.results } : {}),
    ...(Object.keys(st.savedStats).length ? { savedStats: st.savedStats } : {}),
    ...(Object.keys(st.saveErrors).length ? { saveErrors: st.saveErrors } : {}), ...(Object.keys(st.seen).length ? { seen: st.seen } : {})
  });

/*
 * D160 (sync-primitives.md §22, P20 [W7] b): the apply of an item and its "done" marker are two writes in two places (the target
 * document / another module's handler, then the batch record), so a tab that froze or crashed between them left an item that the
 * sibling taking over applied a second time. Rule: right before the side effect (after the file is saved) this page writes an APPLY
 * INTENT {id, page, path} into the record's marker, a lease-checked write on a copy re-read from the server (markIngested); only when
 * that write is confirmed does it call the side effect, with nothing awaited between the confirmation and the call. Whoever resumes
 * the batch and finds an intent of ANOTHER page for an item that is not done treats the item as APPLIED by that page (settles it ok
 * with the intent's path; never applies it again): the intent's page either applied it before it froze / crashed, or applies it when
 * it thaws (the confirmation it is waiting for came before the take-over). An intent of THIS page counts as applied only when this
 * page really called the side effect (appliedHere): a confirmation that never came (writeTimeout) means it did not.
 * Residue [W]: a page that crashes after the server stored its intent but before it handled the confirmation (one write round trip)
 * leaves an item counted as applied that was not; the result stays at its saved path (the log row names it).
 */
const appliedHere = new Set();   // "<batch>|<item>": this page called the side effect after its intent was confirmed
const applyKey = (rec, id) => `${rec.id}|${id}`;
/** The apply gate (apply.mjs info.gate): write the intent, then let the side effect run. -> Promise<boolean> */
function intentGate(rec, st, id) {
  return async (path) => {
    st.applying = { id, page: leasePageId(), path: path ?? null };
    const ok = await persist(rec, st);
    if (ok) appliedHere.add(applyKey(rec, id));   // synchronous with the confirmation: the side effect starts right after this
    return ok;
  };
}
/** The record holds an intent for `id` that says the item was applied (D160). */
function intentApplied(rec, st, id) {
  const a = st.applying;
  if (!a || a.id !== id || st.done.has(id)) return false;
  return a.page !== leasePageId() || appliedHere.has(applyKey(rec, id));
}

/** Pozycje, których obraz został wygenerowany (i opłacony), ale nie dał się zapisać: do ponowienia (retryBatchSave). */
export const retryableOf = (failed) => (failed ?? []).filter((f) => f?.retry);

/**
 * Pozycja ma ostateczny wynik: marker najpierw, wpis logu i koszt dopiero potem (crash = niedoliczenie, nie podwójne). Stage 5: a
 * marker that did not land (this page lost the lease: a sibling or another GM took over) books NOTHING: the new holder books it
 * (before, the log row and the cost were written even then: a thawed tab booked the cost of a result its sibling also booked).
 * `saveFailed`: obraz JEST u dostawcy, zawiódł tylko zapis/podpięcie -> wpis z `retry: true` (W6-K), nie strata.
 */
async function settle(rec, st, id, { ok, error, cost = 0, tokens, path, result, candidate, parked = false, stats, saveFailed = false, reason }) {
  st.done.add(id);
  const made = ok ? result ?? path : undefined;
  if (made) st.results[id] = made;
  if (st.applying?.id === id) st.applying = null;
  if (Number(cost) > 0) st.costs[id] = Number(cost);
  if (!ok) {
    st.failed.push({
      id, error: redact(error ?? "error"),
      ...(saveFailed ? { stage: "save", retry: true, cost, ...(reason ? { reason } : {}), ...(path ? { path } : {}) } : {}),
    });
  }
  else if (candidate) st.candidates.push({ id, path, cost, ...(parked ? { parked: true } : {}) });
  st.cost += cost;
  const seenAt = st.seen[id], saveTries = st.saveErrors[id]?.n;
  stats ??= st.savedStats[id];   // a reused file (an earlier attempt saved it): the stats of that save
  if (st.saveErrors[id]) st.saveErrors[id] = { ...st.saveErrors[id], saved: !!ok };
  delete st.seen[id];
  delete st.attempts[id];
  delete st.saved[id];
  delete st.savedStats[id];
  delete st.nextTry[id];
  const marked = await persist(rec, st);
  if (!marked) return false;
  // aigen B3 / D161: the cost is booked as the item's own keyed share (idempotent). A tab that crashes between the marker and this
  // write loses nothing: the marker keeps the item's cost (ingest.costs) and the page that finishes the batch books every missing
  // key (finishBatch); a page that books it again writes the same key. Before D161 the cost was added to this page's share here
  // and was lost in that gap (P20: 0.04 of 0.05 in 4 of 4 runs).
  await bookItemCosts(rec.id, { [id]: cost }).catch((e) => console.warn(`moinens-ai-gen | batch ${rec.id}: cost of ${id} not booked yet (booked at the end)`, e));
  await logBatchResult(rec, id, { ok, error, cost, tokens, ...statsPatch(stats), seenAt, saveTries, resultPath: made });
  return marked;
}

async function handleRow(rec, st, item, row) {
  const id = row.id;
  // D160: an item whose apply intent another page wrote (or this page acted on) was applied: settle it, never apply it again
  if (intentApplied(rec, st, id)) {
    const a = st.applying;
    console.warn(`moinens-ai-gen | batch ${rec.id}: item ${id} was applied by page ${a.page} before it stopped; settled without applying it again`);
    return settle(rec, st, id, { ok: true, path: a.path ?? undefined, cost: row.cost ?? 0, tokens: row.tokens });
  }
  if (row.error || !row.b64) {
    return settle(rec, st, id, { ok: false, error: row.error || "No image in the batch response", cost: row.cost ?? 0, tokens: row.tokens });
  }
  st.seen[id] ??= Date.now();   // the result is here: the provider's part of the log's time ends now (not at a retried save)
  // W6-K: odstęp między próbami (nie trzy próby w 30 s); obraz czeka u dostawcy
  if ((st.nextTry[id] ?? 0) > Date.now()) { st.incomplete = true; return true; }
  if (!(await ingestFence(rec.id))) {   // stage 5: lost the lease or the jobs page while waiting (frozen tab)
    console.warn(`moinens-ai-gen | batch ${rec.id}: item ${id} not saved here: this page no longer holds the batch (lease or jobs page); another page or the next check takes it`);
    return false;
  }
  const r = await applyBatchItem(item, b64ToBlob(row.b64, row.mime || "image/png"), rec, st.saved[id], { cost: row.cost ?? 0, gate: intentGate(rec, st, id) });
  if (r.lost) {   // D160: the intent was not written (lost the lease meanwhile): nothing applied here
    console.warn(`moinens-ai-gen | batch ${rec.id}: item ${id} saved at ${r.path ?? "?"} but not applied here: the apply intent could not be written (lease lost or the record could not be re-read); the next check applies it`);
    return false;
  }
  if (st.applying?.id === id) st.applying = null;   // the side effect failed: no intent stays behind (the item is retried)
  if (r.noHandler) return waitForHandler(rec, st, item, r);
  if (r.ok) return settle(rec, st, id, { ok: true, path: r.path, result: r.result, candidate: r.candidate, parked: !!r.parked, cost: row.cost ?? 0, tokens: row.tokens, stats: r.stats });
  if (r.path) {
    st.saved[id] = r.path;
    if (r.stats) st.savedStats[id] = { bytesBefore: r.stats.bytesBefore ?? null, bytesAfter: r.stats.bytesAfter ?? null, via: r.stats.via ?? null };
  }
  appliedHere.delete(applyKey(rec, id));   // D160: the side effect failed: this page's intent no longer says "applied"
  const n =(st.attempts[id] ?? 0) + 1;
  st.attempts[id] = n;
  st.saveErrors[id] = { n: (st.saveErrors[id]?.n ?? 0) + 1, error: redact(String(r.error ?? "error")).slice(0, 400), at: Date.now() };
  console.warn(`moinens-ai-gen | batch ${rec.id}: saving item ${id} failed (attempt ${n}/${MAX_ATTEMPTS})`, r.error);
  // Session lost / no upload permission: retrying on this client cannot help -> stop at once, keep it recoverable.
  const clientBlocked = r.reason === "session" || r.reason === "permission";
  if (r.permanent || clientBlocked || n >= MAX_ATTEMPTS) {
    const why = r.permanent ? r.error
      : clientBlocked ? `${r.error} (image kept at the provider; retry available)`
      : `${r.error} (gave up after ${n} attempts; retry available)`;
    // Dokument docelowy usunięty: ponowienie zapisu nic nie da. Każdy inny błąd zapisu: obraz do odzyskania.
    return settle(rec, st, id, { ok: false, error: why, cost: row.cost ?? 0, tokens: row.tokens, saveFailed: !r.permanent, reason: r.reason, path: r.path });
  }
  st.nextTry[id] = Date.now() + (ingestTuning.retryDelaysMs[n - 1] ?? 0);
  st.incomplete = true;   // obraz zostaje u dostawcy; ponowimy przy następnym sprawdzeniu
  return persist(rec, st);
}

/*
 * bughunt6: an item for a module whose handler THIS page does not have (the module is off here, its init failed here, or a tab
 * that was not reloaded after an update that added the kind of item: a splash, a theatre picture) is not a failed save. Before,
 * it counted as one: three checks on that page marked the paid item failed ("gave up after 3 attempts") though a reloaded page
 * would have applied it. Now it waits: no attempt is counted, the file the page saved is kept for reuse, the next look is after
 * `noHandlerWaitMs`, the GM is told once per handler id on this page. A page (or another GM) with the handler applies it; nobody
 * ever: the record's max age ends it as before.
 */
const toldNoHandler = new Set();
function waitForHandler(rec, st, item, r) {
  const id = item.id;
  if (r.path) {
    st.saved[id] = r.path;
    if (r.stats) st.savedStats[id] = { bytesBefore: r.stats.bytesBefore ?? null, bytesAfter: r.stats.bytesAfter ?? null, via: r.stats.via ?? null };
  }
  appliedHere.delete(applyKey(rec, id));
  st.nextTry[id] = Date.now() + (Number(ingestTuning.noHandlerWaitMs) || 0);
  st.incomplete = true;
  const apply = String(item.meta?.apply ?? "");
  console.warn(`moinens-ai-gen | batch ${rec.id}: item ${id} waits: no handler "${apply}" on this page (module off here, or a tab not reloaded since an update); nothing counted as failed`);
  if (!toldNoHandler.has(apply)) {
    toldNoHandler.add(apply);
    try { globalThis.ui?.notifications?.warn(globalThis.game?.i18n?.format?.("AIIMG.BatchNoHandler", { id: apply }) ?? apply, { permanent: true }); }
    catch { /* UI not ready */ }
  }
  return persist(rec, st);
}

/**
 * Przetwarza znormalizowane wiersze `{id, b64?, mime?, error?, cost?, tokens?}` (async iterable).
 * @returns {Promise<ReturnType<typeof stateOf>>}
 */
export async function ingestRows(rec, rows) {
  const st = stateOf(rec);
  const byId = new Map(rec.items.map((i) => [i.id, i]));
  for await (const row of rows) {
    const item = byId.get(row.id);
    if (!item || st.done.has(row.id)) continue;
    if (!(await handleRow(rec, st, item, row))) { st.lost = true; break; }
  }
  return st;
}

/** Pozycje bez żadnego wiersza w wynikach nie mogą zniknąć po cichu: to jawne błędy „no result". */
export async function failMissing(rec, st, why = "") {
  if (st.incomplete || st.lost) return;
  for (const item of rec.items) {
    if (st.done.has(item.id)) continue;
    const ok = await settle(rec, st, item.id, { ok: false, error: `No result in the batch output${why ? ` (${why})` : ""}` });
    if (!ok) { st.lost = true; return; }
  }
}

/**
 * Zamyka rekord. terminalStatus "done": normalne zakończenie (lub awaiting-pick). Inne ("error",
 * "cancelled"): zachowuje to, co już zaksięgowano (applied/failed/cost), a batch z kandydatami czeka na wybór.
 */
export async function finishBatch(cur, st, { terminalStatus = "done", error, extra } = {}) {
  // D161: before the marker (with the items' costs) leaves the record, book every item cost not booked yet (keyed: never twice)
  await bookItemCosts(cur.id, st.costs).catch((e) => console.warn(`moinens-ai-gen | batch ${cur.id}: item costs not booked`, e));
  const r = resultOf(st);
  let patch;
  if (terminalStatus === "done") patch = finishPatch(cur, r);
  else if ((cur.pick || r.candidates.some((c) => c.parked)) && r.candidates.length) patch = { ...finishPatch(cur, r), error };
  else patch = {
    status: terminalStatus, error, completedAt: Date.now(),
    applied: r.applied, failed: r.failed, cost: r.cost, ingest: undefined, lease: undefined,
  };
  // W6-K: ile opłaconych obrazów czeka na ponowienie zapisu (+ gdzie je pobrać ponownie: `extra.remote`)
  const retryable = retryableOf(r.failed).length;
  patch.retryable = retryable || undefined;
  const results = mergeResults(cur.results, st.results);
  if (results.length) patch.results = results;
  // 2026-12-09: the failed save attempts stay on the finished record (the batches window, the notification)
  patch.saveErrors = Object.keys(st.saveErrors).length ? st.saveErrors : undefined;
  if (retryable && extra) Object.assign(patch, extra);
  return patchBatch(cur.id, patch, { onlyActive: true, lease: true });
}

/** Wyniki wygasły u dostawcy (404/410): zakończ, zachowując postęp z markera. */
export function expireBatch(cur, message) {
  return finishBatch(cur, stateOf(cur), { terminalStatus: "error", error: message });
}

/** Wykonaj `fn(świeży rekord)` tylko, gdy ta strona zdobyła dzierżawę ingestu (S7, record.mjs). */
export async function withLease(id, fn) {
  const cur = await claimLease(id);
  if (!cur) return false;
  try { await fn(cur); } finally { await releaseLease(id).catch(() => {}); }
  return true;
}
