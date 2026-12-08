// 2026-12-08 "Mapa ze szkicu" (Foundry side): read the scene's sketch, draw the schematic, have the "Map from sketch" type
// paint it (api.generateImage: price, limits, call log, the picker window), crop the result back to the scene, check it
// (transparency, drift), set it as the level's map, put the placeholders away, all of it undoable (restoreSketch).
// Walls, doors and lights are never touched: they ARE the layout the picture was painted over.
// Pure parts: sketch-layout.mjs (model, builders), sketch-frame.mjs (mapping, drift), sketch-render.mjs (schematic, prompt).
import { MODULE_ID, DATA_ROOT } from "../constants.mjs";
import { getConfig } from "../config-store.mjs";
import { saveImageBlobEx, slug, slugWith } from "../save-image.mjs";
import { outputOptsFromConfig } from "../optimize.mjs";
import { alphaOf, clearShare } from "../cutout/cutout-core.mjs";
import { sceneModeOf, SCENE_MODE_FLAG } from "../scene/scene-mode.mjs";
import { restoreDecision, buriedBy, readChain, settleHistory } from "../scene/map-chain.mjs";
import { readLayout, layoutEmpty, labelList, roomList, viewClass, sceneFrame, specToData, objectWallsData, onLevel, normalizeView, SKETCH_FLAG, OBJECT_WALL_FLAG, VIEW_FLAG } from "./sketch-layout.mjs";
import { planFrame, cropRect, paintedSize, measureDrift, undoDrift } from "./sketch-frame.mjs";
import { schematicOps, paintOps, sketchDescription, openingsText, terrainText, wallWordsText, SKETCH_TYPE_KEY, RENDER_DEFAULTS, PAINT_GRID, LABEL_FONT } from "./sketch-render.mjs";
import { WALL_HEIGHT, perspCamera } from "./sketch-persp.mjs";
import { STYLE_FLAG, STYLES_SETTING, pickStyle, sceneStyleId, styleRecord, withStyle } from "./sketch-styles.mjs";

/** Live checks / tests: `generate` replaces api.generateImage (same arguments, resolves {path, cost}); never a paid call. */
export const sketchTestHooks = { generate: null };
/** What happens to the placeholders after painting. */
export const PLACEHOLDER_MODES = Object.freeze(["remove", "hide", "keep"]);
/** Drift analysis: the shorter side of the compared pictures (px). */
const DRIFT_SIDE = 768;
/** Share of fully transparent pixels above which the GM is told (a little alpha at the edge is just flattened). */
const ALPHA_WARN = 0.01;

const err = (code, message) => Object.assign(new Error(message), { code });
const U = () => import("../upscale/upscale-flow.mjs");

/** The scene's paint state (flag), or null. */
export const sketchState = (scene) => scene?.getFlag?.(MODULE_ID, SKETCH_FLAG) ?? null;

/** The GM's style texts and own styles (world setting; {} when unreadable). */
export function savedStyles() {
  try { return game.settings.get(MODULE_ID, STYLES_SETTING) ?? {}; } catch { return {}; }
}
const localizeOr = (k, f) => (game.i18n?.has?.(k) ? game.i18n.localize(k) : f);

/** The style a painting of `scene` uses: `id` (given) or the scene's (STYLE_FLAG, else its last painting's); null = none. */
export function styleFor(scene, id = sceneStyleId(scene)) {
  return pickStyle(id, savedStyles(), sketchState(scene)?.style ?? null, localizeOr);
}

const isOverhead = (o) => o.layer === "overhead", isArea = (o) => o.layer === "floor";
const viewIs = (k) => (o) => viewClass(o.label, o.layer) === k;
/**
 * The parts of the painter's {description} for a layout (its paint view = layout.view): the GM's words, scale, rooms, labels,
 * things overhead and ground areas (listed apart), things seen only from their tops (v5: posts, appliances), view, terrain,
 * wall words, openings (sketch-render sketchDescription).
 */
export const descriptionParts = (layout, gm = "") => ({
  gm, labels: labelList(layout, (o) => !isOverhead(o) && !isArea(o)), overhead: labelList(layout, isOverhead), areas: labelList(layout, isArea),
  posts: labelList(layout, viewIs("post")), appliances: labelList(layout, viewIs("appliance")),
  grid: layout.grid, rooms: roomList(layout), openings: openingsText(layout), view: layout.view, terrain: terrainText(layout), walls: wallWordsText(layout)
});
/** The painter's {description} field (descriptionParts), with the art style first (none: unchanged). */
export const paintDescription = (layout, gm = "", style = null) => withStyle(sketchDescription(descriptionParts(layout, gm)), style);

/** The level the sketch belongs to (the viewed one of the viewed scene, else the first: the same rule as upscale). */
async function targetOf(scene) { return (await U()).targetFor(scene); }

/** The scene's layout: its documents on the level + the placeholders an earlier painting put away. */
export async function layoutOf(scene, { levelId } = {}) {
  const lv = levelId ?? (await targetOf(scene)).levelId;
  return readLayout(scene, { levelId: lv, extraObjects: sketchState(scene)?.removed ?? [] });
}

/**
 * Size the model will return for this scene (the type's size reshaped to the scene's proportions) + its price. `description`
 * = the painter's {description} (paintDescription) when known: the long sketch prompt is billed as text input too (fix
 * 2026-12-09: ~2,000 text tokens were priced as 150).
 */
export function estimateSketch(scene, { count = 1, description } = {}) {
  const { rect } = sceneFrame(scene);
  const api = game.modules.get(MODULE_ID)?.api;
  return api.estimateGeneration({ typeKey: SKETCH_TYPE_KEY, aspectRatio: rect.w / rect.h, refsCount: 1, count, ...(typeof description === "string" ? { description } : {}) });
}

/** Draw operations onto a new OffscreenCanvas (labels laid out with the real font's widths). */
function drawn(layout, frame, opts) {
  const c = new OffscreenCanvas(frame.outW, frame.outH);
  const ctx = c.getContext("2d");
  const measure = (text, px) => { ctx.font = `bold ${Math.round(px)}px ${LABEL_FONT}`; return ctx.measureText(text).width; };
  paintOps(ctx, schematicOps(layout, frame, { measure, ...opts }).ops);
  return { c, ctx };
}

/**
 * The schematic of a scene, at the model's size (or `width` x `height`). `grid` defaults to the painter's ruler (PAINT_GRID:
 * what a painting sends); `grid: true` = lines across the plan (the agent's view), false = none.
 * @returns {Promise<{blob:Blob, frame:object, layout:object, square:number}>}  square = one grid square in px
 */
export async function renderSchematic(scene, { width, height, levelId, ...opts } = {}) {
  const layout = await layoutOf(scene, { levelId });
  let W = Number(width), H = Number(height);
  if (!(W > 0 && H > 0)) ({ width: W, height: H } = estimateSketch(scene));
  const frame = planFrame({ rect: layout.rect, outW: W, outH: H });
  const o = { ...RENDER_DEFAULTS, grid: PAINT_GRID, ...opts };
  const { c } = drawn(layout, frame, o);
  return { blob: await c.convertToBlob({ type: "image/png" }), frame, layout, square: layout.grid.size * frame.k };
}

async function loadBitmap(path) {
  const url = (await U()).fileUrl(path);
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
  return createImageBitmap(await res.blob());
}

/**
 * The returned picture -> the painted map: cropped back to the scene (one scale), flattened when it came back
 * transparent, moved back (shift and scale) when it drifted. `view` = the paint view (perspective: the drift is measured
 * on the walls' footprints and tops as drawn). @returns {Promise<{blob, width, height, q, transparent, drift, stretched}>}
 *   drift: {dx, dy (scene px), scale, used, measured, gain, margin}; measured false = no clear measurement (tell the GM);
 *   q = map px per scene px
 */
export async function finishPainting(path, frame, layout, view = layout.view) {
  const bmp = await loadBitmap(path);
  const crop = cropRect(frame, bmp.width, bmp.height);
  const { width: W, height: H, q } = paintedSize(frame, crop, 8192);
  let c = new OffscreenCanvas(W, H);
  let ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bmp, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, W, H);
  bmp.close?.();
  // multi-image edits may come back with a transparent background (RGB under it looks black): check alpha first
  const px = ctx.getImageData(0, 0, W, H).data;
  const transparent = clearShare(alphaOf(px, W * H));
  let partial = false;
  for (let i = 3; i < px.length; i += 4) if (px[i] < 250) { partial = true; break; }
  if (partial) {
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < px.length; i += 16) if (px[i + 3] >= 250) { r += px[i]; g += px[i + 1]; b += px[i + 2]; n++; }
    const flat = new OffscreenCanvas(W, H), fx = flat.getContext("2d", { willReadFrequently: true });
    fx.fillStyle = n ? `rgb(${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)})` : "#808080";
    fx.fillRect(0, 0, W, H);
    fx.drawImage(c, 0, 0);
    c = flat; ctx = fx;
  }
  // drift: the painted map against the schematic's walls, both at DRIFT_SIDE on the shorter side
  const a = Math.min(1, DRIFT_SIDE / Math.min(W, H));
  const aW = Math.max(8, Math.round(W * a)), aH = Math.max(8, Math.round(H * a));
  const aFrame = planFrame({ rect: layout.rect, outW: aW, outH: aH });
  const ref = drawn(layout, aFrame, { wallsOnly: true, perspective: view }).ctx.getImageData(0, 0, aW, aH).data;
  const sm = new OffscreenCanvas(aW, aH), sctx = sm.getContext("2d", { willReadFrequently: true });
  sctx.drawImage(c, 0, 0, aW, aH);
  const d = measureDrift(ref, sctx.getImageData(0, 0, aW, aH).data, aW, aH, { square: layout.grid.size * aFrame.k });
  const dx = d.dx * (W / aW), dy = d.dy * (H / aH);
  if (d.used) {
    // the picture moved and grew: draw it back; a strip left at the edge keeps the unmoved picture under it
    const fixed = new OffscreenCanvas(W, H), fctx = fixed.getContext("2d");
    fctx.imageSmoothingQuality = "high";
    fctx.drawImage(c, 0, 0);
    fctx.setTransform(...undoDrift(d, W, H, aW, aH));
    fctx.drawImage(c, 0, 0);
    c = fixed;
  }
  const blob = await c.convertToBlob({ type: "image/png" });
  return {
    blob, width: W, height: H, q, transparent, partialAlpha: partial, stretched: crop.stretched,
    drift: { dx: Math.round((dx / q) * 10) / 10, dy: Math.round((dy / q) * 10) / 10, scale: Math.round(d.scale * 1000) / 1000, used: d.used, measured: d.confident, gain: d.gain, margin: d.margin }
  };
}

/**
 * What a put-away placeholder keeps (`data` = its document's toObject()): everything, its id too (fix 2026-12-09, alleys test:
 * a Restore made new ids, and the sketch agent works by id); one an earlier painting hid is kept as it was before (visible).
 */
export const putAwayData = (data, wasOurs = false) => (wasOurs ? { ...data, hidden: false } : { ...data });

/**
 * The create batches of a Restore: {documentName -> data[]} from the sketch state's `removed`, each with its own id unless a
 * document of that id is on the scene again (`exists(documentName, id)`): then it gets a new one (never a clash). Pure.
 */
export function restoreBatches(removed = [], exists = () => false) {
  const out = new Map();
  for (const r of removed ?? []) {
    if (!r?.documentName || !r.data) continue;
    const d = { ...r.data };
    if (d._id && exists(r.documentName, d._id)) delete d._id;
    out.set(r.documentName, [...(out.get(r.documentName) ?? []), d]);
  }
  return out;
}

/** Put the placeholders (and room names) away after painting ("remove": deleted, their data kept in the flag; "hide"; "keep"). */
async function storePlaceholders(scene, layout, mode, ourHidden = new Set()) {
  const removed = [], hidden = [];
  if (mode === "keep") return { removed, hidden };
  const marks = [...layout.objects, ...(layout.rooms ?? []).map((r) => ({ ...r, source: "Drawing" }))];
  for (const source of ["Drawing", "Tile"]) {
    const ids = marks.filter((o) => o.source === source && !o.stored).map((o) => o.id).filter((id) => scene.getEmbeddedDocument(source, id));
    if (!ids.length) continue;
    if (mode === "remove") {
      // (a restore brings each back with its own id; one an earlier painting hid comes back visible)
      for (const id of ids) removed.push({ documentName: source, data: putAwayData(scene.getEmbeddedDocument(source, id).toObject(), ourHidden.has(id)) });
      await scene.deleteEmbeddedDocuments(source, ids);
    } else {
      const toHide = ids.filter((id) => !scene.getEmbeddedDocument(source, id).hidden);
      if (toHide.length) await scene.updateEmbeddedDocuments(source, toHide.map((_id) => ({ _id, hidden: true })));
      hidden.push(...toHide.map((id) => ({ documentName: source, id })));
    }
  }
  return { removed, hidden };
}

/** Ids of the object walls (OBJECT_WALL_FLAG) on a level. */
const objectWallIds = (scene, levelId) => (scene.walls?.contents ?? [...(scene.walls ?? [])]).filter((w) => w.flags?.[MODULE_ID]?.[OBJECT_WALL_FLAG] && onLevel(w, levelId)).map((w) => w.id);

/**
 * The walls around blocking objects (sketch-layout.mjs objectWallsData): the old ones of this level go, the current ones
 * come (a repaint never doubles them). -> new ids
 */
export async function placeObjectWalls(scene, layout, levelId) {
  const old = objectWallIds(scene, levelId);
  if (old.length) await scene.deleteEmbeddedDocuments("Wall", old);
  const data = objectWallsData(layout);
  if (!data.length) return [];
  const multi = (scene.levels?.size ?? 0) > 1 && levelId;
  const docs = await scene.createEmbeddedDocuments("Wall", multi ? data.map((d) => ({ ...d, levels: [levelId] })) : data);
  return docs.map((d) => d.id);
}

/**
 * Paint the scene's sketch. GM only. Opens the picker (versions, regenerate); the chosen picture becomes the level's map.
 * @param {Scene} scene
 * @param {{description?:string, count?:number, grid?:boolean, lights?:boolean, placeholders?:"remove"|"hide"|"keep",
 *   objectWalls?:boolean, view?:{mode?:"flat"|"perspective", strength?:number, cx?:number, cy?:number}, style?:string, signal?:AbortSignal}} [o]
 *   style: the art style id (sketch-styles.mjs; "" = none; default: the scene's own, STYLE_FLAG; given, it is saved there first)
 *   objectWalls (default on): walls around solid / low objects; view: the paint mode (default: the scene's own, VIEW_FLAG;
 *   given, it is saved on the scene first, so the agent's next look and the next painting use the same)
 * @returns {Promise<{path:string, raw:string, cost:number, drift:object, transparent:number, stretched:boolean, state:object}>}
 */
export async function paintFromSketch(scene, o = {}) {
  if (!game.user?.isGM) throw err("gm", "Only a GM can paint a sketch.");
  if (!scene) throw err("noScene", "No scene.");
  if (sceneModeOf(scene) === "totm") throw err("totm", "A theatre-of-the-mind scene has no top-down layout.");
  const target = await targetOf(scene);
  const layout = await layoutOf(scene, { levelId: target.levelId });
  if (layoutEmpty(layout)) throw err("empty", "The scene has no walls and no labelled shapes.");
  const count = Math.max(1, Math.min(4, Math.round(Number(o.count) || 1)));
  const est = estimateSketch(scene, { count });
  if (!est.hasKey && !sketchTestHooks.generate) throw err("noKey", `No API key for ${est.providerLabel}.`);
  // one sketch record per level: an earlier painting lying under another tool's result would be forgotten (map-chain buriedBy)
  if (sketchState(scene)) {
    const b = buriedBy("sketch", { current: (await U()).sourceOf(target), ...(await readChain(scene, target.levelId)) });
    if (b) throw err(b, `The earlier painting lies under another tool's result (${b}): undo that first.`);
  }
  // the paint view: one source of truth on the scene (VIEW_FLAG); a view given here is saved there first
  if (o.view && typeof o.view === "object") {
    const v = normalizeView({ ...layout.view, ...o.view });
    if (JSON.stringify(v) !== JSON.stringify(layout.view)) await scene.update({ [`flags.${MODULE_ID}.${VIEW_FLAG}`]: v });
    layout.view = v;
  }
  const view = layout.view;
  // the art style (sketch-styles.mjs): one source of truth on the scene too (STYLE_FLAG); "" = none, the prompt as before
  if (typeof o.style === "string" && o.style !== sceneStyleId(scene)) await scene.update({ [`flags.${MODULE_ID}.${STYLE_FLAG}`]: o.style });
  const style = styleFor(scene, typeof o.style === "string" ? o.style : sceneStyleId(scene));
  const frame = planFrame({ rect: layout.rect, outW: est.width, outH: est.height });
  // the painter's grid is a ruler along the edges (PAINT_GRID), never lines across the plan
  const { c } = drawn(layout, frame, { ...RENDER_DEFAULTS, grid: o.grid !== false && PAINT_GRID, lights: o.lights !== false, perspective: view });
  const schematic = await c.convertToBlob({ type: "image/png" });
  // the accepted sketch is version 0 of the level's map history (scripts/maphistory/): before the paid call, never blocking it
  game.modules.get(MODULE_ID).api.history?.recordSketch?.(scene, layout, schematic, { levelId: target.levelId })?.catch?.((e) => console.warn(`${MODULE_ID} | sketch version`, e));
  const description = paintDescription(layout, o.description, style);
  const dir = `${DATA_ROOT}/sketch/${slug(scene.name, "scene")}`;
  const gen = sketchTestHooks.generate ?? game.modules.get(MODULE_ID).api.generateImage;
  const res = await gen({
    typeKey: SKETCH_TYPE_KEY, description, name: `${scene.name} (sketch)`, editImage: schematic,
    aspectRatio: layout.rect.w / layout.rect.h, count, pick: true, output: { passthrough: true },
    saveTo: { dir, name: slugWith(scene.name, "-raw", "scene") }, caller: MODULE_ID, title: game.i18n.localize("AIIMG.Sketch.Title"), signal: o.signal
  });
  if (!res?.path) throw err("noResult", "No picture came back.");
  const fin = await finishPainting(res.path, frame, layout, view);
  const { path } = await saveImageBlobEx(fin.blob, { dir, name: slugWith(scene.name, "-map", "scene"), optimize: { ...outputOptsFromConfig(getConfig(SKETCH_TYPE_KEY)), alpha: false } });
  // the level's map: the picture it replaces is kept for restoreSketch (a repaint keeps the ORIGINAL one)
  const Uf = await U();
  const before = sketchState(scene);
  const current = Uf.sourceOf(target);
  const previous = before?.painted && before.painted === current ? before.previous ?? "" : current;
  await Uf.setSource(target, path);
  // walls around the objects that block (solid: movement + sight; low: movement), replacing an earlier painting's
  const objectWalls = o.objectWalls === false ? [] : await placeObjectWalls(scene, layout, target.levelId);
  const mode = PLACEHOLDER_MODES.includes(o.placeholders) ? o.placeholders : "remove";
  const put = await storePlaceholders(scene, layout, mode, new Set((before?.hidden ?? []).map((h) => h.id)));
  const state = {
    v: 1, painted: path, raw: res.path, previous, levelId: target.levelId, at: Date.now(),
    removed: [...(before?.removed ?? []), ...put.removed],
    hidden: [...(before?.hidden ?? []).filter((h) => scene.getEmbeddedDocument(h.documentName, h.id)), ...put.hidden],
    objectWalls: objectWalls.length,
    drift: fin.drift, transparent: Math.round(fin.transparent * 1000) / 1000, stretched: fin.stretched,
    pxPerSquare: Math.round(fin.q * layout.grid.size),
    // how it was painted (Map Parallax may use it: a perspective map already leans from this centre, cx / cy = shares of
    // the scene, strength = a full wall's lean per distance; wallHeight / heights in grid squares, sketch-persp.mjs)
    // cameraHeight (squares above the ground under the centre) = the projection p' = C + (p - C) * Hc / (Hc - z)
    view: view.mode === "perspective" ? { ...view, wallHeight: WALL_HEIGHT, cameraHeight: Math.round(perspCamera(layout, view).Hc * 1000) / 1000 } : { mode: "flat" },
    // the art style it was painted in ({id, name, text} as sent; null = none): a repaint of a deleted own style reuses the text
    style: styleRecord(style)
  };
  // the sketch path is for top-down maps: the scene is recorded as one (upscale, depth and AI Tile treat it so)
  await scene.update({ [`flags.${MODULE_ID}.${SCENE_MODE_FLAG}`]: "map", [`flags.${MODULE_ID}.${SKETCH_FLAG}`]: state });
  // depth for the new map when the Scene map type has depth on (free engine, never a download)
  import("../scene/scene-map.mjs").then((m) => m.ensureMapDepth({ scene, levelId: target.levelId })).catch(() => {});
  return { path, raw: res.path, cost: res.cost ?? 0, drift: fin.drift, driftWarn: !fin.drift.measured, transparent: fin.transparent, alphaWarn: fin.transparent > ALPHA_WARN, stretched: fin.stretched, state };
}

/**
 * Undo the painting: the map it replaced is back, the placeholders are back (recreated / shown). Walls never changed. The one
 * Restore rule of every map tool (scene/map-chain.mjs restoreDecision): the map comes back only while the painting (or a map
 * variant of it) is on show; another tool's result over it (a flattening, an upscale of the painting) is refused with {code}
 * flattenOnTop | upscaleOnTop and the record stays (that tool's Restore first); a picture set since is left alone (`bgRestored`
 * false). @returns {Promise<false | {bgRestored: boolean}>}
 */
export async function restoreSketch(scene) {
  if (!game.user?.isGM) throw err("gm", "Only a GM can restore a sketch.");
  if (!sketchState(scene)) return false;
  // the history names the painting while the sketch record still says what it is (map-chain settleHistory)
  await settleHistory(scene);
  const st = sketchState(scene);
  if (!st) return false;
  const Uf = await U();
  const target = Uf.targetFor(scene, { levelId: st.levelId });
  const current = Uf.sourceOf(target);
  const how = restoreDecision("sketch", { current, ...(await readChain(scene, target.levelId)) });
  if (how.refuse) throw err(how.refuse, `Undo the tool whose result lies over the painting first (${how.refuse}).`);
  const bgRestored = how.bg === "original";
  if (bgRestored) await Uf.setSource(target, st.previous || null);
  // the placeholders come back with their own ids (keepId; an id taken since gets a new one): the same sketch as before
  for (const [cls, data] of restoreBatches(st.removed, (c, id) => !!scene.getEmbeddedDocument(c, id))) await scene.createEmbeddedDocuments(cls, data, { keepId: true });
  for (const cls of ["Drawing", "Tile"]) {
    const ids = (st.hidden ?? []).filter((h) => h.documentName === cls && scene.getEmbeddedDocument(cls, h.id)).map((h) => h.id);
    if (ids.length) await scene.updateEmbeddedDocuments(cls, ids.map((_id) => ({ _id, hidden: false })));
  }
  // the object walls painting made go with it (the sketch never had them)
  const ow = objectWallIds(scene, st.levelId);
  if (ow.length) await scene.deleteEmbeddedDocuments("Wall", ow);
  await scene.unsetFlag(MODULE_ID, SKETCH_FLAG);
  return { bgRestored, objectWalls: ow.length };
}

/**
 * Tool layer: add sketch documents from a spec (sketch-layout.mjs specToData: walls, lights, objects; canvas px or grid
 * squares with `units: "squares"`). @returns {Promise<{Wall:string[], AmbientLight:string[], Drawing:string[]}>} new ids
 */
export async function applySpec(scene, spec, { units = "px", levelId } = {}) {
  if (!game.user?.isGM) throw err("gm", "Only a GM can edit a sketch.");
  const data = specToData(sceneFrame(scene), spec, { units });
  const lv = levelId ?? "";
  const out = {};
  for (const [cls, list] of Object.entries(data)) {
    out[cls] = [];
    if (!list.length) continue;
    const docs = await scene.createEmbeddedDocuments(cls, lv ? list.map((d) => ({ ...d, levels: [lv] })) : list);
    out[cls] = docs.map((d) => d.id);
  }
  return out;
}
