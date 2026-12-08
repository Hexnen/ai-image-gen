// 2026-12-08 "Mapa ze szkicu": central perspective paint mode (scripts/sketch/sketch-persp.mjs + the perspective schematic in
// sketch-render.mjs), heights and the paint view on the documents (sketch-layout.mjs: one source of truth, hand edits in
// sketch-config.mjs, the agent's set_heights / set_paint_mode in agent/tools.mjs), the drift measurement v2 (sketch-frame.mjs:
// shift AND scale, robust, "not measured" reported) and the file-name slug (save-image.mjs). No Foundry, no network, no paid
// calls. Run from the module folder: node dev/test-sketch-persp.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true }, i18n: { localize: (k) => k, format: (k) => k } };

const Ly = await import("../scripts/sketch/sketch-layout.mjs");
const Ps = await import("../scripts/sketch/sketch-persp.mjs");
const Fr = await import("../scripts/sketch/sketch-frame.mjs");
const Rn = await import("../scripts/sketch/sketch-render.mjs");
const T = await import("../scripts/sketch/agent/tools.mjs");
const Cf = await import("../scripts/sketch/sketch-config.mjs");
const { fakeScene } = await import("./fixtures/fake-scene.mjs");
const { slug, slugWith, SLUG_MAX } = await import("../scripts/save-image.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b, eps = 1e-6, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const MOD = "moinens-ai-gen";

/** A 20 x 14 squares room (100 px squares) with a door, a window, a table, a wardrobe, a rug and a tree; heights optional. */
function room({ view, wallHeight, tableHeight } = {}) {
  const { scene, adapter } = fakeScene({ w: 20, h: 14 });
  const P = (x, y) => [100 + x * 100, 100 + y * 100];
  let nw = 0;
  const W = (a, b, kind = "wall", height) => ({ _id: `w${nw++}`, ...Ly.wallData({ a: P(...a), b: P(...b), kind, height }) });
  scene.walls.push(W([2, 2], [18, 2], "wall", wallHeight), W([18, 2], [18, 12]), W([18, 12], [2, 12]), W([2, 12], [2, 7]), W([2, 7], [2, 6], "door"), W([2, 6], [2, 2]), W([8, 2], [10, 2], "window"));
  let nd = 0;
  const D = (o) => ({ _id: `d${nd++}`, ...Ly.placeholderData({ ...o, x: P(o.x, o.y)[0], y: P(o.x, o.y)[1], w: o.w * 100, h: o.h * 100 }) });
  scene.drawings.push(D({ label: "table", x: 9, y: 6, w: 2, h: 1, height: tableHeight }), D({ label: "wardrobe", x: 16.8, y: 4, w: 1, h: 2 }), D({ label: "rug", x: 5, y: 8, w: 3, h: 2, layer: "floor" }), D({ label: "oak tree", shape: "ellipse", x: 13, y: 9, w: 2, h: 2 }));
  if (view) scene.flags = { [MOD]: { [Ly.VIEW_FLAG]: view } };
  return { scene, adapter };
}
const frameOf = (layout) => Fr.planFrame({ rect: layout.rect, outW: 1000, outH: 700 });

// ---------- heights and the view on the documents ----------

await test("heights: defaults by kind (walls 2, fences 0.6, bars 1.2, gap 0; solid / low / none, rugs flat, trees and mechs tall, overhead, floor 0)", () => {
  assert.equal(Ps.wallHeight({ kind: "wall" }), 2);
  assert.equal(Ps.wallHeight({ kind: "door" }), 2);
  assert.equal(Ps.wallHeight({ kind: "low" }), 0.6);
  assert.equal(Ps.wallHeight({ kind: "bars" }), 1.2);
  assert.equal(Ps.wallHeight({ kind: "gap" }), 0);
  const h = (label, o = {}) => Ps.objectHeight({ label, layer: "object", block: Ly.defaultBlock(label), ...o });
  assert.equal(h("wardrobe"), Ps.OBJECT_HEIGHTS.solid);
  assert.equal(h("table"), Ps.OBJECT_HEIGHTS.low);
  assert.equal(h("chair"), Ps.OBJECT_HEIGHTS.none);
  assert.equal(h("rug"), Ps.OBJECT_HEIGHTS.flat);
  assert.equal(h("old oak tree"), Ps.OBJECT_HEIGHTS.tall);
  assert.equal(h("mech under repair"), Ps.OBJECT_HEIGHTS.tall);
  assert.equal(h("gantry crane", { layer: "overhead" }), Ps.OBJECT_HEIGHTS.overhead);
  assert.equal(h("road", { layer: "floor" }), 0);
  assert.equal(h("table", { height: 0.9 }), 0.9, "an own height wins");
  assert.ok(Ps.topOnly({ label: "apple tree" }) && Ps.topOnly({ label: "beam", layer: "overhead" }) && !Ps.topOnly({ label: "table" }));
});

await test("documents: a wall's / placeholder's own height and the scene's paint view are read by readLayout (flags, cleaned up)", () => {
  const { scene } = room({ view: { mode: "perspective", strength: 0.5, cx: 2, cy: "0.4" }, wallHeight: 3.5, tableHeight: 0.8 });
  const L = Ly.readLayout(scene);
  assert.equal(L.walls[0].height, 3.5);
  assert.equal(L.walls[1].height, undefined, "no own height = none in the model");
  assert.equal(L.objects.find((o) => o.label === "table").height, 0.8);
  assert.deepEqual(L.view, { mode: "perspective", strength: Ly.STRENGTH_RANGE[1], cx: 1, cy: 0.4 });
  assert.deepEqual(Ly.readLayout(fakeScene().scene).view, { mode: "flat", ...Ly.PERSPECTIVE_DEFAULTS });
  assert.equal(Ly.explicitHeight(null), null);
  assert.equal(Ly.explicitHeight(""), null);
  assert.equal(Ly.explicitHeight(-1), null);
  assert.equal(Ly.explicitHeight(99), Ly.HEIGHT_MAX);
  // a gate keeps its kind flag next to its height
  const g = Ly.wallData({ a: [0, 0], b: [200, 0], kind: "gate", height: 3 });
  assert.deepEqual(g.flags[MOD][Ly.WALL_FLAG], { kind: "gate", height: 3 });
  assert.equal(Ly.wallKind(g), "gate");
});

await test("hand edit: the GM's Sketch height field (flag path of the document) reaches the next schematic; clearing it goes back to the default", () => {
  const { scene } = room({ view: { mode: "perspective" } });
  const table = scene.drawings.find((d) => d.text === "table");
  const path = Cf.heightPath(table, "Drawing");
  assert.equal(path, `flags.${MOD}.${Ly.OBJECT_FLAG}.height`);
  assert.equal(Cf.heightPath({ text: "", flags: {} }, "Drawing"), "", "a GM's own note drawing has no field");
  assert.equal(Cf.heightPath({}, "Wall"), `flags.${MOD}.${Ly.WALL_FLAG}.height`);
  assert.match(Cf.heightField(table, "Drawing"), new RegExp(`name="${path.replace(/\./g, "\\.")}"`));
  const topOf = () => { const L = Ly.readLayout(scene); const r = Rn.schematicOps(L, frameOf(L)); return r.ops.find((o) => o.op === "shape" && o.id === table._id); };
  const before = topOf();
  // what the sheet's own submit does: the named input's value saved at its flag path
  table.flags[MOD][Ly.OBJECT_FLAG].height = 3;
  const after = topOf();
  assert.equal(after.z, 3);
  assert.ok(Math.abs(after.points[0][0] - before.points[0][0]) > 1, "a taller table leans farther");
  assert.equal(Cf.heightOf(table, "Drawing"), 3);
  table.flags[MOD][Ly.OBJECT_FLAG].height = null;
  assert.equal(topOf().z, Ps.OBJECT_HEIGHTS.low);
  assert.match(src("scripts/sketch/sketch-entry.mjs"), /installHeightFields\(\)/);
  for (const h of ["renderWallConfig", "renderDrawingConfig", "renderTileConfig"]) assert.match(src("scripts/sketch/sketch-config.mjs"), new RegExp(h));
});

// ---------- the perspective schematic ----------

await test("perspective: footprints stay put, tops lean outward with height and distance, faces only toward the centre", () => {
  const { scene } = room({ view: { mode: "perspective", strength: 0.1 } });
  const L = Ly.readLayout(scene);
  const cam = Ps.perspCamera(L, L.view);
  near(cam.C[0], 100 + 10 * 100); near(cam.C[1], 100 + 7 * 100);
  // a full wall's top leans by `strength` of its distance
  const [x] = cam.pin(100 + 2 * 100, cam.C[1], Ps.WALL_HEIGHT);
  near(cam.C[0] - x, 800 * 1.1, 1e-6);
  near(cam.proj(...cam.C, 2)[0], cam.C[0], 1e-9, "the centre does not move");
  assert.ok(cam.f(1) > 1 && cam.f(1) < cam.f(2));
  // a box left of the centre shows its right face only
  const faces = Ps.prismFaces([[200, 600], [300, 600], [300, 700], [200, 700]], 1, cam);
  assert.equal(faces.length, 2, "east and south-or-north faces");
  assert.ok(faces.every((f) => f.quad[0][0] === f.a[0] && f.quad[0][1] === f.a[1]), "faces start on the footprint");
  // the schematic: face polys, tops at their height, the drift reference stays flat footprints (+ tops in perspective)
  const r = Rn.schematicOps(L, frameOf(L));
  assert.ok(r.ops.some((o) => o.op === "poly" && o.face), "faces drawn");
  assert.ok(r.ops.some((o) => o.op === "poly" && o.leaf), "the door's leaf in the wall face");
  assert.ok(r.ops.some((o) => o.op === "poly" && o.pane), "the window's pane in the wall face");
  const tree = r.ops.find((o) => o.op === "shape" && o.id === scene.drawings.find((d) => d.text === "oak tree")._id);
  assert.equal(tree.z, Ps.OBJECT_HEIGHTS.tall);
  assert.ok(!r.ops.some((o) => o.op === "poly" && o.face && o.id === tree.id), "a tree is a crown: no sides");
  const flat = Rn.schematicOps(L, frameOf(L), { perspective: { mode: "flat" } });
  assert.ok(!flat.ops.some((o) => o.op === "poly" && o.face), "flat override: no faces");
  // the drift reference (v4) is that same perspective drawing: faces and all
  assert.ok(Rn.schematicOps(L, frameOf(L), Rn.DRIFT_REF).ops.some((o) => o.op === "poly" && o.face), "faces in the drift reference");
});

await test("perspective order: a wall between the camera and a thing covers it; a thing in front of a wall covers the wall's face", () => {
  const { scene } = room({ view: { mode: "perspective" } });
  // a crate outside the east wall (behind it as seen from the centre) and one inside in front of it
  const D = (label, x) => ({ _id: `c${x}`, ...Ly.placeholderData({ label, x, y: 650, w: 60, h: 60 }) });
  scene.drawings.push(D("crate", 1920), D("crate", 1700));
  const L = Ly.readLayout(scene);
  const ops = Rn.schematicOps(L, frameOf(L)).ops;
  const idx = (pred) => ops.findIndex(pred);
  const outside = idx((o) => o.op === "shape" && o.id === "c1920"), inside = idx((o) => o.op === "shape" && o.id === "c1700");
  // the east wall's face piece level with the crates (between them on screen)
  const cy = ops[outside].cy, xIn = ops[inside].cx, xOut = ops[outside].cx;   // footprint centres
  const eastWallFace = idx((o) => o.op === "poly" && o.face && o.kind === "wall" && o.points.every(([x]) => x > xIn) && Math.min(...o.points.map((p) => p[0])) < xOut && Math.min(...o.points.map((p) => p[1])) <= cy && Math.max(...o.points.map((p) => p[1])) >= cy);
  assert.ok(eastWallFace >= 0 && outside >= 0 && inside >= 0);
  assert.ok(outside < eastWallFace, "the crate behind the wall is drawn first (the wall covers it)");
  assert.ok(inside > eastWallFace, "the crate in front of the wall covers its face");
});

await test("ground areas: a lawn around a house never tints its rooms (room floors white over it, rugs inside drawn after), room names do not avoid areas", () => {
  const { scene } = fakeScene({ w: 12, h: 10 });
  const P = (x, y) => [100 + x * 100, 100 + y * 100];
  scene.drawings.push({ _id: "lawn", ...Ly.placeholderData({ label: "lawn", x: 100, y: 100, w: 1200, h: 1000, layer: "floor" }) });
  scene.drawings.push({ _id: "rug", ...Ly.placeholderData({ label: "rug", x: P(4, 4)[0], y: P(4, 4)[1], w: 200, h: 100, layer: "floor" }) });
  scene.drawings.push({ _id: "room", ...Ly.roomData({ label: "hall", x: P(2, 2)[0], y: P(2, 2)[1], w: 600, h: 500 }) });
  const L = Ly.readLayout(scene);
  for (const view of [{ mode: "flat" }, { mode: "perspective" }]) {
    const ops = Rn.schematicOps(L, frameOf(L), { perspective: view }).ops;
    const lawn = ops.findIndex((o) => o.id === "lawn"), fill = ops.findIndex((o) => o.roomFloor), rug = ops.findIndex((o) => o.id === "rug"), grid = ops.findIndex((o) => o.grid);
    assert.ok(lawn < fill && fill < rug && rug < grid, `${view.mode}: ${lawn} ${fill} ${rug} ${grid}`);
    assert.equal(ops[fill].fill, Rn.COLORS.floor);
  }
  // no area outside a room: no room fills at all
  const { scene: s2 } = fakeScene({ w: 12, h: 10 });
  s2.drawings.push({ _id: "room", ...Ly.roomData({ label: "hall", x: 300, y: 300, w: 600, h: 500 }) }, { _id: "rug", ...Ly.placeholderData({ label: "rug", x: 500, y: 500, w: 200, h: 100, layer: "floor" }) });
  const L2 = Ly.readLayout(s2);
  assert.ok(!Rn.schematicOps(L2, frameOf(L2)).ops.some((o) => o.roomFloor));
});

await test("prompt: the template's VIEW rule yields to the perspective note; flat paints get none; the earlier default is legacy", () => {
  assert.match(Rn.SKETCH_PROMPT, /VIEW \(unless the notes at the end ask for CENTRAL PERSPECTIVE\)/);
  assert.ok(Rn.isLegacySketchPrompt(Rn.LEGACY_SKETCH_PROMPTS[0]) && !Rn.isLegacySketchPrompt(Rn.SKETCH_PROMPT));
  assert.equal(Rn.perspectiveText({ mode: "flat" }), "");
  const d = Rn.sketchDescription({ gm: "a hangar", view: { mode: "perspective", cx: 0.5, cy: 0.25 } });
  assert.match(d, /CENTRAL PERSPECTIVE/);
  assert.match(d, /50% across and 25% down/);
  assert.doesNotMatch(Rn.sketchDescription({ gm: "a hangar", view: { mode: "flat" } }), /PERSPECTIVE/);
});

// ---------- the agent's tools ----------

await test("agent: set_paint_mode saves the view on the scene (the window and the painting read it); set_heights sets / clears own heights; edits keep them", async () => {
  const { scene, adapter } = room();
  const pm = await T.runSketchTool("set_paint_mode", { mode: "perspective", strength: 0.15, cx: 0.4 }, { adapter });
  assert.equal(pm.ok, true, pm.modelContent);
  assert.deepEqual(Ly.viewOf(scene), { mode: "perspective", strength: 0.15, cx: 0.4, cy: 0.5 });
  assert.equal((await T.runSketchTool("set_paint_mode", { mode: "sideways" }, { adapter })).ok, false);
  const rs = await T.runSketchTool("read_sketch", {}, { adapter });
  assert.match(rs.modelContent, /paint mode: central perspective, lean 0\.15/);
  const ref = (label) => rs.modelContent.split("\n").find((l) => l.includes(`"${label}"`)).split(" ")[0];
  const wallRef = rs.modelContent.split("\n").find((l) => / wall 2,2 -> 18,2/.test(l)).split(" ")[0];
  const sh = await T.runSketchTool("set_heights", { heights: [{ ref: ref("wardrobe"), height: 2.4 }, { ref: wallRef, height: 3 }, { ref: "nope", height: 1 }] }, { adapter });
  assert.equal(sh.ok, true, sh.modelContent);
  assert.match(sh.modelContent, /"wardrobe" 2\.4 \(default 1\.6\)/);
  assert.match(sh.modelContent, /no wall or object/);
  let L = Ly.readLayout(scene);
  assert.equal(L.objects.find((o) => o.label === "wardrobe").height, 2.4);
  assert.equal(L.walls.find((w) => w.a[0] === 300 && w.a[1] === 300 && w.b[0] === 1900).height, 3);
  assert.match((await T.runSketchTool("read_sketch", {}, { adapter })).modelContent, /"wardrobe" height 2\.4/);
  // an edit (move) keeps the own height
  await T.runSketchTool("edit_elements", { edits: [{ ref: ref("wardrobe"), dx: -1 }, { ref: wallRef, kind: "wall" }] }, { adapter });
  L = Ly.readLayout(scene);
  assert.equal(L.objects.find((o) => o.label === "wardrobe").height, 2.4);
  assert.equal(L.walls.find((w) => w.a[1] === 300 && w.b[1] === 300 && w.b[0] === 1900).height, 3);
  // back to the default
  await T.runSketchTool("set_heights", { heights: [{ ref: ref("wardrobe"), auto: true }] }, { adapter });
  assert.equal(Ly.readLayout(scene).objects.find((o) => o.label === "wardrobe").height, undefined);
  assert.equal((await T.runSketchTool("set_heights", { heights: [{ ref: ref("wardrobe") }] }, { adapter })).ok, false, "no height, no auto");
  assert.ok(T.TOOL_NAMES.includes("set_heights") && T.TOOL_NAMES.includes("set_paint_mode"));
  assert.equal(T.TOOLS_VERSION, 7);
  assert.match(src("scripts/sketch/agent/agent-api.mjs"), /setView: async/);
});

// ---------- terrain (owner 2026-12-08: a motte-and-bailey castle) ----------

/** A 30 x 24 motte and bailey: a ditch round a motte, a tower and a palisade on the motte's top, a ramp up, a bailey palisade and a hall. */
function motte({ view = { mode: "perspective" }, own = {} } = {}) {
  const { scene, adapter } = fakeScene({ w: 30, h: 24 });
  const P = (x, y) => [100 + x * 100, 100 + y * 100];
  let n = 0;
  const D = (o) => ({ _id: o.id ?? `t${n++}`, ...Ly.placeholderData({ ...o, x: P(o.x, o.y)[0], y: P(o.x, o.y)[1], w: o.w * 100, h: o.h * 100 }) });
  const W = (a, b, kind = "wall") => ({ _id: `w${n++}`, ...Ly.wallData({ a: P(...a), b: P(...b), kind }) });
  scene.drawings.push(
    D({ id: "ditch", label: "ditch", shape: "ellipse", x: 2, y: 2, w: 12, h: 12, layer: "floor", ...own.ditch }),
    D({ id: "motte", label: "motte", shape: "ellipse", x: 3.5, y: 3.5, w: 9, h: 9, layer: "floor", ...own.motte }),
    D({ id: "tower", label: "keep tower", x: 6.5, y: 6.5, w: 3, h: 3 }),
    D({ id: "ramp", label: "ramp", x: 8, y: 7.5, w: 9, h: 1.2, layer: "floor" }),
    D({ id: "hall", label: "hall", x: 20, y: 10, w: 5, h: 3 })
  );
  scene.walls.push(W([5.5, 5.5], [10.5, 5.5], "low"), W([16, 4], [28, 4]), W([28, 4], [28, 20]), W([28, 20], [16, 20]), W([16, 20], [16, 4]));
  if (view) scene.flags = { [MOD]: { [Ly.VIEW_FLAG]: view } };
  return { scene, adapter };
}

await test("terrain: elevations by word (motte, ditch), own values win, ramps by word or switch; the flags round-trip through readLayout", () => {
  const e = (label, o = {}) => Ps.elevationOf({ label, layer: "floor", ...o });
  assert.equal(e("motte"), 2.5); assert.equal(e("dry moat"), -1); assert.equal(e("sunken courtyard"), -0.6); assert.equal(e("lawn"), 0);
  assert.equal(e("motte", { elevation: 4 }), 4); assert.equal(e("lawn", { elevation: -2 }), -2);
  assert.equal(Ps.elevationOf({ label: "motte", layer: "object" }), 0, "only ground areas are terrain");
  assert.ok(Ps.isRamp({ label: "stone bridge" }) && Ps.isRamp({ label: "path", ramp: "true" }) && !Ps.isRamp({ label: "bridge", ramp: false }));
  assert.equal(Ps.objectHeight({ label: "drawbridge" }), 0, "a ramp is ground");
  assert.equal(Ly.explicitElevation("-1.25"), -1.25); assert.equal(Ly.explicitElevation(99), Ly.ELEVATION_MAX); assert.equal(Ly.explicitSlope(0), null);
  const d = Ly.placeholderData({ label: "mound", x: 0, y: 0, w: 500, h: 500, layer: "floor", elevation: 3, slope: 1.5, ramp: false });
  assert.deepEqual(d.flags[MOD][Ly.OBJECT_FLAG], { label: "mound", layer: "floor", elevation: 3, slope: 1.5, ramp: false });
  const o = Ly.objectOf({ _id: "m", ...d }, "Drawing");
  assert.equal(o.elevation, 3); assert.equal(o.slope, 1.5); assert.equal(o.ramp, false);
});

await test("terrain: the ground rises from the ditch's bottom up the motte's bank to its top; the ramp runs from the bailey to the top", () => {
  const { scene } = motte();
  const L = Ly.readLayout(scene), tm = Ps.terrainModel(L);
  const P = (x, y) => [100 + x * 100, 100 + y * 100];
  assert.equal(tm.areas.length, 2);
  near(tm.ground(...P(1, 1)), 0); near(tm.ground(...P(8, 8)), 2.5, 1e-9, "the motte's top");
  near(tm.base(...P(8, 3.1)), -1, 1e-9, "the ditch's bottom");
  const bank = tm.base(...P(8, 3.9));
  assert.ok(bank > -1 && bank < 2.5, `on the bank: ${bank}`);
  const r = tm.ramps[0];
  near(r.za, 2.5, 1e-9); near(r.zb, 0, 1e-9);
  const mid = tm.ground(...P(12.5, 8.1));
  assert.ok(mid > 0.3 && mid < 2.2, `half way up the ramp: ${mid}`);
  const tower = L.objects.find((o) => o.label === "keep tower");
  near(tm.baseOf(tower), 2.5, 1e-9, "the tower stands on the top");
  near(Ps.standHeight(L, ...P(8, 8), tm), 2.5 + Ps.OBJECT_HEIGHTS.tall, 1e-9, "a light in the tower");
});

await test("terrain in perspective: banks drawn with hachures, the tower lifted and drawn after its motte, the palisade on top lifted, the ditch seen through its rim", () => {
  const { scene } = motte();
  const L = Ly.readLayout(scene), fr = frameOf(L), cam = Ps.perspCamera(L, L.view);
  const ops = Rn.schematicOps(L, fr).ops;
  const at = (pred) => ops.findIndex(pred);
  assert.ok(ops.some((o) => o.op === "poly" && o.bank) && ops.some((o) => o.op === "line" && o.hachure));
  const tower = ops.find((o) => o.op === "shape" && o.id === "tower");
  near(tower.base, 2.5, 1e-9); near(tower.z, 2.5 + Ps.OBJECT_HEIGHTS.tall, 1e-9);
  const motteTop = at((o) => o.op === "shape" && o.id === "motte"), towerFace = at((o) => o.op === "poly" && o.face && o.id === "tower");
  assert.ok(motteTop >= 0 && towerFace > motteTop, "the tower after its motte");
  const ramp = at((o) => o.op === "shape" && o.id === "ramp");
  assert.ok(ramp > motteTop && ops.some((o) => o.plank), "the ramp over the motte's bank, planks across");
  // the palisade's foot is lifted: its face starts where the ground at 2.5 projects
  const toS = (x, y) => Fr.toImage(fr, x, y);
  const want = toS(...cam.proj(100 + 8 * 100, 100 + 5.5 * 100, 2.5 + Ps.WALL_HEIGHTS.low));
  const off = Math.min(...ops.filter((o) => o.op === "line" && o.kind === "low" && !o.core).map((o) => Math.hypot((o.a[0] + o.b[0]) / 2 - want[0], (o.a[1] + o.b[1]) / 2 - want[1])));
  assert.ok(off < 1, `the palisade's top at ground + its height (${off})`);
  const clip = at((o) => o.op === "clip" && o.sunken), ditch = at((o) => o.op === "shape" && o.id === "ditch");
  assert.ok(clip >= 0 && ditch > clip && ops.slice(ditch).some((o) => o.op === "unclip"), "the ditch inside its rim");
  // the drift reference (v4: the painter's schematic without words): the palisade lifted there too
  const ref = Rn.schematicOps(L, fr, Rn.DRIFT_REF).ops;
  const offRef = Math.min(...ref.filter((o) => o.op === "line" && o.kind === "low" && !o.core).map((o) => Math.hypot((o.a[0] + o.b[0]) / 2 - want[0], (o.a[1] + o.b[1]) / 2 - want[1])));
  assert.ok(offRef < 1, `the palisade's top lifted in the reference (${offRef})`);
  // the words carry the level
  const words = ops.filter((o) => o.op === "text").map((o) => o.text);
  assert.ok(words.includes("motte +2.5") && words.includes("ditch \u22121"), words.join("|"));
});

await test("terrain flat: the foot as drawn, hachures, the top's edge dashed, an arrow up the ramp; nothing lifted", () => {
  const { scene } = motte({ view: { mode: "flat" } });
  const L = Ly.readLayout(scene);
  const ops = Rn.schematicOps(L, frameOf(L)).ops;
  assert.ok(ops.some((o) => o.hachure) && ops.some((o) => o.terrainTop && o.dash) && ops.some((o) => o.rampArrow));
  assert.ok(!ops.some((o) => o.face) && !ops.some((o) => o.op === "clip" && o.sunken));
  assert.equal(ops.find((o) => o.op === "shape" && o.id === "tower").base, undefined);
  const d = Rn.sketchDescription({ gm: "a castle", terrain: Rn.terrainText(L) });
  assert.match(d, /TERRAIN/); assert.match(d, /motte \(raised 2\.5 squares\)/); assert.match(d, /ditch \(sunken 1 square\)/); assert.match(d, /ramp \(climbing/);
  assert.equal(Rn.terrainText(Ly.readLayout(room().scene)), "", "no terrain, no note");
  assert.match(src("scripts/sketch/sketch-flow.mjs"), /terrain: terrainText\(layout\)/);
});

await test("terrain by hand: the GM's Elevation / Bank / Ramp fields edit the same flags the next schematic reads", () => {
  const { scene } = motte({ own: { motte: { elevation: 4 } } });
  const m = scene.drawings.find((d) => d._id === "motte");
  const html = Cf.heightField(m, "Drawing");
  for (const k of ["elevation", "slope", "ramp"]) assert.match(html, new RegExp(`name="flags\\.${MOD}\\.${Ly.OBJECT_FLAG}\\.${k}"`));
  assert.doesNotMatch(html, /sketchObject\.height/, "a ground area has no height field");
  assert.match(html, /value="4"/);
  const z = () => Ps.terrainModel(Ly.readLayout(scene)).baseOf(Ly.readLayout(scene).objects.find((o) => o.label === "keep tower"));
  near(z(), 4);
  m.flags[MOD][Ly.OBJECT_FLAG].elevation = null;     // the sheet's empty input
  near(z(), 2.5);
  m.flags[MOD][Ly.OBJECT_FLAG].ramp = "true";        // the sheet's select: the motte becomes a ramp (no terrain of its own)
  assert.equal(Ps.terrainModel(Ly.readLayout(scene)).areas.length, 1);
  const tw = scene.drawings.find((d) => d._id === "tower");
  assert.match(Cf.heightField(tw, "Drawing"), /sketchObject\.height/);
});

await test("agent: set_terrain raises / sinks an area, sets a bank and a ramp, auto clears; read_sketch lists the terrain; edits keep it", async () => {
  const { scene, adapter } = motte({ view: { mode: "flat" } });
  const rs = (await T.runSketchTool("read_sketch", {}, { adapter })).modelContent;
  const ref = (label) => rs.split("\n").find((l) => l.includes(`"${label}"`)).split(" ")[0];
  assert.match(rs, /"motte" raised \+2\.5, bank [\d.]+ \(by its words\)/);
  assert.match(rs, /"ditch" sunken -1/);
  assert.match(rs, /"ramp" ramp 2\.5 -> 0 \(by its words\)/);
  const r = await T.runSketchTool("set_terrain", { areas: [{ ref: ref("motte"), elevation: 3, slope: 1.2 }, { ref: ref("hall"), elevation: 1 }, { ref: ref("ditch"), ramp: true }, { ref: "nope", elevation: 1 }] }, { adapter });
  assert.equal(r.ok, true, r.modelContent);
  assert.match(r.modelContent, /"motte" raised \+3, bank 1\.2 \(own elevation, slope\)/);
  assert.match(r.modelContent, /only a ground area/);
  assert.match(r.modelContent, /no ground area or object/);
  let L = Ly.readLayout(scene);
  const mo = L.objects.find((o) => o.label === "motte");
  assert.equal(mo.elevation, 3); assert.equal(mo.slope, 1.2);
  assert.equal(L.objects.find((o) => o.label === "ditch").ramp, true);
  await T.runSketchTool("edit_elements", { edits: [{ ref: ref("motte"), dx: 0.5 }] }, { adapter });
  assert.equal(Ly.readLayout(scene).objects.find((o) => o.label === "motte").elevation, 3, "a move keeps it");
  await T.runSketchTool("set_terrain", { areas: [{ ref: ref("motte"), auto: true }, { ref: ref("ditch"), auto: true }] }, { adapter });
  L = Ly.readLayout(scene);
  assert.equal(L.objects.find((o) => o.label === "motte").elevation, undefined);
  assert.equal(L.objects.find((o) => o.label === "ditch").ramp, undefined);
  assert.equal((await T.runSketchTool("set_terrain", { areas: [{ ref: ref("motte") }] }, { adapter })).ok, false);
  assert.ok(T.TOOL_NAMES.includes("set_terrain"));
  assert.match(src("scripts/sketch/agent/prompt.mjs"), /- Terrain: /);
});

await test("lean cap: on a big scene the camera rises so a full wall at the farthest point leans at most LEAN_MAX squares", () => {
  const { scene } = fakeScene({ w: 60, h: 40 });
  scene.flags = { [MOD]: { [Ly.VIEW_FLAG]: { mode: "perspective", strength: 0.3 } } };
  const L = Ly.readLayout(scene), cam = Ps.perspCamera(L, L.view);
  const corner = [L.rect.x, L.rect.y], D = Math.hypot(corner[0] - cam.C[0], corner[1] - cam.C[1]);
  const [x, y] = cam.pin(...corner, Ps.WALL_HEIGHT);
  near(Math.hypot(x - corner[0], y - corner[1]) / L.grid.size, Ps.LEAN_MAX, 1e-6);
  assert.ok(D / L.grid.size > 30);
  assert.match(src("scripts/sketch/sketch-flow.mjs"), /cameraHeight: Math\.round\(perspCamera\(layout, view\)\.Hc/);
});

await test("wall words: a word stays on the pieces given (2026-12-09: never round a corner), written beside them (both views), told to the painter; the GM's field and label_walls write the same flag", async () => {
  const { scene, adapter } = motte({ view: { mode: "flat" } });
  const rs = (await T.runSketchTool("read_sketch", {}, { adapter })).modelContent;
  const lowRef = rs.split("\n").find((l) => / low /.test(l)).split(" ")[0];
  const north = rs.split("\n").find((l) => / wall 16,4 -> 28,4/.test(l)).split(" ")[0];
  const r = await T.runSketchTool("label_walls", { walls: [{ ref: lowRef, label: "timber palisade" }, { ref: north, label: "curtain wall" }, { ref: "nope", label: "x" }] }, { adapter });
  assert.equal(r.ok, true, r.modelContent);
  assert.match(r.modelContent, new RegExp(`"curtain wall" on ${north}`));
  assert.match(r.modelContent, /"nope" is no wall/);
  let L = Ly.readLayout(scene);
  assert.equal(L.walls.filter((w) => w.label === "curtain wall").length, 1, "only the piece given (the corners stop it)");
  assert.match((await T.runSketchTool("read_sketch", {}, { adapter })).modelContent, /walls "curtain wall" \(wall, 1 piece/);
  // the whole ring: every piece listed
  const ringRefs = rs.split("\n").filter((l) => / wall (16|28),(4|20) -> /.test(l)).map((l) => l.split(" ")[0]);
  assert.equal(ringRefs.length, 4);
  await T.runSketchTool("label_walls", { walls: [{ refs: ringRefs, label: "curtain wall" }] }, { adapter });
  L = Ly.readLayout(scene);
  assert.equal(L.walls.filter((w) => w.label === "curtain wall").length, 4);
  for (const view of [{ mode: "flat" }, { mode: "perspective" }]) {
    const ops = Rn.schematicOps(L, frameOf(L), { perspective: view }).ops;
    const words = ops.filter((o) => o.op === "text" && o.wallWord).map((o) => o.text);
    assert.ok(words.includes("CURTAIN WALL") && words.includes("TIMBER PALISADE"), `${view.mode}: ${words}`);
    assert.ok(ops.filter((o) => o.op === "text" && o.wallWord).every((o) => o.italic), "a style of their own");
  }
  // each named run with the mark it is drawn as (fix 2026-12-09, alleys test: a named chain-link fence came back as a ledge)
  assert.match(Rn.wallWordsText(L), /curtain wall \(a wall band\); timber palisade \(a thin double line\)|timber palisade \(a thin double line\); curtain wall \(a wall band\)/);
  assert.equal(Rn.wallWordsText(Ly.readLayout(room().scene)), "");
  assert.match(src("scripts/sketch/sketch-flow.mjs"), /walls: wallWordsText\(layout\)/);
  // by hand: the field edits the same flag
  const w0 = scene.walls.find((w) => w._id === L.walls.find((x) => x.label === "curtain wall").id);
  const fld = Cf.heightField(w0, "Wall");
  assert.ok(fld.includes(`name="flags.${MOD}.${Ly.WALL_FLAG}.label"`) && fld.includes('value="curtain wall"'), fld);
  await T.runSketchTool("label_walls", { walls: [{ refs: ringRefs, label: "" }] }, { adapter });
  L = Ly.readLayout(scene);
  assert.ok(!L.walls.some((w) => w.label === "curtain wall"));
  w0.flags[MOD][Ly.WALL_FLAG].label = "stone wall";
  assert.deepEqual(Rn.wallRuns(Ly.readLayout(scene).walls).filter((x) => x.label).map((x) => x.label).sort(), ["stone wall", "timber palisade"]);
  // an edit keeps it
  const ref0 = (await T.runSketchTool("read_sketch", {}, { adapter })).modelContent.split("\n").find((l) => / wall 16,4 -> 28,4/.test(l)).split(" ")[0];
  await T.runSketchTool("edit_elements", { edits: [{ ref: ref0, kind: "wall" }] }, { adapter });
  assert.ok(Ly.readLayout(scene).walls.some((w) => w.label === "stone wall"));
});

// ---------- drift v2 ----------

function raster(w, h, walls, { s = 1, dx = 0, dy = 0, floor = 255, ink = 0, noise = 0, seed = 1 } = {}) {
  const px = new Uint8ClampedArray(w * h * 4);
  let sd = seed;
  const rnd = () => { sd = (sd * 1103515245 + 12345) & 0x7fffffff; return sd / 0x7fffffff; };
  const cx = (w - 1) / 2, cy = (h - 1) / 2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = cx + (x - cx - dx) / s, Y = cy + (y - cy - dy) / s;
    let on = false;
    for (const { a, b, t } of walls) {
      const vx = b[0] - a[0], vy = b[1] - a[1], k = Math.max(0, Math.min(1, ((X - a[0]) * vx + (Y - a[1]) * vy) / (vx * vx + vy * vy)));
      if (Math.hypot(X - a[0] - k * vx, Y - a[1] - k * vy) <= t / 2) { on = true; break; }
    }
    const v = (on ? ink : floor) + (noise ? (rnd() - 0.5) * noise : 0), i = (y * w + x) * 4;
    px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255;
  }
  return px;
}
const DW = 384, DH = 256, DS = 12.8;
const walls = [[30, 30, 350, 30], [30, 30, 30, 225], [350, 30, 350, 225], [30, 225, 350, 225], [150, 30, 150, 150], [30, 150, 210, 150], [250, 100, 350, 100], [250, 100, 250, 225]].map(([a, b, c, d]) => ({ a: [a, b], b: [c, d], t: 2 }));
const ref = raster(DW, DH, walls);
const painted = (o) => raster(DW, DH, walls.map((x) => ({ ...x, t: 6 })), { floor: 150, ink: 60, noise: 40, ...o });

await test("drift: a shift of a square and more (the real run's 0.8-1.4 squares up) is found and used", () => {
  const d = Fr.measureDrift(ref, painted({ dy: -15 }), DW, DH, { square: DS });
  assert.equal(d.used, true, JSON.stringify(d));
  near(d.dy, -15, 1.1, "dy"); near(d.dx, 0, 1.1, "dx"); near(d.scale, 1, 0.006, "scale");
});

await test("drift: a scaled drawing (painted 7 % larger, off centre) is found: scale AND shift", () => {
  const d = Fr.measureDrift(ref, painted({ s: 1.07, dx: 4, dy: -5 }), DW, DH, { square: DS });
  assert.equal(d.used, true, JSON.stringify(d));
  near(d.scale, 1.07, 0.006, "scale"); near(d.dx, 4, 1.1, "dx"); near(d.dy, -5, 1.1, "dy");
});

await test("drift: an undrifted painting is left alone; a picture with no walls in it is NOT measured (the GM is told)", () => {
  const z = Fr.measureDrift(ref, painted({ seed: 7 }), DW, DH, { square: DS });
  assert.equal(z.used, false, JSON.stringify(z));
  assert.equal(z.confident, true);
  const blank = raster(DW, DH, [], { floor: 140, noise: 60, seed: 3 });
  const n = Fr.measureDrift(ref, blank, DW, DH, { square: DS });
  assert.equal(n.used, false); assert.equal(n.confident, false, JSON.stringify(n));
});

await test("drift: undoDrift draws the drifted picture back (a plan point lands where the plan has it)", () => {
  const d = { dx: 10, dy: -20, scale: 1.05 };
  const [a, , , dd, e, f] = Fr.undoDrift(d, 1000, 800, 500, 400);
  // the painting shows plan point p at c + s (p - c) + t (t in full px = 2x); the transform takes it back to p
  const c = [999 / 2, 799 / 2], p = [200, 600];
  const q = [c[0] + 1.05 * (p[0] - c[0]) + 20, c[1] + 1.05 * (p[1] - c[1]) - 40];
  near(a * q[0] + e, p[0], 1e-6); near(dd * q[1] + f, p[1], 1e-6);
});

await test("drift wiring: the flow measures with the square size and the paint view, undoes shift + scale, says when it could not measure", () => {
  const flow = src("scripts/sketch/sketch-flow.mjs"), app = src("scripts/sketch/sketch-app.mjs");
  assert.match(flow, /\{ square: layout\.grid\.size \* aFrame\.k \}/);
  assert.match(flow, /drawn\(layout, aFrame, \{ \.\.\.DRIFT_REF, perspective: view \}\)/);
  assert.match(flow, /setTransform\(\.\.\.undoDrift\(/);
  assert.match(flow, /driftWarn: !fin\.drift\.measured/);
  assert.match(app, /AIIMG\.Sketch\.DriftUnmeasured/);
  assert.match(flow, /view: view\.mode === "perspective" \? \{ \.\.\.view, wallHeight: WALL_HEIGHT, cameraHeight: /);
});

// ---------- file names ----------

await test("file names: Polish letters spelled out (Mała -> mala), the suffix survives the 48-character cut", () => {
  assert.equal(slug("Test szkic 5 – Mała wioska"), "test-szkic-5-mala-wioska");
  assert.equal(slug("Łódź Żółć"), "lodz-zolc");
  assert.equal(slug("Straße"), "strasse");
  const long = "Test szkic 7 – Parter domu na przedmieściach USA";
  const m = slugWith(long, "-map", "scene");
  assert.ok(m.endsWith("-map") && m.length <= SLUG_MAX, m);
  assert.equal(slug(m), m, "saving slugs the name again: unchanged");
  assert.doesNotMatch(m, /--|-m$/);
  assert.equal(slug(""), "image");
  assert.equal(slug("con"), "_con");
  const flow = src("scripts/sketch/sketch-flow.mjs");
  assert.match(flow, /slugWith\(scene\.name, "-raw", "scene"\)/);
  assert.match(flow, /slugWith\(scene\.name, "-map", "scene"\)/);
});

// ---------- walls of different heights meet (owner 2026-12-08, the motte's Great Hall: a west wall raised to 3.5 by hand) ----------

/** A 10 x 6 squares hall in the upper left of a 20 x 14 map (the camera's centre lies south-east of it), its west wall
 *  `westHeight` high in two runs around a door; optionally standing on a plateau (raised ground). */
function hall({ westHeight = 3.5, plateau = false, view = { mode: "perspective" } } = {}) {
  const { scene } = fakeScene({ w: 20, h: 14 });
  const P = (x, y) => [100 + x * 100, 100 + y * 100];
  let nw = 0;
  const W = (a, b, kind = "wall", height, label) => ({ _id: `w${nw++}`, ...Ly.wallData({ a: P(...a), b: P(...b), kind, height, label }) });
  scene.walls.push(W([2, 2], [12, 2], "wall", undefined, "stone wall"), W([12, 2], [12, 8]), W([12, 8], [2, 8]), W([2, 8], [2, 5], "wall", westHeight), W([2, 5], [2, 4], "door"), W([2, 4], [2, 2], "wall", westHeight));
  if (plateau) scene.drawings.push({ _id: "d0", ...Ly.placeholderData({ label: "stone plateau", layer: "floor", x: P(0.5, 0.5)[0], y: P(0.5, 0.5)[1], w: 1300, h: 900, elevation: 2, slope: 0.5 }) });
  scene.flags = { [MOD]: { [Ly.VIEW_FLAG]: view } };
  return Ly.readLayout(scene);
}
const stepOps = (ops) => ops.filter((o) => o.stepEdge);

await test("wall steps (pure): a lower wall ending at a taller one stops at its side (corner, end to end, T); equal heights change nothing", () => {
  const t = 20;
  // a corner: the taller west wall runs south from (0,0), the lower north wall east from it
  const corner = Ps.wallSteps([{ a: [0, 0], b: [0, 600], z: 3.5, t }, { a: [0, 0], b: [1000, 0], z: 2, t }]);
  assert.deepEqual(corner.ext[0], [t / 2, t / 2], "the taller one keeps its corner");
  near(corner.ext[1][0], -t / 2, 1e-9, "the lower one ends at the taller one's inner side");
  assert.equal(corner.ext[1][1], t / 2, "its free end as before");
  assert.equal(corner.steps.length, 1);
  const st = corner.steps[0];
  assert.equal(st.low, 1); assert.equal(st.end, 0); assert.equal(st.tall, 0); assert.equal(st.at, 0);
  assert.ok(st.edge.every(([x]) => Math.abs(x - t / 2) < 1e-9), "it abuts the taller one's east side");
  assert.equal(Ps.stepInFront(st, [500, 300]), true, "seen from the room: the lower one stands before that side");
  assert.equal(Ps.stepInFront(st, [-500, 300]), false, "seen from outside: the taller one hides it");
  // end to end: the taller one ends flush at the shared point, the lower one too
  const line = Ps.wallSteps([{ a: [0, 0], b: [500, 0], z: 2, t }, { a: [500, 0], b: [900, 0], z: 0.6, t: 8 }]);
  assert.equal(line.ext[0][1], 0, "no lengthening over the lower one's top");
  assert.equal(line.ext[1][0], 0);
  assert.equal(line.steps[0].low, 1);
  // a T: the lower one ends on the middle of the taller one
  const tee = Ps.wallSteps([{ a: [0, 0], b: [0, 1000], z: 3, t }, { a: [0, 500], b: [700, 500], z: 2, t }]);
  near(tee.ext[1][0], -t / 2, 1e-9);
  near(tee.steps[0].at, 0.5, 1e-9);
  // equal heights (and a free end): nothing changes
  const same = Ps.wallSteps([{ a: [0, 0], b: [0, 600], z: 2, t }, { a: [0, 0], b: [1000, 0], z: 2, t }]);
  assert.deepEqual(same.ext, [[t / 2, t / 2], [t / 2, t / 2]]);
  assert.equal(same.steps.length, 0);
});

await test("wall steps (perspective): the hall's lower walls end against the raised west wall with a step edge, drawn in front of it; the tall edge starts above them", () => {
  const L = hall(), fr = frameOf(L), cam = Ps.perspCamera(L, L.view), ops = Rn.schematicOps(L, fr).ops;
  const P = (x, y, z) => Fr.toImage(fr, ...cam.proj(x, y, z));
  const steps = stepOps(ops);
  // north and south walls at the west wall, the door at both of its ends (it is 2 high in a 3.5 wall)
  assert.equal(steps.length, 4, "a step edge where each lower wall meets the raised one (old code: none)");
  const t = Math.max(Rn.SIZES.wall[0] * L.grid.size, Rn.SIZES.wall[1] / fr.k);   // the band (sketch-render band())
  const xIn = 300 + t / 2;
  const mid = (o) => [(o.a[0] + o.b[0]) / 2, (o.a[1] + o.b[1]) / 2];
  const at = (q) => steps.findIndex((o) => Math.hypot(mid(o)[0] - q[0], mid(o)[1] - q[1]) < 0.5);
  const north = at(P(xIn, 300, 2)), south = at(P(xIn, 900, 2));
  assert.ok(north >= 0 && south >= 0, "the north / south tops end at the west wall's inner side, at their own height");
  // painter's order: the north wall's end comes after the west wall's corner piece (the camera sees that side)
  const cornerFoot = Fr.toImage(fr, xIn, 300 - t / 2);
  const tallFace = ops.findIndex((o) => o.op === "poly" && o.face && o.points.some((p) => Math.hypot(p[0] - cornerFoot[0], p[1] - cornerFoot[1]) < 0.5));
  assert.ok(tallFace >= 0 && ops.indexOf(steps[north]) > tallFace, "the lower wall is drawn in front of the taller one's face");
  // the taller one's upright edge over the north wall's outer corner starts at the north wall's top
  const lo = P(xIn, 300 - t / 2, 2), hi = P(xIn, 300 - t / 2, 3.5);
  const e = ops.filter((o) => o.faceEdge && [o.a, o.b].some((p) => Math.hypot(p[0] - hi[0], p[1] - hi[1]) < 0.5));
  assert.ok(e.some((o) => [o.a, o.b].some((p) => Math.hypot(p[0] - lo[0], p[1] - lo[1]) < 0.5)), "an edge from the step up");
  assert.ok(!e.some((o) => [o.a, o.b].some((p) => Math.hypot(p[0] - cornerFoot[0], p[1] - cornerFoot[1]) < 0.5)), "not from the floor: that part is behind the lower wall");
  // the door, its leaf and the wall word still drawn
  assert.ok(ops.some((o) => o.leaf), "the door's leaf");
  assert.ok(ops.some((o) => o.op === "text" && o.wallWord && o.text === "STONE WALL"), "the wall word");
});

await test("wall steps: equal heights draw exactly as before; the flat plan ignores heights; on raised ground the step follows the ground", () => {
  const same = hall({ westHeight: null }), fr = frameOf(same);
  const ops = Rn.schematicOps(same, fr).ops;
  assert.equal(stepOps(ops).length, 0);
  // the same-height walls keep their corner (a free end lengthened by half the band: the north top reaches the outer corner)
  const L2 = hall({ westHeight: 2 });
  assert.deepEqual(Rn.schematicOps(L2, frameOf(L2)).ops, ops, "an own height equal to the default changes nothing");
  // flat: the plan is the footprint, heights play no part
  const flat = (L) => JSON.stringify(Rn.schematicOps(L, frameOf(L), { perspective: { mode: "flat" } }).ops);
  assert.equal(flat(hall()), flat(same));
  assert.equal(stepOps(Rn.schematicOps(hall(), fr, { perspective: { mode: "flat" } }).ops).length, 0);
  // on a plateau (2 squares up): the same steps, at the ground's height plus the wall's
  const Lp = hall({ plateau: true }), fp = frameOf(Lp), cam = Ps.perspCamera(Lp, Lp.view), tm = Ps.terrainModel(Lp);
  const sp = stepOps(Rn.schematicOps(Lp, fp).ops);
  assert.equal(sp.length, 4);
  const t = Math.max(Rn.SIZES.wall[0] * Lp.grid.size, Rn.SIZES.wall[1] / fp.k), xIn = 300 + t / 2;
  near(tm.ground(xIn, 300), 2, 1e-9, "the hall stands on the plateau's top");
  const q = Fr.toImage(fp, ...cam.proj(xIn, 300, 2 + 2));
  assert.ok(sp.some((o) => Math.hypot((o.a[0] + o.b[0]) / 2 - q[0], (o.a[1] + o.b[1]) / 2 - q[1]) < 0.5), "the north top's end at ground + 2");
});

await test("lang: the new keys in both languages", () => {
  const en = JSON.parse(src("lang/en.json")), pl = JSON.parse(src("lang/pl.json"));
  for (const k of ["Mode", "ModeFlat", "ModePerspective", "ModeHint", "Strength", "StrengthHint", "Centre", "DriftMoved", "DriftUnmeasured", "Height", "HeightAuto", "HeightHint",
    "Elevation", "ElevationHint", "Slope", "SlopeHint", "Ramp", "RampHint", "RampAuto", "RampYes", "RampNo", "WallWord", "WallWordHint"]) {
    assert.ok(en[`AIIMG.Sketch.${k}`] && pl[`AIIMG.Sketch.${k}`], k);
  }
});

console.log(`\n${passed} passed`);
