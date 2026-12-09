// Thick tokens ("żetony"): the Foundry side. The rules, the geometry and the GLSL are in token-coin-core.mjs.
//
// - One CoinLayer (a plain PIXI.Container) per token elevation in the primary group, sorted just BELOW the tokens of that
//   elevation (same elevation and sort layer, lowest sort): every coin side and shadow of that level is drawn first, then the
//   tokens on top. Adjacent tokens: the nearer token's top face covers the farther token's side, as on a real table.
// - The layer draws its coins through our own small batch renderer (CoinBatch, a PIXI 7 BatchRenderer with an extra
//   per-vertex block): one draw per COIN_TEXTURES distinct token images, no filter, no render texture. The token mesh,
//   its filters (ai-gen depth tilt, Tokenizer frame), its void pass and hit areas are untouched.
// - Everything is read during the render from the token mesh's world matrix (map-parallax's rigid shift, moinen-maps'
//   lift, rotation, mirror and texture scale included).
// - The camera vector: moinens-map-parallax `api.tokenLean(token)` when that module runs (soft link, either may be off),
//   else ai-gen's own camera look of that token (token-parallax `lookFor`: camera drive only; the mouse and the breathing move
//   the picture inside, never the walls: the hover split, token-core cameraOnlyLook), else rest.
// - The program is linked in the background (KHR_parallel_shader_compile) before the first coin draws; coins then fade in.
// - Settings: world `tokenThickness` (off / thin / medium / thick, default medium), client `tokenThicknessOff`; the side's
//   colour and shape (2026-12-02): world `tokenCoinColor` (default primary), `tokenCoinHex`, `tokenCoinShape` (default rim);
//   each token may override them with its own flags (COIN_FLAGS, keyed: one flag path each, written by the Token Config form).
// - The picture's colours (the edge band's primary / average, the whole picture's average) are read once per base texture
//   (a SAMPLE_PX copy on a 2D canvas) and cached; never per frame.
// - Skipped: dynamic token ring (the silhouette is not the texture's), invisible tokens (Foundry's invisibility filter),
//   hidden / not rendered meshes, tokens smaller than MIN_T_PX of thickness on screen, quads off screen.
import { MODULE_ID } from "../constants.mjs";
import { settingGet } from "../sync/settings.mjs";
import { warmProgram } from "./gl-warm.mjs";
import {
  COIN_TEXTURES, THICKNESS, THICKNESS_DEFAULT, EXTRA_FLOATS, VERTEX_FLOATS, COIN_VS, coinFragment, coinGeometry, quadOnScreen,
  thicknessOf, fadeIn, cameraVector, SIDE_COLORS, SIDE_COLOR_DEFAULT, SIDE_HEX_DEFAULT, SIDE_SHAPES, SIDE_SHAPE_DEFAULT,
  COIN_FLAGS, SAMPLE_PX, resolveSide, sideRgb, pictureColors, sideColorOf, sideShapeOf, coinThickness
} from "./token-coin-core.mjs";

export const COIN_SETTING = "tokenThickness";
export const COIN_OFF_SETTING = "tokenThicknessOff";
export const COIN_COLOR_SETTING = "tokenCoinColor";
export const COIN_HEX_SETTING = "tokenCoinHex";
export const COIN_SHAPE_SETTING = "tokenCoinShape";
const MAP_ID = "moinens-map-parallax";
const SORT_BELOW = -1e15;
const IDX = new Uint16Array([0, 1, 2, 0, 2, 3]);

let lookFor = () => null;       // token-parallax: ai-gen's eased look of a token with a depth view (screen space) or null
let share = 0;                  // thickness share now (0 = off on this client)
let plugin = null;              // CoinBatch on canvas.app.renderer
let pluginRenderer = null;
let ready = false;              // program linked
let warming = null;
let readyT = 0;
let hold = false;               // checks: draw nothing (A/B of the cost)
let override = null;           // checks: force the camera vector {x, y}
let legacyLift = false;        // checks: the pre-2026-12-03 swing (T · unit lean) for before/after clips
let raise = true;              // checks: false = map-parallax is not told the coin's thickness (its picture at the foot, before 2026-12-04)
const layers = new Map();       // elevation -> CoinLayer
const elements = new WeakMap(); // token -> batch element (reused)
let world = { color: SIDE_COLOR_DEFAULT, hex: SIDE_HEX_DEFAULT, shape: SIDE_SHAPE_DEFAULT };   // the side's world settings now
const colorCache = new WeakMap();  // base texture -> pictureColors(...) | null (cannot be read)
const counters = { frames: 0, coins: 0, skipped: 0, layersMade: 0, linkMs: 0, linked: false, parallelLink: false, colorFail: 0 };
let lastCoins = 0, cpuSum = 0, cpuN = 0, lastCpu = 0;

const get = (k, d) => settingGet(k, d);
const readWorld = () => ({
  color: sideColorOf(get(COIN_COLOR_SETTING, SIDE_COLOR_DEFAULT)), hex: String(get(COIN_HEX_SETTING, SIDE_HEX_DEFAULT) ?? SIDE_HEX_DEFAULT),
  shape: sideShapeOf(get(COIN_SHAPE_SETTING, SIDE_SHAPE_DEFAULT))
});
const readShare = () => (get(COIN_OFF_SETTING, false) === true ? 0 : thicknessOf(get(COIN_SETTING, THICKNESS_DEFAULT)));

/** Map-parallax's api when it is active and new enough to give the lean, else null (checked per frame: cheap). Also the
 *  cut-out tokens' map lean (token-parallax.mjs, api.tokenTilt). */
export function mapApi() {
  const m = game.modules?.get?.(MAP_ID);
  return m?.active && typeof m.api?.tokenLean === "function" ? m.api : null;
}

/**
 * The side's swing under map-parallax's camera, as the map draws it (bug 2026-12-03, "rim tańczy"): lift(T) = the screen shift
 * of the coin's top face over its bottom face for a coin T screen px thick standing where `token` stands = api.surface's shift
 * one thickness above the coin's foot minus the shift at the foot (the formula the tokens and the map use; thickness in grid squares
 * through surface.liftHeight). The foot: surface.tokenFoot (map-parallax 2026-12-04: it draws the picture one coin thickness above
 * it, coinApi.liftSquares, so the top face sits where a real coin's would), else the token's height (older map-parallax: the
 * picture at the foot). null = no surface API / not drawn now (the unit lean is used as before).
 */
function mapLift(api, token) {
  const s = api.surface;
  if (typeof s?.shiftAt !== "function" || typeof s.liftHeight !== "function" || !s.active?.()) return null;
  const c = token.document?.getCenterPoint?.(), h = s.tokenFoot?.(token) ?? s.tokenHeight?.(token) ?? s.ground?.();
  if (!c || !Number.isFinite(h)) return null;
  const zoom = canvas.stage?.scale?.x || 1, grid = canvas.dimensions?.size || 100;
  return (T) => {
    try {
      const a = s.shiftAt(c.x, c.y, h + s.liftHeight(T / zoom / grid)), b = s.shiftAt(c.x, c.y, h);
      return { x: (a.x - b.x) * zoom, y: (a.y - b.y) * zoom };
    } catch { return { x: 0, y: 0 }; }
  };
}

// ------------------------------------------------------------------ batch renderer

let Classes = null;
function classes() {
  if (Classes) return Classes;
  const F = PIXI.TYPES.FLOAT;
  class CoinGeometry extends PIXI.Geometry {
    constructor(_static = false) {
      super();
      this._buffer = new PIXI.Buffer(null, _static, false);
      this._indexBuffer = new PIXI.Buffer(null, _static, true);
      this.addAttribute("aVertexPosition", this._buffer, 2, false, F)
        .addAttribute("aTextureCoord", this._buffer, 2, false, F)
        .addAttribute("aTextureId", this._buffer, 1, true, F)
        .addAttribute("aEdge", this._buffer, 2, false, F)
        .addAttribute("aShadow", this._buffer, 2, false, F)
        .addAttribute("aRad", this._buffer, 2, false, F)
        .addAttribute("aFrame", this._buffer, 4, false, F)
        .addAttribute("aMisc", this._buffer, 4, false, F)
        .addAttribute("aSide", this._buffer, 4, false, F)
        .addAttribute("aIns", this._buffer, 2, false, F)
        .addIndex(this._indexBuffer);
    }
  }
  class CoinGenerator extends PIXI.BatchShaderGenerator {
    generateShader(maxTextures) {
      const n = Math.max(1, Math.min(COIN_TEXTURES, maxTextures));
      if (!this.programCache[n]) {
        this.defaultGroupCache[n] = PIXI.UniformGroup.from({ uSamplers: Int32Array.from({ length: n }, (_, i) => i) }, true);
        this.programCache[n] = new PIXI.Program(COIN_VS, coinFragment(n), "aiimg-coin");
      }
      return new PIXI.Shader(this.programCache[n], {
        tint: new Float32Array([1, 1, 1, 1]), translationMatrix: new PIXI.Matrix(), default: this.defaultGroupCache[n]
      });
    }
  }
  class CoinBatch extends PIXI.BatchRenderer {
    constructor(renderer) {
      super(renderer);
      this.geometryClass = CoinGeometry;
      this.vertexSize = VERTEX_FLOATS;
    }
    setShaderGenerator() { this.shaderGenerator = new CoinGenerator(COIN_VS, "%count%%forloop%"); }
    contextChange() {
      super.contextChange();
      // the program has one coin function per texture unit: at most COIN_TEXTURES units per draw
      this.maxTextures = Math.max(1, Math.min(this.maxTextures, COIN_TEXTURES));
      this._shader = this.shaderGenerator.generateShader(this.maxTextures);
      this.initFlushBuffers();
    }
    packInterleavedGeometry(el, ab, ib, aIndex, iIndex) {
      const f = ab.float32View, pv = aIndex / this.vertexSize, tid = el._texture.baseTexture._batchLocation;
      const v = el.vertexData, uv = el.uvs, x = el.extra;
      for (let i = 0; i < 8; i += 2) {
        f[aIndex++] = v[i]; f[aIndex++] = v[i + 1]; f[aIndex++] = uv[i]; f[aIndex++] = uv[i + 1]; f[aIndex++] = tid;
        for (let k = 0; k < EXTRA_FLOATS; k++) f[aIndex++] = x[k];
      }
      for (let i = 0; i < 6; i++) ib[iIndex++] = pv + IDX[i];
    }
  }
  Classes = { CoinBatch };
  return Classes;
}

/** Link the program in the background (gl-warm.mjs, the shared moinen-glwarm), PIXI adopts it once the GPU has caught up (no second compile). */
async function warm(renderer, p) {
  const t0 = performance.now();
  const live = () => plugin && pluginRenderer === renderer && !renderer.destroyed;
  counters.parallelLink = !!renderer.gl?.getExtension?.("KHR_parallel_shader_compile") && !p.glPrograms?.[renderer.CONTEXT_UID];
  const st = await warmProgram(renderer, p, live, { label: `${MODULE_ID} | thick tokens`, noExt: "compile" });
  if (st === "failed") throw new Error("link");
  if (st === "gone") return false;
  counters.linkMs = performance.now() - t0;
  counters.linked = true;
  return true;
}

function ensurePlugin() {
  const r = canvas?.app?.renderer;
  if (!r) return false;
  if (plugin && pluginRenderer === r) return ready;
  dropPlugin();
  try {
    plugin = new (classes().CoinBatch)(r);
    pluginRenderer = r;
    plugin.contextChange();
  } catch (e) {
    console.warn(`${MODULE_ID} | thick tokens: batch renderer`, e);
    dropPlugin();
    share = 0;
    return false;
  }
  const mine = plugin;
  warming = warm(r, plugin._shader.program)
    .then((ok) => { if (ok && plugin === mine) { ready = true; readyT = performance.now(); } })
    .catch(() => { if (plugin === mine) { dropPlugin(); share = 0; } })
    .finally(() => { warming = null; });
  return false;
}

function dropPlugin() {
  const p = plugin, r = pluginRenderer;
  plugin = null; pluginRenderer = null; ready = false;
  if (!p) return;
  try { r?.runners?.contextChange?.remove?.(p); } catch { /* gone */ }
  try { if (r?.batch?.currentRenderer === p) r.batch.setObjectRenderer(r.batch.emptyRenderer); } catch { /* gone */ }
  try { p.destroy(); } catch { /* gone */ }
}

// ------------------------------------------------------------------ layers

let LayerClass = null;
function layerClass() {
  if (LayerClass) return LayerClass;
  LayerClass = class CoinLayer extends PIXI.Container {
    constructor(elevation) {
      super();
      this.elevation = elevation;
      this.sortLayer = foundry.canvas.groups.PrimaryCanvasGroup.SORT_LAYERS.TOKENS;
      this.sort = SORT_BELOW;
      this.eventMode = "none";
      this.interactiveChildren = false;
      this.tokens = [];
      this.name = `aiimg-coins-${elevation}`;
    }
    render(renderer) {
      if (!this.visible || !this.tokens.length || !ready || hold || !plugin) return;
      drawLayer(this, renderer);
    }
  };
  return LayerClass;
}

function clearLayers() {
  for (const l of layers.values()) {
    try { l.parent?.removeChild(l); l.destroy({ children: true }); } catch { /* gone */ }
  }
  layers.clear();
}

/** Tokens on this canvas plus the drag / movement preview clones. */
function tokenList() {
  const L = canvas.tokens, out = L?.placeables ? [...L.placeables] : [];
  for (const c of L?.preview?.children ?? []) if (c?.document && c.mesh && !out.includes(c)) out.push(c);
  return out;
}

function invisible(mesh) {
  const fs = mesh.filters;
  if (!fs?.length) return false;
  for (const f of fs) if (f?.enabled !== false && f?.constructor?.name === "InvisibilityFilter") return true;
  return false;
}

/** A token mesh that gets no coin now (hidden, not rendered, transparent, Foundry's invisibility); the ring is checked per token. */
const noCoin = (mesh) => !mesh || mesh.destroyed || !mesh.visible || !mesh.renderable || !(mesh.worldAlpha > 0) || invisible(mesh);

/** Before each render: bucket the tokens by their mesh's elevation, one layer per elevation in the primary group. */
function onPrerender() {
  if (!(share > 0) || !canvas?.ready || !canvas.primary) { if (layers.size) clearLayers(); return; }
  if (!ensurePlugin()) return;
  for (const l of layers.values()) l.tokens.length = 0;
  for (const t of tokenList()) {
    const mesh = t.mesh;
    if (t.destroyed || !mesh || mesh.destroyed || !t.document || t.document.ring?.enabled) continue;
    const e = Number(mesh.elevation) || 0;
    let l = layers.get(e);
    if (!l) {
      l = new (layerClass())(e);
      layers.set(e, l);
      canvas.primary.addChild(l);
      canvas.primary.sortDirty = true;
      counters.layersMade++;
    }
    l.tokens.push(t);
  }
  for (const [e, l] of layers) {
    if (l.tokens.length) continue;
    try { l.parent?.removeChild(l); l.destroy(); } catch { /* gone */ }
    layers.delete(e);
  }
  counters.frames++;
  lastCoins = 0;
}

function elementFor(token) {
  let el = elements.get(token);
  if (!el) {
    el = { _texture: null, vertexData: new Float32Array(8), uvs: new Float32Array(8), indices: IDX, blendMode: PIXI.BLEND_MODES.NORMAL, worldAlpha: 1, extra: new Float32Array(EXTRA_FLOATS) };
    elements.set(token, el);
  }
  return el;
}

/** The picture's colours (pictureColors), read once per base texture; undefined = not readable yet (a video not loaded). */
let sampleCtx = null;
function colorsOf(tex) {
  const base = tex.baseTexture;
  if (colorCache.has(base)) return colorCache.get(base);
  const src = base.resource?.source;
  if (!src) { colorCache.set(base, null); return null; }
  if (typeof HTMLVideoElement === "function" && src instanceof HTMLVideoElement && src.readyState < 2) return undefined;
  let out = null;
  try {
    const fr = tex.frame, res = base.resolution || 1;
    const k = SAMPLE_PX / Math.max(fr.width, fr.height, 1);
    const w = Math.max(2, Math.round(fr.width * k)), h = Math.max(2, Math.round(fr.height * k));
    if (!sampleCtx) {
      const c = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(SAMPLE_PX, SAMPLE_PX) : Object.assign(document.createElement("canvas"), { width: SAMPLE_PX, height: SAMPLE_PX });
      sampleCtx = c.getContext("2d", { willReadFrequently: true });
    }
    sampleCtx.clearRect(0, 0, SAMPLE_PX, SAMPLE_PX);
    sampleCtx.drawImage(src, fr.x * res, fr.y * res, fr.width * res, fr.height * res, 0, 0, w, h);
    out = pictureColors(sampleCtx.getImageData(0, 0, w, h).data, w, h);
    out.w = w; out.h = h;
  } catch { counters.colorFail++; out = null; }   // tainted / closed source: the stretched edge pixels
  colorCache.set(base, out);
  return out;
}

/** The side of a token now: {shape, rgb | null} (null rgb = the stretched edge pixels). Cached work only. */
function sideOf(token, tex) {
  const side = resolveSide(token.document?.flags?.[MODULE_ID], world);
  const rgb = side.color === "edge" ? null : sideRgb(side, side.color === "custom" ? null : colorsOf(tex));
  return { shape: side.shape, color: side.color, rgb };
}

function drawLayer(layer, renderer) {
  const t0 = performance.now();
  const amount = fadeIn(t0 - readyT);
  const sw = renderer.screen.width, sh = renderer.screen.height;
  const api = mapApi();
  let n = 0;
  for (const token of layer.tokens) {
    const mesh = token.mesh;
    if (noCoin(mesh)) { counters.skipped++; continue; }
    const tex = mesh.texture, base = tex?.baseTexture;
    if (!tex?.valid || !base) continue;
    const o = tex.orig, wt = mesh.worldTransform;
    let lean = null, lift = null;
    if (override) lean = override;
    else if (api) { try { lean = api.tokenLean(token); lift = lean && !legacyLift ? mapLift(api, token) : null; } catch { lean = null; lift = null; } }
    const V = cameraVector(lean, lean ? null : lookFor(token));
    const side = sideOf(token, tex);
    const g = coinGeometry(wt, o.width, o.height, mesh.anchor?.x ?? 0.5, mesh.anchor?.y ?? 0.5, share, V, side.shape, lift);
    if (!g || !quadOnScreen(g.verts, sw, sh)) continue;
    const el = elementFor(token);
    el._texture = tex;
    el.worldAlpha = mesh.worldAlpha;
    el.vertexData.set(g.verts);
    const [u0, v0, u1, v1] = g.uv, uv = el.uvs;
    uv[0] = u0; uv[1] = v0; uv[2] = u1; uv[3] = v0; uv[4] = u1; uv[5] = v1; uv[6] = u0; uv[7] = v1;
    const x = el.extra, fr = tex.frame, bw = base.width || 1, bh = base.height || 1;
    x[0] = g.edge.x; x[1] = g.edge.y; x[2] = g.shadow.x; x[3] = g.shadow.y; x[4] = g.rad.x; x[5] = g.rad.y;
    x[6] = fr.x / bw; x[7] = fr.y / bh; x[8] = fr.width / bw; x[9] = fr.height / bh;
    x[10] = Math.min(1, mesh.worldAlpha) * amount; x[11] = base.alphaMode > 0 ? 1 : 0; x[12] = g.steps; x[13] = g.shapeId;
    const c = side.rgb;
    if (c) { x[14] = c[0]; x[15] = c[1]; x[16] = c[2]; x[17] = 1; } else { x[14] = x[15] = x[16] = x[17] = 0; }
    x[18] = g.ins.x; x[19] = g.ins.y;
    if (!n) renderer.batch.setObjectRenderer(plugin);
    plugin.render(el);
    n++;
  }
  lastCoins += n;
  counters.coins += n;
  lastCpu = performance.now() - t0;
  cpuSum += lastCpu; cpuN++;
}

// ------------------------------------------------------------------ settings, hooks, api

function apply() {
  share = readShare();
  world = readWorld();
  if (!(share > 0)) clearLayers();
}

/** World + client settings (init, from token-parallax registerTokenSettings). */
export function registerCoinSettings() {
  const choices = {};
  for (const k of Object.keys(THICKNESS)) choices[k] = `AIIMG.TokenCoin.Thickness.${k[0].toUpperCase()}${k.slice(1)}`;
  game.settings.register(MODULE_ID, COIN_SETTING, {
    name: "AIIMG.TokenCoin.Setting.Name",
    hint: "AIIMG.TokenCoin.Setting.Hint",
    scope: "world", config: true, restricted: true,
    type: new foundry.data.fields.StringField({ initial: THICKNESS_DEFAULT, required: true, blank: false, choices }),
    onChange: apply
  });
  const cap = (k) => `${k[0].toUpperCase()}${k.slice(1)}`;
  game.settings.register(MODULE_ID, COIN_COLOR_SETTING, {
    name: "AIIMG.TokenCoin.Color.Name",
    hint: "AIIMG.TokenCoin.Color.Hint",
    scope: "world", config: true, restricted: true,
    type: new foundry.data.fields.StringField({ initial: SIDE_COLOR_DEFAULT, required: true, blank: false, choices: Object.fromEntries(SIDE_COLORS.map((k) => [k, `AIIMG.TokenCoin.Color.${cap(k)}`])) }),
    onChange: apply
  });
  game.settings.register(MODULE_ID, COIN_HEX_SETTING, {
    name: "AIIMG.TokenCoin.Hex.Name",
    hint: "AIIMG.TokenCoin.Hex.Hint",
    scope: "world", config: true, restricted: true,
    // a colour picker in the settings window (ColorField; a plain string where it is missing, e.g. the node test fakes)
    type: typeof foundry.data.fields.ColorField === "function"
      ? new foundry.data.fields.ColorField({ initial: SIDE_HEX_DEFAULT, required: true, nullable: false })
      : new foundry.data.fields.StringField({ initial: SIDE_HEX_DEFAULT, required: true, blank: false }),
    onChange: apply
  });
  game.settings.register(MODULE_ID, COIN_SHAPE_SETTING, {
    name: "AIIMG.TokenCoin.Shape.Name",
    hint: "AIIMG.TokenCoin.Shape.Hint",
    scope: "world", config: true, restricted: true,
    type: new foundry.data.fields.StringField({ initial: SIDE_SHAPE_DEFAULT, required: true, blank: false, choices: Object.fromEntries(Object.keys(SIDE_SHAPES).map((k) => [k, `AIIMG.TokenCoin.Shape.${cap(k)}`])) }),
    onChange: apply
  });
  game.settings.register(MODULE_ID, COIN_OFF_SETTING, {
    name: "AIIMG.TokenCoin.ClientOff.Name",
    hint: "AIIMG.TokenCoin.ClientOff.Hint",
    scope: "client", config: true,
    type: new foundry.data.fields.BooleanField({ initial: false }),
    onChange: apply
  });
}

let registered = false;
/** Hooks (from token-parallax registerTokenParallax). `look(token)` -> ai-gen's own camera look of that token or null. */
export function registerTokenCoins({ look } = {}) {
  if (registered) return;
  registered = true;
  if (typeof look === "function") lookFor = (t) => { try { return look(t); } catch { return null; } };
  let onR = null;
  Hooks.on("canvasReady", () => {
    apply();
    const r = canvas.app?.renderer;
    if (r && !onR) { onR = r; r.on("prerender", onPrerender); }
  });
  Hooks.on("canvasTearDown", () => { clearLayers(); });
}

/** For macros / checks: `api.parallax.tokens.coins`. */
export const coinApi = {
  status: () => ({
    share, setting: get(COIN_SETTING, THICKNESS_DEFAULT), side: { ...world }, clientOff: get(COIN_OFF_SETTING, false) === true,
    ready, readyAt: readyT, warming: !!warming, hold, override, maxTextures: plugin?.maxTextures ?? 0, mapLean: !!mapApi(),
    layers: [...layers.values()].map((l) => ({ elevation: l.elevation, tokens: l.tokens.length })),
    coinsLastFrame: lastCoins, cpuLastMs: lastCpu, cpuMeanMs: cpuN ? cpuSum / cpuN : 0, counters: { ...counters }
  }),
  /** Checks: stop / resume drawing (A/B of the cost), without unloading. */
  setHold: (on) => { hold = !!on; return hold; },
  /** Checks / videos: force the camera vector of every coin ({x, y} unit disc), null = the real sources. */
  setOverride: (v) => { override = v ? { x: Number(v.x) || 0, y: Number(v.y) || 0 } : null; return override; },
  /**
   * For map-parallax (its tokens-live.mjs, soft link): the thickness (grid squares) of the coin drawn under this token's picture on this
   * client now, 0 when none (off, not linked yet, ring, hidden, invisible); it grows with the coins' fade-in. Map-parallax draws the
   * picture this much higher, so the top face sits a coin's thickness above where the token stands (owner 2026-12-04: it was drawn
   * at the ground, the coin one thickness too low). The same T as the drawn coin (coinThickness).
   */
  liftSquares: (token) => {
    const mesh = token?.mesh, tex = mesh?.texture, o = tex?.orig;
    if (!raise || hold || !ready || !(share > 0) || !o?.width || token.destroyed || token.document?.ring?.enabled || noCoin(mesh)) return 0;
    const zoom = canvas.stage?.scale?.x || 1, grid = canvas.dimensions?.size || 100;
    return (coinThickness(mesh.worldTransform, o.width, o.height, share) / zoom / grid) * fadeIn(performance.now() - readyT);
  },
  /** Checks / videos: false = map-parallax is not given the thickness (liftSquares 0: the picture at the foot, before 2026-12-04). */
  setRaise: (on) => { raise = !!on; return raise; },
  /** Checks / videos: true = the old side swing (T · map lean / cap, too far: bug 2026-12-03), false = as the map draws it. */
  setLegacyLift: (on) => { legacyLift = !!on; return legacyLift; },
  /** Checks: the side a token gets now ({shape, color, rgb}). */
  sideOf: (token) => { const t = token?.mesh?.texture; return t?.valid ? sideOf(token, t) : null; },
  /** Checks: the edge band the primary colour is read from, as a PNG data URL (band pixels as they are, the rest dim). */
  bandPreview: (token) => {
    const t = token?.mesh?.texture, c = t?.valid ? colorsOf(t) : null;
    if (!c?.band) return null;
    const cv = Object.assign(document.createElement("canvas"), { width: c.w, height: c.h }), x = cv.getContext("2d");
    const img = x.createImageData(c.w, c.h);
    img.data.set(c.band);
    x.putImageData(img, 0, 0);
    return { url: cv.toDataURL("image/png"), primary: c.primary, edgeAverage: c.edgeAverage, average: c.average };
  },
  resetStats: () => { cpuSum = 0; cpuN = 0; counters.coins = 0; counters.frames = 0; counters.skipped = 0; return true; }
};

/**
 * Token Config (GM, appearance tab, next to the depth parallax select): the side's colour, chosen colour and shape of this
 * token, each its own flag path (keyed writes by the window's Save). "" = like the world settings. The colour input is enabled
 * only while "chosen" is picked (a disabled input is not submitted: no hex stored for nothing).
 * formGroup(label, hint, input) -> the form-group element (token-parallax-config's helper).
 */
export function coinTokenFields(doc, formGroup) {
  const L = (k) => game.i18n.localize(`AIIMG.TokenCoin.${k}`);
  const f = doc?.flags?.[MODULE_ID] ?? {};
  const cap = (k) => `${k[0].toUpperCase()}${k.slice(1)}`;
  const select = (flag, keys, prefix, cur) => {
    const sel = document.createElement("select");
    sel.name = `flags.${MODULE_ID}.${flag}`;
    for (const [v, label] of [["", L("Token.Inherit")], ...keys.map((k) => [k, L(`${prefix}.${cap(k)}`)])]) {
      const o = document.createElement("option");
      o.value = v; o.textContent = label;
      if (v === cur) o.selected = true;
      sel.append(o);
    }
    return sel;
  };
  const isHex = (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
  const curColor = SIDE_COLORS.includes(f[COIN_FLAGS.color]) ? f[COIN_FLAGS.color] : "";
  const colorSel = select(COIN_FLAGS.color, SIDE_COLORS, "Color", curColor);
  const hex = document.createElement("input");
  hex.type = "color";
  hex.name = `flags.${MODULE_ID}.${COIN_FLAGS.hex}`;
  hex.value = isHex(f[COIN_FLAGS.hex]) ? f[COIN_FLAGS.hex] : isHex(world.hex) ? world.hex : SIDE_HEX_DEFAULT;
  const sync = () => { hex.disabled = colorSel.value !== "custom"; };
  colorSel.addEventListener("change", sync);
  sync();
  const curShape = typeof f[COIN_FLAGS.shape] === "string" && Object.hasOwn(SIDE_SHAPES, f[COIN_FLAGS.shape]) ? f[COIN_FLAGS.shape] : "";
  const shapeSel = select(COIN_FLAGS.shape, Object.keys(SIDE_SHAPES), "Shape", curShape);
  const colorGroup = formGroup(L("Color.Name"), L("Token.ColorHint"), colorSel);
  colorGroup.querySelector(".form-fields")?.append(hex);
  return [colorGroup, formGroup(L("Shape.Name"), "", shapeSel)];
}
