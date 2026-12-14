// The Scenes tab's map tiles (scripts/scene/scene-tile-core.mjs): what a tile offers, the rows of the inline variant list,
// and the wiring (module entry, lang keys, the click that views, the window's shared entry names).
// Run from the module folder: node dev/test-scene-tile.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { tileState, variantRows } from "../scripts/scene/scene-tile-core.mjs";
import { entryNameKey, VARIANTS_FLAG } from "../scripts/variant/variant-core.mjs";
import { HISTORY_FLAG } from "../scripts/maphistory/map-history-entry.mjs";
import { MODULE_ID } from "../scripts/constants.mjs";

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const record = { v: 1, base: "w/map.webp", items: [
  { id: "n1", preset: "night", label: "full moon", path: "w/map-night.webp" },
  { id: "o5", preset: "original", path: "w/old.webp" }
] };
const scene = (flags = {}, active = false) => ({ active, flags: { [MODULE_ID]: flags } });

test("a scene with a picture and no variants: the button, no count", () => {
  assert.deepEqual(tileState(scene(), { levelId: "L", picture: true }), { active: false, variants: true, count: 0, theatre: true, pictures: 0, splashes: 0 });
});
test("no picture and no record: no Variants button", () => {
  assert.equal(tileState(scene(), { levelId: "L" }).variants, false);
});
test("the count leaves out the original; a record keeps the button without a still picture", () => {
  const s = scene({ [VARIANTS_FLAG]: { L: record } }, true);
  assert.deepEqual(tileState(s, { levelId: "L" }), { active: true, variants: true, count: 2, theatre: false, pictures: 0, splashes: 0 });
  assert.equal(tileState(s, { levelId: "other", picture: true }).count, 0, "another level's record is not counted");
});
test("entry names", () => {
  assert.equal(entryNameKey({ id: "base", preset: "base" }), "AIIMG.Variant.Original");
  assert.equal(entryNameKey({ id: "o5", preset: "original" }), "AIIMG.Variant.Earlier");
  assert.equal(entryNameKey({ id: "n1", preset: "night" }), "AIIMG.Variant.Preset.night");
});
test("rows: the history's thumbnail when there is one, the map file else; on / blocked", () => {
  const s = scene({ [HISTORY_FLAG]: { L: { v: 1, items: [{ id: "h1", kind: "variant", path: "w/map-night.webp", thumb: "w/night-thumb.webp" }] } } });
  const list = { levelId: "L", current: "w/map-night.webp", entries: [
    { id: "base", preset: "base", path: "w/map.webp", blocked: "flattened" },
    { id: "n1", preset: "night", label: "full moon", path: "w/map-night.webp", blocked: "" }
  ] };
  const rows = variantRows(s, list);
  assert.deepEqual(rows.map((r) => [r.id, r.thumb, r.on, r.blocked, r.note]), [
    ["base", "w/map.webp", false, "flattened", ""],
    ["n1", "w/night-thumb.webp", true, "", "full moon"]
  ]);
});
test("rows: no record, no rows", () => {
  assert.deepEqual(variantRows(scene(), { levelId: "L", current: "w/map.webp", entries: [] }), []);
  assert.deepEqual(variantRows(scene(), null), []);
});

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
test("wiring: registered at init; the click views; the cog runs core's click", () => {
  assert.match(read("scripts/module.mjs"), /registerSceneTiles\(\);/);
  const src = read("scripts/scene/scene-tile.mjs");
  assert.match(src, /proto\._onClickEntry = function/);
  assert.match(src, /coreClick\.call\(app, ev, b\)/);
  assert.match(src, /switchVariant\(scene, \{ levelId, id \}\)/);
  assert.match(read("scripts/variant/variant-app.mjs"), /V\.entryNameKey\(e\)/);
});
test("lang: every SceneTile key in EN and PL", () => {
  const src = read("scripts/scene/scene-tile.mjs");
  const used = [...new Set([...src.matchAll(/"(AIIMG\.SceneTile\.\w+)"/g)].map((m) => m[1]))];
  assert.equal(used.length, 7);
  for (const lang of ["en", "pl"]) {
    const d = JSON.parse(read(`lang/${lang}.json`));
    for (const k of used) assert.ok(d[k], `${lang}: ${k}`);
  }
});

console.log(`${passed} passed`);
