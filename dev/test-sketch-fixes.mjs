// Sketch agent fixes after the Sonnet retest (2026-12-08, 7 scenarios + the painter schematics): gates in fences, open-fronted
// rooms (gaps are open-passage pieces), the result tail's problem texts, the header after resize_scene, opening ends in
// reading order, round rooms that read round, predictable block defaults, one scale from the scene grid, an object poking into
// a curved wall, readable object words, centred area words, room names off overhead outlines, dashed outlines on the canvas,
// old default painter prompts replaced, a hint for a far too large scene. Owner's rulings: no warning for a light on a table,
// a tree over a sidewalk or a path ending short; labels may sit outside their thing. No Foundry, no network, no paid calls.
// Run: node dev/test-sketch-fixes.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true } };

const G = await import("../scripts/sketch/agent/geometry.mjs");
const C = await import("../scripts/sketch/agent/check.mjs");
const T = await import("../scripts/sketch/agent/tools.mjs");
const AF = await import("../scripts/sketch/agent/autofix.mjs");
const Pr = await import("../scripts/sketch/agent/prompt.mjs");
const Pk = await import("../scripts/sketch/agent/pack.mjs");
const Ly = await import("../scripts/sketch/sketch-layout.mjs");
const Rn = await import("../scripts/sketch/sketch-render.mjs");
const Lb = await import("../scripts/sketch/sketch-labels.mjs");
const Fr = await import("../scripts/sketch/sketch-frame.mjs");
const Cv = await import("../scripts/sketch/sketch-canvas.mjs");
const { fakeScene } = await import("./fixtures/fake-scene.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const run = (adapter, name, input) => T.runSketchTool(name, input, { adapter });
const sq = async (adapter) => C.toSquares(await adapter.layout());
const textOf = (r) => (typeof r.modelContent === "string" ? r.modelContent : r.modelContent.filter((b) => b.type === "text").map((b) => b.text).join("\n"));
const codes = (res) => res.issues.map((x) => x.code);
const src = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const opsOf = (lay, W = 1600, H = 1200, o = {}) => { const f = Fr.planFrame({ rect: lay.rect, outW: W, outH: H }); return { f, ...Rn.schematicOps(lay, f, o) }; };

await test("1: a gate in a closed low fence is set in a wall (no door.free / door.nowhere) and auto_fix leaves it", async () => {
  const { adapter } = fakeScene({ w: 30, h: 20 });
  await run(adapter, "add_walls", { lines: [{ points: [[2, 2], [20, 2], [20, 15], [2, 15]], kind: "low", closed: true }] });
  const r = await run(adapter, "add_openings", { openings: [{ kind: "gate", width: 3, x: 10, y: 15 }] });
  assert.ok(r.ok, textOf(r));
  assert.match(textOf(r), /gate 8\.5,15->11\.5,15/);
  const res = C.checkSketch(await sq(adapter));
  assert.ok(!codes(res).some((c) => c === "door.free" || c === "door.nowhere"), C.checkText(res));
  assert.equal(res.errors, 0);
  const fix = AF.autoFix(await sq(adapter), { entrance: false });
  assert.ok(!fix.steps.some((s) => s.step === "doors" && s.kept), "the fence gate is not moved");
  // a door hanging in the air is still caught
  await run(adapter, "add_walls", { lines: [{ points: [[24, 4], [25, 4]], kind: "door" }] });
  assert.ok(codes(C.checkSketch(await sq(adapter))).includes("door.free"));
});

await test("2: an open-fronted room (gap over a side) stays closed; the gap is an open-passage piece the painter never sees", async () => {
  const { adapter, scene } = fakeScene({ w: 30, h: 30 });
  const r = await run(adapter, "add_room", { name: "smithy", x: 16, y: 20.5, w: 7, h: 5, openings: [{ x: 19.5, y: 20.5, width: 3, kind: "gap" }] });
  assert.ok(r.ok, textOf(r));
  assert.match(textOf(r), /openings: gap 18,20\.5->21,20\.5 \(\w+\)/);
  const m = await sq(adapter);
  const res = C.checkSketch(m);
  assert.ok(!codes(res).includes("room.open") && !codes(res).includes("wall.end"), C.checkText(res));
  assert.equal(res.errors, 0, C.checkText(res));
  assert.ok(res.rooms.some((x) => x.name === "smithy" && x.reachable && x.doors === 1));
  assert.ok(!codes(res).includes("room.noEntrance"), "the open front is the way in");
  // stored as a wall that blocks nothing, read back as "gap"
  const doc = scene.walls.find((w) => w.flags?.["moinens-ai-gen"]?.sketchWall?.kind === "gap");
  assert.ok(doc && doc.move === 0 && doc.sight === 0 && doc.light === 0 && doc.sound === 0 && doc.door === 0);
  assert.equal(Ly.wallKind(doc), "gap");
  assert.match(C.elementLines(m).map(([, l]) => l).join("\n"), /gap 18,20\.5 -> 21,20\.5|gap 21,20\.5 -> 18,20\.5/);
  // the painter: no line for it (open floor), not in the drift reference, not in the openings list; the agent's view: dotted
  const lay = await adapter.layout();
  const gapLine = (o) => o.ops.filter((p) => p.op === "line" && !p.grid).length;
  assert.equal(gapLine(opsOf(lay, 1600, 1600, { gaps: true })) - gapLine(opsOf(lay, 1600, 1600)), 1);
  assert.ok(opsOf(lay, 1600, 1600, { gaps: true }).ops.some((p) => p.kind === "gap" && p.dash));
  assert.equal(opsOf(lay, 1600, 1600, { wallsOnly: true }).ops.filter((p) => p.op === "line").length, m.walls.length - 1);
  assert.ok(!/gap|18,20\.5/.test(Rn.openingsText(lay)));
  assert.equal(Ly.layoutCounts(lay).walls, m.walls.length - 1);
  // asked again: already there
  const again = await run(adapter, "add_openings", { openings: [{ x: 19.5, y: 20.5, width: 3, kind: "gap" }] });
  assert.match(textOf(again), /already there/);
  // an archway between two rooms keeps them two rooms
  const { adapter: a2 } = fakeScene({ w: 30, h: 20 });
  await run(a2, "add_room", { name: "hall", x: 2, y: 2, w: 8, h: 6 });
  await run(a2, "add_room", { name: "kitchen", x: 10, y: 2, w: 5, h: 6, openings: [{ side: "w", width: 2, kind: "gap" }] });
  const r2 = C.checkSketch(await sq(a2));
  assert.ok(!codes(r2).includes("room.twoNames"), C.checkText(r2));
  assert.ok(r2.rooms.some((x) => x.name === "hall") && r2.rooms.some((x) => x.name === "kitchen"));
  // the tool descriptions say how to make one
  const defs = T.toolDefs();
  assert.match(JSON.stringify(defs.find((d) => d.name === "add_room")), /open-fronted building/);
  assert.match(Pr.SKETCH_GUIDE, /Open-fronted buildings/);
});

await test("3: the result tail names the top problems of the whole sketch, not only the new elements'", async () => {
  const { adapter } = fakeScene({ w: 30, h: 20 });
  await run(adapter, "add_walls", { lines: [{ points: [[2, 2], [8, 2]] }] });
  const r = await run(adapter, "add_lights", { lights: [{ x: 20, y: 10 }] });
  const t = textOf(r);
  assert.match(t, /2 warning\(s\) in the whole sketch/);
  assert.match(t, /the problems:\nwarn wall\.end: wall \w+ ends free at 2,2 .*\nwarn wall\.end: wall \w+ ends free at 8,2/);
  // more than TAIL_OTHERS: the first few and a pointer
  await run(adapter, "add_walls", { lines: [{ points: [[2, 5], [8, 5]] }, { points: [[2, 8], [8, 8]] }] });
  const t2 = textOf(await run(adapter, "add_lights", { lights: [{ x: 22, y: 10 }] }));
  assert.match(t2, new RegExp(`first ${T.TAIL_OTHERS} of 6; check_sketch lists all`));
  assert.equal(t2.split("\n").filter((l) => /^warn /.test(l)).length, T.TAIL_OTHERS);
});

await test("4 + 8: resize_scene gives the new header; the header's scale is the scene grid's (the rules point to it)", async () => {
  const { adapter } = fakeScene({ w: 20, h: 14, distance: 1, units: "m" });
  const r = await run(adapter, "resize_scene", { w: 40, h: 30 });
  assert.ok(r.ok);
  assert.match(textOf(r), /scene is now 40 x 30 squares \(1 square = 1 m\).*replaces the header line/);
  assert.match(Pk.sketchSnapshot(await adapter.layout()).lines.get("scene"), /^scene 40 x 30 squares \(1 square = 1 m\)/);
  assert.match(textOf(await run(adapter, "read_sketch", {})), /^scene 40 x 30 squares \(1 square = 1 m\)/);
  assert.ok(!/5 ft \(1\.5 m\)/.test(Pr.SKETCH_RULES), "no fixed scale in the rules");
  assert.match(Pr.SKETCH_RULES, /header line says what one square is on this scene/);
  assert.equal(Pr.SKETCH_RULES_VERSION, 6);
  assert.equal(T.TOOLS_VERSION, 5);
  assert.equal(Pk.PACK_VERSION, 506);
});

await test("5: opening ends are reported west / north end first, whatever way the wall was drawn", async () => {
  const { adapter } = fakeScene({ w: 30, h: 30 });
  await run(adapter, "add_walls", { lines: [{ points: [[20, 20], [10, 20]] }, { points: [[5, 25], [5, 10]] }] });
  const t = textOf(await run(adapter, "add_openings", { openings: [{ x: 15, y: 20, width: 2 }, { x: 5, y: 18, kind: "window" }] }));
  assert.match(t, /window 5,17\.5->5,18\.5/);
  assert.match(t, /door 14,20->16,20/);
  assert.ok(t.indexOf("window") < t.indexOf("door 14"), "sorted by place (north first)");
  assert.equal(G.fmtSpan([16, 20], [14, 20]), "14,20->16,20");
  assert.equal(G.fmtSpan([5, 9], [5, 3]), "5,3->5,9");
});

await test("6: a 5-square round hut is round (half-square chords), a door still spans whole chords", async () => {
  const { adapter } = fakeScene({ w: 40, h: 20 });
  const r = await run(adapter, "add_room", { name: "round hut", shape: "ellipse", x: 28, y: 5, w: 5, h: 5, openings: [{ x: 30.5, y: 10 }] });
  assert.ok(r.ok, textOf(r));
  const m = await sq(adapter);
  assert.ok(m.walls.length >= 28, `${m.walls.length} chords`);
  assert.ok(m.walls.every((w) => G.dist(w.a, w.b) <= 0.56));
  assert.ok(m.walls.filter((w) => w.kind === "door").length >= 2, "the door spans two half-square chords");
  // ... and is ONE door: in the tool result, the room's door count and the painter's exact openings list
  const dl = /openings: door ([\d.]+),([\d.]+)->([\d.]+),([\d.]+) \(\w+\+\w+\)/.exec(textOf(r));
  assert.ok(dl, textOf(r));
  assert.ok(Math.abs((Number(dl[1]) + Number(dl[3])) / 2 - 30.5) < 0.1, `centred on the asked point: ${dl[0]}`);
  const res = C.checkSketch(m);
  assert.equal(res.errors, 0, C.checkText(res));
  assert.equal(res.rooms.find((x) => x.name === "round hut").doors, 1);
  const ot = Rn.openingsText(await adapter.layout());
  assert.match(ot, /: 1 door, 0 windows\./);
  assert.equal(ot.split("\n").filter((l) => l.startsWith("- CLOSED")).length, 1);
  // a room added after many documents still reports its openings (new ids may lengthen older short refs)
  for (let k = 0; k < 12; k++) await run(adapter, "add_lights", { lights: [{ x: 1 + k, y: 18 }] });
  const r2 = await run(adapter, "add_room", { name: "parts storage", x: 2, y: 2, w: 10, h: 8, openings: [{ side: "w", at: 3, width: 2 }] });
  assert.match(textOf(r2), /openings: door 2,5->2,7/);
  // auto_fix leaves the ring alone
  const fix = AF.autoFix(m);
  assert.equal(AF.wallDiff(m.walls, fix.walls).update.length, 0);
});

await test("7: block defaults are predictable from the label, listed in the tool description and shown in the result", async () => {
  const want = { stairs: "none", "stairs down": "none", stove: "low", fireplace: "low", hearth: "low", anvil: "low", "bar counter": "low", shelves: "solid", "bar stool": "none", "table lamp": "none", "tool cart": "low", wagon: "solid", "parts rack": "solid", "coolant tank": "solid", "ammo crates": "low", rug: "none", statue: "solid" };
  for (const [label, block] of Object.entries(want)) assert.equal(Ly.defaultBlock(label), block, label);
  const desc = T.toolDefs().find((d) => d.name === "add_objects").description;
  for (const w of ["stairs", "stove", "fireplace", "anvil", "shelf", "counter"]) assert.ok(desc.includes(w), w);
  const { adapter } = fakeScene({ w: 20, h: 14 });
  await run(adapter, "add_room", { name: "kitchen", x: 1, y: 1, w: 10, h: 8 });
  const t = textOf(await run(adapter, "add_objects", { objects: [{ label: "stairs", x: 2, y: 2, w: 1, h: 2 }, { label: "stove", x: 5, y: 2, w: 1, h: 1 }, { label: "shelves", x: 8, y: 2, w: 2, h: 1, block: "low" }] }));
  assert.match(t, /"stairs" blocks none \(default\)/);
  assert.match(t, /"stove" blocks low \(default\)/);
  assert.match(t, /"shelves" blocks low(?! \(default\))/);
});

await test("9: an object poking into a round hut's wall is flagged; one set flush against a straight wall is not", async () => {
  const { adapter } = fakeScene({ w: 40, h: 20 });
  await run(adapter, "add_room", { name: "round hut", shape: "ellipse", x: 28, y: 5, w: 5, h: 5, openings: [{ x: 30.5, y: 10 }] });
  await run(adapter, "add_room", { name: "barn", x: 2, y: 2, w: 10, h: 8, openings: [{ side: "s" }] });
  const t = textOf(await run(adapter, "add_objects", { objects: [{ label: "barrel", shape: "ellipse", x: 31.8, y: 8.2, w: 0.9, h: 0.9 }, { label: "bed", x: 2, y: 2, w: 1, h: 2 }, { label: "crate", x: 11, y: 5, w: 1, h: 1 }] }));
  const res = C.checkSketch(await sq(adapter));
  const touch = res.issues.filter((x) => x.code === "object.wallTouch");
  assert.equal(touch.length, 1, C.checkText(res));
  assert.match(touch[0].msg, /"barrel"/);
  assert.equal(touch[0].level, "warn");
  assert.match(t, /object\.wallTouch/);
});

await test("10 + 17 (owner: never flagged): a light on a table, a tree over a sidewalk, a path ending short of the road", async () => {
  const { adapter } = fakeScene({ w: 30, h: 20 });
  await run(adapter, "add_areas", { areas: [{ label: "sidewalk", x: 2, y: 10, w: 20, h: 2 }, { label: "dirt road", x: 2, y: 13, w: 20, h: 3 }, { label: "footpath", shape: "path", points: [[10, 2], [10, 9.6]], width: 1 }] });
  await run(adapter, "add_objects", { objects: [{ label: "oak tree", shape: "ellipse", x: 5, y: 9, w: 3, h: 3 }, { label: "patio table", x: 15, y: 3, w: 2, h: 1 }] });
  await run(adapter, "add_lights", { lights: [{ x: 16, y: 3.5 }] });
  const res = C.checkSketch(await sq(adapter));
  assert.deepEqual(res.issues.filter((x) => /light|area|object/.test(x.code)), [], C.checkText(res));
});

await test("11: object words stay readable (never shrunk below the floor; beside the thing instead, on its side of the wall)", async () => {
  const { adapter } = fakeScene({ w: 40, h: 30 });
  await run(adapter, "add_room", { name: "hangar", x: 6, y: 4, w: 30, h: 20, openings: [{ side: "s", width: 2 }] });
  await run(adapter, "add_objects", { objects: [{ label: "wall lockers", x: 6, y: 14, w: 0.8, h: 2.5 }, { label: "workbench", x: 6, y: 8, w: 0.9, h: 3 }, { label: "quench barrel", shape: "ellipse", x: 20, y: 10, w: 1.2, h: 1.2 }, { label: "fuel drum", shape: "ellipse", x: 25, y: 10, w: 1, h: 1 }] });
  const lay = await adapter.layout();
  const { ops, sizes, f } = opsOf(lay, 2368, 1776);
  const texts = ops.filter((p) => p.op === "text" && !p.italic);
  assert.equal(texts.length, 4);
  for (const t of texts) assert.ok(t.px >= sizes.label * Rn.OBJECT_MIN_LABEL - 1e-6, `${t.text} ${t.px}`);
  // a word beside its thing never sits across the hangar's wall from it (outside the building)
  for (const t of texts) {
    const [x] = Ly.pxToSquares(lay, ...Fr.toScene(f, t.cx, t.cy));
    assert.ok(x > 6, `${t.text} at ${x}`);
  }
  // words never collide
  const box = (t) => { const w = Math.max(...t.lines.map((l) => Lb.approxWidth(l, t.px))), h = t.lines.length * t.px * Lb.LINE_H; return { x0: t.cx - w / 2, y0: t.cy - h / 2, x1: t.cx + w / 2, y1: t.cy + h / 2 }; };
  const all = ops.filter((p) => p.op === "text");
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = box(all[i]), b = box(all[j]);
    assert.ok(!(a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1), `${all[i].text} / ${all[j].text}`);
  }
});

await test("12: an area's word sits near its middle when the middle itself is taken (a light dot, a table on the rug)", async () => {
  const { adapter } = fakeScene({ w: 30, h: 20 });
  await run(adapter, "add_areas", { areas: [{ label: "hazard stripes", x: 4, y: 4, w: 20, h: 4 }] });
  await run(adapter, "add_lights", { lights: [{ x: 14, y: 6 }] });
  const lay = await adapter.layout();
  const { ops, f } = opsOf(lay);
  const t = ops.find((p) => p.op === "text" && p.text === "hazard stripes");
  const [x] = Ly.pxToSquares(lay, ...Fr.toScene(f, t.cx, t.cy));
  assert.ok(Math.abs(x - 14) < 4, `x ${x}: next to the middle, not at an end`);
  // the candidate order: most room first, then nearest the pole among equals
  const c = Lb.candidates([[0, 0], [200, 0], [200, 40], [0, 40]]);
  assert.ok(Math.abs(c[1][0] - 100) <= 20, JSON.stringify(c.slice(0, 3)));
});

await test("13: a room's name keeps off the dashed outline of a thing overhead", async () => {
  const { adapter } = fakeScene({ w: 30, h: 20 });
  await run(adapter, "add_room", { name: "mech hangar", x: 2, y: 2, w: 20, h: 12, openings: [{ side: "s" }] });
  await run(adapter, "add_objects", { objects: [{ label: "mezzanine", x: 2, y: 2, w: 20, h: 3, layer: "overhead" }, { label: "catwalk", x: 9, y: 5, w: 4, h: 9, layer: "overhead" }] });
  const lay = await adapter.layout();
  const { ops, f } = opsOf(lay);
  const name = ops.find((p) => p.op === "text" && p.text === "mech hangar");
  const w = Lb.approxWidth("mech hangar", name.px), h = name.px * Lb.LINE_H;
  const box = [[name.cx - w / 2, name.cy - h / 2], [name.cx + w / 2, name.cy - h / 2], [name.cx + w / 2, name.cy + h / 2], [name.cx - w / 2, name.cy + h / 2]];
  for (const o of lay.objects) assert.ok(!G.polysOverlap(box, G.shapePoly(o).map(([x, y]) => Fr.toImage(f, x, y))), o.label);
});

await test("14: ground areas and things overhead get dashed outlines on the GM's canvas (refreshDrawing hook)", () => {
  const ring = Cv.drawingOutline({ type: "r", width: 100, height: 50 });
  assert.deepEqual(ring, [[0, 0], [100, 0], [100, 50], [0, 50]]);
  const d = Cv.dashPath(ring, 18, 12);
  const on = d.reduce((s, [a, b]) => s + G.dist(a, b), 0);
  assert.ok(Math.abs(on - 300 * 0.6) < 18.01, `dashed length ${on}`);
  assert.ok(d.every(([a, b]) => G.dist(a, b) <= 18 + 1e-6));
  assert.equal(Cv.drawingOutline({ type: "e", width: 40, height: 20 }).length, 48);
  assert.deepEqual(Cv.drawingOutline({ type: "p", points: [0, 0, 10, 0, 10, 10, 0, 0] }), [[0, 0], [10, 0], [10, 10]]);
  const flag = (layer) => ({ flags: { "moinens-ai-gen": { sketchObject: { label: "x", ...(layer ? { layer } : {}) } } } });
  assert.equal(Cv.dashedLayerOf(flag("overhead")), "overhead");
  assert.equal(Cv.dashedLayerOf(flag("floor")), "floor");
  assert.equal(Cv.dashedLayerOf(flag()), null);
  assert.match(src("scripts/sketch/sketch-canvas.mjs"), /Hooks\.on\("refreshDrawing"/);
  assert.match(src("scripts/sketch/sketch-entry.mjs"), /installSketchDashes\(\);\r?\n\s+if \(!game\.user\?\.isGM\) return;/);
});

await test("15: a saved painter template equal to an earlier default is replaced by the current one; own templates stay", () => {
  assert.ok(Rn.LEGACY_SKETCH_PROMPTS.length >= 3);
  for (const p of Rn.LEGACY_SKETCH_PROMPTS) assert.ok(Rn.isLegacySketchPrompt(p.replace(/ /g, "\n ")));
  assert.ok(Rn.LEGACY_SKETCH_PROMPTS.every((p) => p.includes("{description}")));
  assert.ok(Rn.LEGACY_SKETCH_PROMPTS.some((p) => /orange bars are doors/.test(p)), "v2 (coloured marks) is a legacy default too");
  assert.ok(!Rn.isLegacySketchPrompt(Rn.SKETCH_PROMPT));
  assert.ok(!Rn.isLegacySketchPrompt(`${Rn.LEGACY_SKETCH_PROMPTS[0]} Paint it at night.`));
  assert.match(src("scripts/sketch/sketch-entry.mjs"), /patchSavedConfig\(SKETCH_TYPE_KEY, \(s\) => \(isLegacySketchPrompt\(s\.promptTemplate\) \? \{ promptTemplate: SKETCH_PROMPT \} : null\)\)/);
});

await test("16: a far too large scene gets a hint (no warning: counts and auto_fix unaffected); a fitting one none", async () => {
  const { adapter } = fakeScene({ w: 60, h: 60 });
  await run(adapter, "add_room", { name: "crypt", x: 5, y: 5, w: 10, h: 8, openings: [{ side: "s" }] });
  const res = C.checkSketch(await sq(adapter));
  assert.equal(res.hints.length, 1);
  assert.match(res.hints[0], /fills only 10 x 8 of the 60 x 60-square scene/);
  assert.equal(res.warnings, 0);
  assert.match(C.checkText(res), /\nhint: the sketch fills only/);
  const { adapter: a2 } = fakeScene({ w: 14, h: 12 });
  await run(a2, "add_room", { name: "crypt", x: 2, y: 2, w: 10, h: 8, openings: [{ side: "s" }] });
  assert.equal(C.checkSketch(await sq(a2)).hints.length, 0);
});

await test("map history: the sketch sent to painting is recorded as version 0, after the schematic is made and before the paid call, never awaited", () => {
  const f = src("scripts/sketch/sketch-flow.mjs");
  const body = f.slice(f.indexOf("export async function paintFromSketch"), f.indexOf("export async function restoreSketch"));
  const iBlob = body.indexOf("const schematic = await c.convertToBlob"), iRec = body.indexOf("api.history?.recordSketch?.(scene, layout, schematic, { levelId: target.levelId })"), iGen = body.indexOf("const res = await gen(");
  assert.ok(iBlob > 0 && iRec > iBlob && iGen > iRec, `${iBlob} ${iRec} ${iGen}`);
  const line = body.slice(iRec - 60, body.indexOf("\n", iRec));
  assert.ok(!/await\s+game\.modules/.test(line), "fire-and-forget");
  assert.match(line, /\.catch\?\.\(\(e\) => console\.warn\(`\$\{MODULE_ID\} \| sketch version`, e\)\)/);
});

console.log(`${passed} sketch fix tests passed`);
