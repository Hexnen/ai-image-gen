// Zastosowanie jednego wyniku batcha: zapis pliku + podpięcie pod dokument.
// Koszt NIE jest tu księgowany: robi to ingest.mjs dopiero po zapisaniu markera postępu
// (inaczej crash między kosztem a markerem liczył koszt drugi raz po wznowieniu).
import { saveImageBlobEx } from "../save-image.mjs";
import { applyTargets, changedTargets, itemTargets } from "../history.mjs";
import { getConfig } from "../config-store.mjs";
import { outputOptsFromConfig } from "../optimize.mjs";
import { DATA_ROOT } from "../constants.mjs";
import { batchApplyHandler } from "./external.mjs";

/** Katalog kandydatów batcha z wieloma wersjami (Foundry nie pozwala modułowi kasować plików). */
export const candidateDir = (batchId) => `${DATA_ROOT}/_candidates/${batchId}`;

/** Trwały błąd: dokument docelowy już nie istnieje, ponowienie nic nie da. */
export const isPermanentApplyError = (e) => /Document not found/i.test(String(e?.message ?? e));

/**
 * @param {object} item pozycja rekordu batcha
 * @param {Blob} blob obraz
 * @param {object} [rec] rekord batcha; gdy `rec.pick`, wynik trafia do katalogu kandydatów
 *   (bez podpinania pod dokument — wybór robi użytkownik w oknie wyboru)
 * @param {string} [savedPath] ścieżka zapisana we wcześniejszej próbie (nie wgrywamy drugi raz)
 * @param {{cost?:number}} [info] koszt tej pozycji (z usage), przekazywany handlerowi innego modułu
 * @returns {Promise<{ok:boolean, error?:string, path?:string, candidate?:boolean, permanent?:boolean}>}
 */
export async function applyBatchItem(item, blob, rec, savedPath, info = {}) {
  // Wynik dla innego modułu (api.submitImageBatch): zapis bajtów dostawcy pod nazwą wołającego, potem jego handler.
  if (item.meta?.apply) return applyExternal(item, blob, rec, savedPath, info);
  // W7-A AI Tile: the result is cut to the drawn shape and pasted as a Tile on the scene saved in the record
  if (item.meta?.tile) {
    const { applyTileBatchItem } = await import("../tile/tile-flow.mjs");
    return applyTileBatchItem(item, blob, rec, savedPath, { candidateDir });
  }
  let path = savedPath, stats = null;
  try {
    const targets = itemTargets(item.target);
    // UX phase 1 (owner decision A): a 1-version result applies by itself only while the document still shows the image
    // it had when the batch was sent. Changed meanwhile: it is NOT applied; it waits for a pick (`parked`), with the reason.
    const parked = !rec?.pick && (await changedTargets(targets)).length > 0;
    if (!path) {
      // Zapisujemy to, co zapisałby Fast: rozmiar/format z konfiguracji typu (Output).
      const optimize = { ...outputOptsFromConfig(item.meta?.typeKey ? getConfig(item.meta.typeKey) : {}), ...(item.meta?.transparent ? { alpha: true } : {}) };
      const r = rec?.pick || parked
        ? await saveImageBlobEx(blob, { name: item.meta?.name ?? item.id, dir: candidateDir(rec.id), optimize })
        : await saveImageBlobEx(blob, {
            system: item.meta?.system,
            docType: item.meta?.docType,
            name: item.meta?.name ?? item.id,
            optimize
          });
      path = r.path;
      stats = r.stats;
    }
    if (rec?.pick) return { ok: true, path, candidate: true, stats };
    if (parked) return { ok: true, path, candidate: true, parked: true, stats };
    // the old image goes to the document's history; the digest / notification offers "Cofnij" (ref = batch id)
    await applyTargets(targets, path, { source: "batch", ref: rec?.id });
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e), path, permanent: isPermanentApplyError(e), ...(e?.reason ? { reason: e.reason } : {}) };
  }
  return { ok: true, path, stats };
}

/**
 * Pozycja innego modułu: plik zapisany bezstratnie (passthrough) pod `meta.saveTo` (dokładna nazwa; plik z wcześniejszej,
 * przerwanej próby jest użyty ponownie), potem handler z registerBatchApply. Brak handlera (moduł wyłączony) albo jego
 * błąd: obraz zostaje na dysku, pozycja jest ponawiana (ingest: odstępy, potem „retry available").
 */
async function applyExternal(item, blob, rec, savedPath, info) {
  let path = savedPath, stats = null;
  try {
    if (!path) {
      const to = item.meta.saveTo ?? {};
      const r = await saveImageBlobEx(blob, to.dir && to.name
        ? { dir: to.dir, name: to.name, exactName: true, passthrough: true, ifExists: "reuse" }
        : { dir: candidateDir(rec?.id ?? "batch"), name: item.meta?.name ?? item.id, passthrough: true });
      path = r.path;
      stats = r.stats;
    }
    const handler = batchApplyHandler(item.meta.apply);
    if (!handler) throw new Error(`No handler "${item.meta.apply}" is registered (is its module active?); the image is saved at ${path}.`);
    await handler({
      path, item: { id: item.id, meta: item.meta }, payload: item.meta.payload ?? null, cost: Number(info?.cost) || 0,
      batch: { id: rec?.id ?? "", provider: rec?.provider ?? "", model: rec?.model ?? "" }
    });
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e), path, permanent: !!e?.permanent, ...(e?.reason ? { reason: e.reason } : {}) };
  }
  return { ok: true, path, stats };
}

/**
 * Końcowy patch rekordu po udanym ingeście. Batch z wieloma wersjami (`rec.pick`) czeka na wybór
 * ("awaiting-pick", kandydaci w `candidates`); zwykły batch od razu "done".
 */
export function finishPatch(rec, r) {
  const base = { completedAt: Date.now(), applied: r.applied, failed: r.failed, cost: r.cost, ingest: undefined, lease: undefined };
  if (rec.pick && r.candidates?.length) return { ...base, status: "awaiting-pick", candidates: r.candidates };
  // UX phase 1: a 1-version result not applied because the image changed since submission waits for a pick
  if (r.candidates?.some((c) => c.parked)) return { ...base, status: "awaiting-pick", candidates: r.candidates, parked: "changed" };
  return { ...base, status: "done" };
}
