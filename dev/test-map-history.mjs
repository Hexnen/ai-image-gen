// The map's version history (scripts/maphistory/): the timeline rules (withShown, settled, frames, jumpPlan, alignTiles), the
// sketch as version 0 (layoutToSpec round trip through sketch-layout's own builders and reader), the AI tile list, and the
// flows' use of them. The jumps inside the flatten / sketch / upscale / variants chain: dev/test-flatten-chain.mjs.
// Run from the module folder: node dev/test-map-history.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import * as H from "../scripts/maphistory/map-history-core.mjs";
import * as C from "../scripts/flatten/flatten-core.mjs";
import { MODULE_ID } from "../scripts/constants.mjs";
import { specToData, readLayout } from "../scripts/sketch/sketch-layout.mjs";

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
let n = 0;
const id = () => `x${++n}`;

test("withShown: the first change records the original too; a picture shown again is the same entry", () => {
  let r = H.withShown(null, { path: "b.webp", from: "a.webp", at: 1000, id });
  assert.deepEqual(r.items.map((e) => [e.kind, e.path]), [["original", "a.webp"], ["hand", "b.webp"]]);
  assert.ok(r.items.every((e) => e.pending));
  r = H.withShown(r, { path: "a.webp", from: "b.webp", at: 2000, id });
  assert.equal(r.items.length, 2);
  assert.equal(H.entryOf(r, "a.webp").seen, 2000);
  assert.equal(H.withShown(r, { path: "" }), r, "no picture: nothing recorded");
});

test("withShown: the flatten state; the first change being a flattening leaves the original unflattened", () => {
  const F = C.nextRecord(null, { original: "a.webp", result: "f1.webp", tiles: ["t1"] });
  let r = H.withShown(null, { path: "f1.webp", from: "a.webp", flat: F, at: 1, id });
  assert.equal(H.entryOf(r, "a.webp").fr, ""); assert.equal(H.entryOf(r, "f1.webp").fr, "f1.webp");
  assert.deepEqual(H.flatOf(r, "f1.webp").tiles, ["t1"]);
  assert.ok(Array.isArray(r.flats), "flats is a list (Foundry expands dots in object keys)");
  // the history began after one flattening and the GM flattens again: the picture before is under the first record (kept? no)
  const F2 = C.nextRecord(F, { original: "a.webp", result: "f2.webp", tiles: ["t2"] });
  r = H.withShown(null, { path: "f2.webp", from: "f1.webp", flat: F2, at: 1, id });
  assert.equal(H.entryOf(r, "f1.webp").fr, H.FR_UNKNOWN, "the record before the second flattening is not known");
  const plan = H.jumpPlan(r, H.entryOf(r, "f1.webp"), { current: "f2.webp", flat: F2 });
  assert.equal(plan.refuse, "unknown");
  // a picture set by hand while flattened: the record as it is
  r = H.withShown(null, { path: "h.webp", from: "f1.webp", flat: F, at: 1, id });
  assert.equal(H.entryOf(r, "f1.webp").fr, "f1.webp"); assert.equal(H.entryOf(r, "h.webp").fr, "f1.webp");
});

test("settled: kinds from the tools' records, frames, the flatten state of the picture on show", () => {
  const F = C.nextRecord(null, { original: "a.webp", result: "f.webp", tiles: ["t1"] });
  let r = H.withShown(null, { path: "f.webp", from: "a.webp", flat: F, at: 10, id });
  r = H.withShown(r, { path: "u.webp", from: "f.webp", flat: F, at: 20, id });
  r = H.withShown(r, { path: "p.webp", from: "u.webp", flat: F, at: 30, id });
  r = H.withShown(r, { path: "x.webp", from: "p.webp", flat: F, at: 40, id });
  const chain = { flat: F, sketch: { painted: "p.webp", previous: "u.webp", raw: "raw.png" }, upscale: { applied: true, result: "u.webp", original: "f.webp", opts: { scale: 2 } }, vrec: null };
  r = H.settled(r, { current: "x.webp", ...chain });
  const e = (p) => H.entryOf(r, p);
  assert.deepEqual(["a", "f", "u", "p", "x"].map((k) => e(`${k}.webp`).kind), ["original", "flatten", "upscale", "sketch", "hand"]);
  assert.equal(e("u.webp").held, "f.webp"); assert.equal(e("p.webp").held, ""); assert.deepEqual(e("u.webp").info, { x: 2 });
  assert.deepEqual(e("p.webp").deps, ["u.webp", "raw.png"]); assert.deepEqual(e("f.webp").info, { t: 1, n: 1 });
  assert.equal(e("f.webp").group, e("a.webp").group); assert.equal(e("u.webp").group, e("a.webp").group);
  assert.notEqual(e("p.webp").group, e("a.webp").group); assert.equal(e("x.webp").group, e("x.webp").id);
  assert.ok(r.items.every((x) => !x.pending));
  assert.equal(H.settled(r, { current: "x.webp", ...chain }), r, "nothing to change: the same object (no write)");
  // the flattening restored with x on show (keep): x is shown without one now
  r = H.settled(r, { current: "x.webp", ...chain, flat: null });
  assert.equal(e("x.webp").fr, "");
  // a tool that set its picture before its record (sketch, upscale Use): first taken for one set by hand, corrected later
  let q = H.withShown(null, { path: "p2.webp", from: "a.webp", at: 1, id });
  q = H.settled(q, { current: "p2.webp" });
  assert.equal(H.entryOf(q, "p2.webp").kind, "hand");
  q = H.settled(q, { current: "p2.webp", sketch: { painted: "p2.webp", previous: "a.webp" } });
  assert.equal(H.entryOf(q, "p2.webp").kind, "sketch");
});

test("settled: a variant is named by its list entry; a variant's frame is the picture it was made from", () => {
  let r = H.withShown(null, { path: "n.webp", from: "a.webp", at: 1, id });
  r = H.withShown(r, { path: "h.webp", from: "n.webp", at: 2, id });
  r = H.withShown(r, { path: "w.webp", from: "h.webp", at: 3, id });   // shown later from the list while h was on show
  const vrec = { base: "a.webp", baseFlat: "", items: [{ id: "1", preset: "night", path: "n.webp", from: "a.webp", label: "moon", flat: "" }, { id: "2", preset: "winter", path: "w.webp", from: "a.webp", label: "", flat: "" }] };
  r = H.settled(r, { current: "w.webp", vrec });
  const e = (p) => H.entryOf(r, p);
  assert.equal(e("n.webp").kind, "variant"); assert.equal(e("n.webp").note, "moon"); assert.deepEqual(e("n.webp").info, { p: "night" });
  assert.equal(e("w.webp").group, e("a.webp").group, "the frame of the picture it was made from, not of the one on show before");
  assert.notEqual(e("h.webp").group, e("a.webp").group);
});

test("jumpPlan + alignTiles: the record to put back, the tiles to hide / show, depth only within a frame", () => {
  const F = C.nextRecord(null, { original: "a.webp", result: "f.webp", tiles: ["t1", "t2"] });
  let r = H.withShown(null, { path: "f.webp", from: "a.webp", flat: F, at: 1, id });
  r = H.withShown(r, { path: "h.webp", from: "f.webp", flat: F, at: 2, id });
  r = H.settled(r, { current: "h.webp", flat: F });
  const toA = H.jumpPlan(r, H.entryOf(r, "a.webp"), { current: "f.webp", flat: F });
  assert.deepEqual([toA.flat, toA.flatChanged, toA.carry], [null, true, true]);
  assert.equal(H.jumpPlan(r, H.entryOf(r, "a.webp"), { current: "h.webp", flat: F }).carry, false, "a picture set by hand has its own frame");
  assert.deepEqual(H.jumpPlan(r, H.entryOf(r, "f.webp"), { current: "f.webp", flat: F }), { same: true });
  const toF = H.jumpPlan(r, H.entryOf(r, "f.webp"), { current: "a.webp", flat: null });
  assert.deepEqual(toF.flat.tiles, ["t1", "t2"]); assert.equal(toF.flatChanged, true);
  assert.equal(H.jumpPlan(r, { kind: "layout", path: "" }, {}).refuse, "layout");
  const flag = (lv) => ({ [MODULE_ID]: { [C.FLAT_FLAG]: { level: lv, hidden: false, locked: false } } });
  const docs = [{ id: "t1", flags: flag("L") }, { id: "t2", flags: {} }, { id: "t3", flags: flag("L") }, { id: "t4", flags: flag("other") }];
  const { show, hide } = H.alignTiles(docs, "L", toF.flat);
  assert.deepEqual(show.map((d) => d.id), ["t3"]); assert.deepEqual(hide.map((d) => d.id), ["t2"]);
  const none = H.alignTiles(docs, "L", null);
  assert.deepEqual(none.show.map((d) => d.id), ["t1", "t3"]); assert.deepEqual(none.hide, []);
});

test("sketch version 0: layoutToSpec in squares, rebuilt by sketch-layout's own builders, reads back the same layout", () => {
  const grid = { size: 100, distance: 5, units: "ft", type: 1 };
  const scene = { dimensions: { sceneX: 200, sceneY: 100, sceneWidth: 1000, sceneHeight: 800, size: 100, distance: 5 }, grid };
  const spec0 = {
    walls: [{ a: [0, 0], b: [5, 0], kind: "wall" }, { a: [5, 0], b: [5, 4], kind: "door" }, { a: [0, 4], b: [5, 4], kind: "window" }, { a: [1, 1], b: [2, 1], kind: "bars" }],
    lights: [{ x: 2.5, y: 2, bright: 2, dim: 4, color: "#ffaa00" }],
    objects: [{ label: "table", shape: "rect", x: 1, y: 1, w: 2, h: 1, block: "low" }, { label: "rug", shape: "ellipse", x: 3, y: 2, w: 1.5, h: 1, layer: "floor" },
      { label: "altar", shape: "polygon", points: [[6, 1], [8, 1], [7, 3]] }],
    rooms: [{ label: "hall", shape: "rect", x: 0, y: 0, w: 5, h: 4 }]
  };
  const frame = { rect: { x: 200, y: 100, w: 1000, h: 800 }, grid };
  const data = specToData(frame, spec0, { units: "squares" });
  const asDocs = (list) => list.map((d, i) => ({ _id: `d${i}`, ...d }));
  const layout = readLayout({ ...scene, walls: asDocs(data.Wall), lights: asDocs(data.AmbientLight), drawings: asDocs(data.Drawing), tiles: [] });
  const spec = H.layoutToSpec(layout);
  assert.deepEqual(spec.walls, spec0.walls);
  assert.deepEqual(spec.lights, spec0.lights);
  assert.deepEqual(spec.rooms, [{ label: "hall", shape: "rect", x: 0, y: 0, w: 5, h: 4 }]);
  const o = Object.fromEntries(spec.objects.map((x) => [x.label, x]));
  assert.deepEqual([o.table.x, o.table.y, o.table.w, o.table.h, o.table.block], [1, 1, 2, 1, "low"]);
  assert.equal(o.rug.layer, "floor");
  assert.deepEqual(o.altar.points.slice(0, 3), [[6, 1], [8, 1], [7, 3]]);
  // and back again: the same documents
  const again = specToData(frame, spec, { units: "squares" });
  assert.deepEqual(again.Wall, data.Wall); assert.deepEqual(again.AmbientLight, data.AmbientLight);
  assert.equal(again.Drawing.length, data.Drawing.length);
  assert.deepEqual(H.specCounts(spec), { w: 4, l: 1, o: 3, r: 1 });
  assert.deepEqual(H.layoutDocIds(layout).Wall, ["d0", "d1", "d2", "d3"]);
  assert.deepEqual(H.layoutDocIds(layout).Drawing.length, 4);
  const f = H.layoutFile(layout, spec);
  assert.equal(f.kind, "sketch-layout"); assert.ok(JSON.stringify(f).length < 4000, "a small file");
  const r = H.withLayout(null, { id: "s1", layout: "h/s.json", thumb: "h/s.webp", at: 5, info: H.specCounts(spec) });
  assert.equal(r.items[0].kind, "layout"); assert.equal(H.entryOf(r, ""), null, "a layout is not a picture");
});

test("AI tiles: list, state, revert block, kept data", () => {
  let r = H.withTile(null, { id: "e1", tile: "T1", src: "t.webp", rect: { x: 0, y: 0, w: 10, h: 10 }, at: 1, note: "a ".repeat(100) });
  r = H.withTile(r, { id: "e2", tile: "T2", src: "u.webp", at: 2 });
  assert.equal(r.items.length, 2); assert.ok(r.items[0].note.length <= H.NOTE_MAX);
  assert.equal(H.withTile(r, { id: "e3", tile: "T2", src: "u2.webp", at: 3 }).items.length, 2, "one entry per tile document");
  const flat = { flags: { [MODULE_ID]: { [C.FLAT_FLAG]: { level: "L" } } } };
  assert.equal(H.tileState(r.items[0], { hidden: false }), "shown");
  assert.equal(H.tileState(r.items[0], { hidden: true }), "hidden");
  assert.equal(H.tileState(r.items[0], null), "gone");
  assert.equal(H.tileState({ ...r.items[0], data: {} }, null), "reverted");
  assert.equal(H.revertBlock(r.items[0], flat), "flattened");
  assert.equal(H.revertBlock(r.items[0], { hidden: true }), "");
  const d = H.keptTileData({ _id: "T1", x: 1, flags: { [MODULE_ID]: { aiTile: { key: "k" }, [C.FLAT_FLAG]: { level: "L" } } } });
  assert.equal(d._id, undefined); assert.deepEqual(d.flags[MODULE_ID], { aiTile: { key: "k" } });
});

test("a timeline stays small: only paths and metadata (scene flags go to every client)", () => {
  let r = null;
  for (let i = 0; i < 60; i++) r = H.withShown(r, { path: `ai-image-gen/upscale/scene-x/map-${i}-x2.webp`, from: i ? `ai-image-gen/upscale/scene-x/map-${i - 1}-x2.webp` : "maps/orig.webp", at: i * 1000, id });
  r = H.settled(r, { current: "ai-image-gen/upscale/scene-x/map-59-x2.webp" });
  const bytes = JSON.stringify(r).length;
  assert.ok(bytes < 60 * 400, `60 versions in ${bytes} B`);
  assert.doesNotMatch(JSON.stringify(r), /data:image/);
});

// ---------- the flows use these rules ----------

test("flows: recording, the jump order, the sketch call, the window and the API", () => {
  const entry = read("scripts/maphistory/map-history-entry.mjs");
  assert.match(entry, /Hooks\.on\("preUpdateLevel"/); assert.match(entry, /Hooks\.on\("updateLevel"/); assert.match(entry, /Hooks\.on\("createTile"/);
  assert.match(entry, /const flat = doc\.parent\?\.flags\?\.\[MODULE_ID\]\?\.\[FLATTEN_FLAG\]\?\.\[doc\.id\] \?\? null;/, "the flatten record read before any await");
  assert.doesNotMatch(entry, /^import .*map-history\.mjs/m, "players load only the entry");
  const f = read("scripts/maphistory/map-history.mjs");
  const j = f.slice(f.indexOf("export async function jumpTo"), f.indexOf("export async function historyOf"));
  const order = ["H.jumpPlan(", "H.alignTiles(", "C.FLATTEN_FLAG", "carryMapDepth(", "Uf.setSource(t, v.path)", "updateEmbeddedDocuments(\"Tile\""].map((s) => j.indexOf(s));
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), `jump order: plan, tiles plan, record, depth, picture, tiles (${order})`);
  assert.match(j, /if \(plan\.carry && current\) await/); assert.match(j, /C\.tileFlattenPatch\(d, lid, at\)/); assert.match(j, /C\.tileRestorePatch\(d\)/);
  assert.doesNotMatch(f, /deleteEmbeddedDocuments\("Tile", \[\.\.\.show/, "a jump never deletes tiles");
  const rl = f.slice(f.indexOf("export async function restoreLayout"), f.indexOf("// ---------- AI tiles"));
  assert.ok(rl.indexOf("recordSketch(scene, now") < rl.indexOf("deleteEmbeddedDocuments"), "the current sketch is saved before anything goes");
  assert.match(rl, /Sk\.applySpec\(scene, file\.spec, \{ units: "squares"/);
  const rt = f.slice(f.indexOf("export async function revertTile"), f.indexOf("export async function reshowTile"));
  assert.ok(rt.indexOf("writeTiles(") < rt.indexOf("deleteEmbeddedDocuments"), "the tile's data is kept before it goes");
  const chain = read("scripts/scene/map-chain.mjs");
  assert.match(chain, /heldOf: historyHeldOf\(historyRecordOf\(scene, lid\)\)/);
  assert.match(read("scripts/module.mjs"), /registerMapHistory\(\);/); assert.match(read("scripts/module.mjs"), /attachHistoryApi\(api\);/);
  assert.match(read("scripts/scene/scene-buttons.mjs"), /id: "history"/);
  assert.match(read("templates/map-history.hbs"), /data-action="jump"/);
  // live 2026-12-08: ApplicationV2 handles a data-action "tab" itself (its tab groups): ours never ran
  assert.doesNotMatch(read("templates/map-history.hbs"), /data-action="tab"/, "own tab action, not ApplicationV2's");
  // thumbnails are files, never data URLs in flags
  assert.doesNotMatch(f, /toDataURL|readAsDataURL/);
  for (const l of ["en", "pl"]) {
    const L = JSON.parse(read(`lang/${l}.json`));
    for (const k of ["Title", "TitleOf", "Button", "TabMap", "TabTiles", "Show", "OnShow", "RestoreSketch", "RestoreSketchAsk", "TileRevert", "TileReshow", "Err.unknown", "Hint", "Counts"]) assert.ok(L[`AIIMG.MapHistory.${k}`], `${l} ${k}`);
    for (const k of H.KINDS) assert.ok(L[`AIIMG.MapHistory.Kind.${k}`], `${l} kind ${k}`);
    for (const s of ["shown", "hidden", "reverted", "gone", "flat"]) assert.ok(L[`AIIMG.MapHistory.TileState.${s}`], `${l} state ${s}`);
  }
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
