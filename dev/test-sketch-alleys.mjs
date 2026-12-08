// Fixes from the alleys test scene painted for real in the three art styles (2026-12-09; evidence: three flat paints, gpt-image-2.6
// Flare high 2416x1744): a Restore that changed the schematic and the placeholders' ids, a new map-history "layout" version per
// paint of an unchanged sketch, a lamp post lying down and washing machines seen from the front, a named chain-link fence never
// painted as one, overhead fire escapes painted as things on the ground, layout invented under a style, and a grid ghost on the
// roofs. The prices: dev/test-image-cost.mjs; the style texts and their frame: dev/test-sketch-styles.mjs.
// No Foundry, no network, no paid calls. Run: node dev/test-sketch-alleys.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true }, i18n: { has: () => false, localize: (k) => k, format: (k) => k } };

const Ly = await import("../scripts/sketch/sketch-layout.mjs");
const Rn = await import("../scripts/sketch/sketch-render.mjs");
const Fr = await import("../scripts/sketch/sketch-frame.mjs");
const Fl = await import("../scripts/sketch/sketch-flow.mjs");
const H = await import("../scripts/maphistory/map-history-core.mjs");
const { fakeScene } = await import("./fixtures/fake-scene.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const src = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/**
 * The alleys in small: two buildings with doors, an alley between them with a named chain-link fence across it, ground areas
 * that overlap with no one standing on another (the alley strip and the sidewalk: equal stacking depth, the tie the renderer
 * used to break by document order), an overhead fire escape, a lamp post, washing machines, a light.
 */
function alleys() {
  const { scene, adapter } = fakeScene({ w: 24, h: 16 });
  const P = (x, y) => [100 + x * 100, 100 + y * 100];
  let n = 0;
  const W = (a, b, kind = "wall", label) => ({ _id: `w${n++}`, ...Ly.wallData({ a: P(...a), b: P(...b), kind, label }) });
  const D = (o) => ({ _id: `d${n++}`, ...Ly.placeholderData({ ...o, x: P(o.x, o.y)[0], y: P(o.x, o.y)[1], w: o.w * 100, h: o.h * 100 }) });
  const R = (o) => ({ _id: `r${n++}`, ...Ly.roomData({ ...o, x: P(o.x, o.y)[0], y: P(o.x, o.y)[1], w: o.w * 100, h: o.h * 100 }) });
  scene.walls.push(
    W([1, 1], [9, 1]), W([9, 1], [9, 9]), W([9, 9], [5, 9]), W([5, 9], [4, 9], "door"), W([4, 9], [1, 9]), W([1, 9], [1, 1]),
    W([13, 1], [21, 1]), W([21, 1], [21, 9]), W([21, 9], [17, 9]), W([17, 9], [16, 9], "door"), W([16, 9], [13, 9]), W([13, 9], [13, 1]),
    W([9, 5], [13, 5], "low", "chain-link fence")
  );
  scene.drawings.push(
    D({ label: "Side alley", x: 9, y: 0, w: 4, h: 12, layer: "floor" }),
    D({ label: "Sidewalk", x: 0, y: 10, w: 24, h: 2, layer: "floor" }),
    D({ label: "fire escape", x: 9, y: 2, w: 2, h: 2, layer: "overhead" }),
    D({ label: "street lamp post", x: 11, y: 12, w: 1, h: 1 }),
    D({ label: "washing machines", x: 2, y: 2, w: 4, h: 1 }),
    D({ label: "dumpster", x: 14, y: 2, w: 2, h: 1 }),
    R({ label: "Laundromat", x: 1, y: 1, w: 8, h: 8 }),
    R({ label: "Apartment Block", x: 13, y: 1, w: 8, h: 8 })
  );
  scene.lights.push({ _id: "l1", x: P(11.5, 12.5)[0], y: P(11.5, 12.5)[1], config: { bright: 100, dim: 200 } });
  return { scene, adapter };
}
const frameOf = (L) => Fr.planFrame({ rect: L.rect, outW: 1536, outH: 1024 });
const opsOf = (L, o = {}) => Rn.schematicOps(L, frameOf(L), { grid: Rn.PAINT_GRID, ...o }).ops;
const reorder = (scene) => { for (const k of ["walls", "lights", "drawings", "tiles"]) scene[k].reverse(); };

// ---------- 1. a Restore gives back the same sketch ----------

await test("1: the schematic and every word for the painter follow the sketch's content, never the scene's document order", () => {
  const { scene } = alleys();
  const L0 = Ly.readLayout(scene);
  const ops0 = opsOf(L0), persp0 = opsOf(L0, { perspective: { mode: "perspective", strength: 0.5, cx: 0.5, cy: 0.5 } });
  const desc0 = Fl.paintDescription(L0, "rainy alleys at night");
  reorder(scene);
  const L1 = Ly.readLayout(scene);
  assert.notDeepEqual(L1.objects.map((o) => o.id), L0.objects.map((o) => o.id), "the documents really are in another order");
  assert.deepEqual(opsOf(L1), ops0, "the same flat schematic (z_schdiff: the overlapping alley and sidewalk outlines swapped)");
  assert.deepEqual(opsOf(L1, { perspective: { mode: "perspective", strength: 0.5, cx: 0.5, cy: 0.5 } }), persp0, "and in perspective");
  assert.equal(Fl.paintDescription(L1, "rainy alleys at night"), desc0, "the same description (openings, words, named walls)");
  // the content order is the content's: ids, stored / hidden and Drawing / Tile play no part in it
  const a = { id: "a", label: "x", x: 1 }, b = { id: "b", label: "x", x: 0 };
  assert.deepEqual(Ly.canonicalLayout({ objects: [a, b] }).objects, Ly.canonicalLayout({ objects: [b, a] }).objects);
  assert.equal(Ly.contentKey({ ...a, stored: true, hidden: true, source: "Tile" }), Ly.contentKey({ ...a, id: "zz", source: "Drawing" }));
});

await test("1: put away and restored, the placeholders keep their ids and the schematic is the same (restore after reorder)", async () => {
  const { scene, adapter } = alleys();
  const L0 = Ly.readLayout(scene);
  const ops0 = opsOf(L0);
  // painting: every placeholder and room put away ("remove"), its data kept with its id
  const removed = scene.drawings.map((d) => ({ documentName: "Drawing", data: Fl.putAwayData(structuredClone(d)) }));
  assert.ok(removed.every((r) => r.data._id), "the id is kept");
  const ids0 = removed.map((r) => r.data._id).sort();
  await adapter.remove("Drawing", ids0);
  // meanwhile something else was drawn: the restored documents come back after it (another collection order)
  scene.drawings.push({ _id: "other", x: 0, y: 0, shape: { type: "r", width: 10, height: 10 }, text: "" });
  for (const [cls, data] of Fl.restoreBatches(removed, (c, id) => scene.drawings.some((d) => d._id === id))) await adapter.create(cls, data, { keepId: true });
  const L1 = Ly.readLayout(scene);
  assert.deepEqual([...L1.objects.map((o) => o.id), ...L1.rooms.map((r) => r.id)].sort(), ids0, "the same ids (the sketch agent works by id)");
  assert.deepEqual(opsOf(L1), ops0, "the same schematic");
  // an id taken since gets a new one (never a clash); one a painting hid comes back visible
  const taken = Fl.restoreBatches([{ documentName: "Drawing", data: { _id: "other", x: 1 } }, { documentName: "Tile", data: { _id: "t9" } }], (c, id) => id === "other");
  assert.deepEqual(taken.get("Drawing"), [{ x: 1 }]); assert.deepEqual(taken.get("Tile"), [{ _id: "t9" }]);
  assert.equal(Fl.putAwayData({ _id: "q", hidden: true }, true).hidden, false);
  assert.equal(Fl.putAwayData({ _id: "q", hidden: true }, false).hidden, true);
});

await test("1: the flow keeps the id when putting away and passes keepId when restoring", () => {
  const f = src("scripts/sketch/sketch-flow.mjs");
  const store = f.slice(f.indexOf("async function storePlaceholders"), f.indexOf("/** Ids of the object walls"));
  assert.ok(!/delete data\._id/.test(store), "no id dropped");
  assert.match(store, /putAwayData\(scene\.getEmbeddedDocument\(source, id\)\.toObject\(\), ourHidden\.has\(id\)\)/);
  const restore = f.slice(f.indexOf("export async function restoreSketch"), f.indexOf("export async function applySpec"));
  assert.match(restore, /restoreBatches\(st\.removed, \(c, id\) => !!scene\.getEmbeddedDocument\(c, id\)\)\) await scene\.createEmbeddedDocuments\(cls, data, \{ keepId: true \}\)/);
});

// ---------- 2. one map-history version per sketch ----------

await test("2: a layout's fingerprint ignores document order and ids; any change of walls, words, heights, objects or lights changes it", () => {
  const { scene } = alleys();
  const fp = (L) => H.layoutFingerprint(H.layoutFile(L));
  const L0 = Ly.readLayout(scene), f0 = fp(L0);
  assert.match(f0, /^[0-9a-z]{6,12}$/, "short (scene flags go to every client)");
  reorder(scene);
  assert.equal(fp(Ly.readLayout(scene)), f0, "same sketch, other order");
  scene.drawings.forEach((d, i) => { d._id = `new${i}`; });
  assert.equal(fp(Ly.readLayout(scene)), f0, "same sketch, new ids (a Restore by an older version)");
  const change = (fn) => { const { scene: s } = alleys(); fn(s); return fp(Ly.readLayout(s)); };
  assert.notEqual(change((s) => { s.walls.at(-1).flags["moinens-ai-gen"].sketchWall.label = "picket fence"; }), f0, "a wall's word");
  assert.notEqual(change((s) => { s.drawings[3].x += 100; }), f0, "an object moved");
  assert.notEqual(change((s) => { s.lights[0].x += 50; }), f0, "a light moved");
  assert.notEqual(change((s) => { s.walls.pop(); }), f0, "a wall gone");
  // the spec keeps a wall's word and height and an object's own height and terrain (a restore of the version rebuilds them)
  const spec = H.layoutToSpec({ ...L0, walls: [{ a: [100, 100], b: [300, 100], kind: "low", label: "chain-link fence", height: 0.8 }], objects: [{ label: "dock", shape: "rect", x: 100, y: 100, w: 200, h: 100, height: 0.5, elevation: 0.5 }] });
  assert.deepEqual(spec.walls[0], { a: [0, 0], b: [2, 0], kind: "low", height: 0.8, label: "chain-link fence" });
  assert.equal(spec.objects[0].height, 0.5); assert.equal(spec.objects[0].elevation, 0.5);
});

await test("2: the same sketch sent again is the same version (its `seen` moves); another sketch is a new one", () => {
  let r = H.withLayout(null, { id: "s1", layout: "h/a.json", thumb: "h/a.webp", at: 10, fp: "abc" });
  assert.equal(H.sameLayout(r, "abc").id, "s1");
  assert.equal(H.sameLayout(r, "zzz"), null);
  assert.equal(H.sameLayout(r, ""), null, "no fingerprint never matches");
  r = H.withLayoutSeen(r, "s1", 50);
  assert.equal(r.items.length, 1); assert.equal(r.items[0].seen, 50); assert.equal(r.items[0].at, 10, "its place in the timeline stays");
  const old = { v: 1, items: [{ id: "o", kind: "layout", layout: "h/o.json", at: 1, seen: 1 }], flats: [] };
  assert.equal(H.sameLayout(old, "abc"), null, "an entry from before fingerprints is never matched");
});

await test("2: recordSketch looks for the same sketch before it writes any file, and writes its fingerprint", () => {
  const f = src("scripts/maphistory/map-history.mjs");
  const body = f.slice(f.indexOf("export async function recordSketch"), f.indexOf("export async function restoreLayout"));
  const iFp = body.indexOf("H.layoutFingerprint(file)"), iSame = body.indexOf("if (H.sameLayout(H.recordOf(scene, lid), fp))"), iSave = body.indexOf("await saveJson("), iThumb = body.indexOf("saveThumb(");
  assert.ok(iFp > 0 && iSame > iFp && iSave > iSame && iThumb > iSave, `${iFp} ${iSame} ${iSave} ${iThumb}`);
  assert.match(body, /twin \? H\.withLayoutSeen\(r, twin\.id, at\) : H\.withLayout\(r, \{ id, layout: layoutPath, thumb, at, note, fp,/);
});

// ---------- 4. prompt adherence: strictly top-down, named walls, things overhead, no invented layout ----------

await test("4: strictly top-down: a lamp post is its top (never a pole lying down), appliances show their tops (never front doors)", () => {
  const p = Rn.SKETCH_PROMPT;
  assert.match(p, /nothing tall is ever laid down flat to show its length or its front/);
  assert.match(p, /a lamp post, street light, pole, post, column or sign is only its small top[^;]*never a pole lying on the ground/);
  assert.match(p, /washing machines, dryers, stoves, fridges, cabinets and other appliances show only their flat tops and lids, never their front doors, round glass portholes/);
});

await test("4: a named fence is exactly that structure: the legend defers to the word, the note names each run with its mark and what it is not", () => {
  const p = Rn.SKETCH_PROMPT;
  assert.match(p, /thin dark double line is a LOW WALL[^;]*as thin as drawn; one named by a word beside it is exactly what the word says \(see the named walls at the end\)/);
  const t = Rn.wallWordsText(Ly.readLayout(alleys().scene));
  assert.match(t, /^Walls named on the plan \(dark italic capitals beside a run of wall or fence\): chain-link fence \(a thin double line\)\. Paint each named run as exactly that structure/);
  assert.match(t, /a see-through one \(a chain-link fence, wire, a railing, bars\) shows the ground through it/);
  assert.match(t, /never a solid wall, ledge or kerb of another material, never left out/);
});

await test("4: things overhead are listed apart as raised structures, exactly what their word says, never things on the ground", () => {
  const p = Rn.SKETCH_PROMPT;
  assert.match(p, /a dashed teal outline with no fill is something OVERHEAD, raised above the ground \(a fire escape,/);
  assert.match(p, /a fire escape is steel-grating landings with railings and stairs, fixed to the wall it touches\); never turn it into a thing standing on the ground \(a dumpster, crate, grate, fence or a ladder lying flat\)/);
  const d = Fl.paintDescription(Ly.readLayout(alleys().scene), "");
  assert.match(d, /Words written on the plan \(paint these things, never the words\): [^.]*\./);
  const words = d.match(/never the words\): ([^.]*)\./)[1];
  assert.ok(!/fire escape/.test(words), `not among the things on the ground: ${words}`);
  assert.match(d, /Overhead \(dashed teal outlines: raised structures seen from above, each exactly what its word says, over the ground or floor under it\): fire escape\./);
  assert.ok(!/Overhead \(/.test(Rn.sketchDescription({ labels: ["table"] })), "none overhead: no line");
});

await test("4 (owner's ruling): the painter brings the place to life beyond the plan, but builds no wall, partition or barrier it lacks", async () => {
  const St = await import("../scripts/sketch/sketch-styles.mjs");
  const p = Rn.SKETCH_PROMPT;
  assert.match(p, /it chooses that room's floor and what fills it \(a room is never painted as a roof\);/);
  assert.match(p, /Bring the place to life: beyond what the plan names, fill it with the furniture, clutter, props, wear and signs of use and life/);
  assert.match(p, /a room with nothing drawn in it is still a lived-in room of its kind/);
  assert.match(p, /while every planned thing stays itself, in its place/);
  assert.match(p, /they never block a door, gate, window, stair or passage of the plan and never read as a wall, fence or barrier/);
  assert.match(p, /Build no structure the plan does not draw: no walls, partitions, inner rooms, doorways, low walls, fences, railings or ledges beyond the plan's bands and lines\./);
  assert.ok(!/Furnish only what the plan names|no extra furniture where the plan has none/.test(p), "the old ban on furniture beyond the plan is gone");
  // the shared template asks for it, so every style (the default too) has it; the style frame and texts stay about the look
  assert.ok(!/furniture|empty floor|leaves empty/.test(St.STYLE_HEAD + St.STYLE_TAIL));
  for (const s of Object.values(St.BUILTIN_STYLES ?? {})) assert.ok(!/bring .* to life|clutter|furnish|empty floor/i.test(s.text ?? ""), `${s.id}: look only`);
});

await test("4: the template change is a new default: the previous one is a legacy default (a saved copy of it is replaced), ASCII only", () => {
  assert.ok(Rn.isLegacySketchPrompt(Rn.LEGACY_SKETCH_PROMPTS[0]) && !Rn.isLegacySketchPrompt(Rn.SKETCH_PROMPT));
  assert.match(Rn.LEGACY_SKETCH_PROMPTS[0], /The thin magenta grid is only a ruler of the game grid/);
  assert.match(Rn.LEGACY_SKETCH_PROMPTS[0], /VIEW \(unless the notes at the end ask for CENTRAL PERSPECTIVE\)/, "the perspective-era default");
  assert.ok(/^[\x20-\x7e]+$/.test(Rn.SKETCH_PROMPT));
});

// ---------- 6. no grid ghost: the painter gets a ruler along the edges, never lines across the plan ----------

await test("6: the painter's schematic has only ruler ticks at the scene's edges; the agent's view keeps the grid lines", () => {
  const L = Ly.readLayout(alleys().scene), F = frameOf(L);
  const S = L.grid.size * F.k;
  const ticks = opsOf(L).filter((o) => o.grid);
  assert.equal(ticks.length, 2 * (24 + 1) + 2 * (16 + 1), "a tick at both ends of every grid line");
  const inner = (p) => p[0] > F.ox + S * 0.5 && p[0] < F.ox + F.cw - S * 0.5 && p[1] > F.oy + S * 0.5 && p[1] < F.oy + F.ch - S * 0.5;
  assert.ok(ticks.every((t) => t.ruler && !inner(t.a) && !inner(t.b)), "nothing inside the plan");
  assert.ok(ticks.every((t) => Math.hypot(t.b[0] - t.a[0], t.b[1] - t.a[1]) <= S * Rn.RULER_TICK + 1e-6));
  const lines = Rn.schematicOps(L, F).ops.filter((o) => o.grid);
  assert.equal(lines.length, 25 + 17, "the agent's view (grid: true, the default): full lines");
  assert.ok(lines.some((l) => inner([(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2])));
  assert.equal(Rn.schematicOps(L, F, { grid: false }).ops.filter((o) => o.grid).length, 0);
});

await test("6: the paint, the paint window's preview and renderSchematic send the ruler; the agent asks for lines; the prompt says ticks", () => {
  const f = src("scripts/sketch/sketch-flow.mjs");
  const paint = f.slice(f.indexOf("export async function paintFromSketch"), f.indexOf("export async function restoreSketch"));
  assert.match(paint, /grid: o\.grid !== false && PAINT_GRID/);
  assert.match(f, /const o = \{ \.\.\.RENDER_DEFAULTS, grid: PAINT_GRID, \.\.\.opts \};/);
  assert.match(src("scripts/sketch/sketch-app.mjs"), /renderSchematic\(scene, \{ grid: f\.grid\.checked && PAINT_GRID,/);
  assert.match(src("scripts/sketch/agent/agent-api.mjs"), /secrets: true, grid: true \}\)/);
  const p = Rn.SKETCH_PROMPT;
  assert.match(p, /The short magenta ticks along the edges of the plan only mark the squares of the game grid \(a ruler; the painting has no grid\)/);
  assert.match(p, /no grid, no ruler ticks, no lines or seams that repeat the game grid/);
  assert.ok(!/thin magenta grid/.test(p));
});

// ---------- 3. the window's price prices the prompt's text ----------

await test("3: the sketch window and the paint's limit price the long prompt's text (estimateGeneration description, prompt length)", () => {
  assert.match(src("scripts/sketch/sketch-app.mjs"), /estimateSketch\(scene, \{ description: paintDescription\(first\.layout, "", styleFor\(scene\)\) \}\)/);
  assert.match(src("scripts/sketch/sketch-flow.mjs"), /\.\.\.\(typeof description === "string" \? \{ description \} : \{\}\)/);
  const api = src("scripts/api.mjs");
  assert.match(api, /const promptChars = templateChars\(cfg\) \+ \(typeof description === "string" \? description\.trim\(\)\.length : 0\);/);
  assert.match(api, /"sync", \{ promptChars: prompt\.length \}\)\.limit \* count/);
});

console.log(`${passed} sketch alleys tests passed`);
