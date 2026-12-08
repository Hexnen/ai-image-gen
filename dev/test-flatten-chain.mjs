// Flatten in a chain with map variants, sketch and upscale (flatten-core "the chain", variant-core flatMarkOf / switchBlock /
// sourceFor, scene/map-chain.mjs restoreDecision: the one Restore rule of flatten, sketch and upscale): a level is modelled as
// {shown picture, tiles, flatten record, variants record, sketch record, upscale record}, every picture remembers which tiles are
// baked into it (and which hidden tiles it was painted / set over), and each tool step runs the same pure rules its flow runs (the
// flows' use of them is pinned at the end). After every step: no tile is visible while its pixels are in the shown picture (no
// double tiles); no hidden tile is missing from the shown picture unless a painting / a picture set by hand replaced it (no
// missing look); a refused Restore changes nothing (no lost record); every order of the tools undone last-first ends at the first
// original; every picture change made by flatten / variants / upscale carries the depth from the picture on show.
// Repeated upscales (a new job while an earlier upscale is on show, a dropped job) keep ONE original: the picture before the first.
// A job's result goes on show (upscale "Use", a variant's "show") only while its source is still the picture a new job would be
// made from (map-chain staleSource, in the flows, not just the window): it never replaces a change made meanwhile (no lost change:
// every map change, a flattening, a painting, a picture set by hand, a mark the shown picture carries, is kept by a result shown).
// The map's version history (maphistory/map-history-core.mjs, 2026-12-08): every picture shown is an entry of the level's
// timeline; a jump to any entry puts back the flatten state it was shown with (record + tiles: alignTiles) and the picture, depth
// carried only within one frame, every tool record left as it is. The same invariants hold with jumps in any order (no double
// tiles, no missing look, refusals change nothing, every record can still be undone), no picture shown is ever lost from the
// timeline, and a jump carries depth exactly between pictures of one framing. Without the timeline's `heldOf` (map-chain layerOf)
// the random orders find doubled tiles after a jump (an upscale of a flattened map shown again after its own Restore).
// Run from the module folder: node dev/test-flatten-chain.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import * as C from "../scripts/flatten/flatten-core.mjs";
import * as V from "../scripts/variant/variant-core.mjs";
import * as M from "../scripts/scene/map-chain.mjs";
import { keptRecord } from "../scripts/upscale/upscale-core.mjs";
import * as H from "../scripts/maphistory/map-history-core.mjs";
import { MODULE_ID } from "../scripts/constants.mjs";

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
    over: new Map([[O, new Set()]]),   // hidden tiles a picture was painted / set over (its look replaced them on purpose)
    marks: new Map([[O, new Set()]]),   // the map changes a picture carries (flattenings, paintings, pictures set by hand); looks (upscale, variants) add none
    tiles: new Map(tiles.map((id) => [id, { id, hidden: false, flag: null }])),
    flat: null, vrec: null, sketch: null, up: null, job: null,
    upFiles: new Set(),   // every upscale result made (a Restore of the upscale must never bring one of them back)
    hist: null, shown: new Set([O]), at: 0, ids: 0,   // the map history (maphistory/map-history-core.mjs) and every picture ever shown
    frames: new Map([[O, O]])   // the framing of each picture (a look of a picture keeps it; a painting / a picture set by hand has its own)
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
/** Every hidden (flattened) tile is in the shown picture (or the picture was painted / set over it on purpose). */
function noMissing(L, why) {
  const baked = L.files.get(L.src) ?? new Set(), over = L.over.get(L.src) ?? new Set();
  for (const t of L.tiles.values()) if (t.flag) assert.ok(baked.has(t.id) || over.has(t.id), `tile ${t.id} hidden but not in ${L.src} (${why})`);
}
const markOf = (L) => (p) => V.flatMarkOf(L.flat, L.vrec, p);
/** A new file made from `from` (same framing): the same baked tiles, + `bake`; the same painted-over tiles. */
function derive(L, to, from, bake = [], mark = "") {
  L.frames.set(to, L.frames.get(from) ?? from);
  L.files.set(to, new Set([...(L.files.get(from) ?? []), ...bake]));
  L.over.set(to, new Set(L.over.get(from) ?? []));
  L.marks.set(to, new Set([...(L.marks.get(from) ?? []), ...(mark ? [mark] : [])]));
}
/** A job's result `to` put on show over the picture on show keeps every change that picture carries (no lost change). */
function noLostChange(L, to, why) {
  const has = L.marks.get(to) ?? new Set();
  for (const m of L.marks.get(L.src) ?? []) assert.ok(has.has(m), `${why}: ${to} (a look of an older picture) would replace ${L.src} and lose change ${m}`);
}
/** Test switch: off = the flows without the staleSource check (the random orders must then find the lost change). */
const FLOW = { staleCheck: true, held: true };
const flagged = (L) => [...L.tiles.values()].filter((t) => t.flag).map((t) => t.id);
/** restoreDecision of `tool` on the model (the flows pass the same records: map-chain readChain). */
const chain = (L) => ({ current: L.src, flat: L.flat, markOf: markOf(L), vrec: L.vrec, sketch: L.sketch, upscale: L.up, heldOf: FLOW.held ? H.heldOf(L.hist) : null });
const decide = (L, tool) => M.restoreDecision(tool, chain(L));

// flatten-flow runFlatten: bake the visible tiles into a new file of the same framing, record, carry, show, hide the tiles
function flatten(L) {
  const bake = [...L.tiles.values()].filter((t) => !t.hidden && !t.flag);
  if (!bake.length) throw err("noTiles");
  const R = fresh(L, "f/flat");
  derive(L, R, L.src, bake.map((t) => t.id), `flat:${R}`);
  L.flat = C.nextRecord(L.flat, { original: L.src, result: R, tiles: bake.map((t) => t.id) });
  setSrc(L, R);
  for (const t of bake) Object.assign(t, { hidden: true, flag: { level: "L", hidden: false } });
  return R;
}
// flatten-flow restoreFlatten
function restoreFlatten(L) {
  if (!L.flat) throw err("notFlat");
  const how = decide(L, "flatten");
  if (how.refuse) throw err(how.refuse);
  if (how.bg === "original") setSrc(L, L.flat.original);
  for (const t of L.tiles.values()) if (t.flag) Object.assign(t, { hidden: false, flag: null });
  L.flat = null;
  return how;
}
// variant-flow prepareVariant + finishVariant (the picture changed, the framing kept: the same baked tiles)
function prepareVariant(L, preset = "night") {
  const source = V.sourceFor(L.vrec, L.src, L.flat);
  L.job = { src: source, preset, flat: M.heldMark(source, chain(L)) };
  return L.job;
}
function finishVariant(L, { show = true } = {}) {
  const j = L.job; L.job = null;
  const path = fresh(L, `v/${j.preset}`);
  derive(L, path, j.src);
  const item = { id: `i${L.n}`, preset: j.preset, path, from: j.src, flat: j.flat };
  // the map changed while the job ran: listed, not shown (variant-flow finishVariant, map-chain staleSource on the record before)
  const stale = FLOW.staleCheck ? M.staleSource(j.src, V.sourceFor(L.vrec, L.src, L.flat)) : "";
  L.vrec = V.withVariant(L.vrec, item);
  const blocked = show ? V.switchBlock(L.flat, L.vrec, path) || stale : "";
  if (show && !blocked) { noLostChange(L, path, "variant show"); switchVariant(L, { path }); }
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
// sketch-flow paintFromSketch / restoreSketch (a new painting from the walls, no tiles baked in, painted over the hidden ones;
// restore: map-chain restoreDecision "sketch", the shapes come back and the record goes unless refused)
function sketch(L) {
  const b = L.sketch ? M.buriedBy("sketch", chain(L)) : "";
  if (b) throw err(b);
  const P = fresh(L, "s/map");
  L.files.set(P, new Set()); L.over.set(P, new Set(flagged(L))); L.marks.set(P, new Set([`paint:${P}`])); L.frames.set(P, P);
  const previous = L.sketch?.painted && L.sketch.painted === L.src ? L.sketch.previous : L.src;
  setSrc(L, P, { carry: false });
  L.sketch = { painted: P, previous };
  return P;
}
function restoreSketch(L) {
  if (!L.sketch) return false;
  const how = decide(L, "sketch");
  if (how.refuse) throw err(how.refuse);
  if (how.bg === "original") setSrc(L, L.sketch.previous, { carry: false });
  L.sketch = null;
  return how;
}
// upscale-flow prepareUpscale / startJob / useResult / discardJob / restoreOriginal (same framing, same baked tiles), with the
// flows' own pure rules: map-chain upscalePicture / upscaleKeep / buriedBy / restoreDecision "upscale", upscale-core keptRecord.
// L.up = the one upscale record of the level: a job {src, result, applied, original, priorResult} or keptRecord's.
/** prepareUpscale: the picture a job is made from (the original while an upscale is on show): map-chain upscaleSource. */
const upscaleSource = (L) => M.upscaleSource(L.up, L.src);
function startUpscale(L) {
  const b = M.upscalePicture(L.up) ? M.buriedBy("upscale", chain(L)) : "";   // startJob keepBuriedRecord
  if (b) throw err(b);
  const keep = L.up ? M.upscaleKeep(L.up, chain(L)) : null;
  const src = upscaleSource(L);
  const U = fresh(L, "u/x2");
  derive(L, U, src); L.upFiles.add(U);   // the stitched result (made now: the model has no tiles)
  L.up = { src, result: U, applied: false, original: keep?.original ?? "", priorResult: keep?.result ?? "" };
  return U;
}
function useUpscale(L) {
  if (!L.up?.result || L.up.applied || !L.up.src) throw err("noJob");
  // useResult itself (every caller, not only the window) refuses a job whose source is not the picture prepareUpscale reads now
  const stale = FLOW.staleCheck ? M.staleSource(L.up.src, upscaleSource(L)) : "";
  if (stale) throw err(stale);
  noLostChange(L, L.up.result, "upscale Use");
  const original = M.upscaleKeep(L.up, chain(L))?.original ?? L.src;
  setSrc(L, L.up.result);
  L.up = { ...L.up, original, applied: true, priorResult: "" };
  return L.up.result;
}
function discardUpscale(L) {
  if (!L.up) return false;
  const b = M.upscalePicture(L.up) ? M.buriedBy("upscale", chain(L)) : "";   // discardJob keepBuriedRecord
  if (b) throw err(b);
  const keep = M.upscaleKeep(L.up, chain(L));
  L.up = keep ? keptRecord(L.up, keep) : null;
  return true;
}
/** One upscale used at once (start + "Use"). */
const upscale = (L) => { startUpscale(L); return useUpscale(L); };
function restoreUpscale(L) {
  if (!L.up?.original || !M.upscalePicture(L.up)) return false;
  const how = decide(L, "upscale");
  if (how.refuse) throw err(how.refuse);
  if (how.bg === "original") {
    setSrc(L, L.up.original);
    // (after a history jump to an earlier upscale result, a new upscale is made from that picture as from one set by hand: its
    // Restore rightly goes back to it)
    if (!L.jumped) assert.ok(!L.upFiles.has(L.src), `an upscale Restore brought back an upscale result ${L.src}`);
  }
  L.up = { ...L.up, applied: false, priorResult: "" };
  return how;
}
// a picture the GM sets by hand (no tool's record knows it; its look replaces whatever is hidden)
function byHand(L) {
  const X = fresh(L, "h/map");
  L.files.set(X, new Set()); L.over.set(X, new Set(flagged(L))); L.marks.set(X, new Set([`hand:${X}`])); L.frames.set(X, X);
  setSrc(L, X, { carry: false });
  return X;
}
const throwsCode = (fn, code) => assert.throws(fn, (e) => e.code === code, `expected ${code}`);

// the map history (maphistory/map-history-core.mjs + map-history.mjs): the level-update hook records the picture on show
// (withShown: the flatten record as it is when the picture changes), settle finds what each picture is once the tools wrote their
// records and checks the flatten state of the picture on show (settled). The model records after each step (the steps are whole).
function track(L, from) {
  if (L.src !== from) {
    L.hist = H.withShown(L.hist, { path: L.src, from, flat: L.flat, at: ++L.at * 1000, id: () => `e${++L.ids}` });
    L.shown.add(L.src);
  }
  L.hist = H.settled(L.hist, chain(L));
}
/** Run a step and record what it showed (as the hooks do; a refused step changes nothing, so nothing is recorded). */
function step(L, fn) {
  const from = L.src;
  try { return fn(L); } finally { track(L, from); }
}
/** map-history jumpTo: the flatten state the entry was shown with (record first, then the depth, the picture, the tiles). */
function jump(L, path) {
  const v = H.entryOf(L.hist, path);
  const plan = H.jumpPlan(L.hist, v, { current: L.src, flat: L.flat });
  if (plan.refuse) throw err(plan.refuse);
  if (plan.same) return false;
  const docs = [...L.tiles.values()].map((t) => ({ id: t.id, hidden: t.hidden, flags: t.flag ? { [MODULE_ID]: { [C.FLAT_FLAG]: t.flag } } : {} }));
  const { show, hide } = H.alignTiles(docs, "L", plan.flat);
  L.flat = plan.flat ? JSON.parse(JSON.stringify(plan.flat)) : null;
  const from = L.src;
  L.jumped = true;
  setSrc(L, path, { carry: plan.carry });
  // depth goes with the picture exactly within one framing (a painting / a picture set by hand has its own depth)
  assert.equal(plan.carry, L.frames.get(from) === L.frames.get(path), `jump ${from} -> ${path}: carry ${plan.carry} but frames ${L.frames.get(from)} / ${L.frames.get(path)}`);
  for (const d of show) { const t = L.tiles.get(d.id); Object.assign(t, { hidden: !!t.flag.hidden, flag: null }); }
  for (const d of hide) { const t = L.tiles.get(d.id); Object.assign(t, { flag: { level: "L", hidden: t.hidden }, hidden: true }); }
  return true;
}
/** Every picture ever shown is still an entry of the timeline (nothing lost). */
function noLostVersion(L, why) {
  if (!L.hist && L.shown.size === 1) return;   // nothing changed yet: the timeline begins with the first change
  const have = new Set(H.entriesOf(L.hist).map((e) => e.path));
  for (const p of L.shown) assert.ok(have.has(p), `${p} was shown but is not in the history (${why})`);
}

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
  const Q = sketch(B);
  const R = flatten(B);
  // bug A (2026-12-08): the sketch's Restore dropped its record here, so its saved original was lost
  throwsCode(() => restoreSketch(B), "flattenOnTop");
  assert.equal(B.src, R); assert.deepEqual(B.sketch, { painted: Q, previous: O }, "the record stays");
  noDouble(B, "refused");
  restoreFlatten(B);
  assert.equal(B.src, Q); noDouble(B, "flatten restore");
  assert.equal(restoreSketch(B).bg, "original");
  assert.equal(B.src, O); noDouble(B, "sketch restore");
});

test("upscale -> flatten -> restore upscale: refused (flatten first); then flatten restore -> upscale restore = the original", () => {
  const L = level();
  const U = upscale(L);
  const R = flatten(L);
  // bug B (2026-12-08): the upscale's Restore showed the old map while the flattened tiles stayed hidden (their look missing)
  throwsCode(() => restoreUpscale(L), "flattenOnTop");
  assert.equal(L.src, R); assert.equal(L.up.applied, true, "the record stays"); noMissing(L, "refused");
  restoreFlatten(L);
  assert.equal(L.src, U); noDouble(L, "flatten restore");
  assert.equal(restoreUpscale(L).bg, "original");
  assert.equal(L.src, O); noDouble(L, "upscale restore");
  assert.deepEqual(L.carries.at(-1), [U, O], "depth carried back");
});

test("sketch <-> upscale on each other: the lower one's Restore is refused until the upper one is undone", () => {
  const A = level();
  const P = sketch(A);
  const U = upscale(A);
  throwsCode(() => restoreSketch(A), "upscaleOnTop");
  assert.equal(A.src, U); assert.ok(A.sketch);
  restoreUpscale(A); assert.equal(A.src, P);
  restoreSketch(A); assert.equal(A.src, O);
  const B = level();
  const U2 = upscale(B);
  sketch(B);
  throwsCode(() => restoreUpscale(B), "sketchOnTop");
  assert.equal(B.up.applied, true);
  restoreSketch(B); assert.equal(B.src, U2);
  restoreUpscale(B); assert.equal(B.src, O);
});

test("a deeper tool on top is found too: flatten -> upscale -> sketch -> restore flatten = sketchOnTop", () => {
  const L = level();
  flatten(L);
  upscale(L);
  sketch(L);
  // (the old one-level rule let this through: the tiles came back, and the sketch's Restore then showed them twice)
  throwsCode(() => restoreFlatten(L), "sketchOnTop");
  throwsCode(() => restoreUpscale(L), "sketchOnTop");
  restoreSketch(L); throwsCode(() => restoreFlatten(L), "upscaleOnTop");
  restoreUpscale(L); restoreFlatten(L);
  assert.equal(L.src, O); noDouble(L, "end");
});

test("a map variant of a tool's result counts as that result; a variant of a lower one does not lift the refusal", () => {
  const A = level();
  sketch(A);
  variant(A, "night");
  assert.equal(restoreSketch(A).bg, "original");
  assert.equal(A.src, O);
  const B = level();
  const U = upscale(B);
  const N = variant(B, "winter");
  assert.equal(V.sourceFor(B.vrec, N), U);
  assert.equal(restoreUpscale(B).bg, "original");
  assert.equal(B.src, O); assert.deepEqual(B.carries.at(-1), [N, O]);
  const C2 = level();
  sketch(C2);
  upscale(C2);
  variant(C2, "dusk");   // a variant of the upscale: the upscale lies over the painting
  throwsCode(() => restoreSketch(C2), "upscaleOnTop");
});

test("a picture set by hand: every Restore leaves it, undoes the rest and drops its record (nothing to bring back)", () => {
  const L = level();
  upscale(L);
  sketch(L);
  const X = byHand(L);
  assert.equal(restoreSketch(L).bg, "keep"); assert.equal(L.src, X); assert.equal(L.sketch, null);
  assert.equal(restoreUpscale(L).bg, "keep"); assert.equal(L.src, X); assert.equal(L.up.applied, false);
  const F = level();
  flatten(F);
  const Y = byHand(F);
  assert.equal(restoreFlatten(F).bg, "keep"); assert.equal(F.src, Y); noDouble(F, "tiles back");
});

test("one record per level: a new painting / upscale while the last one lies under another tool is refused", () => {
  // the random orders found it: flatten -> upscale U -> sketch -> upscale again forgot U (holding the flattened tiles), so the
  // flatten Restore let the tiles back, and the sketch Restore then uncovered U: tiles twice
  const L = level();
  flatten(L);
  upscale(L);
  sketch(L);
  throwsCode(() => upscale(L), "sketchOnTop");
  const A = level();
  const P = sketch(A);
  flatten(A);
  throwsCode(() => sketch(A), "flattenOnTop");
  assert.equal(A.sketch.painted, P, "the record kept");
  restoreFlatten(A);
  sketch(A);   // the painting on show: a repaint keeps the first original
  assert.equal(A.sketch.previous, O);
  // the painting replaced by hand: nothing to keep, a new painting starts a new record
  const B = level();
  sketch(B); const X = byHand(B); sketch(B);
  assert.equal(B.sketch.previous, X);
});

test("every order of flatten / sketch / upscale (with and without variants between), undone in every order", () => {
  const tools = ["flatten", "sketch", "upscale"];
  const perms = (a) => (a.length < 2 ? [a] : a.flatMap((x, i) => perms([...a.slice(0, i), ...a.slice(i + 1)]).map((r) => [x, ...r])));
  const doTool = { flatten, sketch, upscale };
  const undo = { flatten: restoreFlatten, sketch: restoreSketch, upscale: restoreUpscale };
  const top = { flatten: "flattenOnTop", sketch: "sketchOnTop", upscale: "upscaleOnTop" };
  let cases = 0;
  for (const order of perms(tools)) for (let vmask = 0; vmask < 8; vmask++) for (const tries of perms(tools)) {
    const L = level(["t1", "t2"]);
    order.forEach((tool, i) => {
      doTool[tool](L);
      if (vmask & (1 << i)) variant(L, `v${i}`);
      noDouble(L, `${order} do ${tool}`); noMissing(L, `${order} do ${tool}`);
    });
    const done = [], left = new Set(tools);
    for (let pass = 0; pass < 3 && left.size; pass++) for (const tool of tries) {
      if (!left.has(tool)) continue;
      const before = JSON.stringify({ src: L.src, flat: L.flat, sketch: L.sketch, up: L.up, tiles: [...L.tiles.values()] });
      try { undo[tool](L); done.push(tool); left.delete(tool); }
      catch (e) {
        const upper = order[order.length - 1 - done.length];
        assert.equal(e.code, top[upper], `${order}/${vmask}: ${tool} refused because ${upper} lies over it`);
        assert.equal(JSON.stringify({ src: L.src, flat: L.flat, sketch: L.sketch, up: L.up, tiles: [...L.tiles.values()] }), before, "a refused Restore changes nothing");
      }
      noDouble(L, `${order}/${vmask} undo ${tool}`); noMissing(L, `${order}/${vmask} undo ${tool}`);
    }
    assert.deepEqual(done, [...order].reverse(), `${order}/${vmask}: last done, first undone`);
    assert.equal(L.src, O, `${order}/${vmask}/${tries}: back to the first original`);
    assert.ok(!L.flat && !L.sketch && !L.up.applied && flagged(L).length === 0);
    cases++;
  }
  assert.equal(cases, 6 * 8 * 6);
});

test("flatten -> upscale -> restore flatten: refused (upscale first)", () => {
  const L = level();
  const R = flatten(L);
  upscale(L);
  throwsCode(() => restoreFlatten(L), "upscaleOnTop");
  assert.equal(restoreUpscale(L).bg, "original");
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

test("repeated upscales: upscale -> use -> new job -> use -> Restore = the picture before the FIRST upscale", () => {
  // the bug (2026-12-08): a new job reset the record, so the second Use kept the first result as "original" and Restore went there
  const L = level();
  const U1 = upscale(L);
  startUpscale(L);
  assert.equal(L.up.src, O, "the new job is made from the original (prepareUpscale)");
  assert.deepEqual([L.up.original, L.up.priorResult], [O, U1], "the job took over the first upscale's original");
  assert.equal(L.src, U1, "starting a job changes no picture");
  const U2 = useUpscale(L);
  assert.deepEqual(L.carries.at(-1), [U1, U2], "depth carried from the first upscale to the second");
  assert.equal(L.up.original, O);
  assert.equal(restoreUpscale(L).bg, "original");
  assert.equal(L.src, O); assert.deepEqual(L.carries.at(-1), [U2, O], "depth carried back");
  // three in a row, and through a map variant of the second one
  const T = level();
  upscale(T); upscale(T);
  variant(T, "night");
  upscale(T);
  assert.equal(T.up.original, O);
  restoreUpscale(T); assert.equal(T.src, O);
});

test("repeated upscales: a Restore while the new job runs, and a dropped job, never lose the original", () => {
  const L = level();
  const U1 = upscale(L);
  startUpscale(L);
  assert.equal(restoreUpscale(L).bg, "original", "Restore still offered while the new job runs");
  assert.equal(L.src, O);
  useUpscale(L);   // the job finishes after the Restore: it replaces the original, which it keeps
  assert.equal(L.up.original, O);
  restoreUpscale(L); assert.equal(L.src, O);
  // dropping the new job keeps the first result's record: Restore still goes to the original
  const D = level();
  upscale(D);
  startUpscale(D);
  discardUpscale(D);
  assert.equal(D.src, D.up.result); assert.ok(D.up.applied && D.up.original === O && !D.up.jobId);
  assert.ok(D.upFiles.has(D.src));
  // a new job after the drop takes it over again
  startUpscale(D); useUpscale(D);
  restoreUpscale(D); assert.equal(D.src, O);
  // dropping a used job without its Restore (pipeline / variant flows call discardJob directly) keeps it too
  const E = level();
  upscale(E); discardUpscale(E);
  restoreUpscale(E); assert.equal(E.src, O);
  // nothing of the upscale on show (a picture set by hand): the record goes
  const H = level();
  upscale(H); startUpscale(H); const X = byHand(H);
  discardUpscale(H); assert.equal(H.up, null); assert.equal(H.src, X);
  // the new job started on a picture set by hand: its original is that picture
  const K = level();
  upscale(K); const Y = byHand(K); startUpscale(K);
  assert.equal(K.up.original, "");
  useUpscale(K); restoreUpscale(K); assert.equal(K.src, Y);
});

test("repeated upscales under another tool: a new job / a drop is refused, the first original stays", () => {
  const L = level();
  upscale(L);
  startUpscale(L);
  sketch(L);   // painted over the first upscale while the new job runs
  throwsCode(() => startUpscale(L), "sketchOnTop");
  throwsCode(() => discardUpscale(L), "sketchOnTop");
  throwsCode(() => restoreUpscale(L), "sketchOnTop");
  throwsCode(() => useUpscale(L), "mapChanged");   // useResult refuses (the window hides "Use"): its source is not under the painting
  restoreSketch(L);
  useUpscale(L);
  restoreUpscale(L); assert.equal(L.src, O);
  const F = level();
  const R = flatten(F);
  upscale(F); upscale(F);
  throwsCode(() => restoreFlatten(F), "upscaleOnTop");
  restoreUpscale(F); assert.equal(F.src, R);
  restoreFlatten(F); assert.equal(F.src, O); noDouble(F, "end");
});

test("Use / show after another tool changed the map: refused, nothing lost (flatten, sketch, variant, by hand, upscale)", () => {
  // the bug (2026-12-08): only the window hid "Use"; API callers, batch finish and the plan runner replaced the newer map
  const changes = { flatten, sketch, byHand, variant: (L) => variant(L, "night"), upscale };
  for (const [name, change] of Object.entries(changes)) {
    // upscale: a job of the original, the map changes, then "Use" (one upscale record per level: no second upscale meanwhile)
    if (name !== "upscale") {
      const L = level();
      startUpscale(L); change(L);
      const before = JSON.stringify({ src: L.src, up: L.up });
      throwsCode(() => useUpscale(L), "mapChanged");
      assert.equal(JSON.stringify({ src: L.src, up: L.up }), before, `${name}: a refused Use changes nothing`);
    }
    // a variant job of the original, the map changes, then the job finishes with "show": listed, not shown (one variant job per
    // scene: a new variant meanwhile replaces it)
    if (name === "variant") continue;
    const W = level();
    prepareVariant(W, "dusk");
    change(W);
    const shown = W.src;
    const r = finishVariant(W);
    assert.equal(r.blocked, name === "flatten" ? "flattened" : "mapChanged", `${name}: the variant is not shown`);
    assert.equal(W.src, shown, `${name}: the map stays`);
    assert.ok(V.entryOf(W.vrec, r.path), `${name}: the variant is in the list`);
    noDouble(W, name); noMissing(W, name);
  }
  // the map back to the job's source (an undo): Use goes through
  const R = level();
  upscale(R); startUpscale(R); restoreUpscale(R);
  assert.equal(R.src, R.up.src); useUpscale(R); assert.equal(R.src, R.up.result);
  // unchanged, or another entry of the same variants list on show: Use / show go through
  const A = level();
  startUpscale(A); useUpscale(A); assert.equal(A.src, A.up.result);
  const B = level();
  variant(B, "night");
  prepareVariant(B, "winter");
  switchVariant(B, { id: "base" });
  const rb = finishVariant(B);
  assert.equal(rb.blocked, ""); assert.equal(B.src, rb.path);
  // a job started while an earlier upscale is on show, then a picture set by hand: refused, the hand-set picture stays
  const C2 = level();
  upscale(C2); startUpscale(C2);
  const X = byHand(C2); throwsCode(() => useUpscale(C2), "mapChanged"); assert.equal(C2.src, X);
});

test("without the flow check the random orders lose a change (the check is what keeps them safe)", () => {
  FLOW.staleCheck = false;
  const found = new Set();
  try {
    let seed = 11;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 12) % n; };
    for (let run = 0; run < 300; run++) {
      const L = level(["t1", "t2"]);
      const ops = [(X) => startUpscale(X), (X) => useUpscale(X), (X) => sketch(X), (X) => byHand(X), (X) => flatten(X),
        (X) => { if (!X.job) prepareVariant(X, "night"); }, (X) => { if (X.job) finishVariant(X); }];
      for (let step = 0; step < 10; step++) {
        try { ops[rnd(ops.length)](L); }
        catch (e) {
          const m = /^(upscale Use|variant show):/.exec(e.message);
          if (m) { found.add(m[1]); break; }
          if (!e.code) throw e;
        }
      }
    }
  } finally { FLOW.staleCheck = true; }
  assert.deepEqual([...found].sort(), ["upscale Use", "variant show"], "the model finds the old bug on both paths when the check is off");
});

test("random orders of every tool: never double tiles, never a switch that hides tiles from view", () => {
  let seed = 7;
  // the high bits (an LCG's low bits repeat with a short period: an even op count then never mixes some tools)
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 12) % n; };
  const ops = [
    (L) => flatten(L), (L) => restoreFlatten(L), (L) => variant(L, "night"), (L) => variant(L, "dusk", { show: false }),
    (L) => { const e = V.entriesOf(L.vrec); if (e.length) switchVariant(L, { path: e[rnd(e.length)].path }); },
    (L) => sketch(L), (L) => restoreSketch(L), (L) => upscale(L), (L) => restoreUpscale(L),
    (L) => startUpscale(L), (L) => useUpscale(L), (L) => { if (rnd(2) === 0) discardUpscale(L); },
    (L) => { const t = [...L.tiles.values()].find((x) => !x.flag && x.hidden); if (t) t.hidden = false; },
    (L) => { if (rnd(4) === 0) byHand(L); },
    // a variant job left running while other tools change the map, finished later (show or keep)
    (L) => { if (!L.job) prepareVariant(L, "winter"); }, (L) => { if (L.job) finishVariant(L, { show: rnd(4) !== 0 }); }
  ];
  const allowed = new Set(["noTiles", "notFlat", "flattened", "flatGone", "flattenOnTop", "sketchOnTop", "upscaleOnTop", "notInList", "noJob", "mapChanged"]);
  const state = (L) => JSON.stringify({ src: L.src, flat: L.flat, sketch: L.sketch, up: L.up, vrec: L.vrec, tiles: [...L.tiles.values()] });
  const refusals = new Map();
  let carried = 0;   // steps with a job that took over an earlier upscale (repeated upscales)
  let staleJobs = 0;   // steps with a variant job whose map changed meanwhile
  for (let run = 0; run < 400; run++) {
    const L = level(["t1", "t2", "t3"]);
    for (const t of L.tiles.values()) t.hidden = rnd(3) === 0;
    for (let step = 0; step < 14; step++) {
      const k = rnd(ops.length);
      const before = state(L);
      try { ops[k](L); }
      catch (e) {
        if (!allowed.has(e.code)) throw e;
        assert.equal(state(L), before, `run ${run} step ${step}: a refusal changes nothing (${e.code})`);
        if (e.code.endsWith("OnTop") || e.code === "mapChanged") refusals.set(e.code, (refusals.get(e.code) ?? 0) + 1);
      }
      if (L.up?.priorResult) carried++;
      if (L.job && L.job.src !== V.sourceFor(L.vrec, L.src, L.flat)) staleJobs++;
      noDouble(L, `run ${run} step ${step} op ${k}`);
      noMissing(L, `run ${run} step ${step} op ${k}`);
    }
    // the end: undoing whatever is left, last done first, always gets through
    for (let pass = 0; pass < 4; pass++) for (const u of [restoreSketch, restoreUpscale, restoreFlatten]) {
      try { u(L); } catch (e) { if (!e.code?.endsWith("OnTop") && e.code !== "notFlat") throw e; }
      noDouble(L, `run ${run} undo`); noMissing(L, `run ${run} undo`);
    }
    assert.ok(!L.flat && !L.sketch && !M.upscalePicture(L.up), `run ${run}: every record undone`);
    assert.equal(flagged(L).length, 0);
  }
  for (const c of ["flattenOnTop", "sketchOnTop", "upscaleOnTop"]) assert.ok(refusals.get(c) > 0, `the random orders reach ${c}`);
  assert.ok(carried > 0, "the random orders reach a new upscale job over an earlier one");
  assert.ok(refusals.get("mapChanged") > 0, "the random orders reach an upscale Use after the map changed");
  assert.ok(staleJobs > 0, "the random orders reach a variant job outliving a map change");
});

test("a variant of an upscale of the flattened map holds its tiles: refused after the flatten Restore (map-chain heldMark)", () => {
  // found by the history's random orders (2026-12-08): the variant was marked "" (flatMarkOf knows flattened files and the list
  // only), so after both Restores it could be shown next to its own tiles
  const L = level();
  const R = flatten(L);
  upscale(L);
  const N = variant(L, "night");
  assert.equal(L.vrec.items.find((i) => i.path === N).flat, R);
  assert.equal(restoreUpscale(L).bg, "original"); assert.equal(L.src, R);
  restoreFlatten(L); assert.equal(L.src, O);
  throwsCode(() => switchVariant(L, { path: N }), "flatGone");
  noDouble(L, "end");
});

// ---------- the map history: jumps ----------

test("history: every tool's picture is an entry of its kind; the original is the picture before the first change", () => {
  const L = level();
  const R = step(L, flatten);
  const N = step(L, (X) => variant(X, "night"));
  const U = step(L, upscale);
  const P = step(L, sketch);
  const X = step(L, byHand);
  const kinds = Object.fromEntries(H.entriesOf(L.hist).map((e) => [e.path, e.kind]));
  assert.deepEqual(kinds, { [O]: "original", [R]: "flatten", [N]: "variant", [U]: "upscale", [P]: "sketch", [X]: "hand" });
  const e = (p) => H.entryOf(L.hist, p);
  assert.equal(e(O).fr, ""); assert.equal(e(R).fr, R); assert.equal(e(P).fr, R, "painted while the flattening was in effect");
  assert.equal(e(R).held, R); assert.equal(e(N).held, R); assert.equal(e(U).held, R, "an upscale of a variant of the flattened map holds its tiles"); assert.equal(e(P).held, "");
  assert.equal(e(R).group, e(O).group); assert.equal(e(N).group, e(O).group); assert.equal(e(U).group, e(O).group);
  assert.notEqual(e(P).group, e(O).group); assert.notEqual(e(X).group, e(P).group);
  assert.ok(H.flatsOf(L.hist).every((f) => f.tiles.length === 2));
  // shown again (a Restore): the same entry, never a second one
  const n = L.hist.items.length;
  step(L, restoreSketch);   // the painting is not under the picture set by hand: "keep"
  assert.equal(L.hist.items.length, n);
});

test("history: jump to the original and back to the flattened map: tiles follow the picture, the record comes back", () => {
  const L = level();
  const R = step(L, flatten);
  step(L, (X) => jump(X, O));
  assert.equal(L.src, O); assert.equal(L.flat, null); assert.equal(flagged(L).length, 0); noDouble(L, "jump O"); noMissing(L, "jump O");
  assert.equal(H.entryOf(L.hist, O).fr, "");
  step(L, (X) => jump(X, R));
  assert.equal(L.src, R); assert.deepEqual(C.resultsOf(L.flat), [R]); assert.deepEqual(flagged(L).sort(), ["t1", "t2"]); noDouble(L, "jump R");
  assert.deepEqual(L.carries.slice(-2), [[R, O], [O, R]], "one framing: depth carried both ways");
  step(L, restoreFlatten);
  assert.equal(L.src, O); noDouble(L, "restore");
});

test("history: an upscale of the flattened map, its Restore, jumps away and back: flatten's Restore still knows it (heldOf)", () => {
  for (const held of [true, false]) {
    FLOW.held = held;
    try {
      const L = level();
      step(L, flatten);
      const U = step(L, upscale);
      step(L, restoreUpscale);   // back to the flattened map; the upscale's record no longer names U as on show
      step(L, (X) => jump(X, O));
      step(L, (X) => jump(X, U));
      assert.equal(L.src, U); noDouble(L, "jump U");
      assert.equal(H.entryOf(L.hist, U).held, L.flat.result);
      const how = restoreFlatten(L);
      if (held) { assert.equal(how.bg, "original"); assert.equal(L.src, O); noDouble(L, "restore"); }
      else assert.throws(() => noDouble(L, "restore without heldOf"), /double tile/, "without the timeline's mark the tiles show twice");
    } finally { FLOW.held = true; }
  }
});

test("history: a painting over the flattened map, jumps out and back, then last done first undone still works", () => {
  const L = level();
  const R = step(L, flatten);
  const P = step(L, sketch);
  step(L, (X) => jump(X, O));
  assert.equal(L.flat, null); noDouble(L, "O");
  // the tools' records are untouched: the painting is not on show, so its Restore keeps O and gives the shapes back
  step(L, (X) => jump(X, P));
  assert.equal(L.src, P); assert.ok(L.flat); noMissing(L, "P (painted over the tiles)");
  throwsCode(() => step(L, restoreFlatten), "sketchOnTop");
  step(L, restoreSketch); assert.equal(L.src, R);
  step(L, restoreFlatten); assert.equal(L.src, O); noDouble(L, "end");
  assert.equal(L.carries.filter(([a, b]) => (a === P || b === P) && a !== b).length, 0, "no depth carried into / out of the painting");
});

test("history: re-flattened after a jump, the older flattening comes back exactly when its picture is shown", () => {
  const L = level(["t1", "t2", "t3"]);
  L.tiles.get("t3").hidden = true;
  const R1 = step(L, flatten);
  step(L, (X) => jump(X, O));
  L.tiles.get("t3").hidden = false;
  const R2 = step(L, flatten);
  assert.deepEqual(L.flat.tiles.sort(), ["t1", "t2", "t3"]);
  step(L, (X) => jump(X, R1));
  assert.deepEqual(flagged(L).sort(), ["t1", "t2"]); assert.equal(L.tiles.get("t3").hidden, false, "t3 is not in R1: shown"); noDouble(L, "R1"); noMissing(L, "R1");
  step(L, (X) => jump(X, R2));
  assert.deepEqual(flagged(L).sort(), ["t1", "t2", "t3"]); noDouble(L, "R2");
  assert.ok(H.flatOf(L.hist, R1) && H.flatOf(L.hist, R2), "both flatten records kept");
});

test("history: a picture set by hand over hidden tiles, then flatten's Restore: shown again without the flattening", () => {
  const L = level();
  step(L, flatten);
  const X = step(L, byHand);
  assert.ok(H.entryOf(L.hist, X).fr);
  step(L, restoreFlatten);
  assert.equal(H.entryOf(L.hist, X).fr, "", "settle: no record now = the picture is shown without one");
  step(L, (Y) => jump(Y, O)); step(L, (Y) => jump(Y, X));
  assert.equal(flagged(L).length, 0); noDouble(L, "X");
});

test("random orders of every tool AND history jumps: never double tiles, nothing missing, nothing lost, all undoable", () => {
  let seed = 23;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 12) % n; };
  const pick = (L) => { const e = H.entriesOf(L.hist).filter((x) => x.kind !== "layout"); return e.length ? e[rnd(e.length)].path : ""; };
  const ops = [
    (L) => flatten(L), (L) => restoreFlatten(L), (L) => variant(L, "night"), (L) => variant(L, "dusk", { show: false }),
    (L) => { const e = V.entriesOf(L.vrec); if (e.length) switchVariant(L, { path: e[rnd(e.length)].path }); },
    (L) => sketch(L), (L) => restoreSketch(L), (L) => upscale(L), (L) => restoreUpscale(L),
    (L) => startUpscale(L), (L) => useUpscale(L), (L) => { if (rnd(2) === 0) discardUpscale(L); },
    (L) => { const t = [...L.tiles.values()].find((x) => !x.flag && x.hidden); if (t) t.hidden = false; },
    (L) => { if (rnd(3) === 0) byHand(L); },
    (L) => { if (!L.job) prepareVariant(L, "winter"); }, (L) => { if (L.job) finishVariant(L, { show: rnd(4) !== 0 }); },
    ...[0, 1, 2].map(() => (L) => { const p = pick(L); if (p) jump(L, p); })
  ];
  const allowed = new Set(["noTiles", "notFlat", "flattened", "flatGone", "flattenOnTop", "sketchOnTop", "upscaleOnTop", "notInList", "noJob", "mapChanged"]);
  const state = (L) => JSON.stringify({ src: L.src, flat: L.flat, sketch: L.sketch, up: L.up, vrec: L.vrec, tiles: [...L.tiles.values()] });
  let jumps = 0, flatJumps = 0, heldUsed = 0;
  for (let run = 0; run < 500; run++) {
    const L = level(["t1", "t2", "t3"]);
    for (const t of L.tiles.values()) t.hidden = rnd(3) === 0;
    for (let k = 0; k < 18; k++) {
      const i = rnd(ops.length), before = state(L), flatBefore = H.flatKey(L.flat);
      try { step(L, ops[i]); if (i >= ops.length - 3) { jumps++; if (H.flatKey(L.flat) !== flatBefore) flatJumps++; } }
      catch (e) {
        if (!allowed.has(e.code)) throw e;
        assert.equal(state(L), before, `run ${run} step ${k}: a refusal changes nothing (${e.code})`);
      }
      if (L.flat && !V.flatMarkOf(L.flat, L.vrec, L.src) && H.heldOf(L.hist)(L.src) && !M.layerOf(L.src, { ...chain(L), heldOf: null })) heldUsed++;
      if (process.env.DBG) L.log = [...(L.log ?? []), `${i} ${L.src} flat=${H.flatKey(L.flat)} tiles=${JSON.stringify([...L.tiles.values()])} vrec=${JSON.stringify(L.vrec?.items?.map((x) => [x.path, x.from, x.flat]))} base=${L.vrec?.base}/${L.vrec?.baseFlat}`];
      try { noDouble(L, `run ${run} step ${k} op ${i}`); } catch (e) { if (process.env.DBG) console.log(L.log.join(" || "), [...L.files].map(([a, b]) => `${a}:${[...b]}`)); throw e; }
      noMissing(L, `run ${run} step ${k} op ${i}`); noLostVersion(L, `run ${run} step ${k}`);
    }
    for (let pass = 0; pass < 4; pass++) for (const u of [restoreSketch, restoreUpscale, restoreFlatten]) {
      try { step(L, u); } catch (e) { if (!e.code?.endsWith("OnTop") && e.code !== "notFlat") throw e; }
      noDouble(L, `run ${run} undo`); noMissing(L, `run ${run} undo`);
    }
    assert.ok(!L.flat && !L.sketch && !M.upscalePicture(L.up), `run ${run}: every record undone`);
    assert.equal(flagged(L).length, 0);
    noLostVersion(L, `run ${run} end`);
  }
  assert.ok(jumps > 500 && flatJumps > 100, `the random orders jump (${jumps}) and change the flattening by jumps (${flatJumps})`);
  assert.ok(heldUsed > 0, "the random orders reach a picture only the timeline knows holds baked tiles");
});

test("without the timeline's mark (heldOf) the random orders with jumps double tiles (the mark is what keeps them safe)", () => {
  FLOW.held = false;
  let found = false;
  try {
    let seed = 5;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 12) % n; };
    const ops = [(L) => flatten(L), (L) => restoreFlatten(L), (L) => upscale(L), (L) => restoreUpscale(L), (L) => variant(L, "night"),
      (L) => { const e = H.entriesOf(L.hist); if (e.length) jump(L, e[rnd(e.length)].path); }];
    for (let run = 0; run < 400 && !found; run++) {
      const L = level(["t1", "t2"]);
      for (let k = 0; k < 14 && !found; k++) {
        try { step(L, ops[rnd(ops.length)]); } catch (e) { if (!e.code) throw e; }
        try { noDouble(L, "probe"); } catch { found = true; }
      }
    }
  } finally { FLOW.held = true; }
  assert.ok(found, "the model finds the doubled tiles when layerOf does not ask the timeline");
});

// ---------- the flows use these rules ----------

test("flows: flatten, sketch and upscale Restore all ask map-chain restoreDecision with readChain's records", () => {
  const f = read("scripts/flatten/flatten-flow.mjs");
  const r = f.slice(f.indexOf("export async function restoreFlatten"));
  assert.match(r, /restoreDecision\("flatten", \{ current, \.\.\.\(await readChain\(scene, lid\)\) \}\)/);
  assert.match(r, /if \(how\.refuse\) throw err\(how\.refuse\)/);
  assert.match(r, /carry\(\{ scene, levelId: lid, from: current, to: rec\.original, kind: "restore" \}\)/);
  const m = read("scripts/scene/map-chain.mjs");
  assert.match(m, /markOf: \(p\) => flatMarkOf\(flat, vrec, p\)/);
  assert.match(m, /\[SKETCH_FLAG\]/);
  assert.match(m, /Uf\.readState\(Uf\.targetFor\(scene, \{ levelId: lid \}\)\)/);
  const sk = read("scripts/sketch/sketch-flow.mjs");
  const rs = sk.slice(sk.indexOf("export async function restoreSketch"), sk.indexOf("export async function applySpec"));
  assert.match(rs, /restoreDecision\("sketch", \{ current, \.\.\.\(await readChain\(scene, target\.levelId\)\) \}\)/);
  assert.ok(rs.indexOf("if (how.refuse) throw") < rs.indexOf("createEmbeddedDocuments") && rs.indexOf("if (how.refuse) throw") < rs.indexOf("unsetFlag"), "refused before anything changes");
  assert.match(rs, /if \(bgRestored\) await Uf\.setSource\(target, st\.previous \|\| null\)/);
  assert.ok(sk.indexOf("buriedBy(\"sketch\"") > 0 && sk.indexOf("buriedBy(\"sketch\"") < sk.indexOf("const gen = "), "paint: refused before the paid call");
  const up = read("scripts/upscale/upscale-flow.mjs");
  assert.match(up, /export async function startJob\(prep\) \{\s+const t = prep\.target;\s+await keepBuriedRecord\(t\);/);
  assert.match(up, /export async function discardJob\(t\) \{\s+const st = readState\(t\);\s+await keepBuriedRecord\(t, st\);/);
  assert.match(up, /buriedBy\("upscale", \{ current: sourceOf\(t\), \.\.\.\(await chainFor\(t, st\)\) \}\)/);
  const ro = up.slice(up.indexOf("export async function restoreOriginal"), up.indexOf("export async function discardJob"));
  assert.match(ro, /restoreDecision\("upscale", \{ current, \.\.\.\(await chainFor\(t, st\)\) \}\)/);
  assert.match(up, /readChain\(t\.doc, t\.levelId, \{ upscale: st \}\)/);
  assert.ok(ro.indexOf("if (how.refuse) throw") < ro.indexOf("setSource") && ro.indexOf("if (how.refuse) throw") < ro.indexOf("updateState"), "refused before anything changes");
  assert.match(ro, /if \(bgRestored\) \{/);
  // repeated upscales (2026-12-08): the same pure rules the model runs
  assert.match(up, /const original = upscaleKeep\(st, \{ current, \.\.\.\(await chainFor\(t, st\)\) \}\)\?\.original \?\? current;/);
  assert.match(up, /\{ \.\.\.s, original, applied: true, priorResult: "" \}/);
  assert.match(ro, /\{ \.\.\.s, applied: false, priorResult: "" \}/);
  const sj = up.slice(up.indexOf("export async function startJob"), up.indexOf("export function batchFinished"));
  assert.match(sj, /const keep = old \? upscaleKeep\(old, \{ current: sourceOf\(t\), \.\.\.\(await chainFor\(t, old\)\) \}\) : null;/);
  assert.match(sj, /\.\.\.\(keep \? \{ original: keep\.original, priorResult: keep\.result \} : \{\}\)/);
  const dj = up.slice(up.indexOf("export async function discardJob"));
  assert.match(dj, /const keep = st \? upscaleKeep\(st, \{ current: sourceOf\(t\), \.\.\.\(await chainFor\(t, st\)\) \}\) : null;/);
  assert.match(dj, /keep \? await updateState\(t, \(\) => keptRecord\(st, keep\)\)/);
  assert.match(up, /const src = source \|\| upscaleSource\(state, current\);/);
  assert.match(up, /async function keepBuriedRecord\(t, st = readState\(t\)\) \{\s+if \(!upscalePicture\(st\)\) return;/);
  assert.match(read("scripts/upscale/upscale-app.mjs"), /applied: !!upscalePicture\(st\) && !!st\?\.original/);
  // depth carry stays on every picture change of the upscale (use: old map -> result; restore: picture on show -> original)
  assert.match(up, /carryMapDepth\(\{ scene: t\.doc, levelId: t\.levelId, from: current, to: st\.result, kind: "upscale" \}\)/);
  assert.match(ro, /carryMapDepth\(\{ scene: t\.doc, levelId: t\.levelId, from: current, to: st\.original, kind: "restore" \}\)/);
  for (const g of ["flatten/flatten-flow.mjs", "sketch/sketch-flow.mjs", "upscale/upscale-flow.mjs", "variant/variant-flow.mjs"]) {
    assert.doesNotMatch(read(`scripts/${g}`), /function (chainOf|layerOf|restoreDecision)\b/, `${g}: the rule lives only in map-chain`);
  }
  const lang = (l) => JSON.parse(read(`lang/${l}.json`));
  for (const l of ["en", "pl"]) {
    const j = lang(l);
    for (const k of ["AIIMG.Flatten.Err.sketchOnTop", "AIIMG.Flatten.Err.upscaleOnTop", "AIIMG.Variant.Blocked.flattened", "AIIMG.Variant.Blocked.flatGone",
      "AIIMG.Sketch.Err.flattenOnTop", "AIIMG.Sketch.Err.upscaleOnTop", "AIIMG.Sketch.RestoredShapesOnly",
      "AIIMG.Upscale.ErrFlattenOnTop", "AIIMG.Upscale.ErrSketchOnTop", "AIIMG.Upscale.RestoredKept",
      "AIIMG.Upscale.ErrSourceChanged", "AIIMG.Variant.Blocked.mapChanged"]) assert.ok(j[k], `${l} ${k}`);
  }
});

test("flows: variants mark the job / item, switch is guarded, the list says why an entry is blocked", () => {
  const f = read("scripts/variant/variant-flow.mjs");
  assert.match(f, /const source = V\.sourceFor\(rec, current, flatRec\)/);
  assert.match(f, /flat: heldMark\(source, await readChain\(scene, t\.levelId\)\)/);
  const sw = f.slice(f.indexOf("export async function switchVariant"));
  assert.ok(sw.indexOf("V.switchBlock(") < sw.indexOf("carryMapDepth"), "guard before the depth carry and the picture");
  const fin = f.slice(f.indexOf("export async function finishVariant"), f.indexOf("export async function switchVariant"));
  assert.match(fin, /st\.variant\?\.flat/);
  assert.match(fin, /V\.switchBlock\(/);
  assert.match(f, /blocked: e\.path === current \? "" : V\.switchBlock\(flat, rec, e\.path\)/);
  assert.match(read("templates/variant-dialog.hbs"), /\{\{#if blocked\}\}disabled\{\{\/if\}\}/);
});

test("flows: upscale Use and variant show refuse a job whose map changed (map-chain staleSource, one rule)", () => {
  const m = read("scripts/scene/map-chain.mjs");
  assert.match(m, /export const staleSource = \(jobSrc, sourceNow\) =>/);
  assert.match(m, /export const upscaleSource = \(st, current = ""\) =>/);
  const up = read("scripts/upscale/upscale-flow.mjs");
  const ur = up.slice(up.indexOf("export async function useResult"), up.indexOf("const onTopError"));
  assert.match(ur, /const stale = staleSource\(st\.src, upscaleSource\(st, current\)\);\s+if \(stale\) throw Object\.assign\(new Error\(L\("AIIMG\.Upscale\.ErrSourceChanged"\)\), \{ code: stale \}\);/);
  assert.ok(ur.indexOf("if (stale) throw") < ur.indexOf("carryMapDepth") && ur.indexOf("if (stale) throw") < ur.indexOf("setSource"), "refused before anything changes");
  const f = read("scripts/variant/variant-flow.mjs");
  const fin = f.slice(f.indexOf("export async function finishVariant"), f.indexOf("export async function switchVariant"));
  assert.match(fin, /const stale = staleSource\(st\.src, V\.sourceFor\(prev, Uf\.sourceOf\(t\), flatRec\)\);/);
  assert.ok(fin.indexOf("const stale") < fin.indexOf("V.withVariant("), "the source now is read on the record before the new item");
  assert.match(fin, /V\.switchBlock\(flatRecordOf\(scene, t\.levelId\), record, r\.path\) \|\| stale/);
  for (const g of ["upscale/upscale-flow.mjs", "variant/variant-flow.mjs"]) assert.match(read(`scripts/${g}`), /import \{[^}]*staleSource[^}]*\} from "\.\.\/scene\/map-chain\.mjs";/, `${g} uses the shared rule`);
  // the plan runner and the window call useResult (so both get the check); the window still hides "Use" itself
  assert.match(read("scripts/pipeline/pipeline-run.mjs"), /await U\.useResult\(t\);/);
  assert.match(read("scripts/upscale/upscale-app.mjs"), /const result = st\?\.result && \(!p \|\| st\.src === p\.src\) \? st\.result : "";/);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
