// Zastosowanie jednego wyniku batcha: zapis pliku + podpięcie pod dokument.
// Koszt NIE jest tu księgowany: robi to ingest.mjs dopiero po zapisaniu markera postępu
// (inaczej crash między kosztem a markerem liczył koszt drugi raz po wznowieniu).
import { saveImageBlobEx } from "../save-image.mjs";
import { applyTargets, changedTargets, itemTargets, frameOf } from "../history.mjs";
import { getConfig } from "../config-store.mjs";
import { outputOptsFor } from "../optimize.mjs";
import { DATA_ROOT } from "../constants.mjs";
import { batchApplyHandler } from "./external.mjs";
import { itemSecret } from "./secrets.mjs";
import { inFolder } from "../history-core.mjs";

/** Katalog kandydatów batcha z wieloma wersjami (Foundry nie pozwala modułowi kasować plików). */
export const candidateDir = (batchId) => `${DATA_ROOT}/_candidates/${batchId}`;

/**
 * Bugfix H-04: the version picked from a partia leaves the candidates folder (which the GM is told they may delete):
 * its file is copied as it is (already saved with the type's output settings) into the image type's own folder (or
 * `dir`), and the documents point at the copy. The candidate stays where it was (nothing is moved or deleted).
 * @returns {Promise<string>} the new path
 */
export async function keepPicked(path, { system, docType, name, dir, optimize } = {}) {
  const url = globalThis.foundry?.utils?.getRoute ? foundry.utils.getRoute(path) : path;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${path}`);
  const blob = await res.blob();
  const stem = String(path).split("/").pop().replace(/\.[a-z0-9]+$/i, "").replace(/-[a-z0-9]{8,12}$/i, "");
  const r = await saveImageBlobEx(blob, { system, docType, name: name || stem || "image", dir, ...(optimize ? { optimize } : { passthrough: true }) });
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
 * @returns {Promise<{ok:boolean, error?:string, path?:string, stats?:object|null, candidate?:boolean, permanent?:boolean, lost?:boolean}>}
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
      // Zapisujemy to, co zapisałby Fast. 2026-12-09: with the run's output settings recorded at submit (meta.output: format,
      // size, quality, alpha), not the type's of the moment the result arrives; older items without them: the type's (as before)
      const optimize = outputOptsFor(item.meta, getConfig);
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
    // 2026-12-09: the run's Tokenizer-frame choice (meta.tokenFrame, recorded at submit); none = the actor type's
    await applyTargets(targets, path, { source: "batch", ref: rec?.id, ...frameOf(item.meta) });
  } catch (e) {
    // the file may already be saved: its stats go back too (ingest keeps them for the retry that reuses the file)
    return { ok: false, error: String(e?.message ?? e), path, stats, permanent: isPermanentApplyError(e), ...(e?.reason ? { reason: e.reason } : {}) };
  }
  return { ok: true, path, stats };
}

/**
 * Pozycja innego modułu: plik zapisany bezstratnie (passthrough) pod `meta.saveTo` (dokładna nazwa; plik z wcześniejszej,
 * przerwanej próby jest użyty ponownie), potem handler z registerBatchApply. Brak handlera (moduł wyłączony) albo jego
 * błąd: obraz zostaje na dysku, pozycja jest ponawiana (ingest: odstępy, potem „retry available").
 * 2026-12-09 (sketch batch): a partia with versions (`rec.pick`) only saves them to the candidates folder (no handler: the
 * GM's pick calls it, applyPickedExternal); a handler that returns `{park: "changed"}` applied nothing because its target
 * changed since the batch was sent: the result waits for a pick like a document batch's (`parked`).
 */
async function applyExternal(item, blob, rec, savedPath, info) {
  let path = savedPath, stats = null, called = false, made = "";
  try {
    if (!path) {
      const to = item.meta.saveTo ?? {};
      const how = externalSaveHow(item.meta);
      const r = await saveImageBlobEx(blob, to.dir && to.name && !rec?.pick
        ? { dir: to.dir, name: to.name, exactName: true, ...how, ifExists: "reuse" }
        : { dir: candidateDir(rec?.id ?? "batch"), name: to.name || item.meta?.name || item.id, ...how });
      path = r.path;
      stats = r.stats;
    }
    if (rec?.pick) return { ok: true, path, candidate: true, stats };
    const handler = batchApplyHandler(item.meta.apply);
    // bughunt6: no handler on THIS page (its module is off here, or a tab older than the code that sends such items) is not a
    // failed save: `noHandler` tells ingest to leave the item waiting (no attempt counted) for a page that has the handler
    if (!handler) return { ok: false, noHandler: true, error: `No handler "${item.meta.apply}" is registered (is its module active?); the image is saved at ${path}.`, path, stats };
    if (info?.gate && !(await info.gate(path))) return { ok: false, lost: true, path, stats };
    called = true;
    const out = await handler(externalArgs(item, rec, path, info?.cost));
    // 2026-12-09: a handler that saves its own file from this one (scene-gen: the map in the type's format) returns that
    // save's `stats`; the log row reports it, the raw passthrough save's size kept apart (rawBytes)
    if (out?.stats && typeof out.stats === "object") stats = handlerSaveStats(out, stats);
    if (out?.park) return { ok: true, path, candidate: true, parked: true, stats };
    // 2026-12-14: the handler's own file (a scene map, a painting) is the result Pracownia shows, not the raw one
    made = typeof out?.path === "string" ? out.path : "";
  } catch (e) {
    const own = called ? moduleErrorText(e) : "";
    return { ok: false, error: own || String(e?.message ?? e), path, stats, permanent: !!e?.permanent, ...(e?.reason ? { reason: e.reason } : {}) };
  }
  return { ok: true, path, stats, ...(made && made !== path ? { result: made } : {}) };
}

/**
 * How another module's result is saved: the caller's `output` recorded at submit (api.submitImageBatch, 2026-12-09)
 * re-encodes with it; none (or `passthrough`) = the provider's bytes untouched, as before.
 */
export const externalSaveHow = (meta) => (meta?.output && !meta.output.passthrough ? { optimize: outputOptsFor(meta, getConfig) } : { passthrough: true });

/**
 * The stats logged for a module's item whose handler saved its own file (`out` = {stats, path?}): that save's bytes / via /
 * format (the saved file's extension first), and the raw passthrough file's size as `rawBytes` (the raw save's, else the bytes
 * the handler read: its save's `bytesBefore`). Pure.
 */
export function handlerSaveStats(out, raw) {
  const s = out?.stats ?? {};
  const ext = String(out?.path ?? "").match(/\.([a-z0-9]{2,5})(?:\?.*)?$/i)?.[1]?.toLowerCase();
  const rawBytes = raw?.bytesAfter ?? raw?.bytesBefore ?? s.bytesBefore ?? null;
  return {
    bytesBefore: s.bytesBefore ?? rawBytes, bytesAfter: s.bytesAfter ?? null, via: s.via ?? null,
    format: (ext === "jpg" ? "jpeg" : ext) || s.format || null, rawBytes
  };
}

/** What a module's handler gets for one item (registerBatchApply). */
const externalArgs = (item, rec, path, cost, extra = {}) => ({
  path, item: { id: item.id, meta: item.meta }, payload: item.meta.payload ?? null, cost: Number(cost) || 0,
  // bugfix H-06: the item's `secret` (api.submitImageBatch) from this browser; null when another browser sent it
  secret: (rec?.id && itemSecret(rec.id, item.id)?.secret) ?? null,
  batch: { id: rec?.id ?? "", provider: rec?.provider ?? "", model: rec?.model ?? "" },
  ...extra
});

/**
 * The GM picked a version of another module's partia waiting for a pick (pick-app.mjs, the pick already claimed): the
 * file leaves the candidates folder for the item's `saveTo` folder (bugfix H-04; the candidate itself when the copy fails),
 * then the module's handler gets it with `picked: true` (apply it, the GM chose it). `cand` = {id, path, cost}.
 * @param {(path:string) => void} [onMade]  told the file the handler made of it, when it returns one
 * @returns {Promise<string>} the path handed to the handler
 */
export async function applyPickedExternal(rec, cand, onMade) {
  const item = rec?.items?.find((i) => i.id === cand?.id) ?? rec?.items?.[0];
  if (!item?.meta?.apply) throw new Error("Not a module's batch item.");
  const handler = batchApplyHandler(item.meta.apply);
  if (!handler) throw new Error(`No handler "${item.meta.apply}" is registered (is its module active?); the image is saved at ${cand.path}.`);
  let path = cand.path;
  if (inFolder(path, `${DATA_ROOT}/_candidates`)) {
    try { path = await keepPicked(cand.path, { dir: item.meta.saveTo?.dir || undefined, name: item.meta.saveTo?.name || item.meta.name }); }
    catch (e) { console.warn("moinens-ai-gen | pick: copying the chosen version out of the candidates folder failed", e); }
  }
  const out = await handler(externalArgs(item, rec, path, cand.cost, { picked: true }));
  if (typeof out?.path === "string" && out.path) onMade?.(out.path);
  return path;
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
