// Sketch fixes after the owner's third look at the re-rendered bank (2026-12-08): "Sidewalk napis wychodzi na ścianie"
// (a thin strip under a wall: in perspective the wall's top hid it, its word fell back onto the wall's edge), "manager desk"
// ran out of its desk's top (the white halo was not kept clear), and "Szafka zasłania okno" (a bookshelf and a filing cabinet
// half a square from a window: check.mjs object.window). No Foundry, no network, no paid calls.
// Run from the module folder: node dev/test-sketch-realgen3.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true }, i18n: { localize: (k) => k, format: (k) => k } };

const G = await import("../scripts/sketch/agent/geometry.mjs");
const C = await import("../scripts/sketch/agent/check.mjs");
const T = await import("../scripts/sketch/agent/tools.mjs");
const Pr = await import("../scripts/sketch/agent/prompt.mjs");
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
const MOD = "moinens-ai-gen";
const run = (adapter, name, input) => T.runSketchTool(name, input, { adapter });
const P = (x, y) => [100 + x * 100, 100 + y * 100];
const persp = (scene, v = {}) => { scene.flags = { [MOD]: { [Ly.VIEW_FLAG]: { mode: "perspective", ...v } } }; };
const sq = async (adapter) => C.toSquares(await adapter.layout());

// ---------- 1: no word on a wall ----------

/** Does a drawn band (a line of `width`; butt ends in perspective, else round caps) reach into box b? */
const bandMeets = (o, b) => {
  if (o.cap === "butt") {
    const L = Math.hypot(o.b[0] - o.a[0], o.b[1] - o.a[1]) || 1, n = [-(o.b[1] - o.a[1]) / L * o.width / 2, (o.b[0] - o.a[0]) / L * o.width / 2];
    const band = [[o.a[0] + n[0], o.a[1] + n[1]], [o.b[0] + n[0], o.b[1] + n[1]], [o.b[0] - n[0], o.b[1] - n[1]], [o.a[0] - n[0], o.a[1] - n[1]]];
    return G.polysOverlap([[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]], band);
  }
  // round caps: sampled along the line, the exact distance to the box
  const n = Math.max(2, Math.ceil(Math.hypot(o.b[0] - o.a[0], o.b[1] - o.a[1]) / 2));
  for (let i = 0; i <= n; i++) {
    const x = o.a[0] + ((o.b[0] - o.a[0]) * i) / n, y = o.a[1] + ((o.b[1] - o.a[1]) * i) / n;
    if (Math.hypot(Math.max(b.x0 - x, 0, x - b.x1), Math.max(b.y0 - y, 0, y - b.y1)) < o.width / 2) return true;
  }
  return false;
};

/** The real bank (second real run, Sonnet): a building filling the scene, a 1-square sidewalk right under its south wall and a
 *  street over both; a bookshelf, a filing cabinet and an ATM in front of windows. */
const BANK = JSON.parse(fs.readFileSync(new URL("./fixtures/sketch-bank.json", import.meta.url), "utf8"));

await test("1: the bank's sidewalk word stays off the wall band and the wall faces (flat and perspective)", () => {
  for (const v of [{ mode: "flat" }, { mode: "perspective", strength: 0.1, cx: 0.5, cy: 0.5 }]) {
    const lay = BANK;
    const f = Fr.planFrame({ rect: lay.rect, outW: 2368, outH: 1628 });
    const { ops, labels } = Rn.schematicOps(lay, f, { ...Rn.RENDER_DEFAULTS, perspective: v });
    const l = labels.get([...labels.keys()].find((k) => k.startsWith("o:TsO3lEoLdhz2mNyr")));
    assert.ok(l, `${v.mode}: the sidewalk has its word`);
    // the word with its halo, against every drawn wall band (its full drawn width; the sidewalk lies under a window) and every face
    const m = Lb.HALO * l.px;
    const box = { x0: l.cx - l.w / 2 - m, y0: l.cy - l.h / 2 - m, x1: l.cx + l.w / 2 + m, y1: l.cy + l.h / 2 + m };
    const bands = ops.filter((o) => o.op === "line" && ["wall", "window", "door", "secret", "gate", "bars", "low"].includes(o.kind));
    assert.ok(bands.length, "wall bands drawn");
    for (const b of bands) {
      assert.ok(!bandMeets(b, box), `${v.mode}: "sidewalk" at ${l.cx.toFixed(0)},${l.cy.toFixed(0)} touches the wall band ${JSON.stringify(b.a)}-${JSON.stringify(b.b)}`);
    }
    const faces = ops.filter((o) => o.op === "poly" && o.face).map((o) => o.points);
    const bp = [[box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1]];
    assert.ok(!faces.some((p) => G.polysOverlap(bp, p)), `${v.mode}: not on a wall face`);
    // no word of the bank touches a wall band
    for (const [id, w] of labels) {
      const mm = Lb.HALO * w.px, bx = { x0: w.cx - w.w / 2 - mm, y0: w.cy - w.h / 2 - mm, x1: w.cx + w.w / 2 + mm, y1: w.cy + w.h / 2 + mm };
      for (const b of bands) assert.ok(!bandMeets(b, bx), `${v.mode}: ${id} touches a wall band`);
    }
  }
});

await test("1: beside a shape is judged from its visible part; a word never crosses a wall to its shape's other side", () => {
  // a strip whose pole lies under a wall band (the leaning wall top hides most of it): the word goes beside its open part
  const walls = [{ a: [0, 50], b: [400, 50] }];
  const items = [{ id: "s", text: "strip", poly: [[0, 44], [400, 44], [400, 70], [0, 70]], px: 20, minPx: 14, inside: false, others: [] }];
  const l = Lb.layoutLabels(items, { walls, wallPad: 8, bounds: { x0: 0, y0: 0, x1: 400, y1: 200 } }).get("s");
  assert.ok(l.cy - l.h / 2 > 50 + 8, `below the wall, clear of it (${l.cy})`);
  // a desk against a wall: its word never goes across the wall into the next room
  const desk = [{ id: "d", text: "a very long desk name", poly: [[100, 52], [160, 52], [160, 80], [100, 80]], px: 20, minPx: 14, inside: false, others: [] }];
  const d = Lb.layoutLabels(desk, { walls, wallPad: 4, bounds: { x0: 0, y0: 0, x1: 400, y1: 200 } }).get("d");
  assert.ok(d.cy > 50, `on the desk's side of the wall (${d.cy})`);
});

await test("1: nothing fits -> the fallback pays most for a wall (with the clearance a placed word keeps)", () => {
  // a shape between two walls with no room inside or beside: the fallback picks a spot off both walls over one on a wall
  const walls = [{ a: [0, 40], b: [300, 40] }, { a: [0, 60], b: [300, 60] }];
  const items = [{ id: "x", text: "word", poly: [[0, 41], [300, 41], [300, 59], [0, 59]], px: 30, minPx: 30 }];
  const l = Lb.layoutLabels(items, { walls, wallPad: 3, bounds: { x0: 0, y0: 0, x1: 300, y1: 100 } }).get("x");
  assert.equal(l.fits, false);
  // (a room name stays among its candidates: inside; all of them touch a wall, the least is chosen) - no crash, a place given
  assert.ok(Number.isFinite(l.cx) && Number.isFinite(l.cy));
});

// ---------- 2: the halo stays inside the shape ----------

await test("2: a word that fits keeps its white halo inside its shape (\"manager desk\" ran out of its desk)", () => {
  const measure = Lb.approxWidth;
  // a desk just wide enough for the one-line word without the halo: it must wrap or shrink, never touch the edge
  const px = 33, w1 = measure("manager desk", px);
  const W = w1 + 2 * 2 + 1, poly = [[0, 0], [W, 0], [W, 110], [0, 110]];
  const l = Lb.layoutLabels([{ id: "m", text: "manager desk", poly, px, minPx: 12, inside: false }], { measure }).get("m");
  assert.ok(l.fits);
  const m = Lb.HALO * l.px;
  assert.ok(l.cx - l.w / 2 - m >= 0 && l.cx + l.w / 2 + m <= W, `halo inside: ${l.lines.join("/")} at ${l.px.toFixed(1)}px, w ${l.w.toFixed(1)} in ${W.toFixed(1)}`);
  assert.ok(l.cy - l.h / 2 - m >= 0 && l.cy + l.h / 2 + m <= 110);
  // the halo share matches the painter's stroke (lineWidth 0.22 px, half of it outside the glyphs)
  assert.match(String(Rn.paintOps), /lineWidth = Math\.max\(2, px \* 0\.22\)/);
  assert.equal(Lb.HALO, 0.11);
});

// ---------- 3: solid things hiding a window ----------

await test("3: check_sketch warns about a solid thing in front of a window (bookshelf, filing cabinet); a low one may stand under it", async () => {
  const { adapter } = fakeScene({ w: 20, h: 14 });
  await run(adapter, "add_room", { name: "office", x: 1, y: 1, w: 8, h: 6, openings: [{ side: "w", at: 2, kind: "door" }, { side: "e", at: 1, width: 2, kind: "window" }, { side: "e", at: 4, width: 1, kind: "window" }] });
  await run(adapter, "add_objects", { objects: [
    { label: "bookshelf", x: 7.5, y: 1.5, w: 1, h: 3, block: "solid" },   // half a square from the window at y 2..4
    { label: "desk", x: 7, y: 5, w: 1.4, h: 1, block: "low" },           // under the window at y 5..6
    { label: "wardrobe", x: 2, y: 4, w: 1, h: 2, block: "solid" }          // far from every window
  ] });
  const res = C.checkSketch(await sq(adapter));
  const win = res.issues.filter((x) => x.code === "object.window");
  assert.equal(win.length, 1, C.checkText(res));
  assert.equal(win[0].level, "warn");
  assert.match(win[0].msg, /"bookshelf" .* stands in front of window .* hides it/);
  assert.match(C.checkText(res), /warn object\.window/);
  // a warning only: the GM may place anything by hand, the sketch stays valid
  assert.equal(res.errors, 0, C.checkText(res));
  // moved a square back from the window: clear
  const m = await sq(adapter);
  const ref = m.objects.find((o) => o.label === "bookshelf").ref;
  await run(adapter, "edit_elements", { edits: [{ ref, dx: -1.1 }] });
  assert.ok(!C.checkSketch(await sq(adapter)).issues.some((x) => x.code === "object.window"));
  // beside the window's span (a cabinet next to it, not in front of it): clear
  await run(adapter, "edit_elements", { edits: [{ ref, x: 7.5, y: 4.1, h: 0.8 }] });
  assert.ok(!C.checkSketch(await sq(adapter)).issues.some((x) => x.code === "object.window"), C.checkText(C.checkSketch(await sq(adapter))));
  // the real bank: the bookshelf, the filing cabinet and the ATM each hide a window
  const bank = C.checkSketch(C.toSquares(BANK)).issues.filter((x) => x.code === "object.window").map((x) => x.msg.match(/"([^"]+)"/)[1]).sort();
  assert.deepEqual(bank, ["ATM", "bookshelf", "filing cabinet"]);
  // doors keep their own check (same zone code)
  assert.equal(C.WINDOW_CLEAR, 1);
  assert.equal(C.DOOR_CLEAR, 0.5);
});

await test("3: the rules and the check tool name it; versions bumped", () => {
  assert.match(Pr.SKETCH_GUIDE, /1 square in front of windows for anything solid/);
  assert.match(T.toolDefs().find((t) => t.name === "check_sketch").description, /solid ones hiding windows/);
  assert.equal(Pr.SKETCH_RULES_VERSION, 7);
  assert.equal(T.TOOLS_VERSION, 6);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
