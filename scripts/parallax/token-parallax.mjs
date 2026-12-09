// W6-O: depth parallax on canvas TOKENS. A token whose image has a depth map (the shared lookup, depth/depth-index.mjs;
// a map made for an actor portrait is reused when the token shows the same file) gets a PIXI filter on its mesh in the
// primary group (Foundry's own PIXI 7 context, not the parallax window's WebGL2 renderer): the image layers shift
// slightly with a view offset. Tokens without a map are untouched (no filter, no listener work, no cost).
//
// - The filter only recolours pixels INSIDE the token's own drawing: the output alpha is the input alpha (token-core
//   TOKEN_FS), so the silhouette, borders, hit areas, selection, targeting, the void (ERASE) pass, fog, vision and
//   lighting see the same token. Foundry's own mesh filters (invisibility etc.) and other modules' filters stay; ours
//   goes first (on the raw mesh).
// - Unsupported tokens (video, dynamic token ring, previews) are skipped silently.
// - Drive (world setting): "pointer" (default) = the pointer near a token tilts it, only tokens within a few token sizes
//   of the pointer carry an ENABLED filter; eased; the frame loop (canvas ticker) runs only while looks move and stops
//   at rest. "camera" = the token's place on the screen (panning moves the layers), computed inside the filter's apply.
// - Switches: world `tokenParallax` (off = nothing anywhere), scene flag `tokenParallax` (default off; since 2026-11-30 a NEW scene gets true when the world setting is on, D4: pipeline/entry.mjs registerSceneDefault), token flag
//   `tokenParallax` ("" inherit / "on" / "off"). `prefers-reduced-motion: reduce` = off. A frame guard turns the
//   feature off for this page with one notice when frames get slow while it animates.
// - Depth textures: one per map file (RGBA16F, ≤ 512 px), shared by every token showing that image, destroyed 10 s
//   after the last user is gone and at once on scene tear-down.
// - W6-P extras (client settings, parallax-fx.mjs; all OFF by default): breathing (slow idle tilt while the pointer is
//   away), light (shading from the depth normals + rim following the tilt) and dust (particles in depth planes). All
//   inside the filter, so they only recolour the token's own pixels (output alpha = input alpha; dust shows only over
//   non-transparent token pixels). Breathing / dust keep the filter ENABLED at rest and the ticker callback running;
//   at most MAX_ANIMATED_TOKENS tokens (in view, nearest the pointer, else nearest the screen centre) animate at once,
//   their time / breath advance at most ~30 fps; the rest stay as before. Reduced motion = the whole feature off.
// - W6-U: every change eases (critically damped springs, dt-based): the look, and the breathing / dust / light amounts
//   when a token joins or leaves the animated set or an extra is switched; the filter is disabled only once the token
//   has settled at rest. Breathing / dust run on a continuous clock (no 30 fps steps). The void (ERASE) pass renders
//   the mesh without our filter (alpha is the same, the ray search ran twice). Camera drive enables the filter only on
//   tokens on screen; pointer drive steps only tokens near the pointer, moving or animated. Depth maps are conditioned
//   in a Worker. Depth textures are released by the entry a view acquired (not by path). The frame guard switches off
//   only when the module's OWN cost is large (invisible A/B probe: our passes doubled), not on unrelated slow frames.
//   A token's "on" beats an off scene only when a GM confirmed it (scene flag list, GM-only).
// - W6-X: camera drive is capped like the pointer drive: at most MAX_CAMERA_TOKENS on-screen tokens (nearest the screen
//   centre, with hysteresis) carry the tilt, breathing and dust; joining / leaving fades a camera amount (spring), a
//   token entering the screen starts flat and fades in. A disabled filter is switched on one frame EARLY, still showing
//   the rest state (no frame jumps from "no filter" to a shifted picture). Counts in status() come from the live views.
import { MODULE_ID } from "../constants.mjs";
import { settingGet } from "../sync/settings.mjs";
import { gpuHeld } from "../gpu-hold.mjs";
import { depthIndex } from "../depth/depth-index.mjs";
import { stepsFor } from "./parallax-core.mjs";
import { createFrameGuard, effectAmount } from "./portrait-core.mjs";
import { registerFxSettings, fxDeviceOff } from "./portrait.mjs";
import {
  FX_KEYS, fxSettingKey, normalizeFx, effectiveFx, breathLook, withBreath, phaseOf, pickAnimated, inView, dustScale,
  MAX_ANIMATED_TOKENS, LIGHT
} from "./parallax-fx.mjs";
import {
  tokenWanted, unsupportedReason, pointerLook, cameraLook, motionUniforms, cameraOnlyLook, cleanStrength, lookIsRest, gmOnListAfter,
  stepLook, stepAmp, scaleLook, needsStep, tokenOnScreen, depthKey, guardVerdict, probeFrame,
  DRIVES, STRENGTH_RANGE, STRENGTH_DEFAULT, TOKEN_VS, TOKEN_FS, TOKEN_FS_FRAMED,
  pickCamera, cameraEffLook, shouldArm, MAX_CAMERA_TOKENS, CAMERA_OMEGA, AMP_ON, sceneOnShown, FOCUS, shapeUniforms,
  cleanLean, followsMap, mapLeanUniforms, LEAN_FLAG, LEAN_HEIGHT_FLAG
} from "./token-core.mjs";
import { rgbaShape, SHAPE_SIDE } from "../img/alpha-shape.mjs";
import { frameFor, frameSig, depthImage, FRAME_FLAG } from "./token-frame-core.mjs";
import { registerFrameSetting } from "./token-frame.mjs";
import { registerCoinSettings, registerTokenCoins, coinApi, mapApi } from "./token-coin.mjs";
import { FLAG, FLAG_GM_ON, tokenMode, gmOn, mirrorGmOn, reconcileGmOn } from "./token-flags.mjs";
import { createTokenDepth } from "./token-depth.mjs";
import { warmProgram } from "./gl-warm.mjs";
import { createConfigForms } from "./token-parallax-config.mjs";

export const SETTING = "tokenParallax";
export const DRIVE_SETTING = "tokenParallaxDrive";
export const STRENGTH_SETTING = "tokenParallaxStrength";
// C7 (2026-11-30): FLAG / FLAG_GM_ON, the token mode, the GM list and its mirror live in token-flags.mjs (re-exported here)
export { FLAG, FLAG_GM_ON };
/** W6-P: base light / rim of the token filter (times the viewer's light strength; they fade in with the tilt).
 *  W6-V: base 1 (the strength setting is the light's own amount, default 0.8), rim gain LIGHT.rimGain, relief per short side. */
const TOKEN_LIGHT = 1, TOKEN_RIM = LIGHT.rimGain, TOKEN_RELIEF = LIGHT.relief;
const ZERO = Object.freeze({ x: 0, y: 0 });
const PICK_MS = 250;

const views = new Map();        // Token (placeable) -> TokenView
const attachSeq = new WeakMap();
let disabled = "";              // "", "slow" (this page)
let notified = false;
let pointer = null;             // canvas coords, or null when the pointer is off the board
let loopOn = false;
let guard = null;
let panUntil = 0;
let lastTickT = 0;
let fxCache = null;             // W6-P: effective extras on this client
let fxTimeMs = 0;               // W6-P: clock of breathing / dust (W6-U: continuous, every frame)
let lastPickT = 0;
let panStale = false;           // W6-U: a pan / zoom happened; re-read the pointer and camera boxes in the next tick
let pointerClient = null;       // W6-P: pointer in client px while it is on the board (cap selection; W6-U: re-read on pan)
let pickDue = false;            // W6-X: camera drive: the set must be re-picked (pan, resize, a token moved)
let lastBreathS = 0, lastDustS = 0;   // W6-U: strengths kept while an extra fades out after being switched off
let mapLive = false;            // 2026-12-09: moinens-map-parallax draws its parallax on this client (its api.surface.onFrame)
let mapUnsub = null;
const counters = { attached: 0, detached: 0, depthLoads: 0, depthDestroyed: 0, frames: 0, stepped: 0, applies: 0, voidSkips: 0, workerMaps: 0, inlineMaps: 0, armed: 0, offScreenDrops: 0 };

/** W6-X: counts read from the live views (the old `animatedCount` variable survived a detachAll: stale 12 at 0 views). */
function countViews(pred) { let n = 0; for (const v of views.values()) if (pred(v)) n++; return n; }
const animatedNow = () => countViews((v) => v.animated);
const cameraNow = () => countViews((v) => v.camSel);

/**
 * W6-X: client px of a canvas point for the NEXT render: the stage's local transform rebuilt from its current pivot /
 * scale (canvas.pan sets them before the canvasPan hook; `worldTransform` is only refreshed by the render). The stage
 * has no parent (rendered under PIXI's identity temp parent), so local = world.
 */
function stageClient(pt) {
  try {
    const t = canvas.stage.transform;
    t.updateLocalTransform();
    return t.localTransform.apply({ x: pt.x, y: pt.y });
  } catch {
    try { return canvas.clientCoordinatesFromCanvas(pt); } catch { return null; }
  }
}
// W6-U guard: own CPU per frame inside our applies, the A/B probe, the last verdict
let frameCpu = 0;
const cpuHist = [];
let probe = null;               // {i, base, a: [], b: []}
let probeDouble = false;
let probeUntil = 0;             // no new probe before this time (after a "not us" verdict)
let lastVerdict = null;
let testCostMs = 0;             // checks: simulated GPU cost per filter pass (busy wait, outside the CPU timer)
let testLoadDelayMs = 0;        // checks: delay every depth map load (the torn-down-while-loading repro)

const reducedMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
const get = (k, d) => settingGet(k, d);
const worldOn = () => get(SETTING, true) !== false;
// PERF (yard-perf 2026-11-29): the frame loop asks for the drive every frame; game.settings.get builds a setting document each
// time (~0.1 ms and ~2 MB/s of garbage at 165 fps). Kept here once the game is ready; the settings' onChange clears it.
let driveCache = null;
const drive = () => {
  if (driveCache) return driveCache;
  const d = get(DRIVE_SETTING, "pointer"), v = DRIVES.includes(d) ? d : "pointer";
  if (globalThis.game?.ready) driveCache = v;
  return v;
};
const strength = () => cleanStrength(get(STRENGTH_SETTING, STRENGTH_DEFAULT));

/** W6-P: the extras for tokens (W6-Q: world settings set by the GM), after the reduced-motion and device rules. */
export function tokenFx() {
  if (!fxCache) {
    const raw = {};
    for (const k of FX_KEYS) raw[k] = get(fxSettingKey("token", k), undefined);
    fxCache = effectiveFx(normalizeFx(raw, "token"), { reducedMotion: reducedMotion(), deviceOff: fxDeviceOff() });
  }
  return fxCache;
}

/** Is the feature live on this client (any scene)? */
export function tokenParallaxActive() {
  return worldOn() && !disabled && !reducedMotion();
}

// C7 (2026-11-30): the scene / token config forms (and the scene box's live preview) live in token-parallax-config.mjs
const forms = createConfigForms({
  sceneOn: (scene) => sceneOn(scene), worldOn: () => worldOn(), slow: () => disabled === "slow",
  reducedMotion: () => reducedMotion(), refreshTokens: () => refreshTokens()
});

function sceneOn(scene = canvas?.scene) {
  return sceneOnShown(scene?.getFlag?.(MODULE_ID, FLAG), forms.preview(), scene?.id);
}

/** The token's Tokenizer frame record while it still shows the framed file (else null). */
function tokenFrame(doc) {
  try { return frameFor(doc?.getFlag?.(MODULE_ID, FRAME_FLAG), doc?.texture?.src); } catch { return null; }
}

const loadTex = (path) => (foundry.canvas?.loadTexture ?? globalThis.loadTexture)(path);

/** 2026-12-09 cut-out tokens: the shape of a token picture (img/alpha-shape.mjs) from a SHAPE_SIDE copy of its alpha, once per
 *  file. A picture that cannot be read (not drawable, a tainted cross-origin file) is "full": the filter as before. */
const shapes = new Map();
export async function pictureShape(src) {
  if (shapes.has(src)) return shapes.get(src);
  let shape = "full";
  try {
    const el = (await loadTex(src))?.baseTexture?.resource?.source;
    const w = el?.naturalWidth || el?.width || 0, h = el?.naturalHeight || el?.height || 0;
    if (w > 0 && h > 0) {
      const k = SHAPE_SIDE / Math.max(w, h), cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
      const c = globalThis.OffscreenCanvas ? new OffscreenCanvas(cw, ch) : Object.assign(document.createElement("canvas"), { width: cw, height: ch });
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(el, 0, 0, cw, ch);
      shape = rgbaShape(g.getImageData(0, 0, cw, ch).data, cw, ch).shape;
    }
  } catch (e) { console.warn(`${MODULE_ID} | token parallax: picture shape of ${src}`, e); }
  if (shapes.size >= 512) shapes.clear();
  shapes.set(src, shape);
  return shape;
}

/**
 * Tokenizer frame: compile the framed program and upload its two extra textures at load, not inside the first filter
 * pass (that pass is timed by the frame guard and would also be the first tilt's frame). Through PIXI's own systems,
 * so its state tracking stays right.
 */
function prewarm(filter, textures) {
  try {
    const r = canvas.app.renderer;
    r.shader.bind(filter, true);
    for (const t of textures) if (t?.baseTexture?.valid) r.texture.bind(t, 0);
  } catch (e) { console.warn(`${MODULE_ID} | token parallax: prewarm`, e); }
}

function isVideo(token) {
  try { return !!game.video?.getVideoSource?.(token.texture); } catch { return false; }
}

/** "" when this token may carry the filter, else why not. */
function whyNot(token) {
  if (!token || token.destroyed) return "gone";
  if (!tokenParallaxActive()) return disabled || (reducedMotion() ? "reducedMotion" : "setting");
  if (!tokenWanted({ world: true, scene: sceneOn(token.document?.parent), token: tokenMode(token.document), gmOn: gmOn(token.document) })) return "off";
  return unsupportedReason({
    preview: !!token.isPreview || !!token._original,
    video: isVideo(token),
    ring: !!token.document?.ring?.enabled,
    src: token.document?.texture?.src ?? "",
    meshOk: !!token.mesh && !token.mesh.destroyed
  });
}

// ------------------------------------------------------------------ depth textures (shared per map file)

// C7 (2026-11-30): worker + per-file depth texture cache in token-depth.mjs
const depth = createTokenDepth({ counters, loadDelayMs: () => testLoadDelayMs });
const acquireDepth = (info) => depth.acquire(info);
const releaseDepth = (e, now = false) => depth.release(e, now);
const destroyAllDepth = () => depth.destroyAll();

// ------------------------------------------------------------------ the filter

const busyWait = (ms) => { const end = performance.now() + ms; while (performance.now() < end) { /* checks only */ } };

let FilterClass = null;
function filterClass() {
  if (FilterClass) return FilterClass;
  FilterClass = class TokenDepthFilter extends PIXI.Filter {
    constructor(depthTex, dw, dh, framed = false) {
      super(TOKEN_VS, framed ? TOKEN_FS_FRAMED : TOKEN_FS, {
        uDepth: depthTex, otherMatrix: new PIXI.Matrix(), uTokToIn: new PIXI.Matrix(),
        uOff: new Float32Array(2), uDTexel: new Float32Array([1 / dw, 1 / dh]),
        uFocus: FOCUS, uWhole: 0, uGamma: 1, uContrast: 1, uHoleFill: 1, uSteps: 8,
        uLook: new Float32Array(2), uLight: 0, uRim: 0, uRelief: TOKEN_RELIEF, uDust: 0, uDustScale: 1, uTime: 0,
        uCam: new Float32Array([0, 0, 1]),   // hover split (token-core motionUniforms): the camera's own shift, its light share
        // Tokenizer frame: only the framed program has these (tokens without a frame keep the plain program)
        ...(framed ? {
          uHasFrame: 0, uInner: PIXI.Texture.WHITE, uFrame: PIXI.Texture.WHITE, uTok: PIXI.Texture.WHITE,
          uImgMap: new Float32Array([1, 0, 1, 0]), uFrMap: new Float32Array([1, 0, 1, 0])
        } : {})
      });
      this.padding = 0;
      this.dw = dw; this.dh = dh;
      this.view = null;
      this._m = new PIXI.Matrix();
      this._inv = new PIXI.Matrix();
    }

    /** Tokenizer frame (token-frame-core): depth and the picture under the frame through the layout, the frame on top.
     *  The depth texel in token uv shrinks by the layout scale (ray steps and gradients in token space). */
    setFrame(fr, inner, frameTex) {
      const u = this.uniforms, m = fr.map;
      u.uInner = inner;
      u.uImgMap[0] = m.ax; u.uImgMap[1] = m.bx; u.uImgMap[2] = m.ay; u.uImgMap[3] = m.by;
      if (frameTex && fr.fmap) {
        const f = fr.fmap;
        u.uHasFrame = 1; u.uFrame = frameTex;
        u.uFrMap[0] = f.ax; u.uFrMap[1] = f.bx; u.uFrMap[2] = f.ay; u.uFrMap[3] = f.by;
      }
      this.dw *= m.ax; this.dh *= m.ay;
      u.uDTexel[0] = 1 / this.dw; u.uDTexel[1] = 1 / this.dh;
    }

    apply(filterManager, input, output, clearMode) {
      const t0 = performance.now();
      const v = this.view, mesh = v?.mesh, u = this.uniforms;
      let off = { x: 0, y: 0 }, cam = off, camLight = 1, light = 0, rim = 0, dust = 0;
      // W6-U (Z3): Foundry pads the mesh during its image-change transition (Token.#updatePadding, ~0.4 s); the sprite
      // matrix ignores the padding, so the map would sit off: pass the picture through untouched meanwhile
      const padded = !!(mesh?._paddingX || mesh?._paddingY);
      if (mesh && !mesh.destroyed && mesh._texture?.orig?.width && !padded) {
        const m = filterManager.calculateSpriteMatrix(this._m, mesh);
        u.otherMatrix = m;
        u.uTokToIn = this._inv.copyFrom(m).invert();
        if (u.uHasFrame) u.uTok = mesh.texture;   // Tokenizer frame: the framed file's own alpha (token-core TOKEN_FS composite)
        const o = mesh._texture.orig, wt = mesh.worldTransform;
        // 2026-12-09: a token leaning like the map (token-core mapLeanUniforms) takes the map's camera tilt at its drawn place
        const tilt = v.mapTilt();
        const ml = tilt ? mapLeanUniforms(tilt, v.lean.height, v.breath, v.strength, wt, o.width, o.height) : null;
        const look = ml ? ml.look : v.effLook();
        // hover split: the picture inside moves by the whole look, the rim band by the camera's own look only
        ({ off, cam, camLight } = ml ?? motionUniforms(look, v.camLook(), v.strength, wt, o.width, o.height));
        // W6-P extras (W6-U: light / dust amounts eased by the view's fades)
        const fx = tokenFx();
        const lightK = v.ampL, dustK = v.ampD;
        if (lightK > 0.001 || dustK > 0.001) {
          const tx = off.x * o.width, ty = off.y * o.height, tl = Math.hypot(tx, ty), ll = Math.min(1, Math.hypot(look.x, look.y));
          u.uLook[0] = tl > 1e-9 ? (tx / tl) * ll : 0; u.uLook[1] = tl > 1e-9 ? (ty / tl) * ll : 0;
          if (lightK > 0.001) {
            light = effectAmount(TOKEN_LIGHT * fx.lightStrength, look) * lightK;
            rim = effectAmount(TOKEN_RIM * fx.lightStrength, look) * lightK;
          }
          if (dustK > 0.001) {
            dust = (fx.dust ? fx.dustStrength : lastDustS) * dustK;
            u.uDustScale = dustScale(Math.min(Math.hypot(wt.a, wt.b) * o.width, Math.hypot(wt.c, wt.d) * o.height));
            u.uTime = (fxTimeMs / 1000) % 3600;
          }
        }
      } else if (mesh && padded) {
        u.otherMatrix = this._m.identity();
        u.uTokToIn = this._inv.identity();
      }
      u.uOff[0] = off.x; u.uOff[1] = off.y;
      u.uCam[0] = cam.x; u.uCam[1] = cam.y; u.uCam[2] = camLight;
      u.uLight = light; u.uRim = rim; u.uDust = dust;
      u.uSteps = stepsFor(Math.hypot(cam.x, cam.y) > Math.hypot(off.x, off.y) ? cam : off, this.dw, this.dh);
      if (v) v.applied++;
      counters.applies++;
      filterManager.applyFilter(this, input, output, clearMode);
      frameCpu += performance.now() - t0;
      if (testCostMs > 0) busyWait(testCostMs);
      // W6-U guard probe: the same pass again (writes the same pixels: invisible); the frame-time difference = our cost
      if (probeDouble) {
        filterManager.applyFilter(this, input, output, clearMode);
        if (testCostMs > 0) busyWait(testCostMs);
      }
    }
  };
  return FilterClass;
}

// ------------------------------------------------------------------ one token

class TokenView {
  constructor(token, info, frame = null) {
    this.token = token;
    this.info = info;
    this.frame = frame;             // Tokenizer frame record (token-frame-core frameFor) or null
    this.frameSig = frameSig(frame);
    this.key = depthKey(info);
    this.src = token.document.texture.src;
    this.mesh = null;
    this.filter = null;
    this.entry = null;              // W6-U: the depth entry THIS view acquired (released exactly once)
    this.look = { x: 0, y: 0 };
    this.vel = { x: 0, y: 0 };      // W6-U: look spring velocity
    this.target = { x: 0, y: 0 };
    this.settled = true;
    this.drive = drive();
    this.strength = strength();
    this.readLean();
    this.status = "loading";
    this.error = "";
    this.applied = 0;
    this.destroyed = false;
    this.animated = false;          // W6-P: one of the tokens allowed to animate at rest (cap)
    this.breath = ZERO;
    // W6-U: eased amounts (0..1) of breathing, dust and light; light starts where it is (no fade at load)
    this.ampB = 0; this.ampBV = 0; this.ampD = 0; this.ampDV = 0;
    this.ampL = tokenFx().light ? 1 : 0; this.ampLV = 0;
    this.onScreen = true;           // W6-U: camera drive, filter only on tokens on screen
    // W6-X: camera drive cap: in the set of MAX_CAMERA_TOKENS (nearest the screen centre), tilt amount eased 0..1
    this.camSel = false; this.ampC = 0; this.ampCV = 0;
    this.arming = false;            // W6-X: switched on early this frame (rest state shown), motion from the next step
    this.phase = phaseOf(token.document?.id ?? token.id);
    this._voidWrap = null; this._voidBase = null; this._voidOwn = false;
  }

  async load() {
    const e = this.entry = acquireDepth(this.info);
    try {
      const d = await e.p;
      if (this.destroyed) return;     // destroy() already released `e` (by object)
      if (e.dead || !d?.tex?.baseTexture) throw new Error("depth texture gone");
      // Tokenizer frame: the unframed picture and the frame file (Foundry's texture cache: shared, not destroyed here)
      const fr = this.frame;
      const [inner, frameTex] = fr ? await Promise.all([loadTex(fr.image), fr.frame ? loadTex(fr.frame).catch(() => null) : null]) : [];
      if (this.destroyed) return;
      if (fr && !inner?.baseTexture) throw new Error(`frame picture not loaded: ${fr.image}`);
      // cut-out picture (an object on a transparent background): no rim band, focus on the ground (token-core shapeUniforms)
      this.shape = fr ? "framed" : await pictureShape(this.src);
      if (this.destroyed) return;
      this.filter = new (filterClass())(d.tex, d.w, d.h, !!fr);
      Object.assign(this.filter.uniforms, shapeUniforms(this.shape, !!fr));
      // 2026-12-03 (parallax perf): the march shader (GLSL 1, its loop unrolled by ANGLE) took 300+ ms of the page inside
      // the first filter pass of a scene; linked in the background first (one link per program, shared by every token)
      await warmProgram(canvas.app.renderer, this.filter.program, () => !this.destroyed, { label: `${MODULE_ID} | token parallax`, noExt: "skip" });
      if (this.destroyed) return;     // destroy() destroyed the filter
      if (fr) { this.filter.setFrame(fr, inner, frameTex); prewarm(this.filter, [inner, frameTex]); }
      this.filter.view = this;
      this.status = "ready";
      this.bindMesh();
      this.cameraRefresh();
      this.sync();
      kick();
    } catch (err) {
      this.releaseEntry();
      if (this.destroyed) return;
      this.status = "error";
      this.error = String(err?.message ?? err);
      // bughunt r4: report the key the map was looked up under (a Tokenizer-framed token's map belongs to the unframed
      // picture); the framed file has no entry, so its cached answer stayed and the 404 refetched on every index change
      if (err?.status === 404 || err?.status === 403) depthIndex.reportMissing(depthImage(this.frame, this.src));
      console.warn(`${MODULE_ID} | token parallax: ${this.src}`, err);
      this.unbindMesh();
    }
  }

  releaseEntry(now = false) {
    const e = this.entry;
    this.entry = null;
    if (e) releaseDepth(e, now);
  }

  /** Put the filter first on the token's current mesh (again, if another module replaced the array). */
  bindMesh() {
    if (!this.filter) return;
    const mesh = this.token?.mesh;
    if (this.mesh && this.mesh !== mesh) this.unbindMesh();
    if (!mesh || mesh.destroyed) return;
    this.mesh = mesh;
    const fs = Array.isArray(mesh.filters) ? mesh.filters : [];
    if (!fs.includes(this.filter)) mesh.filters = [this.filter, ...fs];
    this.wrapVoid(mesh);
  }

  /**
   * W6-U (perf b): Foundry renders the token mesh a second time for the void (ERASE) pass, with its filters. That pass
   * only needs alpha and our filter keeps alpha unchanged: render it with our filter switched off for the call.
   * 2026-12-09: not for a cut-out token (its alpha moves with the object): the pass keeps the filter.
   */
  wrapVoid(mesh) {
    if (this._voidWrap && mesh._renderVoid === this._voidWrap) return;
    if (typeof mesh._renderVoid !== "function") return;
    const base = mesh._renderVoid, view = this;
    this._voidOwn = Object.prototype.hasOwnProperty.call(mesh, "_renderVoid");
    this._voidBase = base;
    this._voidWrap = function (renderer) {
      const f = view.filter;
      // a cut-out's silhouette moves with the object (token-core CUTOUT): the void pass keeps our filter for the same outline
      if (!f || !f.enabled || f.uniforms.uWhole) return base.call(this, renderer);
      f.enabled = false;
      counters.voidSkips++;
      try { return base.call(this, renderer); } finally { f.enabled = true; }
    };
    mesh._renderVoid = this._voidWrap;
  }

  unwrapVoid(mesh) {
    if (!mesh || !this._voidWrap) return;
    if (mesh._renderVoid === this._voidWrap) {
      if (this._voidOwn) mesh._renderVoid = this._voidBase;
      else delete mesh._renderVoid;
    }
    this._voidWrap = null; this._voidBase = null; this._voidOwn = false;
  }

  unbindMesh() {
    const mesh = this.mesh;
    this.mesh = null;
    if (!mesh) return;
    this.unwrapVoid(mesh);
    if (mesh.destroyed || !Array.isArray(mesh.filters)) return;
    const i = mesh.filters.indexOf(this.filter);
    if (i >= 0) {
      const rest = mesh.filters.filter((f) => f !== this.filter);
      mesh.filters = rest.length ? rest : null;
    }
  }

  cameraLook() {
    try {
      const p = canvas.clientCoordinatesFromCanvas(this.token.center);
      return cameraLook(p, globalThis.innerWidth || 1, globalThis.innerHeight || 1);
    } catch { return { x: 0, y: 0 }; }
  }

  /** W6-U (perf c): camera drive, is the token on screen (with a margin)? W6-X: for the NEXT render (fresh stage
   *  transform); a token that left the screen drops its camera / breathing / dust amounts at once (it is not drawn:
   *  invisible), so it can only come back from zero (fade in, no pop at the edge). */
  cameraRefresh() {
    if (this.drive !== "camera") { this.onScreen = true; return; }
    const t = this.token;
    try {
      const c = stageClient(t.center);
      const r = (Math.max(t.w || 0, t.h || 0) / 2) * (canvas.stage?.scale?.x || 1);
      this.onScreen = tokenOnScreen(c, r, globalThis.innerWidth || 1, globalThis.innerHeight || 1);
    } catch { this.onScreen = true; }
    if (!this.onScreen && (this.camSel || this.ampC || this.ampB || this.ampD || this.animated)) {
      this.camSel = false; this.animated = false; this.arming = false;
      this.ampC = this.ampCV = this.ampB = this.ampBV = this.ampD = this.ampDV = 0;
      this.breath = ZERO;
      counters.offScreenDrops++;
      pickDue = true;
    }
  }

  /** W6-X: the look the filter shows (pointer: the eased look; camera: screen place × camera amount + breathing). */
  effLook() {
    return this.drive === "camera" ? cameraEffLook(this.cameraLook(), this.ampC, this.breath, withBreath) : this.look;
  }

  /** Hover split (2026-12-02): the camera's own look (no mouse, no breathing): the rim band, the frame, the coin walls. */
  camLook() {
    return cameraOnlyLook(this.drive, this.drive === "camera" ? this.cameraLook() : null, this.ampC);
  }

  /** 2026-12-09: the token's lean settings (token-core cleanLean: like the map / own drive, its height). */
  readLean() { this.lean = cleanLean(this.token?.document?.flags?.[MODULE_ID]); }

  /** Does it lean like the map (when the map shows a parallax here)? Auto = cut-out pictures only. */
  followsMap() { return this.status === "ready" && followsMap(this.lean.mode, this.shape); }

  /** The map's tilt at this token as drawn now (map-parallax api.tokenTilt), or null: not leaning like the map, or no map
   *  parallax on this client (its own drive then, as before). Read while rendering. */
  mapTilt() {
    if (!mapLive || !this.followsMap()) return null;
    try { return mapApi()?.tokenTilt?.(this.token) ?? null; } catch { return null; }
  }

  /** Enabled only when it changes the picture (W6-U: and only once settled at rest; camera: only on screen;
   *  W6-X camera: and only while its eased camera / breathing / dust amount is above zero, i.e. in the capped set or
   *  fading out of it). 2026-12-09: a token leaning like the map: on while the map is drawn with its parallax. */
  sync() {
    if (!this.filter) return;
    if (mapLive && this.followsMap()) { this.filter.enabled = true; return; }
    this.filter.enabled = this.drive === "camera"
      ? this.onScreen && (this.arming || this.ampC > AMP_ON || this.ampB > AMP_ON || this.ampD > AMP_ON)
      : !(this.settled && lookIsRest(this.look)) || this.ampD > 0.001;
  }

  /** W6-U: ease the extras' amounts (W6-X: and the camera amount); @returns {boolean} all settled */
  stepAmps(dt, fx) {
    const b = stepAmp(this.ampB, this.ampBV, this.animated && fx.breath ? 1 : 0, dt);
    const d = stepAmp(this.ampD, this.ampDV, this.animated && fx.dust ? 1 : 0, dt);
    const l = stepAmp(this.ampL, this.ampLV, fx.light ? 1 : 0, dt);
    const c = stepAmp(this.ampC, this.ampCV, this.drive === "camera" && this.camSel ? 1 : 0, dt, CAMERA_OMEGA);
    this.ampB = b.a; this.ampBV = b.v; this.ampD = d.a; this.ampDV = d.v; this.ampL = l.a; this.ampLV = l.v;
    this.ampC = c.a; this.ampCV = c.v;
    const bs = fx.breath ? fx.breathStrength : lastBreathS;
    this.breath = this.ampB > 0 && bs > 0 ? scaleLook(breathLook(fxTimeMs, bs, this.phase), this.ampB) : ZERO;
    return b.settled && d.settled && l.settled && c.settled;
  }

  /** W6-X: the eased state (to keep it for one frame when the filter is switched on: see shouldArm). */
  motionState() {
    return [this.look, this.vel, this.ampB, this.ampBV, this.ampD, this.ampDV, this.ampL, this.ampLV, this.ampC, this.ampCV, this.breath];
  }

  setMotionState(s) {
    [this.look, this.vel, this.ampB, this.ampBV, this.ampD, this.ampDV, this.ampL, this.ampLV, this.ampC, this.ampCV, this.breath] = s;
  }

  /** One eased step. @returns {boolean} still moving (look, or an extra's amount) */
  step(dt, fx = tokenFx()) {
    if (this.status !== "ready" || this.destroyed) return false;
    const t = this.token;
    if (!t || t.destroyed) return false;
    counters.stepped++;
    const wasOn = !!this.filter?.enabled;
    const before = wasOn ? null : this.motionState();
    this.arming = false;
    const ampsSettled = this.stepAmps(dt, fx);
    if (this.drive !== "pointer") {
      this.settled = ampsSettled;
    } else {
      let target = pointer ? pointerLook(pointer, t.center, Math.max(t.w || 0, t.h || 0)) : { x: 0, y: 0 };
      if (this.breath !== ZERO) target = withBreath(target, this.breath);
      this.target = target;
      const r = stepLook(this.look, this.vel, target, dt);
      this.look = r.look; this.vel = r.vel;
      this.settled = r.settled && ampsSettled;
    }
    this.sync();
    // W6-X: a disabled filter turns on one frame early, still showing the rest state; the motion starts next frame
    if (before && shouldArm(wasOn, this.filter?.enabled)) {
      this.setMotionState(before);
      this.settled = false;
      this.arming = true;             // sync() keeps it on until the next step (a pan's sync must not undo the arm)
      counters.armed++;
    }
    return !this.settled;
  }

  /** W6-U (perf d): pointer drive, does this view need a step this frame? */
  wantsStep(fx) {
    const t = this.token;
    if (this.status !== "ready" || !t || t.destroyed) return false;
    const ampWork = this.ampB + this.ampD + Math.abs(this.ampL - (fx.light ? 1 : 0));
    return needsStep({
      settled: this.settled, atRest: lookIsRest(this.look) && lookIsRest(this.vel), animated: this.animated, amp: ampWork,
      pointer, center: t.center, size: Math.max(t.w || 0, t.h || 0)
    });
  }

  destroy() {
    this.destroyed = true;
    this.unbindMesh();
    if (this.filter) {
      this.filter.view = null;
      try { this.filter.destroy(); } catch { /* gone */ }
      this.filter = null;
    }
    this.releaseEntry();
  }

  report() {
    return {
      token: this.token?.document?.uuid, image: this.src, depth: this.info.depth, framed: !!this.frame, frame: this.frame?.frame ?? "", shape: this.shape ?? "", rev: this.info.rev ?? null, status: this.status, error: this.error,
      enabled: !!this.filter?.enabled, onMesh: !!this.mesh?.filters?.includes?.(this.filter), look: { ...this.effLook() }, camLook: { ...this.camLook() }, animated: this.animated,
      amp: { breath: this.ampB, dust: this.ampD, light: this.ampL, camera: this.ampC }, camSel: this.camSel, settled: this.settled, onScreen: this.onScreen,
      depthOk: !!this.filter?.uniforms?.uDepth?.baseTexture && !this.entry?.dead,
      drive: this.drive, strength: this.strength, applied: this.applied,
      lean: { ...this.lean, followsMap: !!this.lean && this.followsMap(), tilt: this.mapTilt() }
    };
  }
}

// ------------------------------------------------------------------ attach / detach

function detach(token) {
  const v = views.get(token);
  if (!v) return;
  v.destroy();
  views.delete(token);
  counters.detached++;
}

function detachAll({ dropDepth = false } = {}) {
  for (const t of [...views.keys()]) detach(t);
  pickDue = false;
  stopLoop();
  if (dropDepth) destroyAllDepth();
}

/** Create / keep / drop the view of one token. */
async function attach(token) {
  if (!token) return;
  const n = (attachSeq.get(token) ?? 0) + 1;
  attachSeq.set(token, n);
  if (whyNot(token)) { detach(token); return; }
  const src = token.document.texture.src;
  // Tokenizer frame: the map belongs to the unframed picture the framed file was made from
  const fr = tokenFrame(token.document);
  const info = await depthIndex.lookup(depthImage(fr, src));
  if (attachSeq.get(token) !== n || token.destroyed) return;
  if (!info || whyNot(token)) { detach(token); return; }
  let v = views.get(token);
  // W6-U: a new revision of the map (task D's `rev`) = a new texture
  if (v && (v.src !== src || v.key !== depthKey(info) || v.frameSig !== frameSig(fr) || v.status === "error")) { detach(token); v = null; }
  if (v) { v.drive = drive(); v.strength = strength(); v.bindMesh(); v.cameraRefresh(); v.sync(); return; }
  v = new TokenView(token, info, fr);
  views.set(token, v);
  counters.attached++;
  await v.load();
}

let scanTimer = 0;
/** Re-check every token of the viewed scene (index changed, a switch changed, scene ready). */
export function refreshTokens() {
  clearTimeout(scanTimer);
  scanTimer = setTimeout(() => {
    if (!canvas?.ready) return;
    if (!tokenParallaxActive()) { detachAll(); return; }
    for (const t of [...views.keys()]) if (t.destroyed || !canvas.tokens?.placeables?.includes(t)) detach(t);
    for (const t of canvas.tokens?.placeables ?? []) attach(t).catch((e) => console.warn(`${MODULE_ID} | token parallax`, e));
    kick();
  }, 60);
}

// ------------------------------------------------------------------ frame loop + guard

function maxGapMs() {
  const fps = Number(canvas?.app?.ticker?.maxFPS) || 0;
  return Math.max(55, fps > 0 ? 1600 / fps : 0);
}

function ensureGuard() {
  if (!guard) guard = createFrameGuard({ maxGapMs: maxGapMs(), maxDrawMs: Infinity });
  return guard;
}

const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const meanCpu = () => (cpuHist.length ? cpuHist.reduce((s, x) => s + x, 0) / cpuHist.length : 0);

/**
 * W6-U (perf e): decide from the module's OWN cost. The page-gap guard only raises the question; an invisible A/B
 * probe (our passes doubled in alternating 8-frame blocks) answers it. Unrelated slow frames = "notUs" (the guard
 * resets and waits 15 s before asking again). Last resort: our CPU time in the applies alone > 8 ms per frame.
 * @returns {boolean} switched off
 */
function guardFrame(gap, now) {
  cpuHist.push(frameCpu);
  if (cpuHist.length > 90) cpuHist.shift();
  if (probe) {
    const f = probeFrame(probe.i);
    if (f.use && gap > 0 && gap <= 250) (probe.cur ? probe.b : probe.a).push(gap);
    probe.i++;
    const next = probeFrame(probe.i);
    if (next.done) {
      const v = guardVerdict({ base: median(probe.a), probe: median(probe.b), ownCpuMs: meanCpu() });
      lastVerdict = { verdict: v, base: median(probe.a), probe: median(probe.b), ownCpuMs: meanCpu(), at: Date.now() };
      probe = null; probeDouble = false;
      if (v === "slow") { tooSlow(); return true; }
      guard?.reset();
      probeUntil = now + 15_000;
      return false;
    }
    probe.cur = next.double;
    probeDouble = next.double;
    return false;
  }
  if (cpuHist.length >= 30 && guardVerdict({ ownCpuMs: meanCpu() }) === "slow") {
    lastVerdict = { verdict: "slow", hard: true, ownCpuMs: meanCpu(), at: Date.now() };
    tooSlow();
    return true;
  }
  if (gap > 0 && ensureGuard().push(gap, 0) === "bad" && now >= probeUntil) {
    probe = { i: 0, a: [], b: [], cur: false };
    probeDouble = false;
  }
  return false;
}

/**
 * W6-P: which tokens may animate at rest (breathing / dust): in view and visible, nearest the pointer (else the screen
 * centre), at most MAX_ANIMATED_TOKENS. The others keep the pre-W6-P behaviour (flat unless the pointer is near).
 * W6-U: a token leaving the set fades its breathing / dust out (and one joining fades in) instead of switching.
 */
function repick() {
  const fx = tokenFx();
  const camera = drive() === "camera";
  pickDue = false;
  const W = globalThis.innerWidth || 1, H = globalThis.innerHeight || 1;
  const items = [];
  if ((fx.animates || camera) && canvas?.ready) {
    const zoom = canvas.stage?.scale?.x || 1;
    for (const v of views.values()) {
      const t = v.token;
      if (v.status !== "ready" || !t || t.destroyed) continue;
      // W6-X: the stage transform of the next render (a pan since the last render already counts)
      const c = stageClient(t.center);
      if (!c) continue;
      const r = (Math.max(t.w || 0, t.h || 0) / 2) * zoom;
      const shown = t.visible !== false;
      items.push({ key: v, x: c.x, y: c.y, r, inView: shown && inView(c.x, c.y, r, W, H), onScreen: shown && v.onScreen, selected: v.camSel });
    }
  }
  const center = { x: W / 2, y: H / 2 };
  // W6-X: camera drive: at most MAX_CAMERA_TOKENS carry the tilt (nearest the centre, hysteresis); the same set
  // breathes / gathers dust, so a camera scene never has more than the cap of filters on. Pointer drive as before.
  const camSet = camera ? pickCamera(items, { center, cap: MAX_CAMERA_TOKENS }) : new Set();
  const pick = camera ? (fx.animates ? camSet : new Set())
    : pickAnimated(items, { pointer: pointerClient, center, cap: MAX_ANIMATED_TOKENS });
  for (const v of views.values()) {
    const a = pick.has(v), c = camSet.has(v);
    if (a !== v.animated) { v.animated = a; v.settled = false; }
    if (c !== v.camSel) { v.camSel = c; v.settled = false; }
    v.sync();
  }
}

/** Ticker callback: eases looks and amounts and feeds the frame guard while the effect moves. */
function tick() {
  const ticker = canvas?.app?.ticker;
  const now = performance.now();
  const gap = lastTickT ? now - lastTickT : 0;
  lastTickT = now;
  const dt = Math.min(0.1, Math.max(0, (ticker?.deltaMS ?? 16) / 1000));
  counters.frames++;
  const fx = tokenFx();
  if (fx.breath) lastBreathS = fx.breathStrength;
  if (fx.dust) lastDustS = fx.dustStrength;
  // W6-U: continuous clock for breathing / dust (the 30 fps clock made the motion visibly stepped)
  fxTimeMs = now;
  if (panStale) {
    panStale = false;
    rereadAfterPan();
  }
  const camera = drive() === "camera";
  if ((fx.animates || (camera && pickDue)) && now - lastPickT >= PICK_MS) { lastPickT = now; repick(); }
  let moving = false, enabled = 0, extras = false;
  for (const v of views.values()) {
    const go = v.drive === "pointer" ? v.wantsStep(fx) : (!v.settled || (fx.animates && (v.animated || v.ampB > 0 || v.ampD > 0)));
    if (go) moving = v.step(dt, fx) || moving;
    if (v.filter?.enabled) enabled++;
    if (v.ampB > 0 || v.ampD > 0) extras = true;
  }
  const panning = now < panUntil;
  const animating = (fx.animates && animatedNow() > 0) || extras;
  // the guard only listens while the effect moves on screen (frames of a still scene say nothing about us)
  // B4: no guard samples while a local GPU step (cutout / depth model) holds the page: its frame time is not ours
  if ((moving || panning || animating) && enabled > 0 && !gpuHeld() && guardFrame(gap, now)) return;
  frameCpu = 0;
  // W6-X: camera drive keeps the loop until a pending re-pick ran (pan / resize / a token moved)
  if (!moving && !panning && !animating && !(camera && pickDue)) stopLoop();
}

/** W6-U: after a pan / zoom (fresh worldTransform): the pointer under the unmoved mouse, camera on-screen boxes. */
function rereadAfterPan() {
  if (pointerClient) {
    try { pointer = canvas.canvasCoordinatesFromClient(pointerClient); } catch { /* torn down */ }
  }
  for (const v of views.values()) if (v.drive === "camera") { v.cameraRefresh(); v.sync(); pickDue = true; }
}

/** W6-U: the view moved without a pointer event (wheel zoom, keys, animatePan, pings): re-read the pointer, camera boxes. */
function onPan() {
  if (!views.size) return;
  // the stage's worldTransform is only updated by the next render: re-read in the tick (it runs after the render)
  panStale = true;
  // W6-X: camera boxes at once from the fresh stage transform (a token leaving the screen drops its amounts before
  // the render that no longer shows it; one coming in starts from zero)
  for (const v of views.values()) if (v.drive === "camera") { v.cameraRefresh(); v.sync(); pickDue = true; }
  if (tokenFx().animates) lastPickT = 0;   // W6-P: tokens panned into view may start animating
  if ([...views.values()].some((v) => v.drive === "camera" && v.filter?.enabled)) panUntil = performance.now() + 500;
  kick();
}

function kick() {
  if (loopOn || !views.size || !canvas?.app?.ticker) return;
  if (document.hidden) return;
  loopOn = true;
  lastTickT = 0;
  frameCpu = 0;
  canvas.app.ticker.add(tick, null, PIXI.UPDATE_PRIORITY?.LOW ?? -25);
}

function stopLoop() {
  if (!loopOn) return;
  loopOn = false;
  lastTickT = 0;
  probe = null; probeDouble = false;
  try { canvas?.app?.ticker?.remove(tick); } catch { /* torn down */ }
}

function tooSlow() {
  disabled = "slow";
  probe = null; probeDouble = false;
  console.warn(`${MODULE_ID} | token parallax turned off on this page: the effect itself is too slow`, guard?.state(), lastVerdict);
  detachAll();
  if (!notified) { notified = true; ui.notifications?.info(game.i18n.localize("AIIMG.TokenParallax.Slow")); }
}

// ------------------------------------------------------------------ the map's parallax (cut-out tokens lean like the map)

/**
 * 2026-12-09: listen to moinens-map-parallax's frames (soft link: api.surface.onFrame, called before each render while the map
 * leans, null once when it stops). Tokens leaning like the map (token-core followsMap) switch their filter on while it leans and
 * go back to their own drive when it stops. Nothing happens without the module (or with an older one without tokenTilt).
 */
function linkMap() {
  if (mapUnsub) return;
  const api = mapApi(), s = api?.surface;
  if (typeof api?.tokenTilt !== "function" || typeof s?.onFrame !== "function") return;
  mapUnsub = s.onFrame((surface) => {
    const on = !!surface;
    if (on === mapLive) return;
    mapLive = on;
    for (const v of views.values()) if (v.followsMap()) { v.settled = false; v.sync(); }
    kick();
  });
}

// ------------------------------------------------------------------ input

function onPointerMove(ev) {
  if (!views.size || !canvas?.ready) return;
  const board = canvas.app?.view;
  if (board && ev.target !== board) { pointerClient = null; if (pointer) { pointer = null; kick(); } return; }
  try { pointer = canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY }); } catch { pointer = null; }
  pointerClient = pointer ? { x: ev.clientX, y: ev.clientY } : null;
  if ([...views.values()].some((v) => v.drive === "pointer")) kick();
}

function onPointerOut(ev) {
  if (ev.relatedTarget) return;   // still inside the page
  if (!pointer) return;
  pointer = null;
  pointerClient = null;
  kick();
}

// ------------------------------------------------------------------ registration

const flagChanged = (changes, flag = FLAG) => foundry.utils.hasProperty(changes, `flags.${MODULE_ID}.${flag}`)
  || foundry.utils.hasProperty(changes, `flags.${MODULE_ID}.-=${flag}`) || foundry.utils.hasProperty(changes, `flags.-=${MODULE_ID}`);

let registered = false;
export function registerTokenParallax() {
  if (registered) return;
  registered = true;
  // B4: after a local GPU step the guard starts fresh (its frames were the model's, not ours)
  Hooks.on("moinensAiGen.gpuHold", (held) => { if (!held) { guard?.reset(); cpuHist.length = 0; } });
  // thick tokens (token-coin.mjs): the coin side follows this module's camera look of a token with a depth view (hover
  // split: the camera only, never the mouse / breathing)
  registerTokenCoins({ look: (t) => { const v = views.get(t); return v?.status === "ready" && v.filter ? v.camLook() : null; } });
  Hooks.on("canvasReady", () => { linkMap(); refreshTokens(); });
  Hooks.once("ready", () => linkMap());
  Hooks.on("canvasTearDown", () => { detachAll({ dropDepth: true }); pointer = null; });
  Hooks.on("drawToken", (token) => { if (canvas?.ready) attach(token).catch((e) => console.warn(`${MODULE_ID} | token parallax`, e)); });
  Hooks.on("destroyToken", (token) => detach(token));
  Hooks.on("refreshToken", (token) => {
    const v = views.get(token);
    if (!v) return;
    // bugfix: a failed map (status "error", mesh unbound) is not rebuilt on every refresh (fetch + decode storm while the token
    // moves); only a new image or a switch-off acts here. drawToken, canvasReady and an index change still retry it.
    if (v.status === "error") { if (token.document?.texture?.src !== v.src || whyNot(token)) attach(token).catch(() => {}); return; }
    if (token.document?.texture?.src !== v.src || token.mesh !== v.mesh || whyNot(token)) { attach(token).catch(() => {}); return; }
    if (v.filter && !v.mesh?.filters?.includes(v.filter)) v.bindMesh();
    if (v.drive === "camera") { v.cameraRefresh(); v.sync(); pickDue = true; kick(); }   // W6-U: moved into / out of the screen (W6-X: re-pick the capped set)
    if (v.drive === "pointer" && pointer) kick();
  });
  Hooks.on("updateToken", (doc, changes, _options, userId) => {
    // W6-U: a GM's own change of the mode keeps the scene's GM list in step (other users' changes never add to it)
    if (flagChanged(changes) && userId === game.user?.id) mirrorGmOn(doc, tokenMode(doc)).catch(() => {});
    if (doc.parent !== canvas?.scene) return;
    if (flagChanged(changes) || flagChanged(changes, FRAME_FLAG) || foundry.utils.hasProperty(changes, "texture.src") || foundry.utils.hasProperty(changes, "ring")) {
      if (doc.object) attach(doc.object).catch(() => {});
    }
    // 2026-12-09: the token's lean (like the map / own drive, height) is read again; no new map needed
    if (flagChanged(changes, LEAN_FLAG) || flagChanged(changes, LEAN_HEIGHT_FLAG)) {
      const v = doc.object ? views.get(doc.object) : null;
      if (v) { v.readLean(); v.settled = false; v.sync(); kick(); }
    }
  });
  // W6-U: a token a GM places with "on" (e.g. from a prototype) is confirmed by that GM
  Hooks.on("createToken", (doc, _options, userId) => {
    if (userId === game.user?.id && tokenMode(doc) === "on") mirrorGmOn(doc, "on").catch(() => {});
  });
  Hooks.on("updateScene", (scene, changes) => {
    if (flagChanged(changes, FLAG_GM_ON)) reconcileGmOn(scene);
    if (scene === canvas?.scene && (flagChanged(changes) || flagChanged(changes, FLAG_GM_ON))) refreshTokens();
  });
  Hooks.on("canvasPan", () => onPan());
  try { forms.addSceneTab(); } catch (e) { console.warn(`${MODULE_ID} | token parallax: scene tab`, e); }
  Hooks.on("renderSceneConfig", forms.sceneConfigField);
  Hooks.on("closeSceneConfig", (app) => forms.setScenePreview(app?.document, null));
  Hooks.on("renderTokenConfig", forms.tokenConfigField);
  Hooks.on("renderPrototypeTokenConfig", forms.prototypeConfigField);
  depthIndex.onChange(() => refreshTokens());
  try { globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.addEventListener?.("change", () => { fxCache = null; refreshTokens(); }); } catch { /* old engine */ }
  globalThis.addEventListener?.("pointermove", onPointerMove, { passive: true });
  globalThis.document?.addEventListener?.("pointerout", onPointerOut, { passive: true });
  globalThis.document?.addEventListener?.("visibilitychange", () => { if (!document.hidden) kick(); });
  globalThis.addEventListener?.("resize", () => onPan(), { passive: true });
}

/** World settings (init, from settings.mjs). */
export function registerTokenSettings() {
  const onChange = () => {
    driveCache = null;
    if (worldOn() && disabled === "slow") { disabled = ""; guard = null; }
    for (const v of views.values()) {
      v.drive = drive(); v.strength = strength(); v.settled = false;
      if (v.drive !== "camera") { v.camSel = false; v.ampC = v.ampCV = 0; }
      v.cameraRefresh(); v.sync();
    }
    pickDue = true; lastPickT = 0;   // W6-X: camera set picked again
    refreshTokens();
  };
  game.settings.register(MODULE_ID, SETTING, {
    name: "AIIMG.TokenParallax.Setting.Name",
    hint: "AIIMG.TokenParallax.Setting.Hint",
    scope: "world", config: true, restricted: true,
    type: new foundry.data.fields.BooleanField({ initial: true }),
    onChange
  });
  game.settings.register(MODULE_ID, DRIVE_SETTING, {
    name: "AIIMG.TokenParallax.Drive.Name",
    hint: "AIIMG.TokenParallax.Drive.Hint",
    scope: "world", config: true, restricted: true,
    type: new foundry.data.fields.StringField({
      initial: "pointer", required: true, blank: false,
      choices: { pointer: "AIIMG.TokenParallax.Drive.Pointer", camera: "AIIMG.TokenParallax.Drive.Camera" }
    }),
    onChange
  });
  const [min, max, step] = STRENGTH_RANGE;
  game.settings.register(MODULE_ID, STRENGTH_SETTING, {
    name: "AIIMG.TokenParallax.Strength.Name",
    hint: "AIIMG.TokenParallax.Strength.Hint",
    scope: "world", config: true, restricted: true,
    type: new foundry.data.fields.NumberField({ initial: STRENGTH_DEFAULT, min, max, step, nullable: false }),
    onChange
  });
  registerFrameSetting();   // Tokenizer frame for generated tokens (parallax/token-frame.mjs)
  registerCoinSettings();   // thick tokens ("żetony", parallax/token-coin.mjs)
  // W6-P extras for tokens (W6-Q: world scope, set by the GM; + the per-device opt-out), next to the token parallax settings
  registerFxSettings("token", () => {
    fxCache = null;
    lastPickT = 0;
    // W6-U: no hard switch: the views' amounts fade to the new settings in the loop
    if (!tokenFx().animates) for (const v of views.values()) v.animated = false;
    for (const v of views.values()) { v.settled = false; v.sync(); }
    pickDue = true;
    kick();
  });
}

/** For macros / checks: `api.parallax.tokens`. */
export const tokenApi = {
  status: () => ({
    active: tokenParallaxActive(), setting: worldOn(), scene: sceneOn(), drive: drive(), strength: strength(), disabled, mapLive, mapLinked: !!mapUnsub,
    reducedMotion: reducedMotion(), loop: loopOn, pointer: pointer ? { ...pointer } : null, guard: guard?.state() ?? null,
    fx: { ...tokenFx() }, animated: animatedNow(), maxAnimated: MAX_ANIMATED_TOKENS,
    cameraSelected: cameraNow(), maxCamera: MAX_CAMERA_TOKENS, enabled: countViews((v) => !!v.filter?.enabled),
    depthTextures: depth.entries().map((e) => ({ key: e.key, refs: e.refs, ready: !!e.value, alive: !!e.value?.tex?.baseTexture, releasing: !!e.timer })),
    guardProbe: probe ? { i: probe.i, a: probe.a.length, b: probe.b.length } : null, lastVerdict, probeUntil, ownCpuMs: meanCpu(),
    worker: depth.workerState(),
    counters: { ...counters },
    views: [...views.values()].map((v) => v.report())
  }),
  refresh: () => refreshTokens(),
  /** Turn the feature back on after the slow-frame guard switched it off (this page). */
  resume: () => { if (disabled === "slow") disabled = ""; guard = null; probe = null; probeDouble = false; probeUntil = 0; cpuHist.length = 0; refreshTokens(); },
  /** Checks: put the pointer at a canvas point (null = off the board) and run the easing, as a real move would. */
  setPointer: (p) => { pointer = p ? { x: Number(p.x) || 0, y: Number(p.y) || 0 } : null; kick(); return !!pointer; },
  /** Checks in a throttled tab: step the easing `n` times by `dt` seconds without the ticker. */
  stepNow: (n = 1, dt = 0.05) => {
    let moving = false;
    const fx = tokenFx();
    for (let i = 0; i < n; i++) {
      moving = false;
      fxTimeMs += dt * 1000;
      if (fx.animates || drive() === "camera") repick();
      for (const v of views.values()) if (v.drive === "pointer" ? v.wantsStep(fx) : (!v.settled || (fx.animates && (v.animated || v.ampB > 0 || v.ampD > 0)))) moving = v.step(dt, fx) || moving;
    }
    return { moving, enabled: countViews((v) => !!v.filter?.enabled), animated: animatedNow(), camera: cameraNow() };
  },
  /** W6-P checks: re-pick the tokens allowed to animate at rest now; optional pointer in client px. */
  pick: (client) => { if (client !== undefined) pointerClient = client ? { x: Number(client.x) || 0, y: Number(client.y) || 0 } : null; repick(); return animatedNow(); },
  /** Why a token does / does not carry the filter ("" = it may). */
  whyNot: (token) => whyNot(token),
  /** Thick tokens: status(), setHold(on), setOverride(v), resetStats() (parallax/token-coin.mjs). */
  coins: coinApi,
  /** W6-U checks: simulated GPU cost per filter pass in ms (guard test), delay of every depth load in ms (F2 repro). */
  _test: ({ costMs, loadDelayMs } = {}) => {
    if (costMs !== undefined) testCostMs = Math.max(0, Number(costMs) || 0);
    if (loadDelayMs !== undefined) testLoadDelayMs = Math.max(0, Number(loadDelayMs) || 0);
    return { costMs: testCostMs, loadDelayMs: testLoadDelayMs };
  }
};
