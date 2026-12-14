// The Scenes tab's map tiles (scene-tile.mjs), the pure part (node tests: dev/test-scene-tile.mjs): what a tile offers and
// the rows of its inline variant list (the "Teatr" list's rows: theatre-core.mjs theatreRows). No Foundry needed.
import { recordOf, entriesOf, entryNameKey } from "../variant/variant-core.mjs";
import { theatreLevelsOf } from "./scene-mode.mjs";
import { recordOf as historyOf, entryOf as historyEntry } from "../maphistory/map-history-core.mjs";
import { splashRecord } from "../splash/splash-core.mjs";

/**
 * What the tile of `scene` shows. `levelId` = the map's level (scene-mode mapLevelOf), `picture` = that level has a still map
 * picture (variants can be made of it, theatre pictures can join it). -> {active, variants (the button is there), count
 * (variants without the original), theatre (the button is there), pictures (theatre pictures), splashes (splash pictures; that button is always there)}
 */
export function tileState(scene, { levelId = "", picture = false } = {}) {
  const entries = entriesOf(recordOf(scene, levelId));
  const pictures = theatreLevelsOf(scene).length;
  return { active: !!scene?.active, variants: picture || entries.length > 0, count: entries.filter((e) => e.id !== "base").length,
    theatre: picture || pictures > 0, pictures, splashes: splashRecord(scene).items.length };
}

/**
 * The rows of the list, from variant-flow variantsOf(): the original first, then the variants. `thumb` = the small picture the
 * map history made of that file, else the map file itself; `on` = the level's map now; `blocked` = switchBlock code ("" = none).
 */
export function variantRows(scene, list) {
  const history = historyOf(scene, list?.levelId);
  return (list?.entries ?? []).map((e) => ({
    id: e.id, path: e.path, nameKey: entryNameKey(e), note: e.label || "",
    thumb: historyEntry(history, e.path)?.thumb || e.path,
    on: e.path === list.current, blocked: e.path === list.current ? "" : e.blocked || ""
  }));
}
