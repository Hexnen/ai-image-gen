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
 * itself): `strength` (the sketch's lean, a share) as the width of the strip of wall at the picture's edge, a share of that
 * building's own width (0.1 -> about 10%), half that halfway out, only roofs near the centre point. No full stop at the end.
 * 2026-12-09 (second paid 3-view test, NB3 4K): the lean was milder but lopsided, like a tilted camera: buildings above the
 * centre showed tall fronts (about 38% of their width, four window rows and fire escapes right by the centre), below it 12-14%,
 * sideways 5-8%. Now each direction is named with the wall it shows (above -> its bottom wall, below -> its top wall, left ->
 * its right wall, right -> its left wall), the same thin amount every way, a hard cap of one window row at the very edge.
 */
export function perspLeanText(strength) {
  const p = Math.max(1, pc(strength));
  return `Upright things lean outward from that point only slightly and evenly in all four directions, like spokes of a wheel: a building above that point shows a thin sliver of its bottom wall, one below it a thin sliver of its top wall, one left of it a thin sliver of its right wall, one right of it a thin sliver of its left wall (always the wall that faces that point), and the sliver is the same thin amount in every direction at the same distance, never more on one side of the picture than on the other (no tilted camera); near that point only roofs show, no wall at all; even at the very edge of the picture the sliver is at most about ${p}% as wide as the building itself (halfway to the edge about half of that), with at most one row of windows; all the rest of each building is its roof, seen from above, right over its footprint; no tall facades with rows of windows, fire escapes or doors down a side, no building seen from its side`;
}

/** Central perspective only: what must stay upright (a tall thing drawn lying down came back in the second paid test). */
export const PERSP_UPRIGHT = "every object stands upright: towers, water tanks, chimneys, poles, lamps and masts stand vertical, never lying on their side or tipped over";

/**
 * The roofs of a generated map, flat and central perspective (one copy: upscale-core.mjs MAP_VIEW_FLAT, scene-gen-plan.mjs
 * sceneViewText). The flat one is the 2026-12-09 text, byte for byte; the perspective one keeps the footprint rule and allows
 * only the sliver of perspLeanText. Full sentences.
 */
export const MAP_ROOFS_FLAT = "Buildings and other tall structures are seen as their roofs from straight above (roofing, chimneys, vents, water tanks, hatches), never their facades: each roof fills its building's whole footprint right up to the footprint's edge, with no strip of wall, brick or windows along any side, no wall faces, window rows, fire escapes or doors seen down their sides, and nothing leans outward toward the edges of the picture.";
export const MAP_ROOFS_PERSP = "Buildings and other tall structures are seen as their roofs from above (roofing, chimneys, vents, water tanks, hatches): each roof fills its building's whole footprint right up to the footprint's edge, and the only extra is that thin sliver of the one wall facing the camera's point.";
/** Raised structures from above (flat and central perspective). A full sentence. */
export const MAP_RAISED = "Raised structures (bridges, elevated tracks, viaducts, overpasses, walkways, gantries) show only their top surface from above (deck, rails, walkway), never their side trusses, bracing or girders.";

/** Cast shadows of a generated map (flat or central perspective); an art style may still set the light. No full stop at the end. */
export const MAP_SHADOWS = "cast shadows are short and soft, never long dark bands that show how tall a building is (unless the art style itself sets the light)";
/** MAP_SHADOWS as a full sentence (capital letter, full stop). */
export const MAP_SHADOWS_SENTENCE = `${MAP_SHADOWS.charAt(0).toUpperCase()}${MAP_SHADOWS.slice(1)}.`;
