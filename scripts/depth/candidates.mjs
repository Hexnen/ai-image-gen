// D235-D239 (owner, 2026-12-01): the paid pictures of the generative depth engine kept in `ai-image-gen/_candidates/depth/`
// (`<stem>.<run>.<ext>`, written by runDepth's keep callback BEFORE post-processing) are emptied ("tombstone": the same
// name overwritten by a 1x1 picture, save-image.mjs tombstoneFile; Foundry cannot delete files) once nothing can use them.
//
// Who reads such a picture:
//   (a) "Save again" (runDepth `recover`) after a run failed AFTER the paid call: no map from it was saved, so no sidecar
//       names it. The offer lives only in memory (depth window, pipeline step), never in a document.
//   (b) "Align to picture" (realignDepth) of an UNWARPED generative map that names it (sidecar `candidate`, else the run
//       name, candidateFor). A map warped at generation or by an earlier realign starts from the saved map instead.
// Rule (D235): a candidate is emptied when (1) a saved map's sidecar names it exactly (a map from it exists: (a) cannot
// happen any more) and (2) the image's ACTIVE map is not an unwarped generative version made from it (so (b) cannot
// pick it for the active map). Anything else is kept: an image this world's depth index does not know, a candidate without
// a saved map (a failed paid run: "Save again" / api.depth.run({recover}) can still turn it into a map), the active
// unwarped version's picture. A version that is not active any more can still be realigned explicitly
// (api.depth.realign({depthPath})) or made active again (api.parallax remember): then the realign starts from the saved
// map (D236 fallback), which is what a warped map does anyway.
//
// Pure: no Foundry, no I/O (Node tests: dev/test-depth-candidates.mjs). The I/O around it lives in run.mjs.
import { DATA_ROOT } from "../constants.mjs";
import { depthPathsFor } from "./post.mjs";
import { normalizeImagePath } from "./depth-index.mjs";

/** Where paid generative pictures are kept until their map is saved (W6-R). */
export const DEPTH_CANDIDATE_DIR = `${DATA_ROOT}/_candidates/depth`;
/**
 * v7 (2026-12-09, NB3 normals): the paid normals picture of a run, kept under the SAME `<stem>.<run>` as its depth picture in this
 * sub-folder (the sweep above lists only DEPTH_CANDIDATE_DIR itself, so it never touches them); emptied once its map's normals
 * file is written (run.mjs).
 */
export const NORMALS_CANDIDATE_DIR = `${DEPTH_CANDIDATE_DIR}/normals`;

/** `<dir>/<stem>.<run>` of a kept picture in `from` (no extension), moved to folder `to`; null when it is not one. */
function swapBase(path, from, to) {
  const p = normalizeImagePath(String(path ?? ""));
  if (!p.startsWith(`${from}/`)) return null;
  const name = p.slice(from.length + 1);
  const m = /^([^/]+\.[0-9a-z]+)\.(png|webp|jpe?g)$/i.exec(name);
  return m ? `${to}/${m[1]}` : null;
}
/** v7: a kept depth picture -> where its normals picture is kept (without extension), or null. */
export const normalsCandidateBase = (depthCandidate) => swapBase(depthCandidate, DEPTH_CANDIDATE_DIR, NORMALS_CANDIDATE_DIR);
/** v7: a kept normals picture -> its depth picture's name (without extension), or null. */
export const depthCandidateBase = (normalsCandidate) => swapBase(normalsCandidate, NORMALS_CANDIDATE_DIR, DEPTH_CANDIDATE_DIR);

/** A file not larger than this is a tombstone (the 1x1 PNG / WebP / JPEG is 40-700 B; a real picture is 100s of KB). Same as upscale's TOMB_MAX_BYTES. */
export const CANDIDATE_TOMB_MAX_BYTES = 1024;
/** A decoded picture this small is a tombstone too (when the server gave no size): never a usable depth picture. */
export const TOMB_MAX_PIXELS = 4;

export const isTombSize = (n) => Number.isFinite(n) && n >= 0 && n <= CANDIDATE_TOMB_MAX_BYTES;
export const isTombPicture = (pic) => !(pic?.w > 0 && pic?.h > 0) || pic.w * pic.h <= TOMB_MAX_PIXELS;

/**
 * A kept paid picture directly in DEPTH_CANDIDATE_DIR -> {path, stem, run, rev, ext}, else null. `rev` = the run time
 * (base36 ms, as in the map names), 0 when unreadable.
 */
export function parseCandidate(path) {
  const p = normalizeImagePath(String(path ?? ""));
  const pre = `${DEPTH_CANDIDATE_DIR}/`;
  if (!p.startsWith(pre)) return null;
  const name = p.slice(pre.length);
  if (!name || name.includes("/")) return null;
  const m = /^(.+)\.([0-9a-z]+)\.(png|webp|jpe?g)$/i.exec(name);
  if (!m) return null;
  const rev = parseInt(m[2], 36);
  return { path: p, stem: m[1], run: m[2], rev: Number.isFinite(rev) ? rev : 0, ext: m[3].toLowerCase() };
}

/** The kept paid picture of a generative map, when it is still on disk: sidecar `candidate`, else by run name. */
export function candidateFor(key, map, listed) {
  const named = map.meta?.candidate ? normalizeImagePath(map.meta.candidate) : null;
  if (named && listed.has(named)) return named;
  const run = String(map.run ?? "").replace(/-\d+$/, "");
  if (!run) return null;
  const stem = depthPathsFor(key).stem;
  for (const ext of ["png", "webp", "jpg"]) {
    const p = `${DEPTH_CANDIDATE_DIR}/${stem}.${run}.${ext}`;
    if (listed.has(p)) return p;
  }
  return null;
}

/**
 * Would "Align to picture" of the ACTIVE map (activeGenerativeMap's result or null) read `cand`? Mirrors realignDepth:
 * a warped map starts from itself, an unwarped one from the picture candidateFor finds.
 */
export function activeNeeds(key, active, cand) {
  if (!active || active.meta?.align?.warped) return false;
  return candidateFor(key, active, new Set([cand])) === cand;
}

/**
 * D235: keep or empty one candidate. `key` = its image (null: not known in this world), `active` = the image's active
 * generative map (null when the active map is not generative / none), `sidecars` = sidecars of this image's generative
 * maps (objects), `size` = bytes (HEAD; null = unknown).
 * @returns {{clear:boolean, why:string}}
 */
export function candidateDecision({ cand, key = null, active = null, sidecars = [], size = null } = {}) {
  const c = parseCandidate(cand);
  if (!c) return { clear: false, why: "not-a-candidate" };
  if (isTombSize(size)) return { clear: false, why: "already-empty" };
  if (!key || depthPathsFor(key).stem !== c.stem) return { clear: false, why: "no-image" };
  if (activeNeeds(key, active, c.path)) return { clear: false, why: "active-unwarped" };
  const saved = (sidecars ?? []).some((m) => m && typeof m === "object" && typeof m.candidate === "string" && normalizeImagePath(m.candidate) === c.path);
  if (!saved) return { clear: false, why: "no-saved-map" };
  return { clear: true, why: "used" };
}

/** stem -> image key for the images of this world's depth index (`keys`); a stem shared by two keys (hash clash) is dropped. */
export function stemsOf(keys) {
  const out = new Map(), dup = new Set();
  for (const k of keys ?? []) {
    if (!k) continue;
    const s = depthPathsFor(k).stem;
    if (out.has(s) && out.get(s) !== k) dup.add(s);
    else out.set(s, k);
  }
  for (const s of dup) out.delete(s);
  return out;
}
