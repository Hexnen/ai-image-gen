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
//   else ai-gen's own eased tilt of that token (token-parallax `lookFor`), else rest.
// - The program is linked in the background (KHR_parallel_shader_compile) before the first coin draws; coins then fade in.
// - Settings: world `tokenThickness` (off / thin / medium / thick, default medium), client `tokenThicknessOff`.
// - Skipped: dynamic token ring (the silhouette is not the texture's), invisible tokens (Foundry's invisibility filter),
//   hidden / not rendered meshes, tokens smaller than MIN_T_PX of thickness on screen, quads off screen.
import { MODULE_ID } from "../constants.mjs";
import {
  COIN_TEXTURES, THICKNESS, THICKNESS_DEFAULT, EXTRA_FLOATS, VERTEX_FLOATS, COIN_VS, coinFragment, coinGeometry, quadOnScreen,
  thicknessOf, fadeIn, cameraVector
} from "./token-coin-core.mjs";

export const COIN_SETTING = "tokenThickness";
export const COIN_OFF_SETTING = "tokenThicknessOff";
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
const layers = new Map();       // elevation -> CoinLayer
const elements = new WeakMap(); // token -> batch element (reused)
const counters = { frames: 0, coins: 0, skipped: 0, layersMade: 0, linkMs: 0, linked: false, parallelLink: false };
let lastCoins = 0, cpuSum = 0, cpuN = 0, lastCpu = 0;

const get = (k, d) => { try { return game.settings.get(MODULE_ID, k); } catch { return d; } };
const readShare = () => (get(COIN_OFF_SETTING, false) === true ? 0 : thicknessOf(get(COIN_SETTING, THICKNESS_DEFAULT)));

/** Map-parallax's api when it is active and new enough to give the lean, else null (checked per frame: cheap). */
function mapApi() {
  const m = game.modules?.get?.(MAP_ID);
  return m?.active && typeof m.api?.tokenLean === "function" ? m.api : null;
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

const nextFrame = () => new Promise((res) => {
  let t = 0; const id = requestAnimationFrame(() => { clearTimeout(t); res(); });
  t = setTimeout(() => { cancelAnimationFrame(id); res(); }, 50);
});

/** Link the program in the background (the moinens-map-parallax gl-warm pattern), then let PIXI compile it (a cache hit). */
async function warm(renderer, p) {
  const t0 = performance.now(), gl = renderer.gl, uid = renderer.CONTEXT_UID;
  const live = () => plugin && pluginRenderer === renderer && !renderer.destroyed;
  const ext = gl?.getExtension?.("KHR_parallel_shader_compile");
  if (ext && !p.glPrograms?.[uid]) {
    counters.parallelLink = true;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const vs = sh(gl.VERTEX_SHADER, p.vertexSrc), fs = sh(gl.FRAGMENT_SHADER, p.fragmentSrc), prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    try {
      while (live() && !gl.getProgramParameter(prog, ext.COMPLETION_STATUS_KHR)) await nextFrame();
      if (live() && !gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        console.warn(`${MODULE_ID} | thick tokens: program link failed`, gl.getProgramInfoLog(prog), gl.getShaderInfoLog(fs));
        throw new Error("link");
      }
    } finally { gl.deleteProgram(prog); gl.deleteShader(vs); gl.deleteShader(fs); }
    await nextFrame();
  }
  if (!live()) return false;
  if (!p.glPrograms?.[uid]) { renderer.shader.bind(new PIXI.Shader(p, {}), true); renderer.shader.reset(); }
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

function drawLayer(layer, renderer) {
  const t0 = performance.now();
  const amount = fadeIn(t0 - readyT);
  const sw = renderer.screen.width, sh = renderer.screen.height;
  const api = mapApi();
  let n = 0;
  for (const token of layer.tokens) {
    const mesh = token.mesh;
    if (!mesh || mesh.destroyed || !mesh.visible || !mesh.renderable || !(mesh.worldAlpha > 0) || invisible(mesh)) { counters.skipped++; continue; }
    const tex = mesh.texture, base = tex?.baseTexture;
    if (!tex?.valid || !base) continue;
    const o = tex.orig, wt = mesh.worldTransform;
    let lean = null;
    if (override) lean = override;
    else if (api) { try { lean = api.tokenLean(token); } catch { lean = null; } }
    const V = cameraVector(lean, lean ? null : lookFor(token));
    const g = coinGeometry(wt, o.width, o.height, mesh.anchor?.x ?? 0.5, mesh.anchor?.y ?? 0.5, share, V);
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
    x[10] = Math.min(1, mesh.worldAlpha) * amount; x[11] = base.alphaMode > 0 ? 1 : 0; x[12] = g.steps; x[13] = 0;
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
  game.settings.register(MODULE_ID, COIN_OFF_SETTING, {
    name: "AIIMG.TokenCoin.ClientOff.Name",
    hint: "AIIMG.TokenCoin.ClientOff.Hint",
    scope: "client", config: true,
    type: new foundry.data.fields.BooleanField({ initial: false }),
    onChange: apply
  });
}

let registered = false;
/** Hooks (from token-parallax registerTokenParallax). `look(token)` -> ai-gen's own look of that token or null. */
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
    share, setting: get(COIN_SETTING, THICKNESS_DEFAULT), clientOff: get(COIN_OFF_SETTING, false) === true,
    ready, readyAt: readyT, warming: !!warming, hold, override, maxTextures: plugin?.maxTextures ?? 0, mapLean: !!mapApi(),
    layers: [...layers.values()].map((l) => ({ elevation: l.elevation, tokens: l.tokens.length })),
    coinsLastFrame: lastCoins, cpuLastMs: lastCpu, cpuMeanMs: cpuN ? cpuSum / cpuN : 0, counters: { ...counters }
  }),
  /** Checks: stop / resume drawing (A/B of the cost), without unloading. */
  setHold: (on) => { hold = !!on; return hold; },
  /** Checks / videos: force the camera vector of every coin ({x, y} unit disc), null = the real sources. */
  setOverride: (v) => { override = v ? { x: Number(v.x) || 0, y: Number(v.y) || 0 } : null; return override; },
  resetStats: () => { cpuSum = 0; cpuN = 0; counters.coins = 0; counters.frames = 0; counters.skipped = 0; return true; }
};
