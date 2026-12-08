// Sketch v2 (2026-12-08, owner's rulings after the first agent test): English labels, organic shapes (polygon / round rooms,
// arcs, smooth walls, paths), wrapped non-overlapping labels placed inside their (non-rectangular) rooms, stacking shades,
// ground areas / things overhead / bars / gates, object solidity (walls around objects after painting), the exact openings
// list for the painter, the check's false positives fixed, the deterministic auto_fix with revert-if-worse, the tools'
// absolute opening results, and the calibrated cost. No Foundry, no network, no paid calls. Run: node dev/test-sketch-v2.mjs
import assert from "node:assert/strict";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true } };

const G = await import("../scripts/sketch/agent/geometry.mjs");
const C = await import("../scripts/sketch/agent/check.mjs");
const T = await import("../scripts/sketch/agent/tools.mjs");
const AF = await import("../scripts/sketch/agent/autofix.mjs");
const Pr = await import("../scripts/sketch/agent/prompt.mjs");
const Co = await import("../scripts/sketch/agent/cost.mjs");
const Ly = await import("../scripts/sketch/sketch-layout.mjs");
const Rn = await import("../scripts/sketch/sketch-render.mjs");
const Lb = await import("../scripts/sketch/sketch-labels.mjs");
const Fr = await import("../scripts/sketch/sketch-frame.mjs");
const Fl = await import("../scripts/sketch/sketch-flow.mjs");
const { fakeScene } = await import("./fixtures/fake-scene.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const run = (adapter, name, input, journal) => T.runSketchTool(name, input, { adapter, journal });
const sq = async (adapter) => C.toSquares(await adapter.layout());
const textOf = (r) => (typeof r.modelContent === "string" ? r.modelContent : r.modelContent.filter((b) => b.type === "text").map((b) => b.text).join("\n"));
const codes = (res) => res.issues.map((x) => x.code);
const frameOf = (lay, W = 1600, H = 1200) => Fr.planFrame({ rect: lay.rect, outW: W, outH: H });
const boxesMeet = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const boxOf = (t) => { const w = Math.max(...t.lines.map((l) => Lb.approxWidth(l, t.px))), h = t.lines.length * t.px * Lb.LINE_H; return { x0: t.cx - w / 2, y0: t.cy - h / 2, x1: t.cx + w / 2, y1: t.cy + h / 2 }; };

// ---------- layout model: kinds, layers, blocking, rooms of any shape ----------

await test("layout: bars and gate are told apart by the wall flag, keep their Foundry semantics, and count as low / doors", () => {
  const bars = Ly.wallData({ a: [0, 0], b: [100, 0], kind: "bars" }), gate = Ly.wallData({ a: [0, 0], b: [800, 0], kind: "gate" });
  assert.equal(Ly.wallKind(bars), "bars"); assert.equal(Ly.wallKind(gate), "gate");
  assert.deepEqual([bars.move, bars.sight, bars.light], [20, 0, 0], "bars: block movement, see-through");
  assert.equal(gate.door, 1, "a gate is a Foundry door");
  // the flag alone does not make a plain wall a gate (the GM turned the door off by hand)
  assert.equal(Ly.wallKind({ ...gate, door: 0 }), "wall");
  const scene = { dimensions: { sceneX: 0, sceneY: 0, sceneWidth: 1000, sceneHeight: 1000, size: 100, distance: 5 }, grid: { size: 100, distance: 5, type: 1 }, walls: [{ _id: "b", ...bars }, { _id: "g", ...gate }], lights: [], drawings: [], tiles: [] };
  const L = Ly.readLayout(scene);
  assert.deepEqual(L.walls.map((w) => w.kind), ["bars", "gate"]);
  assert.deepEqual([Ly.layoutCounts(L).low, Ly.layoutCounts(L).doors], [1, 1]);
});

await test("layout: placeholders carry layer and blocking (defaults from the English label), rooms keep polygon / ellipse / name-only", () => {
  assert.equal(Ly.defaultBlock("stone pillar"), "solid"); assert.equal(Ly.defaultBlock("statue"), "solid"); assert.equal(Ly.defaultBlock("wagon"), "solid");
  assert.equal(Ly.defaultBlock("long table"), "low"); assert.equal(Ly.defaultBlock("crates"), "low"); assert.equal(Ly.defaultBlock("bed"), "low");
  assert.equal(Ly.defaultBlock("rug"), "none"); assert.equal(Ly.defaultBlock("pillar", "floor"), "none"); assert.equal(Ly.defaultBlock("gantry crane", "overhead"), "none");
  const d = Ly.placeholderData({ label: "plaza", shape: "polygon", points: [[0, 0], [400, 0], [300, 300]], layer: "floor" });
  const o = Ly.objectOf({ _id: "p", ...d }, "Drawing");
  assert.deepEqual([o.layer, o.block], ["floor", "none"]);
  const t = Ly.objectOf({ _id: "t", ...Ly.placeholderData({ label: "table", x: 0, y: 0, w: 200, h: 100, block: "none" }) }, "Drawing");
  assert.equal(t.block, "none", "the agent's own choice wins over the default");
  const L = Ly.roomOf({ _id: "r", ...Ly.roomData({ label: "hall", shape: "polygon", points: [[0, 0], [600, 0], [600, 300], [300, 300], [300, 600], [0, 600]] }) });
  assert.equal(L.shape, "polygon"); assert.equal(L.points.length, 6, "closing point dropped"); assert.deepEqual([L.w, L.h], [600, 600]);
  const E = Ly.roomOf({ _id: "e", ...Ly.roomData({ label: "tower", shape: "ellipse", x: 0, y: 0, w: 500, h: 500 }) });
  assert.equal(E.shape, "ellipse");
  const N = Ly.roomOf({ _id: "n", ...Ly.roomData({ label: "market", x: 0, y: 0, w: 500, h: 400, open: true }) });
  assert.equal(N.open, true);
});

await test("object solidity: walls around solid (normal) and low (movement only) objects, none for areas / overhead / none; flagged and never read as sketch walls", () => {
  const objs = [
    { label: "pillar", x: 100, y: 100, w: 100, h: 100 }, { label: "table", x: 300, y: 100, w: 200, h: 100 },
    { label: "barrel", shape: "ellipse", x: 600, y: 100, w: 100, h: 100 }, { label: "rug", x: 100, y: 300, w: 300, h: 200, layer: "floor" },
    { label: "crane", x: 0, y: 600, w: 900, h: 100, layer: "overhead" }, { label: "flower pot", x: 800, y: 100, w: 100, h: 100 }
  ];
  const scene = { dimensions: { sceneX: 0, sceneY: 0, sceneWidth: 1000, sceneHeight: 1000, size: 100, distance: 5 }, grid: { size: 100, distance: 5, type: 1 }, walls: [], lights: [], drawings: objs.map((o, i) => ({ _id: `d${i}`, ...Ly.placeholderData(o) })), tiles: [] };
  const L = Ly.readLayout(scene);
  const ws = Ly.objectWallsData(L);
  const of = (id) => ws.filter((w) => w.flags["moinens-ai-gen"][Ly.OBJECT_WALL_FLAG].of === id);
  assert.equal(of("d0").length, 4); assert.ok(of("d0").every((w) => Ly.wallKind(w) === "wall"));
  assert.equal(of("d1").length, 4); assert.ok(of("d1").every((w) => Ly.wallKind(w) === "low"), "a table blocks movement only");
  assert.equal(of("d2").length, 16, "an ellipse becomes a 16-sided outline");
  for (const id of ["d3", "d4", "d5"]) assert.equal(of(id).length, 0, id);
  // painted object walls on the scene are not part of the sketch (the check never sees them)
  const L2 = Ly.readLayout({ ...scene, walls: ws.map((w, i) => ({ _id: `w${i}`, ...w })) });
  assert.equal(L2.walls.length, 0);
});

await test("paint flow: placeObjectWalls replaces the earlier painting's object walls (no doubles) and only on its level", async () => {
  const walls = [];
  let seq = 0;
  const scene = {
    levels: { size: 1 },
    get walls() { return { contents: walls.map((w) => ({ ...w, id: w._id })) }; },
    createEmbeddedDocuments: async (cls, data) => data.map((d) => { const doc = { ...d, _id: `n${++seq}` }; walls.push(doc); return { id: doc._id }; }),
    deleteEmbeddedDocuments: async (cls, ids) => { for (const id of ids) walls.splice(walls.findIndex((w) => w._id === id), 1); }
  };
  walls.push({ _id: "keep", ...Ly.wallData({ a: [0, 0], b: [100, 0] }) });
  const layout = { objects: [{ id: "o1", label: "statue", layer: "object", block: "solid", shape: "rect", x: 0, y: 0, w: 100, h: 100, rotation: 0 }] };
  const a = await Fl.placeObjectWalls(scene, layout, "");
  assert.equal(a.length, 4);
  const b = await Fl.placeObjectWalls(scene, layout, "");
  assert.equal(b.length, 4); assert.equal(walls.length, 5, "the first four were replaced, the GM's own wall stays");
  assert.ok(walls.some((w) => w._id === "keep"));
});

// ---------- geometry ----------

await test("geometry: arcs, smooth curves through their points, paths, the pole of an L-shape, stacking levels", () => {
  const c = G.arcPoints({ x: 5, y: 5, r: 3 });
  assert.ok(c.closed && c.points.every((p) => Math.abs(G.dist(p, [5, 5]) - 3) < 0.02));
  const half = G.arcPoints({ x: 0, y: 0, r: 2, from: 0, to: 180 });
  assert.ok(!half.closed); assert.deepEqual(half.points[0], [2, 0]); assert.deepEqual(half.points.at(-1), [-2, 0]);
  assert.ok(half.points.slice(1).every((p, i) => G.dist(p, half.points[i]) <= 1.05), "chords about one square");
  const sm = G.smoothPoints([[0, 0], [4, 2], [8, 0]], { step: 0.5 });
  for (const p of [[0, 0], [4, 2], [8, 0]]) assert.ok(sm.some((q) => G.dist(p, q) < 1e-6), `passes ${p}`);
  assert.ok(sm.length > 10);
  const road = G.pathPolygon([[0, 5], [10, 5]], 2);
  assert.ok(Math.abs(G.polyArea(road) - 20) < 1e-6);
  const L = [[0, 0], [6, 0], [6, 2], [2, 2], [2, 6], [0, 6]];
  const pole = G.poleOf(L);
  assert.ok(G.inPoly(pole.p, L) && pole.d > 0.8, JSON.stringify(pole));
  const plaza = G.shapePoly({ shape: "rect", x: 0, y: 0, w: 10, h: 10 }), well = G.shapePoly({ shape: "ellipse", x: 4, y: 4, w: 2, h: 2 }), bucket = G.shapePoly({ shape: "rect", x: 4.8, y: 4.8, w: 0.4, h: 0.4 });
  assert.deepEqual(G.stackDepths([{ poly: bucket }, { poly: plaza, layer: "floor" }, { poly: well }]), [2, 0, 1]);
  assert.deepEqual(G.stackDepths([{ poly: plaza, layer: "floor" }, { poly: well, layer: "overhead" }]), [0, 0], "things overhead stand on nothing");
});

await test("geometry: an opening on a curved wall spans whole chords; on a straight wall it is centred and kept inside the wall", () => {
  const ring = G.arcPoints({ x: 5, y: 5, r: 3, step: 0.5 }).points;
  const walls = ring.map((p, i) => ({ id: `c${i}`, kind: "wall", a: p, b: ring[(i + 1) % ring.length] }));
  const hit = G.openingPieces(walls, [8, 5], { width: 1, kind: "door" });
  assert.ok(hit.pieces.length >= 2 && hit.width >= 0.9, JSON.stringify(hit));
  const st = G.openingPieces([{ id: "w", kind: "wall", a: [0, 0], b: [10, 0] }], [0.2, 0.1], { width: 2 });
  assert.deepEqual(st.pieces[0].a, [0, 0]); assert.deepEqual(st.pieces[0].b, [2, 0]);
  assert.equal(G.openingPieces([{ id: "w", kind: "wall", a: [0, 0], b: [10, 0] }], [5, 2]), null);
});

// ---------- labels ----------

await test("labels: wrap before shrinking; the widest line as narrow as possible; words never broken", () => {
  assert.deepEqual(Lb.wrapLines("tool rack with spare parts", 2), ["tool rack with", "spare parts"]);
  assert.deepEqual(Lb.wrapLines("anvil", 3), ["anvil"]);
  // a tall narrow shelf: the label wraps onto lines at its preferred size instead of shrinking
  const poly = [[0, 0], [90, 0], [90, 300], [0, 300]];
  const out = Lb.layoutLabels([{ id: "a", text: "tall book shelf", poly, px: 24, minPx: 9 }]);
  const a = out.get("a");
  assert.ok(a.lines.length >= 2 && a.px === 24 && a.fits, JSON.stringify(a));
  // too small to fit at all: shrinks (not below minPx) and says it does not fit
  const tiny = Lb.layoutLabels([{ id: "t", text: "enormous dragon hoard", poly: [[0, 0], [20, 0], [20, 20], [0, 20]], px: 24, minPx: 9 }]).get("t");
  assert.ok(tiny.px === 9 && !tiny.fits, JSON.stringify(tiny));
});

await test("labels: never on each other or on walls; a room's name inside its L-shaped outline, clear of the furniture", () => {
  const room = [[0, 0], [600, 0], [600, 200], [200, 200], [200, 600], [0, 600]];
  const table = [[20, 20], [180, 20], [180, 180], [20, 180]];
  const out = Lb.layoutLabels([
    { id: "t", text: "table", poly: table, px: 20, minPx: 9 },
    { id: "r", text: "great hall", poly: room, px: 28, minPx: 10, avoid: [table] }
  ], { walls: [{ a: [400, 0], b: [400, 200] }] });
  const t = out.get("t"), r = out.get("r");
  assert.ok(r.fits && G.inPoly([r.cx, r.cy], room), JSON.stringify(r));
  assert.ok(!boxesMeet(boxOf(t), boxOf(r)), "labels apart");
  assert.ok(!G.polysOverlap([[boxOf(r).x0, boxOf(r).y0], [boxOf(r).x1, boxOf(r).y0], [boxOf(r).x1, boxOf(r).y1], [boxOf(r).x0, boxOf(r).y1]], table), "not over the table");
  assert.ok(!G.segHitsBox([400, 0], [400, 200], boxOf(r)), "not over the wall");
});

await test("labels (live finding): a word on a crowded small shape moves beside it instead of on another word; a room's name may cover furniture, never a word", () => {
  const sqr = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  const table = sqr(100, 100, 75, 25), mugs = sqr(130, 105, 12, 12);
  const out = Lb.layoutLabels([
    { id: "m", text: "mugs", poly: mugs, px: 12, minPx: 12, inside: false },
    { id: "t", text: "long table", poly: table, px: 12, minPx: 12, avoid: [mugs], inside: false }
  ]);
  assert.ok(!boxesMeet(boxOf(out.get("m")), boxOf(out.get("t"))), JSON.stringify([...out]));
  const tower = G.ellipsePoints({ x: 0, y: 0, w: 125, h: 125, step: 8 }).map(([x, y]) => [x, y]);
  const stair = sqr(40, 28, 45, 45);
  const r = Lb.layoutLabels([
    { id: "s", text: "spiral stair", poly: stair, px: 13, minPx: 12, inside: false },
    { id: "w", text: "watchtower", poly: tower, px: 13, minPx: 12, avoid: [stair] }
  ], { dots: [{ cx: 62, cy: 95, r: 5 }] });
  assert.ok(!boxesMeet(boxOf(r.get("s")), boxOf(r.get("w"))), JSON.stringify([...r]));
  assert.ok(G.inPoly([r.get("w").cx, r.get("w").cy], tower));
});

// ---------- the schematic ----------

const layoutOf = (adapter) => adapter.layout();

await test("schematic: stacking shades (plaza -> well -> bucket), dashed ground areas, things overhead after the walls, bars ticks, gate and double-door seams", async () => {
  const { adapter } = fakeScene({ w: 20, h: 14 });
  await run(adapter, "add_areas", { areas: [{ label: "cobbled plaza", shape: "polygon", points: [[2, 2], [12, 2], [13, 9], [3, 10]] }] });
  await run(adapter, "add_objects", { objects: [{ label: "well", shape: "ellipse", x: 6, y: 4, w: 3, h: 3 }, { label: "bucket", x: 7.1, y: 5.1, w: 0.6, h: 0.6 }, { label: "gantry crane", x: 1, y: 11, w: 16, h: 1, layer: "overhead" }] });
  await run(adapter, "add_walls", { lines: [{ points: [[14, 1], [14, 6]], kind: "bars" }, { points: [[14, 7], [14, 13]] }, { points: [[15, 13], [19, 13]] }] });
  await run(adapter, "add_openings", { openings: [{ x: 14, y: 10, width: 6, kind: "gate" }, { x: 17, y: 13, width: 2 }] });
  const lay = await layoutOf(adapter);
  const { ops } = Rn.schematicOps(lay, frameOf(lay));
  const shape = (label) => { const o = lay.objects.find((x) => x.label === label); return ops.find((p) => p.op === "shape" && p.id === o.id); };
  assert.deepEqual([shape("cobbled plaza").depth, shape("well").depth, shape("bucket").depth], [0, 1, 2]);
  assert.equal(shape("cobbled plaza").fill, Rn.STACK_SHADES.floor[0]);
  assert.equal(shape("well").fill, Rn.STACK_SHADES.object[1]); assert.equal(shape("bucket").fill, Rn.STACK_SHADES.object[2]);
  assert.ok(shape("cobbled plaza").dash && shape("gantry crane").dash && shape("gantry crane").fill === null);
  const iCrane = ops.indexOf(shape("gantry crane")), iWall = ops.findIndex((p) => p.op === "line" && p.color === Rn.COLORS.wall);
  assert.ok(iCrane > iWall, "overhead over the walls");
  assert.ok(ops.indexOf(shape("bucket")) > ops.indexOf(shape("well")) && ops.indexOf(shape("well")) > ops.indexOf(shape("cobbled plaza")), "lower levels first");
  assert.ok(ops.filter((p) => p.tick).length >= 18, "bars: ticks every quarter square");
  assert.equal(ops.filter((p) => p.seam).length, 2 + 1, "a 6-square gate: 3 leaves = 2 seams; a double door: 1");
  // every word is laid out (lines, no two boxes overlapping)
  const texts = ops.filter((p) => p.op === "text");
  assert.equal(texts.length, 4);
  for (const t of texts) assert.ok(Array.isArray(t.lines) && t.lines.length >= 1);
  const boxes = texts.map((t) => ({ t, b: boxOf(t) }));
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) assert.ok(!boxesMeet(boxes[i].b, boxes[j].b), `${boxes[i].t.text} / ${boxes[j].t.text}`);
  // the plaza's word is not on the well standing on it
  const plazaT = texts.find((t) => t.text === "cobbled plaza");
  const wellPoly = G.shapePoly(lay.objects.find((x) => x.label === "well")).map(([x, y]) => Fr.toImage(frameOf(lay), x, y));
  const pb = boxOf(plazaT);
  assert.ok(!G.polysOverlap([[pb.x0, pb.y0], [pb.x1, pb.y0], [pb.x1, pb.y1], [pb.x0, pb.y1]], wellPoly));
});

await test("schematic: the agent's view keeps every word at least the asked size; names of polygon rooms inside them", async () => {
  const { adapter } = fakeScene({ w: 40, h: 30 });
  await run(adapter, "add_room", { name: "workshop", shape: "polygon", points: [[2, 2], [14, 2], [14, 6], [7, 6], [7, 14], [2, 14]] });
  await run(adapter, "add_objects", { objects: [{ label: "workbench with tools", x: 3, y: 3, w: 2, h: 1 }] });
  const lay = await layoutOf(adapter);
  const f = Fr.planFrame({ rect: lay.rect, outW: 1000, outH: 750 });
  const small = Rn.schematicOps(lay, f).ops.filter((p) => p.op === "text");
  const view = Rn.schematicOps(lay, f, { minLabelPx: 12, labelScale: 1.15 }).ops.filter((p) => p.op === "text");
  assert.ok(view.every((t) => t.px >= 12), JSON.stringify(view.map((t) => t.px)));
  // the painter's schematic keeps its own sizes (objects' words have their own floor there: sketch-render OBJECT_MIN_PX)
  assert.ok(small.some((t) => t.px < view.find((v) => v.text === t.text).px - 0.5), "the painter's schematic keeps its own sizes");
  const room = lay.rooms[0], name = view.find((t) => t.text === "workshop");
  assert.ok(G.inPoly(Fr.toScene(f, name.cx, name.cy), room.points), "inside the L");
});

await test("painter prompt: exact openings list, strict door wording, lighting that agrees with the light sources, the new marks; ASCII", () => {
  const p = Rn.SKETCH_PROMPT;
  for (const w of ["CLOSED DOOR exactly filling that stretch", "set into the wall", "FORBIDDEN", "swing arcs", "never move, merge, remove or add any", "a band with no cut in it has NO opening",
    "pale beige shapes", "deeper shade stands on it", "never paint their grey tones", "dashed teal outline", "cross ticks", "wide gate", "lit only by their own light sources", "no glowing light where there is no dot"]) assert.ok(p.includes(w), w);
  assert.ok(!/even lighting/.test(p), "no 'even lighting' fighting the light dots");
  assert.ok(/^[\x20-\x7e]+$/.test(p));
  const lay = { rect: { x: 0, y: 0, w: 1000, h: 1000 }, grid: { size: 100, distance: 5 }, walls: [
    { kind: "door", a: [200, 0], b: [300, 0] }, { kind: "door", a: [0, 200], b: [0, 400] }, { kind: "gate", a: [400, 1000], b: [1000, 1000] }, { kind: "window", a: [1000, 200], b: [1000, 300] }, { kind: "secret", a: [500, 0], b: [600, 0] }] };
  const t = Rn.openingsText(lay);
  assert.match(t, /^Exact openings \(grid squares, origin top-left of the map, x east, y south\): 3 doors, 1 window\. Render exactly these/);
  assert.match(t, /- CLOSED single door from grid corner \(2,0\) to \(3,0\)/);
  assert.match(t, /- CLOSED double door from grid corner \(0,2\) to \(0,4\)/);
  assert.match(t, /- CLOSED wide gate from grid corner \(4,10\) to \(10,10\)/);
  assert.match(t, /- CLOSED window/);
  assert.ok(!/\(5,0\)/.test(t), "secret doors are not listed");
  assert.equal(Rn.openingsText({ ...lay, walls: [] }), "");
  assert.match(Rn.sketchDescription({ gm: "inn", openings: t }), /^The place: inn\.\nExact openings/);
});

// ---------- tools ----------

await test("add_room: polygon and round rooms, absolute openings in the result, a name only (no walls, no 'not closed' error)", async () => {
  const { adapter } = fakeScene({ w: 30, h: 20 });
  let r = await run(adapter, "add_room", { name: "great hall", shape: "polygon", points: [[2, 2], [14, 2], [14, 8], [10, 12], [2, 12]], openings: [{ x: 8, y: 12, width: 2 }, { x: 12, y: 10, kind: "window" }] });
  assert.ok(r.ok, textOf(r));
  assert.match(textOf(r), /openings: window 11\.65,10\.35->12\.35,9\.65 \(\w+\); door 7,12->9,12 \(\w+\)/, "ends in reading order, sorted by place");
  r = await run(adapter, "add_room", { name: "tower", shape: "ellipse", x: 18, y: 2, w: 8, h: 8, openings: [{ x: 18, y: 6 }] });
  assert.match(textOf(r), /openings: door /);
  r = await run(adapter, "add_room", { name: "market square", x: 16, y: 12, w: 10, h: 6, walls: false });
  assert.match(textOf(r), /name only/);
  const m = await sq(adapter);
  const res = C.checkSketch(m);
  assert.ok(!codes(res).includes("room.open"), C.checkText(res));
  assert.ok(res.rooms.some((x) => x.name === "great hall") && res.rooms.some((x) => x.name === "tower"), C.checkText(res));
  assert.ok(m.walls.length > 20, "the tower is a ring of chords");
  assert.match(C.elementLines(m).map(([, l]) => l).join("\n"), /room "great hall" polygon points/);
  // a rect side opening still works and reports absolute coordinates
  r = await run(adapter, "add_room", { name: "pantry", x: 2, y: 14, w: 4, h: 4, openings: [{ side: "n", at: 1 }] });
  assert.match(textOf(r), /openings: door 3,14->4,14/);
});

await test("add_openings: absolute ends, 'already there' for a repeat, a gap is confirmed, a door on a curved wall", async () => {
  const { adapter } = fakeScene();
  await run(adapter, "add_room", { name: "hall", x: 1, y: 1, w: 8, h: 6 });
  let r = await run(adapter, "add_openings", { openings: [{ x: 5, y: 7 }] });
  assert.match(textOf(r), /door 4\.5,7->5\.5,7/);
  r = await run(adapter, "add_openings", { openings: [{ x: 5, y: 7 }] });
  assert.match(textOf(r), /already there/); assert.match(textOf(r), /no opening made/);
  r = await run(adapter, "add_openings", { openings: [{ x: 1, y: 3, kind: "gap" }] });
  assert.match(textOf(r), /gap 1,2\.5->1,3\.5 \(\w+\)/);
  r = await run(adapter, "add_openings", { openings: [{ x: 1, y: 3, kind: "gap" }] });
  assert.match(textOf(r), /already there/);
  await run(adapter, "add_walls", { arcs: [{ x: 15, y: 7, r: 3 }] });
  r = await run(adapter, "add_openings", { openings: [{ x: 18, y: 7 }] });
  assert.ok(r.ok, textOf(r)); assert.match(textOf(r), /door /);
});

await test("add_walls: smooth curves and arcs make short chords; kinds bars and gate", async () => {
  const { adapter } = fakeScene({ w: 30, h: 20 });
  const r = await run(adapter, "add_walls", { lines: [{ points: [[2, 2], [8, 5], [14, 2]], smooth: true }, { points: [[2, 15], [8, 15]], kind: "bars" }], arcs: [{ x: 22, y: 10, r: 4, from: 180, to: 360 }] });
  assert.ok(r.ok, textOf(r));
  const m = await sq(adapter);
  assert.ok(m.walls.filter((w) => w.kind === "wall").every((w) => G.dist(w.a, w.b) <= 1.05));
  assert.equal(m.walls.filter((w) => w.kind === "bars").length, 1);
  assert.ok(m.walls.some((w) => G.dist(w.a, [18, 10]) < 0.01 || G.dist(w.b, [18, 10]) < 0.01), "the arc starts at 180 degrees (west)");
});

await test("check: no false positives for a rug under a table, a well on a plaza, a crane over walls, an 8-square gate, chamfer pockets; real ones still caught", async () => {
  const { adapter } = fakeScene({ w: 40, h: 30 });
  await run(adapter, "add_room", { name: "hangar", x: 2, y: 8, w: 30, h: 18, openings: [{ side: "s", at: 10, width: 8, kind: "gate" }, { side: "n", at: 20 }] });
  // a chamfered control room on the hangar's top wall: its corner pieces close tiny triangles against the wall
  await run(adapter, "add_room", { name: "control room", shape: "polygon", points: [[10, 8], [10, 4], [20, 4], [20, 8], [19, 9], [11, 9]].slice(0, 4).concat([[20, 7.5], [19.5, 8], [10.5, 8], [10, 7.5]]).filter((p, i) => i < 3 || i > 3), walls: true });
  await run(adapter, "add_areas", { areas: [{ label: "rug", x: 4, y: 10, w: 4, h: 3 }, { label: "painted floor", shape: "polygon", points: [[14, 12], [22, 12], [22, 20], [14, 20]] }] });
  await run(adapter, "add_objects", { objects: [{ label: "table", x: 5, y: 11, w: 2, h: 1 }, { label: "mech", x: 16, y: 14, w: 4, h: 4 }, { label: "gantry crane", x: 1, y: 12, w: 32, h: 1, layer: "overhead" }, { label: "tool chest", x: 25, y: 10, w: 2, h: 2 }, { label: "spanner", x: 25.5, y: 10.5, w: 0.5, h: 0.5 }] });
  await run(adapter, "add_openings", { openings: [{ x: 15, y: 4 }] });
  const res = C.checkSketch(await sq(adapter));
  for (const c of ["object.overlap", "object.wall", "door.wide", "room.pocket"]) assert.ok(!codes(res).includes(c), `${c}:\n${C.checkText(res)}`);
  // real problems: two tables overlapping, a 4-square plain door, a Polish label, a lamp in a pocket
  await run(adapter, "add_objects", { objects: [{ label: "bench", x: 5.5, y: 11.5, w: 2, h: 1 }, { label: "stół", x: 28, y: 20, w: 2, h: 1 }] });
  await run(adapter, "add_openings", { openings: [{ x: 32, y: 15, width: 4 }] });
  const res2 = C.checkSketch(await sq(adapter));
  for (const c of ["object.overlap", "door.wide", "label.lang"]) assert.ok(codes(res2).includes(c), `${c}:\n${C.checkText(res2)}`);
});

await test("check: identical copies are flagged (a village of identical huts), varied houses are not", async () => {
  const { adapter } = fakeScene({ w: 40, h: 30 });
  for (const [x, y] of [[2, 2], [12, 2], [22, 2], [2, 14]]) await run(adapter, "add_room", { name: "hut", x, y, w: 6, h: 4, openings: [{ side: "s" }] });
  assert.ok(codes(C.checkSketch(await sq(adapter))).includes("shape.copies"));
  const b = fakeScene({ w: 40, h: 30 }).adapter;
  await run(b, "add_room", { name: "long house", x: 2, y: 2, w: 9, h: 4, openings: [{ side: "s" }] });
  await run(b, "add_room", { name: "round hut", shape: "ellipse", x: 14, y: 2, w: 5, h: 5, openings: [{ x: 16.5, y: 7 }] });
  await run(b, "add_room", { name: "farmstead", shape: "polygon", points: [[2, 12], [10, 12], [10, 15], [6, 15], [6, 19], [2, 19]], openings: [{ x: 4, y: 19 }] });
  assert.ok(!codes(C.checkSketch(await sq(b))).includes("shape.copies"));
});

await test("auto_fix: merges near-miss ends, straightens, seats a loose door, gives a doorless room a door and the building an entrance; reports before -> after", async () => {
  const { adapter } = fakeScene({ w: 24, h: 16 });
  // a hall whose corner almost meets (0.2 gap) and whose east wall is a little crooked; a store room with no door
  await run(adapter, "add_walls", { lines: [{ points: [[2, 2], [12, 2], [12.15, 10], [2, 10], [2, 2.2]] }] });
  await run(adapter, "add_room", { name: "store room", x: 12, y: 2, w: 5, h: 5 });
  await run(adapter, "add_room", { name: "hall", x: 2, y: 2, w: 10, h: 8, walls: false });
  await run(adapter, "add_walls", { lines: [{ points: [[5, 10.3], [6, 10.3]], kind: "door" }] });   // a door beside the wall
  const before = C.checkSketch(await sq(adapter));
  assert.ok(before.errors > 0, C.checkText(before));
  const r = await run(adapter, "auto_fix", {});
  assert.ok(r.ok, textOf(r));
  assert.match(textOf(r), /was \d+\/\d+/);
  const after = C.checkSketch(await sq(adapter));
  assert.equal(after.errors, 0, `${textOf(r)}\n${C.checkText(after)}`);
  assert.ok(after.rooms.every((x) => x.reachable), C.checkText(after));
  assert.ok(!codes(after).includes("room.noEntrance"), C.checkText(after));
  // a second run has nothing left to do
  assert.match(textOf(await run(adapter, "auto_fix", {})), /nothing changed/);
});

await test("live findings: a road may run off the map edge; auto_fix keeps a deliberately slanted fence and a round tower's chords", async () => {
  const { adapter } = fakeScene({ w: 40, h: 30 });
  await run(adapter, "add_areas", { areas: [{ label: "dirt road", shape: "path", points: [[0, 16], [9, 14], [18, 17], [28, 15], [40, 16]], width: 2, smooth: true }] });
  await run(adapter, "add_objects", { objects: [{ label: "crate", x: 39.5, y: 2, w: 1, h: 1 }] });
  const res = C.checkSketch(await sq(adapter));
  assert.deepEqual(res.issues.filter((x) => x.code === "object.outside").map((x) => x.msg.match(/"(.+?)"/)[1]), ["crate"], C.checkText(res));
  await run(adapter, "add_walls", { lines: [{ points: [[2.5, 19.5], [11.5, 19], [12.5, 26.5], [3.5, 27.5]], kind: "low", closed: true }] });
  assert.match(textOf(await run(adapter, "add_openings", { openings: [{ x: 7, y: 19.25, kind: "gap" }, { x: 7, y: 19.25, kind: "gap" }] })), /^1 opening\(s\)[\s\S]*the same as an earlier one in this call/);
  await run(adapter, "add_room", { name: "watchtower", shape: "ellipse", x: 33, y: 8.5, w: 5, h: 5, openings: [{ x: 35.5, y: 13.5 }] });
  const before = (await sq(adapter)).walls.map((w) => `${w.a}|${w.b}`).sort();
  const r = await run(adapter, "auto_fix", { entrance: false, rooms: false });
  assert.deepEqual((await sq(adapter)).walls.map((w) => `${w.a}|${w.b}`).sort(), before, textOf(r));
});

await test("auto_fix: revert-if-worse (a step that makes the check worse is not kept) and entrance: false keeps a vault sealed", async () => {
  const m = { w: 10, h: 10, walls: [], lights: [], objects: [], rooms: [] };
  const a = C.checkSketch(m), b = { ...a, errors: a.errors + 1 };
  assert.equal(AF.worse(b, a), true); assert.equal(AF.worse(a, b), false); assert.equal(AF.worse(a, a), false);
  const { adapter } = fakeScene();
  await run(adapter, "add_room", { name: "vault", x: 2, y: 2, w: 4, h: 4 });
  await run(adapter, "add_room", { name: "antechamber", x: 6, y: 2, w: 4, h: 4 });
  const r = await run(adapter, "auto_fix", { entrance: false });
  const after = C.checkSketch(await sq(adapter));
  assert.ok(after.rooms.every((x) => x.reachable), `${textOf(r)}\n${C.checkText(after)}`);
  assert.ok(codes(after).includes("room.noEntrance"), "sealed: no door to the outside was added");
});

await test("edit_elements: layer and blocking change; English warning on a Polish label", async () => {
  const { adapter } = fakeScene();
  await run(adapter, "add_objects", { objects: [{ label: "crates", x: 2, y: 2, w: 2, h: 2 }] });
  let m = await sq(adapter);
  assert.equal(m.objects[0].block, "low");
  const r = await run(adapter, "edit_elements", { edits: [{ ref: m.objects[0].ref, block: "solid", label: "skrzynia na łupy" }] });
  assert.match(textOf(r), /not English/);
  m = await sq(adapter);
  assert.equal(m.objects[0].block, "solid");
  assert.match(C.elementLines(m)[0][1], /\[blocks solid\]/);
});

// ---------- prompt and cost ----------

await test("agent guide: English labels, organic shapes, resize first, ambiguity, density and lighting rules, the new tools", () => {
  const all = Pr.SKETCH_RULES + Pr.SKETCH_GUIDE;
  for (const w of ["always ENGLISH", "ORGANIC", "identical copies", "resize_scene", "ambiguous wish", "per 100 squares", "lit only by their own light sources", "auto_fix", "add_areas", "overhead", "gate", "bars", "SAME LANGUAGE AS THE GM'S LATEST MESSAGE"]) assert.ok(all.includes(w), w);
  assert.ok(!/Polish: "stół"/.test(all), "no Polish label examples any more");
  for (const n of ["add_areas", "auto_fix"]) assert.ok(T.TOOL_NAMES.includes(n));
});

await test("cost: calibrated to the measured ~900 output tokens per request; the conversation's own averages replace the table", () => {
  assert.equal(Co.TYPICAL.outPerRequest, 900);
  const base = { model: "claude-sonnet-5-5", prefixTokens: 6000, sketchTokens: 600 };
  const now = Co.typicalMessageCost(base);
  const old = Co.typicalMessageCost(base, { ...Co.TYPICAL, outPerRequest: 2500 });
  assert.ok(now.usd < old.usd * 0.75, `${now.usd} vs ${old.usd}`);
  const rec = { turns: [{ requests: 4, usd: 0.05, usage: { output: 2400 } }, { requests: 6, usd: 0.08, usage: { output: 4200 } }] };
  const ob = Co.observedOf(rec);
  assert.deepEqual(ob, { outPerRequest: 660, requests: 5, messages: 2 });
  const cal = Co.typicalMessageCost({ ...base, observed: ob });
  assert.ok(cal.parts.observed && cal.parts.outPerRequest === 660 && cal.low < cal.usd && cal.usd < cal.high);
  assert.equal(Co.observedOf({ turns: [] }), null);
  assert.deepEqual(Co.perMessage(rec), { n: 2, avg: 0.065, last: 0.08 });
});

console.log(`${passed} sketch v2 tests passed`);
