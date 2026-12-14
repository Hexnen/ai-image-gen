// 2026-12-14: a scene's theatre pictures (scripts/scene/theatre-core.mjs and the level helpers of scene-mode.mjs). No Foundry.
// Run from the module folder: node dev/test-theatre.mjs
import assert from "node:assert/strict";
import * as M from "../scripts/scene/scene-mode.mjs";
import * as T from "../scripts/scene/theatre-core.mjs";
import { VARIANTS_FLAG } from "../scripts/variant/variant-core.mjs";
import { HISTORY_FLAG } from "../scripts/maphistory/map-history-entry.mjs";
import { MODULE_ID } from "../scripts/constants.mjs";

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const level = (id, sort, { totm = false, src = `w/${id}.webp`, name = id, job = "" } = {}) => ({
  id, sort, name, background: { src },
  flags: totm ? { [MODULE_ID]: { sceneMode: "totm", ...(job ? { [T.LEVEL_JOB_FLAG]: job } : {}) } } : {}
});
const scene = (levels, { flags = {}, ...rest } = {}) => ({ name: "Bunker", flags: { [MODULE_ID]: flags }, levels, initialLevel: levels[0], firstLevel: levels[0], ...rest });
const map = level("map", 0), upper = level("up", 10), pic = level("pic", 20, { totm: true, name: "Bunker" }), pic2 = level("pic2", 30, { totm: true, name: "Corridor", job: "j1" });
const ids = (list) => [...list].map((l) => l.id);

test("levels: theatre and map told apart; the mode of a level wins over the scene's", () => {
  const s = scene([map, upper, pic, pic2]);
  assert.deepEqual(ids(M.theatreLevelsOf(s)), ["pic", "pic2"]);
  assert.deepEqual(ids(M.mapLevelsOf(s)), ["map", "up"]);
  assert.equal(M.sceneModeOf(s), "map");
  assert.equal(M.sceneModeOf({ ...s, levels: new Map([["pic", pic]]) }, "pic"), "totm");
});
test("the map's level: the viewed one unless it is a picture, else the initial one", () => {
  const s = scene([map, upper, pic]);
  assert.equal(M.mapLevelOf(s, upper).id, "up");
  assert.equal(M.mapLevelOf(s, pic).id, "map");
  assert.equal(M.mapLevelOf(s, null).id, "map");
});
test("shown: only a theatre level named by the flag", () => {
  assert.equal(M.shownLevelOf(scene([map, pic], { flags: { show: "pic" } })).id, "pic");
  assert.equal(M.shownLevelOf(scene([map, pic], { flags: { show: "map" } })), null);
  assert.equal(M.shownLevelOf(scene([map, pic], { flags: { show: "gone" } })), null);
});
test("a new picture: after every level, contain on black, a free name, the job recorded", () => {
  const d = T.theatreLevelData(scene([map, pic]), { src: "w/x.webp", name: "Bunker", job: "j9" });
  assert.deepEqual([d.name, d.sort > pic.sort, d.textures.fit, d.background.color], ["Bunker 2", true, "contain", "#000000"]);
  assert.equal(T.pictureName(scene([level("a", 0, { name: "Bunker" })]), ""), "Bunker 2");
  assert.equal(d.flags[MODULE_ID].sceneMode, "totm");
  assert.equal(T.levelOfJob(scene([map, pic2]), "j1").id, "pic2");
  assert.equal(T.levelOfJob(scene([map, pic2]), ""), null);
});
test("placeables without levels get the map levels; a new one goes to the board's picture or the map", () => {
  const s = scene([map, upper], { walls: [{ id: "w1", levels: new Set() }, { id: "w2", levels: new Set(["up"]) }], lights: [], tiles: [{ id: "t1" }] });
  assert.deepEqual(T.scopeUpdates(s), [
    { documentName: "Wall", updates: [{ _id: "w1", levels: ["map", "up"] }] },
    { documentName: "Tile", updates: [{ _id: "t1", levels: ["map", "up"] }] }
  ]);
  assert.deepEqual(T.levelsForNew(s, map), [], "a scene without pictures is left alone");
  const t = scene([map, pic]);
  assert.deepEqual(T.levelsForNew(t, pic), ["pic"]);
  assert.deepEqual(T.levelsForNew(t, map), ["map"]);
  assert.deepEqual(T.levelsForNew(t, null), ["map"]);
});
test("players: the picture on show alone, else the map levels; a plain scene as core has it", () => {
  const all = [map, upper, pic, pic2];
  assert.deepEqual(ids(T.playerLevels(new Set(all), scene(all))), ["map", "up"]);
  assert.deepEqual(ids(T.playerLevels(new Set([map]), scene(all, { flags: { show: "pic2" } }))), ["pic2"], "also without a token there");
  const base = new Set([map]);
  assert.equal(T.playerLevels(base, scene([map])), base);
});
test("the level a scene opens on", () => {
  assert.equal(T.viewLevelFor(scene([map])), undefined);
  assert.equal(T.viewLevelFor(scene([map, pic], { flags: { show: "pic" } })), "pic");
  assert.equal(T.viewLevelFor(scene([map, pic]), { gm: true, lastViewed: "pic" }), "map");
  assert.equal(T.viewLevelFor(scene([map, pic]), { gm: true, lastViewed: "map" }), undefined);
});
test("the Teatr list: the map, each picture, variants only when there are some", () => {
  const s = scene([map, pic, pic2], { flags: { show: "pic", [VARIANTS_FLAG]: { pic: { v: 1, base: "w/pic.webp", items: [{ id: "n", preset: "night", path: "w/night.webp" }] } } } });
  const r = T.theatreRows(s);
  assert.deepEqual([r.map.levelId, r.map.on], ["map", false]);
  assert.deepEqual(r.pictures.map((p) => [p.levelId, p.name, p.on, p.count, p.variants.length]), [["pic", "Bunker", true, 1, 1], ["pic2", "Corridor", false, 0, 0]]);
  assert.deepEqual(r.pictures[0].variants.map((v) => [v.id, v.on]), [["n", false]], "the original is the picture's own thumbnail");
  assert.deepEqual([r.pictures[0].path, r.pictures[1].path, r.map.path], ["w/pic.webp", pic2.background.src, map.background.src], "the files, for the large preview");
  assert.equal(T.theatreRows(scene([map])).map.on, true);
});
test("the Teatr list: a picture that shows a variant lists the original again, the count stays", () => {
  const night = level("pic", 100, { totm: true, name: "Bunker", src: "w/night.webp" });
  const s = scene([map, night], { flags: { [VARIANTS_FLAG]: { pic: { v: 1, base: "w/pic.webp", items: [{ id: "n", preset: "night", path: "w/night.webp" }] } } } });
  const p = T.theatreRows(s).pictures[0];
  assert.deepEqual([p.count, p.variants.map((v) => [v.id, v.current])], [1, [["base", false], ["n", true]]]);
});
test("join: the source's map picture and its own pictures, records under the new level ids, parallax entries not overwritten", () => {
  const source = scene([level("s", 0), level("sp", 5, { totm: true })], { flags: { [VARIANTS_FLAG]: { s: { v: 1 } }, [HISTORY_FLAG]: { s: { items: [] } } } });
  source.flags["moinens-map-parallax"] = { auto: { a: { map: "x" }, b: { map: "y" } } };
  const target = scene([map]);
  target.flags["moinens-map-parallax"] = { auto: { b: { map: "own" } } };
  assert.deepEqual(ids(T.mergeSources(source)), ["s", "sp"]);
  const u = T.mergeFlags(source, target, [{ from: "s", to: "n1" }]);
  assert.deepEqual(Object.keys(u).sort(), [`flags.${MODULE_ID}.${HISTORY_FLAG}.n1`, `flags.${MODULE_ID}.${VARIANTS_FLAG}.n1`, "flags.moinens-map-parallax.auto.a"].sort());
});

console.log(`${passed} theatre tests passed`);
