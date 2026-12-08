// Sketch agent (scripts/sketch/agent/): tool schemas, the wall planner, the architecture check, every tool run on a fake
// scene, undo, the sketch block, the cost estimate, and the whole harness loop with a scripted fake model issuing real
// tool calls (image tool result included). No Foundry, no network, no paid calls. Run: node dev/test-sketch-agent.mjs
import assert from "node:assert/strict";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true } };

const G = await import("../scripts/sketch/agent/geometry.mjs");
const C = await import("../scripts/sketch/agent/check.mjs");
const T = await import("../scripts/sketch/agent/tools.mjs");
const J = await import("../scripts/sketch/agent/journal.mjs");
const Pk = await import("../scripts/sketch/agent/pack.mjs");
const Pr = await import("../scripts/sketch/agent/prompt.mjs");
const Co = await import("../scripts/sketch/agent/cost.mjs");
const Ly = await import("../scripts/sketch/sketch-layout.mjs");
const Rn = await import("../scripts/sketch/sketch-render.mjs");
const A = await import("../scripts/anthropic/index.mjs");
const H = await import("../scripts/build/harness.mjs");
const SS = await import("../scripts/build/session-store.mjs");
const SY = await import("../scripts/build/sheet-sync.mjs");
const FM = await import("./fixtures/fake-model.mjs");
const AL = await import("../scripts/sketch/agent/agent-lang.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

// ---------- a fake scene + adapter (the tools.mjs adapter contract) ----------

let idSeq = 0;
const newId = () => `id${String(++idSeq).padStart(4, "0")}abcdefghij`.slice(0, 16);
const COLL = { Wall: "walls", AmbientLight: "lights", Drawing: "drawings", Tile: "tiles" };
const setPath = (o, path, v) => { const ks = path.split("."); let x = o; for (const k of ks.slice(0, -1)) x = (x[k] ??= {}); x[ks.at(-1)] = v; };

function fakeScene({ w = 20, h = 14, size = 100, pad = 100 } = {}) {
  const scene = {
    uuid: `Scene.fake${++idSeq}`, name: "Karczma",
    dimensions: { sceneX: pad, sceneY: pad, sceneWidth: w * size, sceneHeight: h * size, size, distance: 5 },
    grid: { size, distance: 5, units: "ft", type: 1 },
    walls: [], lights: [], drawings: [], tiles: []
  };
  const adapter = {
    layout: async () => Ly.readLayout(scene),
    create: async (cls, data, { keepId = false } = {}) => data.map((d) => { const doc = { ...structuredClone(d), _id: keepId && d._id ? d._id : newId() }; scene[COLL[cls]].push(doc); return doc._id; }),
    update: async (cls, changes) => {
      for (const ch of changes) {
        const doc = scene[COLL[cls]].find((x) => x._id === ch._id);
        if (!doc) continue;
        for (const [k, v] of Object.entries(ch)) if (k !== "_id") { if (k.includes(".")) setPath(doc, k, v); else doc[k] = structuredClone(v); }
      }
    },
    remove: async (cls, ids) => { scene[COLL[cls]] = scene[COLL[cls]].filter((x) => !ids.includes(x._id)); },
    snapshot: async (cls, ids) => scene[COLL[cls]].filter((x) => ids.includes(x._id)).map((x) => structuredClone(x)),
    render: async () => ({ data: TINY_PNG, mediaType: "image/png", width: 640, height: 448 }),
    resize: async (W, Hh) => { scene.dimensions.sceneWidth = W * size; scene.dimensions.sceneHeight = Hh * size; return { ok: true }; }
  };
  return { scene, adapter };
}
// a PNG header claiming 640 x 448 (enough for pngSize; the fake model never decodes it)
const TINY_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]), Buffer.from([0, 0, 2, 128, 0, 0, 1, 192, 8, 6, 0, 0, 0])]).toString("base64");

const run = (adapter, name, input, journal) => T.runSketchTool(name, input, { adapter, journal });
const sq = async (adapter) => C.toSquares(await adapter.layout());
const textOf = (r) => (typeof r.modelContent === "string" ? r.modelContent : r.modelContent.filter((b) => b.type === "text").map((b) => b.text).join("\n"));

// ---------- schemas and prompts ----------

await test("tool schemas: sorted unique names, objects closed (additionalProperties false), required keys exist, transport accepts them, no world data", () => {
  const defs = T.toolDefs();
  const names = defs.map((d) => d.name);
  assert.deepEqual(names, [...names].sort());
  assert.equal(new Set(names).size, names.length);
  assert.equal(names.length, 11);
  const walk = (s, path) => {
    if (s.type === "object") {
      assert.equal(s.additionalProperties, false, `${path} must be closed`);
      for (const r of s.required ?? []) assert.ok(r in (s.properties ?? {}), `${path}: required ${r} missing in properties`);
      for (const [k, v] of Object.entries(s.properties ?? {})) walk(v, `${path}.${k}`);
    }
    if (s.type === "array") { assert.ok(s.items, `${path}: array without items`); walk(s.items, `${path}[]`); }
  };
  for (const d of defs) { assert.ok(d.description.length > 30, d.name); assert.equal(d.strict, undefined); walk(d.input_schema, d.name); }
  assert.ok(A.canonicalTools(defs).length === defs.length);
  assert.equal(JSON.stringify(T.toolDefs()), JSON.stringify(defs), "static: two calls give the same bytes");
});

await test("prompts: no sheet tag in system parts (the transport refuses one), the harness takes the pack's own rules", () => {
  assert.doesNotThrow(() => A.buildSystem({ rules: Pr.SKETCH_RULES, digest: Pr.SKETCH_GUIDE }));
  assert.ok(!/<\s*sheet/i.test(Pr.SKETCH_RULES + Pr.SKETCH_GUIDE));
  assert.equal(H.systemOf({ rules: Pr.SKETCH_RULES, rulesDigest: "d" }).rules, Pr.SKETCH_RULES);
  assert.ok(H.systemOf({ rulesDigest: "d" }).rules.startsWith("You are the character and item builder"), "no own rules -> the builder's");
  assert.ok(/never paint/i.test(Pr.SKETCH_RULES));
});

// ---------- geometry ----------

await test("planner: a shared wall is reused, never doubled; a door cuts the wall it lies on; gap leaves it open", () => {
  const ex = [{ id: "w1", kind: "wall", a: [5, 0], b: [5, 6] }];
  const p1 = G.planPieces(ex, [{ a: [5, 0], b: [5, 6], kind: "wall" }]);
  assert.equal(p1.create.length, 0); assert.equal(p1.skipped, 1);
  const p2 = G.planPieces(ex, [{ a: [5, -2], b: [5, 8], kind: "wall" }]);
  assert.deepEqual(p2.create.map((w) => [w.a, w.b]), [[[5, -2], [5, 0]], [[5, 6], [5, 8]]]);
  const p3 = G.planPieces(ex, [{ a: [5, 2], b: [5, 3], kind: "door" }]);
  assert.deepEqual(p3.remove, ["w1"]);
  assert.deepEqual(p3.create.map((w) => `${w.kind} ${w.a}-${w.b}`).sort(), ["door 5,2-5,3", "wall 5,0-5,2", "wall 5,3-5,6"]);
  const p4 = G.planPieces(ex, [{ a: [5, 2], b: [5, 3], kind: "gap" }]);
  assert.equal(p4.create.filter((w) => w.kind === "gap").length, 0);
  assert.equal(p4.create.length, 2);
  // a room's own door on a side planned in the same call
  const rp = G.roomPieces({ x: 0, y: 0, w: 4, h: 3 }, { openings: [{ side: "s", at: 1, width: 1, kind: "door" }] });
  const p5 = G.planPieces([], rp.pieces);
  assert.equal(p5.create.filter((w) => w.kind === "door").length, 1);
  assert.equal(p5.create.filter((w) => w.kind === "wall").length, 5);
  assert.ok(G.roomPieces({ x: 0, y: 0, w: 4, h: 3 }, { openings: [{ side: "n", at: 3.5, width: 1 }] }).errors.length);
});

await test("geometry: rotated rects, polygon overlap and segment hits", () => {
  const r = G.rectCorners({ x: 0, y: 0, w: 2, h: 2, rotation: 45 });
  assert.ok(Math.abs(G.dist(r[0], [1, 1]) - Math.SQRT2) < 1e-9);
  const a = G.shapePoly({ shape: "rect", x: 0, y: 0, w: 2, h: 2 }), b = G.shapePoly({ shape: "rect", x: 1, y: 1, w: 2, h: 2 }), c = G.shapePoly({ shape: "rect", x: 2, y: 0, w: 2, h: 2 });
  assert.ok(G.polysOverlap(a, b));
  assert.ok(!G.polysOverlap(G.shapePoly({ shape: "rect", x: 0, y: 0, w: 2, h: 2 }, 0.1), G.shapePoly({ shape: "rect", x: 2, y: 0, w: 2, h: 2 }, 0.1)), "touching is not overlapping after the inset");
  assert.ok(G.segHitsPoly([1, -1], [1, 3], a));
  assert.ok(!G.segHitsPoly([5, -1], [5, 3], c));
});

// ---------- the check ----------

await test("check: two closed rooms with a door between them and one to the outside -> no errors, rooms named", async () => {
  const { adapter } = fakeScene();
  await run(adapter, "add_room", { name: "sala", x: 1, y: 1, w: 8, h: 6, openings: [{ side: "s", at: 3, kind: "door" }] });
  await run(adapter, "add_room", { name: "kuchnia", x: 9, y: 1, w: 5, h: 6, openings: [{ side: "w", at: 2, kind: "door" }] });
  const res = C.checkSketch(await sq(adapter));
  assert.equal(res.errors, 0, C.checkText(res));
  assert.deepEqual(res.rooms.map((r) => r.name).sort(), ["kuchnia", "sala"]);
  assert.ok(res.rooms.every((r) => r.reachable));
  const m = await sq(adapter);
  // the shared wall x=9 exists once (no overlap warning) and carries the door
  assert.ok(!res.issues.some((x) => x.code === "wall.overlap"), C.checkText(res));
  assert.equal(m.walls.filter((w) => w.kind === "door").length, 2);
  assert.ok(m.walls.some((w) => w.kind === "door" && w.a[0] === 9 && w.b[0] === 9));
});

await test("check: a wall gap, an unreachable room, a free door, objects across walls / overlapping / in a doorway, a light on a wall", async () => {
  const { adapter } = fakeScene();
  await run(adapter, "add_room", { name: "sala", x: 1, y: 1, w: 6, h: 5, openings: [{ side: "s", at: 2, kind: "door" }] });
  await run(adapter, "add_room", { name: "skarbiec", x: 7, y: 1, w: 4, h: 5 });                // no door: unreachable
  await run(adapter, "add_walls", { lines: [{ points: [[13, 1], [17, 1], [17, 5]] }] });        // an open corner
  await run(adapter, "add_room", { name: "szopa", x: 12, y: 8, w: 4, h: 4, sides: ["n", "e", "s"] }); // a side missing
  await run(adapter, "add_walls", { lines: [{ points: [[2, 10], [3, 10]], kind: "door" }] });   // a door in no wall
  await run(adapter, "add_objects", { objects: [
    { label: "ława", x: 5.5, y: 2, w: 3, h: 1 },             // across the x=7 wall
    { label: "stół", x: 2, y: 2, w: 2, h: 1 }, { label: "dywan", x: 2.5, y: 2.5, w: 2, h: 1 },
    { label: "beczka", x: 3, y: 5.2, w: 1, h: 0.7 }          // in front of the sala door (3..4, y 6)
  ] });
  await run(adapter, "add_lights", { lights: [{ x: 1, y: 3 }] });
  const res = C.checkSketch(await sq(adapter));
  const codes = res.issues.map((x) => x.code);
  for (const c of ["room.unreachable", "room.open", "door.free", "object.wall", "object.overlap", "object.door", "light.wall", "wall.end"]) assert.ok(codes.includes(c), `${c} missing:\n${C.checkText(res)}`);
  assert.ok(!res.ok);
  const txt = C.checkText(res);
  assert.match(txt, /skarbiec/); assert.match(txt, /szopa/);
});

await test("check: two names in one area, a tiny pocket, and no entrance from outside", async () => {
  const { adapter } = fakeScene();
  await run(adapter, "add_room", { name: "piwnica", x: 1, y: 1, w: 6, h: 4 });
  await run(adapter, "add_room", { name: "spiżarnia", x: 7, y: 1, w: 3, h: 4, openings: [{ side: "w", at: 1, kind: "door" }] });
  await run(adapter, "add_objects", { objects: [{ label: "x", x: 20, y: 1, w: 1, h: 1 }] });
  await run(adapter, "add_walls", { lines: [{ points: [[2, 6], [2.5, 6], [2.5, 6.5], [2, 6.5]], closed: true }] });
  const lay = await adapter.layout();
  // a second name inside piwnica
  await adapter.create("Drawing", [Ly.roomData({ label: "loch", x: 300, y: 300, w: 100, h: 100 })]);
  const res = C.checkSketch(await sq(adapter));
  const codes = res.issues.map((x) => x.code);
  assert.ok(codes.includes("room.noEntrance"), C.checkText(res));
  assert.ok(codes.includes("room.twoNames"), C.checkText(res));
  assert.ok(codes.includes("room.pocket"), C.checkText(res));
  assert.ok(codes.includes("object.outside"));
  assert.ok(lay.rooms.length === 2);
});

// ---------- tools on a fake scene ----------

await test("tools: add_openings snaps to the nearest wall and splits it; edit moves / renames / changes kind; remove by ref and by area", async () => {
  const { adapter } = fakeScene();
  await run(adapter, "add_room", { name: "sala", x: 1, y: 1, w: 8, h: 6 });
  await run(adapter, "add_room", { name: "kuchnia", x: 9, y: 1, w: 5, h: 6 });
  let r = await run(adapter, "add_openings", { openings: [{ x: 9.2, y: 4 }, { x: 4, y: 1, kind: "window", width: 2 }, { x: 4, y: 3.5 }] });
  assert.ok(r.ok, textOf(r));
  let m = await sq(adapter);
  assert.equal(m.walls.filter((w) => w.kind === "door").length, 1);
  assert.equal(m.walls.filter((w) => w.kind === "window").length, 1);
  assert.match(textOf(r), /no wall within/);
  assert.equal(C.checkSketch(m).errors, 0, C.checkText(C.checkSketch(m)));
  // objects and lights, then edits
  await run(adapter, "add_objects", { objects: [{ label: "stół", x: 3, y: 3, w: 2, h: 1 }, { label: "studnia", shape: "ellipse", x: 15, y: 9, w: 2, h: 2 }] });
  await run(adapter, "add_lights", { lights: [{ x: 2, y: 2, color: "#ffb347" }] });
  m = await sq(adapter);
  const table = m.objects.find((o) => o.label === "stół"), light = m.lights[0], room = m.rooms.find((x) => x.label === "sala");
  const door = m.walls.find((w) => w.kind === "door");
  r = await run(adapter, "edit_elements", { edits: [{ ref: table.ref, dx: 1, label: "długi stół", w: 3 }, { ref: light.ref, x: 5, y: 5, dim: 6 }, { ref: room.ref, label: "sala główna" }, { ref: door.ref, kind: "secret" }, { ref: "nope" }] });
  assert.match(textOf(r), /no element "nope"/);
  m = await sq(adapter);
  const t2 = m.objects.find((o) => o.id === table.id);
  assert.deepEqual([t2.label, t2.x, t2.w], ["długi stół", 4, 3]);
  assert.deepEqual([m.lights[0].x, m.lights[0].y, m.lights[0].dim], [5, 5, 6]);
  assert.ok(m.rooms.some((x) => x.label === "sala główna"));
  assert.equal(m.walls.find((w) => w.id === door.id).kind, "secret");
  // remove: by ref, by area
  r = await run(adapter, "remove_elements", { refs: [m.lights[0].ref] });
  assert.match(textOf(r), /removed 1/);
  r = await run(adapter, "remove_elements", { area: { x: 14.5, y: 8.5, w: 3, h: 3 } });
  m = await sq(adapter);
  assert.ok(!m.objects.some((o) => o.label === "studnia"));
  // all
  r = await run(adapter, "remove_elements", { all: true });
  m = await sq(adapter);
  assert.equal(m.walls.length + m.objects.length + m.lights.length + m.rooms.length, 0);
});

await test("tools: bad inputs come back as ok:false texts, never a throw; resize only on an empty sketch", async () => {
  const { adapter, scene } = fakeScene();
  for (const [n, i] of [["add_room", { x: 1 }], ["add_objects", { objects: [{ x: 1 }] }], ["add_walls", { lines: [{ points: [[1, 1]] }] }], ["add_lights", { lights: [{}] }], ["add_openings", { openings: [] }], ["nope", {}]]) {
    const r = await run(adapter, n, i);
    assert.equal(r.ok, false, n); assert.match(textOf(r), /^Not done/);
  }
  let r = await run(adapter, "resize_scene", { w: 30, h: 20 });
  assert.ok(r.ok); assert.equal(scene.dimensions.sceneWidth, 3000);
  await run(adapter, "add_room", { x: 1, y: 1, w: 3, h: 3 });
  r = await run(adapter, "resize_scene", { w: 10, h: 10 });
  assert.equal(r.ok, false);
});

await test("tools: read_sketch / check_sketch texts, view_sketch returns a text + base64 image block the harness passes through", async () => {
  const { adapter } = fakeScene();
  await run(adapter, "add_room", { name: "sala", x: 1, y: 1, w: 4, h: 4, openings: [{ side: "e" }] });
  const rd = await run(adapter, "read_sketch", {});
  assert.match(textOf(rd), /scene 20 x 14 squares/); assert.match(textOf(rd), /room "sala"/);
  const ck = await run(adapter, "check_sketch", {});
  assert.match(textOf(ck), /0 error/);
  const v = await run(adapter, "view_sketch", {});
  const blocks = H.toolResultContent(v);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[1].type, "image"); assert.equal(blocks[1].source.media_type, "image/png");
  assert.deepEqual(A.pngSize(blocks[1].source.data), { width: 640, height: 448 });
  // estimate: the picture counts by pixels (~382 tokens), not by its base64 text
  const est = A.estimateJsonTokens({ m: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: blocks }] }] });
  assert.ok(est > 382 && est < 500, String(est));
  assert.equal(A.imageTokens(1568, 1568) <= Math.ceil(1_150_000 / 750) + 1, true);
  // bad blocks are dropped
  assert.equal(H.toolResultContent({ modelContent: [{ type: "image", source: { type: "url", url: "http://x" } }] }), "(empty result)");
});

// ---------- undo ----------

await test("journal: undo of one GM message takes back creates, cuts (re-created with their ids) and edits", async () => {
  const { adapter, scene } = fakeScene();
  const jr = J.createJournal();
  const key = scene.uuid;
  jr.begin(key, "first");
  await run(adapter, "add_room", { name: "sala", x: 1, y: 1, w: 6, h: 5 }, jr.recorder(key));
  jr.end(key);
  const before = JSON.stringify(await sq(adapter));
  jr.begin(key, "second");
  const m = await sq(adapter);
  await run(adapter, "add_openings", { openings: [{ x: 7, y: 3 }] }, jr.recorder(key));
  await run(adapter, "edit_elements", { edits: [{ ref: m.rooms[0].ref, label: "hala" }] }, jr.recorder(key));
  await run(adapter, "add_objects", { objects: [{ label: "stół", x: 2, y: 2, w: 2, h: 1 }] }, jr.recorder(key));
  jr.end(key);
  assert.notEqual(JSON.stringify(await sq(adapter)), before);
  const u = await jr.undo(key, adapter);
  assert.ok(u.ok && u.undone > 0);
  const norm = (m) => JSON.stringify(["walls", "lights", "objects", "rooms"].map((k) => [...m[k]].sort((a, b) => (a.id < b.id ? -1 : 1))));
  assert.equal(norm(await sq(adapter)), norm(JSON.parse(before)));
  assert.ok(jr.canUndo(key));
  await jr.undo(key, adapter);
  assert.equal((await sq(adapter)).walls.length, 0);
  assert.equal((await jr.undo(key, adapter)).ok, false);
});

// ---------- the sketch block ----------

await test("snapshot: header + one line per element keyed by id; a later change is a small sheet_update", async () => {
  const { adapter, scene } = fakeScene();
  await run(adapter, "add_room", { name: "sala", x: 1, y: 1, w: 4, h: 3 });
  const s1 = Pk.sketchSnapshot(await adapter.layout(), scene.uuid);
  assert.match(s1.text, /^<sheet doc="Scene\.fake\d+" kind="sketch">/);
  assert.match(s1.text, /scene 20 x 14 squares/);
  assert.equal(s1.lines.size, 1 + 4 + 1);
  const d1 = SY.decideSheetBlock(null, s1);
  await run(adapter, "add_lights", { lights: [{ x: 2, y: 2 }] });
  const s2 = Pk.sketchSnapshot(await adapter.layout(), scene.uuid);
  const d2 = SY.decideSheetBlock(d1.held, s2);
  assert.equal(d2.kind, "update"); assert.match(d2.text, /\+ \w+ light 2,2/);
  const empty = Pk.sketchSnapshot(await fakeScene().adapter.layout(), "x");
  assert.match(empty.text, /the sketch is empty/);
});

await test("layout + render: rooms are their own kind (never objects), drawn as grey words; the legend and description name them", async () => {
  const d = Ly.roomData({ label: "kuchnia", x: 100, y: 100, w: 400, h: 300 });
  assert.equal(d.flags["moinens-ai-gen"].sketchRoom.label, "kuchnia");
  assert.equal(Ly.objectOf(d, "Drawing"), null);
  const scene = { dimensions: { sceneX: 0, sceneY: 0, sceneWidth: 1000, sceneHeight: 800, size: 100, distance: 5 }, grid: { size: 100, distance: 5, type: 1 }, walls: [], lights: [], drawings: [{ _id: "r1", ...d }], tiles: [] };
  const lay = Ly.readLayout(scene);
  assert.equal(lay.objects.length, 0); assert.equal(lay.rooms.length, 1);
  assert.deepEqual(Ly.roomList(lay), ["kuchnia"]);
  const ops = Rn.schematicOps(lay, { outW: 1000, outH: 800, k: 1, ox: 0, oy: 0, cw: 1000, ch: 800, rect: lay.rect }).ops;
  const t = ops.find((o) => o.op === "text" && o.text === "kuchnia");
  assert.ok(t && t.italic && t.color === Rn.COLORS.roomText);
  assert.ok(!ops.some((o) => o.op === "shape" && o.id === "r1"));
  // an object under the top spot pushes the name to the next free spot (the middle)
  const lay3 = Ly.readLayout({ ...scene, drawings: [{ _id: "r1", ...d }, { _id: "o1", ...Ly.placeholderData({ label: "piec", x: 200, y: 100, w: 200, h: 100 }) }] });
  const t3 = Rn.schematicOps(lay3, { outW: 1000, outH: 800, k: 1, ox: 0, oy: 0, cw: 1000, ch: 800, rect: lay3.rect }).ops.find((o) => o.op === "text" && o.text === "kuchnia");
  assert.equal(t3.cy, 250, "the middle of the room (y 100 + 300 / 2)");
  assert.match(Rn.SKETCH_PROMPT, /grey italic word/);
  assert.match(Rn.sketchDescription({ rooms: ["kuchnia", "sala"] }), /Rooms named on the plan \(grey words\): kuchnia, sala/);
  // stored (put away by a painting) rooms come back through extraObjects
  const lay2 = Ly.readLayout({ ...scene, drawings: [] }, { extraObjects: [{ documentName: "Drawing", data: d }] });
  assert.equal(lay2.rooms.length, 1); assert.ok(lay2.rooms[0].stored);
});

// ---------- cost ----------

await test("cost: a typical message on Sonnet 5.5 is cents, Opus costs more, a warm prefix less", () => {
  const defs = T.toolDefs();
  const prefixTokens = Co.prefixTokensOf({ tools: defs, rules: Pr.SKETCH_RULES, digest: Pr.SKETCH_GUIDE });
  assert.ok(prefixTokens > 3000 && prefixTokens < 9000, String(prefixTokens));
  const s = Co.typicalMessageCost({ model: "claude-sonnet-5-5", prefixTokens, sketchTokens: 600 });
  const o = Co.typicalMessageCost({ model: "claude-opus-5-5", prefixTokens, sketchTokens: 600 });
  const w = Co.typicalMessageCost({ model: "claude-sonnet-5-5", prefixTokens, sketchTokens: 600, warmPrefix: true });
  assert.ok(s.usd > 0.05 && s.usd < 0.4, JSON.stringify(s));
  assert.ok(o.usd > s.usd && w.usd < s.usd && s.low < s.usd && s.usd < s.high);
  console.log(`     prefix ~${prefixTokens} tokens; typical Sonnet 5.5 message ${s.usd} (3-8 requests ${s.low}-${s.high}); Opus 5.5 ${o.usd}`);
});

await test("strings: every key in EN and PL, Polish keeps the {fields}", () => {
  const { EN, PL } = AL.STRINGS;
  assert.deepEqual(Object.keys(EN).sort(), Object.keys(PL).sort());
  for (const k of Object.keys(EN)) assert.deepEqual((EN[k].match(/\{\w+\}/g) ?? []).sort(), (PL[k].match(/\{\w+\}/g) ?? []).sort(), k);
  for (const n of T.TOOL_NAMES) assert.ok(EN[`MAIG.SketchAgent.Tool.${n}`], n);
});

// ---------- the whole loop: harness + sketch pack + scripted fake model ----------

await test("harness loop: a scripted model builds an inn with real tool calls; the scene gets the layout; caps, cost and history hold", async () => {
  const { scene, adapter } = fakeScene({ w: 24, h: 16 });
  const journal = J.createJournal();
  const pack = Pk.createSketchPack({ adapterFor: () => adapter, journal });
  const plan = [
    { text: "Buduję karczmę.", tools: [
      { id: "t1", name: "add_room", input: { name: "sala", x: 1, y: 1, w: 12, h: 9, openings: [{ side: "s", at: 5, width: 2, kind: "door" }, { side: "n", at: 3, kind: "window" }] } },
      { id: "t2", name: "add_room", input: { name: "kuchnia", x: 13, y: 1, w: 6, h: 5, openings: [{ side: "w", at: 2, kind: "door" }] } },
      { id: "t3", name: "add_room", input: { name: "schody", x: 13, y: 6, w: 6, h: 4, openings: [{ side: "w", at: 1, kind: "door" }] } }
    ] },
    { tools: [
      { id: "t4", name: "add_objects", input: { objects: [{ label: "kominek", x: 1, y: 4, w: 1, h: 2 }, { label: "stół z ławami", x: 4, y: 4, w: 3, h: 2 }, { label: "lada", x: 9, y: 2, w: 3, h: 1 }, { label: "piec", x: 16, y: 1, w: 2, h: 1 }, { label: "schody", x: 16, y: 7, w: 2, h: 2 }] } },
      { id: "t5", name: "add_lights", input: { lights: [{ x: 2, y: 5, bright: 2, dim: 6, color: "#ffb347" }, { x: 15, y: 3 }] } }
    ] },
    { tools: [{ id: "t6", name: "check_sketch", input: {} }, { id: "t7", name: "view_sketch", input: {} }] },
    { text: "Zbudowano karczmę: sala z kominkiem, kuchnia i klatka schodowa. Piętro najlepiej na osobnym poziomie." }
  ];
  const fake = FM.fakeModel(() => FM.reply(plan.shift() ?? { text: "Dobrze." }));
  const logged = [];
  let reserved = 0, recorded = 0;
  const harness = H.createHarness({
    getPack: () => pack, getApiKey: () => "test-placeholder-not-a-key",
    settings: () => ({ model: "claude-sonnet-5-5", effort: "medium", maxCostPerMessage: 0.5 }),
    limits: { reserve: (usd) => { reserved += usd; return () => {}; }, record: async (usd) => { recorded += usd; } },
    log: async (e) => { logged.push(e); }, store: SS.createSessionStore({ indexedDB: null }), worldId: () => "w", fetchImpl: fake
  });
  const s = await harness.openSession(scene);
  journal.begin(scene.uuid, "inn");
  const sum = await s.send("Karczma na rozstajach: sala z kominkiem, kuchnia, schody na piętro.");
  journal.end(scene.uuid);
  assert.equal(sum.ok, true, JSON.stringify(sum));
  assert.equal(sum.requests, 4); assert.equal(sum.toolCalls, 7);
  const calls1 = [...fake.calls];
  assert.match(sum.text, /Zbudowano karczmę/);
  assert.deepEqual(sum.progress, ["Buduję karczmę."]);
  // the requests: own rules, sketch block first, tool results incl. the picture
  const b0 = calls1[0].body;
  assert.equal(b0.system[0].text, Pr.SKETCH_RULES);
  assert.equal(b0.model, "claude-sonnet-5-5");
  assert.match(b0.messages[0].content[0].text, /^<sheet doc="Scene\.fake\d+" kind="sketch">[\s\S]*the sketch is empty/);
  assert.deepEqual(b0.tools.map((x) => x.name), T.TOOL_NAMES);
  const last = calls1[3].body.messages.at(-1);
  const img = last.content.find((x) => x.tool_use_id === "t7").content.find((x) => x.type === "image");
  assert.ok(img?.source?.data);
  assert.match(last.content.find((x) => x.tool_use_id === "t6").content, /check: 0 error/);
  // the scene got the layout
  const m = await sq(adapter);
  assert.deepEqual(m.rooms.map((r) => r.label).sort(), ["kuchnia", "sala", "schody"]);
  assert.equal(m.objects.length, 5); assert.equal(m.lights.length, 2);
  const chk = C.checkSketch(m);
  assert.equal(chk.errors, 0, C.checkText(chk));
  assert.ok(!chk.issues.some((x) => x.code === "wall.overlap"), "shared walls are single");
  // cost booked per request, call log per request
  assert.equal(logged.length, 4); assert.ok(recorded > 0 && Math.abs(recorded - sum.usd) < 1e-6);
  assert.ok(reserved > 0 && reserved < 0.5 * 4);
  // next GM message carries a sheet_update (the GM moved the table by hand), and Undo takes the whole first message back
  const table = m.objects.find((o) => o.label === "stół z ławami");
  await adapter.update("Drawing", [{ _id: table.id, x: 600 }]);
  fake.calls.length = 0;
  const sum2 = await s.send("Dzięki.");
  assert.ok(sum2.ok);
  const firstText = fake.calls[0].body.messages.at(-1).content.find((x) => x.type === "text").text;
  // the agent's own build changed most lines since its first block: a fresh full block (sheet-sync's 25 % rule), with the GM's move
  assert.match(firstText, /^<sheet supersedes=/); assert.match(firstText, /object "stół z ławami" rect x 5 y 4/);
  // a small hand edit after that is a sheet_update
  await adapter.update("Drawing", [{ _id: table.id, x: 700 }]);
  fake.calls.length = 0;
  assert.ok((await s.send("Jeszcze raz.")).ok);
  const third = fake.calls[0].body.messages.at(-1).content.find((x) => x.type === "text").text;
  assert.match(third, /^<sheet_update/); assert.match(third, /~ \w+ object "stół z ławami" rect x 6 y 4/);
  const u = await journal.undo(scene.uuid, adapter);
  assert.ok(u.ok);
  const m2 = await sq(adapter);
  assert.equal(m2.walls.length + m2.objects.length + m2.lights.length + m2.rooms.length, 0);
});

console.log(`${passed} sketch agent tests passed`);
