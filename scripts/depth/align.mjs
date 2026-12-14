// Alignment check + registration of GENERATIVE depth maps (2026-11-29, owner: Allen the Alien's parallax looked shifted).
// An image model re-draws the figure when it "converts" a picture to depth: head bigger and moved, shoulders wider, hands
// elsewhere (Allen: generative map vs browser map, silhouette IoU 0.939, mean edge distance 20.7 px). This module measures how well a depth map lines up
// with its picture and, when it does not, warps the map onto the picture's figure.
//
// Reference ("what the picture's figure looks like"), best first:
//   1. a figure mask of the picture (BiRefNet lite, when it ran);
//   2. a depth map of the same picture from a local model (browser engine: geometry follows the pixels);
//   3. nothing: only the picture's own edges, which can MEASURE (does the map's silhouette sit on picture edges?) but
//      not drive a warp.
// Registration: a global scale + shift (moments, then refined), then a smooth non-rigid field (multi-level demons on the
// blurred figure mask + the reference depth, quantile-matched), at a work size of WORK_LONG px. The full-size map is
// sampled once through the combined mapping. Numbers and thresholds: dev/depth-align-notes.md.
//
// Owner decision (2026-11-29): a generative map is NEVER rejected. When alignment is not good enough the best version
// (aligned if that measured better, else the original) is still saved and applied, with a warning carrying the measured
// misalignment, so the GM can choose another map. No automatic fallback to another map.
//
// Pure (typed arrays in / out, no Foundry, no DOM): dev/test-depth-align.mjs runs it in Node.
import { boxMean, percentile } from "./post.mjs";

/** Long side of the registration grid (px). 256: a 1024×1536 portrait aligns in ~0.3-0.6 s in Node. */
export const WORK_LONG = 256;
/** Long side at which the metrics are measured (px); distances are reported in px of the FULL image. */
export const MEASURE_LONG = 512;

/**
 * Thresholds (reasons in dev/depth-align-notes.md):
 *  okIoU / okEdge: the map already lines up, nothing is warped (Atom Eve's browser map vs her figure mask: IoU 0.990,
 *    edge 0.11% of the long side; well-aligned GPT maps vs a cutout, gen-batch.mjs: IoU 0.975-0.984).
 *  goodIoU / goodEdge: after the warp the map counts as aligned (Allen: 0.939 / 1.35% before, 0.985 / 0.69% after; a
 *    map of another figure only reaches 0.922 / 2.4%).
 *  maxFold: share of the work grid where the warp folds (Jacobian ≤ 0.1); above it the field is dropped (global fit only).
 *  edgeHit / edgeHitPx: without a reference, the share of the map's silhouette lying within edgeHitPx (at MEASURE_LONG)
 *    of a strong picture edge. WEAK: a correct map scores 0.64-0.95 on painted pictures, so only gross shifts warn.
 *  minIoU / maxScale / maxShift (2026-12-14, the "pokój" scene map): when a warp is allowed at all. Registration is made
 *    for ONE figure; on a top-down map the two "figures" share almost nothing (IoU 0.26) and the fit stretched the map by
 *    24% and cut off its bottom. Below minIoU nothing is registered; a global fit beyond maxScale (|k - 1|) or maxShift
 *    (|d|) is not a re-drawn figure; and the edge distance must never get worse (see acceptWarp).
 */
export const ALIGN_LIMITS = Object.freeze({ okIoU: 0.97, okEdge: 0.005, goodIoU: 0.95, goodEdge: 0.008, maxFold: 0.005, edgeHit: 0.5, edgeHitPx: 3, minSide: 32, minIoU: 0.5, maxScale: 0.15, maxShift: 0.08 });

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// ---------------------------------------------------------------- resampling

/** Area-average downsample (box per output pixel) or bilinear when upsampling. */
export function resample(src, sw, sh, dw, dh) {
  if (dw >= sw && dh >= sh) return bilinearResize(src, sw, sh, dw, dh);
  const out = new Float32Array(dw * dh);
  const fx = sw / dw, fy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      let s = 0, n = 0;
      for (let yy = y0; yy < Math.min(sh, y1); yy++) for (let xx = x0; xx < Math.min(sw, x1); xx++) { const v = src[yy * sw + xx]; if (Number.isFinite(v)) { s += v; n++; } }
      out[y * dw + x] = n ? s / n : 0;
    }
  }
  return out;
}

function bilinearResize(src, sw, sh, dw, dh) {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) out[y * dw + x] = sample(src, sw, sh, ((x + 0.5) * sw) / dw - 0.5, ((y + 0.5) * sh) / dh - 0.5);
  return out;
}

/** Bilinear sample with clamped borders (x, y in pixel centres). */
export function sample(src, w, h, x, y) {
  x = clamp(x, 0, w - 1); y = clamp(y, 0, h - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const tx = x - x0, ty = y - y0;
  const a = src[y0 * w + x0] * (1 - tx) + src[y0 * w + x1] * tx;
  const b = src[y1 * w + x0] * (1 - tx) + src[y1 * w + x1] * tx;
  return a * (1 - ty) + b * ty;
}

/** Size with the given long side and the source's aspect. */
export const fitLong = (w, h, long) => { const k = long / Math.max(w, h); return { w: Math.max(2, Math.round(w * k)), h: Math.max(2, Math.round(h * k)) }; };

/** ~Gaussian blur: three box passes of radius r. */
export function blur(src, w, h, r) {
  if (!(r > 0)) return Float32Array.from(src);
  return boxMean(boxMean(boxMean(src, w, h, r), w, h, r), w, h, r);
}

// ---------------------------------------------------------------- masks + metrics

/** Otsu threshold (256 bins over the 0.5..99.5 percentile range) of the finite values. */
export function otsu(D) {
  const lo = percentile(D, 0.5), hi = percentile(D, 99.5);
  if (!(hi > lo)) return lo;
  const bins = new Float64Array(256);
  let n = 0;
  for (let i = 0; i < D.length; i++) { const v = D[i]; if (!Number.isFinite(v)) continue; bins[clamp(Math.floor(((v - lo) / (hi - lo)) * 255.999), 0, 255)]++; n++; }
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * bins[i];
  let wB = 0, sB = 0, best = -1, at = 127;
  for (let t = 0; t < 256; t++) {
    wB += bins[t]; if (!wB) continue;
    const wF = n - wB; if (!wF) break;
    sB += t * bins[t];
    const mB = sB / wB, mF = (sum - sB) / wF;
    const v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; at = t; }
  }
  return lo + ((at + 1) / 256) * (hi - lo);
}

/** Binary figure mask (1 = near) of a depth map by its Otsu threshold. @returns {{M:Float32Array, t:number}} */
export function depthFigure(D, t = otsu(D)) {
  const M = new Float32Array(D.length);
  for (let i = 0; i < D.length; i++) M[i] = D[i] > t ? 1 : 0;
  return { M, t };
}

export function iou(a, b) {
  let i = 0, u = 0;
  for (let k = 0; k < a.length; k++) { const x = a[k] >= 0.5, y = b[k] >= 0.5; if (x && y) i++; if (x || y) u++; }
  return u ? i / u : 1;
}

/** Pixels of the mask that touch the other class (4-neighbourhood). */
export function boundary(M, w, h) {
  const B = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, v = M[i] >= 0.5;
    if ((x > 0 && (M[i - 1] >= 0.5) !== v) || (x < w - 1 && (M[i + 1] >= 0.5) !== v) || (y > 0 && (M[i - w] >= 0.5) !== v) || (y < h - 1 && (M[i + w] >= 0.5) !== v)) B[i] = 1;
  }
  return B;
}

/** Exact Euclidean distance (px) to the nearest set pixel (Felzenszwalb-Huttenlocher). Infinity when none is set. */
export function edt(B, w, h) {
  const INF = 1e20;
  const f = new Float64Array(Math.max(w, h)), d = new Float64Array(Math.max(w, h)), v = new Int32Array(Math.max(w, h)), z = new Float64Array(Math.max(w, h) + 1);
  const g = new Float64Array(w * h);
  for (let i = 0; i < g.length; i++) g[i] = B[i] ? 0 : INF;
  const pass = (n) => {
    let k = 0; v[0] = 0; z[0] = -INF; z[1] = INF;
    const sAt = (q, p) => ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p);
    for (let q = 1; q < n; q++) {
      let s = sAt(q, v[k]);
      while (s <= z[k]) { k--; s = sAt(q, v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) ** 2 + f[v[k]]; }
  };
  for (let x = 0; x < w; x++) { for (let y = 0; y < h; y++) f[y] = g[y * w + x]; pass(h); for (let y = 0; y < h; y++) g[y * w + x] = d[y]; }
  for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) f[x] = g[y * w + x]; pass(w); for (let x = 0; x < w; x++) g[y * w + x] = d[x]; }
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = g[i] >= INF / 2 ? Infinity : Math.sqrt(g[i]);
  return out;
}

/** Symmetric boundary distance of two masks (px at this size): mean and 95th percentile over both boundaries. */
export function boundaryDistance(a, b, w, h) {
  const Ba = boundary(a, w, h), Bb = boundary(b, w, h);
  const Da = edt(Ba, w, h), Db = edt(Bb, w, h);
  const vals = [];
  for (let i = 0; i < Ba.length; i++) { if (Ba[i] && Number.isFinite(Db[i])) vals.push(Db[i]); if (Bb[i] && Number.isFinite(Da[i])) vals.push(Da[i]); }
  if (!vals.length) return { mean: 0, p95: 0 };
  const s = Float64Array.from(vals).sort();
  return { mean: s.reduce((x, y) => x + y, 0) / s.length, p95: s[Math.min(s.length - 1, Math.floor(0.95 * s.length))] };
}

/** Strong picture edges: Sobel magnitude of the (blurred) luminance above its `pct` percentile. */
export function pictureEdges(L, w, h, pct = 85) {
  const I = blur(L, w, h, 1);
  const g = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const gx = I[i - w + 1] + 2 * I[i + 1] + I[i + w + 1] - I[i - w - 1] - 2 * I[i - 1] - I[i + w - 1];
    const gy = I[i + w - 1] + 2 * I[i + w] + I[i + w + 1] - I[i - w - 1] - 2 * I[i - w] - I[i - w + 1];
    g[i] = Math.hypot(gx, gy);
  }
  // the top (100 - pct)% of gradients, but never the soft ramps of a clean picture (at least 20% of its strong edges)
  const t = Math.max(percentile(g, pct), 0.2 * percentile(g, 99.5));
  const E = new Uint8Array(w * h);
  if (!(t > 1e-4)) return E;
  for (let i = 0; i < g.length; i++) if (g[i] > t) E[i] = 1;
  return E;
}

/** Share of the mask's boundary pixels within `px` of a picture edge (no reference available). */
export function edgeHit(M, E, w, h, px) {
  const B = boundary(M, w, h), DE = edt(E, w, h);
  let n = 0, hit = 0;
  for (let i = 0; i < B.length; i++) if (B[i]) { n++; if (DE[i] <= px) hit++; }
  return n ? hit / n : 0;
}

// ---------------------------------------------------------------- registration

/** Quantile mapping of `src` onto the value distribution of `ref` (both the same length). */
export function matchQuantiles(src, ref) {
  const n = src.length;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => src[a] - src[b]);
  const r = Float32Array.from(ref).sort();
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) out[idx[k]] = r[Math.min(n - 1, Math.round((k / Math.max(1, n - 1)) * (n - 1)))];
  return out;
}

/** Mask moments: centroid and standard deviation per axis, in normalised coordinates (0..1). */
function moments(M, w, h) {
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const m = M[y * w + x]; if (!(m > 0)) continue;
    const u = (x + 0.5) / w, v = (y + 0.5) / h;
    n += m; sx += m * u; sy += m * v; sxx += m * u * u; syy += m * v * v;
  }
  if (!n) return null;
  const cx = sx / n, cy = sy / n;
  return { cx, cy, sx: Math.sqrt(Math.max(1e-6, sxx / n - cx * cx)), sy: Math.sqrt(Math.max(1e-6, syy / n - cy * cy)) };
}

/**
 * Global map: output (picture) point p (normalised) → moving (generative map) point q = (p - 0.5) * k + 0.5 + d.
 * @typedef {{kx:number, ky:number, dx:number, dy:number}} Affine
 */
const applyA = (A, u, v) => [(u - 0.5) * A.kx + 0.5 + A.dx, (v - 0.5) * A.ky + 0.5 + A.dy];

/** Warp a work-size image by affine A and normalised field (ux, uy) (null = none). */
function warpWork(M, w, h, A, ux = null, uy = null) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    let u = (x + 0.5) / w, v = (y + 0.5) / h;
    if (ux) { u += ux[i]; v += uy[i]; }
    const [qu, qv] = applyA(A, u, v);
    out[i] = sample(M, w, h, qu * w - 0.5, qv * h - 0.5);
  }
  return out;
}

const ssd = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; } return s / a.length; };

/** Global scale + shift: moments for the start, then coordinate descent on the SSD of the blurred masks. */
export function fitGlobal(Fm, Mm, w, h) {
  const mf = moments(Fm, w, h), mm = moments(Mm, w, h);
  let A = { kx: 1, ky: 1, dx: 0, dy: 0 };
  if (mf && mm) {
    const kx = clamp(mm.sx / mf.sx, 0.7, 1.4), ky = clamp(mm.sy / mf.sy, 0.7, 1.4);
    A = { kx, ky, dx: mm.cx - 0.5 - (mf.cx - 0.5) * kx, dy: mm.cy - 0.5 - (mf.cy - 0.5) * ky };
  }
  const F = blur(Fm, w, h, 2), M = blur(Mm, w, h, 2);
  const cost = (a) => ssd(F, warpWork(M, w, h, a));
  // the identity is a candidate too (moments of a badly thresholded mask can be far off)
  let best = cost(A);
  const id = { kx: 1, ky: 1, dx: 0, dy: 0 }, cid = cost(id);
  if (cid < best) { A = id; best = cid; }
  for (const step of [0.04, 0.02, 0.01, 0.005, 0.0025]) {
    let moved = true, guard = 0;
    while (moved && guard++ < 20) {
      moved = false;
      for (const key of ["dx", "dy", "kx", "ky"]) for (const s of [step, -step]) {
        const c = { ...A, [key]: A[key] + s };
        if (c.kx < 0.6 || c.kx > 1.6 || c.ky < 0.6 || c.ky > 1.6) continue;
        const v = cost(c);
        if (v < best - 1e-9) { best = v; A = c; moved = true; }
      }
    }
  }
  return A;
}

/** Normalised gradient (central differences, px units) of a work image. */
function grad(I, w, h) {
  const gx = new Float32Array(w * h), gy = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    gx[i] = (I[y * w + Math.min(w - 1, x + 1)] - I[y * w + Math.max(0, x - 1)]) / 2;
    gy[i] = (I[Math.min(h - 1, y + 1) * w + x] - I[Math.max(0, y - 1) * w + x]) / 2;
  }
  return [gx, gy];
}

/**
 * Multi-level demons (symmetric gradient, diffusion-regularised) of moving channels onto fixed channels, after affine A.
 * Channels at the work size; returns the normalised field at the work size.
 * @param {{F:Float32Array, M:Float32Array, wt:number}[]} chans
 */
export function demons(chans, w, h, A, { levels = 3, iters = [60, 50, 40], sigmaField = 2, sigmaUpdate = 1, maxStep = 0.5 } = {}) {
  let ux = null, uy = null, lw = 0, lh = 0;
  for (let L = levels - 1; L >= 0; L--) {
    const f = 2 ** L;
    const cw = Math.max(8, Math.round(w / f)), ch = Math.max(8, Math.round(h / f));
    const cs = chans.map((c) => ({ F: blur(resample(c.F, w, h, cw, ch), cw, ch, 1), M: blur(resample(c.M, w, h, cw, ch), cw, ch, 1), wt: c.wt }));
    if (ux) { ux = bilinearResize(ux, lw, lh, cw, ch); uy = bilinearResize(uy, lw, lh, cw, ch); }
    else { ux = new Float32Array(cw * ch); uy = new Float32Array(cw * ch); }
    lw = cw; lh = ch;
    const gF = cs.map((c) => grad(c.F, cw, ch));
    const n = iters[levels - 1 - L] ?? 40;
    for (let it = 0; it < n; it++) {
      const vx = new Float32Array(cw * ch), vy = new Float32Array(cw * ch);
      cs.forEach((c, k) => {
        const Mw = warpWork(c.M, cw, ch, A, ux, uy);
        const [gmx, gmy] = grad(Mw, cw, ch);
        const [gfx, gfy] = gF[k];
        for (let i = 0; i < vx.length; i++) {
          const diff = Mw[i] - c.F[i];
          const gx = (gfx[i] + gmx[i]) / 2, gy = (gfy[i] + gmy[i]) / 2;
          const den = gx * gx + gy * gy + diff * diff / (maxStep * maxStep * 4);
          if (den < 1e-9) continue;
          // step in px (fixed coords); moving sampled at p + u → move u against the residual
          vx[i] -= c.wt * diff * gx / den; vy[i] -= c.wt * diff * gy / den;
        }
      });
      const sx = blur(vx, cw, ch, sigmaUpdate), sy = blur(vy, cw, ch, sigmaUpdate);
      for (let i = 0; i < ux.length; i++) {
        let ax = sx[i], ay = sy[i];
        const m = Math.hypot(ax, ay);
        if (m > maxStep) { ax *= maxStep / m; ay *= maxStep / m; }
        ux[i] += ax / cw; uy[i] += ay / ch;
      }
      ux = blur(ux, cw, ch, sigmaField); uy = blur(uy, cw, ch, sigmaField);
    }
  }
  if (lw !== w || lh !== h) { ux = bilinearResize(ux, lw, lh, w, h); uy = bilinearResize(uy, lw, lh, w, h); }
  return { ux, uy };
}

/** Share of grid cells where p → p + u folds (Jacobian determinant ≤ 0.1) and the largest shift (share of the long side). */
export function fieldStats(ux, uy, w, h) {
  let fold = 0, maxD = 0;
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    const i = y * w + x;
    const a = 1 + (ux[i + 1] - ux[i]) * w, b = (ux[i + w] - ux[i]) * w, c = (uy[i + 1] - uy[i]) * h, d = 1 + (uy[i + w] - uy[i]) * h;
    if (a * d - b * c <= 0.1) fold++;
    maxD = Math.max(maxD, Math.hypot(ux[i] * w, uy[i] * h) / Math.max(w, h));
  }
  return { fold: fold / ((w - 1) * (h - 1)), maxShift: maxD };
}

/** Warp the full-size map D (w×h) through affine A and the work-size field (fw×fh, normalised). */
export function warpFull(D, w, h, A, ux = null, uy = null, fw = 0, fh = 0) {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const v0 = (y + 0.5) / h;
    for (let x = 0; x < w; x++) {
      let u = (x + 0.5) / w, v = v0;
      if (ux) { const sx = u * fw - 0.5, sy = v * fh - 0.5; u += sample(ux, fw, fh, sx, sy); v += sample(uy, fw, fh, sx, sy); }
      const [qu, qv] = applyA(A, u, v);
      out[y * w + x] = sample(D, w, h, qu * w - 0.5, qv * h - 0.5);
    }
  }
  return out;
}

// ---------------------------------------------------------------- measuring

/**
 * Alignment of a depth map with a reference at the measure size. `ref` = {mask?, depth?} (full size) or null; `L` = picture
 * luminance (full size) for the no-reference edge check. @returns {object} metrics (edge in share of the long side)
 */
export function measure(D, w, h, { ref = null, L = null } = {}) {
  const m = fitLong(w, h, Math.min(MEASURE_LONG, Math.max(w, h)));
  const d = resample(D, w, h, m.w, m.h);
  const G = depthFigure(d).M;
  const scale = Math.max(w, h) / Math.max(m.w, m.h);
  if (ref?.mask || ref?.depth) {
    const R = ref.mask ? (() => { const a = resample(ref.mask, w, h, m.w, m.h); for (let i = 0; i < a.length; i++) a[i] = a[i] >= 0.5 ? 1 : 0; return a; })() : depthFigure(resample(ref.depth, w, h, m.w, m.h)).M;
    const bd = boundaryDistance(G, R, m.w, m.h);
    return { kind: ref.mask ? "mask" : "depth", iou: iou(G, R), edgeMeanPx: bd.mean * scale, edgeP95Px: bd.p95 * scale, edge: bd.mean / Math.max(m.w, m.h) };
  }
  if (L) {
    const E = pictureEdges(resample(L, w, h, m.w, m.h), m.w, m.h);
    return { kind: "edges", edgeHit: edgeHit(G, E, m.w, m.h, ALIGN_LIMITS.edgeHitPx) };
  }
  return { kind: "none" };
}

const passes = (r, iouMin, edgeMax) => r.iou >= iouMin && r.edge <= edgeMax;

/**
 * May a measured warp replace the map? Null = yes, else the reason it may not: "implausible" (the global fit A is no
 * small re-draw correction), "noGain" (score not better), "worseEdges" (more overlap bought with outlines further off).
 */
export function acceptWarp(before, after, A, limits = ALIGN_LIMITS) {
  if (Math.max(Math.abs(A.kx - 1), Math.abs(A.ky - 1)) > limits.maxScale || Math.max(Math.abs(A.dx), Math.abs(A.dy)) > limits.maxShift) return "implausible";
  if (score(after) <= score(before)) return "noGain";
  return after.edge > before.edge ? "worseEdges" : null;
}

/**
 * Check and (when needed and possible) align a generative map D (w×h, 0..1, near = bright, BEFORE post-processing).
 * @param {{mask?:Float32Array|null, depth?:Float32Array|null}|null} ref  full-size reference (see the header)
 * @param {Float32Array|null} L  picture luminance (full size), only used without a reference
 * @returns {{D:Float32Array, status:"aligned"|"ok"|"warn"|"unchecked", warped:boolean, before:object, after:object|null,
 *   global?:object, field?:object, ms:number, reason?:string}}
 *   status: "ok" = lined up already (D unchanged); "aligned" = warped and now within the limits; "warn" = still off
 *   (D = the better of original / warped); "unchecked" = nothing to measure against (tiny image, flat picture).
 */
export function alignDepth(D, w, h, { ref = null, L = null, limits = ALIGN_LIMITS, now = () => Date.now() } = {}) {
  const t0 = now();
  const done = (o) => ({ ...o, ms: now() - t0 });
  if (Math.min(w, h) < limits.minSide) return done({ D, status: "unchecked", warped: false, before: { kind: "none" }, after: null, reason: "small" });
  const hasRef = !!(ref?.mask || ref?.depth);
  const before = measure(D, w, h, { ref, L });
  if (!hasRef) {
    if (before.kind !== "edges") return done({ D, status: "unchecked", warped: false, before, after: null, reason: "noReference" });
    // edge check only: nothing to warp towards (picture edges include texture), so it measures and warns
    return done({ D, status: before.edgeHit >= limits.edgeHit ? "ok" : "warn", warped: false, before, after: null, reason: "edgesOnly" });
  }
  if (passes(before, limits.okIoU, limits.okEdge)) return done({ D, status: "ok", warped: false, before, after: null });

  // no figure in common with the reference (a map, or another picture): nothing to register, the map stays as it is
  if (before.iou < limits.minIoU) return done({ D, status: "warn", warped: false, before, after: null, reason: "noCommonFigure" });

  // registration at the work size
  const k = fitLong(w, h, Math.min(WORK_LONG, Math.max(w, h)));
  const Dm = resample(D, w, h, k.w, k.h);
  const Gm = depthFigure(Dm).M;
  const Rd = ref.depth ? resample(ref.depth, w, h, k.w, k.h) : null;
  const Rm = ref.mask ? (() => { const a = resample(ref.mask, w, h, k.w, k.h); for (let i = 0; i < a.length; i++) a[i] = a[i] >= 0.5 ? 1 : 0; return a; })() : depthFigure(Rd).M;
  const A = fitGlobal(Rm, Gm, k.w, k.h);
  const chans = [{ F: blur(Rm, k.w, k.h, 1), M: blur(Gm, k.w, k.h, 1), wt: 1 }];
  // interior structure (belt, hands over the body): the generative values mapped onto the reference's distribution
  if (Rd) chans.push({ F: Rd, M: matchQuantiles(Dm, Rd), wt: 0.5 });
  const { ux, uy } = demons(chans, k.w, k.h, A);
  const field = fieldStats(ux, uy, k.w, k.h);
  const Dg = warpFull(D, w, h, A);                      // global only (fallback when the field folds)
  const Dw = warpFull(D, w, h, A, ux, uy, k.w, k.h);
  const afterG = measure(Dg, w, h, { ref });
  const afterW = measure(Dw, w, h, { ref });
  // the better of the two that may be used: the field warp (unless it folds), else the global fit alone
  const fieldOk = field.fold <= limits.maxFold && !acceptWarp(before, afterW, A, limits);
  const useField = fieldOk && (score(afterW) >= score(afterG) || !!acceptWarp(before, afterG, A, limits));
  const after = useField ? afterW : afterG;
  const global = { kx: A.kx, ky: A.ky, dx: A.dx, dy: A.dy };
  const refused = useField ? null : acceptWarp(before, afterG, A, limits);
  // refused: `after` stays null, so every text reports the numbers of the map that is actually saved
  if (refused) return done({ D, status: "warn", warped: false, before, after: null, global, field, reason: refused });
  const out = useField ? Dw : Dg;
  // `warp` (2026-12-09): the same warp for another layer of this picture (NB3's normals, run.mjs): warpFull(X, w, h, ...warp.args)
  const warp = { args: useField ? [A, ux, uy, k.w, k.h] : [A] };
  return done({ D: out, status: passes(after, limits.goodIoU, limits.goodEdge) ? "aligned" : "warn", warped: true, before, after, global, field: { ...field, used: useField }, warp });
}

// 2026-12-09: a warp kept on disk, so another layer arriving LATER (NB3 normals from a batch, run.mjs attachNormals) gets the
// very same geometry. Exact: the affine numbers as JSON numbers, the field as its Float32 bytes (base64, little-endian hosts).
const toB64 = (F) => {
  const u = new Uint8Array(F.buffer, F.byteOffset, F.byteLength);
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s, n) => {
  const bin = atob(String(s ?? ""));
  if (bin.length !== n * 4) throw new Error(`warp field: ${bin.length} bytes, not ${n * 4}`);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Float32Array(u.buffer);
};

/** `warp.args` (alignDepth) of a w x h map -> a JSON record (warpArgsOf reads it back bit for bit). */
export function warpRecord(args, w, h) {
  const [A, ux = null, uy = null, fw = 0, fh = 0] = args ?? [];
  if (!A) throw new Error("warp: no affine part");
  return { v: 1, kind: "align-warp", size: [w, h], A: { kx: A.kx, ky: A.ky, dx: A.dx, dy: A.dy },
    ...(ux && uy ? { field: { w: fw, h: fh, ux: toB64(ux), uy: toB64(uy) } } : {}) };
}

/** A warpRecord -> the warpFull args for a map of w x h; throws when it is not one or was made for another size. */
export function warpArgsOf(rec, w, h) {
  if (!rec || rec.kind !== "align-warp" || rec.v !== 1 || !rec.A) throw new Error("not a warp record");
  if (!Array.isArray(rec.size) || rec.size[0] !== w || rec.size[1] !== h) throw new Error(`warp made for ${rec.size?.join?.(" x ")}, not ${w} x ${h}`);
  const A = { kx: +rec.A.kx, ky: +rec.A.ky, dx: +rec.A.dx, dy: +rec.A.dy };
  if (![A.kx, A.ky, A.dx, A.dy].every(Number.isFinite)) throw new Error("warp: bad affine part");
  if (!rec.field) return [A];
  const { w: fw, h: fh } = rec.field;
  if (!(fw > 0 && fh > 0)) throw new Error("warp: bad field size");
  return [A, fromB64(rec.field.ux, fw * fh), fromB64(rec.field.uy, fw * fh), fw, fh];
}

/** One number for "better aligned": IoU minus 10 × the mean edge distance (share of the long side). */
const score = (r) => (r.iou ?? 0) - 10 * (r.edge ?? 1);

/** Short text of a result's numbers (notes, sidecar, warnings). */
export function alignSummary(r) {
  const f = (m) => (!m ? "" : m.kind === "edges" ? `edge hit ${(m.edgeHit * 100).toFixed(0)}%` : m.kind === "none" ? "not measured" : `IoU ${m.iou.toFixed(3)}, edge ${m.edgeMeanPx.toFixed(1)} px (p95 ${m.edgeP95Px.toFixed(1)} px)`);
  return r.after ? `${f(r.before)} → ${f(r.after)}` : f(r.before);
}
