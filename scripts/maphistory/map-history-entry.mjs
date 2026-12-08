// The map's version history, the always-loaded part (init): the hooks that record a change on the GM page that made it, and
// api.history (ready, GM). Players load nothing more than this file: everything else is imported on the first GM change
// (map-history.mjs: recording, thumbnails, jumps, sketch versions, AI tiles; map-history-app.mjs: the window).
import { MODULE_ID } from "../constants.mjs";
import { FLATTEN_FLAG } from "../flatten/flatten-core.mjs";
import { TILE_FLAG } from "../tile/tile-fade.mjs";

/** Scene flag with the level timelines; scene flag with the AI tile list (map-history-core.mjs re-exports both). */
export const HISTORY_FLAG = "mapHistory";
export const TILE_HISTORY_FLAG = "tileHistory";
/** Options key on the history's own document writes (the hooks leave them alone). */
export const OWN = "aiimgHistory";

const M = () => import("./map-history.mjs");
const before = new Map();   // level uuid -> its picture before this page's update
const mine = (userId) => !!game.user?.isGM && userId === game.user.id;
const warn = (e) => console.warn(`${MODULE_ID} | map history`, e);

let installed = false;
/** init: the recording hooks (they act on the GM page that made the change only). */
export function registerMapHistory() {
  if (installed) return;
  installed = true;
  Hooks.on("preUpdateLevel", (doc, changes) => {
    if (game.user?.isGM && foundry.utils.hasProperty(changes, "background.src")) before.set(doc.uuid, doc.background?.src ?? "");
  });
  Hooks.on("updateLevel", (doc, changes, options, userId) => {
    if (!foundry.utils.hasProperty(changes, "background.src")) return;
    const from = before.get(doc.uuid) ?? "";
    before.delete(doc.uuid);
    if (!mine(userId)) return;
    // the level's flatten record read NOW, before any await (map-history-core withShown)
    const flat = doc.parent?.flags?.[MODULE_ID]?.[FLATTEN_FLAG]?.[doc.id] ?? null;
    M().then((m) => m.onLevelPicture(doc, { from, flat })).catch(warn);
  });
  Hooks.on("updateScene", (scene, changes, options, userId) => {
    if (!mine(userId) || options?.[OWN] || !foundry.utils.hasProperty(changes, `flags.${MODULE_ID}`)) return;
    if (scene.flags?.[MODULE_ID]?.[HISTORY_FLAG]) M().then((m) => m.onSceneFlags(scene)).catch(warn);
  });
  Hooks.on("createTile", (doc, options, userId) => {
    if (!mine(userId) || options?.[OWN] || !doc.flags?.[MODULE_ID]?.[TILE_FLAG]) return;
    M().then((m) => m.onAiTile(doc)).catch(warn);
  });
}

/** ready (GM): api.history (each call loads map-history.mjs on demand). */
export function attachHistoryApi(api) {
  if (!game.user?.isGM || !api) return;
  const sceneOf = (s) => s ?? globalThis.canvas?.scene ?? null;
  api.history = {
    /** The window ({scene, levelId, tab: "map" | "tiles"}). */
    open: (o = {}) => import("./map-history-app.mjs").then((m) => m.MapHistoryApp.open(o)),
    /** The level's timeline: {levelId, current, record, entries (oldest first)}. */
    list: (scene, levelId) => M().then((m) => m.historyOf(sceneOf(scene), levelId)),
    /** Show version `id` ({levelId, id}): the flatten state it was shown with, depth within one frame, the picture. */
    jump: (scene, o) => M().then((m) => m.jumpTo(sceneOf(scene), o)),
    /** Keep a sketch as a version ("version 0" of its painting): (scene, layout, schematicBlob, {levelId}). */
    recordSketch: (scene, layout, schematic, o) => M().then((m) => m.recordSketch(sceneOf(scene), layout, schematic, o)),
    /** Bring a sketch version's documents back ({levelId, id}); the level's current sketch is saved as a version first. */
    restoreSketch: (scene, o) => M().then((m) => m.restoreLayout(sceneOf(scene), o)),
    /** Check the timelines now (normally debounced after every change). */
    settle: (scene) => M().then((m) => m.settle(sceneOf(scene))),
    tiles: {
      /** The scene's AI tiles, newest first, with their state. */
      list: (scene) => M().then((m) => m.tilesOf(sceneOf(scene))),
      /** Take a pasted AI tile off the scene ({id}: the entry's); its data is kept. */
      revert: (scene, o) => M().then((m) => m.revertTile(sceneOf(scene), o)),
      /** Bring a reverted AI tile back ({id}). */
      reshow: (scene, o) => M().then((m) => m.reshowTile(sceneOf(scene), o))
    }
  };
}
