// Flatten, the browser part (rules: flatten-core.mjs). GM only, on the VIEWED scene and level (the picture is drawn from the canvas).
//  - planFlatten: what would happen (tiles baked / kept with reasons, size, warnings) - changes nothing;
//  - runFlatten: the level's map + its floor tiles drawn by tile-image `renderPrimary` (the AI Tile's own capture, not a copy) in the
//    old picture's own pixel grid, chunk by chunk (never a texture over CHUNK_EDGE / MAX_TEXTURE_SIZE), saved as a new WebP; the
//    record is written first, then ai-gen's depth carry (scene-map carryMapDepth: depth relink + the hook moinensAiGen.mapReplaced,
//    where Map Parallax moves its per-map values), then the new picture, then the tiles hidden with the flag;
//  - restoreFlatten: the first original picture back (depth carried back the same way), the tiles as they were, the record gone.
//    The flattened file is kept (Foundry cannot delete files; the old file was never touched). With the other map tools it
//    follows flatten-core "the chain" (restoreDecision): a variant of the flattened map on show goes back to the original too;
//    a sketch / upscale lying over the flattened map is undone first (refused with a reason).
//  (the hiding of flattened tiles on every client: flatten-entry.mjs)
// Not baked (they stay live and draw over the new picture as before): moinen-maps' layers (water, roads, damage, districts, fire),
// lights, weather, tokens, drawings. Damage strokes are baked again by moinen-maps from the new ground (its ground key holds the
// background's path and the floor tiles), the window says so. moinen-maps draws its floor tiles OVER its water and roads; a baked
// tile would end up under them, so a tile with water / road pixels under it stays a tile unless the GM ticks it (overLayers).
import { MODULE_ID, DATA_ROOT } from "../constants.mjs";
import { renderPrimary, sceneLevel } from "../tile/tile-image.mjs";
import { saveImageBlobEx, slug } from "../save-image.mjs";
import * as C from "./flatten-core.mjs";
import { recordOf as variantsRecordOf, flatMarkOf } from "../variant/variant-core.mjs";
import { SKETCH_FLAG } from "../sketch/sketch-layout.mjs";

const MAPS_ID = "moinen-maps";
/** moinen-maps' live map layers that lie UNDER floor tiles (water 240, roads 245): after flattening they lie over the old tiles. */
const LIVE_UNDER = [240, 245];

const err = (code, message = code) => Object.assign(new Error(message), { code });
const isPicture = (src) => !!src && !C.isVideoSrc(src) && !/\.svg(\?|$)/i.test(src);
const nextFrame = () => new Promise((r) => setTimeout(r, 0));

/** Damage strokes of moinen-maps on the viewed scene (its api; 0 without the module). */
function damageStrokes() {
  try {
    const st = game.modules.get(MAPS_ID)?.active ? game.modules.get(MAPS_ID)?.api?.destruction?.state?.() : null;
    return Array.isArray(st?.o) ? st.o.length : 0;
  } catch { return 0; }
}

/** Are moinen-maps' water / roads drawn on this scene (layers under the floor tiles with something in them)? */
function liveLayersUnder() {
  return (canvas.primary?.children ?? []).some((c) => LIVE_UNDER.includes(c.sortLayer) && c.visible && c.renderable !== false && (c.children?.length ?? 0) > 0);
}

/**
 * The tiles (ids) under which moinen-maps' water or roads are drawn: those layers alone rendered in each tile's own (turned) rect at
 * LAYER_TEST_EDGE px; any covering pixel counts. Such a tile, baked, would end up UNDER the water / road instead of over it.
 */
function overLayers(docs) {
  const out = new Set();
  if (!docs.length || !liveLayersUnder()) return out;
  const include = (k) => k.kind === "other" && LIVE_UNDER.includes(k.sortLayer);
  for (const d of docs) {
    const { M, w, h } = C.tileMatrix(d);
    const c = renderPrimary(new PIXI.Matrix(M.a, M.b, M.c, M.d, M.tx, M.ty), w, h, { include, plain: true });
    if (C.anyAlpha(c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, w, h).data)) out.add(d.id);
  }
  return out;
}

/**
 * The picture's geometry on the viewed level: the matrix scene px -> its own pixels and its size. Without a picture: the scene rect
 * at 1 px per scene px. @returns {{M, W, H, rect, hasPicture}}
 */
function geometry(src) {
  const bg = canvas.primary?.background, tex = bg?.texture;
  if (isPicture(src) && tex?.valid && tex !== PIXI.Texture.WHITE && tex !== PIXI.Texture.EMPTY) {
    bg.transform.updateLocalTransform();
    const L = bg.transform.localTransform, ow = tex.orig.width, oh = tex.orig.height;
    const res = tex.baseTexture.resolution || 1;
    const size = C.outputSize(Math.round(ow * res), Math.round(oh * res));
    const M = C.pictureMatrix({ a: L.a, b: L.b, c: L.c, d: L.d, tx: L.tx, ty: L.ty }, bg.anchor, ow, oh, size.w, size.h);
    return { M, W: size.w, H: size.h, size, rect: C.pictureRect(M, size.w, size.h), hasPicture: true, native: [Math.round(ow * res), Math.round(oh * res)] };
  }
  const r = canvas.dimensions.sceneRect;
  const size = C.outputSize(r.width, r.height);
  const M = { a: size.w / r.width, b: 0, c: 0, d: size.h / r.height, tx: -r.x * size.w / r.width, ty: -r.y * size.h / r.height };
  return { M, W: size.w, H: size.h, size, rect: { x: r.x, y: r.y, w: r.width, h: r.height }, hasPicture: false, native: [r.width, r.height] };
}

/**
 * What flattening the viewed level would do. Throws {code}: gm | notViewed | noLevel | video. `underLayers`: also bake the tiles
 * that lie over moinen-maps' water / roads (they will lie under them); otherwise they stay tiles (keep.mapLayers, `under` = their count).
 * @returns {{scene, level, levelId, src, geo, bake: TileDocument[], keep: object, under: number, damage: number, liveLayers: boolean, record}}
 */
export function planFlatten(scene = globalThis.canvas?.scene, { underLayers = false } = {}) {
  if (!game.user?.isGM) throw err("gm");
  if (!scene || !canvas?.ready || canvas.scene !== scene) throw err("notViewed");
  const level = canvas.level ?? sceneLevel(scene);
  if (!level) throw err("noLevel");
  const src = level.background?.src ?? "";
  if (src && !isPicture(src)) throw err("video");
  const geo = geometry(src);
  const ctx = { levelId: level.id, bottom: level.elevation?.bottom ?? -Infinity, top: level.elevation?.top ?? null, mapRect: geo.rect };
  const { bake, keep } = C.sortTiles(scene.tiles.contents, ctx);
  // a tile whose picture is not loaded on this page cannot be drawn: it stays a tile
  const ready = bake.filter((d) => { const t = d.object?.mesh?.texture; return !!t?.valid && t !== PIXI.Texture.EMPTY; });
  const over = overLayers(ready);
  const final = underLayers ? ready : ready.filter((d) => !over.has(d.id));
  if (ready.length < bake.length) keep.notLoaded = bake.length - ready.length;
  if (!underLayers && over.size) keep.mapLayers = over.size;
  const ordered = {};
  for (const r of C.KEEP_REASONS) if (keep[r]) ordered[r] = keep[r];
  return { scene, level, levelId: level.id, src, geo, bake: final, keep: ordered, under: over.size, underLayers, damage: damageStrokes(), liveLayers: underLayers && over.size > 0, record: C.recordOf(scene, level.id) };
}

/** Draw the flattened picture (chunks into one canvas). @returns {Promise<OffscreenCanvas|HTMLCanvasElement>} */
async function drawPicture(plan, { onProgress } = {}) {
  const { M, W, H, hasPicture } = plan.geo;
  const ids = new Set(plan.bake.map((d) => d.id));
  const include = (k) => (k.kind === "background" ? hasPicture : k.kind === "tile" && ids.has(k.id));
  const gl = canvas.app.renderer.gl;
  const edge = Math.min(C.CHUNK_EDGE, gl?.getParameter?.(gl.MAX_TEXTURE_SIZE) ?? C.CHUNK_EDGE);
  const out = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(W, H) : Object.assign(document.createElement("canvas"), { width: W, height: H });
  const ctx = out.getContext("2d");
  const chunks = C.chunkGrid(W, H, edge);
  for (let i = 0; i < chunks.length; i++) {
    const q = chunks[i], m = C.chunkMatrix(M, q.x, q.y);
    const piece = renderPrimary(new PIXI.Matrix(m.a, m.b, m.c, m.d, m.tx, m.ty), q.w, q.h, { include, plain: true });
    ctx.drawImage(piece, q.x, q.y);
    piece.width = piece.height = 0;
    onProgress?.((i + 1) / chunks.length, i + 1, chunks.length);
    await nextFrame();
  }
  return out;
}

const toWebp = (c) => (typeof c.convertToBlob === "function"
  ? c.convertToBlob({ type: "image/webp", quality: C.FLAT_QUALITY })
  : new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("toBlob failed"))), "image/webp", C.FLAT_QUALITY)));

/** The flattened picture as a Blob without saving anything (live checks; `plan` = planFlatten's). */
export async function previewFlatten(plan = planFlatten(), o = {}) {
  return toWebp(await drawPicture(plan, o));
}

/**
 * Flatten the viewed level (`underLayers`: planFlatten's). `onStatus(code, data)`: draw {pct, chunk, chunks} | save | apply. Throws {code}: noTiles (+ planFlatten's).
 * @returns {Promise<{path, w, h, tiles, kept, ms, bytes}>}
 */
export async function runFlatten({ scene = globalThis.canvas?.scene, underLayers = false, onStatus = null } = {}) {
  const t0 = performance.now();
  const plan = planFlatten(scene, { underLayers });
  if (!plan.bake.length) throw err("noTiles");
  const { level, levelId, src } = plan;
  const pic = await drawPicture(plan, { onProgress: (pct, chunk, chunks) => onStatus?.("draw", { pct, chunk, chunks }) });
  onStatus?.("save", {});
  const blob = await toWebp(pic);
  if (pic.width !== undefined) { try { pic.width = pic.height = 0; } catch { /* OffscreenCanvas in some browsers */ } }
  const { path } = await saveImageBlobEx(blob, { dir: `${DATA_ROOT}/flatten/${slug(scene.name, "scene")}`, name: C.flatName(src, slug(scene.name, "map")), passthrough: true });
  onStatus?.("apply", {});
  const at = Date.now(), ids = plan.bake.map((d) => d.id);
  // 1) the record first: whatever fails later, Restore knows the original picture and the tiles
  await scene.update({ [`flags.${MODULE_ID}.${C.FLATTEN_FLAG}.${levelId}`]: C.nextRecord(plan.record, { original: src || null, result: path, tiles: ids, w: plan.geo.W, h: plan.geo.H, at, by: game.user.id }) });
  // 2) the same framing: the old picture's depth and Map Parallax's per-map values go to the new one before it is shown
  if (src) await carry({ scene, levelId, from: src, to: path, kind: "flatten" });
  // 3) the new picture, 4) the tiles out of sight (never deleted)
  await level.update({ "background.src": path });
  await scene.updateEmbeddedDocuments("Tile", plan.bake.map((d) => C.tileFlattenPatch(d, levelId, at)));
  return { path, w: plan.geo.W, h: plan.geo.H, tiles: ids.length, kept: plan.keep, ms: Math.round(performance.now() - t0), bytes: blob.size };
}

/**
 * What the other tools hold for level `lid` (flatten-core restoreDecision's inputs): the variants list's marks, the sketch record
 * (scene flag SKETCH_FLAG, read only: sketch-flow owns it), the upscale record of the scene map (upscale-flow, read only).
 */
async function chainOf(scene, lid, rec) {
  const vrec = variantsRecordOf(scene, lid);
  const sk = scene?.flags?.[MODULE_ID]?.[SKETCH_FLAG] ?? null;
  let upscale = null;
  try {
    const Uf = await import("../upscale/upscale-flow.mjs");
    const st = Uf.readState(Uf.targetFor(scene, { levelId: lid }));
    upscale = st && (!st.levelId || st.levelId === lid) ? st : null;
  } catch (e) { console.warn(`${MODULE_ID} | flatten: upscale record`, e); }
  return { markOf: (p) => flatMarkOf(rec, vrec, p), sketch: sk && (!sk.levelId || sk.levelId === lid) ? sk : null, upscale };
}

/**
 * Undo the flattening of level `levelId` (default: the viewed one): the first original picture back when the level shows the
 * flattened one or a picture made from it (a map variant; another picture set since is left alone: `bgRestored` false), the tiles
 * back, the record gone. Throws {code} sketchOnTop | upscaleOnTop when that tool's result lies over the flattened map (its own
 * Restore first: it would bring the baked picture back over the restored tiles), notFlat, gm.
 * @returns {Promise<{tiles, bgRestored}>}
 */
export async function restoreFlatten({ scene = globalThis.canvas?.scene, levelId = "" } = {}) {
  if (!game.user?.isGM) throw err("gm");
  const lid = levelId || (canvas?.scene === scene ? canvas.level?.id : null) || scene?.firstLevel?.id || "";
  const rec = C.recordOf(scene, lid);
  if (!rec) throw err("notFlat");
  const level = scene.levels?.get?.(lid);
  const current = level?.background?.src ?? "";
  const how = C.restoreDecision({ rec, current, ...(await chainOf(scene, lid, rec)) });
  if (how.refuse) throw err(how.refuse);
  let bgRestored = false;
  if (level && how.bg === "original") {
    if (rec.original) await carry({ scene, levelId: lid, from: current, to: rec.original, kind: "restore" });
    await level.update({ "background.src": rec.original || null });
    bgRestored = true;
  }
  const tiles = C.flatTilesOf(scene.tiles.contents, lid);
  if (tiles.length) await scene.updateEmbeddedDocuments("Tile", tiles.map((d) => C.tileRestorePatch(d)));
  await scene.update({ [`flags.${MODULE_ID}.${C.FLATTEN_FLAG}.-=${lid}`]: null });
  return { tiles: tiles.length, bgRestored };
}

/** ai-gen's depth carry (scene/scene-map.mjs carryMapDepth); never throws. */
async function carry(data) {
  try { await (await import("../scene/scene-map.mjs")).carryMapDepth(data); }
  catch (e) { console.warn(`${MODULE_ID} | flatten: depth carry`, e); }
}
