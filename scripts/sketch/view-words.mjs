// 2026-12-09 the camera words of a battle map, one copy for every prompt that sets a map's view: the sketch paint
// (sketch-render.mjs SKETCH_PROMPT, perspectiveText) and "Generuj scenę" (upscale-core.mjs MAP_GENERATE_PROMPT, scene-gen-plan.mjs
// sceneViewText). Pure text, no imports.

/** The strict flat view (no leading "VIEW:", no full stop: each prompt frames it). */
export const TOP_DOWN_VIEW = "strict orthographic view from directly above (90 degrees, like a satellite photo or a roof plan) for EVERYTHING: you see only the top of each thing, never its front or sides, no perspective, no isometric or three-quarter view, no horizon, no visible heights or wall faces";

const pc = (v) => Math.round((Number(v) || 0) * 100);

/** The central-perspective camera over `view` {cx, cy} (shares of the map). */
export const perspCameraText = (view) => `one camera high above the point ${pc(view?.cx)}% across and ${pc(view?.cy)}% down the map, looking straight down, like a photo of a model taken from above.`;

/** What stays flat or nearly flat in central perspective. */
export const PERSP_FLAT_PARTS = "things near the centre show almost only their tops; floors, roads, water and rugs stay flat; trees show their crowns only.";
