// Sketch agent + schematic fixes after the SECOND real end-to-end test (2026-12-08, four scenes: a motte-and-bailey castle,
// city alleys, a bank, a ship in a hangar): the answer's language and length, the one look, wall words for named
// structures, leaning tops kept inside the picture, closed ring paths, draw order on raised ground, walls on a terrain edge,
// words off wall faces and out of rooms, the paint window's view saved at once, the sketch block's extra lines, a shape-less
// polygon. No Foundry, no network, no paid calls. Run from the module folder: node dev/test-sketch-realgen2.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true }, i18n: { localize: (k) => k, format: (k) => k } };

const G = await import("../scripts/sketch/agent/geometry.mjs");
const C = await import("../scripts/sketch/agent/check.mjs");
const T = await import("../scripts/sketch/agent/tools.mjs");
const Pr = await import("../scripts/sketch/agent/prompt.mjs");
const Pk = await import("../scripts/sketch/agent/pack.mjs");
const Ly = await import("../scripts/sketch/sketch-layout.mjs");
const Rn = await import("../scripts/sketch/sketch-render.mjs");
const Ps = await import("../scripts/sketch/sketch-persp.mjs");
const Lb = await import("../scripts/sketch/sketch-labels.mjs");
const Fr = await import("../scripts/sketch/sketch-frame.mjs");
const { fakeScene } = await import("./fixtures/fake-scene.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const MOD = "moinens-ai-gen";
const run = (adapter, name, input) => T.runSketchTool(name, input, { adapter });
const textOf = (r) => (typeof r.modelContent === "string" ? r.modelContent : r.modelContent.filter((b) => b.type === "text").map((b) => b.text).join("\n"));
const src = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const opsOf = (lay, W = 1600, H = 1200, o = {}) => { const f = Fr.planFrame({ rect: lay.rect, outW: W, outH: H }); return { f, ...Rn.schematicOps(lay, f, o) }; };
const P = (x, y) => [100 + x * 100, 100 + y * 100];
const persp = (scene, v = {}) => { scene.flags = { [MOD]: { [Ly.VIEW_FLAG]: { mode: "perspective", ...v } } }; };
const boxPoly = (l) => [[l.cx - l.w / 2, l.cy - l.h / 2], [l.cx + l.w / 2, l.cy - l.h / 2], [l.cx + l.w / 2, l.cy + l.h / 2], [l.cx - l.w / 2, l.cy + l.h / 2]];

// ---------- 1 + 2 + 3: the rules ----------

await test("1: the answer is in the language of the GM's latest message; no Polish word or example left in the rules; a hard length", () => {
  const all = Pr.SKETCH_RULES + Pr.SKETCH_GUIDE;
  assert.match(Pr.SKETCH_RULES, /SAME LANGUAGE AS THE GM'S LATEST MESSAGE \(an English message gets an English answer/);
  assert.ok(!/[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/.test(all), "no Polish letters");
  assert.ok(!/\bPolish\b|Zbudowano|Dodano/.test(all), "no Polish example primes the model");
  assert.match(Pr.SKETCH_RULES, /At most five short sentences, under 90 words, plain prose, no lists/);
  assert.match(Pr.SKETCH_RULES, /never with a gendered first person/);
  // the answer rule comes after the label rule (the last word on language is the GM's)
  assert.ok(Pr.SKETCH_RULES.indexOf("Your answer to the GM") > Pr.SKETCH_RULES.indexOf("always ENGLISH"));
});

await test("2: the one look is its own rule, and check_sketch / auto_fix end with the reminder", async () => {
  assert.match(Pr.SKETCH_RULES, /- Look before you answer: after any build or visible change, call view_sketch exactly once/);
  const { adapter } = fakeScene();
  await run(adapter, "add_room", { name: "hall", x: 2, y: 2, w: 6, h: 4 });
  assert.ok(textOf(await run(adapter, "check_sketch", {})).endsWith(T.LOOK_NOTE));
  assert.ok(textOf(await run(adapter, "auto_fix", {})).endsWith(T.LOOK_NOTE));
  assert.match(T.toolDefs().find((t) => t.name === "check_sketch").description, /view_sketch once before answering/);
});

await test("3: a named structure gets its word where it is built (add_walls / arcs / add_openings / add_room openings); the painter is told", async () => {
  assert.match(Pr.SKETCH_GUIDE, /chain-link fence, bulletproof glass, a vault door/);
  assert.match(Pr.SKETCH_GUIDE, /Every such structure the GM names gets one/);
  const { scene, adapter } = fakeScene({ w: 30, h: 20 });
  assert.ok((await run(adapter, "add_walls", { lines: [{ points: [[2, 2], [12, 2]], kind: "low", label: "chain-link fence" }], arcs: [{ x: 20, y: 10, r: 3, from: 0, to: 180, kind: "bars", label: "bulletproof glass" }] })).ok);
  assert.ok((await run(adapter, "add_room", { name: "vault", x: 4, y: 8, w: 6, h: 6, openings: [{ side: "n", at: 2, width: 2, kind: "gate", label: "vault door" }] })).ok);
  assert.ok((await run(adapter, "add_room", { name: "office", x: 14, y: 14, w: 5, h: 4 })).ok);
  assert.ok((await run(adapter, "add_openings", { openings: [{ x: 16.5, y: 14, width: 2, kind: "window", label: "bulletproof glass" }] })).ok);
  const L = Ly.readLayout(scene);
  const words = (k) => L.walls.filter((w) => w.kind === k).map((w) => w.label);
  assert.ok(words("low").length && words("low").every((l) => l === "chain-link fence"));
  assert.ok(words("bars").length && words("bars").every((l) => l === "bulletproof glass"));
  assert.deepEqual(words("gate"), ["vault door"]);
  assert.deepEqual(words("window"), ["bulletproof glass"]);
  const told = Rn.wallWordsText(L);
  for (const w of ["chain-link fence", "bulletproof glass", "vault door"]) assert.ok(told.includes(w), w);
  // the words are written beside their runs in the schematic
  const texts = opsOf(L).ops.filter((o) => o.op === "text" && o.wallWord).map((o) => o.text);
  for (const w of ["CHAIN-LINK FENCE", "BULLETPROOF GLASS", "VAULT DOOR"]) assert.ok(texts.includes(w), w);
  // the schemas offer it; no word = nothing changes (the model's freedom elsewhere stays)
  const defs = T.toolDefs();
  assert.ok(defs.find((t) => t.name === "add_walls").input_schema.properties.lines.items.properties.label);
  assert.ok(defs.find((t) => t.name === "add_openings").input_schema.properties.openings.items.properties.label);
  assert.ok(defs.find((t) => t.name === "add_room").input_schema.properties.openings.items.properties.label);
  assert.equal(L.walls.filter((w) => w.kind === "wall").filter((w) => w.label).length, 0, "plain walls stay plain");
});

await test("3: a gate cut into a labelled palisade keeps the word on the palisade's remainders (and its own height)", async () => {
  const { scene, adapter } = fakeScene({ w: 30, h: 20 });
  await run(adapter, "add_walls", { lines: [{ points: [[2, 5], [20, 5]], kind: "low", label: "palisade" }] });
  const ref = C.toSquares(Ly.readLayout(scene)).walls[0].ref;
  await run(adapter, "set_heights", { heights: [{ ref, height: 1.1 }] });
  assert.ok((await run(adapter, "add_openings", { openings: [{ x: 10, y: 5, width: 2, kind: "gate" }] })).ok);
  const lows = Ly.readLayout(scene).walls.filter((w) => w.kind === "low");
  assert.equal(lows.length, 2);
  assert.ok(lows.every((w) => w.label === "palisade" && w.height === 1.1), JSON.stringify(lows));
  // planPieces itself
  const plan = G.planPieces([{ id: "a", kind: "low", a: [0, 0], b: [10, 0], label: "hedge", height: 0.9 }], [{ a: [4, 0], b: [6, 0], kind: "gate", label: "iron gate" }]);
  assert.deepEqual(plan.create.map((c) => [c.kind, c.label, c.height ?? null]).sort(), [["gate", "iron gate", null], ["low", "hedge", 0.9], ["low", "hedge", 0.9]]);
});

// ---------- 4: leaning tops inside the picture ----------

await test("4: walls on the scene border keep their leaning tops inside the scene; far from the edge the lean is the pinhole's", () => {
  const { scene } = fakeScene({ w: 36, h: 26 });
  const W = (a, b) => ({ _id: `w${a}${b}`, ...Ly.wallData({ a: P(...a), b: P(...b), kind: "wall" }) });
  scene.walls.push(W([0, 0], [36, 0]), W([36, 0], [36, 26]), W([36, 26], [0, 26]), W([0, 26], [0, 0]), W([10, 8], [26, 8]));
  persp(scene, { strength: 0.2 });
  const L = Ly.readLayout(scene), cam = Ps.perspCamera(L, L.view), R = L.rect;
  // a footprint on the border does not lean out; one a square in leans less than the pinhole but stays inside
  for (const p of [[R.x, R.y + 500], [R.x + R.w, R.y + 900], [R.x + 1200, R.y], [R.x + 700, R.y + R.h]]) {
    const [x, y] = cam.proj(...p, Ps.WALL_HEIGHT);
    assert.ok(x >= R.x - 1e-9 && x <= R.x + R.w + 1e-9 && y >= R.y - 1e-9 && y <= R.y + R.h + 1e-9, `${p} -> ${x},${y}`);
  }
  const inner = [R.x + 100, R.y + 1300], pin = cam.pin(...inner, Ps.WALL_HEIGHT), soft = cam.proj(...inner, Ps.WALL_HEIGHT);
  assert.ok(soft[0] < inner[0] && soft[0] > pin[0] && soft[0] >= R.x + Ps.EDGE_KEEP * 100 - 1e-6, "leans out, less than the pinhole, short of the edge");
  // near the centre: unchanged (within a hundredth of a square)
  const mid = [R.x + 1400, R.y + 1000];
  assert.ok(Math.hypot(cam.proj(...mid, 2)[0] - cam.pin(...mid, 2)[0], cam.proj(...mid, 2)[1] - cam.pin(...mid, 2)[1]) < 1);
  // below the ground (a ditch) nothing is limited
  assert.deepEqual(cam.proj(R.x + 50, R.y + 50, -1), cam.pin(R.x + 50, R.y + 50, -1));
  // edgeLean: about the lean when the room is large, never more than the room, 0 with no room, monotonic
  assert.ok(Math.abs(Ps.edgeLean(0.5, 20) - 0.5) < 1e-3 && Ps.edgeLean(5, 1) < 1 && Ps.edgeLean(3, 0) === 0 && Ps.edgeLean(-2, 1) < 0);
  let prev = 0; for (let l = 0.1; l < 5; l += 0.1) { const v = Ps.edgeLean(l, 1); assert.ok(v >= prev); prev = v; }
  // the schematic: every wall face and wall top lies inside the scene's picture rectangle
  const { f, ops } = opsOf(L, 1800, 1300);
  // (a band's end sticks out by half its thickness, as in the flat plan; nothing leans past that)
  const e = 0.11 * L.grid.size * f.k, inside = ([x, y]) => x >= f.ox - e && x <= f.ox + f.cw + e && y >= f.oy - e && y <= f.oy + f.ch + e;
  const faces = ops.filter((o) => o.op === "poly" && o.face && o.kind === "wall");
  assert.ok(faces.length > 10);
  for (const o of faces) assert.ok(o.points.every(inside), JSON.stringify(o.points));
  assert.match(src("scripts/sketch/sketch-flow.mjs"), /cameraHeight: Math\.round\(perspCamera\(layout, view\)\.Hc/);
});

// ---------- 5: a closed ring path ----------

await test("5: a path whose last point is its first is a closed ring (no notch at its ends); insetPoly keeps it a ring", async () => {
  const { scene, adapter } = fakeScene({ w: 40, h: 30 });
  const r = await run(adapter, "add_areas", { areas: [{ label: "ditch", shape: "path", points: [[2, 2], [38, 2], [38, 28], [2, 28], [2, 2]], width: 2 }] });
  assert.ok(r.ok, textOf(r));
  const o = Ly.readLayout(scene).objects[0];
  const poly = G.shapePoly(o), sqp = (x, y) => P(x, y);
  // all round the ring, the corner where it starts too; not the middle, not outside
  for (const p of [[2, 2], [2.5, 2], [2, 2.5], [1.2, 1.2], [20, 2], [38, 15], [20, 28], [2, 15]]) assert.ok(G.inPoly(sqp(...p), poly), `in ${p}`);
  for (const p of [[20, 15], [0.5, 15], [39.5, 15], [5, 5]]) assert.ok(!G.inPoly(sqp(...p), poly), `out ${p}`);
  // the ditch's level bottom (a bank inside its outline) is a ring too: still over the start corner, never across the middle
  const tm = Ps.terrainModel(Ly.readLayout(scene));
  assert.equal(tm.areas.length, 1);
  const top = tm.areas[0].top;
  assert.ok(G.inPoly(sqp(2, 2), top) && G.inPoly(sqp(20, 2), top) && !G.inPoly(sqp(20, 15), top) && !G.inPoly(sqp(1.05, 15), top));
  // smooth rings close round too; an open path keeps its flat ends
  const sm = G.pathPolygon(G.smoothPoints([[2, 2], [38, 2], [38, 28], [2, 28]], { closed: true }), 2, { closed: true });
  assert.ok(G.inPoly([2, 2], sm) || G.inPoly([2.3, 2.3], sm));
  const open = G.pathPolygon([[0, 0], [10, 0]], 2);
  assert.equal(open.length, 4);
  // a wall line whose last point repeats the first is closed too (smooth: no pinch at the join)
  const w = await run(adapter, "add_walls", { lines: [{ points: [[10, 10], [16, 10], [16, 16], [10, 16], [10, 10]], smooth: true, kind: "low" }] });
  assert.ok(w.ok);
  const lows = Ly.readLayout(scene).walls.filter((x) => x.kind === "low");
  const key = (p) => `${Math.round(p[0])},${Math.round(p[1])}`, ends = new Map();
  for (const x of lows) for (const p of [x.a, x.b]) ends.set(key(p), (ends.get(key(p)) ?? 0) + 1);
  assert.ok([...ends.values()].every((n) => n === 2), "a closed ring: every end shared by two pieces");
  // insetPoly on a plain rectangle is an exact edge offset
  assert.deepEqual(G.insetPoly([[0, 0], [10, 0], [10, 4], [0, 4]], 1), [[1, 1], [9, 1], [9, 3], [1, 3]]);
});

// ---------- 6 + 7: perspective on raised ground ----------

function keepOnMotte() {
  const { scene } = fakeScene({ w: 30, h: 24 });
  let n = 0;
  const D = (o) => ({ _id: o.id ?? `d${n++}`, ...Ly.placeholderData({ ...o, x: P(o.x, o.y)[0], y: P(o.x, o.y)[1], w: o.w * 100, h: o.h * 100 }) });
  const W = (a, b, kind = "wall") => ({ _id: `w${n++}`, ...Ly.wallData({ a: P(...a), b: P(...b), kind }) });
  // the camera's centre (15, 12) lies south-west of the keep: its south wall is nearer than the bed
  scene.drawings.push(D({ id: "motte", label: "earth motte", shape: "ellipse", x: 14, y: 0.5, w: 14, h: 12, layer: "floor" }), D({ id: "bed", label: "bed", x: 22, y: 5, w: 1, h: 2.9 }));
  scene.walls.push(W([18, 3], [25, 3]), W([25, 3], [25, 8]), W([25, 8], [18, 8]), W([18, 8], [18, 3]));
  persp(scene);
  return scene;
}

await test("6: on a motte the far-to-near order holds among the things on it: the keep's south wall covers the bed behind it", () => {
  const L = Ly.readLayout(keepOnMotte());
  const { f, ops } = opsOf(L);
  const bed = ops.findIndex((o) => o.op === "shape" && o.id === "bed");
  assert.ok(bed > 0);
  // every wall face that overlaps the bed in the picture belongs to the south wall right in front of it: drawn after (over) it
  const bedPolys = ops.filter((o) => o.id === "bed" && o.points && (o.op === "shape" || o.face)).map((o) => o.points);
  // (the south wall's faces: wholly within a square of its line; the east wall's inner face behind the bed is rightly under it)
  const yS = Fr.toImage(f, ...P(0, 8))[1], S = 100 * f.k;
  const southFace = (o) => o.points.every((p) => Math.abs(p[1] - yS) < S);
  // (the pieces straight in front of the bed: their foot within the bed's footprint's width, which the painter's order must get right)
  const fp = ops.find((o) => o.footprint && o.id === "bed").points.map((p) => p[0]), x0 = Math.min(...fp) - 2, x1 = Math.max(...fp) + 2;
  const front = (o) => o.points.slice(0, 2).every((p) => p[0] >= x0 && p[0] <= x1);
  const over = ops.map((o, i) => ({ o, i })).filter(({ o }) => o.op === "poly" && o.face && o.kind === "wall" && southFace(o) && front(o) && bedPolys.some((b) => G.polysOverlap(o.points, b)));
  assert.ok(over.length, "the south wall's face overlaps the bed");
  assert.ok(over.every(({ i }) => i > bed), `the south wall is drawn after (over) the bed: bed ${bed}, ${JSON.stringify(over.map(({ o, i }) => [i, o.points.map((p) => p.map(Math.round))]))}`);
  // the mound itself still comes before everything on it
  const mound = ops.findIndex((o) => o.bank && o.id === "motte");
  assert.ok(mound >= 0 && mound < bed);
  assert.match(src("scripts/sketch/sketch-render.mjs"), /const onMound = \(d\) =>/);
});

await test("7: a wall on a terrain edge stands on the ground under its centre line: both band sides share it (no kinked faces)", () => {
  const G0 = (x, y) => (y > 1000 ? -1 : 0);   // a ditch begins right at y = 1000 (a wall's centre line on its rim)
  const g = Rn.lineGround({ a: [500, 1000], b: [600, 1000] }, G0);
  assert.equal(g(550, 990), g(550, 1010), "the two sides of the band get the same ground");
  assert.equal(g(550, 1010), G0(550, 1000));
  assert.equal(g(450, 1010), G0(500, 1000), "beyond its end: the end's ground");
  // in a schematic: the gatehouse wall on a ditch's rim has faces whose two lower corners are level with each other
  const { scene } = fakeScene({ w: 30, h: 24 });
  scene.drawings.push({ _id: "ditch", ...Ly.placeholderData({ label: "ditch", x: P(2, 14)[0], y: P(2, 14)[1], w: 2600, h: 300, layer: "floor" }) });
  scene.walls.push({ _id: "rim", ...Ly.wallData({ a: P(8, 14), b: P(12, 14), kind: "wall" }) });
  persp(scene);
  const { ops } = opsOf(Ly.readLayout(scene));
  const faces = ops.filter((o) => o.op === "poly" && o.face && o.kind === "wall");
  assert.ok(faces.length);
  // a long face of this horizontal wall: its foot corners have the same y (the same ground on both of its corners' sides)
  for (const fc of faces) { const [a, b] = fc.points; if (Math.abs(a[0] - b[0]) > 5) assert.ok(Math.abs(a[1] - b[1]) < 1.5, JSON.stringify(fc.points)); }
});

// ---------- 8 + 9: words ----------

await test("8: in perspective an area's word is not written over a wall's projected face", () => {
  const { scene } = fakeScene({ w: 30, h: 20 });
  // a building on the north side and a narrow sidewalk along its south wall; the camera over the building: the wall's top
  // leans south, its inner face lies over the sidewalk
  scene.walls.push(...[[[2, 2], [28, 2]], [[28, 2], [28, 12]], [[28, 12], [2, 12]], [[2, 12], [2, 2]]].map(([a, b], k) => ({ _id: `w${k}`, ...Ly.wallData({ a: P(...a), b: P(...b), kind: "wall", height: 3 }) })));
  scene.drawings.push({ _id: "sw", ...Ly.placeholderData({ label: "sidewalk", x: P(2, 12)[0], y: P(2, 12)[1], w: 2600, h: 160, layer: "floor" }) });
  // (the camera at cy 0.2 puts the old fallback word right on the south wall's face)
  persp(scene, { cy: 0.2, strength: 0.3 });
  const { ops, labels } = opsOf(Ly.readLayout(scene));
  const faces = ops.filter((o) => o.op === "poly" && o.face).map((o) => o.points);
  const l = [...labels.entries()].find(([k]) => k.startsWith("o:sw"))?.[1];
  assert.ok(l, "the sidewalk has its word");
  assert.ok(!faces.some((f) => G.polysOverlap(boxPoly(l), f)), "not on a wall face");
});

await test("9: a big area round a building gets its word on its open margin, not in the building's corridor", () => {
  const { scene } = fakeScene({ w: 40, h: 30 });
  scene.drawings.push({ _id: "pad", ...Ly.placeholderData({ label: "landing pad markings", x: P(6, 3)[0], y: P(6, 3)[1], w: 2800, h: 2500, layer: "floor" }) });
  // a ship: two long rooms with a 2-wide corridor between them filling the pad's middle
  const rect = (x, y, w, h) => [[[x, y], [x + w, y]], [[x + w, y], [x + w, y + h]], [[x + w, y + h], [x, y + h]], [[x, y + h], [x, y]]];
  let k = 0;
  for (const [a, b] of [...rect(13, 6, 6, 19), ...rect(21, 6, 6, 19)]) scene.walls.push({ _id: `w${k++}`, ...Ly.wallData({ a: P(...a), b: P(...b), kind: "wall" }) });
  scene.drawings.push({ _id: "r1", ...Ly.roomData({ label: "hold", x: P(13, 6)[0], y: P(13, 6)[1], w: 600, h: 1900 }) }, { _id: "r2", ...Ly.roomData({ label: "bunks", x: P(21, 6)[0], y: P(21, 6)[1], w: 600, h: 1900 }) },
    { _id: "cor", ...Ly.roomData({ label: "corridor", x: P(19, 6)[0], y: P(19, 6)[1], w: 200, h: 1900, open: true }) });
  for (const v of [{ mode: "flat" }, { mode: "perspective" }]) {
    persp(scene, v);
    const { f, labels } = opsOf(Ly.readLayout(scene));
    const l = [...labels.entries()].find(([key]) => key.startsWith("o:pad"))?.[1];
    assert.ok(l);
    const [x, y] = Fr.toScene(f, l.cx, l.cy).map((c, i) => (c - 100) / 100);
    assert.ok(!(x > 12.5 && x < 27.5 && y > 5.5 && y < 25.5), `${v.mode}: the word sits off the ship (${x.toFixed(1)}, ${y.toFixed(1)})`);
  }
  // candidates: every inner grid point by default
  const c = Lb.candidates([[0, 0], [100, 0], [100, 100], [0, 100]]);
  assert.ok(c.length > 100);
});

// ---------- 10: the paint window ----------

await test("10: the paint window saves the view on the scene at once and shows a busy caption while the preview redraws", () => {
  const app = src("scripts/sketch/sketch-app.mjs");
  assert.match(app, /const saveView = async \(\) =>/);
  assert.match(app, /scene\.update\(\{ \[`flags\.\$\{MODULE_ID\}\.\$\{VIEW_FLAG\}`\]: v \}\)/);
  assert.match(app, /f\.mode\?\.addEventListener\("change", \(\) => \{ showPersp\(\); viewChanged\(\); \}\)/);
  assert.match(app, /for \(const k of \["strength", "cx", "cy"\]\) f\[k\]\?\.addEventListener\("change", viewChanged\)/);
  assert.match(app, /setBusy\(true\)/);
  for (const l of ["en", "pl"]) {
    const j = JSON.parse(src(`lang/${l}.json`));
    assert.ok(j["AIIMG.Sketch.Redrawing"], l);
    assert.match(j["AIIMG.Sketch.ModeHint"], l === "en" ? /as soon as you change it/ : /od razu po zmianie/);
  }
});

// ---------- 11 + 12: the sketch block, a shape-less polygon ----------

await test("11: the GM messages' sketch block carries the paint mode, own heights, terrain and wall words (as read_sketch)", async () => {
  const { scene, adapter } = fakeScene({ w: 30, h: 20 });
  await run(adapter, "add_areas", { areas: [{ label: "motte", shape: "ellipse", x: 2, y: 2, w: 10, h: 10 }] });
  await run(adapter, "add_walls", { lines: [{ points: [[15, 2], [25, 2]], kind: "low", label: "palisade" }] });
  await run(adapter, "add_objects", { objects: [{ label: "wardrobe", x: 20, y: 10, w: 1, h: 2 }] });
  const m = C.toSquares(Ly.readLayout(scene));
  await run(adapter, "set_heights", { heights: [{ ref: m.objects.find((o) => o.label === "wardrobe").ref, height: 2.4 }] });
  await run(adapter, "set_paint_mode", { mode: "perspective", strength: 0.15 });
  const s = Pk.sketchSnapshot(await adapter.layout(), scene.uuid).text;
  assert.match(s, /paint mode: central perspective, lean 0\.15/);
  assert.match(s, /"wardrobe" height 2\.4/);
  assert.match(s, /"motte" raised \+2\.5/);
  assert.match(s, /walls "palisade" \(low, 1 piece/);
  // the same lines as read_sketch (one source: check.mjs extraLines)
  const rs = textOf(await run(adapter, "read_sketch", {}));
  for (const [, line] of C.extraLines(C.toSquares(await adapter.layout()))) { assert.ok(s.includes(line), line); assert.ok(rs.includes(line), line); }
  // an empty sketch: only the header
  assert.equal(Pk.sketchSnapshot(await fakeScene().adapter.layout(), "x").lines.size, 1);
});

await test("12: an add_areas / add_objects polygon sent without `shape` is taken as one (and said); points + width = a path", async () => {
  const { scene, adapter } = fakeScene({ w: 30, h: 20 });
  const r = await run(adapter, "add_areas", { areas: [{ label: "pond", points: [[2, 2], [8, 3], [7, 9], [3, 8]] }, { label: "lawn", x: 10, y: 2, w: 4, h: 4 }, { label: "road", points: [[0, 15], [30, 15]], width: 2 }] });
  assert.ok(r.ok, textOf(r));
  assert.match(textOf(r), /areas\[0\] "pond": no shape given, taken as polygon/);
  assert.match(textOf(r), /areas\[2\] "road": no shape given, taken as path/);
  const objs = Ly.readLayout(scene).objects;
  assert.equal(objs.length, 3);
  assert.equal(objs.find((o) => o.label === "pond").shape, "polygon");
  const o = await run(adapter, "add_objects", { objects: [{ label: "rock", points: [[20, 2], [22, 2], [21, 4]] }] });
  assert.ok(o.ok, textOf(o));
  // still nothing usable: a clear error that names the fix
  const bad = await run(adapter, "add_areas", { areas: [{ label: "field", shape: "rect", points: [[1, 1], [2, 2], [3, 1]] }] });
  assert.equal(bad.ok, false);
  assert.match(textOf(bad), /x, y, w, h are required .*or shape polygon \/ path for points/);
});

await test("versions: rules 6, tools 5, pack 506", () => {
  assert.equal(Pr.SKETCH_RULES_VERSION, 6);
  assert.equal(T.TOOLS_VERSION, 5);
  assert.equal(Pk.PACK_VERSION, 506);
});

console.log(`\n${passed} realgen2 tests passed`);
