// Flatten in a chain with map variants, sketch and upscale (flatten-core "the chain", variant-core flatMarkOf / switchBlock /
// sourceFor): a level is modelled as {shown picture, tiles, flatten record, variants record, sketch record, upscale record}, every
// picture remembers which tiles are baked into it, and each tool step runs the same pure rules its flow runs (the flows' use of
// them is pinned at the end). After every step: no tile is visible while its pixels are in the shown picture (no double tiles);
// a switch never shows a picture lacking hidden tiles; the first original stays reachable; every picture change made by flatten /
// variants carries the depth from the picture on show. Run from the module folder: node dev/test-flatten-chain.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "../scripts/flatten/flatten-core.mjs";
import * as V from "../scripts/variant/variant-core.mjs";

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const err = (code) => Object.assign(new Error(code), { code });

// ---------- the model ----------
const O = "maps/O.webp";
function level(tiles = ["t1", "t2"]) {
  return {
    src: O, n: 0, files: new Map([[O, new Set()]]), carries: [],
    tiles: new Map(tiles.map((id) => [id, { id, hidden: false, flag: null }])),
    flat: null, vrec: null, sketch: null, up: null, job: null
  };
}
const fresh = (L, stem) => `${stem}-${++L.n}.webp`;
function setSrc(L, to, { carry = true } = {}) {
  if (carry && L.src && L.src !== to) L.carries.push([L.src, to]);
  L.src = to;
}
/** No visible tile whose pixels are in the shown picture. */
function noDouble(L, why) {
  const baked = L.files.get(L.src) ?? new Set();
  for (const t of L.tiles.values()) assert.ok(t.hidden || !baked.has(t.id), `double tile ${t.id} on ${L.src} (${why})`);
}
/** Every hidden (flattened) tile is in the shown picture. */
function noMissing(L, why) {
  const baked = L.files.get(L.src) ?? new Set();
  for (const t of L.tiles.values()) if (t.flag) assert.ok(baked.has(t.id), `tile ${t.id} hidden but not in ${L.src} (${why})`);
}
const markOf = (L) => (p) => V.flatMarkOf(L.flat, L.vrec, p);

// flatten-flow runFlatten: bake the visible tiles into a new file of the same framing, record, carry, show, hide the tiles
function flatten(L) {
  const bake = [...L.tiles.values()].filter((t) => !t.hidden && !t.flag);
  if (!bake.length) throw err("noTiles");
  const R = fresh(L, "f/flat");
  L.files.set(R, new Set([...(L.files.get(L.src) ?? []), ...bake.map((t) => t.id)]));
  L.flat = C.nextRecord(L.flat, { original: L.src, result: R, tiles: bake.map((t) => t.id) });
  setSrc(L, R);
  for (const t of bake) Object.assign(t, { hidden: true, flag: { level: "L" } });
  return R;
}
// flatten-flow restoreFlatten
function restoreFlatten(L) {
  if (!L.flat) throw err("notFlat");
  const how = C.restoreDecision({ rec: L.flat, current: L.src, markOf: markOf(L), sketch: L.sketch, upscale: L.up });
  if (how.refuse) throw err(how.refuse);
  if (how.bg === "original") setSrc(L, L.flat.original);
  for (const t of L.tiles.values()) if (t.flag) Object.assign(t, { hidden: false, flag: null });
  L.flat = null;
  return how;
}
// variant-flow prepareVariant + finishVariant (the picture changed, the framing kept: the same baked tiles)
function prepareVariant(L, preset = "night") {
  const source = V.sourceFor(L.vrec, L.src, L.flat);
  L.job = { src: source, preset, flat: V.flatMarkOf(L.flat, L.vrec, source) };
  return L.job;
}
function finishVariant(L, { show = true } = {}) {
  const j = L.job; L.job = null;
  const path = fresh(L, `v/${j.preset}`);
  L.files.set(path, new Set(L.files.get(j.src) ?? []));
  const item = { id: `i${L.n}`, preset: j.preset, path, from: j.src, flat: j.flat };
  L.vrec = V.withVariant(L.vrec, item);
  const blocked = show ? V.switchBlock(L.flat, L.vrec, path) : "";
  if (show && !blocked) switchVariant(L, { path });
  return { path, blocked };
}
const variant = (L, preset, o) => { prepareVariant(L, preset); return finishVariant(L, o).path; };
// variant-flow switchVariant
function switchVariant(L, { path = "", id = "" } = {}) {
  const to = path || (id === "base" ? L.vrec?.base : L.vrec?.items?.find((i) => i.id === id)?.path) || "";
  if (!to || !V.entryOf(L.vrec, to)) throw err("notInList");
  if (L.src === to) return false;
  const b = V.switchBlock(L.flat, L.vrec, to);
  if (b) throw err(b);
  setSrc(L, to);
  noMissing(L, "switch");
  return true;
}
const pathOf = (L, preset) => L.vrec.items.find((i) => i.preset === preset)?.path;
// sketch-flow paintFromSketch / restoreSketch (a new painting from the walls, no tiles baked in; restore only while it is on show)
function sketch(L) {
  const P = fresh(L, "s/map");
  L.files.set(P, new Set());
  const previous = L.sketch?.painted && L.sketch.painted === L.src ? L.sketch.previous : L.src;
  setSrc(L, P, { carry: false });
  L.sketch = { painted: P, previous };
  return P;
}
function restoreSketch(L) {
  if (!L.sketch) return false;
  if (L.src === L.sketch.painted) setSrc(L, L.sketch.previous, { carry: false });
  L.sketch = null;
  return true;
}
// upscale-flow useResult / restoreOriginal (same framing, same baked tiles; restore is not guarded)
function upscale(L) {
  const U = fresh(L, "u/x2");
  L.files.set(U, new Set(L.files.get(L.src) ?? []));
  L.up = { applied: true, result: U, original: L.up?.applied ? L.up.original : L.src };
  setSrc(L, U);
  return U;
}
function restoreUpscale(L) {
  if (!L.up?.original) return false;
  setSrc(L, L.up.original);
  L.up = { ...L.up, applied: false };
  return true;
}
const throwsCode = (fn, code) => assert.throws(fn, (e) => e.code === code, `expected ${code}`);

// ---------- the orders ----------

test("flatten -> variant -> restore flatten: back to the original, tiles once, the variant stays listed but cannot be shown", () => {
  const L = level();
  const R = flatten(L);
  const N = variant(L, "night");
  assert.equal(L.src, N); noDouble(L, "variant of flat");
  assert.equal(L.vrec.base, R); assert.equal(L.vrec.baseFlat, R); assert.equal(L.vrec.items[0].flat, R);
  const how = restoreFlatten(L);
  assert.equal(how.bg, "original");
  assert.equal(L.src, O, "the flattened lineage's original is back");
  noDouble(L, "after restore");
  assert.deepEqual(L.carries.at(-1), [N, O], "depth carried from the variant on show to the original");
  // the list still knows them (no lost pictures) but refuses them: their tiles would show twice
  assert.deepEqual(V.entriesOf(L.vrec).map((e) => e.path), [R, N]);
  throwsCode(() => switchVariant(L, { path: N }), "flatGone");
  throwsCode(() => switchVariant(L, { id: "base" }), "flatGone");
  noDouble(L, "after refused switches");
  // a new variant now is made from the picture on show (no baked tiles), not from the flattened base
  assert.equal(prepareVariant(L).src, O); assert.equal(L.job.flat, "");
  const W = finishVariant(L).path;
  assert.equal(L.src, W); noDouble(L, "variant after restore");
  // the flattened base became an earlier map, still listed, still refused
  assert.equal(L.vrec.base, O);
  assert.equal(L.vrec.items.find((i) => i.path === R)?.flat, R);
  throwsCode(() => switchVariant(L, { path: R }), "flatGone");
});

test("flatten -> variant -> show the flattened original -> restore flatten: the original back as before", () => {
  const L = level();
  const R = flatten(L);
  variant(L, "winter");
  switchVariant(L, { id: "base" });
  assert.equal(L.src, R);
  restoreFlatten(L);
  assert.equal(L.src, O); noDouble(L, "restore");
});

test("variant -> flatten -> switch variant: refused while flattened (the variant lacks the tiles), fine after restore", () => {
  const L = level();
  const N = variant(L, "night");
  const R = flatten(L);
  assert.equal(L.flat.original, N);
  throwsCode(() => switchVariant(L, { path: O }), "flattened");
  throwsCode(() => switchVariant(L, { path: N }), "flattened");
  assert.equal(L.src, R); noDouble(L, "refused");
  restoreFlatten(L);
  assert.equal(L.src, N, "the picture flattened was the night variant");
  noDouble(L, "restore");
  assert.ok(switchVariant(L, { id: "base" }));
  assert.equal(L.src, O);
});

test("variant -> flatten -> variant of the flat map -> switch to Earlier map / variants -> restore", () => {
  const L = level();
  const N = variant(L, "night", { show: false });
  const R = flatten(L);
  const W = variant(L, "winter");
  // list: earlier map O, night of O, base R (flattened), winter of R
  assert.equal(L.vrec.base, R);
  const earlier = L.vrec.items.find((i) => i.preset === "original");
  assert.equal(earlier.path, O); assert.equal(earlier.flat, "");
  throwsCode(() => switchVariant(L, { id: earlier.id }), "flattened");
  throwsCode(() => switchVariant(L, { path: N }), "flattened");
  assert.ok(switchVariant(L, { id: "base" })); noDouble(L, "base");
  assert.ok(switchVariant(L, { path: W })); noDouble(L, "winter");
  restoreFlatten(L);
  assert.equal(L.src, O); noDouble(L, "restore");
  assert.deepEqual(L.carries.at(-1), [W, O]);
  // now the other way round: the pre-flatten pictures show, the flattened ones are refused
  assert.ok(switchVariant(L, { path: N })); noDouble(L, "night");
  throwsCode(() => switchVariant(L, { path: W }), "flatGone");
  throwsCode(() => switchVariant(L, { id: "base" }), "flatGone");
  // a new variant while the night variant shows is made from the night's own original, O
  assert.equal(prepareVariant(L, "dusk").src, O);
});

test("flatten -> variant -> switch to Earlier map (no flattening on it) -> restore: refused switch, restore from the variant", () => {
  const L = level();
  variant(L, "night", { show: false });
  switchVariant(L, { id: "base" });
  flatten(L);
  const W = variant(L, "winter");
  const earlier = L.vrec.items.find((i) => i.preset === "original");
  throwsCode(() => switchVariant(L, { id: earlier.id }), "flattened");
  assert.equal(L.src, W);
  restoreFlatten(L);
  assert.equal(L.src, O); noDouble(L, "restore");
  assert.equal(switchVariant(L, { id: earlier.id }), false, "the earlier map is on show again");
});

test("flatten -> sketch -> restore flatten: refused (sketch first); sketch restore -> flatten restore = the original", () => {
  const L = level();
  const R = flatten(L);
  sketch(L);
  throwsCode(() => restoreFlatten(L), "sketchOnTop");
  assert.ok(L.flat, "nothing changed"); noDouble(L, "refused");
  restoreSketch(L);
  assert.equal(L.src, R); noDouble(L, "sketch restored");
  restoreFlatten(L);
  assert.equal(L.src, O); noDouble(L, "flatten restored");
});

test("flatten -> variant -> sketch -> restore: refused; sketch restore brings the variant, flatten restore the original", () => {
  const L = level();
  flatten(L);
  const W = variant(L, "winter");
  sketch(L);
  throwsCode(() => restoreFlatten(L), "sketchOnTop");
  restoreSketch(L);
  assert.equal(L.src, W);
  restoreFlatten(L);
  assert.equal(L.src, O); noDouble(L, "end");
});

test("sketch -> flatten -> restore flatten / sketch in either order: no double tiles", () => {
  const A = level();
  const P = sketch(A);
  flatten(A);
  restoreFlatten(A);
  assert.equal(A.src, P); noDouble(A, "flatten restore");
  restoreSketch(A);
  assert.equal(A.src, O); noDouble(A, "sketch restore");
  const B = level();
  sketch(B);
  const R = flatten(B);
  restoreSketch(B);   // the painting is not on show: sketch leaves the picture (its own rule)
  assert.equal(B.src, R); noDouble(B, "sketch restore under flatten");
  restoreFlatten(B);
  noDouble(B, "flatten restore");
});

test("flatten -> upscale -> restore flatten: refused (upscale first)", () => {
  const L = level();
  const R = flatten(L);
  upscale(L);
  throwsCode(() => restoreFlatten(L), "upscaleOnTop");
  restoreUpscale(L);
  assert.equal(L.src, R);
  restoreFlatten(L);
  assert.equal(L.src, O); noDouble(L, "end");
});

test("flatten twice through a variant: both flattened files are the lineage; restore = the first original", () => {
  const L = level(["t1", "t2", "t3"]);
  L.tiles.get("t3").hidden = true;   // hidden: not baked the first time
  const R1 = flatten(L);
  const W = variant(L, "winter");
  L.tiles.get("t3").hidden = false;  // the GM shows it, flattens again (on the winter variant)
  const R2 = flatten(L);
  assert.deepEqual(C.resultsOf(L.flat), [R1, R2]);
  assert.equal(L.flat.original, O);
  // R1 and the winter variant hold t1, t2 but not t3 (hidden now): only the newest flattened file may show
  throwsCode(() => switchVariant(L, { id: "base" }), "flattened");
  throwsCode(() => switchVariant(L, { path: W }), "flattened");
  assert.equal(L.src, R2);
  // a variant made now comes from R2 and may show
  const D = variant(L, "dusk");
  assert.equal(L.src, D); assert.equal(L.vrec.base, R2);
  restoreFlatten(L);
  assert.equal(L.src, O); noDouble(L, "end");
});

test("a variant job prepared while flattened, finished after the restore: kept in the list, not shown", () => {
  const L = level();
  flatten(L);
  prepareVariant(L, "night");
  restoreFlatten(L);
  const r = finishVariant(L);
  assert.equal(r.blocked, "flatGone");
  assert.equal(L.src, O); noDouble(L, "end");
});

test("random orders of every tool: never double tiles, never a switch that hides tiles from view", () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const ops = [
    (L) => flatten(L), (L) => restoreFlatten(L), (L) => variant(L, "night"), (L) => variant(L, "dusk", { show: false }),
    (L) => { const e = V.entriesOf(L.vrec); if (e.length) switchVariant(L, { path: e[rnd(e.length)].path }); },
    (L) => sketch(L), (L) => restoreSketch(L), (L) => upscale(L), (L) => restoreUpscale(L),
    (L) => { const t = [...L.tiles.values()].find((x) => !x.flag && x.hidden); if (t) t.hidden = false; }
  ];
  const allowed = new Set(["noTiles", "notFlat", "flattened", "flatGone", "sketchOnTop", "upscaleOnTop", "notInList"]);
  for (let run = 0; run < 400; run++) {
    const L = level(["t1", "t2", "t3"]);
    for (const t of L.tiles.values()) t.hidden = rnd(3) === 0;
    for (let step = 0; step < 14; step++) {
      const k = rnd(ops.length);
      try { ops[k](L); } catch (e) { if (!allowed.has(e.code)) throw e; }
      // upscale's own Restore is unguarded (it may show its original over hidden tiles): that tool's matter, only doubles count
      noDouble(L, `run ${run} step ${step} op ${k}`);
    }
  }
});

// ---------- the flows use these rules ----------

test("flows: flatten restore asks restoreDecision with the variants' marks, the sketch and the upscale record", () => {
  const f = read("scripts/flatten/flatten-flow.mjs");
  const r = f.slice(f.indexOf("export async function restoreFlatten"));
  assert.match(r, /C\.restoreDecision\(\{ rec, current, \.\.\.\(await chainOf\(scene, lid, rec\)\) \}\)/);
  assert.match(r, /if \(how\.refuse\) throw err\(how\.refuse\)/);
  assert.match(r, /carry\(\{ scene, levelId: lid, from: current, to: rec\.original, kind: "restore" \}\)/);
  assert.match(f, /markOf: \(p\) => flatMarkOf\(rec, vrec, p\)/);
  assert.match(f, /\[SKETCH_FLAG\]/);
  const lang = (l) => JSON.parse(read(`lang/${l}.json`));
  for (const l of ["en", "pl"]) {
    const j = lang(l);
    for (const k of ["AIIMG.Flatten.Err.sketchOnTop", "AIIMG.Flatten.Err.upscaleOnTop", "AIIMG.Variant.Blocked.flattened", "AIIMG.Variant.Blocked.flatGone"]) assert.ok(j[k], `${l} ${k}`);
  }
});

test("flows: variants mark the job / item, switch is guarded, the list says why an entry is blocked", () => {
  const f = read("scripts/variant/variant-flow.mjs");
  assert.match(f, /const source = V\.sourceFor\(rec, current, flatRec\)/);
  assert.match(f, /flat: V\.flatMarkOf\(flatRec, rec, source\)/);
  const sw = f.slice(f.indexOf("export async function switchVariant"));
  assert.ok(sw.indexOf("V.switchBlock(") < sw.indexOf("carryMapDepth"), "guard before the depth carry and the picture");
  const fin = f.slice(f.indexOf("export async function finishVariant"), f.indexOf("export async function switchVariant"));
  assert.match(fin, /st\.variant\?\.flat/);
  assert.match(fin, /V\.switchBlock\(/);
  assert.match(f, /blocked: e\.path === current \? "" : V\.switchBlock\(flat, rec, e\.path\)/);
  assert.match(read("templates/variant-dialog.hbs"), /\{\{#if blocked\}\}disabled\{\{\/if\}\}/);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
