// Sketch fixes after the real EDIT test (2026-12-09: the four maps of realgen3 edited in three more GM messages each): a wall
// kind change away from bars / gate / gap was ignored, a wall word spread round corners onto interior walls, words far from
// what they name (a keyhole ring ditch, a strip of a ring in perspective, a gate), a slanted bank in a keyhole ring, a door
// placeholder in its own doorway, heights hiding play areas, and reply language / form / gendered first person (turn note).
// The layouts are the real run's (dev/fixtures/sketch-edit-*.json). No Foundry, no network, no paid calls.
// Run from the module folder: node dev/test-sketch-realgen4.mjs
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
const Fr = await import("../scripts/sketch/sketch-frame.mjs");
const { fakeScene } = await import("./fixtures/fake-scene.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const MOD = "moinens-ai-gen";
const run = (adapter, name, input) => T.runSketchTool(name, input, { adapter });
const fixture = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/sketch-edit-${n}.json`, import.meta.url), "utf8"));
const refOf = (text, re) => text.split("\n").find((l) => re.test(l))?.split(" ")[0];

/** Label centres in squares: [[text, x, y], ...] for a layout drawn flat or in perspective. */
function labelsOf(lay, mode) {
  const f = Fr.planFrame({ rect: lay.rect, outW: 2368, outH: 1776 });
  const { labels, square } = Rn.schematicOps(lay, f, { ...Rn.RENDER_DEFAULTS, perspective: { mode, strength: 0.1, cx: 0.5, cy: 0.5 } });
  return [...labels.values()].map((v) => [v.lines.join(" "), (v.cx - f.ox) / square, (v.cy - f.oy) / square]);
}

// ---------- 2: a wall kind changed away from bars / gate / gap ----------

await test("2: edit_elements bars -> window -> wall and gate -> wall really change the wall (the kind flag is cleared, not left behind by the update's merge)", async () => {
  const { scene, adapter } = fakeScene({ w: 20, h: 14 });
  await run(adapter, "add_walls", { lines: [{ points: [[2, 2], [8, 2]], kind: "bars" }, { points: [[2, 6], [8, 6]], kind: "gate" }] });
  let rs = (await run(adapter, "read_sketch", {})).modelContent;
  const bars = refOf(rs, / bars 2,2 -> 8,2/), gate = refOf(rs, / gate 2,6 -> 8,6/);
  assert.ok(bars && gate, rs);
  const r = await run(adapter, "edit_elements", { edits: [{ ref: bars, kind: "window" }, { ref: gate, kind: "wall" }] });
  assert.equal(r.ok, true, r.modelContent);
  let L = Ly.readLayout(scene);
  const kindAt = (y) => L.walls.find((w) => Math.round(w.a[1]) === 100 + y * 100).kind;
  assert.equal(kindAt(2), "window");
  assert.equal(kindAt(6), "wall");
  rs = (await run(adapter, "read_sketch", {})).modelContent;
  await run(adapter, "edit_elements", { edits: [{ ref: refOf(rs, / window 2,2 -> 8,2/), kind: "wall" }] });
  L = Ly.readLayout(scene);
  assert.equal(kindAt(2), "wall");
  // and back again
  rs = (await run(adapter, "read_sketch", {})).modelContent;
  await run(adapter, "edit_elements", { edits: [{ ref: refOf(rs, / wall 2,2 -> 8,2/), kind: "bars" }] });
  L = Ly.readLayout(scene);
  assert.equal(kindAt(2), "bars");
});

await test("2: wallUpdateData writes the kind flag as a dotted key (null when the kind needs none) and leaves height / word alone unless given", () => {
  const d = Ly.wallUpdateData({ a: [0, 0], b: [100, 0], kind: "window" });
  assert.equal(d[`flags.${MOD}.${Ly.WALL_FLAG}.kind`], null);
  assert.ok(!("flags" in d));
  assert.ok(!Object.keys(d).some((k) => k.endsWith(".label") || k.endsWith(".height")));
  assert.equal(Ly.wallUpdateData({ a: [0, 0], b: [100, 0], kind: "bars" })[`flags.${MOD}.${Ly.WALL_FLAG}.kind`], "bars");
  const w = Ly.wallUpdateData({ a: [0, 0], b: [100, 0], kind: "wall", label: "palisade" });
  assert.ok(Object.entries(w).some(([k, v]) => k.endsWith(".label") && v === "palisade"), JSON.stringify(w));
});

// ---------- 3: a wall word stays where it was given ----------

await test("3: a word runs on along straight continuations but never round a corner or past a T-junction onto interior walls", async () => {
  const { scene, adapter } = fakeScene({ w: 20, h: 14 });
  // an outer wall in three straight pieces; an interior wall meets it in a T at 8,2
  await run(adapter, "add_walls", { lines: [{ points: [[2, 2], [5, 2]] }, { points: [[5, 2], [8, 2]] }, { points: [[8, 2], [14, 2]] }, { points: [[8, 2], [8, 10]] }, { points: [[14, 2], [14, 10]] }] });
  const rs = (await run(adapter, "read_sketch", {})).modelContent;
  const first = refOf(rs, / wall 2,2 -> 5,2/);
  const r = await run(adapter, "label_walls", { walls: [{ ref: first, label: "hull" }] });
  assert.equal(r.ok, true, r.modelContent);
  const L = Ly.readLayout(scene);
  assert.equal(L.walls.filter((w) => w.label === "hull").length, 1, "only the listed piece carries the flag");
  const runs = Rn.wallRuns(L.walls).filter((x) => x.label === "hull");
  assert.equal(runs.length, 1);
  const pieces = runs[0].walls.map((w) => `${(w.a[0] - 100) / 100},${(w.a[1] - 100) / 100}->${(w.b[0] - 100) / 100},${(w.b[1] - 100) / 100}`).sort();
  assert.deepEqual(pieces, ["2,2->5,2", "5,2->8,2"], "straight on through a plain joint, stopped at the T at 8,2");
  assert.ok(!Rn.wallRuns(L.walls).some((x) => x.label === "hull" && x.walls.some((w) => w.a[0] === w.b[0])), "no interior (vertical) wall carries it");
});

await test("3: label_walls takes a list of pieces (refs) and labels exactly those", async () => {
  const { scene, adapter } = fakeScene({ w: 20, h: 14 });
  await run(adapter, "add_room", { name: "hold", x: 2, y: 2, w: 10, h: 8 });
  const rs = (await run(adapter, "read_sketch", {})).modelContent;
  const n = refOf(rs, / wall 2,2 -> 12,2/), s = refOf(rs, / wall 2,10 -> 12,10/);
  assert.ok(n && s, rs);
  const r = await run(adapter, "label_walls", { walls: [{ refs: [n, s], label: "armored hull" }] });
  assert.equal(r.ok, true, r.modelContent);
  assert.equal(Ly.readLayout(scene).walls.filter((w) => w.label === "armored hull").length, 2);
  const tool = T.toolDefs().find((x) => x.name === "label_walls");
  assert.ok(tool.input_schema.properties.walls.items.properties.refs, JSON.stringify(tool.input_schema));
});

// ---------- 4: words beside what they name ----------

await test("4: the keyhole ring ditch's word lies in the ditch (flat), never in the courtyard it surrounds", () => {
  const lay = fixture("motte1");
  const d = labelsOf(lay, "flat").filter(([t]) => /water ditch/.test(t));
  assert.equal(d.length, 1);
  const [, x, y] = d[0];
  assert.ok(x < 4.5 || x > 35.5 || y < 4 || y > 26, `ditch word at ${x.toFixed(1)},${y.toFixed(1)}: inside the courtyard`);
});

await test("4: a strip of the ring in perspective keeps its word on the strip (2_motte, bottom strip: was 10 squares off)", () => {
  const lay = fixture("motte2");
  const ditches = labelsOf(lay, "perspective").filter(([t]) => /water ditch/.test(t));
  assert.equal(ditches.length, 4);
  assert.ok(ditches.some(([, x, y]) => y > 25.5 && Math.abs(x - 20) < 4), JSON.stringify(ditches));
  for (const [, x, y] of ditches) assert.ok(x < 4.5 || x > 35.5 || y < 4.5 || y > 25.5, `a ditch word at ${x.toFixed(1)},${y.toFixed(1)}`);
});

await test("4: a gate's word stays beside its gate (2_ship BLAST DOOR)", () => {
  const lay = fixture("ship2");
  const g = lay.walls.find((w) => w.label === "blast door");
  const sq = [(g.a[0] + g.b[0]) / 2, (g.a[1] + g.b[1]) / 2].map((v, i) => (v - (i ? lay.rect.y : lay.rect.x)) / lay.grid.size);
  for (const mode of ["flat", "perspective"]) {
    const w = labelsOf(lay, mode).find(([t]) => t === "BLAST DOOR");
    assert.ok(w, mode);
    assert.ok(Math.hypot(w[1] - sq[0], w[2] - sq[1]) < 4, `${mode}: BLAST DOOR at ${w[1].toFixed(1)},${w[2].toFixed(1)}, gate at ${sq}`);
  }
});

// ---------- 5: keyhole ring polygon ----------

await test("5: a keyhole ring's top (inset) has no slanted bank: the closing corner and the slit run along the edges", () => {
  const pts = [[500, 400], [4300, 400], [4300, 3200], [500, 3200], [500, 700], [800, 700], [800, 2900], [4000, 2900], [4000, 700], [800, 700], [500, 700], [500, 400]].map(([x, y]) => [(x - 400) / 100, (y - 300) / 100]);
  const top = G.shapePoly({ shape: "polygon", points: pts, rotation: 0 }, 0.5);
  for (const [x, y] of top) assert.ok(x >= 1.5 - 1e-6 && y >= 1.5 - 1e-6 && x <= 38.5 + 1e-6 && y <= 28.5 + 1e-6, JSON.stringify(top));
  assert.ok(top.some(([x, y]) => Math.abs(x - 1.5) < 1e-6 && Math.abs(y - 1.5) < 1e-6), "the outer corner is a square corner");
  // a straight corner (three points on one line) moves with its edge
  const sq = G.insetPoly([[0, 0], [5, 0], [10, 0], [10, 10], [0, 10]], 1);
  assert.deepEqual(sq.map((p) => p.map((v) => +v.toFixed(6))), [[1, 1], [5, 1], [9, 1], [9, 9], [1, 9]]);
});

await test("5: add_areas tells the agent a moat is one closed ring path", () => {
  const tool = T.toolDefs().find((x) => x.name === "add_areas");
  assert.match(JSON.stringify(tool), /moat[^"]*ONE closed ring/i);
  assert.match(fs.readFileSync(new URL("../scripts/sketch/agent/prompt.mjs", import.meta.url), "utf8"), /moat[^\n]*ONE closed ring/i);
});

// ---------- 7: judgement ----------

await test("7: a door drawn as a thing in its own doorway is an error (2_bank steel vault door), a door mat is not", async () => {
  const res = C.checkSketch(C.toSquares(fixture("bank2")));
  const op = res.issues.filter((x) => x.code === "object.opening");
  assert.equal(op.length, 1, C.checkText(res));
  assert.equal(op[0].level, "error");
  assert.match(op[0].msg, /steel vault door/);
  assert.ok(C.OPENING_THING.test("steel vault door") && C.OPENING_THING.test("portcullis") && !C.OPENING_THING.test("door mat") && !C.OPENING_THING.test("doorstop"));
});

await test("7: heights that hide play areas are named in view_sketch (1_motte: the chest, the Wooden Keep); none in a flat or low map", async () => {
  const lay = fixture("motte1");
  const hid = Rn.perspectiveHidden(lay);
  const chest = hid.find((h) => h.label === "chest");
  assert.ok(chest && chest.share >= Rn.HIDDEN_THING, JSON.stringify(hid));
  assert.ok(hid.some((h) => h.type === "room" && h.label === "Wooden Keep"), JSON.stringify(hid));
  assert.deepEqual(Rn.perspectiveHidden(lay, { mode: "flat" }), []);
  const text = T.hiddenText(lay);
  assert.match(text, /"chest" \d+% hidden/);
  assert.match(text, /if the GM set them, tell the GM instead of changing them/);
  assert.equal(T.hiddenText({ ...lay, view: { mode: "flat" } }), "");
  // through the tool
  const { adapter } = fakeScene({ w: 40, h: 30 });
  adapter.layout = async () => lay;
  const v = await run(adapter, "view_sketch", {});
  assert.equal(v.ok, true);
  assert.match(v.modelContent[0].text, /Hidden in this perspective[^\n]*"chest"/);
});

await test("7: the rules: an edit changes only what was asked; problems the agent did not make are suggestions", () => {
  const src = fs.readFileSync(new URL("../scripts/sketch/agent/prompt.mjs", import.meta.url), "utf8");
  assert.match(src, /never rename/i);
  assert.match(src, /turn_note/);
});

// ---------- 6: reply language / form / gender: the turn note ----------

await test("6: the turn note follows the language of THIS message, asks for plain short prose and no gendered first person in Polish", () => {
  assert.equal(Pr.replyLanguage("Zmień wysokość wieży na 3"), "Polish");
  assert.equal(Pr.replyLanguage("dodaj drzwi do pokoju"), "Polish");
  assert.equal(Pr.replyLanguage("Make the tower lower and add a door"), "English");
  assert.equal(Pr.replyLanguage("ok"), "");
  const pl = Pr.turnNote("Przesuń skrzynię w lewo");
  assert.match(pl, /in Polish/);
  assert.match(pl, /never use a gendered first person/);
  assert.match(pl, /no lists, no headings, no bold/);
  assert.match(pl, /earlier messages do not decide it/);
  const en = Pr.turnNote("Move the chest left");
  assert.match(en, /in English/);
  assert.doesNotMatch(en, /gendered/);
  assert.match(Pr.turnNote("???"), /grammatical gender/);
});

await test("6: the sketch pack gives the harness its turn note; versions are bumped (rules 8, tools 7, pack 708)", () => {
  assert.equal(Pr.SKETCH_RULES_VERSION, 8);
  assert.equal(T.TOOLS_VERSION, 7);
  assert.equal(Pk.PACK_VERSION, 708);
  const src = fs.readFileSync(new URL("../scripts/sketch/agent/pack.mjs", import.meta.url), "utf8");
  assert.match(src, /turnNote,/);
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
