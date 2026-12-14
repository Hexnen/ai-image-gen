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

/** The scene's mode (a Scene document or plain scene data; nothing recorded = "map"). */
export function sceneModeOf(scene) {
  const f = scene?.flags?.[MODULE_ID]?.[SCENE_MODE_FLAG] ?? (typeof scene?.getFlag === "function" ? scene.getFlag(MODULE_ID, SCENE_MODE_FLAG) : undefined);
  return normalizeSceneMode(f);
}

/** The image type of a mode (or of a scene): its Image / Upscale / Depth tabs give the prompts and settings. */
export function sceneTypeKey(sceneOrMode) {
  const mode = typeof sceneOrMode === "string" ? normalizeSceneMode(sceneOrMode) : sceneModeOf(sceneOrMode);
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
