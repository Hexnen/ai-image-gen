// Zastosowanie jednego wyniku batcha: zapis pliku + podpięcie pod dokument.
// Koszt NIE jest tu księgowany: robi to ingest.mjs dopiero po zapisaniu markera postępu
// (inaczej crash między kosztem a markerem liczył koszt drugi raz po wznowieniu).
import { saveImageBlobEx } from "../save-image.mjs";
import { applyTargets, changedTargets, itemTargets } from "../history.mjs";
import { getConfig } from "../config-store.mjs";
import { outputOptsFromConfig } from "../optimize.mjs";
import { DATA_ROOT } from "../constants.mjs";
import { batchApplyHandler } from "./external.mjs";
import { itemSecret } from "./secrets.mjs";

/** Katalog kandydatów batcha z wieloma wersjami (Foundry nie pozwala modułowi kasować plików). */
export const candidateDir = (batchId) => `${DATA_ROOT}/_candidates/${batchId}`;

/**
 * Bugfix H-04: the version picked from a partia leaves the candidates folder (which the GM is told they may delete):
 * its file is copied as it is (already saved with the type's output settings) into the image type's own folder (or
 * `dir`), and the documents point at the copy. The candidate stays where it was (nothing is moved or deleted).
 * @returns {Promise<string>} the new path
 */
export async function keepPicked(path, { system, docType, name, dir } = {}) {
  const url = globalThis.foundry?.utils?.getRoute ? foundry.utils.getRoute(path) : path;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${path}`);
  const blob = await res.blob();
  const stem = String(path).split("/").pop().replace(/\.[a-z0-9]+$/i, "").replace(/-[a-z0-9]{8,12}$/i, "");
  const r = await saveImageBlobEx(blob, { system, docType, name: name || stem || "image", dir, passthrough: true });
  return r.path;
}

/**
 * Bugfix H-12: a module's handler that knows WHY it could not use a result (its own readable words, e.g. "the picture has
 * no key-colour background to cut out") throws an error with `userMessage` (and optionally a short `code`). That text is
 * what the GM sees in place of "the provider returned an error"; it is stored as "[module:<code>] <text>" so the
 * module can still tell its codes apart in the record. Pure.
 */
export function moduleErrorText(e) {
  const msg = typeof e?.userMessage === "string" ? e.userMessage.trim() : "";
  if (!msg) return "";
  const code = typeof e.code === "string" && /^[\w-]{1,40}$/.test(e.code) ? `:${e.code}` : "";
  return `[module${code}] ${msg.slice(0, 400)}`;
}

/** Trwały błąd: dokument docelowy już nie istnieje, ponowienie nic nie da. */
export const isPermanentApplyError = (e) => /Document not found/i.test(String(e?.message ?? e));

/**
 * @param {object} item pozycja rekordu batcha
 * @param {Blob} blob obraz
 * @param {object} [rec] rekord batcha; gdy `rec.pick`, wynik trafia do katalogu kandydatów
 *   (bez podpinania pod dokument — wybór robi użytkownik w oknie wyboru)
 * @param {string} [savedPath] ścieżka zapisana we wcześniejszej próbie (nie wgrywamy drugi raz)
 * @param {{cost?:number, gate?:(path:string)=>Promise<boolean>}} [info] koszt tej pozycji (z usage), przekazywany handlerowi innego
 *   modułu. `gate` (D160, ingest.mjs): called with the saved path right BEFORE the side effect (the handler, applyTargets, the tile),
 *   after the file is saved; false = this page may not apply it (lost the batch): returns {ok:false, lost:true} and applies nothing.
 *   Nothing awaits between a true gate and the start of the side effect. Not called for a candidate (pick / parked: no side effect).
 * @returns {Promise<{ok:boolean, error?:string, path?:string, candidate?:boolean, permanent?:boolean, lost?:boolean}>}
 */
export async function applyBatchItem(item, blob, rec, savedPath, info = {}) {
  // Wynik dla innego modułu (api.submitImageBatch): zapis bajtów dostawcy pod nazwą wołającego, potem jego handler.
  if (item.meta?.apply) return applyExternal(item, blob, rec, savedPath, info);
  // W7-A AI Tile: the result is cut to the drawn shape and pasted as a Tile on the scene saved in the record
  if (item.meta?.tile) {
    const { applyTileBatchItem } = await import("../tile/tile-flow.mjs");
    return applyTileBatchItem(item, blob, rec, savedPath, { candidateDir, gate: info.gate });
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
    if (info.gate && !(await info.gate(path))) return { ok: false, lost: true, path, stats };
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
  let path = savedPath, stats = null, called = false;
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
    if (info?.gate && !(await info.gate(path))) return { ok: false, lost: true, path, stats };
    called = true;
    await handler({
      path, item: { id: item.id, meta: item.meta }, payload: item.meta.payload ?? null, cost: Number(info?.cost) || 0,
      // bugfix H-06: the item's `secret` (api.submitImageBatch) from this browser; null when another browser sent it
      secret: (rec?.id && itemSecret(rec.id, item.id)?.secret) ?? null,
      batch: { id: rec?.id ?? "", provider: rec?.provider ?? "", model: rec?.model ?? "" }
    });
  } catch (e) {
    const own = called ? moduleErrorText(e) : "";
    return { ok: false, error: own || String(e?.message ?? e), path, permanent: !!e?.permanent, ...(e?.reason ? { reason: e.reason } : {}) };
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
