// Fixes from the second real paint run of the alleys scene (2026-12-09; six paints, three styles x flat / perspective,
// gpt-image-2.6 high): the price ignored the prompt's length once runs were logged (2.5-4 % low; the picker showed the limit
// beside a window showing the expected price), a painting filed in map history as "hand", false drift readings with a
// lasting warning, and the painter breaking the plan (portholes, a lamp post lying down, invented barriers, misplaced fire
// escapes, a solid chain-link, no halftone in Comic). The first run's fixes: dev/test-sketch-alleys.mjs.
// No Foundry, no network, no paid calls. Run: node dev/test-sketch-paint-run2.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true }, i18n: { has: () => false, localize: (k) => k, format: (k) => k } };

const Ly = await import("../scripts/sketch/sketch-layout.mjs");
const Rn = await import("../scripts/sketch/sketch-render.mjs");
const Fr = await import("../scripts/sketch/sketch-frame.mjs");
const Fl = await import("../scripts/sketch/sketch-flow.mjs");
const Ps = await import("../scripts/sketch/sketch-persp.mjs");
const St = await import("../scripts/sketch/sketch-styles.mjs");
const CL = await import("../scripts/cost-learning.mjs");
const MC = await import("../scripts/scene/map-chain.mjs");
const H = await import("../scripts/maphistory/map-history-core.mjs");
const { MODULE_ID } = await import("../scripts/constants.mjs");
const { readPng } = await import("./png-node.mjs");
const { alleys } = await import("./fixtures/alleys-scene.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const src = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const frameOf = (L) => Fr.planFrame({ rect: L.rect, outW: 1536, outH: 1024 });
const PERSP = { mode: "perspective", strength: 0.5, cx: 0.5, cy: 0.5 };
const opsOf = (L, o = {}) => Rn.schematicOps(L, frameOf(L), { grid: Rn.PAINT_GRID, ...o }).ops;

// ---------- 1. the price follows the prompt's length ----------

// the first run's three flat paints, as the call log has them (gpt-image-2.6 high 2416x1744, one reference: the schematic)
const KEY = { provider: "openai", model: "gpt-image-2.6", quality: "high", size: "2416x1744", refsCount: 1 };
const V1 = [[3480, 0.099174], [3509, 0.099319], [3501, 0.099279]].map(([inT, cost], i) => ({
  ...KEY, ts: `2026-12-09T10:0${i}:00Z`, status: "ok", costKind: "actual", kind: "fast", cost, tokens: { in: inT, img: 1518, out: 0 }
}));
// the second run: the whole prompt's length and what each paint was billed
const V2 = { painted_flat: [10500, 0.101659], ink_flat: [11125, 0.102399], comic_flat: [10962, 0.102224], painted_persp: [11413, 0.102634], ink_persp: [12038, 0.103374], comic_persp: [11875, 0.103199] };

await test("1: the learned price = the logged costs without their prompt text + this prompt's text (within 1.5 % of every bill; the median was 2-4 % low)", () => {
  const l = CL.summarize(V1).get(CL.learnKey(KEY, "sync"));
  assert.ok(l && l.n === 3);
  assert.ok(Math.abs(l.base - 0.089364) < 1e-6, `the cost without its text: ${l.base}`);
  for (const [name, [chars, billed]] of Object.entries(V2)) {
    const p = CL.learnedPrice(l, { provider: "openai", mode: "sync", promptChars: chars });
    assert.ok(Math.abs(p.display / billed - 1) < 0.015, `${name}: ${p.display.toFixed(6)} vs billed ${billed}`);
    assert.ok(l.median / billed - 1 < -0.02, `${name}: the old price (the median) really was low`);
    assert.ok(p.limit >= p.display * CL.LIMIT_MARGIN - 1e-12 && p.limit >= billed, `${name}: the limit covers the bill`);
  }
  for (const s of ["painted", "ink", "comic"]) {
    const at = (v) => CL.learnedPrice(l, { provider: "openai", promptChars: V2[`${s}_${v}`][0] }).display;
    assert.ok(at("persp") > at("flat"), `${s}: the longer perspective prompt costs more`);
  }
  // no known length, or a provider whose table does not price the prompt: the median of whole costs, as before
  assert.deepEqual(CL.learnedPrice(l, { provider: "openai" }), { display: l.median, limit: CL.learnedLimit(l) });
  assert.deepEqual(CL.learnedPrice(l, { provider: "openrouter", promptChars: 12000 }), { display: l.median, limit: CL.learnedLimit(l) });
  // batch prices its text at the batch rate
  assert.ok(CL.learnedPrice(l, { provider: "openai", mode: "batch", promptChars: 12000 }).display < CL.learnedPrice(l, { provider: "openai", promptChars: 12000 }).display);
});

await test("1: estimateInfo and the batch limit pass the prompt's length to the learned price; the picker shows the expected price", () => {
  const g = src("scripts/generate-flow.mjs");
  const info = g.slice(g.indexOf("export function estimateInfo"), g.indexOf("export function estimateFast"));
  assert.match(info, /return \{ \.\.\.learnedPrice\(l, \{ provider: cfg\.provider, model: cfg\.model, mode, promptChars \}\), source: "learned", n: l\.n \};/);
  assert.doesNotMatch(info, /l\.median/);
  assert.match(src("scripts/cost-learning.mjs"), /const p = learnedPrice\(l, \{ provider, model, mode: "batch", promptChars \}\);/);
  assert.match(src("scripts/api.mjs"), /"sync", \{ promptChars: prompt\.length \}\)\.display \* count/);
});

// ---------- 2. a Restore lets the map history name the painting first ----------

await test("2: settleHistory settles the map history while the tool's record still names the picture (else it is filed as 'hand')", async () => {
  const scene = { id: "s1", sketch: { painted: "p.webp", previous: "a.webp" } };
  let rec = H.withShown(null, { path: "a.webp", at: 1 });
  rec = H.withShown(rec, { path: "p.webp", from: "a.webp", at: 2 });
  assert.equal(H.entryOf(rec, "p.webp").pending, true, "a fresh picture waits for the settle (700 ms)");
  const settle = async (sc) => { rec = H.settled(rec, { current: "p.webp", ...(sc.sketch ? { sketch: sc.sketch } : {}) }); };
  const saved = globalThis.game;
  globalThis.game = { ...saved, modules: { get: (id) => (id === MODULE_ID ? { api: { history: { settle } } } : null) } };
  try {
    // the race of the second run: the Restore removed the record first, the debounced settle came after it
    const raced = H.settled(rec, { current: "p.webp" });
    assert.equal(H.entryOf(raced, "p.webp").kind, "hand");
    await MC.settleHistory(scene);   // the fix: before the Restore touches the record
    delete scene.sketch;
    assert.equal(H.entryOf(rec, "p.webp").kind, "sketch");
    assert.equal(H.entryOf(H.settled(rec, { current: "a.webp" }), "p.webp").kind, "sketch", "a later settle keeps it");
    // never blocks a Restore: no history, or one that throws
    globalThis.game = { ...saved, modules: { get: () => ({ api: { history: { settle: async () => { throw new Error("x"); } } } }) } };
    const warn = console.warn; console.warn = () => {};
    try { await MC.settleHistory(scene); } finally { console.warn = warn; }
    globalThis.game = { ...saved, modules: { get: () => undefined } };
    await MC.settleHistory(scene);
  } finally { globalThis.game = saved; }
});

await test("2: every tool's Restore settles the history before it changes its record", () => {
  const body = (file, name) => { const s = src(file); const i = s.indexOf(`export async function ${name}`); assert.ok(i >= 0, name); return s.slice(i, s.indexOf("\n}\n", i)); };
  const sk = body("scripts/sketch/sketch-flow.mjs", "restoreSketch");
  assert.ok(sk.indexOf("await settleHistory(scene)") > 0 && sk.indexOf("await settleHistory(scene)") < sk.indexOf("const st = sketchState(scene)"), "sketch: before its record is read for the Restore");
  const fl = body("scripts/flatten/flatten-flow.mjs", "restoreFlatten");
  assert.match(fl, /await settleHistory\(/);
  const up = body("scripts/upscale/upscale-flow.mjs", "restoreOriginal");
  assert.match(up, /if \(t\.kind === "scene"\) await settleHistory\(t\.doc\)/);
  for (const [f, b] of [["flatten", fl], ["upscale", up]]) {
    const at = b.indexOf("settleHistory("), writes = [b.indexOf("updateState("), b.indexOf("unsetFlag("), b.indexOf("setFlag(")].filter((i) => i >= 0);
    assert.ok(writes.every((i) => i > at), `${f}: settled before any record write`);
  }
});

// ---------- 3. drift: no false readings on the real pairs ----------

await test("3: drift on real pairs (half size): the alleys ink / comic paints are measured, not moved; a real drift is still undone", () => {
  const pairs = JSON.parse(fs.readFileSync(new URL("./fixtures/drift-real/pairs.json", import.meta.url), "utf8"));
  const run = (name) => {
    const { square, ref = name } = pairs[name];
    const a = readPng(new URL(`./fixtures/drift-real/${ref}.ref.png`, import.meta.url)), b = readPng(new URL(`./fixtures/drift-real/${name}.paint.png`, import.meta.url));
    const d = Fr.measureDrift(a.px, b.px, a.w, a.h, { square });
    return { ...d, sx: d.dx / square, sy: d.dy / square };
  };
  // old: dx -2.71 squares, not measured (a lasting warning); comic: dx 2.84, scale 1.11, not measured
  for (const name of ["alleys-ink-flat", "alleys-comic-persp"]) {
    const d = run(name);
    assert.ok(d.confident, `${name}: measured (margin ${d.margin})`);
    assert.ok(!d.used && Math.hypot(d.sx, d.sy) < 0.3 && Math.abs(d.scale - 1) < 0.01, `${name}: no move (${d.sx.toFixed(2)}, ${d.sy.toFixed(2)}, ${d.scale})`);
  }
  // the house of the first real test: painted about 1.2 squares up and 4 % large, moved back
  const h = run("house-drift");
  assert.ok(h.confident && h.used, "measured and used");
  assert.ok(Math.abs(h.sy + 1.2) < 0.25 && Math.abs(h.sx) < 0.3 && h.scale > 1.02 && h.scale < 1.06, `(${h.sx.toFixed(2)}, ${h.sy.toFixed(2)}, ${h.scale})`);
});

// ---------- 4. the plan's marks and words for what the painter broke ----------

await test("4: what a thing shows from above, by its word: posts and appliances (things on the ground only); see-through fences", () => {
  for (const w of ["street lamp post", "lamp posts", "Street light", "bollard", "utility pole"]) assert.equal(Ly.viewClass(w), "post", w);
  for (const w of ["washing machines", "dryer", "stove", "fridge", "vending machine"]) assert.equal(Ly.viewClass(w), "appliance", w);
  for (const w of ["dumpster", "stacked boxes", "folding table", "poles apart?"]) assert.notEqual(Ly.viewClass(w), "appliance", w);
  assert.equal(Ly.viewClass("dumpster"), "");
  assert.equal(Ly.viewClass("lamp post", "overhead"), "");
  assert.equal(Ly.viewClass("washer", "floor"), "");
  assert.ok(Ly.seeThrough({ kind: "low", label: "chain-link fence" }) && Ly.seeThrough({ kind: "low", label: "iron railing" }));
  assert.ok(!Ly.seeThrough({ kind: "low", label: "stone wall" }) && !Ly.seeThrough({ kind: "wall", label: "chain-link fence" }) && !Ly.seeThrough({ kind: "low" }));
  // perspective: a post stands tall and shows only its top; an appliance is waist high
  assert.equal(Ps.objectHeight({ label: "street lamp post", layer: "object" }), Ps.OBJECT_HEIGHTS.post);
  assert.ok(Ps.topOnly({ label: "street lamp post", layer: "object" }));
  assert.equal(Ps.objectHeight({ label: "washing machines", layer: "object" }), Ps.OBJECT_HEIGHTS.appliance);
  assert.ok(!Ps.topOnly({ label: "washing machines", layer: "object" }));
});

await test("4: the schematic draws a post's ring and dot, an appliance's back strip and units, dotted area edges, hatched overhead plates, a see-through fence with posts", () => {
  const L = Ly.readLayout(alleys().scene), F = frameOf(L);
  for (const persp of [false, true]) {
    const ops = opsOf(L, persp ? { perspective: PERSP } : {}), tag = persp ? "perspective" : "flat";
    const post = ops.filter((o) => o.mark === "post");
    assert.equal(post.length, 2, `${tag}: a ring and a dot`);
    assert.ok(post[0].r > post[1].r && post[1].fill === Rn.COLORS.mark && post[0].stroke === Rn.COLORS.mark);
    // the washing machines (4 x 1 squares against the laundromat's north wall): a strip along the north, three lines between four units
    const strip = ops.filter((o) => o.mark === "appliance"), units = ops.filter((o) => o.mark === "unit");
    assert.equal(strip.length, 1, tag);
    assert.equal(units.length, 3, tag);
    assert.ok(Math.abs(strip[0].a[1] - strip[0].b[1]) < 2, `${tag}: across the row`);
    if (!persp) {
      const top = F.oy + (2 - 0) * L.grid.size * F.k, y = strip[0].a[1];
      assert.ok(y > top && y < top + 0.3 * L.grid.size * F.k, `${tag}: near the back (north) side: ${y} vs ${top}`);
    }
    // ground areas: a dotted edge; the fire escape: a hatched plate in its dashed outline
    const areas = ops.filter((o) => o.op === "shape" && o.layer === "floor");
    assert.ok(areas.length === 2 && areas.every((o) => o.cap === "round" && o.dash[0] < 0.01 && o.dash[1] > 1), tag);
    const over = ops.filter((o) => o.op === "shape" && o.layer === "overhead");
    assert.ok(over.length === 1 && over[0].hatch && over[0].hatch.color === Rn.COLORS.overheadHatch && over[0].dash[0] > 1, tag);
    // the chain-link fence: posts every FENCE_POST square, no double line, no solid face
    const fence = ops.filter((o) => o.seeThrough || o.fencePost);
    assert.ok(fence.some((o) => o.seeThrough) && fence.filter((o) => o.fencePost).length >= 8, `${tag}: a line with posts (${fence.length})`);
    assert.ok(!ops.some((o) => o.core && o.kind === "low"), `${tag}: no low double line (the only low wall is the chain-link)`);
    if (persp) assert.ok(ops.some((o) => o.post), "perspective: the fence's posts rise from the ground");
  }
});

await test("4: a see-through fence piece that takes its word by continuing a named one straight on is drawn as the fence, flat and in perspective (it was a double line / a solid face)", () => {
  const L0 = Ly.readLayout(alleys().scene);
  const i = L0.walls.findIndex((w) => Ly.seeThrough(w));
  assert.ok(i >= 0, "the alleys fixture has a chain-link fence");
  const w = L0.walls[i], m = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
  // the named piece, then an unnamed piece continuing it straight on (it carries no word of its own)
  const first = { ...w, a: w.a, b: m }, rest = { ...w, id: `${w.id}-cont`, a: m, b: w.b, label: "" };
  const L = { ...L0, walls: [...L0.walls.slice(0, i), first, rest, ...L0.walls.slice(i + 1)] };
  // one decision for the mark and the word: the run is see-through, so every piece of it is
  const run = Rn.wallRuns(L.walls).find((r) => r.walls.includes(rest));
  assert.ok(run && run.label === w.label && run.walls.includes(first) && run.seeThrough, "the unnamed piece is in the named see-through run");
  const fence = Rn.seeThroughWalls(L.walls);
  assert.ok(fence.has(first) && fence.has(rest), "both pieces are see-through");
  assert.match(Rn.wallWordsText(L), /chain-link fence \(a thin line with posts\)/);
  assert.ok(!/chain-link fence \([^)]*double line/.test(Rn.wallWordsText(L)));
  for (const persp of [false, true]) {
    const ops = opsOf(L, persp ? { perspective: PERSP } : {}), tag = persp ? "perspective" : "flat";
    assert.ok(!ops.some((o) => o.kind === "low" && !o.seeThrough && o.op === "line"), `${tag}: no low double line anywhere (the only low walls are the fence)`);
    assert.ok(!ops.some((o) => o.face && o.kind === "low"), `${tag}: no solid low face`);
    // flat: one fence line per piece; perspective: per square-long unit of each piece (on top of its posts)
    const lines = ops.filter((o) => o.seeThrough).length;
    assert.ok(persp ? lines >= 2 : lines === 2, `${tag}: both pieces are a thin fence line (${lines})`);
    assert.ok(ops.filter((o) => o.fencePost).length >= 8, `${tag}: posts along the whole run`);
    if (persp) assert.ok(ops.filter((o) => o.post).length >= 8, `perspective: posts rise along the whole run (${ops.filter((o) => o.post).length})`);
  }
});

await test("4: paintOps clips the hatch to its shape and outlines the shape itself after it (the hatch spilled over the plan)", () => {
  const log = [];
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : (...a) => log.push([k, ...a])),
    set: (t, k, v) => { log.push([`=${String(k)}`, v]); return true; }
  });
  Rn.paintOps(ctx, [{ op: "shape", kind: "rect", cx: 50, cy: 50, w: 40, h: 20, rotation: 0, fill: null, stroke: "#0f766e", width: 2, dash: [4, 2], hatch: { step: 5, color: "#a8a8a8", width: 1 } }]);
  const names = log.map((x) => x[0]);
  const clip = names.indexOf("clip"), rects = names.map((n, i) => (n === "rect" ? i : -1)).filter((i) => i >= 0);
  assert.ok(clip > 0 && rects[0] < clip, "the shape's path is traced before the clip");
  const strokes = names.map((n, i) => (n === "stroke" ? i : -1)).filter((i) => i >= 0);
  assert.equal(strokes.length, 2, "the hatch, then the outline");
  assert.ok(rects.length === 2 && rects[1] > strokes[0] && rects[1] < strokes[1], "the outline strokes the shape traced again, not the hatch lines");
  assert.ok(names.slice(clip, strokes[0]).filter((n) => n === "lineTo").length >= 4, "hatch lines inside the clip");
});

await test("4: the prompt v5 legend names the new marks and spells out the barriers never to build; v4 is a legacy default", () => {
  const p = Rn.SKETCH_PROMPT;
  assert.match(p, /\(drawn as a small ring with a dark dot in its middle\) is only its small round top seen from straight above/);
  assert.match(p, /nothing tall is ever laid down flat to show its length or its front, in any style/);
  assert.match(p, /\(drawn with a dark strip along their back edge, and lines between the units of a row\) show only their flat tops and lids/);
  assert.match(p, /pale beige shapes with a dotted green edge are ground areas[^;]*; their edge is only where one surface meets another, flush with the ground \(at most a kerb\), never a fence, wall, railing or barrier;/);
  assert.match(p, /a dashed teal outline over a light diagonal hatch is something OVERHEAD/);
  assert.match(p, /one at each hatched outline and none elsewhere\); never move it to another wall/);
  assert.match(p, /a thin dark line with small round posts along it is a SEE-THROUGH FENCE \(chain-link, wire mesh, a railing\)[^;]*never a solid wall, board or ledge;/);
  assert.match(p, /no fence or railing along a building front or a pavement, nothing across the mouth of an alley, street or passage, no stub or end of a wall sticking out where the band stops; every passage open on the plan stays open end to end\./);
  // owner's rulings kept: the place brought to life, strictly top-down, named walls as named, an architect's grey plan
  assert.match(p, /Bring the place to life/);
  assert.match(p, /strict orthographic view from directly above/);
  assert.match(p, /one named by a word beside it is exactly what the word says/);
  assert.match(p, /drawn like an architect's plan in plain greys/);
  assert.ok(/^[\x20-\x7e]+$/.test(p));
  assert.ok(!/dashed green outline/.test(p), "the area mark is no longer dashed");
  // the run-2 default is a legacy one (a saved copy of it is replaced at start); the GM's own template is not
  assert.ok(Rn.isLegacySketchPrompt(Rn.LEGACY_SKETCH_PROMPTS[0]) && !Rn.isLegacySketchPrompt(Rn.SKETCH_PROMPT));
  assert.match(Rn.LEGACY_SKETCH_PROMPTS[0], /a lamp post, street light, pole, post, column or sign is only its small top \(a cap or the lamp head/);
  assert.ok(!Rn.isLegacySketchPrompt(Rn.SKETCH_PROMPT.replace("rich detail", "rich detail, rain")));
});

await test("4: the description lists ground areas apart (flush, never fences), things seen only from their tops, and overhead plates in their outlines", () => {
  const L = Ly.readLayout(alleys().scene);
  const d = Fl.paintDescription(L, "rainy alleys");
  const words = d.match(/never the words\): ([^.]*)\./)[1];
  assert.ok(!/Side alley|Sidewalk|fire escape/.test(words), `the ground areas and the fire escape are not things on the ground: ${words}`);
  assert.match(d, /Ground areas \(dotted edges on the plan: surfaces flush with the ground, never fences, walls or barriers\): Side alley, Sidewalk\./);
  assert.match(d, /Seen only from their tops \(a ring with a dot on the plan\): street lamp post: each is only its small round top \(a lamp head with its glow, or a cap\), its pole hidden straight below it, never a pole lying on the ground\./);
  assert.match(d, /Appliances seen only from their tops \(a dark strip along the back on the plan\): washing machines: flat tops and lids with the controls along the back edge, never front doors, round glass portholes or dials\./);
  assert.match(d, /Overhead \(hatched plates in dashed teal outlines: [^)]*exactly in its own outline and against the wall it touches[^)]*\): fire escape\./);
  assert.match(Rn.wallWordsText(L), /chain-link fence \(a thin line with posts\)/);
  // nothing of the kind: no line
  const bare = Rn.sketchDescription({ labels: ["table"] });
  assert.ok(!/Ground areas|Seen only|Appliances|Overhead/.test(bare));
  // the description's parts are one builder (paintDescription = sketchDescription(descriptionParts))
  assert.equal(d, Rn.sketchDescription(Fl.descriptionParts(L, "rainy alleys")));
});

await test("4: Comic asks for halftone everywhere (no halftone in either comic paint); its previous text is a legacy default; looks only", () => {
  const comic = St.BUILTIN_STYLES.find((s) => s.id === "comic");
  assert.match(comic.text, /Printed Ben-Day halftone dot screens everywhere: every shadow shape and every mid-tone \(ground, roofs, wall tops, objects alike\) is filled with a regular pattern of round dots, big and clearly visible/);
  assert.match(comic.text, /the halftone is the main texture of the whole picture, never left out/);
  assert.match(St.LEGACY_STYLE_TEXTS.comic[0], /Ben-Day halftone dot screens \(regular round dots, clearly visible\) fill the shadow shapes and some mid-tones\./);
  assert.equal(St.LEGACY_STYLE_TEXTS.comic.length, 2);
  assert.ok(!/wall|fence|door|furnish|clutter/i.test(comic.text.replace(/wall tops/g, "")), "style decides only the look");
});

console.log(`${passed} sketch paint run 2 tests passed`);
