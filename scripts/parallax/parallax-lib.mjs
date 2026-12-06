// 2026-12-02 (hover-portrait proposal §4.1, map-parallax §8.1): `api.parallaxLib`, a small VERSIONED public API over
// the shared parallax implementation, so other modules (Moinen's Hover Portraits first, Map Parallax since v2; Talking
// Heads can move to it) stop importing ai-gen's internal files by path. Nothing here is new code: it re-exports the renderer,
// the loaders and the motion / FX helpers the sheet portraits use, behind one lazy `load()`.
//
//   const lib = await game.modules.get("moinens-ai-gen").api.parallaxLib.load();
//   lib.version                       // PARALLAX_LIB_VERSION: bumped on ANY change of the API below (a name added, too)
//   lib.compat                        // PARALLAX_LIB_COMPAT: the oldest version whose callers still work on this one;
//                                     // bumped ONLY on a breaking change (a name removed / changed). A caller written for
//                                     // version N works when compat <= N <= version (api.parallaxLib carries both, unloaded)
//   lib.ParallaxRenderer.create(canvas, attrs)   // WebGL2 renderer (null without WebGL2): setImage / setDepth / draw / destroy
//   lib.loadPortrait(path, {maxSide, colorManaged, rev, crop})            -> {bitmap, w, h, natural}
//   lib.loadDepthConditioned({path, format, sidecar, rev}, {maxSide, condition, half}) -> {cond, w, h, ...} (worker)
//   lib.loadPortraitAsset(info, {side, condition})  // both of the above as the sheet portraits load them (+ 404 report)
//   lib.portraitCondition(view)       // the conditioning the sheet portraits use (pass as `condition`)
//   lib.portraitView(typeParallax)    // view settings (strength, focus, gamma, contrast, on.light/rim/holeFill, dilate)
//   lib.createMotion / stepMotion / pointerTarget / MOTION / MOVE_FRAME_MS / IDLE_DRAW_MS   // critically damped springs
//   lib.createCostGuard()             // the module's-own-cost frame guard
//   lib.offsetFor / overscanFor / stepsFor / cropForLook / effectAmount / backingSize / containRect / panelPixels
//   lib.portraitDrawOptions({view, motion, strength, tw, th, clock, rect})   // renderer.draw() options of a portrait
//                                     // frame, the same the sheet portraits draw with
//   lib.portraitMotionInput(fx, clock, pointer)  // stepMotion() input of a portrait frame from lib.fx()
//   lib.portraitTextureSide / DEPTH_SIDE
//   lib.breathLook / LIGHT
//   lib.fx()                          // the GM's portrait extras (breathing / light / dust) after reduced-motion and the
//                                     // per-device "off" switch: ONE source of truth for sheets, tokens and hovers
//   lib.gpuHeld()                     // a local GPU step (depth / cutout model) runs: pause drawing (hook moinensAiGen.gpuHold)
// Version 2 (2026-12-02, Map Parallax dedup; every v1 name unchanged, so a v1 caller works on v2):
//   lib.marchGlsl({name, params, at, height, maxSteps, bisect})   // GLSL of THE ray search (first surface from the top down
//                                     // + bisections), the one the portrait window and the token filter compile; a renderer of
//                                     // its own (Map Parallax's PIXI filter) inserts it into its shader (parallax-march.mjs)
//   lib.firstSurface(heightAt, top, bottom, n, bisect)            // its CPU twin -> {h, hit, hitH}
//   lib.warmProgram(renderer, program, live, {label, noExt, ready}) // link a PIXI 7 program in the background, adopted by PIXI once ready() and the GPU caught up (gl-warm.mjs: the shared moinen-glwarm)
//   lib.warmReady(status)             // a warmProgram status that leaves the program usable now
// Version 3 (2026-12-03, parallax perf; every v2 name unchanged):
//   lib.ParallaxRenderer.createAsync(canvas, attrs, live)  // the same renderer, its shader linked in the background
//                                     // (KHR_parallel_shader_compile, polled once a frame) -> Promise<renderer|null>
// Version 4 (2026-12-06, Talking Heads hair cut at the top of a cutout; every v3 name unchanged):
//   renderer.draw(panels, {..., open: {left, top, right, bottom}})   // open edges of a cutout drawn with alphaOut: the
//                                     // panel may be larger than its rect, past an open edge the picture is transparent
//                                     // (no zoom needed: crop 0); ParallaxRenderer.openEdges = true
// The import is lazy: nothing of the renderer loads until a caller asks for it.
export const PARALLAX_LIB_VERSION = 4;
export const PARALLAX_LIB_COMPAT = 1;  // oldest version whose callers still work

/** The names `load()` resolves with (checked by dev/test-parallax-lib.mjs). */
export const PARALLAX_LIB_NAMES = Object.freeze([
  "version", "compat", "ParallaxRenderer", "loadPortrait", "loadDepthConditioned", "imagePathKey", "portraitCondition", "portraitView",
  "createMotion", "stepMotion", "pointerTarget", "MOTION", "MOVE_FRAME_MS", "IDLE_DRAW_MS", "createCostGuard",
  "offsetFor", "overscanFor", "stepsFor", "cropForLook", "effectAmount", "backingSize", "containRect", "panelPixels",
  "portraitTextureSide", "DEPTH_SIDE", "breathLook", "LIGHT", "fx", "gpuHeld", "portraitDrawOptions", "portraitMotionInput", "loadPortraitAsset",
  "marchGlsl", "firstSurface", "warmProgram", "warmReady"
]);

let libPromise = null;

/** @returns {Promise<Readonly<object>>} the library (see the header); rejects when a part cannot load (try again later). */
export function loadParallaxLib() {
  libPromise ??= Promise.all([
    import("./parallax-gl.mjs"), import("./parallax-load.mjs"), import("./portrait-core.mjs"), import("./parallax-core.mjs"),
    import("./parallax-fx.mjs"), import("./portrait.mjs"), import("../gpu-hold.mjs"), import("./portrait-asset.mjs"),
    import("./parallax-march.mjs"), import("./gl-warm.mjs")
  ]).then(([GL, L, PC, CORE, FX, P, G, A, M, W]) => Object.freeze({
    version: PARALLAX_LIB_VERSION,
    compat: PARALLAX_LIB_COMPAT,
    ParallaxRenderer: GL.ParallaxRenderer,
    loadPortrait: L.loadPortrait,
    loadDepthConditioned: L.loadDepthConditioned,
    imagePathKey: L.imagePathKey,
    portraitCondition: P.portraitCondition,
    portraitView: PC.portraitView,
    createMotion: PC.createMotion,
    stepMotion: PC.stepMotion,
    pointerTarget: PC.pointerTarget,
    MOTION: PC.MOTION,
    MOVE_FRAME_MS: PC.MOVE_FRAME_MS,
    IDLE_DRAW_MS: PC.IDLE_DRAW_MS,
    createCostGuard: PC.createCostGuard,
    offsetFor: CORE.offsetFor,
    overscanFor: CORE.overscanFor,
    stepsFor: CORE.stepsFor,
    cropForLook: PC.cropForLook,
    effectAmount: PC.effectAmount,
    portraitDrawOptions: PC.portraitDrawOptions,
    portraitMotionInput: PC.portraitMotionInput,
    backingSize: CORE.backingSize,
    containRect: CORE.containRect,
    panelPixels: PC.panelPixels,
    portraitTextureSide: PC.portraitTextureSide,
    DEPTH_SIDE: A.DEPTH_SIDE,
    loadPortraitAsset: A.loadPortraitAsset,
    breathLook: FX.breathLook,
    LIGHT: FX.LIGHT,
    fx: () => ({ ...P.portraitFx() }),
    gpuHeld: G.gpuHeld,
    marchGlsl: M.marchGlsl,
    firstSurface: M.firstSurface,
    warmProgram: W.warmProgram,
    warmReady: W.warmReady
  })).catch((e) => { libPromise = null; throw e; });
  return libPromise;
}
