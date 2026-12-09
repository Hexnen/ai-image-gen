// 2026-12-09 the camera words of a battle map, one copy for every prompt that sets a map's view: the sketch paint
// (sketch-render.mjs SKETCH_PROMPT, perspectiveText) and "Generuj scenę" (upscale-core.mjs MAP_GENERATE_PROMPT, scene-gen-plan.mjs
// sceneViewText). Pure text, no imports.
// 2026-12-09 (paid 3-view test, NB3 4K: a lean of 10% came back as a low drone photo, about ten times too strong): the camera is
// very high with a long lens (a mild perspective, never a drone or wide-angle shot), and the lean of a generated map is said as
// the width of the sliver of wall at the picture's edge (perspLeanText), which the model follows, instead of a share of a distance.

/** The strict flat view (no leading "VIEW:", no full stop: each prompt frames it). */
export const TOP_DOWN_VIEW = "strict orthographic view from directly above (90 degrees, like a satellite photo or a roof plan) for EVERYTHING: you see only the top of each thing, never its front or sides, no perspective, no isometric or three-quarter view, no horizon, no visible heights or wall faces";

const pc = (v) => Math.round((Number(v) || 0) * 100);

/** The central-perspective camera over `view` {cx, cy} (shares of the map). */
export const perspCameraText = (view) => `one camera very high above the point ${pc(view?.cx)}% across and ${pc(view?.cy)}% down the map, looking straight down through a long telephoto lens, so the perspective is mild (never a low drone, wide-angle or oblique shot).`;

/** What stays flat or nearly flat in central perspective. */
export const PERSP_FLAT_PARTS = "things near the centre show almost only their tops; floors, roads, water and rugs stay flat; trees show their crowns only.";

/**
 * How far things lean in a central-perspective picture painted WITHOUT a plan ("Generuj scenę"; the sketch's plan draws the lean
 * itself): `strength` (the sketch's lean, a share) as the width of the side strip of a building at the picture's edge, a share of
 * that building's own width (0.1 -> about 10%), half that halfway out, nothing at the centre point. No full stop at the end.
 */
export function perspLeanText(strength) {
  const p = Math.max(1, pc(strength));
  return `Upright things lean outward from that point only slightly, more the farther from it: nothing at that point leans; at the very edge of the picture even the tallest building shows only a thin sliver of its wall that faces that point, about ${p}% as wide as the building itself (halfway to the edge about half of that), and all the rest of it is its roof, seen from above, right over its footprint; no tall facades with rows of windows, no building seen from its side`;
}

/** Cast shadows of a generated map (flat or central perspective); an art style may still set the light. No full stop at the end. */
export const MAP_SHADOWS = "cast shadows are short and soft, never long dark bands that show how tall a building is (unless the art style itself sets the light)";
