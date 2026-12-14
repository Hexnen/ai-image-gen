// 2026-12-09 "Generuj scenę" in line with the sketch window (owner "Tak", then "I styl?"): the pure parts of the generator,
// no Foundry globals (dev/test-scene-gen.mjs, dev/test-scene-mode.mjs):
//  - the scene types' model defaults (Nano Banana 3, like SKETCH_TYPE_DEFAULTS; saved choices are never migrated);
//  - the wanted picture size of a run (a map: squares across x MAP_PX_PER_SQUARE, under the type's saved-file limit) and the
//    size arguments of the call (Gemini: the tier picked from it, "auto"; OpenAI / OpenRouter: the type's budget, as before);
//  - the saved picture's size (the window's caption; its px per square = the grid, gridSizeFor);
//  - the scene's create data (the grid matches the saved picture: exactly `squares` across);
//  - the art style in the {description} field (sketch-styles.mjs texts, a frame of its own: no sketch plan here).
// 2026-12-09 (real NB3 8K test + owner "Potrzebujemy 3 presetów: top down flat, top down center eye i theater of the mind"):
//  - the shape is an aspect "w:h" the run's model really takes (models.mjs offeredAspects: NB3 14, 9:16 among them), labelled
//    square / landscape / portrait; the old names square / landscape / portrait still read (1:1, 3:2, 2:3);
//  - three views: a flat top-down map, a top-down map in central perspective (the sketch's camera: sketch-layout.mjs
//    normalizeView, its lean and centre, recorded on the scene as the sketch's VIEW_FLAG) and theatre of the mind;
//  - the template of a run (scenePrompt): its look words left out under an art style, its camera sentence the chosen view.
import { MODULE_ID } from "../constants.mjs";
import { normalizeSceneMode, sceneModeFlags } from "./scene-mode.mjs";
import { STYLE_FLAG, STYLE_HEAD } from "../sketch/sketch-styles.mjs";
import { normalizeView, VIEW_FLAG } from "../sketch/sketch-layout.mjs";
import { perspCameraText, perspLeanText, PERSP_FLAT_PARTS, PERSP_UPRIGHT, MAP_ROOFS_PERSP, MAP_RAISED, MAP_SHADOWS_SENTENCE } from "../sketch/view-words.mjs";
import { MAP_VIEW_FLAT, MAP_LOOK, SCENE_LOOK } from "../upscale/upscale-core.mjs";
import { offeredAspects, nearestAspect } from "../providers/models.mjs";

/** The old shape names (saved answers, API callers) and the aspect each stands for. */
export const SCENE_SHAPES = Object.freeze({ square: "1:1", landscape: "3:2", portrait: "2:3" });
/** Squares across: range and default. */
export const SQUARES_RANGE = Object.freeze([6, 80]);
export const SQUARES_DEFAULT = 24;
/** Foundry's smallest grid size (px). */
export const GRID_MIN = 50;
/** Scene padding of a theatre-of-the-mind scene (sceneData). */
export const TOTM_PADDING = 0;
/** CONST.GRID_TYPES.GRIDLESS (a literal, so the tests run without Foundry). */
const GRIDLESS = 0;
/** The shape a mode starts with (a scene picture is wide, like a film frame). */
export const MODE_SHAPE = Object.freeze({ map: "1:1", totm: "3:2" });

/** Scene flag: the GM's words a scene was generated from (a later theatre picture of it starts with them). */
export const SCENE_DESCRIPTION_FLAG = "sceneDescription";
/** A theatre picture of a scene that sends the scene's map along (2026-12-14, "Mapa jako wzór"): what the model does with it. */
export const MAP_REFERENCE_SENTENCE = "One of the attached pictures is a top-down map of this same place: take from it what the place holds, its layout and materials, and paint that place as a person standing in it sees it, at eye level. Do not copy the top-down view, the grid or the framing of the map.";

/** The window's views: two battle maps (with the grid) and theatre of the mind. "flat" first = the default. */
export const SCENE_VIEWS = Object.freeze(["flat", "perspective", "totm"]);
/** A view choice -> the scene mode ("map" | "totm") and the map's paint view (normalizeView; null for theatre of the mind). */
export function viewChoice(choice, persp = {}) {
  const c = SCENE_VIEWS.includes(choice) ? choice : SCENE_VIEWS[0];
  return c === "totm" ? { mode: "totm", view: null } : { mode: "map", view: normalizeView({ ...persp, mode: c }) };
}
/**
 * Px per grid square a generated map is planned at: Foundry's own default grid (100 px) and the sharpness bar of the module's
 * maps (the sketch window points the GM at Upscale below it: sketch-app.mjs SHARP_PX). The module has no other map figure.
 */
export const MAP_PX_PER_SQUARE = 100;

/**
 * The model of both scene types (Scene map, Theatre of the mind) until the GM saves another: Nano Banana 3 (owner 2026-12-09,
 * as the sketch type got it: sketch-render.mjs SKETCH_TYPE_DEFAULTS). 1K is only the floor: a run picks its tier from the
 * wanted size (sceneSizeArgs). A world that saved the type keeps its own model (no migration).
 */
export const SCENE_TYPE_MODEL = Object.freeze({ provider: "gemini", model: "gemini-nano-banana-3", imageSize: "1K" });

const clampSquares = (squares) => Math.min(SQUARES_RANGE[1], Math.max(SQUARES_RANGE[0], Math.round(Number(squares) || SQUARES_DEFAULT)));
/** A shape as "w:h" (an old name read as its aspect; unknown = square). */
export function shapeAspect(shape) {
  const a = SCENE_SHAPES[shape] ?? String(shape ?? "");
  return /^\d+:\d+$/.test(a) && !a.split(":").map(Number).includes(0) ? a : "1:1";
}
/** Width / height of a shape. */
const aspectOf = (shape) => { const [w, h] = shapeAspect(shape).split(":").map(Number); return w / h; };
/** Square, landscape or portrait (the label's word). */
export const shapeKind = (shape) => { const r = aspectOf(shape); return r > 1 ? "landscape" : r < 1 ? "portrait" : "square"; };
/**
 * The shapes the window offers for `provider` / `model`: the aspects the model really takes, square first, then the landscape
 * ones from the squarest, then the portrait ones from the squarest.
 */
export function sceneShapes(provider, model) {
  const rank = { square: 0, landscape: 1, portrait: 2 };
  const stretch = (a) => { const r = aspectOf(a); return Math.max(r, 1 / r); };
  return offeredAspects(provider, model).sort((a, b) => rank[shapeKind(a)] - rank[shapeKind(b)] || stretch(a) - stretch(b));
}
/** `shape` if `list` has it, else the nearest aspect on it (a model without the shape the GM had). */
export function fitShape(shape, list) {
  const a = shapeAspect(shape);
  if (!list?.length || list.includes(a)) return a;
  return nearestAspect({ aspectRatio: a }, list);
}
const capTo = (w, h, maxEdge) => {
  const k = Number(maxEdge) > 0 ? Math.min(1, Number(maxEdge) / Math.max(w, h)) : 1;
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) };
};

/**
 * The picture a run should return, or null (theatre of the mind: no squares, the type's own pixel budget, as before).
 * A map: `squares` x MAP_PX_PER_SQUARE across, the shape's height, never larger than the type's saved-file limit (`maxEdge`;
 * 0 = none): a bigger picture would be paid for and shrunk on saving.
 */
export function wantedSize({ mode = "map", shape, squares, maxEdge = 0 } = {}) {
  if (normalizeSceneMode(mode) !== "map") return null;
  const w = clampSquares(squares) * MAP_PX_PER_SQUARE;
  return capTo(w, w / aspectOf(shape), maxEdge);
}

/**
 * The size arguments of generateImage / estimateGeneration / submitImageBatch for a run on `provider`: Gemini picks its tier
 * ("auto": api.mjs configFor -> models.mjs geminiTierFor, never below the type's tier) from the wanted size (a map) or the
 * type's budget reshaped to the shape (theatre of the mind); OpenAI and OpenRouter get the type's budget reshaped, as before.
 * 2026-12-09: theatre of the mind may name its Gemini `tier` ("1K".."8K"; the window's Size row, model-choice.mjs
 * sizeTierChoices; "auto" / none = as before): the type's 2048 budget alone could never reach 4K. A map's tier always comes
 * from its squares (no row).
 */
export function sceneSizeArgs(provider, { mode = "map", shape, squares, maxEdge = 0, tier = "" } = {}) {
  const aspectRatio = aspectOf(shape);
  if (provider !== "gemini") return { aspectRatio };
  const want = wantedSize({ mode, shape, squares, maxEdge });
  if (want) return { width: want.width, height: want.height, imageSize: "auto" };
  return { aspectRatio, imageSize: tier && /^\d+(\.\d+)?K$/.test(String(tier)) ? String(tier) : "auto" };
}

/** The picture as saved: the returned `width` x `height` under the type's limit (`maxEdge`, 0 = none; `optimize` false = saved as is). */
export const savedSize = (width, height, maxEdge = 0, optimize = true) => capTo(Number(width) || 1, Number(height) || 1, optimize ? maxEdge : 0);

/** Grid size (px) for a picture `w` px wide with `squares` across (whole px, at least GRID_MIN). */
export function gridSizeFor(w, squares) {
  return Math.max(GRID_MIN, Math.round(w / clampSquares(squares)));
}

/**
 * The scene's create data: a map gets a square grid of exactly `squares` across: the scene is grid x squares wide (the
 * picture fills the scene, so a rounded grid stretches it by under one px per square instead of leaving a part square at
 * the edge), the height in the picture's proportions; theatre of the mind: the picture's own size, gridless. One level with
 * the picture; the mode recorded (flag sceneMode); `style` = the art style id it was made in (STYLE_FLAG, the sketch
 * window's flag: a later sketch painting starts from it), none = not set; a map's `view` ({mode, strength, cx, cy}) as the
 * sketch's VIEW_FLAG (flat when none).
 * 2026-12-09: theatre of the mind gets no padding (TOTM_PADDING): an illustration is framed by the canvas itself, Foundry's
 * default 0.25 only added an empty dark band around it (a map keeps the default: room around the grid). The token-parallax flag
 * is not set here: every new scene takes the world's default (pipeline/entry.mjs registerSceneDefault), a theatre scene too, as
 * that flag only moves the depth of TOKENS placed on it (Map Parallax never reads it).
 */
export function sceneData({ name, src, w, h, squares, mode = "map", style = "", view = null, description = "" }) {
  const m = normalizeSceneMode(mode);
  let width = w, height = h, grid;
  if (m === "totm") grid = { type: GRIDLESS };
  else {
    const size = gridSizeFor(w, squares);
    width = size * clampSquares(squares);
    height = Math.max(1, Math.round(h * width / w));
    grid = { size };
  }
  const flags = sceneModeFlags(m);
  if (style) flags[MODULE_ID][STYLE_FLAG] = String(style);
  if (description) flags[MODULE_ID][SCENE_DESCRIPTION_FLAG] = String(description);
  // a map: its view where the sketch keeps it (Map Parallax, a later sketch painting); none given = flat
  if (m === "map") flags[MODULE_ID][VIEW_FLAG] = normalizeView(view ?? {});
  return { name, width, height, grid, ...(m === "totm" ? { padding: TOTM_PADDING } : {}), levels: [{ name, background: { src } }], flags };
}

/**
 * The style frame of a generated scene. The sketch's own frame (STYLE_HEAD / STYLE_TAIL) speaks of a plan that does not exist
 * here; the head's first part is the same, the rest says what binds THIS picture: the view and the description. Theatre of
 * the mind: the built-in texts are written for maps ("battle-map art", "a hand-drawn map"): only their drawing technique is
 * taken, the picture stays an eye-level illustration.
 */
export const SCENE_STYLE_HEAD = STYLE_HEAD.slice(0, STYLE_HEAD.indexOf(";")) + "; the view, the framing and every other rule of this request stay as they are):";
export const SCENE_STYLE_TAIL = Object.freeze({
  map: "The style never changes what the place is, what it holds or the top-down view; it decides only how it is drawn",
  totm: "The style never changes what the place is, what it holds or the eye-level view: where its words speak of a map, a battle map or a map pack, take only their drawing technique, as this picture stays an eye-level illustration of the place, not a map; it decides only how it is drawn"
});
const norm = (t) => String(t ?? "").replace(/\s+/g, " ").trim();

/**
 * The {description} field of a run: the GM's words, then the style block (none: the words unchanged, the prompt as before).
 * The templates put {description} inside a sentence ending in "." ("...: {description}. Readable terrain..."), so the block
 * follows the words and ends without its own full stop.
 */
export function sceneDescription(description, style = null, mode = "map") {
  const d = norm(description);
  const text = norm(style?.text);
  if (!text) return d;
  const block = `${SCENE_STYLE_HEAD} ${text.replace(/[.\s]+$/, "")}. ${SCENE_STYLE_TAIL[normalizeSceneMode(mode)]}`;
  return d ? `${d.replace(/[.\s]+$/, "")}. ${block}` : block;
}

/**
 * The central-perspective camera of a generated map (no plan behind it, unlike the sketch's perspectiveText): the sketch's
 * camera words over the view's centre, then the lean as the model follows it (view-words.mjs perspLeanText: the sliver of wall
 * at the picture's edge as a share of the building's width; fix 2026-12-09, "the top of a full wall sits 10% of its distance
 * farther out" came back as a low drone photo, about ten times too strong), what stays flat, what stays upright.
 * 2026-12-09 (second paid test): then the flat view's other rules, the same constants as MAP_VIEW_FLAT (view-words.mjs): roofs
 * fill the footprint (the only extra is the sliver), raised structures show their deck, short soft shadows. Before, the
 * perspective swapped out MAP_VIEW_FLAT whole and lost them.
 */
export function sceneViewText(view) {
  const v = normalizeView(view);
  return `VIEW: CENTRAL PERSPECTIVE: ${perspCameraText(v)} ${perspLeanText(v.strength)}; ${PERSP_FLAT_PARTS.replace(/\.$/, "")}; ${PERSP_UPRIGHT}. ${MAP_ROOFS_PERSP} ${MAP_RAISED} ${MAP_SHADOWS_SENTENCE}`;
}

/**
 * The prompt parts of a run: `template` = the type's template, `description` = the GM's words. -> {description} (with the style
 * block, sceneDescription) and `promptTemplate` (only when it differs from the type's: under an art style its look words
 * MAP_LOOK / SCENE_LOOK are left out, as the style alone decides the look; a central-perspective map gets sceneViewText in
 * place of the flat camera sentence MAP_VIEW_FLAT, or after the description when an own template has none).
 */
export function scenePrompt({ template = "", description = "", style = null, mode = "map", view = null, reference = false } = {}) {
  const m = normalizeSceneMode(mode);
  let d = sceneDescription(description, style, m);
  let t = String(template ?? "");
  if (norm(style?.text)) for (const look of [MAP_LOOK, SCENE_LOOK]) t = t.split(look).join("");
  if (m === "map" && normalizeView(view ?? {}).mode === "perspective") {
    const pv = sceneViewText(view);
    if (t.includes(MAP_VIEW_FLAT)) t = t.replace(MAP_VIEW_FLAT, pv);
    else d = d ? `${d}. ${pv.replace(/[.\s]+$/, "")}` : pv.replace(/[.\s]+$/, "");
  }
  if (reference && m === "totm") t = `${t.trim()} ${MAP_REFERENCE_SENTENCE}`;
  return { description: d, ...(t !== String(template ?? "") ? { promptTemplate: t } : {}) };
}
