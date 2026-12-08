// 2026-12-09 "Generuj scenę" in line with the sketch window (owner "Tak", then "I styl?"): the pure parts of the generator,
// no Foundry globals (dev/test-scene-gen.mjs, dev/test-scene-mode.mjs):
//  - the scene types' model defaults (Nano Banana 3, like SKETCH_TYPE_DEFAULTS; saved choices are never migrated);
//  - the wanted picture size of a run (a map: squares across x MAP_PX_PER_SQUARE, under the type's saved-file limit) and the
//    size arguments of the call (Gemini: the tier picked from it, "auto"; OpenAI / OpenRouter: the type's budget, as before);
//  - the saved picture's size (the window's caption; its px per square = the grid, gridSizeFor);
//  - the scene's create data (the grid matches the saved picture: exactly `squares` across);
//  - the art style in the {description} field (sketch-styles.mjs texts, a frame of its own: no sketch plan here).
import { MODULE_ID } from "../constants.mjs";
import { normalizeSceneMode, sceneModeFlags } from "./scene-mode.mjs";
import { STYLE_FLAG, STYLE_HEAD } from "../sketch/sketch-styles.mjs";

/** Map shapes offered (width : height). */
export const SCENE_SHAPES = Object.freeze({ square: 1, landscape: 3 / 2, portrait: 2 / 3 });
/** Squares across: range and default. */
export const SQUARES_RANGE = Object.freeze([6, 80]);
export const SQUARES_DEFAULT = 24;
/** Foundry's smallest grid size (px). */
export const GRID_MIN = 50;
/** CONST.GRID_TYPES.GRIDLESS (a literal, so the tests run without Foundry). */
const GRIDLESS = 0;
/** The shape a mode starts with (a scene picture is wide, like a film frame). */
export const MODE_SHAPE = Object.freeze({ map: "square", totm: "landscape" });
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
const aspectOf = (shape) => SCENE_SHAPES[shape] ?? 1;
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
 */
export function sceneSizeArgs(provider, { mode = "map", shape, squares, maxEdge = 0 } = {}) {
  const aspectRatio = aspectOf(shape);
  if (provider !== "gemini") return { aspectRatio };
  const want = wantedSize({ mode, shape, squares, maxEdge });
  return want ? { width: want.width, height: want.height, imageSize: "auto" } : { aspectRatio, imageSize: "auto" };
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
 * window's flag: a later sketch painting starts from it), none = not set.
 */
export function sceneData({ name, src, w, h, squares, mode = "map", style = "" }) {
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
  return { name, width, height, grid, levels: [{ name, background: { src } }], flags };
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
