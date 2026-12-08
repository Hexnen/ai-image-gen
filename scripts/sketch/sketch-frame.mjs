// 2026-12-08 "Mapa ze szkicu": the coordinate mapping between the scene and the pictures (pure: dev/test-sketch.mjs).
//
// The model returns a picture of ITS size (the type's size reshaped to the scene's proportions by the provider's rules:
// gpt-image sizes in steps of 16, Gemini's fixed aspect ratios…), so the schematic is drawn at exactly that size with the
// scene rectangle fitted inside at ONE uniform scale `k` and centred; the rest is plain padding. The returned picture is
// cropped back by the same numbers (scaled by result px / requested px), so a wall at scene point P lands at the same
// place in the painted map: nothing is stretched one way only unless the model returned another aspect than asked
// (then `stretched` says so). The models still sometimes shift the whole drawing by a few px: measureDrift() measures
// that against the schematic's walls (the upscale's frame-shift search, upscale-core.mjs estimateShift) and the flow
// moves the picture back when the measurement is clear.
import { estimateShift, toGray, downGray } from "../upscale/upscale-core.mjs";

/** Largest shift searched, as a share of the picture's shorter side. */
export const DRIFT_FRAC = 0.03;
/** Drift analysis: the shorter side is brought down to about this many px (the flow already hands in ~768 px: full precision). */
export const DRIFT_EDGE = 768;
/** Aspect difference (natural log) above which the result counts as stretched. */
export const STRETCH_TOL = 0.01;

/**
 * The scene rectangle (canvas px) fitted into a picture outW x outH at one scale, centred.
 * @returns {{outW, outH, k, ox, oy, cw, ch, rect:{x,y,w,h}}}  content at (ox, oy), cw x ch px
 */
export function planFrame({ rect, outW, outH }) {
  const W = Math.max(1, Math.round(outW)), H = Math.max(1, Math.round(outH));
  if (!(rect?.w > 0 && rect?.h > 0)) throw new Error("The scene has no size.");
  const k = Math.min(W / rect.w, H / rect.h);
  const cw = rect.w * k, ch = rect.h * k;
  return { outW: W, outH: H, k, ox: (W - cw) / 2, oy: (H - ch) / 2, cw, ch, rect: { x: rect.x, y: rect.y, w: rect.w, h: rect.h } };
}

/** Canvas point -> schematic px. */
export const toImage = (f, x, y) => [f.ox + (x - f.rect.x) * f.k, f.oy + (y - f.rect.y) * f.k];
/** Schematic px -> canvas point. */
export const toScene = (f, u, v) => [f.rect.x + (u - f.ox) / f.k, f.rect.y + (v - f.oy) / f.k];

/**
 * Where the scene rectangle is in a returned picture resW x resH: the content box scaled by result / requested px.
 * @returns {{sx, sy, sw, sh, sX:number, sY:number, stretched:boolean}}  sX / sY = result px per schematic px
 */
export function cropRect(f, resW, resH) {
  const sX = resW / f.outW, sY = resH / f.outH;
  const stretched = Math.abs(Math.log(sX / sY)) > STRETCH_TOL;
  const sx = f.ox * sX, sy = f.oy * sY;
  return { sx, sy, sw: f.cw * sX, sh: f.ch * sY, sX, sY, stretched };
}

/**
 * Size of the painted map: the crop's own pixels, in the scene's exact proportions (one scale q = result px per scene
 * px), at most `maxEdge` on the longer side.
 * @returns {{width, height, q}}
 */
export function paintedSize(f, crop, maxEdge = 8192) {
  let q = Math.min(crop.sw / f.rect.w, crop.sh / f.rect.h);
  const long = Math.max(f.rect.w, f.rect.h) * q;
  if (long > maxEdge) q *= maxEdge / long;
  return { width: Math.max(1, Math.round(f.rect.w * q)), height: Math.max(1, Math.round(f.rect.h * q)), q };
}

/** Grey levels brought to one mean and spread (a painted floor is not white, painted walls are not black). */
export function normalizeGray(g) {
  let s = 0, s2 = 0;
  for (let i = 0; i < g.length; i++) { s += g[i]; s2 += g[i] * g[i]; }
  const m = s / (g.length || 1), sd = Math.sqrt(Math.max(1e-6, s2 / (g.length || 1) - m * m));
  const out = new Float32Array(g.length);
  for (let i = 0; i < g.length; i++) out[i] = 128 + ((g[i] - m) / sd) * 40;
  return out;
}

/**
 * How far the painted picture is shifted against the schematic. `a` = the schematic's walls (RGBA, w x h), `b` = the
 * painted crop brought to the same w x h. Both are reduced to about DRIFT_EDGE px, normalised, and searched within
 * DRIFT_FRAC of the shorter side; a shift is used only when it clearly fits better (estimateShift's own rule).
 * @returns {{dx:number, dy:number, used:boolean, gain:number}}  dx / dy in px of `a` (the picture moved by +dx, +dy)
 */
export function measureDrift(a, b, w, h) {
  const f = Math.max(1, Math.floor(Math.min(w, h) / DRIFT_EDGE));
  let A = toGray(a, w, h), B = toGray(b, w, h), W = w, H = h;
  if (f > 1) { const da = downGray(A, w, h, f), db = downGray(B, w, h, f); A = da.g; B = db.g; W = da.w; H = da.h; }
  const s = estimateShift(normalizeGray(A), normalizeGray(B), W, H, Math.max(2, Math.round(Math.min(W, H) * DRIFT_FRAC)));
  return { dx: s.dx * f, dy: s.dy * f, used: s.used, gain: s.zero > 0 ? Math.round((1 - s.err / s.zero) * 1000) / 1000 : 0 };
}
