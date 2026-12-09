// 2026-12-02: api.parallaxLib (scripts/parallax/parallax-lib.mjs), the versioned public library over the shared parallax
// renderer for other modules (Moinen's Hover Portraits first). Checks: load() resolves every documented name with the
// right kind, the members ARE ai-gen's own functions (no copies that could drift), the promise is cached, and the api
// wiring in parallax/entry.mjs. Pure Node (minimal globals; nothing draws).
// Run from the module folder: node dev/test-parallax-lib.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// the modules behind the library touch these only when called (settings reads, routes); enough for importing
globalThis.game ??= { settings: { get: () => undefined, settings: new Map() }, user: { isGM: false }, modules: new Map(), i18n: { localize: (k) => k } };
globalThis.foundry ??= { utils: { getRoute: (p) => `/${String(p).replace(/^\/+/, "")}` } };
globalThis.Hooks ??= { on() {}, once() {}, callAll() {} };

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const { loadParallaxLib, PARALLAX_LIB_VERSION, PARALLAX_LIB_COMPAT, PARALLAX_LIB_NAMES } = await import("../scripts/parallax/parallax-lib.mjs");

await test("load() resolves every documented name, frozen, with the version", async () => {
  const lib = await loadParallaxLib();
  assert.ok(Object.isFrozen(lib));
  assert.equal(lib.version, PARALLAX_LIB_VERSION);
  // compat (2026-12-02): the oldest version whose callers still work; v2 only added names, so v1 callers work
  assert.equal(lib.compat, PARALLAX_LIB_COMPAT);
  assert.equal(PARALLAX_LIB_COMPAT, 1);
  assert.ok(PARALLAX_LIB_COMPAT <= PARALLAX_LIB_VERSION);
  assert.ok(Number.isInteger(PARALLAX_LIB_VERSION) && PARALLAX_LIB_VERSION >= 1);
  assert.deepEqual(Object.keys(lib).sort(), [...PARALLAX_LIB_NAMES].sort());
  for (const k of PARALLAX_LIB_NAMES) assert.notEqual(lib[k], undefined, k);
  for (const k of ["ParallaxRenderer", "loadPortrait", "loadDepthConditioned", "createMotion", "stepMotion", "pointerTarget", "createCostGuard", "offsetFor", "overscanFor", "stepsFor", "cropForLook", "effectAmount", "backingSize", "breathLook", "fx", "gpuHeld", "portraitView", "portraitCondition", "portraitDrawOptions", "portraitMotionInput", "loadPortraitAsset"]) {
    assert.equal(typeof lib[k], "function", k);
  }
  assert.equal(typeof lib.ParallaxRenderer.create, "function");
  assert.equal(lib.DEPTH_SIDE, 1024);
});

await test("members are ai-gen's own functions (one implementation, no drift)", async () => {
  const lib = await loadParallaxLib();
  const GL = await import("../scripts/parallax/parallax-gl.mjs");
  const PC = await import("../scripts/parallax/portrait-core.mjs");
  const L = await import("../scripts/parallax/parallax-load.mjs");
  const FX = await import("../scripts/parallax/parallax-fx.mjs");
  assert.equal(lib.ParallaxRenderer, GL.ParallaxRenderer);
  assert.equal(lib.stepMotion, PC.stepMotion);
  assert.equal(lib.createCostGuard, PC.createCostGuard);
  assert.equal(lib.loadDepthConditioned, L.loadDepthConditioned);
  assert.equal(lib.LIGHT, FX.LIGHT);
  const A = await import("../scripts/parallax/portrait-asset.mjs");
  assert.equal(lib.loadPortraitAsset, A.loadPortraitAsset);
  assert.equal(lib.DEPTH_SIDE, A.DEPTH_SIDE);
  assert.equal(lib.portraitDrawOptions, PC.portraitDrawOptions);
  // v2 (2026-12-02, Map Parallax): the shared ray search and the background program link
  const M = await import("../scripts/parallax/parallax-march.mjs"), W = await import("../scripts/parallax/gl-warm.mjs");
  assert.equal(lib.marchGlsl, M.marchGlsl);
  assert.equal(lib.firstSurface, M.firstSurface);
  assert.equal(lib.warmProgram, W.warmProgram);
  assert.equal(lib.warmReady, W.warmReady);
  // 2026-12-03: gl-warm.mjs is the shared moinen-glwarm library (scripts/shared/glwarm/), re-exported: no warm-up code of its own
  const G = await import("../scripts/shared/glwarm/index.mjs");
  assert.equal(W.warmProgram, G.warmProgram); assert.equal(W.warmReady, G.warmReady); assert.equal(W.linkDone, G.linkDone);
  assert.doesNotMatch(read("scripts/parallax/gl-warm.mjs"), /COMPLETION_STATUS_KHR|linkProgram/);
  assert.equal(PARALLAX_LIB_VERSION, 4, "v2 = v1 + marchGlsl / firstSurface / warmProgram / warmReady; v3 = v2 + ParallaxRenderer.createAsync; v4 = v3 + draw() option open (every v1 name unchanged)");
  assert.equal(typeof lib.ParallaxRenderer.createAsync, "function", "v3: ParallaxRenderer.createAsync");
  for (const k of ["ParallaxRenderer", "loadPortrait", "loadDepthConditioned", "imagePathKey", "portraitCondition", "portraitView", "createMotion", "stepMotion",
    "pointerTarget", "MOTION", "MOVE_FRAME_MS", "IDLE_DRAW_MS", "createCostGuard", "offsetFor", "overscanFor", "stepsFor", "cropForLook", "effectAmount",
    "backingSize", "containRect", "panelPixels", "portraitTextureSide", "DEPTH_SIDE", "breathLook", "LIGHT", "fx", "gpuHeld", "portraitDrawOptions",
    "portraitMotionInput", "loadPortraitAsset"]) assert.ok(PARALLAX_LIB_NAMES.includes(k), `v1 name kept: ${k}`);
  // the thick tokens link their program through the same function (no second copy)
  const coin = read("scripts/parallax/token-coin.mjs");
  assert.match(coin, /import \{ warmProgram \} from "\.\/gl-warm\.mjs";/);
  assert.doesNotMatch(coin, /COMPLETION_STATUS_KHR/);
});

await test("the promise is cached; fx() returns a fresh copy", async () => {
  assert.equal(loadParallaxLib(), loadParallaxLib());
  const lib = await loadParallaxLib();
  const a = lib.fx(), b = lib.fx();
  assert.notEqual(a, b);
  assert.deepEqual(a, b);
  for (const k of ["breath", "light", "dust"]) assert.ok(k in a, k);
  assert.equal(lib.gpuHeld(), false);
});

await test("motion helpers work through the library (a pointer tilts, release settles)", async () => {
  const lib = await loadParallaxLib();
  const m = lib.createMotion();
  const p = lib.pointerTarget(150, 50, { x: 0, y: 0, w: 200, h: 100 });
  for (let i = 0; i < 30; i++) lib.stepMotion(m, 1 / 60, { pointer: p });
  assert.ok(m.look.x > 0.3, `tilted ${m.look.x}`);
  let r = null;
  for (let i = 0; i < 600; i++) r = lib.stepMotion(m, 1 / 60, {});
  assert.equal(r.settled, true);
});

await test("portraitDrawOptions / portraitMotionInput: the sheet portrait's frame, shared", async () => {
  const lib = await loadParallaxLib();
  const view = lib.portraitView(null);
  const motion = lib.createMotion();
  motion.look = { x: 0.5, y: -0.25 }; motion.light = 0.6; motion.dust = 0;
  const o = lib.portraitDrawOptions({ view, motion, tw: 800, th: 1000, clock: 2000, rect: { x: 0, y: 0, w: 0.5, h: 1 } });
  assert.deepEqual(o.off, lib.offsetFor(motion.look, view.strength, 800, 1000));
  assert.deepEqual(o.crop, lib.cropForLook(lib.overscanFor(view.strength, view.focus, 800, 1000), motion.look));
  assert.equal(o.time, 2);
  assert.equal(o.light, view.on.light ? lib.effectAmount(0.6, motion.look) : 0);
  assert.equal(o.dust, 0);
  assert.deepEqual(o.rectFor(), { x: 0, y: 0, w: 0.5, h: 1 });
  assert.equal(typeof o.stepsFor({ w: 100, h: 100 }), "number");
  const half = lib.portraitDrawOptions({ view, motion, strength: view.strength / 2, tw: 800, th: 1000 });
  assert.deepEqual(half.off, lib.offsetFor(motion.look, view.strength / 2, 800, 1000));
  const fx = { breath: true, breathStrength: 0.4, light: false, lightStrength: 1, dust: true, dustStrength: 0.3, animates: true };
  const inp = lib.portraitMotionInput(fx, 1000, { x: 1, y: 0 });
  assert.deepEqual(inp, { pointer: { x: 1, y: 0 }, breathLook: lib.breathLook(1000, 1), breath: 0.4, light: 0, dust: 0.3, animates: true });
  assert.equal(lib.portraitMotionInput({ ...fx, breath: false }, 0).breathLook, null);
  assert.match(read("scripts/parallax/portrait.mjs"), /portraitDrawOptions\(\{ view: v, motion: M, tw, th, clock, rect: p\.panel \}\)/);
});

await test("wiring: api.parallaxLib on every client in parallax/entry.mjs, apiVersion 5 (4 + imgLib / parallaxLib v2)", () => {
  const entry = read("scripts/parallax/entry.mjs");
  assert.match(entry, /import \{ PARALLAX_LIB_VERSION, PARALLAX_LIB_COMPAT, loadParallaxLib \} from "\.\/parallax-lib\.mjs";/);
  assert.match(entry, /api\.parallaxLib = \{ version: PARALLAX_LIB_VERSION, compat: PARALLAX_LIB_COMPAT, load: \(\) => loadParallaxLib\(\) \};/);
  assert.match(read("scripts/module.mjs"), /apiVersion: 5,/);
  // lazy: the library file imports nothing statically (the renderer loads on first use)
  assert.doesNotMatch(read("scripts/parallax/parallax-lib.mjs"), /^import /m);
});

await test("wiring: api.colors (the shared moinen-color library, no copy) and api.depth v2 (document / engine / progress)", () => {
  const entry = read("scripts/parallax/entry.mjs");
  assert.match(entry, /import \{ suggestHex, sampleAt, mean, tone, deltaE \} from "\.\.\/shared\/color\/index\.mjs";/);
  assert.match(entry, /api\.colors = \{ version: 2, suggest: suggestHex, sampleAt, mean, tone, deltaE \};/);
  const depth = read("scripts/depth/entry.mjs");
  assert.match(depth, /version: 6,/);   // v6 (2026-12-09) NB3 metric depth + normals, run() `view`; v5 (2026-12-09) run/scene.run take `gen`, scene.choose / scene.submitBatch; v3 (2026-12-04) = v2 + maxSide / tiles / mask:false and api.depth.scene; v4 (2026-12-06) engine runware, level, relief check
  // v5: engine / gen / mask:false of the run merged by depth-settings.mjs withRunChoice (dev/test-depth-nb3.mjs), then normalised
  assert.match(depth, /const raw = withRunChoice\(depth \?\? \(typeKey \? getConfig\(typeKey\)\.depth : \{\}\), \{ engine, gen, mask \}\);\s*const d = normalizeDepth\(raw, /);
  assert.match(depth, /if \(!typeKey && document\) typeKey = resolveTypeKey\(document\)/);
  assert.match(depth, /noDownload: !!noDownload/);
});

console.log(`\n${passed} passed`);
