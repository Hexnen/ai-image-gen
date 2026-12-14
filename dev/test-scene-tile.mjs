// The Scenes tab's map tiles (scripts/scene/scene-tile-core.mjs): what a tile offers, the rows of the inline variant list,
// and the wiring (module entry, lang keys, the click that views, the window's shared entry names).
// Run from the module folder: node dev/test-scene-tile.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { tileState, variantRows } from "../scripts/scene/scene-tile-core.mjs";
import { arrowTarget } from "../scripts/scene/tile-list.mjs";
import { placePreview } from "../scripts/readiness/hover-preview.mjs";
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

// three thumbnails in a row, a group of two under the first row, the second row, then two add buttons side by side
const box = (left, top, w = 80, h = 70) => ({ left, top, right: left + w, bottom: top + h });
const rects = [box(0, 0), box(85, 0), box(170, 0), box(4, 76), box(89, 76), box(0, 152), box(0, 228, 126, 24), box(130, 228, 126, 24)];
const RIGHT = [1, 0], LEFT = [-1, 0], DOWN = [0, 1], UP = [0, -1];
test("arrows: left / right in reading order, up / down to the nearest column of the next row, still at the edges", () => {
  assert.equal(arrowTarget(rects, 0, RIGHT), 1);
  assert.equal(arrowTarget(rects, 2, RIGHT), 3);
  assert.equal(arrowTarget(rects, 3, LEFT), 2);
  assert.equal(arrowTarget(rects, 0, LEFT), 0);
  assert.equal(arrowTarget(rects, 7, RIGHT), 7);
  assert.equal(arrowTarget(rects, 1, DOWN), 4);
  assert.equal(arrowTarget(rects, 2, DOWN), 4);
  assert.equal(arrowTarget(rects, 5, UP), 3);
  assert.equal(arrowTarget(rects, 5, DOWN), 6);
  assert.equal(arrowTarget(rects, 7, UP), 5);
  assert.equal(arrowTarget(rects, 1, UP), 1);
  assert.equal(arrowTarget(rects, 6, DOWN), 6);
});
test("the large preview: beside the sidebar, on screen for a thumbnail at its top or bottom", () => {
  const view = { w: 1600, h: 900 };
  for (const top of [-20, 300, 880]) {
    const p = placePreview({ left: 1280, right: 1600, top, bottom: top + 50 }, { w: 2048, h: 1152 }, view, { max: 680, chrome: 48 });
    assert.ok(p.x + p.w + 12 <= 1280 && p.x >= 0 && p.y >= 0 && p.y + p.h + 48 <= view.h, JSON.stringify(p));
    assert.equal(p.w, 680);
  }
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
test("wiring: one drawing for the three lists, the preview on hover and keyboard focus", () => {
  const src = read("scripts/scene/scene-tile.mjs");
  assert.equal(src.match(/drawList\(/g).length, 1);
  assert.match(src, /createHoverPreview\(root, \{ selector: "\.aiimg-tile-thumb", around: besideSidebar, focus: true/);
  assert.match(src, /items: \[map, \.\.\.pictures\]/);
  for (const lang of ["en", "pl"]) assert.ok(JSON.parse(read(`lang/${lang}.json`))["AIIMG.Theatre.Variants"], lang);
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
