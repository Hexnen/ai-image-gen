// Sketch agent fixes after the real end-to-end run (2026-12-08, realgen notes): (1) the placeholders a painting put away
// stay visible and editable to the agent (stored.mjs), (2) a ground area under the house: its word on open ground, the room
// names clear of the furniture, (3) words of things overhead off the things under them, (4) the agent window shows a sent
// message at once, (5) the guide line on places a request names that do not exist. No Foundry, no network, no paid calls.
// Run: node dev/test-sketch-realrun.mjs
import assert from "node:assert/strict";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true } };

const G = await import("../scripts/sketch/agent/geometry.mjs");
const C = await import("../scripts/sketch/agent/check.mjs");
const T = await import("../scripts/sketch/agent/tools.mjs");
const J = await import("../scripts/sketch/agent/journal.mjs");
const St = await import("../scripts/sketch/agent/stored.mjs");
const Pk = await import("../scripts/sketch/agent/pack.mjs");
const Ly = await import("../scripts/sketch/sketch-layout.mjs");
const Rn = await import("../scripts/sketch/sketch-render.mjs");
const Lb = await import("../scripts/sketch/sketch-labels.mjs");
const Fr = await import("../scripts/sketch/sketch-frame.mjs");
const { fakeScene } = await import("./fixtures/fake-scene.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const run = (adapter, name, input, journal) => T.runSketchTool(name, input, { adapter, journal });
const textOf = (r) => (typeof r.modelContent === "string" ? r.modelContent : r.modelContent.filter((b) => b.type === "text").map((b) => b.text).join("\n"));
const frameOf = (lay, W = 1600, H = 1200) => Fr.planFrame({ rect: lay.rect, outW: W, outH: H });
const sqr = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

// ---------- the scene-7 house on a scene-wide lawn ----------
async function house() {
  const { scene, adapter } = fakeScene({ w: 22, h: 14 });
  await run(adapter, "add_areas", { areas: [{ label: "lawn", x: 0, y: 0, w: 22, h: 14 }, { label: "concrete driveway", x: 3, y: 11, w: 5, h: 3 }] });
  await run(adapter, "add_room", { name: "Living Room", x: 3, y: 3, w: 6, h: 4, openings: [{ side: "s", at: 4 }] });
  await run(adapter, "add_room", { name: "Kitchen", x: 9, y: 3, w: 5, h: 4, openings: [{ side: "w", at: 1 }] });
  await run(adapter, "add_room", { name: "Garage", x: 3, y: 7, w: 5, h: 4, openings: [{ side: "s", at: 1, width: 3, kind: "gate" }, { side: "e", at: 1 }] });
  await run(adapter, "add_room", { name: "Dining Room", x: 8, y: 7, w: 6, h: 4, openings: [{ side: "s", at: 2 }] });
  await run(adapter, "add_objects", { objects: [
    { label: "car", x: 4, y: 7.5, w: 2, h: 3 }, { label: "workbench", x: 6.5, y: 7.2, w: 1.3, h: 0.6 },
    { label: "dining table", x: 9.5, y: 8, w: 3, h: 1.8 }, { label: "coffee table", x: 4.5, y: 4.5, w: 2, h: 1 },
    { label: "sofa", x: 4, y: 6, w: 3, h: 0.8 }, { label: "stove", x: 10, y: 3.2, w: 1.5, h: 0.8 }, { label: "tree", shape: "ellipse", x: 1, y: 0.5, w: 2, h: 2 }
  ] });
  await run(adapter, "add_areas", { areas: [{ label: "living room rug", x: 4.2, y: 4.2, w: 2.6, h: 1.6 }] });
  return { scene, adapter };
}
const words = (lay, opts = {}) => {
  const { ops, square } = Rn.schematicOps(lay, frameOf(lay), opts);
  return { texts: ops.filter((o) => o.op === "text"), square, frame: frameOf(lay) };
};
const boxOf = (t) => { const w = Math.max(...t.lines.map((l) => Lb.approxWidth(l, t.px))), h = t.lines.length * t.px * Lb.LINE_H; return { x0: t.cx - w / 2, y0: t.cy - h / 2, x1: t.cx + w / 2, y1: t.cy + h / 2 }; };
const boxPoly = (b) => [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];

const inSq = (frame, b) => ({ x0: (b.x0 - frame.ox) / (frame.k * 100), y0: (b.y0 - frame.oy) / (frame.k * 100), x1: (b.x1 - frame.ox) / (frame.k * 100), y1: (b.y1 - frame.oy) / (frame.k * 100) });
const meets = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

await test("bug 2: a scene-wide lawn: its word on open ground outside the house; every room name inside its room", async () => {
  const { adapter } = await house();
  const lay = await adapter.layout();
  const { texts, frame } = words(lay);
  const by = (t) => texts.find((x) => x.text === t);
  const houseBox = { x0: 3, y0: 3, x1: 14, y1: 11 };
  const lawn = inSq(frame, boxOf(by("lawn")));
  assert.ok(!meets(lawn, houseBox), `lawn word in the house: ${JSON.stringify(lawn)}`);
  for (const r of lay.rooms) {
    const t = by(r.label), b = inSq(frame, boxOf(t));
    const R = { x0: (r.x - lay.rect.x) / 100, y0: (r.y - lay.rect.y) / 100, x1: (r.x - lay.rect.x + r.w) / 100, y1: (r.y - lay.rect.y + r.h) / 100 };
    assert.ok(b.x0 >= R.x0 && b.y0 >= R.y0 && b.x1 <= R.x1 && b.y1 <= R.y1, `${r.label} outside its room`);
    assert.ok(t.fits, `${r.label} did not find a free place`);
  }
});

await test("bug 3: room names never on the furniture (car, dining table, coffee table) when the room has free floor", async () => {
  const { adapter } = await house();
  const lay = await adapter.layout();
  const { texts, frame } = words(lay);
  const P = (x, y) => Fr.toImage(frame, x, y);
  for (const r of lay.rooms) {
    const b = boxPoly(boxOf(texts.find((x) => x.text === r.label)));
    for (const o of lay.objects.filter((x) => x.layer === "object")) {
      const poly = sqr(o.x, o.y, o.w, o.h).map(([x, y]) => P(x, y));
      assert.ok(!G.polysOverlap(b, poly), `"${r.label}" over "${o.label}"`);
    }
  }
});

await test("bug 3: a gantry crane's word (overhead) stays off the mech under it and off its word", async () => {
  const { adapter } = fakeScene({ w: 20, h: 14 });
  await run(adapter, "add_room", { name: "Mech Hangar Bay", x: 1, y: 1, w: 18, h: 12, openings: [{ side: "w", at: 5, width: 2, kind: "gate" }] });
  await run(adapter, "add_objects", { objects: [
    { label: "mech", x: 3, y: 4, w: 3, h: 4 }, { label: "gantry crane", x: 2.5, y: 2, w: 4, h: 8, layer: "overhead" },
    { label: "mech", x: 9, y: 4, w: 3, h: 4, rotation: 10 }, { label: "gantry crane", x: 8.5, y: 2, w: 4, h: 8, layer: "overhead" }
  ] });
  const lay = await adapter.layout();
  const { texts, frame } = words(lay);
  const P = (x, y) => Fr.toImage(frame, x, y);
  const mechs = lay.objects.filter((o) => o.label === "mech").map((o) => G.shapePoly(o).map(([x, y]) => P(x, y)));
  const crane = texts.filter((t) => t.text === "gantry crane"), mech = texts.filter((t) => t.text === "mech");
  assert.equal(crane.length, 2);
  for (const c of crane) {
    const b = boxOf(c);
    for (const m of mechs) assert.ok(!G.polysOverlap(boxPoly(b), m), "crane word on a mech");
    for (const m of mech) assert.ok(!meets(b, boxOf(m)), "crane word on the mech word");
  }
  const hall = texts.find((t) => t.text === "Mech Hangar Bay");
  for (const m of mechs) assert.ok(!G.polysOverlap(boxPoly(boxOf(hall)), m), "hall name on a mech");
});

await test("labels: a word keeps clear of the labelled shapes inside its own shape; an avoid shape holding its whole shape is ignored", () => {
  const lawn = sqr(0, 0, 1000, 600), houseP = sqr(100, 100, 600, 400), tree = sqr(800, 50, 100, 100);
  const out = Lb.layoutLabels([
    { id: "tree", text: "tree", poly: tree, px: 20, minPx: 10, inside: false },
    { id: "lawn", text: "lawn", poly: lawn, px: 30, minPx: 12, inside: false },
    { id: "house", text: "Hall", poly: houseP, px: 24, minPx: 10, avoid: [lawn, tree] }
  ]);
  const l = boxOf(out.get("lawn"));
  assert.ok(!G.polysOverlap(boxPoly(l), houseP) && !G.polysOverlap(boxPoly(l), tree), JSON.stringify(out.get("lawn")));
  assert.ok(out.get("house").fits, "the lawn under the house no longer blocks the room name");
});

// ---------- bug 1: after a painting (placeholders "Remove (restorable)") the agent sees and edits the whole sketch ----------

/** A fake scene painted with the default "remove": its drawings deleted, their data (no _id) kept in the painting's record,
 *  as sketch-flow.mjs storePlaceholders does; the adapter as agent-api.mjs builds it. */
async function painted() {
  const { scene, adapter: live } = fakeScene({ w: 20, h: 14 });
  await run(live, "add_room", { name: "Courtyard", x: 2, y: 2, w: 8, h: 6, openings: [{ side: "s", at: 3 }] });
  await run(live, "add_room", { name: "Kitchen", x: 10, y: 2, w: 5, h: 6, openings: [{ side: "w", at: 2 }] });
  await run(live, "add_objects", { objects: [{ label: "well", shape: "ellipse", x: 3, y: 3, w: 2, h: 2 }, { label: "barrel", x: 8, y: 6.5, w: 0.8, h: 0.8 }, { label: "barrel", x: 8, y: 6.5, w: 0.8, h: 0.8 }, { label: "stove", x: 12, y: 2.2, w: 1.5, h: 0.8 }] });
  const state = { removed: [] };
  for (const d of scene.drawings) { const data = structuredClone(d); delete data._id; state.removed.push({ documentName: "Drawing", data }); }
  scene.drawings = [];
  const base = { ...live, layout: async () => Ly.readLayout(scene, { extraObjects: state.removed }) };
  const adapter = St.withStored(base, { entries: async () => state.removed, save: async (list) => { state.removed = list; } });
  return { scene, state, adapter, paintView: () => Ly.readLayout(scene, { extraObjects: state.removed }) };
}

await test("bug 1: after a painting the sketch block still lists the stored furniture and room names, with stable Foundry-shaped ids", async () => {
  const { adapter } = await painted();
  const m = C.toSquares(await adapter.layout());
  assert.deepEqual(m.objects.map((o) => o.label).sort(), ["barrel", "barrel", "stove", "well"]);
  assert.deepEqual(m.rooms.map((r) => r.label).sort(), ["Courtyard", "Kitchen"]);
  for (const e of [...m.objects, ...m.rooms]) assert.match(e.id, /^[a-zA-Z0-9]{16}$/);
  const [b1, b2] = m.objects.filter((o) => o.label === "barrel");
  assert.notEqual(b1.id, b2.id, "identical stored copies get two ids");
  const m2 = C.toSquares(await adapter.layout());
  assert.deepEqual(m2.objects.map((o) => o.id), m.objects.map((o) => o.id), "stable across reads");
  const snap = Pk.sketchSnapshot(await adapter.layout(), "Scene.x");
  assert.ok(/object "well"/.test(snap.text) && /room "Kitchen"/.test(snap.text), snap.text);
  assert.deepEqual(St.storedIds((await painted()).state.removed).filter(Boolean).length, 6);
});

await test("bug 1: moving the stored well (by its ref) moves THE well: no second one; the paint flow sees one well at the new place; undo puts it back away", async () => {
  const { scene, state, adapter, paintView } = await painted();
  const journal = J.createJournal(), rec = journal.recorder("k");
  const m = C.toSquares(await adapter.layout());
  const well = m.objects.find((o) => o.label === "well");
  journal.begin("k", "move the well");
  const r = await run(adapter, "edit_elements", { edits: [{ ref: well.ref, dx: 4, dy: 2 }] }, rec);
  journal.end("k");
  assert.ok(r.ok, textOf(r));
  const wells = paintView().objects.filter((o) => o.label === "well");
  assert.equal(wells.length, 1, "one well for the next painting");
  assert.ok(!wells[0].stored && wells[0].id === well.id, "live again, same id (the model's ref stays valid)");
  assert.equal(Math.round((wells[0].x - paintView().rect.x) / 100), 7);
  assert.equal(state.removed.length, 5, "taken out of the painting's record");
  assert.equal(scene.drawings.length, 1);
  const und = await journal.undo("k", adapter);
  assert.ok(und.ok);
  assert.equal(scene.drawings.length, 0, "undo: not on the scene");
  assert.equal(state.removed.length, 6, "undo: back in the record");
  const back = C.toSquares(await adapter.layout()).objects.find((o) => o.label === "well");
  assert.equal(back.id, well.id); assert.equal(back.x, well.x);
});

await test("bug 1: removing a stored room name drops it from the record; undo brings it back; a stored element edited twice stays one", async () => {
  const { scene, state, adapter, paintView } = await painted();
  const journal = J.createJournal(), rec = journal.recorder("k");
  let m = C.toSquares(await adapter.layout());
  const kitchen = m.rooms.find((r) => r.label === "Kitchen");
  journal.begin("k", "rm");
  const r = await run(adapter, "remove_elements", { refs: [kitchen.ref] }, rec);
  journal.end("k");
  assert.ok(r.ok, textOf(r));
  assert.equal(paintView().rooms.filter((x) => x.label === "Kitchen").length, 0);
  assert.equal(state.removed.length, 5);
  await journal.undo("k", adapter);
  assert.equal(paintView().rooms.filter((x) => x.label === "Kitchen").length, 1);
  assert.equal(scene.drawings.length, 0);
  m = C.toSquares(await adapter.layout());
  const stove = m.objects.find((o) => o.label === "stove");
  await run(adapter, "edit_elements", { edits: [{ ref: stove.ref, dx: 1 }] });
  await run(adapter, "edit_elements", { edits: [{ ref: stove.ref, label: "iron stove" }] });
  const stoves = paintView().objects.filter((o) => /stove/.test(o.label));
  assert.equal(stoves.length, 1); assert.equal(stoves[0].label, "iron stove");
});

// ---------- bug 4: the agent window shows the sent message at once ----------

await test("bug 4: the message just sent shows at once (before the session has it), once, as the GM's pending message", async () => {
  globalThis.foundry.applications = { api: { ApplicationV2: class {} } };
  const App = await import("../scripts/sketch/agent/agent-app.mjs");
  const DM = await import("../scripts/build/drawer-model.mjs");
  const shown = App.withSending([], "przesuń studnię");
  assert.deepEqual(shown, [{ role: "gm", text: "przesuń studnię", pending: true }]);
  const rows = DM.conversationRows(shown);
  assert.equal(rows.length, 1); assert.equal(rows[0].kind, "gm"); assert.match(rows[0].html, /przesuń studnię/);
  // once the session shows its own pending message, no second copy
  const own = [{ role: "gm", text: "przesuń studnię", pending: true }];
  assert.equal(App.withSending(own, "przesuń studnię").length, 1);
  assert.deepEqual(App.withSending([{ role: "gm", text: "a" }], null), [{ role: "gm", text: "a" }]);
});

// ---------- bug 5: a place the request names that does not exist ----------

await test("bug 5: the rules say to build a named place that is missing, or say so (one short line)", async () => {
  const Pr = await import("../scripts/sketch/agent/prompt.mjs");
  const line = Pr.SKETCH_RULES.split(/\n/).find((l) => /does not have/.test(l));
  assert.ok(line && /build it/.test(line) && /say it is missing/.test(line), line);
  assert.ok(line.length < 220, "short");
});

console.log(`${passed} sketch real-run fix tests passed`);
