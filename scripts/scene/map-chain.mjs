// The level's map picture as a stack of tool results (2026-12-08): flatten, sketch and upscale each replace a level's map and keep
// the picture they replaced in their own record; map variants are other looks of the picture they were made from (the same
// framing). Each tool's Restore follows ONE rule, decided here (restoreDecision), so no tool's undo writes over another's record:
//  - its own result is on show (or a map variant made from it): the picture it replaced comes back ("original");
//  - another tool's result lies over its own (the walk down from the picture on show meets that tool first: a sketch painted over
//    the flattened map, a flattening of the upscale, ...): refused, the record stays ("<tool>OnTop"). Last done, first undone:
//    that tool's own Restore brings this tool's result back on show, then this Restore works;
//  - its result is nowhere under the picture on show (another picture was set by hand, or the list switched to an earlier map):
//    that picture stays ("keep"), the rest of the undo is done (flatten: the tiles back; sketch: the shapes back; upscale: no
//    longer marked as used) and the record goes.
// Each of sketch and upscale keeps ONE record per level, so while its result lies under another tool's it also may not replace
// that record (a new painting, a new upscale job, a dropped job: buriedBy): the forgotten result could hold flattened tiles that
// would show twice once uncovered, and its original would be lost. Flatten's record adds up its flattenings, so it never needs this.
// The map's version history (maphistory/map-history-core.mjs) jumps between pictures without a layer of its own: it puts back the
// flatten state a picture was shown with and leaves every tool record as it is. A picture holding baked tiles that no tool's record
// names any more (an upscale of a flattened map after the upscale's Restore, shown again by a jump) is known to the timeline only:
// `heldOf` (readChain) lets layerOf count it as part of the flattening, so flatten's Restore never shows its tiles twice.
// Pure rules (node tests: dev/test-flatten-chain.mjs); readChain gathers the records of a scene level (Foundry, flows only).
import { MODULE_ID } from "../constants.mjs";
import { recordOf as historyRecordOf, heldOf as historyHeldOf } from "../maphistory/map-history-core.mjs";
import { inLineage, recordOf as flatRecordOf } from "../flatten/flatten-core.mjs";
import { flatMarkOf, recordOf as variantsRecordOf } from "../variant/variant-core.mjs";
import { SKETCH_FLAG } from "../sketch/sketch-layout.mjs";

/** The tools whose Restore follows restoreDecision. */
export const MAP_TOOLS = Object.freeze(["flatten", "sketch", "upscale"]);
/** Longest walk down the stack (a guard against a record pointing in a circle). */
const MAX_DEPTH = 64;

/**
 * Which tool made picture `p` and the picture under it, or null (no tool's: the scene's own map or one set by hand).
 * `chain` = {flat: flatten record, markOf(path): the flattened file a picture holds (default: the record's own files), vrec: the
 * variants record, sketch: the sketch record {painted, previous}, upscale: the upscale record {applied, result, original, priorResult}}.
 * A flattened file (and a variants list's base / earlier map holding it) is flatten's (flatten-core "the chain"); a map variant is
 * the picture it was made from ("variant": looked through, never on top). `heldOf(path)`: the flattened file the map history knows a picture holds,
 * asked last (only for a picture no tool's record names).
 * @returns {{tool: "flatten" | "sketch" | "upscale" | "variant", below: string} | null}
 */
export function layerOf(p, { flat = null, markOf = null, vrec = null, sketch = null, upscale = null, heldOf = null } = {}) {
  if (!p) return null;
  // the tools' own results first, then the marks of baked tiles (2026-12-08: a variant / a variants base made from an upscale of
  // the flattened map is marked with the flattened file too, but the upscale still lies between them): a map variant is looked
  // through to the picture it was made from; a painting / the upscale's picture is that tool's; any other picture holding the
  // level's flattened tiles (a flattened file, a variants list's base / earlier map marked with one) is flatten's
  const it = vrec?.items?.find((i) => i.path === p && i.preset !== "original" && i.from && i.from !== p);
  if (it) return { tool: "variant", below: it.from };
  if (sketch?.painted && sketch.painted === p) return { tool: "sketch", below: sketch.previous ?? "" };
  const up = upscalePicture(upscale);
  if (up && up === p) return { tool: "upscale", below: upscale.original ?? "" };
  const mark = markOf ?? ((q) => flatMarkOf(flat, vrec, q));
  if (flat && inLineage(flat, mark(p))) return { tool: "flatten", below: flat.original ?? "" };
  if (flat && heldOf && inLineage(flat, heldOf(p))) return { tool: "flatten", below: flat.original ?? "" };
  return null;
}

/**
 * The flattened file a picture holds (its baked tiles), from the records: a flattened file or a map variant marked with one
 * (variant-core flatMarkOf), an upscale / variant of such a picture (walked down), or what the timeline knew (`heldOf`); a
 * painting holds none. `chain` = readChain's records. A map variant made from such a picture is marked with it (variant-flow
 * prepareVariant), so its tiles are never shown twice next to it after the flattening is restored.
 */
export function heldMark(p, chain = {}) {
  const mark = chain.markOf ?? ((q) => flatMarkOf(chain.flat, chain.vrec, q));
  const seen = new Set();
  while (p && !seen.has(p) && seen.size < MAX_DEPTH) {
    seen.add(p);
    const m = mark(p) || chain.heldOf?.(p) || "";
    if (m) return m;
    const l = layerOf(p, chain);
    if (!l || l.tool === "sketch" || l.tool === "flatten") return "";
    p = l.below;
  }
  return "";
}

/**
 * What `tool`'s Restore does while the level shows `current` (rules above).
 * @returns {{bg: "original" | "keep"} | {refuse: "flattenOnTop" | "sketchOnTop" | "upscaleOnTop"}}
 */
export function restoreDecision(tool, { current = "", ...chain } = {}) {
  let p = current, top = "";
  const seen = new Set();
  while (p && !seen.has(p) && seen.size < MAX_DEPTH) {
    seen.add(p);
    const l = layerOf(p, chain);
    if (!l) break;
    if (l.tool === tool) return top ? { refuse: `${top}OnTop` } : { bg: "original" };
    if (l.tool !== "variant" && !top) top = l.tool;
    p = l.below;
  }
  return { bg: "keep" };
}

/**
 * The upscale's picture on the map of record `up`: its used result, or (a new job started while an earlier upscale was on
 * show) the earlier job's used result it took over (`priorResult`), or "". Consecutive upscales share ONE original: the picture
 * on show before the first of them (each job is made from that original: upscale-flow prepareUpscale), so their Restore goes
 * straight back to it, one step like flatten's added-up record.
 */
export const upscalePicture = (up) => (up?.applied ? up.result || "" : up?.priorResult || "");

/**
 * What a new upscale job / a dropped one must keep of record `st` while the level shows `current`: the upscale's picture
 * (directly or under map variants made from it: restoreDecision "original") and the original under it, or null (nothing on show
 * is the upscale's: the record may go). `chain` = readChain's records ({upscale} is `st`).
 * @returns {{original: string, result: string} | null}
 */
export function upscaleKeep(st, { current = "", ...chain } = {}) {
  const result = upscalePicture(st);
  if (!st?.original || !result) return null;
  return restoreDecision("upscale", { current, ...chain, upscale: st }).bg === "original" ? { original: st.original, result } : null;
}

/**
 * The picture a new upscale job of target record `st` is made from while the target shows `current` (upscale-flow
 * prepareUpscale): the kept original while the upscale's picture itself is on show (its Restore goes straight back there), else
 * the picture on show.
 */
export const upscaleSource = (st, current = "") => {
  const shown = upscalePicture(st);
  return shown && shown === current && st?.original ? st.original : current;
};

/**
 * "" or "mapChanged": may a job's result (an upscale's "Use", a map variant's "show") go on show? Only while the picture the job
 * was made from (`jobSrc`) is still the one a new job would be made from now (`sourceNow`: upscaleSource / variant-core
 * sourceFor). Otherwise another tool (flatten, sketch, a map variant, an upscale Use / Restore) or a picture set by hand changed
 * the map meanwhile, and the result, a look of the older picture, would replace that change.
 */
export const staleSource = (jobSrc, sourceNow) => (jobSrc && jobSrc === sourceNow ? "" : "mapChanged");

/** "" or the refusal code ("<tool>OnTop") while `tool`'s own result lies under another tool's (restoreDecision's refusal). */
export const buriedBy = (tool, chain = {}) => restoreDecision(tool, chain).refuse ?? "";

/**
 * Before a tool's Restore changes the records: the map history names the pictures it has not named yet NOW, while every tool's
 * record still says what they are (fix 2026-12-09, second alleys paint run: 2 of 6 paintings restored within a second were filed
 * as "hand", not "sketch": the history settles 700 ms after a change, and its classify asks the sketch record the Restore had
 * just removed). Never blocks the Restore.
 */
export async function settleHistory(scene) {
  try { await globalThis.game?.modules?.get?.(MODULE_ID)?.api?.history?.settle?.(scene); }
  catch (e) { console.warn(`${MODULE_ID} | map history: settle before a Restore`, e); }
}

/**
 * The records of scene level `levelId` that restoreDecision reads: {flat, markOf, vrec, sketch, upscale, heldOf} (a sketch / upscale
 * record of another level is left out; heldOf: the map history's marks). `upscale` given = that record (the caller has read it already).
 */
export async function readChain(scene, levelId, { upscale } = {}) {
  const lid = levelId ?? "";
  const flat = flatRecordOf(scene, lid);
  const vrec = variantsRecordOf(scene, lid);
  const sk = scene?.flags?.[MODULE_ID]?.[SKETCH_FLAG] ?? null;
  let up = upscale;
  if (up === undefined) {
    up = null;
    try {
      const Uf = await import("../upscale/upscale-flow.mjs");
      up = Uf.readState(Uf.targetFor(scene, { levelId: lid }));
    } catch (e) { console.warn(`${MODULE_ID} | map chain: upscale record`, e); }
  }
  return {
    flat, vrec, markOf: (p) => flatMarkOf(flat, vrec, p),
    sketch: sk && (!sk.levelId || sk.levelId === lid) ? sk : null,
    upscale: up && (!up.levelId || up.levelId === lid) ? up : null,
    heldOf: historyHeldOf(historyRecordOf(scene, lid))
  };
}
