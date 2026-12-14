// 2026-12-14 (owner: "jedna scena Bunkier mieści warianty mapy i warianty theater of the mind"): the data rules of a scene's
// theatre pictures. Pure (no Foundry globals): dev/test-theatre.mjs. The Foundry side (wrappers, hooks, writes) is theatre.mjs.
//  - a theatre picture is one scene Level: flag sceneMode "totm", its background the picture, black around it ("contain");
//    its variants, history, upscale, flattening and depth are the level's own, as any level's;
//  - walls, lights, tiles … with no `levels` mean EVERY level in v14, so they are given the map levels' ids (scopeUpdates);
//  - the scene flag `show` is what the table sees: players get only that level, or only the map levels.
import { MODULE_ID } from "../constants.mjs";
import { SCENE_MODE_FLAG, isTheatreLevel, levelIdOf, levelsOf, theatreLevelsOf, mapLevelsOf, mapLevelOf, shownLevelOf } from "./scene-mode.mjs";
import { recordOf, entriesOf, entryNameKey, VARIANTS_FLAG } from "../variant/variant-core.mjs";
import { recordOf as historyOf, entryOf as historyEntry, HISTORY_FLAG } from "../maphistory/map-history-core.mjs";
import { FLATTEN_FLAG } from "../flatten/flatten-core.mjs";

/** Level flag: the generation job that made the picture (a result handled twice never adds it twice). */
export const LEVEL_JOB_FLAG = "sceneGenJob";

/** The embedded collections whose documents live on levels ({document name: the scene's collection}); tokens have one level. */
export const SCOPED = Object.freeze({ Wall: "walls", AmbientLight: "lights", Tile: "tiles", AmbientSound: "sounds", Drawing: "drawings", Note: "notes", Region: "regions" });

const listOf = (c) => (c ? [...(c.contents ?? c)] : []);
const sizeOf = (l) => l?.size ?? l?.length ?? 0;

/** A picture's name that no level of the scene has yet ("Bunkier", "Bunkier 2" …). */
export function pictureName(scene, wanted) {
  const base = String(wanted ?? "").trim() || String(scene?.name ?? "").trim() || "Theatre";
  const taken = new Set(levelsOf(scene).map((l) => l.name));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`)) n++;
  return `${base} ${n}`;
}

/** Create data of a theatre picture's level (after every level the scene has, so the first level stays the map's). */
export function theatreLevelData(scene, { src, name = "", job = "" } = {}) {
  const sort = Math.max(0, ...levelsOf(scene).map((l) => Number(l.sort) || 0)) + 100000;
  return {
    name: pictureName(scene, name), sort, background: { src, color: "#000000" }, textures: { fit: "contain" },
    flags: { [MODULE_ID]: { [SCENE_MODE_FLAG]: "totm", ...(job ? { [LEVEL_JOB_FLAG]: job } : {}) } }
  };
}

/** The level a generation job added to the scene, or null. */
export const levelOfJob = (scene, job) => (job ? levelsOf(scene).find((l) => l.flags?.[MODULE_ID]?.[LEVEL_JOB_FLAG] === job) ?? null : null);

/**
 * The updates that put every placeable without levels on the map levels: [{documentName, updates: [{_id, levels}]}] (empty
 * when there is nothing to do).
 */
export function scopeUpdates(scene) {
  const levels = mapLevelsOf(scene).map(levelIdOf);
  if (!levels.length) return [];
  return Object.entries(SCOPED).map(([documentName, collection]) => ({
    documentName,
    updates: listOf(scene?.[collection]).filter((d) => !sizeOf(d.levels)).map((d) => ({ _id: d.id ?? d._id, levels: [...levels] }))
  })).filter((g) => g.updates.length);
}

/** The levels of a new placeable without any: the theatre picture on the board (`viewed`), else the map levels. */
export function levelsForNew(scene, viewed = null) {
  if (!theatreLevelsOf(scene).length) return [];
  return isTheatreLevel(viewed) ? [levelIdOf(viewed)] : mapLevelsOf(scene).map(levelIdOf);
}

/** A player's levels: core's set `base` cut to the picture on show, else to the map levels. */
export function playerLevels(base, scene) {
  if (!theatreLevelsOf(scene).length) return base;
  const shown = shownLevelOf(scene);
  return new Set(shown ? [shown] : [...base].filter((l) => !isTheatreLevel(l)));
}

/**
 * The level a scene opens on when nothing else is asked: the picture on show; for a GM whose last view of the scene was a
 * theatre picture that is not on show, the map. undefined = core's own choice.
 */
export function viewLevelFor(scene, { gm = false, lastViewed = "" } = {}) {
  if (!theatreLevelsOf(scene).length) return undefined;
  const shown = shownLevelOf(scene);
  if (shown) return levelIdOf(shown);
  if (gm && theatreLevelsOf(scene).some((l) => levelIdOf(l) === lastViewed)) return levelIdOf(mapLevelOf(scene, null)) || undefined;
  return undefined;
}

/**
 * The "Teatr" list: the map's row, then each theatre picture with its variants (only when it has any beside the original).
 * The original is left out while the picture shows it (the picture's own thumbnail is that entry); `count` = the variants
 * without it. `path` = the file, `thumb` = the small picture the map history made of it, else the file; a picture's `on` =
 * the table sees it.
 */
export function theatreRows(scene) {
  const shown = levelIdOf(shownLevelOf(scene));
  const map = mapLevelOf(scene, null);
  const thumbOf = (lid, path) => historyEntry(historyOf(scene, lid), path)?.thumb || path;
  const mapSrc = map?.background?.src ?? "";
  return {
    map: { levelId: levelIdOf(map), path: mapSrc, thumb: thumbOf(levelIdOf(map), mapSrc), on: !shown },
    pictures: theatreLevelsOf(scene).map((l) => {
      const id = levelIdOf(l), current = l.background?.src ?? "";
      const entries = entriesOf(recordOf(scene, id));
      return {
        levelId: id, name: l.name, path: current, thumb: thumbOf(id, current), on: shown === id,
        count: entries.length < 2 ? 0 : entries.filter((e) => e.id !== "base").length,
        variants: entries.length < 2 ? [] : entries.filter((e) => !(e.id === "base" && e.path === current)).map((e) => ({
          id: e.id, path: e.path, nameKey: entryNameKey(e), note: e.label || "", thumb: thumbOf(id, e.path),
          current: e.path === current, on: shown === id && e.path === current
        }))
      };
    })
  };
}

/** The pictures a merge copies from `source`: its map picture, then its own theatre pictures (levels with a picture). */
export function mergeSources(source) {
  const map = mapLevelOf(source, null);
  return [map, ...theatreLevelsOf(source)].filter((l, i, all) => l?.background?.src && all.indexOf(l) === i);
}

/**
 * The target's update after the copied levels exist (`pairs` [{from, to}] level ids): the variant, history and flatten records
 * under the new ids, and Map Parallax's per-map entries (keyed by the picture's path there) the target does not have yet.
 */
export function mergeFlags(source, target, pairs) {
  const update = {};
  for (const flag of [VARIANTS_FLAG, HISTORY_FLAG, FLATTEN_FLAG]) {
    for (const { from, to } of pairs) {
      const rec = source.flags?.[MODULE_ID]?.[flag]?.[from];
      if (rec) update[`flags.${MODULE_ID}.${flag}.${to}`] = JSON.parse(JSON.stringify(rec));
    }
  }
  const PX = "moinens-map-parallax";
  for (const flag of ["auto", "edits"]) {
    for (const [key, value] of Object.entries(source.flags?.[PX]?.[flag] ?? {})) {
      if (value && target.flags?.[PX]?.[flag]?.[key] === undefined) update[`flags.${PX}.${flag}.${key}`] = JSON.parse(JSON.stringify(value));
    }
  }
  return update;
}
