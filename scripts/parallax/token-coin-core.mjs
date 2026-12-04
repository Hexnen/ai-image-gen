// Thick tokens ("żetony", owner request 2026-11-29): pure parts (no PIXI, no Foundry; Node tests dev/test-token-coin.mjs).
// "Czy tokeny mogą nie być płaskie? Tylko jak żetony. [...] może cały token może być grubszy."
//
// Every token on the canvas gets a SIDE and a soft contact SHADOW drawn UNDER it, so it reads as a physical game token (a
// coin / chip with a visible edge), not a sticker. The token picture itself is untouched (ai-gen's depth tilt, a Tokenizer
// frame, other modules' filters all stay on top); the side is drawn from the token's own alpha:
// - one quad per token, in one batched draw (a small batch renderer of our own, up to COIN_TEXTURES textures per draw);
// - the fragment marches the token's alpha silhouette along the EDGE vector D (screen px, top face -> bottom face): a pixel
//   is on the side when the silhouette shifted by D·s covers it for some s in [0, 1]; the first s gives its height on the
//   side, the silhouette's boundary there gives the colour (the rim: a Tokenizer frame's metal, a square token's border,
//   darkened), the outward normal gives a cylinder-like shade (faces turned to the viewer lighter) and a thin top bevel;
// - a soft shadow (9 taps of the silhouette) sits at the bottom face plus a small drop to the lower right.
// D = T · (REST − GAIN · V): T = thickness × the token's shorter side on screen; REST = a slight constant view from the
// south (the side shows at the bottom at rest, like a photo of a token on a table); V (unit disc) = where the camera looks
// from: moinens-map-parallax's lean at the token (its camera: the side shows towards the screen centre, like the map's
// walls), or, without it, ai-gen's own camera look of that token (camera drive; never the mouse: token-core cameraOnlyLook).
// With map-parallax's surface API the camera part is not T · GAIN · V but the map's own lift of one coin thickness (coinVector
// `lift`, token-coin mapLift): the side swings as much as the map's walls of that height. The top face is the token as drawn
// (map-parallax's rigid shift included), so the coin sits where the token sits.

import { suggestHex, edgeBand, mean, parseHex as parseHex255 } from "../shared/color/index.mjs";

export const COIN_TEXTURES = 4;
/** Thickness (share of the token's shorter side on screen) per setting value. */
export const THICKNESS = Object.freeze({ off: 0, thin: 0.045, medium: 0.07, thick: 0.1 });
export const THICKNESS_DEFAULT = "medium";
/** The side at rest (share of T, screen down) and how far the camera swings it (share of T at |V| = 1). */
export const REST = Object.freeze({ x: 0, y: 0.55 });
export const GAIN = 1;
/** Shadow: drop beyond the bottom face (share of T, light from the upper left), blur radius (share of T + px), darkness. */
export const SHADOW = Object.freeze({ dx: 0.15, dy: 0.25, blur: 0.45, blurPx: 1.5, alpha: 0.5 });
/** Below this T (screen px) a token gets no coin (too small to see). */
export const MIN_T_PX = 0.75;
/** March steps: one per ~2 px of |D|, within these bounds. */
export const MIN_STEPS = 4, MAX_STEPS = 24;
/** Fade-in of all coins once the program is linked (no pop on scene load), ms. */
export const FADE_MS = 400;
/** Per-vertex floats: position 2, uv 2, texture id 1, then the per-coin constants (EXTRA_FLOATS). */
export const EXTRA_FLOATS = 20;

// ------------------------------------------------------------------ the side's colour and shape (owner request 2026-12-02)
// "Chcę, żeby grube tokeny dostały opcję jednolitego koloru: z primary, wybranego albo uśrednionego. [...] Oraz opcję ładniejszego
// kształtu boków, bo teraz są proste."
// Colour modes: "edge" = the token's own rim pixels stretched down the side (the first look; stripes on busy pictures);
// "primary" = solid, the first colour of suggestHex (the shared moinen-color library, scripts/shared/color/: the Talking Heads intro's sampler, share ×
// chroma, so a frame's or costume's colour beats grey) taken from the token's EDGE only (owner, 2026-12-02): the band of opaque
// pixels along the picture's outline that the side walls grow from (EDGE_BAND of the shorter side wide; a square picture's
// border counts as outline); nothing there = the edge band's average colour; "custom" = solid, a colour picked by hand (the
// token's own pick, else the world's); "average" = solid, the alpha-weighted mean colour of the whole picture. Solid walls keep
// the cylinder shading (not a flat sticker). Read once per picture (a SAMPLE_PX copy), never per frame.
// Default (owner, 2026-12-02): "primary", also for tokens that never stored a mode.
export const SIDE_COLORS = Object.freeze(["edge", "primary", "custom", "average"]);
export const SIDE_COLOR_DEFAULT = "primary";
export const SIDE_HEX_DEFAULT = "#7a5a3a";
/**
 * Side profiles: id (the shader's), depth = how far the profile goes in at its deepest (share of T). The wall's outline at height
 * s (0 = top face, 1 = bottom face) is the silhouette shrunk by profileW(s) × depth × T.
 * straight: a plain wall (the first look). rounded: a half-round edge (a pebble / poker-chip edge), bevel: 45° chamfers top and
 * bottom with a straight band between, rim: a coin's edge, small round-overs and a reeded (milled) band.
 */
export const SIDE_SHAPES = Object.freeze({
  straight: Object.freeze({ id: 0, depth: 0 }),
  rounded: Object.freeze({ id: 1, depth: 0.5 }),
  bevel: Object.freeze({ id: 2, depth: 0.3 }),
  rim: Object.freeze({ id: 3, depth: 0.14 })
});
export const SIDE_SHAPE_DEFAULT = "rim";   // owner 2026-12-02: rim (reeded) + primary by default
/** Bevel facet height and rim round-over height (share of the wall), reeds around a full turn of the rim. */
export const BEVEL_C = 0.3, RIM_C = 0.25, RIM_REEDS = 90;
/** Token flags (keyed: each its own flag path) and the world settings they inherit from. */
export const COIN_FLAGS = Object.freeze({ color: "coinSideColor", hex: "coinSideHex", shape: "coinSideShape" });

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/** A colour mode / shape from a stored value (junk = the default). */
export const sideColorOf = (k) => (SIDE_COLORS.includes(k) ? k : SIDE_COLOR_DEFAULT);
export const sideShapeOf = (k) => (typeof k === "string" && has(SIDE_SHAPES, k) ? k : SIDE_SHAPE_DEFAULT);

/** "#rgb" / "#rrggbb" (also without #) -> [r, g, b] 0..1, else null (moinen-color parseHex, scaled to 0..1). */
export function parseHex(s) {
  const c = parseHex255(s);
  return c && c.map((v) => v / 255);
}

/**
 * The side of one token: its own flags first ("" / missing / junk = inherit), then the world's.
 * flags = the token's flags of this module (or null), world = {color, hex, shape}. -> {color, hex, shape}
 * The chosen colour is the token's own hex only when the token itself picked "custom"; inheriting "custom" takes the world's hex.
 */
export function resolveSide(flags, world = {}) {
  const f = flags && typeof flags === "object" ? flags : {};
  const own = SIDE_COLORS.includes(f[COIN_FLAGS.color]) ? f[COIN_FLAGS.color] : "";
  const color = own || sideColorOf(world.color);
  const ownShape = typeof f[COIN_FLAGS.shape] === "string" && has(SIDE_SHAPES, f[COIN_FLAGS.shape]) ? f[COIN_FLAGS.shape] : "";
  const shape = ownShape || sideShapeOf(world.shape);
  const worldHex = parseHex(world.hex) ? world.hex : SIDE_HEX_DEFAULT;
  const hex = own === "custom" && parseHex(f[COIN_FLAGS.hex]) ? f[COIN_FLAGS.hex] : worldHex;
  return { color, hex, shape };
}

/** The edge band's width (share of the picture's shorter side) and the size of the picture copy the colours are read from. */
export const EDGE_BAND = 0.06, SAMPLE_PX = 96;

/** The edge band of a picture (moinen-color edgeBand): its RGBA bytes with every opaque pixel (alpha >= 128) farther than `band`
 *  px from the outline (a clear pixel or the picture's border) made clear. */
export { edgeBand };

/** The alpha-weighted mean colour [r, g, b] 0..1 of the opaque-enough pixels (alpha >= 128), null when none (moinen-color mean,
 *  sRGB bytes weighted by alpha: the coin's colours stay what they were). */
export function meanColor(rgba, w, h) {
  const m = mean(rgba, w, h, { space: "srgb", weight: "alpha" });
  return m ? m.rgb.map((v) => v / 255) : null;
}

/**
 * The picture's colours from its RGBA bytes (unpremultiplied, as getImageData gives them), w × h:
 * primary = suggestHex's first colour of the edge band ("" = none), edgeAverage = the band's mean, average = the whole
 * picture's mean ([r, g, b] 0..1 or null), band = the edge band bytes (for checks).
 */
export function pictureColors(rgba, w, h, band = EDGE_BAND * Math.min(w, h)) {
  const edge = edgeBand(rgba, w, h, band);
  return {
    primary: suggestHex(edge, w, h, { count: 1 })[0] ?? "",
    edgeAverage: meanColor(edge, w, h),
    average: meanColor(rgba, w, h),
    band: edge
  };
}

/**
 * The solid colour [r, g, b] 0..1 of a side, or null = the stretched edge pixels ("edge", or a picture that cannot be read).
 * side = resolveSide(...); colors = pictureColors(...) or null. primary: the edge's primary > the edge's average.
 */
export function sideRgb(side, colors) {
  switch (side?.color) {
    case "custom": return parseHex(side.hex) ?? parseHex(SIDE_HEX_DEFAULT);
    case "primary": return parseHex(colors?.primary) ?? colors?.edgeAverage ?? colors?.average ?? null;
    case "average": return colors?.average ?? null;
    default: return null;
  }
}

/** The profile at wall height s (0 top face .. 1 bottom face): w = how far in (0..1 of the depth), nz = the surface normal's up part. */
export function profileAt(shape, s) {
  const t = Math.min(1, Math.max(0, Number(s) || 0));
  switch (sideShapeOf(shape)) {
    case "rounded": { const y = 2 * t - 1; return { w: 1 - Math.sqrt(Math.max(0, 1 - y * y)), nz: -y }; }
    case "bevel": {
      const a = Math.max(0, 1 - t / BEVEL_C), b = Math.max(0, (t - (1 - BEVEL_C)) / BEVEL_C);
      return { w: a + b, nz: a > 0 ? Math.SQRT1_2 : b > 0 ? -Math.SQRT1_2 : 0 };
    }
    case "rim": {
      const a = Math.max(0, 1 - t / RIM_C), b = Math.max(0, (t - (1 - RIM_C)) / RIM_C);
      return { w: 2 - Math.sqrt(Math.max(0, 1 - a * a)) - Math.sqrt(Math.max(0, 1 - b * b)), nz: a - b };
    }
    default: return { w: 0, nz: 0 };
  }
}

/**
 * The profile's deepest inset in token uv per axis, as a share of the half size (the shader samples the silhouette at
 * 0.5 + (q − 0.5) / (1 − w(s) × ins): the outline shrinks by w × depth × T px). sz = the token's screen size, T px.
 */
export function profileInset(shape, T, sz) {
  const d = SIDE_SHAPES[sideShapeOf(shape)].depth;
  if (!(d > 0) || !(T > 0) || !(sz?.w > 0 && sz?.h > 0)) return { x: 0, y: 0 };
  return { x: Math.min(0.5, (d * T) / (0.5 * sz.w)), y: Math.min(0.5, (d * T) / (0.5 * sz.h)) };
}
export const VERTEX_FLOATS = 5 + EXTRA_FLOATS;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Thickness share for a setting value (junk = the default; "off" = 0). */
export const thicknessOf = (key) => (Object.prototype.hasOwnProperty.call(THICKNESS, key) ? THICKNESS[key] : THICKNESS[THICKNESS_DEFAULT]);

/** Clamp a look / lean vector into the unit disc (junk = 0). */
export function unitDisc(v) {
  const x = Number(v?.x) || 0, y = Number(v?.y) || 0, m = Math.hypot(x, y);
  return m > 1 ? { x: x / m, y: y / m } : { x, y };
}

/**
 * The edge vector D (screen px, top face -> bottom face) for thickness T px and camera vector V (unit disc).
 * `lift` (screen px, or null): how far the map's camera draws the top face from the bottom face (map-parallax's shift of a
 * thing one coin thickness higher than the ground the token stands on, surface.shiftAt). Given, it replaces the camera part
 * T · GAIN · V: the side then swings exactly as much as the map's own walls of that height do (bug 2026-12-03: T · V with
 * V = lean / cap swung it grid × zoom × RELIEF_SQUARES / cap times too far, ~3.4× at zoom 1, growing with the zoom).
 */
export function coinVector(T, V, rest = REST, gain = GAIN, lift = null) {
  const t = Number(T) > 0 ? Number(T) : 0;
  if (lift) return t > 0 ? { x: t * rest.x - (Number(lift.x) || 0), y: t * rest.y - (Number(lift.y) || 0) } : { x: 0, y: 0 };
  const u = unitDisc(V);
  return { x: t * (rest.x - gain * u.x), y: t * (rest.y - gain * u.y) };
}

/** Screen size (px) of a sprite: |columns of its world matrix| × its texture's original size. */
export function screenSize(wt, ow, oh) {
  return { w: Math.hypot(wt.a, wt.b) * ow, h: Math.hypot(wt.c, wt.d) * oh };
}

/**
 * The coin's thickness T (screen px) of a sprite (world matrix `wt`, texture size ow x oh) at thickness share `share`: a share of
 * its smaller screen side. The one formula of the drawn coin (coinGeometry) and of the height map-parallax lifts its picture by
 * (token-coin.mjs coinApi.liftSquares: T / zoom / grid squares).
 */
export const coinThickness = (wt, ow, oh, share) => { const sz = screenSize(wt, ow, oh); return (Number(share) || 0) * Math.min(sz.w, sz.h); };

/** A screen-px vector in the sprite's token uv (inverse of the world matrix's linear part, / texture size). null = degenerate. */
export function screenToUv(v, wt, ow, oh) {
  const det = wt.a * wt.d - wt.b * wt.c;
  if (!det || !Number.isFinite(det) || !(ow > 0 && oh > 0)) return null;
  const lx = (wt.d * v.x - wt.c * v.y) / det, ly = (-wt.b * v.x + wt.a * v.y) / det;
  return { x: lx / ow, y: ly / oh };
}

/** March steps for an edge of `len` screen px. */
export const stepsFor = (len) => clamp(Math.ceil((Number(len) || 0) / 2), MIN_STEPS, MAX_STEPS);

/**
 * Everything one coin needs, from the token sprite's world matrix `wt` ({a, b, c, d, tx, ty}), its texture's original size
 * and anchor, the thickness share and the camera vector V. Returns null when there is nothing to draw (degenerate, too small).
 * - `uv`: the quad's corners in token uv [u0, v0, u1, v1] (the token plus the side and the shadow around it);
 * - `verts`: those corners in screen px (TL, TR, BR, BL, the batch's vertex order);
 * - `edge`, `shadow`, `rad`: the side's bottom-face shift, the shadow centre's shift and the blur radius, in token uv;
 * - `steps`, `T`, `D` (screen px);
 * - `ins` (profileInset of `shape`, token uv share of the half size) and `shapeId` (the shader's profile id).
 * `lift(T)` (optional): the top face's screen shift over the bottom face for a coin T screen px thick (coinVector `lift`), or
 * null = the camera vector V.
 */
export function coinGeometry(wt, ow, oh, ax, ay, share, V, shape = SIDE_SHAPE_DEFAULT, lift = null) {
  if (!wt || !(ow > 0 && oh > 0) || !(share > 0)) return null;
  const sz = screenSize(wt, ow, oh);
  const T = coinThickness(wt, ow, oh, share);
  if (!(T >= MIN_T_PX)) return null;
  const D = coinVector(T, V, REST, GAIN, typeof lift === "function" ? lift(T) : null);
  const S = { x: D.x + SHADOW.dx * T, y: D.y + SHADOW.dy * T };
  const edge = screenToUv(D, wt, ow, oh), shadow = screenToUv(S, wt, ow, oh);
  if (!edge || !shadow) return null;
  const r = SHADOW.blur * T + SHADOW.blurPx;
  const rad = { x: r / sz.w, y: r / sz.h };
  // the shadow reaches r beyond its centre; the side reaches D; +1 px of slack for the soft edges
  const px = { x: 1 / sz.w, y: 1 / sz.h };
  const u0 = Math.min(0, edge.x, shadow.x - rad.x) - px.x, u1 = 1 + Math.max(0, edge.x, shadow.x + rad.x) + px.x;
  const v0 = Math.min(0, edge.y, shadow.y - rad.y) - px.y, v1 = 1 + Math.max(0, edge.y, shadow.y + rad.y) + px.y;
  const verts = new Array(8);
  const corner = (i, u, v) => {
    const lx = (u - ax) * ow, ly = (v - ay) * oh;
    verts[i] = wt.a * lx + wt.c * ly + wt.tx;
    verts[i + 1] = wt.b * lx + wt.d * ly + wt.ty;
  };
  corner(0, u0, v0); corner(2, u1, v0); corner(4, u1, v1); corner(6, u0, v1);
  return { uv: [u0, v0, u1, v1], verts, edge, shadow, rad, steps: stepsFor(Math.hypot(D.x, D.y)), T, D, ins: profileInset(shape, T, sz), shapeId: SIDE_SHAPES[sideShapeOf(shape)].id };
}

/** Is any part of the quad (screen px corners) on the screen (w × h)? */
export function quadOnScreen(verts, w, h) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < 8; i += 2) {
    x0 = Math.min(x0, verts[i]); x1 = Math.max(x1, verts[i]);
    y0 = Math.min(y0, verts[i + 1]); y1 = Math.max(y1, verts[i + 1]);
  }
  return x1 >= 0 && y1 >= 0 && x0 <= w && y0 <= h;
}

/** Fade-in amount 0..1 after `ms` (smoothstep). */
export function fadeIn(ms, total = FADE_MS) {
  const t = clamp((Number(ms) || 0) / total, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * The camera vector V for a token, by priority: map-parallax's lean (its camera is THE camera when it runs), else ai-gen's
 * own camera look for that token (no mouse: the hover split), else none. Each source is a unit-disc vector in screen space or null.
 */
export function cameraVector(mapLean, ownLook) {
  if (mapLean) return unitDisc(mapLean);
  if (ownLook) return unitDisc(ownLook);
  return { x: 0, y: 0 };
}

// ------------------------------------------------------------------ GLSL (WebGL2, Foundry's PIXI 7 batch)

export const COIN_VS = `#version 300 es
precision highp float;
in vec2 aVertexPosition;
in vec2 aTextureCoord;
in float aTextureId;
in vec2 aEdge;
in vec2 aShadow;
in vec2 aRad;
in vec4 aFrame;
in vec4 aMisc;
in vec4 aSide;
in vec2 aIns;
uniform mat3 projectionMatrix;
uniform mat3 translationMatrix;
out vec2 vUv;
flat out float vTextureId;
flat out vec2 vEdge;
flat out vec2 vShadow;
flat out vec2 vRad;
flat out vec4 vFrame;
flat out vec4 vMisc;
flat out vec4 vSide;
flat out vec2 vIns;
void main(void){
  gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);
  vUv = aTextureCoord;
  vTextureId = aTextureId;
  vEdge = aEdge; vShadow = aShadow; vRad = aRad; vFrame = aFrame; vMisc = aMisc; vSide = aSide; vIns = aIns;
}`;

/** One sampler's functions (GLSL ES 3.0 indexes sampler arrays only with constants: one copy per texture unit). */
const COIN_FN = `
vec4 T#(vec2 p){ return textureLod(uSamplers[#], vFrame.xy + clamp(p, 0.0, 1.0) * vFrame.zw, gLod); }
float A#(vec2 p){ return T#(p).a * edgeSoft(p); }
float C#(vec2 p, float s){ return A#(profUv(p, s)); }
vec4 coin#(){
  vec2 ts = vec2(textureSize(uSamplers[#], 0)) * vFrame.zw;
  gLod = max(0.0, log2(max(gPx.x * ts.x, gPx.y * ts.y)));
  vec2 uv = vUv;
  float a0 = A#(uv);
  if (a0 > 0.985) return vec4(0.0);
  float n = vMisc.z, hit = -1.0, prev = 0.0, maxA = a0;
  float elen = length(vEdge);
  if (elen > 1e-6) {
    for (int k = 1; k <= ${MAX_STEPS}; k++) {
      if (float(k) > n) break;
      float s = float(k) / n;
      float a = C#(uv - vEdge * s, s);
      maxA = max(maxA, a);
      if (a > 0.5) { hit = s; break; }
      prev = s;
    }
  }
  float cov = 0.0;
  vec3 col = vec3(0.0);
  if (hit >= 0.0 || maxA > 0.25) {
    float lo = prev, hi = hit >= 0.0 ? hit : prev;
    if (hit >= 0.0) for (int j = 0; j < 6; j++) { float m = 0.5 * (lo + hi); if (C#(uv - vEdge * m, m) > 0.5) hi = m; else lo = m; }
    float s = hi;
    vec2 q = profUv(uv - vEdge * s, s);
    vec2 e = gPx * (vSide.w > 0.5 ? 3.0 : 1.5);
    vec2 g = vec2(A#(q + vec2(e.x, 0.0)) - A#(q - vec2(e.x, 0.0)), A#(q + vec2(0.0, e.y)) - A#(q - vec2(0.0, e.y)));
    vec2 nrm = -g / max(length(g), 1e-5);
    if (vSide.w > 0.5) col = vSide.rgb;
    else { vec4 c = T#(q - nrm * gPx * 2.5); col = vMisc.y > 0.5 ? c.rgb / max(c.a, 1e-3) : c.rgb; }
    float facing = clamp(dot(nrm, vEdge / max(elen, 1e-6)), 0.0, 1.0);
    if (vMisc.w < 0.5) {
      float shade = (0.42 + 0.38 * facing) * (1.0 - 0.35 * s);
      col = clamp(col * shade + 0.22 * (1.0 - clamp(s / 0.18, 0.0, 1.0)) * facing, 0.0, 1.0);
    } else col = profShade(col, s, facing, q);
    cov = smoothstep(0.25, 0.75, maxA);
  }
  vec2 sc = uv - vShadow;
  float sh = A#(sc) * 0.2;
  for (int k = 0; k < 8; k++) {
    float ang = float(k) * 0.78539816;
    sh += A#(sc + vec2(cos(ang), sin(ang)) * vRad) * 0.1;
  }
  float sa = ${SHADOW.alpha.toFixed(3)} * sh;
  return vec4(col * cov, cov + sa * (1.0 - cov));
}`;

/** The side profiles in GLSL (mirror of profileAt; vMisc.w = the profile id, vIns = profileInset). */
const PROFILE_GLSL = `
vec2 profWN(float s){
  float id = vMisc.w;
  if (id < 1.5) { float y = 2.0 * s - 1.0; return vec2(1.0 - sqrt(max(0.0, 1.0 - y * y)), -y); }
  if (id < 2.5) {
    float a = max(0.0, 1.0 - s / ${BEVEL_C.toFixed(3)}), b = max(0.0, (s - ${(1 - BEVEL_C).toFixed(3)}) / ${BEVEL_C.toFixed(3)});
    return vec2(a + b, a > 0.0 ? 0.7071 : (b > 0.0 ? -0.7071 : 0.0));
  }
  float a = max(0.0, 1.0 - s / ${RIM_C.toFixed(3)}), b = max(0.0, (s - ${(1 - RIM_C).toFixed(3)}) / ${RIM_C.toFixed(3)});
  return vec2(2.0 - sqrt(max(0.0, 1.0 - a * a)) - sqrt(max(0.0, 1.0 - b * b)), a - b);
}
vec2 profUv(vec2 q, float s){
  if (vMisc.w < 0.5) return q;
  return 0.5 + (q - 0.5) / (1.0 - profWN(s).x * vIns);
}
vec3 profShade(vec3 base, float s, float facing, vec2 q){
  float id = vMisc.w;
  float nz = profWN(s).y;
  float wall = 0.42 + 0.38 * facing;
  float lit = nz >= 0.0 ? mix(wall, 0.98 + 0.1 * facing, nz) : mix(wall, 0.2 + 0.08 * facing, -nz);
  lit *= 1.0 - 0.2 * s;
  float spec = 0.0;
  if (id < 1.5) spec = 0.2 * facing * exp(-pow((s - 0.32) / 0.1, 2.0));
  else if (id < 2.5) spec = 0.22 * facing * (1.0 - smoothstep(0.0, 0.035, abs(s - ${BEVEL_C.toFixed(3)})));
  else {
    vec2 d = (q - 0.5) / gPx;
    float per = 6.2831853 * length(d) / ${RIM_REEDS.toFixed(1)};
    float band = 1.0 - smoothstep(0.0, 0.06, abs(s - 0.5) - ${(0.5 - RIM_C).toFixed(3)});
    lit *= 1.0 + 0.2 * cos(atan(d.y, d.x) * ${RIM_REEDS.toFixed(1)}) * smoothstep(2.5, 5.0, per) * band;
    spec = 0.16 * facing * exp(-pow((s - ${(RIM_C * 0.55).toFixed(3)}) / 0.07, 2.0));
  }
  return clamp(base * lit + spec, 0.0, 1.0);
}`;

/** The fragment program for `n` texture units (a coin function per unit, chosen by the vertex's texture id). */
export function coinFragment(n = COIN_TEXTURES) {
  const k = Math.max(1, Math.floor(n));
  let fns = "", pick = "";
  for (let i = 0; i < k; i++) {
    fns += COIN_FN.replace(/#/g, String(i));
    pick += i === 0 ? `if (vTextureId < 0.5) c = coin0();` : `\n  else ${i < k - 1 ? `if (vTextureId < ${i}.5) ` : ""}c = coin${i}();`;
  }
  return `#version 300 es
precision highp float;
in vec2 vUv;
flat in float vTextureId;
flat in vec2 vEdge;
flat in vec2 vShadow;
flat in vec2 vRad;
flat in vec4 vFrame;
flat in vec4 vMisc;
flat in vec4 vSide;
flat in vec2 vIns;
uniform sampler2D uSamplers[${k}];
out vec4 fragColor;
vec2 gPx;
float gLod;
float edgeSoft(vec2 p){ vec2 d = min(p, 1.0 - p) / gPx + 0.5; return clamp(min(d.x, d.y), 0.0, 1.0); }
${PROFILE_GLSL}
${fns}
void main(void){
  gPx = max(fwidth(vUv), vec2(1e-6));
  vec4 c = vec4(0.0);
  ${pick}
  c *= vMisc.x;
  // half a level of dither: a solid wall's smooth shade shows no 8-bit bands
  c.rgb += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0 * c.a;
  if (vMisc.y < 0.5) c = vec4(c.a > 0.0 ? c.rgb / c.a : vec3(0.0), c.a);
  fragColor = c;
}`;
}
