// 2026-11-30 character pipeline, phase 3: the Foundry side of the key-colour cut. Reads the portrait's pixels, runs the
// chroma cut (or the native-alpha cut) of keycut-core.mjs on this page's CPU (no GPU, no model, no network) and keeps
// the actor's list of keys found ON its figure (the next generation picks another key). The pipeline's cutout step
// (pipeline-run.mjs) decides the fallback (ToonOut) from the result.
import { MODULE_ID } from "../constants.mjs";
import { pixelsOf } from "../cutout/cutout-core.mjs";
import { keyCutout, alphaCut, avoidList } from "./keycut-core.mjs";

export const AVOID_FLAG = "keyAvoid";

/**
 * The first cut of a keyed / transparent picture.
 * @param {HTMLImageElement} img  the decoded portrait
 * @param {{kind: "chroma"|"alpha", key?: string}} o
 * @returns {{res: object, result: object|null, ms: number}}  result = a cutout result for saveCutout when usable
 */
export function firstCut(img, { kind, key = "cyan", src = "" } = {}) {
  const w = img.naturalWidth ?? img.width, h = img.naturalHeight ?? img.height;
  const t0 = performance.now();
  const px = pixelsOf(img, w, h);
  const res = kind === "alpha" ? alphaCut(px, w, h) : keyCutout(px, w, h, { key });
  const ms = performance.now() - t0;
  const result = res.ok
    ? { rgba: res.rgba, w, h, method: kind === "alpha" ? "alpha" : "chroma", cost: 0, src, model: kind === "alpha" ? "alpha" : `chroma-${res.key}${res.fixed ? "+repair" : ""}`, ms, key: res.key ?? null, repaired: !!res.repaired, fixed: res.fixed ?? 0 }
    : null;
  return { res, result, ms };
}

/** Remember that `key` was found on this actor's figure (its next generations pick another key). */
export async function rememberAvoid(doc, key) {
  if (!doc?.setFlag || !key) return;
  try { await doc.setFlag(MODULE_ID, AVOID_FLAG, avoidList(doc.getFlag(MODULE_ID, AVOID_FLAG), key)); }
  catch (e) { console.warn(`${MODULE_ID} | keycut: remember key`, e); }
}
