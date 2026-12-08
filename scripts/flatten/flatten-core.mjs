// Flatten (2026-12-08, owner: "BatlGrid umie spłaszczyć mapę razem z kafelkami, u nas na razie się nie da"): the GM bakes the
// viewed level's floor tiles into the level's background picture, safely and reversibly. Pure rules here (node tests:
// dev/test-flatten.mjs); the drawing, files and documents in flatten-flow.mjs, the window in flatten-app.mjs.
//
// Which tiles go into the picture ("bake"): the tiles that lie ON the map of this level, as every player sees them. Every other
// tile stays a tile, with its reason (KEEP_REASONS):
//  - overhead (elevation at or above the level's top): roofs, they must keep occluding tokens;
//  - raised (above the level's bottom, under its top): Map Parallax lifts them as blocks over the depth and moinen-maps' damage
//    lies under them (its floor tiles are only those at the bottom: destruction/floor-tiles.mjs), so in the map they would change;
//  - mapLayers: moinen-maps' water (240) or roads (245) are drawn under the tile (floor tiles lie over them); in the picture they
//    would lie over it (found by drawing those layers in the tile's own rect, flatten-flow overLayers); the GM may bake them anyway;
//  - hidden (players do not see them), invisible (alpha 0), video (a moving picture), no picture, occluding (an occlusion mode set),
//    another level, already flattened, outside the map picture (its pixels have no place in the new file).
// The new picture has the SAME pixel grid as the old one (same size unless the WebP / memory caps force it smaller), so the scene's
// size, grid, the level's texture placement, the depth map and Map Parallax's per-map values all stay valid.
// Undo: the baked tiles are hidden + locked with a flag that remembers their own hidden / locked (never deleted); the level's record
// (scene flag `flatten.<levelId>`) keeps the FIRST original picture, so flattening again and then restoring goes back to the start.
import { MODULE_ID } from "../constants.mjs";

/** Tile flag: {level, hidden, locked, at} - this tile's pixels are in the level's flattened picture. */
export const FLAT_FLAG = "flat";
/** Scene flag: {[levelId]: {original, result, results: [every flattened file], tiles: [ids], w, h, at, by, n}} - a flattened level and how to undo it. */
export const FLATTEN_FLAG = "flatten";
/** Longest side of one rendered chunk (also never above the GPU's MAX_TEXTURE_SIZE). */
export const CHUNK_EDGE = 4096;
/** WebP quality of the flattened picture (as the stitched upscale). */
export const FLAT_QUALITY = 0.92;
/** WebP cannot hold a side over 16383 px (upscale-core WEBP_MAX_EDGE). */
export const WEBP_MAX_EDGE = 16383;
/** Pixels of the result at most (upscale-core MAX_OUT_PIXELS: one RGBA canvas of the whole map is held while it is encoded). */
export const MAX_OUT_PIXELS = 160_000_000;
/** The order in which the reasons are listed. */
export const KEEP_REASONS = Object.freeze(["overhead", "raised", "hidden", "occluding", "mapLayers", "video", "invisible", "noPicture", "outside", "otherLevel", "flat", "notLoaded"]);
/** Side (px) of the coverage test of moinen-maps' water / roads under a tile (flatten-flow overLayers). */
export const LAYER_TEST_EDGE = 96;
/** Alpha (0..255) above which a layer pixel counts as covering. */
export const LAYER_TEST_ALPHA = 8;

const VIDEO = /\.(webm|mp4|m4v|ogv|ogg|mov|mkv)(\?.*)?$/i;
const num = (v, d = 0) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? d : Number(v));
export const isVideoSrc = (src) => VIDEO.test(String(src ?? ""));
export const isFlatDoc = (doc) => !!doc?.flags?.[MODULE_ID]?.[FLAT_FLAG];

/**
 * Axis-aligned scene rect {x, y, w, h} of a tile document (v14: x/y = the anchor point, the tile turns about it; Map Parallax
 * tiles.mjs tileSceneRect does the same).
 */
export function tileRect(doc) {
  const w = Math.abs(num(doc?.width)), h = Math.abs(num(doc?.height));
  const px = num(doc?.x), py = num(doc?.y);
  const ax = num(doc?.texture?.anchorX, 0.5), ay = num(doc?.texture?.anchorY, 0.5);
  const r = (num(doc?.rotation) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const lx = (u - ax) * w, ly = (v - ay) * h;
    const x = px + lx * c - ly * s, y = py + lx * s + ly * c;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Is rect `a` inside rect `b` ({x, y, w, h}; `eps` scene px of slack for rounding)? */
export const rectInside = (a, b, eps = 1) => !!a && !!b && a.x >= b.x - eps && a.y >= b.y - eps && a.x + a.w <= b.x + b.w + eps && a.y + a.h <= b.y + b.h + eps;

const levelsOf = (doc) => {
  const lv = doc?.levels;
  if (!lv) return [];
  return Array.isArray(lv) ? lv : [...lv];
};

/**
 * "bake" or the reason the tile stays a tile. `ctx` = {levelId, bottom, top (null = no limit), mapRect ({x,y,w,h} of the map
 * picture in scene px, null = no check)}.
 */
export function tileVerdict(doc, { levelId = null, bottom = 0, top = null, mapRect = null } = {}) {
  if (isFlatDoc(doc)) return "flat";
  const lv = levelsOf(doc);
  if (levelId && lv.length && !lv.includes(levelId)) return "otherLevel";
  if (doc?.hidden) return "hidden";
  const el = num(doc?.elevation);
  if (top !== null && top !== undefined && el >= num(top, Infinity)) return "overhead";
  if (el > num(bottom, -Infinity)) return "raised";
  const modes = doc?.occlusion?.modes;
  const occl = modes ? (Array.isArray(modes) ? modes : [...modes]) : [];
  if (occl.some((m) => num(m) > 0)) return "occluding";
  const src = doc?.texture?.src;
  if (!src) return "noPicture";
  if (isVideoSrc(src)) return "video";
  if (!(num(doc?.alpha, 1) > 0)) return "invisible";
  if (mapRect && !rectInside(tileRect(doc), mapRect)) return "outside";
  return "bake";
}

/** Split tile documents: {bake: [docs], keep: {reason: count}} (keep lists only reasons that occur, in KEEP_REASONS order). */
export function sortTiles(docs, ctx = {}) {
  const bake = [], counts = {};
  for (const d of docs ?? []) {
    const v = tileVerdict(d, ctx);
    if (v === "bake") bake.push(d);
    else counts[v] = (counts[v] ?? 0) + 1;
  }
  const keep = {};
  for (const r of KEEP_REASONS) if (counts[r]) keep[r] = counts[r];
  return { bake, keep };
}

/**
 * Size of the flattened picture: the old picture's own pixels (tw x th), made smaller only when WebP or the memory cap
 * demands it (proportions kept). @returns {{w, h, k, shrunk}}
 */
export function outputSize(tw, th, { maxEdge = WEBP_MAX_EDGE, maxPixels = MAX_OUT_PIXELS } = {}) {
  const W = Math.max(1, Math.round(num(tw, 1))), H = Math.max(1, Math.round(num(th, 1)));
  let k = Math.min(1, maxEdge / Math.max(W, H));
  if (W * H * k * k > maxPixels) k = Math.sqrt(maxPixels / (W * H));
  const w = Math.max(1, Math.min(maxEdge, Math.floor(W * k))), h = Math.max(1, Math.min(maxEdge, Math.floor(H * k)));
  return { w, h, k: w / W, shrunk: w !== W || h !== H };
}

/** Chunks [{x, y, w, h}] covering w x h, each at most `edge` on a side, row by row. */
export function chunkGrid(w, h, edge = CHUNK_EDGE) {
  const e = Math.max(1, Math.floor(edge)), out = [];
  for (let y = 0; y < h; y += e) for (let x = 0; x < w; x += e) out.push({ x, y, w: Math.min(e, w - x), h: Math.min(e, h - y) });
  return out;
}

/** Inverse of an affine matrix {a, b, c, d, tx, ty} (PIXI: x' = a x + c y + tx, y' = b x + d y + ty). */
export function invert(m) {
  const det = m.a * m.d - m.b * m.c;
  if (!det) throw new Error("singular matrix");
  return { a: m.d / det, b: -m.b / det, c: -m.c / det, d: m.a / det, tx: (m.c * m.ty - m.d * m.tx) / det, ty: (m.b * m.tx - m.a * m.ty) / det };
}

export const apply = (m, x, y) => [m.a * x + m.c * y + m.tx, m.b * x + m.d * y + m.ty];

/**
 * Scene px -> the new picture's pixels (W x H), for a background mesh with local transform `L` (to canvas.primary = scene px),
 * anchor {x, y} and texture size `ow` x `oh` (texture.orig): a texture point u lies at local (u - anchor * orig), so
 * out = (W / ow, H / oh) * (L^-1 p + anchor * orig). The same grid as the old picture, whatever the level's fit / offset / turn.
 */
export function pictureMatrix(L, anchor, ow, oh, W, H) {
  const i = invert(L), kx = W / ow, ky = H / oh, ax = num(anchor?.x, 0) * ow, ay = num(anchor?.y, 0) * oh;
  return { a: kx * i.a, b: ky * i.b, c: kx * i.c, d: ky * i.d, tx: kx * (i.tx + ax), ty: ky * (i.ty + ay) };
}

/**
 * Scene px -> a tile's own rect drawn `edge` px on its longer side (turned with the tile): its local transform is the turn about
 * the anchor point (x, y). @returns {{M, w, h}}
 */
export function tileMatrix(doc, edge = LAYER_TEST_EDGE) {
  const tw = Math.max(1, Math.abs(num(doc?.width))), th = Math.max(1, Math.abs(num(doc?.height)));
  const k = edge / Math.max(tw, th), w = Math.max(1, Math.round(tw * k)), h = Math.max(1, Math.round(th * k));
  const r = (num(doc?.rotation) * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const L = { a: c, b: s, c: -s, d: c, tx: num(doc?.x), ty: num(doc?.y) };
  return { M: pictureMatrix(L, { x: num(doc?.texture?.anchorX, 0.5), y: num(doc?.texture?.anchorY, 0.5) }, tw, th, w, h), w, h };
}

/** Does RGBA data hold a pixel with alpha over `min`? */
export function anyAlpha(data, min = LAYER_TEST_ALPHA) {
  for (let i = 3; i < data.length; i += 4) if (data[i] > min) return true;
  return false;
}

/** The same matrix for the chunk whose top-left output pixel is (cx, cy). */
export const chunkMatrix = (M, cx, cy) => ({ ...M, tx: M.tx - cx, ty: M.ty - cy });

/** Scene rect {x, y, w, h} (axis-aligned) of the picture quad: the inverse of pictureMatrix over [0,W]x[0,H]. */
export function pictureRect(M, W, H) {
  const i = invert(M);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [u, v] of [[0, 0], [W, 0], [0, H], [W, H]]) {
    const [x, y] = apply(i, u, v);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Update of a baked tile: hidden + locked, its own values remembered in the flag. */
export function tileFlattenPatch(doc, levelId, at = Date.now()) {
  return {
    _id: doc._id ?? doc.id, hidden: true, locked: true,
    [`flags.${MODULE_ID}.${FLAT_FLAG}`]: { level: levelId ?? null, hidden: !!doc.hidden, locked: !!doc.locked, at }
  };
}

/** Update that undoes tileFlattenPatch (the tile's own hidden / locked back, the flag gone). */
export function tileRestorePatch(doc) {
  const f = doc?.flags?.[MODULE_ID]?.[FLAT_FLAG] ?? {};
  return { _id: doc._id ?? doc.id, hidden: !!f.hidden, locked: !!f.locked, [`flags.${MODULE_ID}.-=${FLAT_FLAG}`]: null };
}

/** The tiles flattened into level `levelId` (by their flag). */
export const flatTilesOf = (docs, levelId) => (docs ?? []).filter((d) => isFlatDoc(d) && (d.flags[MODULE_ID][FLAT_FLAG].level ?? null) === (levelId ?? null));

/** The level's record (scene flags), or null. */
export const recordOf = (scene, levelId) => scene?.flags?.[MODULE_ID]?.[FLATTEN_FLAG]?.[levelId] ?? null;

/**
 * The record after one more flattening: the FIRST original stays (restore goes back to the start), tiles are added up, `n`
 * counts the flattenings. `prev` may be null.
 */
export function nextRecord(prev, { original, result, tiles = [], w, h, at = Date.now(), by = null }) {
  const ids = [...new Set([...(prev?.tiles ?? []), ...tiles])];
  const results = [...new Set([...resultsOf(prev), ...(result ? [result] : [])])];
  return { original: prev ? prev.original ?? null : original ?? null, result, results, tiles: ids, w, h, at, by, n: (prev?.n ?? 0) + 1 };
}

// ---------- the chain with the other map tools (2026-12-08: a variant of a flattened map + Restore showed the tiles twice) ----------
// The rule: a picture holding baked tiles ("flattened lineage": a flattened file, or a map variant / upscale made from one) is on
// show exactly while its flattening is in effect (the record holds the file in `results`, the tiles are hidden), and a picture
// without them is never on show while it is. So:
//  - Restore while the level shows the lineage (the flattened file, or a variant made from it) puts back the record's original
//    (depth carried); the variants made from the flattened map stay in the variants list, marked (variant-core flatMarkOf), and
//    cannot be shown again until the same flattening is in effect (variant-core switchBlock);
//  - Restore while another tool's result lies over the lineage (a sketch painted over it, an upscale of it) is refused: that tool's
//    own Restore would bring the baked picture back over the restored tiles. Undo that tool first (last done, first undone);
//  - any other picture (set by hand): the tiles come back, the picture stays (as before).

/** Every flattened file of a record (re-flattening adds one; records from before `results` have only `result`). */
export const resultsOf = (rec) => (rec ? [...new Set([...(rec.results ?? []), ...(rec.result ? [rec.result] : [])])] : []);

/** Is `mark` (a flattened file a picture was made from) one of this record's results, i.e. are its tiles hidden now? */
export const inLineage = (rec, mark) => !!mark && resultsOf(rec).includes(mark);

/**
 * What Restore does. `current`: the level's picture; `markOf(path)`: the flattened file a picture holds ("" = none; default: the
 * record's own results only); `sketch`: the level's sketch record {painted, previous}; `upscale`: its upscale record {applied,
 * result, original}. @returns {{bg: "original" | "keep"} | {refuse: "sketchOnTop" | "upscaleOnTop"}}
 */
export function restoreDecision({ rec, current = "", markOf = null, sketch = null, upscale = null } = {}) {
  const mark = markOf ?? ((p) => (resultsOf(rec).includes(p) ? p : ""));
  const baked = (p) => !!p && inLineage(rec, mark(p));
  if (baked(current)) return { bg: "original" };
  if (sketch?.painted && sketch.painted === current && baked(sketch.previous)) return { refuse: "sketchOnTop" };
  if (upscale?.applied && upscale.result && upscale.result === current && baked(upscale.original)) return { refuse: "upscaleOnTop" };
  return { bg: "keep" };
}

/** Base name of the flattened file: the old picture's name (or the scene's) + "-flat", no extension, no folders. */
export function flatName(src, fallback = "map") {
  const base = String(src ?? "").split(/[?#]/)[0].split("/").pop().replace(/\.[^.]+$/, "").replace(/-flat(-[0-9a-z]+)?$/i, "");
  return `${base || fallback}-flat`;
}
