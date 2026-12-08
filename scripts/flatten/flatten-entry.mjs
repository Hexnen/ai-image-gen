// Flatten, the always-loaded part (init, every client): a flattened tile is hidden (players never see it) and its mesh is not drawn
// on the GM's page either (its half-transparent ghost would lie over its own pixels in the new picture), plus `api.flatten` (GM).
// The rest loads on demand: flatten-app.mjs (window), flatten-flow.mjs (drawing, files, documents), flatten-core.mjs (rules).
import { MODULE_ID } from "../constants.mjs";
import { isFlatDoc } from "./flatten-core.mjs";

const hiddenHere = new WeakSet();

/** Hide / show a tile's mesh by its flag: flagged AND hidden = not drawn (unhidden by hand = drawn again). */
export function applyFlatHide(tile) {
  const m = tile?.mesh;
  if (!m || m.destroyed) return;
  const doc = tile.document;
  if (isFlatDoc(doc) && doc.hidden) {
    if (m.renderable) m.renderable = false;
    hiddenHere.add(m);
  } else if (hiddenHere.has(m)) {
    m.renderable = true;
    hiddenHere.delete(m);
  }
}

let installed = false;

/** Hooks (init). */
export function registerFlatten() {
  if (installed) return;
  installed = true;
  const safe = (t) => { try { applyFlatHide(t); } catch (e) { console.warn(`${MODULE_ID} | flatten hide`, e); } };
  Hooks.on("drawTile", safe);
  Hooks.on("refreshTile", safe);
  Hooks.on("canvasReady", () => { for (const t of globalThis.canvas?.tiles?.placeables ?? []) safe(t); });
  Hooks.once("aiImageGen.ready", (api) => {
    if (!game.user?.isGM || !api) return;
    api.flatten = {
      /** The window for the viewed scene. */
      open: (o) => import("./flatten-app.mjs").then((m) => m.openFlatten(o)),
      /** What flattening the viewed level would do (nothing changes). */
      plan: (scene, o) => import("./flatten-flow.mjs").then((m) => m.planFlatten(scene, o)),
      /** Flatten the viewed level ({scene, underLayers, onStatus}). */
      run: (o) => import("./flatten-flow.mjs").then((m) => m.runFlatten(o)),
      /** Undo ({scene, levelId}). */
      restore: (o) => import("./flatten-flow.mjs").then((m) => m.restoreFlatten(o)),
      /** The flattened picture as a Blob, nothing saved (checks). */
      preview: (scene) => import("./flatten-flow.mjs").then((m) => m.previewFlatten(m.planFlatten(scene)))
    };
  });
}
