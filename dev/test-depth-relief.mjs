// 2026-12-06 (owner, scene "map 3d": "czemu przyszła ta mapa pusta", "tokeny na niej pływają", "czemu runware nie jest
// zintegrowany z opcjami"): the relief of a depth map (scripts/depth/relief.mjs), its use in post-processing and runDepth
// (a map with no relief / an empty paid reply is never saved; a scene map's sloping floor is levelled), and Runware as its own
// depth engine that only the settings pick. Pure Node, stubbed Foundry I/O: NO paid call, NO key, NO network.
// Run from the module folder: node dev/test-depth-relief.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const F = class {};
globalThis.foundry ??= {};
foundry.data ??= { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, DataField: F } };
foundry.utils ??= { escapeHTML: (s) => s, getRoute: (p) => `/${p}` };
foundry.applications ??= { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (B) => class extends B {}, DialogV2: { confirm: async () => true } } };
globalThis.game ??= { settings: { get: () => undefined }, user: { isGM: true }, i18n: { localize: (k) => k, format: (k) => k, has: () => false }, modules: new Map() };

const R = await import("../scripts/depth/relief.mjs");
const { postProcess } = await import("../scripts/depth/post.mjs");
const { runDepth } = await import("../scripts/depth/run.mjs");
const { normalizeDepth, ENGINES, isPaidEngine } = await import("../scripts/depth-settings.mjs");
const { createDepthIndex, encodeDataPath } = await import("../scripts/depth/depth-index.mjs");
const imgLib = await import("../scripts/img/img-lib.mjs");
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/**
 * What a depth model gives for a map drawn from an oblique camera (the "map 3d" case): the ground runs away from the camera
 * (near edge bright, far edge dark, slightly bent like a perspective), blocks ("buildings") a little above it.
 */
function obliqueMap(w = 160, h = 120, { tilt = 0.85, block = 0.08 } = {}) {
  const D = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = y / (h - 1);
    let v = 0.05 + tilt * Math.pow(t, 0.8);
    if ((Math.floor(x / 16) + Math.floor(y / 16)) % 3 === 0 && x % 16 > 3 && y % 16 > 3) v += block;   // a block
    D[y * w + x] = v;
  }
  return D;
}
/** The same blocks on a straight-down map (a level floor). */
function flatFloorMap(w = 160, h = 120, block = 0.3) {
  const D = new Float32Array(w * h).fill(0.2);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((Math.floor(x / 16) + Math.floor(y / 16)) % 3 === 0 && x % 16 > 3 && y % 16 > 3) D[y * w + x] += block;
  return D;
}
const rowMeanOfFloor = (D, w, h, y, floorMax) => { let s = 0, n = 0; for (let x = 0; x < w; x++) { const v = D[y * w + x]; if (v <= floorMax) { s += v; n++; } } return n ? s / n : NaN; };

// ------------------------------------------------------------------ relief.mjs

await test("levelMap: an oblique map's sloping floor is taken away (floor level everywhere, blocks stand out); a straight-down map is left as it is", () => {
  const w = 160, h = 120, D = obliqueMap(w, h);
  const L = R.levelMap(D, w, h);
  assert.equal(L.leveled, true);
  assert.ok(L.tilt > 0.6, `tilt ${L.tilt}`);
  // the floor of the top rows and of the bottom rows is now at the same height (before: 0.05 vs 0.9)
  const top = rowMeanOfFloor(L.D, w, h, 2, 0.3), bottom = rowMeanOfFloor(L.D, w, h, h - 3, 0.3);
  assert.ok(Math.abs(top - bottom) < 0.08, `floor top ${top} bottom ${bottom}`);
  // a block is well above the floor (it was 0.08 of a 0.9 range: under 10 %)
  const blockAt = (x, y) => L.D[y * w + x];
  assert.ok(blockAt(8, 8) - top > 0.5, `block ${blockAt(8, 8)} floor ${top}`);
  assert.ok(blockAt(8, h - 9 + ((h - 9) % 16 > 3 ? 0 : 4)) - bottom > 0.4, "a block near the camera stands out too");
  // straight down: nothing to take away, the same array back
  const P = flatFloorMap(w, h), N = R.levelMap(P, w, h);
  assert.equal(N.leveled, false);
  assert.equal(N.D, P);
  assert.ok(N.tilt < R.LEVEL_MIN_TILT);
  // a pure slope has nothing over its floor: never stretched into noise (left for reliefOf to call a ramp)
  const ramp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ramp[y * w + x] = 0.9 * Math.pow(y / (h - 1), 0.8) + ((x * 7 + y * 13) % 5) * 0.001;
  const S = R.levelMap(ramp, w, h);
  assert.equal(S.leveled, false);
  assert.equal(R.reliefOf(S.D, w, h).why, "ramp");
});

await test("reliefOf: one value / almost no spread = uniform; only a smooth slope (even bent by gamma) = ramp; slope + blocks = relief", () => {
  const w = 160, h = 120;
  assert.equal(R.reliefOf(new Float32Array(w * h).fill(0.4), w, h).why, "uniform");
  const tiny = new Float32Array(w * h).map((_, i) => 0.5 + (i % 7) * 0.001);
  assert.equal(R.reliefOf(tiny, w, h).why, "uniform");
  const ramp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ramp[y * w + x] = Math.pow(y / (h - 1), 0.8);
  const r = R.reliefOf(ramp, w, h);
  assert.deepEqual([r.flat, r.why], [true, "ramp"]);
  const ok = R.reliefOf(obliqueMap(w, h), w, h);
  assert.deepEqual([ok.flat, ok.why], [false, ""], JSON.stringify(ok));
  assert.equal(R.reliefOf(flatFloorMap(w, h), w, h).flat, false);
});

await test("pictureEmpty: fully transparent or one grey = empty; a real picture is not", () => {
  const w = 32, h = 24, n = w * h;
  assert.equal(R.pictureEmpty(new Uint8ClampedArray(n * 4), w, h), true, "transparent");
  assert.equal(R.pictureEmpty(new Uint8ClampedArray(n * 4).fill(200), w, h), true, "one grey");
  const g = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) { const v = Math.round(255 * (i % w) / (w - 1)); g.set([v, v, v, 255], i * 4); }
  assert.equal(R.pictureEmpty(g, w, h), false);
  assert.equal(R.pictureEmpty(null, w, h), true);
});

await test("imgLib shares levelMap / reliefOf / floorFit (Map Parallax reads its maps with them; no copy)", () => {
  for (const k of ["levelMap", "reliefOf", "floorFit", "LEVEL_MIN_TILT"]) assert.ok(imgLib.IMG_LIB_NAMES.includes(k) && imgLib[k] !== undefined, k);
  assert.equal(imgLib.levelMap, R.levelMap);
  assert.equal(imgLib.version, 1, "added members only");
});

// ------------------------------------------------------------------ post.mjs

await test("postProcess: `check` turns a map with no relief into flat (why ramp / uniform); `level` levels a sloping floor first", () => {
  const w = 160, h = 120;
  const ramp = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ramp[y * w + x] = y / (h - 1);
  const a = postProcess(ramp, { w, h, post: { check: true } });
  assert.deepEqual([a.flat, a.why], [true, "ramp"]);
  assert.equal(postProcess(ramp, { w, h }).flat, false, "without `check` nothing changes (older callers)");
  const b = postProcess(obliqueMap(w, h), { w, h, post: { check: true, level: true } });
  assert.equal(b.flat, false);
  const lv = b.steps.find((s) => s.name === "level");
  assert.ok(lv?.info?.leveled, JSON.stringify(lv));
  const one = postProcess(new Float32Array(w * h).fill(3), { w, h, post: { check: true } });
  assert.deepEqual([one.flat, one.why], [true, "uniform"]);
});

// ------------------------------------------------------------------ runDepth (stubbed I/O)

const W = 160, H = 120;
function harness({ D = obliqueMap(W, H), picture = null, execute = null, runware = null } = {}) {
  const uploads = [], log = [];
  const store = { v: 1, list: [] };
  const index = createDepthIndex({
    read: () => structuredClone(store), write: async (x) => { Object.assign(store, structuredClone(x)); },
    listDir: async () => [], readJson: async () => { throw new Error("404"); }, canBrowse: () => true, canWrite: () => true, now: () => 1, writeDelayMs: 0
  });
  const io = {
    ensureDir: async () => {}, list: async () => new Set(), sleep: async () => {},
    upload: async (dir, file) => { const p = `${dir}/${file.name}`; uploads.push(p); return { path: encodeDataPath(p) }; }
  };
  const img = () => { const rgba = new Uint8ClampedArray(W * H * 4).fill(128); return { rgba, w: W, h: H, blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }) }; };
  const calls = { estimate: 0, execute: 0, runware: 0 };
  return {
    uploads, log, index, store, calls,
    deps: {
      io, index, now: () => 1_700_000_000_000,
      loadImage: async () => img(),
      decode: async () => (picture ? picture() : (() => { const rgba = new Uint8ClampedArray(W * H * 4); for (let i = 0; i < W * H; i++) { const v = Math.round(255 * Math.min(1, D[i])); rgba.set([v, v, v, 255], i * 4); } return { rgba, w: W, h: H }; })()),
      engine: {
        probeWebGPU: async () => ({ ok: true, f16: true }), isCached: async () => true, isLoaded: () => true,
        estimateDepth: async () => ({ D: Float32Array.from(D), step: { label: "Depth Anything V2 Large", repo: "x", device: "webgpu", dtype: "fp16", resolution: 518 }, loadMs: 1, inferMs: 1 }),
        figureMask: async () => ({ A: null })
      },
      genDeps: {
        estimate: () => { calls.estimate++; return { display: 0.012, source: "table", n: 0 }; },
        execute: execute ?? (async () => { calls.execute++; return { candidates: [{ blob: new Blob([new Uint8Array(10)], { type: "image/png" }), cost: 0.012 }], cost: 0.012 }; }),
        runware: runware ?? (async () => { calls.runware++; return { blob: new Blob([new Uint8Array(10)], { type: "image/png" }), cost: 0.0013 }; })
      }
    }
  };
}
const ui = () => ({ confirmPaid: async () => true });

await test("runDepth: a map with no relief (only a slope) is rejected (code flatRamp), nothing saved, the index untouched", async () => {
  const ramp = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) ramp[y * W + x] = y / (H - 1);
  const h = harness({ D: ramp });
  let err;
  try { await runDepth({ path: "worlds/x/map.webp", depth: normalizeDepth({ engine: "browser" }), ui: ui(), deps: h.deps }); } catch (e) { err = e; }
  assert.equal(err?.code, "flatRamp");
  assert.equal(h.uploads.filter((u) => u.endsWith("_depth.png")).length, 0, "no map file");
  assert.equal(await h.index.lookup("worlds/x/map.webp"), null, "never the image's current map");
});

await test("runDepth level (scene maps): an oblique map is saved levelled (note + sidecar `leveled`); without level it is saved as it was", async () => {
  const h = harness();
  const r = await runDepth({ path: "worlds/x/map.webp", depth: normalizeDepth({ engine: "browser" }), ui: ui(), deps: h.deps, level: true });
  assert.ok(r.notes.includes("leveled"), r.notes.join(","));
  assert.ok(r.leveled > 0.6);
  assert.ok(r.postSteps.some((s) => s.name === "level" && s.info.leveled));
  assert.equal((await h.index.lookup("worlds/x/map.webp")).depth, r.depthPath);
  const h2 = harness();
  const r2 = await runDepth({ path: "worlds/x/map.webp", depth: normalizeDepth({ engine: "browser" }), ui: ui(), deps: h2.deps });
  assert.ok(!r2.notes.includes("leveled") && !r2.postSteps.some((s) => s.name === "level"), "portraits / tokens are never levelled");
});

await test("runDepth engine runware: ONE Runware call, no image model; the map is stored like a paid map, its model names Runware", async () => {
  const h = harness();
  const r = await runDepth({ path: "worlds/x/map.webp", depth: normalizeDepth({ engine: "runware" }), ui: ui(), deps: h.deps, level: true });
  assert.deepEqual([h.calls.runware, h.calls.execute, h.calls.estimate], [1, 0, 0]);
  assert.equal(r.engine, "runware", "the window keeps the result under the engine it asked for");
  assert.match(r.model, /ControlNet Depth \(runware\)/);
  assert.match(r.depthPath, /\.generative-[a-z0-9]+_depth\.png$/, "stored like a paid map (D235 sweep, realign)");
});

await test("runDepth: the chosen engine is honoured, never replaced by Runware (browser stays browser, an image model stays the image model)", async () => {
  const h = harness();
  await runDepth({ path: "worlds/x/a.webp", depth: normalizeDepth({ engine: "browser" }), ui: ui(), deps: h.deps });
  assert.deepEqual([h.calls.runware, h.calls.execute], [0, 0]);
  const h2 = harness();
  await runDepth({ path: "worlds/x/b.webp", depth: normalizeDepth({ engine: "generative", gen: { provider: "openai" } }), ui: ui(), deps: h2.deps });
  assert.deepEqual([h2.calls.runware, h2.calls.execute], [0, 1]);
  // run.mjs reads the engine from the settings it was given, nothing else (no key look-up)
  const run = read("scripts/depth/run.mjs");
  assert.match(run, /const engine = recover \? "generative" : depth\.engine;/);
  assert.doesNotMatch(run, /getKey\(/, "a key never picks the engine");
});

await test("runDepth: an empty Runware reply is stopped (code emptyReply) with the paid picture kept; nothing saved", async () => {
  const h = harness({ picture: () => ({ rgba: new Uint8ClampedArray(W * H * 4), w: W, h: H }) });
  let err;
  try { await runDepth({ path: "worlds/x/map.webp", depth: normalizeDepth({ engine: "runware" }), ui: ui(), deps: h.deps }); } catch (e) { err = e; }
  assert.equal(err?.code, "emptyReply");
  assert.ok(err.recover?.blob, "save again needs no new call");
  assert.equal(h.uploads.filter((u) => u.endsWith("_depth.png")).length, 0);
  assert.equal(await h.index.lookup("worlds/x/map.webp"), null);
});

// ------------------------------------------------------------------ settings / wiring

await test("settings: Runware is one of the depth engines (paid), between the browser and the image model", () => {
  assert.deepEqual(ENGINES, ["browser", "runware", "generative"]);
  assert.deepEqual(ENGINES.map(isPaidEngine), [false, true, true]);
  const d = normalizeDepth({ engine: "runware", runware: { model: "nope" } });
  assert.equal(d.engine, "runware");
});

await test("wiring: the scene map's depth uses the Scene map type's own settings and levels; the Depth tab and window list Runware", () => {
  const sm = read("scripts/scene/scene-map.mjs");
  // 2026-12-08: the scene's mode picks the type; the floor is levelled on a top-down map only (dev/test-scene-mode.mjs)
  assert.match(sm, /runDepthAsked\(\{ path: map\.src, typeKey: sceneTypeKey\(mode\),[^\n]*level: levelsFloor\(mode\)(, view: viewOf\(mode, scenePlaceOf\(scene\)\))? \}\)/);
  // 2026-12-09: a run the GM starts carries its run window's engine / model (scene-depth-run.mjs); the automatic run names none
  // (the old check here held two backspace characters instead of word boundaries and never matched anything)
  assert.match(sm, /runDepthAsked\(\{[^}]*[ ,]engine, gen, recover,/);
  assert.doesNotMatch(sm.slice(sm.indexOf("export async function ensureMapDepth")), /[^a-z]engine[^a-z]/i, "the automatic run never forces an engine");
  const tpl = read("templates/config.hbs");
  assert.match(tpl, /name="depth\.runware\.model"/);
  const app = read("scripts/depth/depth-app.mjs");
  assert.match(app, /engines: ENGINES\.map/);
  const cd = read("scripts/config-depth.mjs");
  assert.doesNotMatch(cd, /\{ id: RUNWARE, label: RUNWARE_LABEL \}/, "Runware is not an image-model provider any more");
  for (const lang of ["en", "pl"]) {
    const j = JSON.parse(read(`lang/${lang}.json`));
    for (const k of ["AIIMG.Depth.Engine.runware", "AIIMG.Depth.RunwareModel", "AIIMG.DepthRun.Err.flatRamp", "AIIMG.DepthRun.Err.emptyReply", "AIIMG.DepthRun.Note.leveled", "AIIMG.DepthRun.UsingRunware"]) assert.ok(j[k], `${lang} ${k}`);
  }
});

console.log(`\n${passed} passed`);
