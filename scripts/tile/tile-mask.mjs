// AI Tile freehand mask (owner, queued 2026-12): the GM paints on the map, inside the rectangle, which part of it may
// change. Pure (no DOM, no Foundry, no canvas): the same raster code draws the overlay on the map (tile-draw.mjs), the
// red outline on the sent picture and the OpenAI mask PNG (tile-flow.mjs), and the tile's alpha (tile-image.mjs
// processResult), so all of them agree pixel for pixel. Tests: dev/test-ai-tile-mask.mjs.
//
// A mask = {ops, inv}: ops = brush strokes in SCENE px, in order, {e, w, pts:[[x,y], ...]} (e = eraser, w = brush width);
// inv = inverted (the painted part stays, the rest of the rectangle changes). The mask always lives inside the rectangle:
// strokes are clipped to it and move with it. No painted stroke = no mask (the whole rectangle changes, as before).
//
// How the providers get it (tile-flow.mjs): every provider gets the same one picture, now with the red line drawn just
// OUTSIDE the painted shape instead of the rectangle, plus one prompt sentence (MASK_PROMPT, tile-core {mask}); OpenAI
// images/edits also gets `mask` = PNG of the sent picture's size, alpha 0 where the model may paint (maskPng). Gemini /
// OpenRouter have no mask parameter. Whatever comes back, the tile keeps only the pixels inside the mask (feathered
// inwards, zero outside): featherAlpha in processResult.
import { normalizeStrokes, strokeTouchesRect, translateStrokes } from "./tile-core.mjs";
import { encodePng } from "../img/png.mjs";

/** Brush diameter in SCREEN px (slider in the HUD): smallest, largest, default. */
export const MASK_SIZE = Object.freeze({ min: 4, max: 240, def: 48 });
/** Limits (world setting + batch record size): strokes, points over all strokes. */
export const MASK_MAX_OPS = 300;
export const MASK_MAX_POINTS = 4000;
/** Undo steps kept in the drawing tool (stroke, clear, invert). */
export const MASK_UNDO = 20;
/** Longer side of the overlay raster on the map (px). */
export const MASK_OVERLAY_EDGE = 768;
/** Overlay colour on the map and in the window's preview (semi-transparent). */
export const MASK_COLOR = "#20d07a";
export const MASK_OVERLAY_ALPHA = 0.45;

const r1 = (v) => Math.round(v * 10) / 10;

/** Clean, bounded mask from the tool / a save / the batch record. Always an object (possibly without strokes). */
export function normalizeMask(m) {
  const src = Array.isArray(m) ? { ops: m } : (m && typeof m === "object" ? m : {});
  const ops = [];
  let points = 0;
  for (const o of Array.isArray(src.ops) ? src.ops : []) {
    const [s] = normalizeStrokes([o]);
    if (!s) continue;
    if (points + s.pts.length > MASK_MAX_POINTS) break;
    points += s.pts.length;
    ops.push({ e: !!o.e, w: s.w, pts: s.pts });
    if (ops.length >= MASK_MAX_OPS) break;
  }
  return { ops, inv: !!src.inv };
}

/** Is there a mask at all: at least one painted (not erased) stroke. */
export const maskUsed = (m) => !!m?.ops?.some((o) => !o.e);

/** Total points of a mask (tool limit). */
export const maskPoints = (m) => (m?.ops ?? []).reduce((n, o) => n + o.pts.length, 0);

/** The mask moved with the rectangle. */
export function translateMask(m, dx, dy) {
  const moved = translateStrokes(m?.ops ?? [], dx, dy);
  return { ops: moved.map((s, i) => ({ e: !!m.ops[i].e, ...s })), inv: !!m?.inv };
}

/** Only strokes that draw something in `rect` (scene px); null when nothing painted is left. */
export function maskIn(m, rect) {
  const n = normalizeMask(m);
  const out = { ops: n.ops.filter((o) => strokeTouchesRect(o, rect)), inv: n.inv };
  return maskUsed(out) ? out : null;
}

// ---------- batch record: points relative to the rectangle, whole px ----------

export function packMask(m, bbox) {
  if (!maskUsed(m)) return null;
  return {
    inv: m.inv ? 1 : 0,
    ops: m.ops.map((o) => ({ e: o.e ? 1 : 0, w: r1(o.w), pts: o.pts.map(([x, y]) => [Math.round(x - bbox.x), Math.round(y - bbox.y)]) }))
  };
}

export function unpackMask(p, bbox) {
  if (!p?.ops?.length || !bbox) return null;
  const m = normalizeMask({ inv: !!p.inv, ops: p.ops.map((o) => ({ e: !!o.e, w: o.w, pts: (o.pts ?? []).map(([x, y]) => [x + bbox.x, y + bbox.y]) })) });
  return maskUsed(m) ? m : null;
}

// ---------- raster ----------

/**
 * Fill a capsule (segment a-b, radius r, image px) into `A` (w×h, one byte per px) with `v`: every pixel whose centre is
 * within r of the segment. One point = a disc.
 */
export function stampSegment(A, w, h, ax, ay, bx, by, r, v) {
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r)), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + r));
  const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r)), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + r));
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy, r2 = r * r;
  for (let y = y0; y <= y1; y++) {
    const py = y + 0.5;
    for (let x = x0; x <= x1; x++) {
      const px = x + 0.5;
      let t = L2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = ax + t * dx - px, qy = ay + t * dy - py;
      if (qx * qx + qy * qy <= r2) A[y * w + x] = v;
    }
  }
}

/** Scene px -> image px mapping of `view` onto [0,w]×[0,h]. */
export const viewMap = (view, w, h) => {
  const sx = w / view.width, sy = h / view.height;
  return { sx, sy, k: (sx + sy) / 2, x: (x) => (x - view.x) * sx, y: (y) => (y - view.y) * sy };
};

/** Brush radius in image px (never under half a pixel, so a thin stroke still marks something). */
const radius = (op, k) => Math.max(0.5, (op.w * k) / 2);

/** Stamp one stroke (all its segments) into `A`: 1 = paint, 0 = eraser. */
export function stampOp(A, w, h, op, map) {
  const r = radius(op, map.k), v = op.e ? 0 : 1, p = op.pts;
  if (p.length === 1) { stampSegment(A, w, h, map.x(p[0][0]), map.y(p[0][1]), map.x(p[0][0]), map.y(p[0][1]), r, v); return; }
  for (let i = 1; i < p.length; i++) stampSegment(A, w, h, map.x(p[i - 1][0]), map.y(p[i - 1][1]), map.x(p[i][0]), map.y(p[i][1]), r, v);
}

/** The strokes in order, without inversion or clipping: 1 = painted. */
export function rasterOps(ops, view, w, h) {
  const A = new Uint8Array(w * h);
  const map = viewMap(view, w, h);
  for (const op of ops ?? []) stampOp(A, w, h, op, map);
  return A;
}

/** Image px range [x0,x1)×[y0,y1) of the pixels whose centre lies in `clip` (scene px). */
export function clipBox(clip, view, w, h) {
  const m = viewMap(view, w, h);
  const c = (v, n) => Math.min(n, Math.max(0, v));
  return {
    x0: c(Math.ceil(m.x(clip.x) - 0.5), w), x1: c(Math.ceil(m.x(clip.x + clip.width) - 0.5), w),
    y0: c(Math.ceil(m.y(clip.y) - 0.5), h), y1: c(Math.ceil(m.y(clip.y + clip.height) - 0.5), h)
  };
}

/**
 * The hard mask (1 = may change) of `view` (scene rect) at w×h: strokes in order, inverted inside `clip` when `m.inv`,
 * 0 everywhere outside `clip` (the rectangle). @returns {Uint8Array}
 */
export function rasterMask(m, view, w, h, clip = view) {
  const R = rasterOps(m?.ops, view, w, h);
  const b = clipBox(clip, view, w, h);
  const out = new Uint8Array(w * h);
  for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) { const i = y * w + x; out[i] = m?.inv ? 1 - R[i] : R[i]; }
  return out;
}

/** Share of the pixels in the mask (0..1). */
export function coverage(M) {
  let n = 0;
  for (let i = 0; i < M.length; i++) n += M[i] ? 1 : 0;
  return M.length ? n / M.length : 0;
}

// ---------- distances (Felzenszwalb & Huttenlocher exact Euclidean distance transform) ----------

const INF = 1e20;

function edt1d(f, n, d, v, z) {
  let k = 0;
  v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
    k++; v[k] = q; z[k] = s; z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; const t = q - v[k]; d[q] = t * t + f[v[k]]; }
}

/** Distance (px) of every pixel to the nearest pixel where `T` is set (0 there). @returns {Float32Array} */
export function distanceTo(T, w, h) {
  const n = Math.max(w, h);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const D = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) D[i] = T[i] ? 0 : INF;
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = D[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) D[y * w + x] = d[y];
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = D[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(d[x]);
  }
  return out;
}

/**
 * Tile alpha (0..255) from the hard mask: 0 outside the mask, a soft edge INWARDS (like the rectangle's alphaRect):
 * ~0 at the mask's edge, 255 at `featherPx` (image px) inside it. The raster's own border counts as outside (the
 * rectangle's edge fades too, as before). featherPx < 0.5 = sharp. @returns {Uint8ClampedArray}
 */
export function featherAlpha(M, w, h, featherPx) {
  const out = new Uint8ClampedArray(w * h);
  const f = Number(featherPx) || 0;
  if (f < 0.5) { for (let i = 0; i < M.length; i++) out[i] = M[i] ? 255 : 0; return out; }
  // outside = not in the mask, plus a one-pixel frame around the raster
  const W = w + 2, H = h + 2, T = new Uint8Array(W * H).fill(1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) T[(y + 1) * W + x + 1] = M[y * w + x] ? 0 : 1;
  const D = distanceTo(T, W, H);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!M[i]) continue;
      let t = (D[(y + 1) * W + x + 1] - 0.5) / f;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      out[i] = Math.round(t * t * (3 - 2 * t) * 255);
    }
  }
  return out;
}

/** The red line on the sent picture: pixels NOT in the mask within `lw` px of it (1 = red). @returns {Uint8Array} */
export function outlineOf(M, w, h, lw) {
  const D = distanceTo(M, w, h);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < M.length; i++) if (!M[i] && D[i] <= lw) out[i] = 1;
  return out;
}

/** Multiply the alpha channel of RGBA `px` by `alpha` (0..255), in place. */
export function applyAlpha(px, alpha) {
  for (let i = 0; i < alpha.length; i++) px[i * 4 + 3] = Math.round((px[i * 4 + 3] * alpha[i]) / 255);
  return px;
}

/** RGBA pixels of a 0/1 layer in one colour with alpha `a` (0..1) where set: overlays and the red outline. */
export function layerRGBA(L, hex, a = 1, invert = false) {
  const c = Number.parseInt(String(hex).replace("#", ""), 16);
  const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255, al = Math.round(a * 255);
  const px = new Uint8ClampedArray(L.length * 4);
  for (let i = 0; i < L.length; i++) {
    if (!(invert ? !L[i] : L[i])) continue;
    px[i * 4] = r; px[i * 4 + 1] = g; px[i * 4 + 2] = b; px[i * 4 + 3] = al;
  }
  return px;
}

/**
 * OpenAI images/edits mask: RGBA of the sent picture's size; alpha 0 (transparent) where the model may paint (the hard
 * mask), opaque black elsewhere. @returns {Uint8Array} raw RGBA rows
 */
export function openaiMaskRGBA(M) {
  const px = new Uint8Array(M.length * 4);
  for (let i = 0; i < M.length; i++) px[i * 4 + 3] = M[i] ? 0 : 255;
  return px;
}

/** The OpenAI mask as PNG bytes (lossless, straight alpha). @returns {Promise<Uint8Array>} */
export const maskPng = (M, w, h) => encodePng({ width: w, height: h, colorType: 6, bitDepth: 8, raw: openaiMaskRGBA(M) });
