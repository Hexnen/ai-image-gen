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
// walls), or, without it, ai-gen's own tilt of that token (pointer / camera drive). The top face is the token as drawn
// (map-parallax's rigid shift included), so the coin sits where the token sits.

export const COIN_TEXTURES = 4;
/** Thickness (share of the token's shorter side on screen) per setting value. */
export const THICKNESS = Object.freeze({ off: 0, thin: 0.045, medium: 0.07, thick: 0.1 });
export const THICKNESS_KEYS = Object.freeze(Object.keys(THICKNESS));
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
export const EXTRA_FLOATS = 14;
export const VERTEX_FLOATS = 5 + EXTRA_FLOATS;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Thickness share for a setting value (junk = the default; "off" = 0). */
export const thicknessOf = (key) => (Object.prototype.hasOwnProperty.call(THICKNESS, key) ? THICKNESS[key] : THICKNESS[THICKNESS_DEFAULT]);

/** Clamp a look / lean vector into the unit disc (junk = 0). */
export function unitDisc(v) {
  const x = Number(v?.x) || 0, y = Number(v?.y) || 0, m = Math.hypot(x, y);
  return m > 1 ? { x: x / m, y: y / m } : { x, y };
}

/** The edge vector D (screen px, top face -> bottom face) for thickness T px and camera vector V (unit disc). */
export function coinVector(T, V, rest = REST, gain = GAIN) {
  const t = Number(T) > 0 ? Number(T) : 0, u = unitDisc(V);
  return { x: t * (rest.x - gain * u.x), y: t * (rest.y - gain * u.y) };
}

/** Screen size (px) of a sprite: |columns of its world matrix| × its texture's original size. */
export function screenSize(wt, ow, oh) {
  return { w: Math.hypot(wt.a, wt.b) * ow, h: Math.hypot(wt.c, wt.d) * oh };
}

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
 * - `steps`, `T`, `D` (screen px).
 */
export function coinGeometry(wt, ow, oh, ax, ay, share, V) {
  if (!wt || !(ow > 0 && oh > 0) || !(share > 0)) return null;
  const sz = screenSize(wt, ow, oh);
  const T = share * Math.min(sz.w, sz.h);
  if (!(T >= MIN_T_PX)) return null;
  const D = coinVector(T, V);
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
  return { uv: [u0, v0, u1, v1], verts, edge, shadow, rad, steps: stepsFor(Math.hypot(D.x, D.y)), T, D };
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
 * own look for that token (its eased tilt), else none. Each source is a unit-disc vector in screen space or null.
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
uniform mat3 projectionMatrix;
uniform mat3 translationMatrix;
out vec2 vUv;
flat out float vTextureId;
flat out vec2 vEdge;
flat out vec2 vShadow;
flat out vec2 vRad;
flat out vec4 vFrame;
flat out vec4 vMisc;
void main(void){
  gl_Position = vec4((projectionMatrix * translationMatrix * vec3(aVertexPosition, 1.0)).xy, 0.0, 1.0);
  vUv = aTextureCoord;
  vTextureId = aTextureId;
  vEdge = aEdge; vShadow = aShadow; vRad = aRad; vFrame = aFrame; vMisc = aMisc;
}`;

/** One sampler's functions (GLSL ES 3.0 indexes sampler arrays only with constants: one copy per texture unit). */
const COIN_FN = `
vec4 T#(vec2 p){ return textureLod(uSamplers[#], vFrame.xy + clamp(p, 0.0, 1.0) * vFrame.zw, gLod); }
float A#(vec2 p){ return T#(p).a * edgeSoft(p); }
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
      float a = A#(uv - vEdge * s);
      maxA = max(maxA, a);
      if (a > 0.5) { hit = s; break; }
      prev = s;
    }
  }
  float cov = 0.0;
  vec3 col = vec3(0.0);
  if (hit >= 0.0 || maxA > 0.25) {
    float lo = prev, hi = hit >= 0.0 ? hit : prev;
    if (hit >= 0.0) for (int j = 0; j < 4; j++) { float m = 0.5 * (lo + hi); if (A#(uv - vEdge * m) > 0.5) hi = m; else lo = m; }
    float s = hi;
    vec2 q = uv - vEdge * s;
    vec2 e = gPx * 1.5;
    vec2 g = vec2(A#(q + vec2(e.x, 0.0)) - A#(q - vec2(e.x, 0.0)), A#(q + vec2(0.0, e.y)) - A#(q - vec2(0.0, e.y)));
    vec2 nrm = -g / max(length(g), 1e-5);
    vec4 c = T#(q - nrm * gPx * 2.5);
    col = vMisc.y > 0.5 ? c.rgb / max(c.a, 1e-3) : c.rgb;
    float facing = clamp(dot(nrm, vEdge / max(elen, 1e-6)), 0.0, 1.0);
    float shade = (0.42 + 0.38 * facing) * (1.0 - 0.35 * s);
    col = clamp(col * shade + 0.22 * (1.0 - clamp(s / 0.18, 0.0, 1.0)) * facing, 0.0, 1.0);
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
uniform sampler2D uSamplers[${k}];
out vec4 fragColor;
vec2 gPx;
float gLod;
float edgeSoft(vec2 p){ vec2 d = min(p, 1.0 - p) / gPx + 0.5; return clamp(min(d.x, d.y), 0.0, 1.0); }
${fns}
void main(void){
  gPx = max(fwidth(vUv), vec2(1e-6));
  vec4 c = vec4(0.0);
  ${pick}
  c *= vMisc.x;
  if (vMisc.y < 0.5) c = vec4(c.a > 0.0 ? c.rgb / c.a : vec3(0.0), c.a);
  fragColor = c;
}`;
}
