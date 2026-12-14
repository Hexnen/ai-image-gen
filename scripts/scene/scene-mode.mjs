// 2026-12-08 (owner: "nie mamy też rozróżnienia na top down i theater of the mind. powinno zmieniać prompty"): what a scene's
// picture IS, recorded on the scene (flag `sceneMode`, set by "Generuj scenę"), so every later tool treats it right:
//  - "map"  = a top-down battle map (the default; every scene without the flag): the "Scene map" type (UPSCALE_TYPE_KEY),
//             a square grid, map prompts, depth with its sloping floor levelled;
//  - "totm" = theatre of the mind: an eye-level illustration of the place, not a tactical map: the "Theatre of the mind" type
//             (TOTM_TYPE_KEY: its own generation / upscale prompts and depth settings), a gridless scene, depth NOT levelled
//             (its floor really runs away from the camera), AI Tile prompts without "battle map" and grid scale.
// Pure (no Foundry globals): dev/test-scene-mode.mjs.
import { MODULE_ID } from "../constants.mjs";
import { UPSCALE_TYPE_KEY, TOTM_TYPE_KEY } from "../upscale/upscale-core.mjs";

export const SCENE_MODES = Object.freeze(["map", "totm"]);
export const SCENE_MODE_DEFAULT = "map";
/** Flag key on the scene (flags["moinens-ai-gen"].sceneMode). */
export const SCENE_MODE_FLAG = "sceneMode";

/** A known mode, else the default. */
export const normalizeSceneMode = (m) => (SCENE_MODES.includes(m) ? m : SCENE_MODE_DEFAULT);

// 2026-12-14 (owner: "jedna scena Bunkier mieści warianty mapy i warianty theater of the mind"): one scene holds both. A
// theatre picture is a scene LEVEL flagged sceneMode "totm" (the level's flag wins over the scene's); the scene flag `show`
// names the theatre level the table sees ("" = the map). Data rules of those levels: theatre-core.mjs; Foundry: theatre.mjs.
/** Scene flag: the id of the theatre level on show ("" = the map). */
export const SHOW_FLAG = "show";

/** A Level (document or plain data) that is a theatre picture of its scene. */
export const isTheatreLevel = (level) => level?.flags?.[MODULE_ID]?.[SCENE_MODE_FLAG] === "totm";

/** A Level's id (document or plain data). */
export const levelIdOf = (level) => level?.id ?? level?._id ?? "";

/** The scene's levels in their order (a Scene document or plain data with a `levels` array). */
export function levelsOf(scene) {
  const l = scene?.levels;
  if (!l) return [];
  if (Array.isArray(l.sorted)) return l.sorted;
  const list = l.contents ?? l;
  return typeof list[Symbol.iterator] === "function" ? [...list].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0)) : [];
}
export const theatreLevelsOf = (scene) => levelsOf(scene).filter(isTheatreLevel);
export const mapLevelsOf = (scene) => levelsOf(scene).filter((l) => !isTheatreLevel(l));
const levelBy = (scene, id) => (id ? scene?.levels?.get?.(id) ?? levelsOf(scene).find((l) => levelIdOf(l) === id) ?? null : null);

/**
 * The level of the MAP of a scene: the viewed one (`viewed`, default: the canvas's on the viewed scene) unless it is a theatre
 * picture, else the initial level, else the first map level. So a theatre picture on the board never stands in for the map.
 */
export function mapLevelOf(scene, viewed = globalThis.canvas?.scene === scene ? globalThis.canvas?.level : null) {
  if (!scene) return null;
  if (viewed && !isTheatreLevel(viewed)) return viewed;
  const initial = scene.initialLevel && typeof scene.initialLevel === "object" ? scene.initialLevel : null;
  if (initial && !isTheatreLevel(initial)) return initial;
  return mapLevelsOf(scene)[0] ?? scene.firstLevel ?? null;
}

/** The theatre level on show, or null (the map; also when the flag names a level that is gone). */
export function shownLevelOf(scene) {
  const l = levelBy(scene, scene?.flags?.[MODULE_ID]?.[SHOW_FLAG]);
  return isTheatreLevel(l) ? l : null;
}

/**
 * The mode of a scene, or of one of its levels (`levelId` given: the level's own flag first, then the scene's). A Scene
 * document or plain scene data; nothing recorded = "map".
 */
export function sceneModeOf(scene, levelId = "") {
  const own = levelBy(scene, typeof levelId === "string" ? levelId : "")?.flags?.[MODULE_ID]?.[SCENE_MODE_FLAG];
  if (SCENE_MODES.includes(own)) return own;
  const f = scene?.flags?.[MODULE_ID]?.[SCENE_MODE_FLAG] ?? (typeof scene?.getFlag === "function" ? scene.getFlag(MODULE_ID, SCENE_MODE_FLAG) : undefined);
  return normalizeSceneMode(f);
}

/** The image type of a mode (or of a scene / its level): its Image / Upscale / Depth tabs give the prompts and settings. */
export function sceneTypeKey(sceneOrMode, levelId = "") {
  const mode = typeof sceneOrMode === "string" ? normalizeSceneMode(sceneOrMode) : sceneModeOf(sceneOrMode, levelId);
  return mode === "totm" ? TOTM_TYPE_KEY : UPSCALE_TYPE_KEY;
}

/**
 * 2026-12-14 (owner: "indoors i outdoors w promptach, do wyboru przez usera"): where the pictured place is, the GM's choice
 * ("" = not said). Only the depth prompts read it (depth/generative.mjs genPrompt, through the run's `view`).
 */
export const SCENE_PLACES = Object.freeze(["", "indoor", "outdoor"]);
export const SCENE_PLACE_FLAG = "scenePlace";
export const normalizeScenePlace = (p) => (SCENE_PLACES.includes(p) ? p : "");
export function scenePlaceOf(scene) {
  const f = scene?.flags?.[MODULE_ID]?.[SCENE_PLACE_FLAG] ?? (typeof scene?.getFlag === "function" ? scene.getFlag(MODULE_ID, SCENE_PLACE_FLAG) : undefined);
  return normalizeScenePlace(f);
}

/** The scene's flags recording the mode (for create / update data). */
export const sceneModeFlags = (mode) => ({ [MODULE_ID]: { [SCENE_MODE_FLAG]: normalizeSceneMode(mode) } });

/** Depth post-processing: the sloping floor is levelled only on a top-down map. */
export const levelsFloor = (mode) => normalizeSceneMode(mode) === "map";
