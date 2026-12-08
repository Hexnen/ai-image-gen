// Flatten (scripts/flatten/): which tiles are baked, picture size and chunks, the picture matrix (old pixel grid kept under any
// level placement), tile hide / restore patches, the level record, file names, and the wiring (toolbar, lang keys, renderRegion's
// default leaving flattened tiles out). Run from the module folder: node dev/test-flatten.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "../scripts/flatten/flatten-core.mjs";
import { MODULE_ID } from "../scripts/constants.mjs";

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

const tile = (o = {}) => ({ _id: o._id ?? "t1", x: 500, y: 500, width: 200, height: 100, rotation: 0, elevation: 0, alpha: 1, hidden: false, locked: false,
  texture: { src: "maps/crate.webp", anchorX: 0.5, anchorY: 0.5, ...(o.texture ?? {}) }, occlusion: { modes: [] }, levels: [], flags: {}, ...o, texture: { src: "maps/crate.webp", anchorX: 0.5, anchorY: 0.5, ...(o.texture ?? {}) } });
const ctx = { levelId: "L1", bottom: 0, top: 20, mapRect: { x: 0, y: 0, w: 4000, h: 3000 } };

test("verdict: a plain floor tile is baked", () => assert.equal(C.tileVerdict(tile(), ctx), "bake"));
test("verdict: overhead / raised / hidden / occluding / video / invisible / no picture stay tiles", () => {
  assert.equal(C.tileVerdict(tile({ elevation: 20 }), ctx), "overhead");
  assert.equal(C.tileVerdict(tile({ elevation: 25 }), ctx), "overhead");
  assert.equal(C.tileVerdict(tile({ elevation: 5 }), ctx), "raised");
  assert.equal(C.tileVerdict(tile({ hidden: true }), ctx), "hidden");
  assert.equal(C.tileVerdict(tile({ occlusion: { modes: new Set([1]) } }), ctx), "occluding");
  assert.equal(C.tileVerdict(tile({ occlusion: { modes: [0] } }), ctx), "bake");
  assert.equal(C.tileVerdict(tile({ texture: { src: "fx/fire.webm" } }), ctx), "video");
  assert.equal(C.tileVerdict(tile({ texture: { src: "fx/fire.mp4?x=1" } }), ctx), "video");
  assert.equal(C.tileVerdict(tile({ alpha: 0 }), ctx), "invisible");
  assert.equal(C.tileVerdict(tile({ texture: { src: "" } }), ctx), "noPicture");
});
test("verdict: level, flattened, outside the picture", () => {
  assert.equal(C.tileVerdict(tile({ levels: ["L2"] }), ctx), "otherLevel");
  assert.equal(C.tileVerdict(tile({ levels: new Set(["L1", "L2"]) }), ctx), "bake");
  assert.equal(C.tileVerdict(tile({ flags: { [MODULE_ID]: { [C.FLAT_FLAG]: { level: "L1" } } } }), ctx), "flat");
  assert.equal(C.tileVerdict(tile({ x: 3950 }), ctx), "outside");
  assert.equal(C.tileVerdict(tile({ x: 3950 }), { ...ctx, mapRect: null }), "bake");
});
test("verdict: no top = no overhead; a tile at a higher level's bottom is its floor", () => {
  assert.equal(C.tileVerdict(tile({ elevation: 1000 }), { ...ctx, top: null }), "raised");
  assert.equal(C.tileVerdict(tile({ elevation: 10 }), { ...ctx, bottom: 10, top: 20 }), "bake");
});
test("tileRect: rotation about the anchor", () => {
  const r = C.tileRect(tile({ rotation: 90 }));
  near(r.x, 450); near(r.y, 400); near(r.w, 100); near(r.h, 200);
  const a = C.tileRect(tile({ texture: { anchorX: 0, anchorY: 0 } }));
  assert.deepEqual(a, { x: 500, y: 500, w: 200, h: 100 });
});
test("sortTiles: counts in KEEP_REASONS order", () => {
  const { bake, keep } = C.sortTiles([tile(), tile({ _id: "b", hidden: true }), tile({ _id: "c", elevation: 30 }), tile({ _id: "d", elevation: 30 })], ctx);
  assert.deepEqual(bake.map((d) => d._id), ["t1"]);
  assert.deepEqual(Object.entries(keep), [["overhead", 2], ["hidden", 1]]);
});
test("outputSize: the old size; shrunk only over WebP / pixel caps", () => {
  assert.deepEqual(C.outputSize(4096, 3072), { w: 4096, h: 3072, k: 1, shrunk: false });
  const s = C.outputSize(20000, 10000);
  assert.ok(s.w <= C.WEBP_MAX_EDGE && s.shrunk && Math.abs(s.w / s.h - 2) < 0.01);
  const p = C.outputSize(16000, 16000);
  assert.ok(p.w * p.h <= C.MAX_OUT_PIXELS && p.shrunk);
});
test("chunkGrid covers every pixel once", () => {
  const g = C.chunkGrid(10000, 5000, 4096);
  assert.equal(g.length, 6);
  assert.equal(g.reduce((s, q) => s + q.w * q.h, 0), 10000 * 5000);
  assert.ok(g.every((q) => q.w <= 4096 && q.h <= 4096));
  assert.deepEqual(C.chunkGrid(100, 50, 4096), [{ x: 0, y: 0, w: 100, h: 50 }]);
});
test("pictureMatrix: a fill-placed picture maps the scene rect onto its own pixels", () => {
  // picture 2048x1024 (orig), shown over scene rect x 250..4250, y 250..2250 (anchor 0.5: position = centre, scale 4000/2048)
  const ow = 2048, oh = 1024, sx = 4000 / ow, sy = 2000 / oh;
  const L = { a: sx, b: 0, c: 0, d: sy, tx: 2250, ty: 1250 };
  const M = C.pictureMatrix(L, { x: 0.5, y: 0.5 }, ow, oh, 2048, 1024);
  assert.deepEqual(C.apply(M, 250, 250).map((v) => Math.round(v * 1e6) / 1e6), [0, 0]);
  assert.deepEqual(C.apply(M, 4250, 2250).map((v) => Math.round(v * 1e6) / 1e6), [2048, 1024]);
  const r = C.pictureRect(M, 2048, 1024);
  near(r.x, 250); near(r.y, 250); near(r.w, 4000); near(r.h, 2000);
  // a chunk starting at (1024, 512) sees that pixel at its origin
  const q = C.chunkMatrix(M, 1024, 512), [cx, cy] = C.apply(q, 2250, 1250);
  near(cx, 0); near(cy, 0);
});
test("pictureMatrix: a turned, offset picture keeps its grid (inverse of the mesh transform)", () => {
  const ow = 1000, oh = 500, rot = Math.PI / 6, k = 1.5, cs = Math.cos(rot) * k, sn = Math.sin(rot) * k;
  const L = { a: cs, b: sn, c: -sn, d: cs, tx: 1234, ty: 987 };
  const M = C.pictureMatrix(L, { x: 0.5, y: 0.5 }, ow, oh, 2000, 1000);   // a 2x denser file
  // texture point (u, v) lies at local (u - 500, v - 250) -> scene L * local; it must come out at (2u, 2v)
  for (const [u, v] of [[0, 0], [1000, 500], [300, 100]]) {
    const lx = u - 500, ly = v - 250;
    const [x, y] = C.apply(L, lx, ly);
    const [ox, oy] = C.apply(M, x, y);
    near(ox, 2 * u, 1e-6); near(oy, 2 * v, 1e-6);
  }
});
test("tileMatrix: a turned tile's own rect fills the test image (corners and centre)", () => {
  const d = tile({ rotation: 30, x: 700, y: 400, width: 300, height: 150 });
  const { M, w, h } = C.tileMatrix(d, 96);
  assert.deepEqual([w, h], [96, 48]);
  const r = (30 * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  const at = (lx, ly) => C.apply(M, 700 + lx * c - ly * s, 400 + lx * s + ly * c);
  const [x0, y0] = at(-150, -75), [x1, y1] = at(150, 75), [xm, ym] = at(0, 0);
  near(x0, 0); near(y0, 0); near(x1, 96); near(y1, 48); near(xm, 48); near(ym, 24);
  // anchor at the top-left corner: (x, y) is that corner
  const e = C.tileMatrix(tile({ x: 100, y: 50, width: 200, height: 200, texture: { anchorX: 0, anchorY: 0 } }), 50);
  near(C.apply(e.M, 100, 50)[0], 0); near(C.apply(e.M, 300, 250)[1], 50);
});
test("anyAlpha: a covering pixel over the threshold", () => {
  const px = new Uint8ClampedArray(16);
  assert.equal(C.anyAlpha(px), false);
  px[7] = C.LAYER_TEST_ALPHA; assert.equal(C.anyAlpha(px), false);
  px[11] = 200; assert.equal(C.anyAlpha(px), true);
});
test("tile patches:hide + lock remembered, restore gives them back and drops the flag", () => {
  const d = tile({ hidden: false, locked: true });
  const p = C.tileFlattenPatch(d, "L1", 123);
  assert.deepEqual(p, { _id: "t1", hidden: true, locked: true, [`flags.${MODULE_ID}.${C.FLAT_FLAG}`]: { level: "L1", hidden: false, locked: true, at: 123 } });
  const flat = { ...d, hidden: true, locked: true, flags: { [MODULE_ID]: { [C.FLAT_FLAG]: p[`flags.${MODULE_ID}.${C.FLAT_FLAG}`] } } };
  assert.deepEqual(C.tileRestorePatch(flat), { _id: "t1", hidden: false, locked: true, [`flags.${MODULE_ID}.-=${C.FLAT_FLAG}`]: null });
  assert.deepEqual(C.flatTilesOf([flat, d, { ...flat, _id: "x", flags: { [MODULE_ID]: { [C.FLAT_FLAG]: { level: "L2" } } } }], "L1").map((t) => t._id), ["t1"]);
});
test("nextRecord: the first original stays, tiles add up, n counts", () => {
  const a = C.nextRecord(null, { original: "maps/a.webp", result: "f/a-flat-1.webp", tiles: ["t1", "t2"], w: 10, h: 5, at: 1, by: "u" });
  assert.deepEqual(a, { original: "maps/a.webp", result: "f/a-flat-1.webp", results: ["f/a-flat-1.webp"], tiles: ["t1", "t2"], w: 10, h: 5, at: 1, by: "u", n: 1 });
  const b = C.nextRecord(a, { original: "f/a-flat-1.webp", result: "f/a-flat-2.webp", tiles: ["t2", "t3"], w: 10, h: 5, at: 2, by: "u" });
  assert.equal(b.original, "maps/a.webp");
  assert.deepEqual(b.tiles, ["t1", "t2", "t3"]);
  assert.equal(b.n, 2);
  assert.deepEqual(b.results, ["f/a-flat-1.webp", "f/a-flat-2.webp"], "every flattened file of the lineage");
  // a record from before `results`
  assert.deepEqual(C.resultsOf({ result: "r1" }), ["r1"]);
  assert.deepEqual(C.nextRecord({ original: "o", result: "r1", tiles: [], n: 1 }, { original: "r1", result: "r2" }).results, ["r1", "r2"]);
  assert.equal(C.nextRecord(null, { original: null, result: "r", tiles: [] }).original, null);
  assert.equal(C.recordOf({ flags: { [MODULE_ID]: { [C.FLATTEN_FLAG]: { L1: a } } } }, "L1"), a);
  assert.equal(C.recordOf({ flags: {} }, "L1"), null);
});
test("flatName: no folders / extension, no flat-on-flat", () => {
  assert.equal(C.flatName("worlds/x/maps/The Warehouse.webp?v=2"), "The Warehouse-flat");
  assert.equal(C.flatName("ai-image-gen/flatten/s/warehouse-flat-lk3abc.webp"), "warehouse-flat");
  assert.equal(C.flatName("", "scene"), "scene-flat");
});

// ---------------------------------------------------------------- wiring
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
test("module.mjs: the entry is registered and the toolbar has the button", () => {
  const m = read("scripts/module.mjs");
  assert.match(m, /import \{ registerFlatten \} from "\.\/flatten\/flatten-entry\.mjs"/);
  assert.match(m, /registerFlatten\(\);/);
  assert.match(m, /add\("flatten", "AIIMG\.Controls\.Flatten"/);
});
test("lang: every AIIMG.Flatten / Controls.Flatten key used is in en and pl", () => {
  const en = JSON.parse(read("lang/en.json")), pl = JSON.parse(read("lang/pl.json"));
  const src = ["scripts/flatten/flatten-app.mjs", "scripts/module.mjs"].map(read).join("\n");
  const used = new Set([...src.matchAll(/"(AIIMG\.(?:Flatten|Controls\.Flatten)[A-Za-z.]*)"/g)].map((m) => m[1]).filter((k) => !k.endsWith(".")));
  for (const r of C.KEEP_REASONS) used.add(`AIIMG.Flatten.Why.${r}`);
  for (const s of ["draw", "save", "apply"]) used.add(`AIIMG.Flatten.S.${s}`);
  for (const e of ["gm", "notViewed", "noLevel", "video", "noTiles", "notFlat"]) used.add(`AIIMG.Flatten.Err.${e}`);
  assert.ok(used.size > 20);
  for (const k of used) { assert.ok(k in en, `en: ${k}`); assert.ok(k in pl, `pl: ${k}`); }
});
test("tile-image: renderRegion's default capture leaves flattened tiles out (render and compose)", () => {
  const t = read("scripts/tile/tile-image.mjs");
  assert.match(t, /const pick = include \?\? \(\(k\) => !k\.flat && captureInclude\(k\)\)/);
  assert.match(t, /flat: !!t\.document\.flags\?\.\[MODULE_ID\]\?\.\[FLAT_FLAG\]/);
  assert.match(t, /!t\.flags\?\.\[MODULE_ID\]\?\.\[FLAT_FLAG\]\)/);
  assert.match(t, /export function renderRegion\(region, w, h\) \{\s+const sx[^\n]+\n\s+return renderPrimary\(/);
});
test("flow: record before picture before tiles; depth carried before the picture is set", () => {
  const f = read("scripts/flatten/flatten-flow.mjs");
  const run = f.slice(f.indexOf("export async function runFlatten"), f.indexOf("export async function restoreFlatten"));
  const i = (s) => { const k = run.indexOf(s); assert.ok(k >= 0, s); return k; };
  assert.ok(i("scene.update({ [`flags.") < i('carry({ scene, levelId, from: src, to: path, kind: "flatten" })'));
  assert.ok(i('kind: "flatten" })') < i('level.update({ "background.src": path })'));
  assert.ok(i('level.update({ "background.src": path })') < i('updateEmbeddedDocuments("Tile"'));
  assert.ok(!/deleteEmbeddedDocuments|\.delete\(/.test(f), "flatten never deletes");
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
