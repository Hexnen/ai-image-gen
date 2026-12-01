// Wspólny silnik ingestu wyników batcha (OpenAI i Gemini): wznawialny, z dzierżawą, bez podwójnego
// naliczania kosztu i bez gubienia opłaconych obrazów przy błędzie przejściowym.
import { b64ToBlob } from "../providers/util.mjs";
import { redact } from "../redact.mjs";
import { recordCost } from "../limits.mjs";
import { logBatchResult } from "../call-log.mjs";
import { statsPatch } from "../optimize.mjs";
import { claimLease, releaseLease, markIngested, patchBatch, holdsLease, checkLease } from "./record.mjs";
import { applyBatchItem, finishPatch } from "./apply.mjs";
import { role, confirmRole } from "../sync/lib.mjs";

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
export const ingestTuning = { retryDelaysMs: [60_000, 180_000] };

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
    nextTry: { ...(ing.nextTry ?? {}) },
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
  markIngested(rec.id, st.done, st.cost, st.failed, st.candidates, { attempts: st.attempts, saved: st.saved, nextTry: st.nextTry });

/** Pozycje, których obraz został wygenerowany (i opłacony), ale nie dał się zapisać: do ponowienia (retryBatchSave). */
export const retryableOf = (failed) => (failed ?? []).filter((f) => f?.retry);

/**
 * Pozycja ma ostateczny wynik: marker najpierw, wpis logu i koszt dopiero potem (crash = niedoliczenie, nie podwójne). Stage 5: a
 * marker that did not land (this page lost the lease: a sibling or another GM took over) books NOTHING: the new holder books it
 * (before, the log row and the cost were written even then: a thawed tab booked the cost of a result its sibling also booked).
 * `saveFailed`: obraz JEST u dostawcy, zawiódł tylko zapis/podpięcie -> wpis z `retry: true` (W6-K), nie strata.
 */
async function settle(rec, st, id, { ok, error, cost = 0, tokens, path, candidate, parked = false, stats, saveFailed = false, reason }) {
  st.done.add(id);
  if (!ok) {
    st.failed.push({
      id, error: redact(error ?? "error"),
      ...(saveFailed ? { stage: "save", retry: true, cost, ...(reason ? { reason } : {}), ...(path ? { path } : {}) } : {}),
    });
  }
  else if (candidate) st.candidates.push({ id, path, cost, ...(parked ? { parked: true } : {}) });
  st.cost += cost;
  delete st.attempts[id];
  delete st.saved[id];
  delete st.nextTry[id];
  const marked = await persist(rec, st);
  if (!marked) return false;
  // aigen B3 (2026-12-01): the cost right after the marker, the log row after it. The log write can take a file upload; a tab
  // that crashed in that gap had its result marked but never booked (zz-aigen-b2-2026-12-01T15-02-12 rep 2: cost 0.04 of 0.05).
  // The window marker -> cost is now one user-flag write.
  await recordCost(cost);
  await logBatchResult(rec, id, { ok, error, cost, tokens, ...statsPatch(stats) });
  return marked;
}

async function handleRow(rec, st, item, row) {
  const id = row.id;
  if (row.error || !row.b64) {
    return settle(rec, st, id, { ok: false, error: row.error || "No image in the batch response", cost: row.cost ?? 0, tokens: row.tokens });
  }
  // W6-K: odstęp między próbami (nie trzy próby w 30 s); obraz czeka u dostawcy
  if ((st.nextTry[id] ?? 0) > Date.now()) { st.incomplete = true; return true; }
  if (!(await ingestFence(rec.id))) return false;   // stage 5: lost the lease or the jobs page while waiting (frozen tab)
  const r = await applyBatchItem(item, b64ToBlob(row.b64, row.mime || "image/png"), rec, st.saved[id], { cost: row.cost ?? 0 });
  if (r.ok) return settle(rec, st, id, { ok: true, path: r.path, candidate: r.candidate, parked: !!r.parked, cost: row.cost ?? 0, tokens: row.tokens, stats: r.stats });
  if (r.path) st.saved[id] = r.path;
  const n = (st.attempts[id] ?? 0) + 1;
  st.attempts[id] = n;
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
export function finishBatch(cur, st, { terminalStatus = "done", error, extra } = {}) {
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
