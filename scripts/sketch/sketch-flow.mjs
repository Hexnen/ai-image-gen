// 2026-12-08 "Mapa ze szkicu" (Foundry side): read the scene's sketch, draw the schematic, have the "Map from sketch" type
// paint it (api.generateImage: price, limits, call log, the picker window), crop the result back to the scene, check it
// (transparency, drift), set it as the level's map, put the placeholders away, all of it undoable (restoreSketch).
// Walls, doors and lights are never touched: they ARE the layout the picture was painted over.
// Pure parts: sketch-layout.mjs (model, builders), sketch-frame.mjs (mapping, drift), sketch-render.mjs (schematic, prompt).
import { MODULE_ID, DATA_ROOT, SKETCH_APPLY_ID } from "../constants.mjs";
import { getConfig } from "../config-store.mjs";
import { saveImageBlobEx, slug, slugWith, rawStays, dropUsedRaw, isEmptiedFile, isMemoryPath, keepRawFiles } from "../save-image.mjs";
import { outputOptsFromConfig } from "../optimize.mjs";
import { alphaOf, clearShare } from "../cutout/cutout-core.mjs";
import { sceneModeOf, mapLevelOf, SCENE_MODE_FLAG } from "../scene/scene-mode.mjs";
import { restoreDecision, buriedBy, readChain, settleHistory } from "../scene/map-chain.mjs";
import { layoutFile, layoutFingerprint } from "../maphistory/map-history-core.mjs";
import { readLayout, layoutEmpty, labelList, roomList, viewClass, sceneFrame, specToData, objectWallsData, onLevel, normalizeView, SKETCH_FLAG, OBJECT_WALL_FLAG, VIEW_FLAG } from "./sketch-layout.mjs";
import { planFrame, cropRect, paintedSize, plannedMap, mapEdge, measureDrift, undoDrift, driftEdges } from "./sketch-frame.mjs";
import { schematicOps, paintOps, sketchDescription, openingsText, terrainText, wallWordsText, SKETCH_TYPE_KEY, RENDER_DEFAULTS, PAINT_GRID, DRIFT_REF, LABEL_FONT } from "./sketch-render.mjs";
import { WALL_HEIGHT, perspCamera } from "./sketch-persp.mjs";
import { STYLE_FLAG, pickStyle, sceneStyleId, styleRecord, withStyle } from "./sketch-styles.mjs";
import { savedStyles } from "./sketch-styles-app.mjs";

/**
 * Live checks / tests, never a paid call: `generate` replaces api.generateImage (same arguments, resolves {path, cost});
 * `submit` replaces api.submitImageBatch (same arguments, resolves the batch record); `report` replaces sketch-app
 * reportPainting (the GM's notices after a batch result).
 */
export const sketchTestHooks = { generate: null, submit: null, report: null };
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

/** The GM's style texts and own styles (world setting; {} when unreadable; sketch-styles-app.mjs, shared with "Generuj scenę"). */
export { savedStyles };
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

/** The level the sketch belongs to (the map's: the viewed map level, else the initial one; never a theatre picture). */
async function targetOf(scene) { return (await U()).targetFor(scene, { levelId: mapLevelOf(scene)?.id }); }

/** The scene's layout: its documents on the level + the placeholders an earlier painting put away. */
export async function layoutOf(scene, { levelId } = {}) {
  const lv = levelId ?? (await targetOf(scene)).levelId;
  return readLayout(scene, { levelId: lv, extraObjects: sketchState(scene)?.removed ?? [] });
}

/**
 * Gemini size tier of a painting: "auto" = the tier whose real picture reaches the map's planned pixel size (the type's size
 * reshaped to the scene, what OpenAI is sent), never below the type's own tier (api configFor, models.mjs geminiTierFor).
 * (fix 2026-12-08, first real NB3 sketch: the type's 1K came back 1152x864, a map at 32 px per square against 67 on GPT)
 */
const PAINT_SIZE = Object.freeze({ imageSize: "auto" });

/**
 * Size the model will return for this scene (the type's size reshaped to the scene's proportions; Gemini: the real picture of
 * the tier PAINT_SIZE picks) + its price. `description`
 * = the painter's {description} (paintDescription) when known: the long sketch prompt is billed as text input too (fix
 * 2026-12-09: ~2,000 text tokens were priced as 150). `mode` "batch" = the Batch API's rate (canBatch / noBatchReason say
 * whether the model has one); `provider` / `model` = the paint window's choice for this run (default: the type's own).
 */
export function estimateSketch(scene, { count = 1, description, mode = "fast", provider, model, thinkingLevel } = {}) {
  const { rect } = sceneFrame(scene);
  const api = game.modules.get(MODULE_ID)?.api;
  return api.estimateGeneration({
    typeKey: SKETCH_TYPE_KEY, aspectRatio: rect.w / rect.h, refsCount: 1, count, mode: mode === "batch" ? "batch" : "sync", ...PAINT_SIZE,
    ...modelOf({ provider, model, thinkingLevel }), ...(typeof description === "string" ? { description } : {})
  });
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
 * The schematic of a scene, at the model's size (or `width` x `height`; `provider` / `model` = the run's model, default the
 * type's: the size it returns, estimateSketch). `grid` defaults to the painter's ruler (PAINT_GRID: what a painting sends);
 * `grid: true` = lines across the plan (the agent's view), false = none.
 * @returns {Promise<{blob:Blob, frame:object, layout:object, square:number, map:object}>}  square = one grid square in px of
 *   the schematic; map = the map the painting is saved as ({width, height, q, pxPerSquare}: sketch-frame plannedMap)
 */
export async function renderSchematic(scene, { width, height, levelId, provider, model, ...opts } = {}) {
  const layout = await layoutOf(scene, { levelId });
  let W = Number(width), H = Number(height);
  if (!(W > 0 && H > 0)) ({ width: W, height: H } = estimateSketch(scene, { provider, model }));
  const frame = planFrame({ rect: layout.rect, outW: W, outH: H });
  const o = { ...RENDER_DEFAULTS, grid: PAINT_GRID, ...opts };
  const { c } = drawn(layout, frame, o);
  const map = plannedMap(frame, getConfig(SKETCH_TYPE_KEY).outMaxEdge, layout.grid.size);
  return { blob: await c.convertToBlob({ type: "image/png" }), frame, layout, square: layout.grid.size * frame.k, map };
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
 * on the walls' footprints and tops as drawn). @returns {Promise<{canvas, width, height, q, transparent, drift, stretched}>}
 *   canvas = the finished map, handed to the saver as it is (fix 2026-12-09: it was encoded to PNG here and decoded again by the
 *   saver before its WebP encode, ~0.6 s + 0.2 s at 4K, ~2.5 s + 1 s at 8K, for the same output pixels)
 *   drift: {dx, dy (scene px), scale, used, measured, gain, margin}; measured false = no clear measurement (tell the GM);
 *   q = map px per scene px; `maxEdge` = the map's longest side (mapEdge: the type's saved-file limit)
 */
export async function finishPainting(path, frame, layout, view = layout.view, { maxEdge = mapEdge(0) } = {}) {
  const bmp = await loadBitmap(path);
  const crop = cropRect(frame, bmp.width, bmp.height);
  const { width: W, height: H, q } = paintedSize(frame, crop, maxEdge);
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
  // drift: the painted map against the schematic the painter got (without its words, ruler and lights: DRIFT_REF), both at
  // DRIFT_SIDE on the shorter side
  const a = Math.min(1, DRIFT_SIDE / Math.min(W, H));
  const aW = Math.max(8, Math.round(W * a)), aH = Math.max(8, Math.round(H * a));
  const aFrame = planFrame({ rect: layout.rect, outW: aW, outH: aH });
  const ref = drawn(layout, aFrame, { ...DRIFT_REF, perspective: view }).ctx.getImageData(0, 0, aW, aH).data;
  const sm = new OffscreenCanvas(aW, aH), sctx = sm.getContext("2d", { willReadFrequently: true });
  sctx.drawImage(c, 0, 0, aW, aH);
  const d = measureDrift(ref, sctx.getImageData(0, 0, aW, aH).data, aW, aH, { square: layout.grid.size * aFrame.k });
  const dx = d.dx * (W / aW), dy = d.dy * (H / aH);
  if (d.used) {
    // the picture moved and grew: draw it back; a strip it leaves at an edge gets its own outermost row / column drawn out
    // (driftEdges; the unmoved picture under it doubled the walls along the edge)
    const fixed = new OffscreenCanvas(W, H), fctx = fixed.getContext("2d");
    fctx.imageSmoothingQuality = "high";
    fctx.setTransform(...undoDrift(d, W, H, aW, aH));
    fctx.drawImage(c, 0, 0);
    fctx.setTransform(1, 0, 0, 1, 0, 0);
    fctx.imageSmoothingEnabled = false;
    for (const copy of driftEdges(d, W, H, aW, aH).copies) fctx.drawImage(fixed, ...copy);
    c = fixed;
  }
  return {
    canvas: c, width: W, height: H, q, transparent, partialAlpha: partial, stretched: crop.stretched,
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

/** The folder of a scene's paintings (the raw picture and the map). */
const sketchDir = (scene) => `${DATA_ROOT}/sketch/${slug(scene.name, "scene")}`;
/** The sketch's fingerprint (map-history-core: walls, words, heights, objects, lights, rooms, grid, rect; never ids or order). */
export const layoutSig = (layout) => layoutFingerprint(layoutFile(layout));
/** Paint run modes: "fast" (Now: the picker at once) or "batch" (the provider's Batch API: half price, within 24 h); model-choice.mjs. */
export { RUN_MODES } from "../model-choice.mjs";
const runMode = (m) => (m === "batch" ? "batch" : "fast");

/** The checks every painting passes, a new one and a batch result arriving (GM, scene, top-down, no other tool's result over it). */
async function paintChecks(scene, target) {
  if (!game.user?.isGM) throw err("gm", "Only a GM can paint a sketch.");
  if (!scene) throw err("noScene", "No scene.");
  if (sceneModeOf(scene) === "totm") throw err("totm", "A theatre-of-the-mind scene has no top-down layout.");
  // one sketch record per level: an earlier painting lying under another tool's result would be forgotten (map-chain buriedBy)
  if (sketchState(scene)) {
    const b = buriedBy("sketch", { current: (await U()).sourceOf(target), ...(await readChain(scene, target.levelId)) });
    if (b) throw err(b, `The earlier painting lies under another tool's result (${b}): undo that first.`);
  }
}

/**
 * Everything before the paid call, the same for Now and Batch: the checks, the price for the run's mode and model, the view and
 * style saved on the scene, the schematic (and map-history version 0), the painter's description.
 */
async function preparePaint(scene, o = {}) {
  if (!game.user?.isGM) throw err("gm", "Only a GM can paint a sketch.");
  if (!scene) throw err("noScene", "No scene.");
  const target = await targetOf(scene);
  await paintChecks(scene, target);
  const layout = await layoutOf(scene, { levelId: target.levelId });
  if (layoutEmpty(layout)) throw err("empty", "The scene has no walls and no labelled shapes.");
  const mode = runMode(o.mode);
  const count = Math.max(1, Math.min(4, Math.round(Number(o.count) || 1)));
  const est = estimateSketch(scene, { count, mode, ...modelOf(o) });
  if (!est.hasKey && !sketchTestHooks.generate && !sketchTestHooks.submit) throw err("noKey", `No API key for ${est.providerLabel}.`);
  if (mode === "batch" && !est.canBatch) throw err(est.noBatchReason === "provider" ? "noBatchProvider" : "noBatchModel", `${est.modelLabel} (${est.providerLabel}) has no Batch API.`);
  if (sketchRefs() > est.maxRefs) throw err("tooManyRefs", `${est.modelLabel} takes at most ${est.maxRefs} pictures; the sketch needs ${sketchRefs()}.`);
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
  return { target, layout, view, style, frame, schematic, description, dir: sketchDir(scene), count, mode, est };
}

/** Pictures a painting sends: the schematic + the type's own style references (the model's maxRefs must take them). */
export const sketchRefs = () => 1 + (getConfig(SKETCH_TYPE_KEY)?.refs?.length ?? 0);

/** The run's model choice as generateImage / submitImageBatch overrides (none = the type's own). */
/** + the run's Gemini thinking level (the paint window's choice; none = the type's own, fitted to the model). */
const modelOf = (o) => ({ ...(o.provider ? { provider: o.provider } : {}), ...(o.model ? { model: o.model } : {}), ...(o.thinkingLevel ? { thinkingLevel: o.thinkingLevel } : {}) });

/**
 * Paint the scene's sketch. GM only. Now (default): opens the picker (versions, regenerate); the chosen picture becomes the
 * level's map. `mode: "batch"`: sent through the Batch API instead (submitSketchBatch) and applied when it arrives.
 * @param {Scene} scene
 * @param {{description?:string, count?:number, grid?:boolean, lights?:boolean, placeholders?:"remove"|"hide"|"keep",
 *   objectWalls?:boolean, view?:{mode?:"flat"|"perspective", strength?:number, cx?:number, cy?:number}, style?:string,
 *   mode?:"fast"|"batch", provider?:string, model?:string, thinkingLevel?:string, signal?:AbortSignal}} [o]
 *   style: the art style id (sketch-styles.mjs; "" = none; default: the scene's own, STYLE_FLAG; given, it is saved there first)
 *   objectWalls (default on): walls around solid / low objects; view: the paint mode (default: the scene's own, VIEW_FLAG;
 *   given, it is saved on the scene first, so the agent's next look and the next painting use the same)
 *   provider / model: this run's model (default: the "Map from sketch" type's)
 * @returns {Promise<{path:string, raw:string, cost:number, drift:object, transparent:number, stretched:boolean, state:object}
 *   | {mode:"batch", batch:object, count:number}>}
 */
export async function paintFromSketch(scene, o = {}) {
  if (runMode(o.mode) === "batch") return submitSketchBatch(scene, o);
  const p = await preparePaint(scene, o);
  // the raw is on disk when the provider answers; accepting it after a reload paints as this run would (applySketchBatchItem)
  const jobId = (globalThis.foundry?.utils?.randomID?.() ?? Math.random().toString(36).slice(2, 18)).replace(/[^A-Za-z0-9]/g, "").slice(0, 16);
  const resume = {
    apply: SKETCH_APPLY_ID, payload: await paintPayload(scene, p, o, jobId), secret: { style: styleRecord(p.style) },
    saveTo: { dir: p.dir, name: `${slugWith(scene.name, "-raw", "scene")}-${jobId}` }
  };
  const gen = sketchTestHooks.generate ?? game.modules.get(MODULE_ID).api.generateImage;
  const res = await gen({
    typeKey: SKETCH_TYPE_KEY, description: p.description, name: `${scene.name} (sketch)`, editImage: p.schematic, ...modelOf(o), ...PAINT_SIZE,
    aspectRatio: p.layout.rect.w / p.layout.rect.h, count: p.count, pick: true, output: { passthrough: true, raw: true },
    saveTo: { dir: p.dir, name: slugWith(scene.name, "-raw", "scene") }, caller: MODULE_ID, title: game.i18n.localize("AIIMG.Sketch.Title"), signal: o.signal, resume
  });
  if (!res?.path) throw err("noResult", "No picture came back.");
  // "Keep the raw model file" off: res.path is the raw in memory (a blob: URL), released once the map is saved (or failed)
  let painted = false;
  try {
    const out = { ...(await finishPaint(scene, p, res.path, o)), cost: res.cost ?? 0 };
    painted = true;
    await res.settle?.();
    return out;
  } finally {
    if (!painted) await res.release?.();   // the raw waits in Pracownia: accepting it paints the map
    if (isMemoryPath(res.path)) dropUsedRaw(res.path);
  }
}

/** What applying a painting later needs (no secrets: the art style's text travels as `secret`). */
async function paintPayload(scene, p, o, jobId) {
  return {
    sceneId: scene.id, levelId: p.target.levelId, jobId, outW: p.frame.outW, outH: p.frame.outH,
    // what the picture was painted over: a sketch or map changed since makes the result wait for the GM's pick
    sig: layoutSig(p.layout), map: (await U()).sourceOf(p.target), view: p.view, styleId: p.style?.id ?? "",
    placeholders: PLACEHOLDER_MODES.includes(o.placeholders) ? o.placeholders : "remove", objectWalls: o.objectWalls !== false,
    // the type's saved-file limit at sending: the map is drawn and saved at the size the window showed (finishPaint)
    outMaxEdge: outputOptsFromConfig(getConfig(SKETCH_TYPE_KEY)).maxEdge
  };
}

/**
 * Send the painting through the provider's Batch API (half price, within 24 h): the same request as Now (prepared by
 * preparePaint), `count` items (more than one = the module's batch picker when they arrive). Each result goes to
 * applySketchBatchItem on whichever GM page receives the batch, also after a reload (the record is a world setting).
 * The record's payload holds what the apply needs and no secrets; the art style's text goes as the item's `secret`.
 * @returns {Promise<{mode:"batch", batch:object, count:number}>}
 */
export async function submitSketchBatch(scene, o = {}) {
  const p = await preparePaint(scene, { ...o, mode: "batch" });
  const jobId = (globalThis.foundry?.utils?.randomID?.() ?? Math.random().toString(36).slice(2, 18)).replace(/[^A-Za-z0-9]/g, "").slice(0, 16);
  const stem = slugWith(scene.name, "-raw", "scene");
  const payload = await paintPayload(scene, p, o, jobId);
  const items = Array.from({ length: p.count }, (_, i) => ({
    id: `${jobId}-${i}`, description: p.description, name: `${scene.name} (sketch)`, editImage: p.schematic,
    aspectRatio: p.layout.rect.w / p.layout.rect.h, saveTo: { dir: p.dir, name: `${stem}-${jobId}-${i}` }, payload,
    secret: { style: styleRecord(p.style) }
  }));
  const submit = sketchTestHooks.submit ?? game.modules.get(MODULE_ID).api.submitImageBatch;
  const batch = await submit({ typeKey: SKETCH_TYPE_KEY, apply: SKETCH_APPLY_ID, items, pick: p.count > 1, caller: MODULE_ID, ...modelOf(o), ...PAINT_SIZE });
  return { mode: "batch", batch, count: p.count };
}

/**
 * What the pick window says about a waiting painting (registerBatchUi `context`, sketch-entry.mjs): the map it was painted
 * over, the one on the scene now, and what "Use this" does (applySketchBatchItem with `picked`).
 */
export async function sketchPickContext(item) {
  const p = item?.meta?.payload ?? {};
  const K = "AIIMG.Sketch.Pick";
  const say = (k, data) => (data ? game.i18n.format(`${K}.${k}`, data) : game.i18n.localize(`${K}.${k}`));
  const scene = game.scenes?.get?.(p.sceneId);
  if (!scene) return { subject: say("Subject", { name: item?.meta?.name ?? "?" }), use: say("SceneGone"), pictures: p.map ? [{ label: say("MadeFrom"), path: p.map }] : [] };
  const Uf = await U();
  const target = Uf.targetFor(scene, { levelId: p.levelId });
  const now = Uf.sourceOf(target) || "";
  const changed = layoutSig(await layoutOf(scene, { levelId: target.levelId })) !== p.sig || now !== (p.map ?? "");
  const same = !!now && now === p.map;
  return {
    subject: say("Subject", { name: scene.name ?? "" }),
    candidate: say("New"),
    use: `${say(changed ? "UseChanged" : "Use")}${p.objectWalls === false ? "" : ` ${say("Walls")}`}`,
    parked: changed ? say("Parked") : "",
    pictures: same ? [{ label: say("MadeFromNow"), path: now }]
      : [{ label: say("MadeFrom"), path: p.map ?? "" }, { label: say("Now"), path: now }]
  };
}

/**
 * A batch result (registerBatchApply SKETCH_APPLY_ID; any GM page, the batch machinery picks which one, also after a reload).
 * Stale target: the scene gone = a permanent error; the sketch (layoutSig) or the level's map changed since it was sent =
 * nothing applied, the result waits in the batches window for the GM's pick (`{park: "changed"}`, as the module's own document
 * batches do); a picked one is applied over the CURRENT sketch (the GM chose it; warned when the sketch changed). Then the same
 * post-paint path as Now (finishPaint).
 */
export async function applySketchBatchItem({ path, payload, secret = null, picked = false } = {}) {
  const p = payload ?? {};
  const scene = game.scenes?.get?.(p.sceneId);
  if (!scene) throw Object.assign(new Error(`Document not found: Scene ${p.sceneId}`), { permanent: true, userMessage: localizeOr("AIIMG.Sketch.Err.sceneGone", "The scene of this painting no longer exists."), code: "sceneGone" });
  if (p.levelId && (scene.levels?.size ?? 0) > 0 && !scene.levels.get?.(p.levelId)) throw Object.assign(new Error(`Document not found: Level ${p.levelId}`), { permanent: true, userMessage: localizeOr("AIIMG.Sketch.Err.sceneGone", "The scene of this painting no longer exists."), code: "sceneGone" });
  const Uf = await U();
  const target = Uf.targetFor(scene, { levelId: p.levelId });
  const layout = await layoutOf(scene, { levelId: target.levelId });
  const changed = layoutSig(layout) !== p.sig || Uf.sourceOf(target) !== p.map;
  if (changed && !picked) return { park: "changed" };
  // "Keep the raw model file" off: a raw emptied after an earlier apply of this result is never painted from (a 1x1 picture)
  if (!keepRawFiles() && await isEmptiedFile(path)) throw Object.assign(new Error(`The raw picture ${path} was emptied after use.`), { permanent: true, userMessage: localizeOr("AIIMG.Sketch.Err.rawEmptied", "This result was already used; its raw picture is not kept (setting \"Keep the raw model file\")."), code: "rawEmptied" });
  try { await paintChecks(scene, target); }
  catch (e) { throw Object.assign(e, { userMessage: localizeOr(`AIIMG.Sketch.Err.${e.code}`, e.message) }); }
  layout.view = normalizeView(p.view ?? layout.view);
  const style = secret?.style ?? styleFor(scene, p.styleId ?? "");
  const frame = planFrame({ rect: layout.rect, outW: p.outW, outH: p.outH });
  const r = await finishPaint(scene, { target, layout, view: layout.view, style, frame, dir: sketchDir(scene) }, path, p);
  // the map is saved: the raw the batch saved first is emptied when the GM keeps no raw files (a pick candidate stays)
  await dropUsedRaw(path);
  const report = sketchTestHooks.report ?? (await import("./sketch-app.mjs")).reportPainting;
  report(scene, r, layout, { changed });
  return r;
}

/**
 * After the picture arrives (Now and Batch, one path): crop / scale, drift, the level's map, object walls, the placeholders put
 * away, the sketch record (style, view), depth. `p` = preparePaint's {target, layout, view, style, frame, dir}; `raw` = the
 * provider's picture (Data path); `o` = {placeholders, objectWalls, outMaxEdge (a batch: the type's limit when it was sent)}.
 */
export async function finishPaint(scene, { target, layout, view, style, frame, dir }, raw, o = {}) {
  // the map is drawn at its final size (the type's limit, mapEdge) and saved with that same limit: never shrunk a second time
  // (fix 2026-12-09) a batch result: the limit recorded when it was sent (`o.outMaxEdge`), not the type's limit at arrival
  const out = outputOptsFromConfig(getConfig(SKETCH_TYPE_KEY));
  const sent = o.outMaxEdge != null && Number.isFinite(Number(o.outMaxEdge)) ? Number(o.outMaxEdge) : null;
  const maxEdge = mapEdge(sent ?? out.maxEdge);
  const fin = await finishPainting(raw, frame, layout, view, { maxEdge });
  const { path, stats } = await saveImageBlobEx(fin.canvas, { dir, name: slugWith(scene.name, "-map", "scene"), optimize: { ...out, maxEdge, alpha: false } });
  // px per square of the map AS SAVED (Map Parallax and others read it; fix 2026-12-09: it was the picture's before the save
  // shrank it, 130 / 228 recorded for a real 85): the saver's measured width when it reports one, else the drawn width
  const savedW = Number(stats?.width) > 0 ? Number(stats.width) : fin.width;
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
    // the raw only when it stays on disk ("Keep the raw model file"; a raw in memory or emptied after use is not recorded)
    v: 1, painted: path, raw: rawStays(raw) ? raw : "", previous, levelId: target.levelId, at: Date.now(),
    removed: [...(before?.removed ?? []), ...put.removed],
    hidden: [...(before?.hidden ?? []).filter((h) => scene.getEmbeddedDocument(h.documentName, h.id)), ...put.hidden],
    objectWalls: objectWalls.length,
    drift: fin.drift, transparent: Math.round(fin.transparent * 1000) / 1000, stretched: fin.stretched,
    pxPerSquare: Math.round(savedW / layout.rect.w * layout.grid.size),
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
  return { path, raw: state.raw, drift: fin.drift, driftWarn: !fin.drift.measured, transparent: fin.transparent, alphaWarn: fin.transparent > ALPHA_WARN, stretched: fin.stretched, state };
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
